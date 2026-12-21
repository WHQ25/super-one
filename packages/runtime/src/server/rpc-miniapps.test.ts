import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ALL_AUTH_SCOPES } from '@superone/shared/environment'
import { MINIAPP_RPC_METHODS } from '@superone/shared/environment/miniapp-rpc'
import { MiniAppRuntime } from '../miniapp/runtime'
import { dispatchRpc, SHARED_RPC_METHODS } from './rpc-dispatch'
import { openMiniAppEventsStream, openMiniAppHostsStream } from './topic-streams'
import { cancelMiniAppInvocationsForClient, MINIAPP_HANDLERS } from './rpc-miniapps'
import type { RpcContext } from './rpc-context'

const tempDirs: string[] = []
const runtimes: MiniAppRuntime[] = []

afterEach(async () => {
  for (const rt of runtimes.splice(0)) rt.dispose()
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

function makeContext(runtime: MiniAppRuntime, projectDir: string, scopes = [...ALL_AUTH_SCOPES]): RpcContext {
  return {
    client: {
      clientSessionId: 'client-1',
      scopes,
      devicePublicKeyFingerprint: 'fp',
      devicePublicKeyPem: 'pem',
    },
    identity: { environmentId: 'env-1', label: 'node', publicKeyFingerprint: 'fp' } as RpcContext['identity'],
    idempotency: {
      payloadHash: () => 'h',
      runExclusive: <T>(_c: string, _o: string, _k: string, _h: string, exec: () => Promise<T>) => exec(),
    },
    leases: {
      acquire: vi.fn(),
      renew: vi.fn(),
      release: vi.fn(),
      revoke: vi.fn(),
      assertValid: vi.fn(({ leaseId }) => {
        if (leaseId !== 'valid-lease') throw Object.assign(new Error('lease required'), { code: 'lease_required' })
      }),
    },
    projects: {
      list: () => [{ projectId: 'proj-1', path: projectDir, name: 'Demo', createdAt: 0 }],
      get: (id) => (id === 'proj-1' ? { projectId: 'proj-1', path: projectDir, name: 'Demo', createdAt: 0 } : null),
      open: vi.fn(),
      update: vi.fn(),
      remove: vi.fn(),
    },
    settingsConfigPath: '/tmp/none/config.json',
    hooks: {
      isCodexBinaryOverrideRunnable: () => false,
      isClaudeBinaryOverrideRunnable: () => false,
      resolveReleaseVersion: () => '2.0.0',
    } as RpcContext['hooks'],
    capabilities: { coldSessionResume: false, turnReattach: false, hostActionV1: false },
    startedAt: 0,
    idempotencyKey: 'idem-1',
    miniApps: runtime,
  }
}

describe('rpc-miniapps', () => {
  it('registers all 32 miniapp.* RPC methods in SHARED_RPC_METHODS', () => {
    for (const method of MINIAPP_RPC_METHODS) {
      expect(Object.hasOwn(MINIAPP_HANDLERS, method), method).toBe(true)
      expect(SHARED_RPC_METHODS.has(method), method).toBe(true)
    }
  })

  it('enforces scopes, leases, and project lookup through dispatchRpc', async () => {
    const root = await mkdtemp(join(tmpdir(), 's1-rpc-'))
    tempDirs.push(root)
    const home = join(root, 'home')
    const projectDir = join(root, 'proj')
    const appDir = join(projectDir, '.superone', 'apps', 'notes')
    await mkdir(appDir, { recursive: true })
    await writeFile(join(appDir, 'manifest.json'), JSON.stringify({
      appId: 'notes',
      name: 'Notes',
      main: 'node.mjs',
      apiVersion: 2,
      background: true,
    }))
    await writeFile(join(appDir, 'index.html'), '<h1>Notes</h1>')
    await writeFile(join(appDir, 'node.mjs'), `
      export function activate(context) {
        context.rpc.handle('ping', async () => ({ pong: true }))
      }
    `)

    const runtime = new MiniAppRuntime({
      environmentId: 'env-1',
      superoneHome: home,
      version: '2.0.0',
      resolveProjectDir: (id) => (id === 'proj-1' ? projectDir : null),
      listProjectDirs: () => [projectDir],
    })
    runtimes.push(runtime)

    const denied = await dispatchRpc('miniapp.list', { projectId: 'proj-1' }, makeContext(runtime, projectDir, []))
    expect(denied.error?.code).toBe('forbidden')

    const ctx = makeContext(runtime, projectDir)
    const missingProj = await dispatchRpc('miniapp.list', { projectId: 'unknown' }, ctx)
    expect(missingProj.error?.code).toBe('not_found')

    const listed = await dispatchRpc('miniapp.list', { projectId: 'proj-1' }, ctx)
    expect((listed.result as { apps: Array<{ id: string }> }).apps.map((a) => a.id)).toEqual(['notes'])

    const noLease = await dispatchRpc('miniapp.open', {
      projectId: 'proj-1',
      appId: 'notes',
      clientId: 'c1',
      sessionId: 's1',
    }, ctx)
    expect(noLease.error?.code).toBe('lease_required')

    const opened = await dispatchRpc('miniapp.open', {
      projectId: 'proj-1',
      appId: 'notes',
      clientId: 'c1',
      sessionId: 's1',
      leaseId: 'valid-lease',
      generation: '1',
    }, ctx)
    expect(opened.error).toBeUndefined()

    const rpcRes = await dispatchRpc('miniapp.rpc', {
      projectId: 'proj-1',
      appId: 'notes',
      clientId: 'c1',
      invocationId: 'inv-1',
      method: 'ping',
    }, ctx)
    expect(rpcRes.result).toEqual({ result: { pong: true } })

    const cancelSpy = vi.spyOn(runtime, 'cancelClient')
    cancelMiniAppInvocationsForClient(ctx, 'client-1')
    expect(cancelSpy).toHaveBeenCalledWith('client-1')
  })

  it('filters miniappHosts and miniapp event topic streams', () => {
    let hostsCb: ((hosts: Array<{ environmentId: string; projectId: string | null; appId: string; name: string; since: number; ready: boolean; background: boolean }>) => void) | undefined
    let eventCb: ((delivery: { projectId: string | null; appId: string; event: { type: 'miniapp_event'; event: string; payload?: unknown } }) => void) | undefined
    const pushedHosts: unknown[] = []
    const pushedEvents: unknown[] = []

    const hostsStream = openMiniAppHostsStream({
      source: { onHostsChanged: (cb) => { hostsCb = cb; return () => {} } },
      environmentId: 'env-1',
      topics: [{ kind: 'miniappHosts', environmentId: 'env-1' }],
      push: (ev) => pushedHosts.push(ev),
    })
    hostsCb?.([{ environmentId: 'env-1', projectId: 'p1', appId: 'a1', name: 'A1', since: 1, ready: true, background: false }])
    expect(pushedHosts).toHaveLength(1)
    hostsStream.setTopics([])
    hostsCb?.([])
    expect(pushedHosts).toHaveLength(1)
    hostsStream.close()

    const evStream = openMiniAppEventsStream({
      source: { onEvent: (cb) => { eventCb = cb; return () => {} } },
      environmentId: 'env-1',
      topics: [{ kind: 'miniapp', environmentId: 'env-1', instanceId: 'p1:a1' }],
      push: (instanceId, ev) => pushedEvents.push({ instanceId, ev }),
    })
    eventCb?.({ projectId: 'p1', appId: 'other', event: { type: 'miniapp_event', event: 'ignored' } })
    eventCb?.({ projectId: 'p1', appId: 'a1', event: { type: 'miniapp_event', event: 'hit', payload: 1 } })
    expect(pushedEvents).toEqual([{ instanceId: 'p1:a1', ev: { type: 'miniapp_event', event: 'hit', payload: 1 } }])
    evStream.close()
  })
})
