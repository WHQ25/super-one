import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { MiniAppHostInfo } from '@superone/shared/miniapp-types'
import { MiniAppHostManager } from './host-manager'
import { MiniAppStateStore } from './state'

const tempDirs: string[] = []
const managers: MiniAppHostManager[] = []
const stores: MiniAppStateStore[] = []

async function setupApp(opts?: { background?: boolean; code?: string; rpcTimeoutMs?: number }) {
  const root = await mkdtemp(join(tmpdir(), 's1-host-'))
  tempDirs.push(root)
  const home = join(root, 'home')
  const projectDir = join(root, 'project')
  const appDir = join(home, 'apps', 'demo')
  await mkdir(projectDir, { recursive: true })
  await mkdir(appDir, { recursive: true })
  const entryPath = join(appDir, 'node.mjs')
  await writeFile(entryPath, opts?.code ?? `
    export async function activate(context) {
      const removed = ['host', 'agent', 'layout', 'composer', 'locale', 'webview']
      const traps = {}
      for (const key of removed) {
        try {
          void context[key]
          traps[key] = 'missing-error'
        } catch (err) {
          traps[key] = err.message
        }
      }
      context.events.emit('activated', {
        environmentId: context.environment.environmentId,
        projectId: context.workspace.projectId,
        keys: Object.keys(context),
        traps,
      })
      context.clients.onConnect((client) => context.events.emit('client-connected', client))
      context.clients.onDisconnect((clientId) => context.events.emit('client-disconnected', { clientId }))
      context.rpc.handle('echo', async (params, ctx) => ({ params, clientId: ctx.clientId, sessionId: ctx.sessionId ?? null }))
      context.rpc.handle('fail', async () => { throw new Error('rpc-boom') })
      context.rpc.handle('unicast', async (params, ctx) => {
        context.events.emitTo(ctx.clientId, 'secret', params)
        return { sent: true }
      })
      context.rpc.handle('listClients', async () => context.clients.list())
      context.rpc.handle('stateTest', async (params) => {
        await context.workspaceState.update('w', params.w)
        await context.globalState.update('g', params.g)
        const w = await context.workspaceState.get('w')
        const g = await context.globalState.get('g')
        const wk = await context.workspaceState.keys()
        await context.workspaceState.update('w', undefined)
        const wkAfter = await context.workspaceState.keys()
        return { w, g, wk, wkAfter }
      })
      context.rpc.handle('waitAbort', async (_params, ctx) => new Promise((resolve) => {
        ctx.signal.addEventListener('abort', () => resolve({ aborted: true }), { once: true })
        setTimeout(() => resolve({ aborted: false }), 5000)
      }))
      context.tools.handle('greet', async (args, ctx) => ({
        hello: args.name,
        sessionId: ctx.session.sessionId,
      }))
      context.tools.handle('slow_tool', async (_args, ctx) => new Promise((resolve, reject) => {
        ctx.signal.addEventListener('abort', () => reject(new Error('tool-aborted')), { once: true })
        setTimeout(() => resolve({ ok: true }), 5000)
      }))
      context.setStatus('ready-status')
    }
  `)
  const events: Array<{ projectId: string | null; appId: string; event: string; payload?: unknown; targetClientId?: string }> = []
  const hostSnapshots: MiniAppHostInfo[][] = []
  const stateStore = new MiniAppStateStore(home)
  stores.push(stateStore)
  const manager = new MiniAppHostManager({
    environmentId: 'env-test',
    version: '2.0.0',
    stateStore,
    disconnectGraceMs: 60,
    rpcTimeoutMs: opts?.rpcTimeoutMs,
    onHostsChanged: (hosts) => hostSnapshots.push(hosts),
    onEvent: (projectId, appId, ev) => events.push({ projectId, appId, ...ev }),
  })
  managers.push(manager)
  const storagePaths = await stateStore.resolveStoragePaths(projectDir, 'demo')
  const startArgs = {
    environmentId: 'env-test',
    projectId: 'proj-1',
    projectDir,
    appId: 'demo',
    name: 'Demo',
    appPath: appDir,
    entryPath,
    background: opts?.background ?? false,
    devLogs: true,
    ...storagePaths,
  }
  return { manager, stateStore, startArgs, events, hostSnapshots }
}

