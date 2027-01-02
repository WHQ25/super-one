import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LEGACY_SUBSCRIPTION_HARNESSES, type EnvironmentLiveStatus, type ExecutionEnvironmentDescriptor } from '@superone/shared/environment'
import { dispatchRpc } from './rpc-dispatch'
import type { RpcContext } from './rpc-context'
import type { NodeIdentity } from './identity'

const machine = { os: 'macOS 26.0', cpuModel: 'Apple M3 Max', cpuCores: 16, memoryBytes: 64 * 2 ** 30, gpus: ['Apple M3 Max'], toolchains: [{ name: 'git', version: '2.50.1' }] }
vi.mock('../machine/index', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getMachineInfo: async () => machine,
  sampleCpuPercent,
  sampleGpuLoad,
}))
const readSubscriptionUsage = vi.hoisted(() => vi.fn(async () => [{ harness: 'codex', account: null, planType: 'Pro 100', windows: [] }]))
const sampleGpuLoad = vi.hoisted(() => vi.fn(async () => [{ name: 'Apple M3 Max', percent: 12 }]))
const sampleCpuPercent = vi.hoisted(() => vi.fn(async () => 37))
vi.mock('../usage/index', () => ({ readSubscriptionUsage }))

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

function host(over: Partial<RpcContext> = {}): RpcContext {
  const dir = mkdtempSync(join(tmpdir(), 'node-context-'))
  dirs.push(dir)
  return {
    client: { clientSessionId: 'c1', scopes: ['environment:read'], devicePublicKeyFingerprint: 'fp', devicePublicKeyPem: 'pem' },
    identity: { environmentId: 'env-1', label: 'B', publicKeyFingerprint: 'fp' } as NodeIdentity,
    idempotency: { payloadHash: () => 'h', runExclusive: (_c, _o, _k, _h, execute) => execute() },
    leases: {} as RpcContext['leases'],
    settingsConfigPath: join(dir, 'config.json'),
    hooks: { isCodexBinaryOverrideRunnable: () => false, isClaudeBinaryOverrideRunnable: () => false, resolveReleaseVersion: () => '1.0.0' } as unknown as RpcContext['hooks'],
    capabilities: { coldSessionResume: false, turnReattach: false, hostActionV1: false },
    startedAt: 0,
    ...over,
  }
}

describe('node context for scheduling', () => {
  it('puts machine facts in the descriptor', async () => {
    const descriptor = (await dispatchRpc('environment.descriptor', {}, host())).result as ExecutionEnvironmentDescriptor
    expect(descriptor.machine).toEqual(machine)
  })

  it('reports free memory', async () => {
    const status = (await dispatchRpc('environment.status', {}, host())).result as EnvironmentLiveStatus
    expect(status.freeMemoryBytes).toBeGreaterThan(0)
  })

  it('samples cpu only when the caller asks', async () => {
    sampleCpuPercent.mockClear()
    const plain = (await dispatchRpc('environment.status', {}, host())).result as EnvironmentLiveStatus
    expect(plain.cpuPercent).toBeUndefined()
    expect(sampleCpuPercent).not.toHaveBeenCalled()
    const sampled = (await dispatchRpc('environment.status', { sampleCpu: true }, host())).result as EnvironmentLiveStatus
    expect(sampled.freeMemoryBytes).toBeGreaterThan(0)
    expect(sampled.cpuPercent).toBe(37)
  })

  it('reads the GPU load only when the caller asks', async () => {
    sampleGpuLoad.mockClear()
    const plain = (await dispatchRpc('environment.status', { sampleCpu: true }, host())).result as EnvironmentLiveStatus
    expect(plain).not.toHaveProperty('gpus')
    expect(sampleGpuLoad).not.toHaveBeenCalled()
    const sampled = (await dispatchRpc('environment.status', { sampleGpu: true }, host())).result as EnvironmentLiveStatus
    expect(sampled.gpus).toEqual([{ name: 'Apple M3 Max', percent: 12 }])
    expect(sampled).not.toHaveProperty('cpuPercent')
  })

  it('requires environment:read', async () => {
    const ctx = host()
    ctx.client = { ...ctx.client, scopes: [] }
    expect((await dispatchRpc('environment.status', {}, ctx)).error?.code).toBe('forbidden')
    expect((await dispatchRpc('environment.usage', {}, ctx)).error?.code).toBe('forbidden')
  })

  it('reads subscription usage with the host\'s Claude accounts, or the default login without them', async () => {
    const accounts = [{ credentialDir: '/a', label: 'me@example.com' }]
    const result = await dispatchRpc('environment.usage', { force: true }, host({ subscriptionUsage: { claudeAccounts: async () => accounts } }))
    expect(result.result).toEqual({ accounts: [{ harness: 'codex', account: null, planType: 'Pro 100', windows: [] }] })
    expect(readSubscriptionUsage).toHaveBeenLastCalledWith({ harnesses: new Set(LEGACY_SUBSCRIPTION_HARNESSES), claudeAccounts: accounts, antigravity: undefined, force: true, log: undefined })
    await dispatchRpc('environment.usage', {}, host())
    expect(readSubscriptionUsage).toHaveBeenLastCalledWith({ harnesses: new Set(LEGACY_SUBSCRIPTION_HARNESSES), claudeAccounts: undefined, antigravity: undefined, force: false, log: undefined })
  })

  it('keeps other subscriptions when a managed list fails and skips unrequested logins', async () => {
    const claudeAccounts = vi.fn(async () => { throw new Error('private host details') })
    const ctx = host({ subscriptionUsage: { claudeAccounts } })
    await dispatchRpc('environment.usage', { harnesses: ['codex'] }, ctx)
    expect(claudeAccounts).not.toHaveBeenCalled()
    const reply = await dispatchRpc('environment.usage', { harnesses: ['claude', 'codex'] }, ctx)
    expect(readSubscriptionUsage).toHaveBeenLastCalledWith(expect.objectContaining({ harnesses: new Set(['codex']) }))
    expect(reply.result).toMatchObject({ accounts: [{ harness: 'codex' }, { harness: 'claude', error: 'Account list unavailable.' }] })
  })

  it('lists newer subscription kinds only to a caller that names them', async () => {
    const launch = async () => null
    readSubscriptionUsage.mockResolvedValue([
      { harness: 'codex', account: null, planType: 'Pro 100', windows: [] },
      { harness: 'antigravity', account: null, planType: null, windows: [] },
    ] as never)
    const ctx = host({ subscriptionUsage: { antigravity: launch } })

    const legacy = await dispatchRpc('environment.usage', {}, ctx)
    expect(readSubscriptionUsage).toHaveBeenLastCalledWith(expect.objectContaining({ antigravity: undefined }))
    expect((legacy.result as { accounts: { harness: string }[] }).accounts.map((row) => row.harness)).toEqual(['codex'])

    const current = await dispatchRpc('environment.usage', { harnesses: ['codex', 'antigravity'] }, ctx)
    expect(readSubscriptionUsage).toHaveBeenLastCalledWith(expect.objectContaining({ antigravity: launch }))
    expect((current.result as { accounts: { harness: string }[] }).accounts.map((row) => row.harness)).toEqual(['codex', 'antigravity'])
  })
})
