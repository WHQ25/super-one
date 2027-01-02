import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import WebSocket from 'ws'
import { afterEach, expect, it, vi } from 'vitest'
import { setCryptoBackend } from '@superone/relay-client'
import { nodeChannelCrypto } from '@superone/relay-client/node-crypto'
import { addMeshMember, createMesh, rawPublicKeyFromPem } from '@superone/runtime/mesh'
import { meshOfferChains, writeMeshGrants } from '@superone/runtime/mesh/delegations'
import { notifyMeshStepsRevoked } from '@superone/runtime/mesh/grant-watch'
import type { MeshMemberConnection } from '@superone/runtime/mesh/member-client'
import type { ControlLease, ExecutionEnvironmentDescriptor, SessionLoadResult, SessionStreamFrame } from '@superone/shared/environment'
import * as memberLinks from '@superone/runtime/mesh/member-links'
import { createMemberRpcRouter } from '@superone/runtime/mesh/member-router'
import { dropMeshPeerPaths, recordMeshPeerReport, resetMeshPeerLinksForTests, signMeshBind } from '@superone/runtime/mesh/peer-links'
import { installMeshDocument, meshStatus, readMeshDocument } from '@superone/runtime/mesh/store'
import { loadOrCreateIdentity } from '@superone/runtime/server/identity'
import { normalizeNodeAgentSettings } from '@superone/runtime/settings'
import { setActiveMeshDomain } from '../node-host/mesh-domain-ref'
import { createSimulatedTurnRunner } from '@superone/runtime/session'
import { startNodeRuntime } from '../../../../../apps/cli/src/runtime'
import { encryptedPhone } from '../node-host/encrypted-phone-test-fixtures'
import { startTestDesktopNode } from '../node-host/node-host-test-fixtures'
import { desktopNodeHostPaths } from '../node-host/paths'
import { meshAgentRoutes } from './mesh-agent-routes'
import { MeshAgentEnvironments, type SavedMeshEnvironment } from './mesh-agent-environments'
import { EnvironmentHost } from './environment-host'

