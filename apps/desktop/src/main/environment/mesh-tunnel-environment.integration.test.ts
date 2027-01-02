import { AsyncLocalStorage } from 'node:async_hooks'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import WebSocket from 'ws'
import { afterEach, describe, expect, it, vi } from 'vitest'

const electron = vi.hoisted(() => ({ store: new Map<string, string>(), userData: '' }))
vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => {
      const id = `t-${electron.store.size}`
      electron.store.set(id, s)
      return Buffer.from(id)
    },
    decryptString: (buf: Buffer) => electron.store.get(buf.toString())!,
  },
  app: { getPath: () => electron.userData },
}))
vi.mock('../logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() } }))

// Two desktops run in this process, and each has a mesh domain of its own: what runs inside `onMac` sees the Mac's.
const domains = vi.hoisted(() => ({ mac: null as unknown, viewer: null as unknown, isMac: () => false }))
vi.mock('../node-host/mesh-domain-ref', () => {
  const current = () => (domains.isMac() ? domains.mac : domains.viewer) as { experimentalMeshEnabled(): boolean; inMesh(): boolean } | null
  return {
    setActiveMeshDomain: (ref: unknown) => { if (domains.isMac()) domains.mac = ref; else domains.viewer = ref },
    getActiveMeshDomain: current,
    meshActiveDomain: () => { const ref = current(); return ref?.experimentalMeshEnabled() && ref.inMesh() ? ref : null },
    activeMeshMemberName: () => undefined,
  }
})

import { setCryptoBackend } from '@superone/relay-client'
import { nodeChannelCrypto } from '@superone/relay-client/node-crypto'
import { addMeshMember, createMesh, rawPublicKeyFromPem } from '@superone/runtime/mesh'
import { writeMeshGrants } from '@superone/runtime/mesh/delegations'
import * as memberLinks from '@superone/runtime/mesh/member-links'
import { createMemberRpcRouter } from '@superone/runtime/mesh/member-router'
import { admittedCapabilityGrants } from '@superone/runtime/mesh/passed-on-grants'
import { resetMeshPeerLinksForTests } from '@superone/runtime/mesh/peer-links'
import { installMeshDocument, readMeshDocument } from '@superone/runtime/mesh/store'
import { loadOrCreateIdentity } from '@superone/runtime/server/identity'
import type { TurnRunner } from '@superone/runtime/session'
import { normalizeNodeAgentSettings } from '@superone/runtime/settings'
import { startNodeRuntime } from '../../../../../apps/cli/src/runtime'
import { setActiveMeshDomain } from '../node-host/mesh-domain-ref'
import { resetMeshPeerSyncForTests } from '../node-host/mesh-peer-sync'
import { startTestDesktopNode } from '../node-host/node-host-test-fixtures'
import { desktopNodeHostPaths } from '../node-host/paths'
import { EnvironmentHost } from './environment-host'
import { NodeRpcClient } from './node-rpc-client'

const VIEWPORT = { width: 800, height: 600 }

const mac$ = new AsyncLocalStorage<boolean>()
domains.isMac = () => mac$.getStore() === true
const onMac = <T>(run: () => T): T => mac$.run(true, run)

const cleanup: Array<() => unknown> = []
afterEach(async () => {
  while (cleanup.length) await cleanup.pop()!()
  domains.mac = domains.viewer = null
  onMac(resetMeshPeerSyncForTests)
  resetMeshPeerLinksForTests()
  electron.store.clear()
  vi.restoreAllMocks()
})

/** A real node paired with one desktop (the Mac), which shares it with another (the viewer). */
async function shared(options: { grants?: Array<{ capability: string; scope?: Record<string, unknown> }>; turnRunner?: TurnRunner } = {}) {
  setCryptoBackend(nodeChannelCrypto())
  const root = mkdtempSync(join(tmpdir(), 'superone-mesh-tunnel-'))
  cleanup.push(() => rmSync(root, { recursive: true, force: true }))
  const dir = (name: string) => { const path = join(root, name); mkdirSync(path, { recursive: true }); return path }
  const macData = dir('mac')
  const macHome = desktopNodeHostPaths(macData).nodeHome
  const macId = loadOrCreateIdentity(macHome)
  createMesh(macHome, { name: 'Mac', kind: 'desktop' })
  const add = (name: string, kind: 'node' | 'desktop') => {
    const home = dir(name)
    const identity = loadOrCreateIdentity(home)
    addMeshMember(macHome, {
      name, kind, key: identity.publicKeyFingerprint, environmentId: identity.environmentId,
      publicKey: Buffer.from(rawPublicKeyFromPem(identity.publicKeyPem)).toString('hex'),
    })
    return { home, key: identity.publicKeyFingerprint, environmentId: identity.environmentId }
  }
  const server = add('Build', 'node')
  const viewer = add('Viewer', 'desktop')
  for (const peer of [server, viewer]) installMeshDocument(peer.home, readMeshDocument(macHome)!)
  writeFileSync(join(server.home, 'config.json'), JSON.stringify({ agent: { experimentalMeshEnabled: true } }))
  expect(writeMeshGrants(server.home, { memberFingerprint: macId.publicKeyFingerprint, grants: [{ capability: 'agent' }] })).toEqual({ ok: true })

  const runtime = await startNodeRuntime({
    nodeHome: server.home, bindHost: '127.0.0.1', bindPort: 0, label: 'Build', simulatedHarness: true,
    ...(options.turnRunner ? { turnRunner: options.turnRunner } : {}),
  })
  cleanup.push(() => runtime.stop())

  // The Mac: its pairing with the node, and its listener for other members.
  const mac = onMac(() => new EnvironmentHost(dir('mac-env')))
  cleanup.push(() => onMac(() => mac.dispose()))
  const routed: string[] = []
  const router = createMemberRpcRouter((environmentId) => {
    const target = onMac(() => mac.phoneRouteTarget(environmentId))
    return { ...target, client: new Proxy(target.client, { get: (client, key) => key !== 'rpc' ? Reflect.get(client, key) : (method: string, ...rest: unknown[]) => {
      routed.push(method)
      return (client.rpc as (...args: unknown[]) => unknown)(method, ...rest)
    } }) }
  }, { meshHome: () => macHome, pairedClients: true })
  const listener = await onMac(() => startTestDesktopNode({
    userDataDir: macData, projectDir: join(root, 'mac-project'), listen: { bindPort: 0 },
    mesh: {
      rpcRouter: router,
      memberCarrier: { carries: (key) => mac.memberCarrier.carries(key), dial: (environmentId) => onMac(() => mac.memberCarrier.dial(environmentId)) },
      agentSettings: () => normalizeNodeAgentSettings({ experimentalMeshEnabled: true }),
    },
  }))
  cleanup.push(() => onMac(listener.close))
  const pairing = await onMac(() => mac.pairRemote({
    baseUrl: runtime.server.url, pairingToken: runtime.auth.createPairingToken().token, label: 'Build',
  }))
  const share = (grants: Array<{ capability: string; scope?: Record<string, unknown> }>) => onMac(() =>
    writeMeshGrants(macHome, { memberFingerprint: viewer.key, originMember: server.key, grants }))
  await vi.waitFor(() => expect(share(options.grants ?? [{ capability: 'agent' }])).toEqual({ ok: true }), { timeout: 5000 })

  // The viewer: it can reach the Mac and nothing else.
  setActiveMeshDomain({ nodeHome: viewer.home, memberFingerprint: viewer.key, experimentalMeshEnabled: () => true, inMesh: () => true, offered: () => [] })
  const create = memberLinks.createMeshMemberLinks
  vi.spyOn(memberLinks, 'createMeshMemberLinks').mockImplementation((input) => create({
    ...input,
    routesOf: (member) => member.key === macId.publicKeyFingerprint
      ? [{ id: 'mac', relayLegs: 0, open: () => new WebSocket(listener.host.url.replace(/^http/, 'ws') + '/ws') }]
      : [],
  }))
  electron.userData = dir('viewer-env')
  const host = new EnvironmentHost(electron.userData)
  cleanup.push(() => host.dispose())
  await host.memberLinks.current()!.sync()
  const row = async () => (await host.listEnvironments()).find((item) => item.environmentId === server.environmentId)
  const connected = () => vi.waitFor(async () => expect(await row()).toMatchObject({ state: 'connected', meshOnly: true }), { timeout: 10_000, interval: 50 })
  await connected()
  const connectionId = (await row())!.connectionId
  const projectDir = dir('project')
  const openSession = async (harnessId = 'claude') => {
    const { projectId } = await host.getGateway(server.environmentId)!.openProject(projectDir)
    const { sessionId } = await host.createSession(connectionId, { projectId, harnessId }) as { sessionId: string }
    return { sessionId, projectPath: `remote:${connectionId}:${projectDir}`, providerId: harnessId }
  }
  return { runtime, mac, macHome, pairing, share, server, viewer, host, row, connected, connectionId, openSession, routed }
}

describe('an environment another member passes on', () => {
  it('streams every open chat over a connection of this desktop\'s own, held to what was passed on', async () => {
    const { host, connectionId, openSession, routed, row, viewer, server } = await shared()
    const client = host.connections.getClient(connectionId)!
    expect(client).toBeInstanceOf(NodeRpcClient)
    expect(await row()).toMatchObject({ activePath: 'lan', capabilities: { loopbackTunnelV1: true } })

    const painted = new Map<string, string>()
    host.setAgentEventSink((event) => {
      if (event.type === 'transcript_window' || event.type === 'transcript_window_rows') painted.set(event.sessionId!, JSON.stringify(event))
    })
    const [first, second] = [await openSession(), await openSession()]
    for (const session of [first, second]) await host.openRemoteSession(connectionId, { ...session, transcript: true, viewport: VIEWPORT })
    // The second chat opened last; the first must still be followed.
    for (const session of [first, second]) {
      await host.sendSessionMessage(connectionId, { ...session, text: `hello ${session.sessionId}` })
      await vi.waitFor(() => expect(painted.get(session.sessionId)).toBeDefined(), { timeout: 5000 })
    }

    await expect(client.rpc('settings.get')).rejects.toMatchObject({ code: 'forbidden' })
    await expect(client.rpc('mesh.grants.list')).rejects.toMatchObject({ code: 'forbidden' })
    // The member in between was asked what the environment is, and nothing else.
    expect(new Set(routed)).toEqual(new Set(['environment.descriptor']))
    expect(admittedCapabilityGrants(server.home, viewer.key)).toEqual([{ capability: 'agent', scope: null }])
  }, 40_000)

  it('delivers what a pairing with the node delivers, before and after a drop', async () => {
    const { host, mac, pairing, connectionId, runtime, server } = await shared()
    const follow = async (desktop: EnvironmentHost, id: string, within: <T>(run: () => T) => T) => {
      const { projectId } = await within(() => desktop.getGateway(server.environmentId)!.openProject(mkdtempSync(join(tmpdir(), 'superone-mesh-project-'))))
      const { sessionId } = await within(() => desktop.createSession(id, { projectId, harnessId: 'claude' })) as { sessionId: string }
      const session = { sessionId, projectPath: `remote:${id}:project`, providerId: 'claude' }
      const seen: string[] = []
      const open = () => within(() => desktop.openRemoteSession(id, { ...session, transcript: true, viewport: VIEWPORT }))
      desktop.setAgentEventSink((event) => { seen.push(event.type) })
      desktop.onRemoteSessionResync(() => void open().then((loaded) => seen.push(`read again: ${loaded.messages.length} messages`)))
      await open()
      const turn = async (text: string) => {
        const before = seen.filter((type) => type === 'message_complete').length
        await within(() => desktop.sendSessionMessage(id, { ...session, text }))
        await vi.waitFor(() => expect(seen.filter((type) => type === 'message_complete')).toHaveLength(before + 1), { timeout: 5000 })
        await vi.waitFor(() => expect(seen.at(-1)).toBe('status_change'), { timeout: 5000 })
      }
      return { seen, turn }
    }
    const sides = [await follow(mac, pairing.connectionId, onMac), await follow(host, connectionId, (run) => run())]
    for (const side of sides) await side.turn('one')
    for (const { clientSessionId } of runtime.server.connectedClients()) runtime.server.closeSocketsForClient(clientSessionId)
    for (const side of sides) await vi.waitFor(() => expect(side.seen.at(-1)).toMatch(/^read again/), { timeout: 10_000 })
    for (const side of sides) await side.turn('two')
    const [direct, viaMember] = sides.map((side) => side.seen)
    expect(viaMember).toEqual(direct)
    expect(direct).toContain('transcript_window')
  }, 40_000)

  it('reaches the node\'s loopback ports', async () => {
    const { host, connectionId } = await shared()
    const http = createServer((_req, res) => res.end('from the node'))
    await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve))
    cleanup.push(() => new Promise((resolve) => http.close(resolve)))
    const body = await new Promise<string>((resolve, reject) => {
      let text = ''
      const stream = host.openLoopbackStream(connectionId, { port: (http.address() as { port: number }).port }, {
        onOpened: () => { stream!.write(Buffer.from('GET / HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n')) },
        onData: (chunk) => { text += Buffer.from(chunk).toString() },
        onEnd: () => { stream!.end(); resolve(text) },
        onClose: (reason) => reason && reject(new Error(reason)),
      })
    })
    expect(body).toContain('from the node')
  }, 40_000)

  it('keeps the environment while the node is away, and brings chats back with it', async () => {
    const { host, mac, pairing, row, connected, connectionId, openSession } = await shared()
    const session = await openSession()
    await host.openRemoteSession(connectionId, { ...session, transcript: true, viewport: VIEWPORT })
    // The window reads a chat again when it is told to, as it does for a paired node.
    const reopened = vi.fn()
    host.onRemoteSessionResync((target) => void host.openRemoteSession(connectionId, { ...target, transcript: true, viewport: VIEWPORT }).then(reopened))
    const painted = vi.fn()
    host.setAgentEventSink((event) => { if (event.type.startsWith('transcript_window')) painted(event.sessionId) })

    onMac(() => mac.disconnect(pairing.connectionId))
    await vi.waitFor(async () => expect((await row())?.state).not.toBe('connected'), { timeout: 5000 })
    // Long enough for the Mac to have told that the node is out of its reach.
    await new Promise((resolve) => setTimeout(resolve, 1500))
    expect(await row()).toMatchObject({ connectionId })

    await onMac(() => mac.connect(pairing.connectionId))
    await connected()
    await vi.waitFor(() => expect(reopened).toHaveBeenCalled(), { timeout: 5000 })
    await host.sendSessionMessage(connectionId, { ...session, text: 'still here?' })
    await vi.waitFor(() => expect(painted).toHaveBeenCalledWith(session.sessionId), { timeout: 5000 })
  }, 40_000)

  it('brings open chats back when another route takes the place of its connection', async () => {
    const { host, connected, connectionId, openSession, server } = await shared()
    const session = await openSession()
    await host.openRemoteSession(connectionId, { ...session, transcript: true, viewport: VIEWPORT })
    const resynced = vi.fn()
    host.onRemoteSessionResync((target) => resynced(target.sessionId))

    const environments = host.connections.meshEnvironments
    const { route, meshId } = environments.get(connectionId)!
    environments.update(server.key, { ...route!, tunnel: undefined }, undefined, meshId)
    await connected()
    await vi.waitFor(() => expect(resynced).toHaveBeenCalledExactlyOnceWith(session.sessionId), { timeout: 3000 })
  }, 40_000)

  it('holds the member to a narrowed share, and ends everything when it is taken back', async () => {
    const { host, row, connected, connectionId, openSession, share, server, viewer } = await shared({
      grants: [{ capability: 'agent', scope: { harness: ['claude'] } }],
    })
    await openSession('claude')
    await expect(openSession('codex')).rejects.toMatchObject({ code: 'forbidden' })

    expect(share([{ capability: 'agent' }])).toEqual({ ok: true })
    await vi.waitFor(async () => { await connected(); await openSession('codex') }, { timeout: 10_000 })

    const client = host.connections.getClient(connectionId)!
    expect(share([])).toEqual({ ok: true })
    await vi.waitFor(async () => expect(await row()).toBeUndefined(), { timeout: 5000 })
    await expect(client.rpc('project.list')).rejects.toThrow()
    await vi.waitFor(() => expect(admittedCapabilityGrants(server.home, viewer.key)).toEqual([]), { timeout: 5000 })
  }, 40_000)

  it('reads and writes the node\'s settings only once access is passed on', async () => {
    const { host, row, connectionId, server, macHome, share } = await shared()
    expect(await row()).toMatchObject({ manageable: false })
    await expect(host.getRemoteAgentSettings(connectionId)).rejects.toMatchObject({ code: 'forbidden' })
    const grants = [{ capability: 'agent' }, { capability: 'access' }]
    expect(writeMeshGrants(server.home, { memberFingerprint: loadOrCreateIdentity(macHome).publicKeyFingerprint, grants })).toEqual({ ok: true })
    // The Mac holds `access` once the node told it.
    await vi.waitFor(() => expect(share(grants)).toEqual({ ok: true }), { timeout: 5000 })
    await vi.waitFor(async () => expect(await row()).toMatchObject({ state: 'connected', manageable: true }), { timeout: 5000 })
    await vi.waitFor(() => host.patchRemoteAgentSettings(connectionId, { claude: { defaultEffort: 'high' } }), { timeout: 5000 })
    expect(await host.getRemoteAgentSettings(connectionId)).toMatchObject({ claude: { defaultEffort: 'high' } })
    expect(host.connections.getClient(connectionId)).toBeInstanceOf(NodeRpcClient)
  }, 40_000)

  it('cuts the member off when the node takes back what it granted the one in between', async () => {
    const { host, connectionId, server, viewer, macHome } = await shared()
    const client = host.connections.getClient(connectionId)!
    await client.rpc('project.list')
    const mac = loadOrCreateIdentity(macHome).publicKeyFingerprint
    expect(writeMeshGrants(server.home, { memberFingerprint: mac, grants: [] })).toEqual({ ok: true })
    expect(admittedCapabilityGrants(server.home, viewer.key)).toEqual([])
    await vi.waitFor(() => expect(client.connected).toBe(false), { timeout: 5000 })
  }, 40_000)
})
