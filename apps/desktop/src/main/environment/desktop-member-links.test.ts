import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import WebSocket from 'ws'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { setCryptoBackend } from '@superone/relay-client'
import { nodeChannelCrypto } from '@superone/relay-client/node-crypto'
import { verifyPayload } from '@superone/runtime/crypto/crypto-util'
import { openNodeDatabase } from '@superone/runtime/db/database'
import { addMeshMember, createMesh, createMeshChannelAccept, meshRpcPort, rawPublicKeyFromPem } from '@superone/runtime/mesh'
import { meshOfferChains, writeMeshGrants } from '@superone/runtime/mesh/delegations'
import { recordMeshPeerReport, resetMeshPeerLinksForTests } from '@superone/runtime/mesh/peer-links'
import { createPersonalMesh, installMeshDocument, readMeshDocument } from '@superone/runtime/mesh/store'
import { AuthService } from '@superone/runtime/server/auth-service'
import { loadOrCreateIdentity } from '@superone/runtime/server/identity'
import { startNodeServer } from '@superone/runtime/server/node-server'
import { dispatchRpc } from '@superone/runtime/server/rpc-dispatch'
import { resetMeshOfferNoticesForTests } from '@superone/runtime/mesh/grant-watch'
import type { HostRpcContext } from '@superone/runtime/server/rpc-context'
import { setActiveMeshDomain } from '../node-host/mesh-domain-ref'
import * as memberLinks from '@superone/runtime/mesh/member-links'
import { EnvironmentHost } from './environment-host'
import { DesktopMemberLinks } from './desktop-member-links'

