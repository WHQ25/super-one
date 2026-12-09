import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { RemoteUsage } from '@superone/shared/agent-types'
import type { AuthenticatedClient } from '../auth/auth-service'
import type { ProjectRegistry } from '../workspace/project-registry'
import type { ProviderStore } from '../provider/provider-store'
import type { HarnessManager } from '../session/harness-manager'
import type { NodeSessionRecord } from '@superone/runtime/session'
import type { RpcContext } from './handlers'

const mocks = vi.hoisted(() => ({
  readClaudeRateLimits: vi.fn(),
  getRateLimits: vi.fn(),
  getAccountUsage: vi.fn(),
  defaultProvider: vi.fn(),
  assertManaged: vi.fn(),
  readGatewayRateLimits: vi.fn(),
  readAntigravityCliUsage: vi.fn(),
  resolveHarnessService: vi.fn(),
  readLocalCursorUsage: vi.fn(),
}))

vi.mock('@superone/runtime/usage', async (importOriginal) => ({
  ...await importOriginal<typeof import('@superone/runtime/usage')>(),
  readClaudeRateLimits: mocks.readClaudeRateLimits,
  readGatewayRateLimits: mocks.readGatewayRateLimits,
  readAntigravityCliUsage: mocks.readAntigravityCliUsage,
  readLocalCursorUsage: mocks.readLocalCursorUsage,
}))
vi.mock('../provider/resolve-service', async (importOriginal) => ({
  ...await importOriginal<typeof import('../provider/resolve-service')>(),
  resolveHarnessService: mocks.resolveHarnessService,
}))
vi.mock('@superone/runtime/harness', async (importOriginal) => ({
  ...await importOriginal<typeof import('@superone/runtime/harness')>(),
  resolveAntigravityRuntime: () => ({ command: '/bin/agy' }),
}))
vi.mock('../session/claude-accounts', async (importOriginal) => ({
  ...await importOriginal<typeof import('../session/claude-accounts')>(),
  listNodeClaudeAccounts: async () => [{ credentialDir: '/acct/a', email: 'a@example.com', loggedIn: true }],
  nodeClaudeAccountStore: () => ({ assertManaged: mocks.assertManaged }),
}))
vi.mock('../session/default-api-provider', () => ({ nodeDefaultApiProviderId: mocks.defaultProvider }))
vi.mock('../session/codex-admin-service', () => ({
  createCodexAdminService: () => ({
    isBinaryReady: () => true,
    getRateLimits: mocks.getRateLimits,
    getAccountStatus: async () => ({ signedIn: true, email: 'c@example.com' }),
    getAccountUsage: mocks.getAccountUsage,
  }),
}))

const { dispatchHarnessUsageRpc } = await import('./harness-usage-handlers')
const { dispatchRpc } = await import('./handlers')

function context(sessions: Record<string, Partial<NodeSessionRecord>> = {}) {
  return {
    nodeHome: '/node',
    client: { clientSessionId: 'c1', deviceId: 'd1', scopes: ['session:read'], pairedAt: 0 } as unknown as AuthenticatedClient,
    projects: { get: (id: string) => id === 'p1' ? { projectId: 'p1', path: '/work/p1' } : null } as unknown as ProjectRegistry,
    sessions: { get: (id: string) => (sessions[id] ?? null) as NodeSessionRecord | null },
    harnesses: {} as HarnessManager,
    providers: { listBindings: () => [] } as unknown as ProviderStore,
    providerOptions: () => ({ experimentalClaudeOpenAiChatEnabled: false }),
  }
}

const usageOf = (res: Awaited<ReturnType<typeof dispatchHarnessUsageRpc>>) => (res?.result as { usage: RemoteUsage | null }).usage

