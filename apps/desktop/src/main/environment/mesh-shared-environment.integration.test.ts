import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import WebSocket from 'ws'
import { afterEach, expect, it, vi } from 'vitest'
import { setCryptoBackend } from '@superone/relay-client'
import { nodeChannelCrypto } from '@superone/relay-client/node-crypto'
import { addMeshMember, createMesh, rawPublicKeyFromPem } from '@superone/runtime/mesh'
import { meshOfferChains, writeMeshGrants } from '@superone/runtime/mesh/delegations'
import type { MeshMemberConnection } from '@superone/runtime/mesh/member-client'
import type { ExecutionEnvironmentDescriptor } from '@superone/shared/environment'
import * as memberLinks from '@superone/runtime/mesh/member-links'
import { createMemberRpcRouter } from '@superone/runtime/mesh/member-router'
import { dropMeshPeerPaths, recordMeshPeerReport, resetMeshPeerLinksForTests } from '@superone/runtime/mesh/peer-links'
import { installMeshDocument, readMeshDocument } from '@superone/runtime/mesh/store'
import { loadOrCreateIdentity } from '@superone/runtime/server/identity'
import { normalizeNodeAgentSettings } from '@superone/runtime/settings'
import { setActiveMeshDomain } from '../node-host/mesh-domain-ref'
import { startTestDesktopNode } from '../node-host/node-host-test-fixtures'
import { desktopNodeHostPaths } from '../node-host/paths'
import { meshAgentRoutes } from './mesh-agent-routes'
import { MeshAgentEnvironments } from './mesh-agent-environments'
import { EnvironmentHost } from './environment-host'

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
  const add = (name: string, kind: 'node' | 'desktop') => {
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
  return { nodeHome, mac, viewer, server, userDataDir, root, connectServer, share }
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
  const { link: update } = meshAgentRoutes(viewer.home, () => false, (key, route) => environments.update(key, route))
  const descriptor = (environmentId: string, nodePublicKeyFingerprint: string) =>
    ({ environmentId, nodePublicKeyFingerprint, capabilities: {} }) as ExecutionEnvironmentDescriptor
  const origin = descriptor(server.environmentId, server.key)
  const relay = descriptor(mac.environmentId, mac.publicKeyFingerprint)
  const rpc = vi.fn().mockResolvedValue(origin)
  const via = { memberKey: mac.publicKeyFingerprint, environmentId: mac.environmentId, rpc } as MeshMemberConnection
  const direct = { memberKey: server.key, environmentId: server.environmentId } as MeshMemberConnection
  update(via, relay)
  await vi.waitFor(() => expect(environments.records()).toMatchObject([{ label: 'Build ← Mac' }]))
  update(direct, origin)
  expect(environments.records()).toMatchObject([{ label: 'Build' }])
  update(direct, null)
  expect(environments.records()).toMatchObject([{ label: 'Build ← Mac' }])
  const late = Promise.withResolvers<ExecutionEnvironmentDescriptor>()
  rpc.mockReturnValueOnce(late.promise)
  update(via, relay)
  update(via, null)
  late.resolve(origin)
  await late.promise
  expect(environments.records()).toEqual([])
})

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
    environmentId: server.environmentId, label: expect.stringMatching(/Build.*Mac/), meshOnly: true, state: 'connected',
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
    await vi.waitFor(async () => expect(await remotes()).toMatchObject([{ environmentId: mac.environmentId }]), { timeout: 5000 })
    await expect(gateway.listProjects()).rejects.toThrow()
    connectServer()
    await vi.waitFor(async () => expect(await shared()).toMatchObject([{ connectionId }]), { timeout: 5000 })
  }
  const current = host.connections.getGateway(server.environmentId)!
  share(false)
  await vi.waitFor(async () => expect(await shared()).toEqual([]), { timeout: 5000 })
  await expect(current.listProjects()).rejects.toThrow()
}, 25_000)