vi.mock('../logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() } }))

beforeAll(() => { setCryptoBackend(nodeChannelCrypto()) })

const dirs: string[] = []
const closers: Array<() => Promise<void> | void> = []
afterEach(async () => {
  vi.restoreAllMocks()
  setActiveMeshDomain(null)
  for (const close of closers.splice(0).reverse()) await close()
  resetMeshPeerLinksForTests()
  resetMeshOfferNoticesForTests()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function home(name: string) {
  const dir = mkdtempSync(join(tmpdir(), `superone-desktop-links-${name}-`))
  dirs.push(dir)
  const identity = loadOrCreateIdentity(dir)
  return { home: dir, identity, key: identity.publicKeyFingerprint, environmentId: identity.environmentId }
}

/**
 * This desktop and another desktop in one mesh, with no pairing between
 * them. The other is a real listener that takes mesh channels and records
 * who called what.
 */
async function setup(options: { paired?: boolean; grants?: boolean; agent?: boolean; full?: boolean; kind?: 'desktop' | 'node' } = {}) {
  const desktop = home('desktop')
  const studio = home('studio')
  // The controller is not the owner: Full Control (*) does not imply administration.
  createMesh(studio.home, { name: 'studio', kind: options.kind ?? 'desktop' })
  addMeshMember(studio.home, {
    key: desktop.key, publicKey: Buffer.from(rawPublicKeyFromPem(desktop.identity.publicKeyPem)).toString('hex'),
    environmentId: desktop.environmentId, name: 'desktop', kind: 'desktop',
  })
  installMeshDocument(desktop.home, readMeshDocument(studio.home)!)
  const grant = (...capabilities: string[]) => {
    expect(writeMeshGrants(studio.home, {
      memberFingerprint: desktop.key, grants: capabilities.map(capability => ({ capability })),
    })).toEqual({ ok: true })
  }
  if (options.agent || options.grants || options.full) grant(options.full ? '*' : options.agent ? 'agent' : 'browser')
  let held = false
  let enabled = true
  setActiveMeshDomain({ nodeHome: desktop.home, memberFingerprint: desktop.key, experimentalMeshEnabled: () => enabled, inMesh: () => true, isHeld: () => held, offered: () => ['agent'] })

  const auth = new AuthService(openNodeDatabase(join(studio.home, 'state.sqlite')), studio.identity)
  const calls: Array<{ method: string; payload: unknown; caller: string | undefined; mesh: boolean }> = []
  const server = await startNodeServer<HostRpcContext>({
    identity: studio.identity,
    auth,
    bindHost: '127.0.0.1',
    bindPort: 0,
    verifyDeviceProof: verifyPayload,
    dispatchRpc: async (method, payload, ctx) => {
      calls.push({ method, payload, caller: ctx.client.meshFingerprint, mesh: ctx.client.mesh === true })
      if (method === 'invocation.wake') return { result: { connected: true } }
      const response = await dispatchRpc(method, payload, ctx)
      if (method === 'environment.descriptor' && 'result' in response) {
        return { result: { ...response.result as object, platform: { os: 'windows', arch: 'x64' } } }
      }
      return response
    },
    createRpcContext: () => ({
      hooks: { experimentalMeshEnabled: () => true },
      identity: studio.identity,
      mesh: meshRpcPort(studio.home),
      harnesses: { readySessionHarnessIds: () => ['codex'] },
      projects: { list: () => [{ projectId: 'remote-project', path: 'C:/project' }] },
      extensions: async (method: string, input: { projectId?: string; subscriptionId: string }, ctx: HostRpcContext) => {
        if (method === 'topic.subscribe') {
          ctx.streams?.push({ type: 'topic', subscriptionId: input.subscriptionId, frame: { topic: { kind: 'projects', environmentId: studio.environmentId }, events: [] } })
        }
        if (method === 'harness.systemInfo' && input.projectId === 'remote-project') return { result: { models: [{ id: 'remote-model' }] } }
        if (method === 'harness.projectResources') return { result: { skills: [] } }
        if (method === 'harness.options') return { result: { options: [{ provider: 'codex' }] } }
        if (method.startsWith('topic.')) return { result: {} }
        return null
      },
    }) as never,
    onClientDisconnected: () => {},
    meshChannel: createMeshChannelAccept({
      nodeHome: studio.home,
      privateKeyPem: studio.identity.privateKeyPem,
      enabled: () => true,
      hold: (fingerprint, home) => auth.meshSessionHold(fingerprint, home),
      sessions: auth,
    }),
  })
  let closing: Promise<void> | undefined
  const close = () => closing ??= server.close()
  closers.push(close)

  let opens = 0
  const links = new DesktopMemberLinks({
    paired: () => options.paired === true,
    pairing: () => null,
    routesOf: () => [{ id: 'listener', relayLegs: 0, open: () => { opens += 1; return new WebSocket(`${server.url.replace(/^http/, 'ws')}/ws`) } }],
  })
  closers.push(() => links.stop())
  return { desktop, studio, server, close, calls, links, grant, hold: (value: boolean) => { held = value }, opens: () => opens, disable: () => { enabled = false } }
}

describe('a desktop\'s own links to members of its mesh', () => {
  async function environment(options: Parameters<typeof setup>[0]) {
    const fixture = await setup(options)
    const { server, desktop } = fixture
    const create = memberLinks.createMeshMemberLinks
    vi.spyOn(memberLinks, 'createMeshMemberLinks').mockImplementation((options) => create({
      ...options,
      routesOf: () => [{ id: 'listener', relayLegs: 0, open: () => new WebSocket(server.url.replace(/^http/, 'ws') + '/ws') }],
    }))
    if (options?.paired) {
      writeFileSync(join(desktop.home, 'known-environments.json'), JSON.stringify({
        version: 1,
        environments: [{
          connectionId: 'paired', environmentId: fixture.studio.environmentId,
          nodePublicKeyFingerprint: fixture.studio.key, label: 'Paired Studio', endpointProfiles: [],
        }],
      }))
    }
    const start = () => {
      const host = new EnvironmentHost(desktop.home)
      closers.push(() => host.dispose())
      const remotes = async () => (await host.listEnvironments()).filter((item) => item.kind === 'remote')
      return { host, remotes }
    }
    const first = start()
    /** Quit and start again: only what is on disk is left. */
    const restart = (running: EnvironmentHost) => {
      running.dispose()
      resetMeshPeerLinksForTests()
      return start()
    }
    return { ...fixture, ...first, restart, saved: join(desktop.home, 'mesh-environments.json') }
  }

  it('publishes a manually refreshed desktop and retains the active connection', async () => {
    const { studio, host, remotes } = await environment({ full: true })
    expect(await host.refreshMeshDevices(studio.key)).toMatchObject([{ key: studio.key, status: 'connected' }])
    const [remote] = await remotes()
    expect(remote).toMatchObject({ environmentId: studio.environmentId, state: 'connected' })
    const client = host.connections.getClient(remote!.connectionId)
    await host.refreshMeshDevices()
    expect(host.connections.getClient(remote!.connectionId)).toBe(client)
  }, 15_000)

  it('makes a desktop with Full Control a live environment without persisting a pairing', async () => {
    const { desktop, studio, calls, host, remotes, disable } = await environment({ full: true })
    const changed = vi.fn()
    host.onStatusChange(changed)
    await host.memberLinks.current()!.sync()
    const items = await remotes()
    expect(items).toHaveLength(1)
    const { connectionId } = items[0]!
    expect(items[0]).toMatchObject({
      environmentId: studio.environmentId, label: 'studio', state: 'connected', meshOnly: true, installationProfile: 'local-electron',
      platform: { os: 'windows' }, capabilities: { harnessIds: ['codex'] },
    })
    expect(changed).toHaveBeenCalledWith(expect.objectContaining({ connectionId, state: 'connected' }))
    expect(await host.listProjects(connectionId)).toMatchObject([{ projectId: 'remote-project' }])
    const gateway = host.connections.getGateway(studio.environmentId)!
    expect(await host.getRemoteHarnessResources(connectionId, { projectId: 'remote-project' })).toMatchObject({
      codex: { models: [{ id: 'remote-model' }] },
    })
    expect(await host.listRemoteModels(connectionId, 'codex')).toEqual([{ id: 'remote-model' }])
    const onTopic = vi.fn()
    const stream = await host.connections.getClient(connectionId)!.subscribeEvents(
      { afterSequence: '0', topics: [{ kind: 'projects', environmentId: studio.environmentId }] },
      { onTopic, onFrame: vi.fn(), onEnd: vi.fn() },
    )
    await vi.waitFor(() => expect(onTopic).toHaveBeenCalledWith(expect.objectContaining({ topic: { kind: 'projects', environmentId: studio.environmentId } })))
    await stream.update([{ kind: 'projects', environmentId: studio.environmentId }])
    stream.close()
    await vi.waitFor(() => expect(calls.some(call => call.method === 'topic.unsubscribe')).toBe(true))
    // It may control sessions there, so it asks for their tools; each still needs what this desktop grants (`host-action-executor.ts`).
    await vi.waitFor(() => expect(calls.some(call => call.method === 'session.hostActionsPoll')).toBe(true))
    expect(calls.some(call => call.method === 'provider.listModels' || call.method === 'harness.resources')).toBe(false)
    expect(() => host.phoneRouteTarget(studio.environmentId)).toThrow()
    // A member's call stays in the mesh it came in by; this connection is of the other one.
    expect(host.phoneRouteTarget(studio.environmentId, 'member', desktop.home).environmentId).toBe(studio.environmentId)
    const elsewhere = createPersonalMesh(desktop.home, { meshName: 'Elsewhere' }).home
    expect(() => host.phoneRouteTarget(studio.environmentId, 'member', elsewhere)).toThrow()
    await expect(host.rpcInMesh(studio.environmentId, elsewhere, 'access.listGrants')).rejects.toThrow()
    expect(host.connections.listKnown({ pairedOnly: true })).toEqual([])
    expect(host.connections.listDesiredConnectionIds()).toEqual([])
    expect(calls.every((call) => call.caller === desktop.key && call.mesh)).toBe(true)
    expect(existsSync(join(desktop.home, 'known-environments.json'))).toBe(false)

    disable()
    host.memberLinks.current()
    expect(await remotes()).toEqual([])
    expect(host.connections.getGateway(studio.environmentId)).toBeNull()
    await expect(gateway.listProjects()).rejects.toThrow()
    expect(changed).toHaveBeenCalledWith(expect.objectContaining({ connectionId, state: 'disconnected' }))
  })

  it('follows live grants, suspension, and withdrawal without keeping a stale gateway', async () => {
    const { host, studio, grant, hold, remotes } = await environment({ grants: true })
    const links = host.memberLinks.current()!
    await links.sync()
    expect(await remotes()).toEqual([])
    // Adding Agent keeps the browser link up. The server coalesces offer notices.
    grant('browser', 'agent')
    await vi.waitFor(() => expect(host.connections.getGateway(studio.environmentId)).not.toBeNull(), { timeout: 10_000 })
    expect(await remotes()).toHaveLength(1)
    const { connectionId } = (await remotes())[0]!
    const gateway = host.connections.getGateway(studio.environmentId)!
    host.disconnect(connectionId)
    expect(host.connections.getGateway(studio.environmentId)).toBeNull()
    await expect(gateway.listProjects()).rejects.toThrow()
    await host.connect(connectionId)
    expect(host.connections.isConnected(connectionId)).toBe(true)
    hold(true)
    await links.sync()
    expect(await remotes()).toEqual([])
    hold(false)
    await links.sync()
    expect(await remotes()).toMatchObject([{ connectionId, state: 'connected' }])
    // Removing Agent closes the socket. The automatic redial now gets only Browser.
    grant('browser')
    await vi.waitFor(() => expect(host.connections.getGateway(studio.environmentId)).toBeNull(), { timeout: 10_000 })
    await links.sync()
    expect(await remotes()).toEqual([])
    expect(host.connections.getGateway(studio.environmentId)).toBeNull()
  }, 30_000)

  it('keeps a member that went offline listed as disconnected until the mesh setting goes off', async () => {
    const { host, studio, close, remotes, disable } = await environment({ agent: true })
    await host.memberLinks.current()!.sync()
    const { connectionId } = (await remotes())[0]!
    await close()
    await vi.waitFor(async () => expect(await remotes()).toMatchObject([{ connectionId, label: 'studio', state: 'disconnected' }]), { timeout: 5000 })
    expect(host.connections.getGateway(studio.environmentId)).toBeNull()
    await expect(host.connect(connectionId)).rejects.toMatchObject({ code: 'unavailable' })
    expect(await remotes()).toMatchObject([{ connectionId, state: 'disconnected' }])
    disable()
    host.memberLinks.current()
    expect(await remotes()).toEqual([])
  })

  it('lists a member that is offline after a restart, and keeps one that was turned off that way', async () => {
    const { host, studio, close, restart } = await environment({ agent: true })
    await host.memberLinks.current()!.sync()
    const second = restart(host)
    await second.host.memberLinks.current()!.sync()
    const { connectionId } = (await second.remotes())[0]!
    expect(await second.remotes()).toMatchObject([{ connectionId, state: 'connected' }])
    second.host.disconnect(connectionId)

    const third = restart(second.host)
    await third.host.memberLinks.current()!.sync()
    expect(await third.remotes()).toMatchObject([{ connectionId, state: 'disconnected', desired: false }])
    await third.host.connect(connectionId)
    expect(third.host.connections.isConnected(connectionId)).toBe(true)

    await close()
    const fourth = restart(third.host)
    const changed = vi.fn()
    fourth.host.onStatusChange(changed)
    await fourth.host.memberLinks.current()!.sync()
    expect(await fourth.remotes()).toMatchObject([{
      connectionId, environmentId: studio.environmentId, label: 'studio', meshOnly: true, installationProfile: 'local-electron',
      platform: { os: 'windows' }, state: 'disconnected', desired: true,
    }])
    expect(changed).toHaveBeenCalledWith(expect.objectContaining({ connectionId, state: 'disconnected' }))
    expect(fourth.host.connections.listKnown({ pairedOnly: true })).toEqual([])
  }, 15_000)

  it('forgets a saved member that withdrew its grant while this desktop was closed', async () => {
    const { host, grant, restart, saved } = await environment({ agent: true })
    await host.memberLinks.current()!.sync()
    host.dispose()
    grant()
    const second = restart(host)
    await second.host.memberLinks.current()!.sync()
    expect(await second.remotes()).toEqual([])
    expect(JSON.parse(readFileSync(saved, 'utf8')).environments).toEqual([])
  }, 15_000)

  it('starts with an unreadable saved list, and lists nothing saved in another mesh', async () => {
    const { host, close, restart, saved } = await environment({ agent: true })
    await host.memberLinks.current()!.sync()
    await close()
    const body = JSON.parse(readFileSync(saved, 'utf8'))
    host.dispose()
    writeFileSync(saved, JSON.stringify({ ...body, environments: body.environments.map((row: object) => ({ ...row, meshId: 'other' })) }))
    const second = restart(host)
    second.host.memberLinks.current()
    expect(await second.remotes()).toEqual([])
    second.host.dispose()
    writeFileSync(saved, '{')
    const third = restart(second.host)
    third.host.memberLinks.current()
    expect(await third.remotes()).toEqual([])
  })

  it('withdraws a member that takes back everything it granted', async () => {
    const { host, grant, remotes } = await environment({ agent: true })
    await host.memberLinks.current()!.sync()
    expect(await remotes()).toHaveLength(1)
    grant()
    await vi.waitFor(async () => expect(await remotes()).toEqual([]), { timeout: 10_000 })
  }, 15_000)

  it('prefers a saved pairing even while it is offline', async () => {
    const { host, remotes, calls } = await environment({ full: true, paired: true })
    await host.memberLinks.current()!.sync()
    expect(await remotes()).toMatchObject([{ connectionId: 'paired', label: 'Paired Studio' }])
    expect(calls).toEqual([])
  })

  it('includes a headless member granting Agent as a node', async () => {
    const { host, remotes } = await environment({ agent: true, kind: 'node' })
    await host.memberLinks.current()!.sync()
    expect(await remotes()).toMatchObject([{ label: 'studio', meshOnly: true, installationProfile: 'manual' }])
  })

  it('dial a member it has no pairing with as itself, to tell it what it offers and to ask it to run a session\'s tools', async () => {
    const { desktop, studio, calls, links, server, opens } = await setup({ grants: true })
    // Started on first use, the links tell the member what this desktop offers, as a node's do.
    await links.current()!.sync()
    expect(calls.map((call) => call.method)).toContain('mesh.offers')
    expect(new Set(calls.map((call) => `${call.caller}:${call.mesh}`))).toEqual(new Set([`${desktop.key}:true`]))
    // The member grants this desktop a capability, so the link is kept, and is this desktop's way to that member.
    expect(server.connectedClients()).toHaveLength(1)
    const before = opens()
    await links.wake(desktop.home, { key: studio.key, environmentId: studio.environmentId }, 'browser', { connected: false, actionId: 'action-1' })
    expect(calls.at(-1)).toMatchObject({ method: 'invocation.wake', payload: { capability: 'browser' }, caller: desktop.key, mesh: true })
    expect(opens()).toBe(before)
  })

  it('keep no link to a member this desktop holds nothing from, and ask nothing of it', async () => {
    const { desktop, studio, calls, links, server } = await setup()
    await links.current()!.sync()
    expect(calls.map((call) => call.method)).toContain('mesh.offers')
    await vi.waitFor(() => expect(server.connectedClients()).toHaveLength(0))
    await expect(links.wake(desktop.home, { key: studio.key, environmentId: studio.environmentId }, 'browser', { connected: false, actionId: 'action-1' })).rejects.toMatchObject({ code: 'unavailable' })
    expect(calls.map((call) => call.method)).not.toContain('invocation.wake')
  })

  it('ask a provider held through a paired node over that pairing, for the action named, and dial nobody for it', async () => {
    const [desktop, node, studio] = [home('desktop'), home('node'), home('studio')]
    createMesh(desktop.home, { name: 'desktop', kind: 'desktop' })
    for (const [member, name, kind] of [[node, 'node', 'node'], [studio, 'studio', 'desktop']] as const) {
      addMeshMember(desktop.home, {
        key: member.key, publicKey: Buffer.from(rawPublicKeyFromPem(member.identity.publicKeyPem)).toString('hex'),
        environmentId: member.environmentId, name, kind,
      })
    }
    for (const member of [node, studio]) installMeshDocument(member.home, readMeshDocument(desktop.home)!)
    setActiveMeshDomain({ nodeHome: desktop.home, memberFingerprint: desktop.key, experimentalMeshEnabled: () => true, inMesh: () => true, isHeld: () => held, offered: () => [] })
    // The studio grants the node its browser, and the node passes it on to this desktop: told over the pairing.
    expect(writeMeshGrants(studio.home, { memberFingerprint: node.key, grants: [{ capability: 'browser' }] })).toEqual({ ok: true })
    recordMeshPeerReport(node.home, studio.key, { offered: ['browser'], granted: ['browser'], chains: meshOfferChains(studio.home, node.key) })
    expect(writeMeshGrants(node.home, { memberFingerprint: desktop.key, grants: [{ capability: 'browser' }], originMember: studio.key })).toEqual({ ok: true })
    recordMeshPeerReport(desktop.home, node.key, { offered: [], granted: [], chains: meshOfferChains(node.home, desktop.key) })

    const sent = vi.fn(async (_method: string, _payload?: unknown, _environmentId?: string) => ({ connected: true }))
    let connected = true
    let opens = 0
    const namedMeshes: Array<string | undefined> = []
    const links = new DesktopMemberLinks({
      paired: (environmentId) => environmentId === node.environmentId,
      pairing: (environmentId, meshId) => {
        namedMeshes.push(meshId)
        return environmentId === node.environmentId && connected ? { client: { rpc: sent } } : null
      },
      // The studio names no way to it: nothing here can reach it but the node.
      routesOf: (member) => (member.key === studio.key ? [] : [{ id: 'closed', relayLegs: 0, open: () => { opens += 1; return new WebSocket('ws://127.0.0.1:1/ws') } }]),
    })
    closers.push(() => links.stop())
    const target = { key: studio.key, environmentId: studio.environmentId }

    // Sent to the node, addressed to the studio, with the id the action will get.
    await links.wake(desktop.home, target, 'browser', { connected: false, actionId: 'action-1' })
    expect(sent).toHaveBeenLastCalledWith('invocation.wake', { capability: 'browser', actionId: 'action-1', connect: true }, studio.environmentId)
    // Asked for every action, and told not to connect once its consumer is here.
    await links.wake(desktop.home, target, 'browser', { connected: true, actionId: 'action-2' })
    expect(sent).toHaveBeenLastCalledWith('invocation.wake', { capability: 'browser', actionId: 'action-2', connect: false }, studio.environmentId)
    expect(opens).toBe(0)

    // With the pairing down there is no way to the node: the paired node is never dialed instead.
    connected = false
    await expect(links.wake(desktop.home, target, 'browser', { connected: true, actionId: 'action-3' })).rejects.toMatchObject({ code: 'unavailable' })
    expect(sent).toHaveBeenCalledTimes(2)
    expect(opens).toBe(0)
  })

  it('never dial a member this desktop is paired with, and close with the mesh setting', async () => {
    const paired = await setup({ paired: true, grants: true })
    await paired.links.current()!.sync()
    expect(paired.opens()).toBe(0)
    expect(paired.calls).toEqual([])

    const { desktop, links, studio, server, disable } = await setup({ grants: true })
    await links.current()!.sync()
    expect(server.connectedClients()).toHaveLength(1)
    disable()
    expect(links.current()).toBeNull()
    await vi.waitFor(() => expect(server.connectedClients()).toHaveLength(0))
    await expect(links.wake(desktop.home, { key: studio.key, environmentId: studio.environmentId }, 'browser', { connected: false, actionId: 'action-1' })).rejects.toMatchObject({ code: 'unavailable' })
  })
})
