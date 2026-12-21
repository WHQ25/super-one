import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { openNodeDatabase } from '@superone/runtime/db'
import { HarnessManager } from '@superone/runtime/harness'
import type { RecentFolder } from '@superone/shared/agent-types'
import { MINIAPP_RPC_METHODS } from '@superone/shared/environment/miniapp-rpc'
import { NodeConnectionManager } from '../environment/node-connection-manager'
import { NodeCredentialStore } from '../environment/node-credential-store'
import { InProcessRpcClient } from '../environment/in-process-rpc-client'
import { createDesktopProjectsPort } from './desktop-projects-port'
import {
  AGENT_PROFILES,
  FakeSessionManager,
  memorySessionEdits,
  memoryStore,
  startDesktopNode,
  stopDesktopNode,
  testHarnessHooks,
} from './node-host-test-fixtures'

const dirs: string[] = []
const hosts: Awaited<ReturnType<typeof startDesktopNode>>[] = []
const managers: NodeConnectionManager[] = []

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

afterEach(async () => {
  for (const m of managers.splice(0)) m.disconnectAll()
  for (const h of hosts.splice(0)) await stopDesktopNode(h)
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe('DesktopNodeHost miniapps', () => {
  it('serves identical miniapp.* RPCs over InProcessRpcClient and authenticated controller WebSocket', async () => {
    const projectDir = tempDir('superone-node-miniapp-proj-')
    const userDataDir = tempDir('superone-node-miniapp-data-')
    const miniAppsHome = tempDir('superone-node-miniapp-home-')
    execFileSync('git', ['init', '-q', projectDir])

    const appDir = join(projectDir, '.superone', 'apps', 'desk-demo')
    mkdirSync(appDir, { recursive: true })
    writeFileSync(join(appDir, 'manifest.json'), JSON.stringify({
      appId: 'desk-demo',
      name: 'Desk Demo',
      main: 'node.mjs',
      apiVersion: 2,
      background: true,
    }))
    writeFileSync(join(appDir, 'index.html'), '<h1>Desk Demo</h1>')
    writeFileSync(join(appDir, 'node.mjs'), `
      export function activate(context) {
        context.rpc.handle('ping', async (params) => ({ pong: true, params, env: context.environment.environmentId }))
      }
    `)

    const folders: RecentFolder[] = [{ id: 'p1', path: projectDir, name: 'app', addedAt: '', lastOpened: new Date().toISOString() }]
    const projects = createDesktopProjectsPort({ list: () => folders, add: () => {} })
    const sessions = new FakeSessionManager()
    const store = memoryStore(() => projects.list())
    const harnesses = new HarnessManager(openNodeDatabase(':memory:'))
    harnesses.enableSimulatedOverlay()

    const host = await startDesktopNode(
      {
        userDataDir,
        miniAppsHome,
        label: 'Desktop B',
        appVersion: '2.0.0-test',
        sessions,
        rows: store.all,
        sessionEdits: memorySessionEdits(store, sessions),
        projects,
        harnesses,
        listAgentProfiles: () => AGENT_PROFILES,
        hooks: testHarnessHooks(),
      },
      { bindPort: 0 },
    )
    hosts.push(host)

    const localClient = new InProcessRpcClient(host.domain)

    const localDesc = (await localClient.rpc('environment.descriptor', {})) as {
      capabilities: { methods: string[] }
    }
    for (const method of MINIAPP_RPC_METHODS) {
      expect(localDesc.capabilities.methods, method).toContain(method)
    }

    const localList = (await localClient.rpc('miniapp.list', { projectId: 'p1' })) as { apps: Array<{ id: string }> }
    expect(localList.apps.map((a) => a.id)).toEqual(['desk-demo'])

    await localClient.rpc('miniapp.open', { projectId: 'p1', appId: 'desk-demo', clientId: 'local-1' })
    const localRpc = (await localClient.rpc('miniapp.rpc', {
      projectId: 'p1',
      appId: 'desk-demo',
      clientId: 'local-1',
      invocationId: 'loc-inv',
      method: 'ping',
      params: { from: 'local' },
    })) as { result: { pong: boolean; params: { from: string }; env: string } }
    expect(localRpc.result).toEqual({
      pong: true,
      params: { from: 'local' },
      env: host.domain.identity.environmentId,
    })

    const pairing = host.mintPairingToken()
    const manager = new NodeConnectionManager({ credentialStore: new NodeCredentialStore(tempDir('superone-desktop-a-')) })
    managers.push(manager)
    const { connectionId } = await manager.pairAndConnect({
      baseUrl: pairing.url,
      pairingToken: pairing.pairingToken,
      label: 'Desktop A',
      channel: pairing.channel,
    })
    const remoteClient = manager.getClient(connectionId)!

    const remoteDesc = (await remoteClient.rpc('environment.descriptor', {})) as {
      capabilities: { methods: string[] }
    }
    for (const method of MINIAPP_RPC_METHODS) {
      expect(remoteDesc.capabilities.methods, method).toContain(method)
    }

    const remoteRpc = (await remoteClient.rpc('miniapp.rpc', {
      projectId: 'p1',
      appId: 'desk-demo',
      clientId: 'remote-1',
      invocationId: 'rem-inv',
      method: 'ping',
      params: { from: 'remote' },
    })) as { result: { pong: boolean; params: { from: string }; env: string } }
    expect(remoteRpc.result).toEqual({
      pong: true,
      params: { from: 'remote' },
      env: host.domain.identity.environmentId,
    })

    const asset = (await remoteClient.rpc('miniapp.readAsset', {
      projectId: 'p1',
      appId: 'desk-demo',
      path: '/index.html',
    })) as { status: number; bodyBase64: string }
    expect(asset.status).toBe(200)
    expect(Buffer.from(asset.bodyBase64, 'base64').toString('utf-8')).toBe('<h1>Desk Demo</h1>')
  })
})