describe('harness.usage on a node', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.readClaudeRateLimits.mockResolvedValue({ value: { windows: [{ label: '5h', usedPercent: 20, resetsAt: null }], extraUsage: null, planType: 'Max' } })
  })

  it('leaves other methods to the next family', async () => {
    expect(await dispatchHarnessUsageRpc('harness.options', {}, context())).toBeNull()
  })

  it('reports an unknown project', async () => {
    const res = await dispatchHarnessUsageRpc('harness.usage', { projectId: 'nope', harnessId: 'claude' }, context())
    expect(res?.error?.code).toBe('not_found')
  })

  it('reads the node default Claude account when the phone names none', async () => {
    mocks.defaultProvider.mockReturnValue('claude-account:/acct/a')
    const res = await dispatchHarnessUsageRpc('harness.usage', { projectId: 'p1', harnessId: 'claude' }, context())
    expect(mocks.assertManaged).toHaveBeenCalledWith('/acct/a')
    expect(mocks.readClaudeRateLimits).toHaveBeenCalledWith('/acct/a', { force: false })
    expect(usageOf(res)).toMatchObject({ kind: 'claude', account: 'a@example.com', planType: 'Max' })
  })

  it('reads the Codex account the session runs on, scoped to its thread', async () => {
    mocks.getRateLimits.mockResolvedValue({ primary: { usedPercent: 30, windowDurationMins: 300, resetsAt: null }, secondary: null, planType: 'plus' })
    mocks.getAccountUsage.mockResolvedValue(null)
    const ctx = context({ s1: { projectId: 'p1', apiProviderId: 'codex-account:b', providerResume: 'thread:t1' } })
    const res = await dispatchHarnessUsageRpc('harness.usage', { projectId: 'p1', harnessId: 'codex', sessionId: 's1', force: true }, ctx)
    expect(mocks.getRateLimits).toHaveBeenCalledWith('p1', 'codex-account:b', true)
    expect(mocks.getAccountUsage).toHaveBeenCalledWith('p1', 'codex-account:b', 't1', true)
    expect(usageOf(res)).toMatchObject({ kind: 'codex', account: 'c@example.com', windows: [{ label: '5h', usedPercent: 30 }] })
  })

  it('refuses a credential directory this node does not manage', async () => {
    mocks.assertManaged.mockImplementationOnce(() => { throw new Error('Unknown Claude account directory') })
    const res = await dispatchHarnessUsageRpc('harness.usage', { projectId: 'p1', harnessId: 'claude', apiProviderId: 'claude-account:/etc' }, context())
    expect(res?.error?.code).toBe('invalid_argument')
    expect(mocks.readClaudeRateLimits).not.toHaveBeenCalled()
  })

  it('ignores a session from another project', async () => {
    mocks.defaultProvider.mockReturnValue(null)
    const ctx = context({ s2: { projectId: 'other', apiProviderId: 'claude-account:/acct/x' } })
    await dispatchHarnessUsageRpc('harness.usage', { projectId: 'p1', harnessId: 'claude', sessionId: 's2' }, ctx)
    expect(mocks.assertManaged).not.toHaveBeenCalled()
    expect(mocks.readClaudeRateLimits).toHaveBeenCalledWith(null, { force: false })
  })

  it('is served through the node dispatcher', async () => {
    mocks.defaultProvider.mockReturnValue(null)
    const res = await dispatchRpc('harness.usage', { projectId: 'p1', harnessId: 'claude' }, { ...context(), settingsConfigPath: '/node/config.json' } as unknown as RpcContext)
    expect(usageOf(res)).toMatchObject({ kind: 'claude', planType: 'Max' })
  })

  it('reads a Claude gateway meter from the node credential', async () => {
    const service = { baseUrl: 'https://open.bigmodel.cn/api/anthropic', apiKey: 'k' }
    mocks.resolveHarnessService.mockReturnValue(service)
    mocks.readGatewayRateLimits.mockResolvedValue({ title: 'GLM', windows: [{ label: '5h', usedPercent: 10, resetsAt: null }], extraUsage: null, planType: 'Pro' })
    const res = await dispatchHarnessUsageRpc('harness.usage', { projectId: 'p1', harnessId: 'claude', apiProviderId: 'glm-1' }, context())
    expect(mocks.resolveHarnessService).toHaveBeenCalledWith(expect.anything(), 'claude', 'glm-1', { experimentalClaudeOpenAiChatEnabled: false })
    expect(mocks.readGatewayRateLimits).toHaveBeenCalledWith('glm-1', service, { force: false })
    expect(usageOf(res)).toMatchObject({ kind: 'provider', title: 'GLM', account: null })
  })

  it('reads Antigravity from the node CLI login', async () => {
    mocks.readAntigravityCliUsage.mockImplementation(async (request: { launch: () => Promise<unknown> }) => {
      expect(await request.launch()).toMatchObject({ command: '/bin/agy' })
      return { title: 'Antigravity', windows: [{ label: 'Gemini · 5 Hours', usedPercent: 40, resetsAt: null }], extraUsage: null, planType: null }
    })
    const res = await dispatchHarnessUsageRpc('harness.usage', { projectId: 'p1', harnessId: 'acp-antigravity' }, context())
    expect(usageOf(res)).toMatchObject({ kind: 'acp', title: 'Antigravity' })
  })

  it('has no meter for an Antigravity account the node does not manage', async () => {
    const res = await dispatchHarnessUsageRpc('harness.usage', { projectId: 'p1', harnessId: 'acp-antigravity', apiProviderId: 'antigravity-account:x' }, context())
    expect(usageOf(res)).toBeNull()
    expect(mocks.readAntigravityCliUsage).not.toHaveBeenCalled()
  })

  it('reads the node Cursor login for a Cursor session', async () => {
    mocks.readLocalCursorUsage.mockResolvedValue({ value: { windows: [{ label: 'Monthly', usedPercent: 47, resetsAt: null }], extraUsage: null, planType: 'Pro' } })
    const res = await dispatchHarnessUsageRpc('harness.usage', { projectId: 'p1', harnessId: 'cursor', force: true }, context())
    expect(mocks.readLocalCursorUsage).toHaveBeenCalledWith(true)
    expect(usageOf(res)).toMatchObject({ kind: 'provider', title: 'Cursor', planType: 'Pro' })
  })
})
