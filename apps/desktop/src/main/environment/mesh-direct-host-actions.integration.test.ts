import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import WebSocket from 'ws'
import { afterEach, expect, it, vi } from 'vitest'

const electron = vi.hoisted(() => ({ store: new Map<string, string>(), userData: '' }))
vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => { const id = `t-${electron.store.size}`; electron.store.set(id, value); return Buffer.from(id) },
    decryptString: (value: Buffer) => electron.store.get(value.toString())!,
  },
  app: { getPath: () => electron.userData },
}))
vi.mock('../logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() } }))

import { setCryptoBackend } from '@superone/relay-client'
import { nodeChannelCrypto } from '@superone/relay-client/node-crypto'
import { addMeshMember, createMesh, rawPublicKeyFromPem } from '@superone/runtime/mesh'
import { writeMeshGrants } from '@superone/runtime/mesh/delegations'
import * as memberLinks from '@superone/runtime/mesh/member-links'
import { resetMeshPeerLinksForTests } from '@superone/runtime/mesh/peer-links'
import { installMeshDocument, readMeshDocument } from '@superone/runtime/mesh/store'
import { loadOrCreateIdentity } from '@superone/runtime/server/identity'
import type { TurnRunner } from '@superone/runtime/session'
import { HOST_ACTION_TOOL_GROUPS } from '@superone/shared/environment'
import { startNodeRuntime } from '../../../../../apps/cli/src/runtime'
import { setActiveMeshDomain } from '../node-host/mesh-domain-ref'
import { EnvironmentHost } from './environment-host'
import { MeshEnvironmentClient } from './mesh-environment-client'

const cleanup: Array<() => unknown> = []
afterEach(async () => {
  while (cleanup.length) await cleanup.pop()!()
  setActiveMeshDomain(null)
  resetMeshPeerLinksForTests()
  electron.store.clear()
  vi.restoreAllMocks()
})

it('runs the tools of a session it controls over a member link straight to the node, before and after a drop', async () => {
  setCryptoBackend(nodeChannelCrypto())
  const root = mkdtempSync(join(tmpdir(), 'superone-mesh-direct-'))
  cleanup.push(() => rmSync(root, { recursive: true, force: true }))
  const dir = (name: string) => { const path = join(root, name); mkdirSync(path, { recursive: true }); return path }

  // A desktop and a node in one mesh, with no pairing between them.
  const viewerHome = dir('viewer')
  const viewer = loadOrCreateIdentity(viewerHome)
  createMesh(viewerHome, { name: 'Viewer', kind: 'desktop' })
  const nodeHome = dir('node')
  const node = loadOrCreateIdentity(nodeHome)
  addMeshMember(viewerHome, {
    name: 'Build', kind: 'node', key: node.publicKeyFingerprint, environmentId: node.environmentId,
    publicKey: Buffer.from(rawPublicKeyFromPem(node.publicKeyPem)).toString('hex'),
  })
  installMeshDocument(nodeHome, readMeshDocument(viewerHome)!)
  writeFileSync(join(nodeHome, 'config.json'), JSON.stringify({ agent: { experimentalMeshEnabled: true } }))
  expect(writeMeshGrants(nodeHome, { memberFingerprint: viewer.publicKeyFingerprint, grants: [{ capability: 'agent' }] })).toEqual({ ok: true })

  // The turn stays open: a tool is claimed only while one runs.
  const turnRunner: TurnRunner = ({ signal }) => new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
  })
  const runtime = await startNodeRuntime({ nodeHome, bindHost: '127.0.0.1', bindPort: 0, label: 'Build', simulatedHarness: true, turnRunner })
  cleanup.push(() => runtime.stop())

  setActiveMeshDomain({ nodeHome: viewerHome, memberFingerprint: viewer.publicKeyFingerprint, experimentalMeshEnabled: () => true, inMesh: () => true, offered: () => [] })
  const routes = () => [{ id: 'node', relayLegs: 0 as const, open: () => new WebSocket(`${runtime.server.url.replace(/^http/, 'ws')}/ws`) }]
  const create = memberLinks.createMeshMemberLinks
  vi.spyOn(memberLinks, 'createMeshMemberLinks').mockImplementation((input) => create({ ...input, routesOf: routes }))
  vi.spyOn(memberLinks, 'memberRoutesOf').mockImplementation(routes)
  electron.userData = dir('viewer-env')
  const ranOn: string[] = []
  const host = new EnvironmentHost(electron.userData, {
    hostActionPollWaitMs: 200,
    hostActionExecutor: async (_claimed, _signal, connectionId) => { ranOn.push(connectionId); return { outcome: 'succeeded', result: { ok: true } } },
  })
  cleanup.push(() => host.dispose())
  await host.memberLinks.current()!.sync()
  const connected = async () => {
    let connectionId = ''
    await vi.waitFor(async () => {
      const row = (await host.listEnvironments()).find((item) => item.environmentId === node.environmentId)
      expect(row).toMatchObject({ state: 'connected', meshOnly: true })
      connectionId = row!.connectionId
      expect(host.isHostActionConsumerRunning(connectionId)).toBe(true)
    }, { timeout: 10_000, interval: 50 })
    return connectionId
  }
  const connectionId = await connected()
  expect(host.connections.getClient(connectionId)).toBeInstanceOf(MeshEnvironmentClient)

  const { projectId } = await host.getGateway(node.environmentId)!.openProject(dir('project'))
  const { sessionId } = await host.createSession(connectionId, { projectId, harnessId: 'claude' }) as { sessionId: string }
  await host.sendSessionMessage(connectionId, { sessionId, projectPath: `remote:${connectionId}:project`, providerId: 'claude', text: 'go' } as never)
  const rename = () => runtime.sessions.requestHostAction({
    sessionId, toolName: 'session_rename', toolGroup: HOST_ACTION_TOOL_GROUPS.superone, args: { title: 'x' }, deadlineMs: 10_000,
  })
  expect(await rename()).toMatchObject({ state: 'succeeded' })

  // Also connected as a member the node asked for a tool: whichever connection claims it, it runs as the controller's.
  await host.connectMemberInvocation({ host: node.publicKeyFingerprint, connect: true })
  for (let i = 0; i < 6; i++) expect(await rename()).toMatchObject({ state: 'succeeded' })
  expect(new Set(ranOn)).toEqual(new Set([connectionId]))

  for (const { clientSessionId } of runtime.server.connectedClients()) runtime.server.closeSocketsForClient(clientSessionId)
  await vi.waitFor(() => expect(host.isHostActionConsumerRunning(connectionId)).toBe(false), { timeout: 5_000, interval: 10 })
  await host.memberLinks.current()!.sync()
  await connected()
  expect(await rename()).toMatchObject({ state: 'succeeded' })
}, 40_000)