afterEach(async () => {
  for (const m of managers.splice(0)) m.stopAll()
  for (const s of stores.splice(0)) s.closeAll()
  await new Promise((resolve) => setTimeout(resolve, 100))
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('MiniAppHostManager real fork lifecycle', () => {
  it('runs v2 context, getter traps, RPC, unicast/broadcast events, SQLite state, and tools', async () => {
    const { manager, startArgs, events } = await setupApp({ background: true })
    manager.startHost(startArgs)
    manager.attachClient('proj-1', 'demo', { clientId: 'c1', sessionId: 's1', surface: 'desktop', clientSessionId: 'cs-1' })

    const echoed = await manager.callRpc({
      projectId: 'proj-1',
      appId: 'demo',
      invocationId: 'inv-1',
      method: 'echo',
      params: { x: 42 },
      clientId: 'c1',
      sessionId: 's1',
      clientSessionId: 'cs-1',
    })
    expect(echoed).toEqual({ params: { x: 42 }, clientId: 'c1', sessionId: 's1' })

    const activated = events.find((e) => e.event === 'activated')
    expect(activated).toBeDefined()
    const payload = activated!.payload as { environmentId: string; projectId: string; keys: string[]; traps: Record<string, string> }
    expect(payload.environmentId).toBe('env-test')
    expect(payload.projectId).toBe('proj-1')
    for (const removed of ['host', 'agent', 'layout', 'composer', 'locale', 'webview']) {
      expect(payload.keys).not.toContain(removed)
      expect(payload.traps[removed]).toMatch(/removed in Mini-App API v2/i)
    }

    await expect(manager.callRpc({
      projectId: 'proj-1',
      appId: 'demo',
      invocationId: 'inv-fail',
      method: 'fail',
      clientId: 'c1',
    })).rejects.toThrow('rpc-boom')

    await manager.callRpc({
      projectId: 'proj-1',
      appId: 'demo',
      invocationId: 'inv-uni',
      method: 'unicast',
      params: { token: 'abc' },
      clientId: 'c1',
    })
    expect(events.some((e) => e.event === 'secret' && e.targetClientId === 'c1')).toBe(true)

    const clients = await manager.callRpc({
      projectId: 'proj-1',
      appId: 'demo',
      invocationId: 'inv-clients',
      method: 'listClients',
      clientId: 'c1',
    })
    expect(clients).toEqual([{ clientId: 'c1', sessionId: 's1', surface: 'desktop' }])

    const stateRes = await manager.callRpc({
      projectId: 'proj-1',
      appId: 'demo',
      invocationId: 'inv-state',
      method: 'stateTest',
      params: { w: { a: 1 }, g: 'global' },
      clientId: 'c1',
    })
    expect(stateRes).toEqual({ w: { a: 1 }, g: 'global', wk: ['w'], wkAfter: [] })

    const toolRes = await manager.executeTool('proj-1', 'demo', 'greet', { name: 'World' }, 's1')
    expect(toolRes).toEqual({ hello: 'World', sessionId: 's1' })
  })

  it('aborts in-flight RPC on cancel, timeout, and client disconnect; releases non-background host after grace', async () => {
    const { manager, startArgs, events } = await setupApp({ background: false, rpcTimeoutMs: 400 })
    manager.startHost(startArgs)
    manager.attachClient('proj-1', 'demo', { clientId: 'c1', surface: 'desktop', clientSessionId: 'cs-1' })

    const earlyCancelled = manager.callRpc({
      projectId: 'proj-1',
      appId: 'demo',
      invocationId: 'inv-early',
      method: 'waitAbort',
      clientId: 'c1',
      clientSessionId: 'cs-1',
    })
    manager.cancelRpc('proj-1', 'demo', 'inv-early')
    await expect(earlyCancelled).rejects.toThrow('RPC cancelled')

    const cancelled = manager.callRpc({
      projectId: 'proj-1',
      appId: 'demo',
      invocationId: 'inv-abort',
      method: 'waitAbort',
      clientId: 'c1',
      clientSessionId: 'cs-1',
    })
    setTimeout(() => manager.cancelRpc('proj-1', 'demo', 'inv-abort'), 50)
    await expect(cancelled).rejects.toThrow('RPC cancelled')

    const timedOut = manager.callRpc({
      projectId: 'proj-1',
      appId: 'demo',
      invocationId: 'inv-timeout',
      method: 'waitAbort',
      clientId: 'c1',
      clientSessionId: 'cs-1',
    })
    await expect(timedOut).rejects.toThrow(/timed out/)

    const disconnectRpc = manager.callRpc({
      projectId: 'proj-1',
      appId: 'demo',
      invocationId: 'inv-disc',
      method: 'waitAbort',
      clientId: 'c1',
      clientSessionId: 'cs-1',
    })
    setTimeout(() => manager.cancelClientInvocations('cs-1'), 50)
    await expect(disconnectRpc).rejects.toThrow('Client disconnected')

    await new Promise((resolve) => setTimeout(resolve, 150))
    expect(events.some((e) => e.event === 'client-disconnected')).toBe(true)
    expect(manager.listHosts()).toHaveLength(0)

    const respawned = await manager.executeTool('proj-1', 'demo', 'greet', { name: 'Back' }, 's2')
    expect(respawned).toEqual({ hello: 'Back', sessionId: 's2' })

    manager.stopHost('proj-1', 'demo')
    expect(manager.listHosts()).toHaveLength(0)
    await expect(manager.executeTool('proj-1', 'demo', 'greet', { name: 'Gone' }, 's2')).rejects.toThrow(/not running/)
  })
})