const electron = vi.hoisted(() => ({ store: new Map<string, string>() }))
vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => { const id = `t-${electron.store.size}`; electron.store.set(id, value); return Buffer.from(id) },
    decryptString: (value: Buffer) => electron.store.get(value.toString())!,
  },
  app: { getPath: () => tmpdir() },
}))
vi.mock('../logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() } }))

const cleanup: Array<() => unknown> = []
afterEach(async () => {
  while (cleanup.length) await cleanup.pop()!()
  setActiveMeshDomain(null)
  resetMeshPeerLinksForTests()
  vi.restoreAllMocks()
})

function sharedServer() {
  setCryptoBackend(nodeChannelCrypto())
  const root = mkdtempSync(join(tmpdir(), 'superone-mesh-share-'))
  cleanup.push(() => rmSync(root, { recursive: true, force: true }))
  const userDataDir = join(root, 'mac')
  const { nodeHome } = desktopNodeHostPaths(userDataDir)
  const mac = loadOrCreateIdentity(nodeHome)
  createMesh(nodeHome, { name: 'Mac', kind: 'desktop' })
  const add = (name: string, kind: 'node' | 'desktop' | 'phone') => {
    const home = join(root, name)
    const identity = loadOrCreateIdentity(home)
    const key = identity.publicKeyFingerprint
    addMeshMember(nodeHome, {
      name, kind, key, environmentId: identity.environmentId,
      publicKey: Buffer.from(rawPublicKeyFromPem(identity.publicKeyPem)).toString('hex'),
    })
    return { home, key, environmentId: identity.environmentId }
  }
  const server = add('Build', 'node')
  const viewer = add('Viewer', 'desktop')
  for (const peer of [server, viewer]) installMeshDocument(peer.home, readMeshDocument(nodeHome)!)
  expect(writeMeshGrants(server.home, { memberFingerprint: mac.publicKeyFingerprint, grants: [{ capability: 'agent' }] })).toEqual({ ok: true })
  const connectServer = () => recordMeshPeerReport(nodeHome, server.key, {
    offered: ['agent'], granted: ['agent'], chains: meshOfferChains(server.home, mac.publicKeyFingerprint),
  })
  connectServer()
  const share = (enabled: boolean) => expect(writeMeshGrants(nodeHome, {
    memberFingerprint: viewer.key, originMember: server.key, grants: enabled ? [{ capability: 'agent' }] : [],
  })).toEqual({ ok: true })
  share(true)
  return { nodeHome, mac, viewer, server, userDataDir, root, add, connectServer, share }
}

it('prefers a direct Agent link, falls back once, and ignores a late reply after withdrawal', async () => {
  const { nodeHome, mac, viewer, server } = sharedServer()
  const offer = (home: string, key: string) => recordMeshPeerReport(viewer.home, key, {
    offered: ['agent'], granted: ['agent'], chains: meshOfferChains(home, viewer.key),
  })
  offer(nodeHome, mac.publicKeyFingerprint)
  expect(writeMeshGrants(server.home, { memberFingerprint: viewer.key, grants: [{ capability: 'agent' }] })).toEqual({ ok: true })
  offer(server.home, server.key)
  const environments = new MeshAgentEnvironments()
  const { link: update } = meshAgentRoutes(viewer.home, () => false, (key, route, gap) => environments.update(key, route, gap, 'mesh'))
  const descriptor = (environmentId: string, nodePublicKeyFingerprint: string) =>
    ({ environmentId, nodePublicKeyFingerprint, capabilities: {} }) as ExecutionEnvironmentDescriptor
  const origin = descriptor(server.environmentId, server.key)
  const relay = descriptor(mac.environmentId, mac.publicKeyFingerprint)
  const rpc = vi.fn().mockResolvedValue(origin)
  const via = { memberKey: mac.publicKeyFingerprint, environmentId: mac.environmentId, rpc } as MeshMemberConnection
  const direct = { memberKey: server.key, environmentId: server.environmentId } as MeshMemberConnection
  update(via, relay)
  await vi.waitFor(() => expect(environments.records()).toMatchObject([{ label: 'Build' }]))
  const sharedBy = () => environments.get(`mesh-${server.key}`)?.sharedBy
  expect(sharedBy()).toBe('Mac')
  // A call for the session's controller is not passed on by the member in between, and is by the host itself.
  const answers = () => environments.answersHostActions(`mesh-${server.key}`)
  expect(answers()).toBe(false)
  update(direct, origin)
  expect(sharedBy()).toBeUndefined()
  expect(answers()).toBe(true)
  expect(environments.records()).toMatchObject([{ label: 'Build' }])
  update(direct, null)
  expect(sharedBy()).toBe('Mac')
  expect(environments.records()).toMatchObject([{ label: 'Build' }])
  const late = Promise.withResolvers<ExecutionEnvironmentDescriptor>()
  rpc.mockReturnValueOnce(late.promise)
  update(via, relay)
  update(via, null)
  late.resolve(origin)
  await late.promise
  // The link closed and nothing was withdrawn: the environment stays listed, disconnected.
  const [away] = environments.records()
  expect(environments.records()).toHaveLength(1)
  expect(environments.connected(away!.connectionId)).toBe(false)
  expect(environments.gateway(server.environmentId)).toBeNull()

  // The next link brings it back under the same connection, and a turned-off one stays off.
  const again = { ...via } as MeshMemberConnection
  update(again, relay)
  await vi.waitFor(() => expect(environments.connected(away!.connectionId)).toBe(true))
  environments.disconnect(away!.connectionId)
  update(again, null)
  update({ ...via } as MeshMemberConnection, relay)
  await vi.waitFor(() => expect(environments.get(away!.connectionId)?.route).toBeTruthy())
  expect(environments.records()).toMatchObject([{ connectionId: away!.connectionId, desired: false }])
  expect(environments.connected(away!.connectionId)).toBe(false)
})

it('lists a shared node saved by an earlier run until the desktop passing it on says it no longer does', async () => {
  const { nodeHome, mac, viewer, server, share } = sharedServer()
  let saved: SavedMeshEnvironment[] = []
  const store = { load: () => structuredClone(saved), save: (rows: SavedMeshEnvironment[]) => { saved = structuredClone(rows) } }
  const start = () => {
    const environments = new MeshAgentEnvironments(undefined, store)
    const routes = meshAgentRoutes(viewer.home, () => false, (key, route, gap) => environments.update(key, route, gap, 'mesh'), environments.restore('mesh'))
    return { environments, routes }
  }
  const report = () => recordMeshPeerReport(viewer.home, mac.publicKeyFingerprint, {
    offered: ['agent'], granted: ['agent'], chains: meshOfferChains(nodeHome, viewer.key),
  })
  const descriptor = (environmentId: string, nodePublicKeyFingerprint: string) =>
    ({ environmentId, nodePublicKeyFingerprint, capabilities: {} }) as ExecutionEnvironmentDescriptor
  const relay = descriptor(mac.environmentId, mac.publicKeyFingerprint)
  const link = () => ({
    memberKey: mac.publicKeyFingerprint, environmentId: mac.environmentId,
    rpc: vi.fn().mockResolvedValue(descriptor(server.environmentId, server.key)),
  }) as unknown as MeshMemberConnection
  const connectionId = `mesh-${server.key}`

  report()
  const first = start()
  first.routes.link(link(), relay)
  await vi.waitFor(() => expect(first.environments.connected(connectionId)).toBe(true))
  first.routes.stop()
  expect(first.environments.records()).toEqual([])
  expect(saved).toMatchObject([{ meshId: 'mesh', via: mac.publicKeyFingerprint, record: { connectionId } }])

  const second = start()
  expect(second.environments.records()).toMatchObject([{ connectionId, label: 'Build' }])
  expect(second.environments.get(connectionId)?.sharedBy).toBe('Mac')
  expect(second.environments.connected(connectionId)).toBe(false)
  second.routes.link(link(), relay)
  await vi.waitFor(() => expect(second.environments.connected(connectionId)).toBe(true))
  second.routes.stop()

  share(false)
  report()
  const third = start()
  expect(third.environments.records()).toHaveLength(1)
  third.routes.link(link(), relay)
  expect(third.environments.records()).toEqual([])
  expect(saved).toEqual([])
})

it('asks again for a shared node the desktop passing it on could not reach, until that is withdrawn', async () => {
  const { nodeHome, mac, viewer, server, share } = sharedServer()
  const report = () => recordMeshPeerReport(viewer.home, mac.publicKeyFingerprint, {
    offered: ['agent'], granted: ['agent'], chains: meshOfferChains(nodeHome, viewer.key),
  })
  const descriptor = (environmentId: string, nodePublicKeyFingerprint: string) =>
    ({ environmentId, nodePublicKeyFingerprint, capabilities: {} }) as ExecutionEnvironmentDescriptor
  const down = Object.assign(new Error('Remote environment is disconnected'), { code: 'unavailable' })
  const rpc = vi.fn().mockRejectedValueOnce(down).mockResolvedValueOnce(descriptor(server.environmentId, server.key)).mockRejectedValue(down)
  const connection = { memberKey: mac.publicKeyFingerprint, environmentId: mac.environmentId, rpc } as unknown as MeshMemberConnection
  const relay = descriptor(mac.environmentId, mac.publicKeyFingerprint)
  const environments = new MeshAgentEnvironments()
  const routes = meshAgentRoutes(viewer.home, () => false, (key, route, gap) => environments.update(key, route, gap, 'mesh'))
  cleanup.push(() => routes.stop())
  const connectionId = `mesh-${server.key}`

  // The member reports nothing new: only asking again brings the node back.
  report()
  routes.link(connection, relay)
  await vi.waitFor(() => expect(environments.connected(connectionId)).toBe(true), { timeout: 4000 })
  expect(rpc).toHaveBeenCalledTimes(2)

  routes.link(connection, relay)
  await vi.waitFor(() => expect(environments.connected(connectionId)).toBe(false))
  share(false)
  report()
  routes.link(connection, relay)
  const asked = rpc.mock.calls.length
  await new Promise(resolve => setTimeout(resolve, 1500))
  expect(rpc).toHaveBeenCalledTimes(asked)
  expect(environments.records()).toEqual([])
}, 10_000)

it('leaves a shared node with a connection of its own to redial, and does not ask for it again', async () => {
  const { nodeHome, mac, viewer, server } = sharedServer()
  const report = (carried: string[]) => recordMeshPeerReport(viewer.home, mac.publicKeyFingerprint, {
    offered: ['agent'], granted: ['agent'], chains: meshOfferChains(nodeHome, viewer.key), carried,
  })
  const descriptor = (environmentId: string, nodePublicKeyFingerprint: string) =>
    ({ environmentId, nodePublicKeyFingerprint, capabilities: {} }) as ExecutionEnvironmentDescriptor
  const answer = descriptor(server.environmentId, server.key)
  const rpc = vi.fn().mockResolvedValueOnce(answer)
    .mockRejectedValueOnce(Object.assign(new Error('Remote environment is disconnected'), { code: 'unavailable' })).mockResolvedValue(answer)
  const connection = { memberKey: mac.publicKeyFingerprint, environmentId: mac.environmentId, rpc } as unknown as MeshMemberConnection
  const relay = descriptor(mac.environmentId, mac.publicKeyFingerprint)
  const publish = vi.fn()
  const routes = meshAgentRoutes(viewer.home, () => false, publish)
  cleanup.push(() => routes.stop())

  report([server.key])
  routes.link(connection, relay)
  await vi.waitFor(() => expect(publish).toHaveBeenLastCalledWith(server.key, expect.objectContaining({ tunnel: expect.anything() })))
  // The member lost the node: it carries nothing now, and an answer that came later would not say otherwise.
  report([])
  routes.link(connection, relay)
  await vi.waitFor(() => expect(publish).toHaveBeenLastCalledWith(server.key, null, 'away'))
  await new Promise(resolve => setTimeout(resolve, 1500))
  expect(rpc).toHaveBeenCalledTimes(2)
  expect(publish).toHaveBeenLastCalledWith(server.key, null, 'away')
}, 10_000)

it.each([true, false])('routes server projects, sessions and terminals independently of the desktop Agent grant (%s)', async (direct) => {
  const { nodeHome, mac, viewer, server, userDataDir, root, connectServer, share } = sharedServer()
  if (direct) expect(writeMeshGrants(nodeHome, {
    memberFingerprint: viewer.key, grants: [{ capability: 'agent' }],
  })).toEqual({ ok: true })

  // Real desktop listener and per-call grant checks. Only the Mac's paired server is simulated.
  const calls: string[] = []
  const rpcRouter = createMemberRpcRouter(environmentId => ({
    environmentId,
    client: {
      async rpc<T>(method: string, payload: unknown, target?: string) {
        if (target !== server.environmentId) throw new Error('Wrong destination')
        calls.push(method)
        if (method === 'environment.descriptor') return {
          environmentId, nodePublicKeyFingerprint: server.key, capabilities: {}, platform: { os: 'linux', arch: 'x64' },
        } as T
        if (method === 'project.list') return [{ projectId: 'build', path: '/srv/build' }] as T
        if (method === 'session.create') return { sessionId: 'server-session' } as T
        if (method === 'terminal.create') return { terminalId: 'shell' } as T
        if (method === 'terminal.acquireControl') return {
          resource: { environmentId, terminalId: 'shell' }, delegate: (payload as { delegate: string }).delegate,
          leaseId: 'server-lease', generation: '1', expiresAt: new Date(Date.now() + 60_000).toISOString(),
        } as T
        if (method === 'terminal.write' || method === 'terminal.releaseControl') return {} as T
        throw new Error(method)
      },
      subscribeDetail: vi.fn(), unsubscribeDetail: vi.fn(),
    },
    follow: vi.fn(),
  }), { meshHome: () => nodeHome, pairedClients: true })
  const macHost = await startTestDesktopNode({
    userDataDir, projectDir: join(root, 'project'), listen: { bindPort: 0 },
    mesh: { rpcRouter, agentSettings: () => normalizeNodeAgentSettings({ experimentalMeshEnabled: true }) },
  })
  cleanup.push(macHost.close)
  setActiveMeshDomain({ nodeHome: viewer.home, memberFingerprint: viewer.key, experimentalMeshEnabled: () => true, inMesh: () => true, offered: () => [] })
  const create = memberLinks.createMeshMemberLinks
  vi.spyOn(memberLinks, 'createMeshMemberLinks').mockImplementation(options => create({
    ...options,
    routesOf: member => member.key === mac.publicKeyFingerprint
      ? [{ id: 'mac', relayLegs: 0, open: () => new WebSocket(macHost.host.url.replace(/^http/, 'ws') + '/ws') }]
      : [],
  }))
  const host = new EnvironmentHost(viewer.home)
  cleanup.push(() => host.dispose())
  await host.memberLinks.current()!.sync()
  const remotes = async () => (await host.listEnvironments()).filter(item => item.kind === 'remote')
  const shared = async () => (await remotes()).filter(item => item.environmentId === server.environmentId)
  await vi.waitFor(async () => expect(await shared()).toMatchObject([{
    environmentId: server.environmentId, label: 'Build', sharedBy: 'Mac', meshOnly: true, state: 'connected',
  }]), { timeout: 5000 })
  expect(await remotes()).toHaveLength(direct ? 2 : 1)
  const { connectionId } = (await shared())[0]!
  expect(await host.listProjects(connectionId)).toMatchObject([{ path: '/srv/build' }])
  expect(calls).toContain('project.list')
  const gateway = host.connections.getGateway(server.environmentId)!
  const project = { environmentId: server.environmentId, projectId: 'build' }
  expect(await gateway.sessions.create({ project })).toEqual({ sessionId: 'server-session' })
  const client = host.connections.getClient(connectionId)!
  const { terminalId } = await client.terminalCreate({ cwd: '/srv/build' })
  const lease = await client.terminalAcquireControl(terminalId)
  await client.terminalWrite(terminalId, 'pwd', lease.leaseId, lease.generation)
  expect(calls).toContain('terminal.write')
  await expect(client.rpc('settings.get')).rejects.toMatchObject({ code: 'forbidden' })
  expect(calls).not.toContain('settings.get')
  if (direct) {
    // Losing the server must not retire the independent desktop environment.
    dropMeshPeerPaths(nodeHome, server.key)
    await vi.waitFor(async () => expect(await shared()).toMatchObject([{ connectionId, state: 'disconnected' }]), { timeout: 5000 })
    expect(await remotes()).toContainEqual(expect.objectContaining({ environmentId: mac.environmentId, state: 'connected' }))
    await expect(gateway.listProjects()).rejects.toThrow()
    connectServer()
    await vi.waitFor(async () => expect(await shared()).toMatchObject([{ connectionId, state: 'connected' }]), { timeout: 5000 })
  }
  const current = host.connections.getGateway(server.environmentId)!
  share(false)
  await vi.waitFor(async () => expect(await shared()).toEqual([]), { timeout: 5000 })
  await expect(current.listProjects()).rejects.toThrow()
}, 25_000)

/** A real CLI node paired with the Mac, which shares it with the viewer. */
async function sharedNode() {
  const shared = sharedServer()
  const { nodeHome, mac, viewer, server, userDataDir, root } = shared
  writeFileSync(join(server.home, 'config.json'), JSON.stringify({ agent: { experimentalMeshEnabled: true } }))
  const node = await startNodeRuntime({
    nodeHome: server.home, bindHost: '127.0.0.1', bindPort: 0, simulatedHarness: true,
    turnRunner: createSimulatedTurnRunner({ chunks: ['a', 'b', 'c'], delayMs: 60 }),
  })
  cleanup.push(() => node.stop())
  const macSide = new EnvironmentHost(join(root, 'mac-host'), { discoverLan: async () => [] })
  cleanup.push(() => macSide.dispose())
  const paired = await macSide.pairRemote({ baseUrl: node.server.url, pairingToken: node.auth.createPairingToken().token, label: 'Build' })
  // The active mesh domain here is the viewer's, so the Mac binds its pairing by hand, as it does on every connection.
  const bindMac = async () => {
    const link = macSide.connections.meshPeerLink(paired.connectionId)!
    await link.rpc('mesh.bind', { proof: signMeshBind(mac.privateKeyPem, {
      member: mac.publicKeyFingerprint, host: server.key, client: link.clientSessionId, meshId: meshStatus(nodeHome).meshId,
    }) })
  }
  await bindMac()
  const macHost = await startTestDesktopNode({
    userDataDir, projectDir: join(root, 'project'), listen: { bindPort: 0 },
    mesh: {
      rpcRouter: createMemberRpcRouter(id => macSide.phoneRouteTarget(id), { meshHome: () => nodeHome, pairedClients: true }),
      agentSettings: () => normalizeNodeAgentSettings({ experimentalMeshEnabled: true }),
    },
  })
  cleanup.push(macHost.close)
  setActiveMeshDomain({ nodeHome: viewer.home, memberFingerprint: viewer.key, experimentalMeshEnabled: () => true, inMesh: () => true, offered: () => [] })
  const create = memberLinks.createMeshMemberLinks
  vi.spyOn(memberLinks, 'createMeshMemberLinks').mockImplementation(options => create({
    ...options,
    routesOf: member => member.key === mac.publicKeyFingerprint
      ? [{ id: 'mac', relayLegs: 0, open: () => new WebSocket(macHost.host.url.replace(/^http/, 'ws') + '/ws') }]
      : [],
  }))
  const host = new EnvironmentHost(viewer.home)
  cleanup.push(() => host.dispose())
  const statuses: string[] = []
  const events: string[] = []
  host.onRemoteSessionActivity(event => statuses.push(`${event.activity.sessionId}:${event.activity.status}`))
  host.setAgentEventSink(event => events.push(event.type))
  await host.memberLinks.current()!.sync()
  const connectionId = `mesh-${server.key}`
  await vi.waitFor(async () => expect(await host.listEnvironments()).toContainEqual(expect.objectContaining({ connectionId, state: 'connected' })), { timeout: 5000 })
  const gateway = macSide.connections.getGateway(server.environmentId)!
  const project = await gateway.openProject!(root)
  const newSession = async () => (await gateway.sessions.create({ project: { environmentId: server.environmentId, projectId: project.projectId }, providerId: 'codex' })).sessionId
  const turn = async (sessionId: string) => {
    const resource = { environmentId: server.environmentId, sessionId }
    const lease = await gateway.sessions.acquireControl({ resource, ttlMs: 60_000 })
    await gateway.sessions.send({ session: resource, leaseId: lease.leaseId, generation: lease.generation, text: 'go', clientMessageId: `u-${Math.random()}` })
  }
  return { ...shared, node, macSide, macConnectionId: paired.connectionId, bindMac, host, connectionId, project, newSession, turn, statuses, events }
}

/** Runs a turn on the node from the Mac and waits until the viewer's sidebar saw it start and end. */
async function expectTurnInSidebar(shared: Awaited<ReturnType<typeof sharedNode>>, sessionId: string) {
  shared.statuses.length = 0
  await shared.turn(sessionId)
  await vi.waitFor(() => {
    expect(shared.statuses).toContain(`${sessionId}:streaming`)
    expect(shared.statuses.at(-1)).toBe(`${sessionId}:idle`)
  }, { timeout: 4000 })
}

it('streams a shared node session opened on the viewer, and keeps its sidebar state live', async () => {
  const shared = await sharedNode()
  const sessionId = await shared.newSession()
  await shared.host.openRemoteSession(shared.connectionId, {
    sessionId, projectPath: `remote:${shared.connectionId}:${shared.project.path}`, transcript: true,
  })
  await expectTurnInSidebar(shared, sessionId)
  await vi.waitFor(() => expect(shared.events).toContain('message_complete'))
}, 25_000)

it('follows the session list again after its share was changed', async () => {
  const shared = await sharedNode()
  const sessionId = await shared.newSession()
  await expectTurnInSidebar(shared, sessionId)
  // Given back before the viewer exchanges offers: its environment stays, only the subscription ends.
  shared.share(false)
  shared.share(true)
  await new Promise(resolve => setTimeout(resolve, 1500))
  expect(shared.host.connections.isConnected(shared.connectionId)).toBe(true)
  await expectTurnInSidebar(shared, sessionId)
}, 25_000)

it('retries the session list while the forwarding desktop is redialing the node', async () => {
  const shared = await sharedNode()
  const sessionId = await shared.newSession()
  await expectTurnInSidebar(shared, sessionId)
  const { connections } = shared.macSide
  ;(connections.getClient(shared.macConnectionId) as unknown as { ws: { terminate(): void } }).ws.terminate()
  await vi.waitFor(() => expect(connections.isConnected(shared.macConnectionId)).toBe(false))
  // Subscribing again now answers `unavailable`, and the viewer's own link stays up: only the retry brings it back.
  notifyMeshStepsRevoked(shared.nodeHome, shared.viewer.key, shared.server.key)
  await vi.waitFor(() => expect(connections.isConnected(shared.macConnectionId)).toBe(true), { timeout: 8000 })
  await shared.bindMac()
  // How soon the retry lands after the link is back depends on the machine, and a turn before it is not seen.
  await vi.waitFor(() => expectTurnInSidebar(shared, sessionId), { timeout: 12_000 })
}, 30_000)

it('reads and writes a shared node\'s settings only once access is passed on', async () => {
  const { host, connectionId, server, mac, viewer, nodeHome } = await sharedNode()
  const listed = async () => (await host.listEnvironments()).find(item => item.connectionId === connectionId)
  expect(await listed()).toMatchObject({ manageable: false })
  await expect(host.getRemoteAgentSettings(connectionId)).rejects.toMatchObject({ code: 'forbidden' })

  const grants = [{ capability: 'agent' }, { capability: 'access' }]
  expect(writeMeshGrants(server.home, { memberFingerprint: mac.publicKeyFingerprint, grants })).toEqual({ ok: true })
  recordMeshPeerReport(nodeHome, server.key, {
    offered: ['agent', 'access'], granted: ['agent', 'access'], chains: meshOfferChains(server.home, mac.publicKeyFingerprint),
  })
  expect(writeMeshGrants(nodeHome, { memberFingerprint: viewer.key, originMember: server.key, grants })).toEqual({ ok: true })
  await vi.waitFor(async () => expect(await listed()).toMatchObject({ manageable: true }), { timeout: 5000 })
  await host.patchRemoteAgentSettings(connectionId, { claude: { defaultEffort: 'high' } })
  expect(await host.getRemoteAgentSettings(connectionId)).toMatchObject({ claude: { defaultEffort: 'high' } })
}, 25_000)

it('lets a mesh phone use a device the desktop reaches only through the mesh, as far as it is passed on', async () => {
  const { nodeHome, mac, server, userDataDir, root, add } = sharedServer()
  const phone = add('Phone', 'phone')
  installMeshDocument(server.home, readMeshDocument(nodeHome)!)
  writeFileSync(join(server.home, 'config.json'), JSON.stringify({ agent: { experimentalMeshEnabled: true } }))
  const node = await startNodeRuntime({
    nodeHome: server.home, bindHost: '127.0.0.1', bindPort: 0, simulatedHarness: true,
    turnRunner: createSimulatedTurnRunner({ chunks: ['a', 'b'], delayMs: 30 }),
  })
  cleanup.push(() => node.stop())

  // The Mac has no pairing with the node: only its own mesh link.
  setActiveMeshDomain({ nodeHome, memberFingerprint: mac.publicKeyFingerprint, experimentalMeshEnabled: () => true, inMesh: () => true, offered: () => [] })
  const create = memberLinks.createMeshMemberLinks
  vi.spyOn(memberLinks, 'createMeshMemberLinks').mockImplementation(options => create({
    ...options,
    routesOf: member => member.key === server.key
      ? [{ id: 'node', relayLegs: 0, open: () => new WebSocket(node.server.url.replace(/^http/, 'ws') + '/ws') }]
      : [],
  }))
  const macSide = new EnvironmentHost(join(root, 'mac-host'), { discoverLan: async () => [] })
  cleanup.push(() => macSide.dispose())
  await macSide.memberLinks.current()!.sync()
  await vi.waitFor(async () => expect(await macSide.listEnvironments()).toContainEqual(
    expect.objectContaining({ environmentId: server.environmentId, meshOnly: true, state: 'connected' })), { timeout: 5000 })
  const macHost = await startTestDesktopNode({
    userDataDir, projectDir: join(root, 'project'), listen: { bindPort: 0 },
    mesh: {
      rpcRouter: createMemberRpcRouter((id, caller) => macSide.phoneRouteTarget(id, caller), { meshHome: () => nodeHome, pairedClients: true }),
      agentSettings: () => normalizeNodeAgentSettings({ experimentalMeshEnabled: true }),
    },
  })
  cleanup.push(macHost.close)
  const { environmentId } = server
  const projectDir = join(root, 'node-project')
  mkdirSync(projectDir)
  const open = (deviceId: string, member?: string) => encryptedPhone(cleanup, macHost.host.domain, 'lan', deviceId, [], {}, member)
  const member = await open('member', phone.key)
  const paired = await open('paired')
  const projects = (client: typeof member) => client.rpc('project.list', {}, { environmentId })
  const passOn = (capabilities: string[]) => expect(writeMeshGrants(nodeHome, {
    memberFingerprint: phone.key, originMember: server.key, grants: capabilities.map(capability => ({ capability })),
  })).toEqual({ ok: true })

  await expect(projects(member)).rejects.toMatchObject({ code: 'forbidden' })
  passOn(['agent'])
  await expect(projects(member)).resolves.toEqual([])
  // What another member grants this desktop is not part of a phone's pairing with it.
  await expect(projects(paired)).rejects.toMatchObject({ code: 'forbidden' })

  const { projectId } = await member.rpc<{ projectId: string }>('project.open', { path: projectDir }, { environmentId })
  const { sessionId } = await member.rpc<{ sessionId: string }>('session.create', { projectId, harnessId: 'claude' }, { environmentId })
  const loaded = await member.rpc<SessionLoadResult>('session.load', { sessionId }, { environmentId })
  const frames: SessionStreamFrame[] = []
  await member.subscribeTopics({
    afterSequence: loaded.cursor.sequence, epoch: loaded.cursor.epoch, versions: { [sessionId]: loaded.cursor.version },
    topics: [{ kind: 'session', environmentId, sessionId }],
  }, { onFrame: frame => frames.push(frame), onEnd: vi.fn() })
  const lease = await member.rpc<ControlLease>('session.acquireControl', { sessionId, ttlMs: 60_000 }, { environmentId })
  await member.rpc('session.send', { sessionId, leaseId: lease.leaseId, generation: lease.generation, text: 'go', clientMessageId: 'u1' }, { environmentId })
  await vi.waitFor(() => expect(JSON.stringify(frames)).toContain('message_complete'), { timeout: 5000 })

  passOn([])
  await expect(projects(member)).rejects.toMatchObject({ code: 'forbidden' })
}, 25_000)
