import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  queryCalls: [] as Array<Record<string, unknown>>,
  supportedModels: [{ value: 'claude-fable-5-2', displayName: 'Fable 5.2', description: 'Fable' }],
  bindings: new Map<string, { consumer: string; credentialId: string }>(),
  resolvedServices: new Map<string, Record<string, unknown>>(),
  claudeAccountConfigs: new Map<string, { extraEnv: Record<string, string> }>(),
  defaultClaudeAccountId: null as string | null,
  cachedResources: new Map<string, { resources: unknown; cacheKey: string | null }>(),
}))

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/superone-test' },
}))

vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
  query: vi.fn((opts: Record<string, unknown>) => {
    state.queryCalls.push(opts)
    return {
      async *[Symbol.asyncIterator]() {
        yield { type: 'result', subtype: 'success', total_cost_usd: 0, usage: {}, modelUsage: {} }
      },
      supportedModels: async () => state.supportedModels,
      accountInfo: async () => ({}),
      supportedCommands: async () => [],
      initializationResult: async () => ({ available_output_styles: [] }),
      close: vi.fn(),
    }
  }),
}))

vi.mock('../logger', () => ({
  default: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    transports: { file: { getFile: () => ({ path: '/tmp/test.log' }) } },
  },
}))

vi.mock('../app-settings-service', () => ({
  readAppSettings: () => ({ experimentalClaudeOpenAiChatEnabled: false }),
}))

vi.mock('../agent/discover-resources', () => ({
  discoverUserSkills: () => [],
  discoverUserCommands: () => [],
  discoverUserAgents: () => [],
  discoverCodexUserPrompts: () => [],
}))

vi.mock('../claude/claude-account-store', () => ({
  claudeAccountStore: () => ({ defaultProviderId: () => state.defaultClaudeAccountId }),
}))

vi.mock('../claude/claude-account-service', () => ({
  claudeAccountConfig: (id: string | null) => (id ? state.claudeAccountConfigs.get(id) ?? null : null),
}))

vi.mock('../agent/probe-cwd', () => ({
  resolveProbeCwd: () => '/tmp/probe',
}))

vi.mock('../codex/app-server-connection', () => ({
  getCodexProviderOverrideFor: () => null,
}))

vi.mock('../db/database', () => ({
  getCachedHarnessResources: (harnessId: string) => state.cachedResources.get(harnessId)?.resources ?? null,
  getHarnessResourceCacheMeta: (harnessId: string) => {
    const entry = state.cachedResources.get(harnessId)
    return entry ? { ageMs: 100, cacheKey: entry.cacheKey } : null
  },
  setCachedHarnessResources: (harnessId: string, resources: unknown, cacheKey: string | null) => {
    state.cachedResources.set(harnessId, { resources, cacheKey })
  },
  updateCachedHarnessResources: (harnessId: string, resources: unknown) => {
    const prev = state.cachedResources.get(harnessId)
    state.cachedResources.set(harnessId, { resources, cacheKey: prev?.cacheKey ?? null })
  },
}))

vi.mock('../providers/credential-store', () => ({
  getBinding: (consumer: string) => state.bindings.get(consumer),
}))

vi.mock('../providers/resolver', async () => {
  const actual = await vi.importActual<typeof import('../providers/resolver')>('../providers/resolver')
  return {
    ...actual,
    resolveChatService: (_harness: string, credentialId?: string | null) => {
      const id = credentialId ?? state.bindings.get('chat:claude')?.credentialId ?? null
      return id ? state.resolvedServices.get(id) ?? null : null
    },
  }
})

vi.mock('../session/agent-profiles', () => ({
  cachedHarnessModels: () => [],
}))

vi.mock('../shell-path', () => ({
  ensureShellPath: vi.fn(async () => {}),
}))

vi.mock('./resolve-runtime', () => ({
  tryResolveHarnessRuntime: () => '/usr/local/bin/claude',
}))

vi.mock('./resource-cache', async () => {
  const actual = await vi.importActual<typeof import('./resource-cache')>('./resource-cache')
  return {
    ...actual,
    harnessRuntimeCacheKey: (bin: string) => `${bin}|100|1`,
  }
})

import { createHarnessCatalog } from './harness-catalog'

describe('createHarnessCatalog.connectClaude', () => {
  beforeEach(() => {
    state.queryCalls = []
    state.bindings.clear()
    state.resolvedServices.clear()
    state.claudeAccountConfigs.clear()
    state.defaultClaudeAccountId = null
    state.cachedResources.clear()
  })

  it('passes custom provider env and settings.env when probing with apiProviderId', async () => {
    state.resolvedServices.set('cred-custom', {
      platformId: 'custom:1',
      brand: 'custom',
      planId: 'default',
      endpointId: 'anthropic',
      credentialId: 'cred-custom',
      task: 'chat',
      protocol: 'anthropic-messages',
      baseUrl: 'https://relay.example.com',
      apiKey: 'sk-custom',
      auth: 'api-key',
      models: [],
      extraEnv: { ANTHROPIC_DEFAULT_FABLE_MODEL: 'claude-fable-5-2' },
    })

    const catalog = createHarnessCatalog({} as never)
    const resources = await catalog.connectClaude(false, 'cred-custom')

    expect(resources.models.map((m) => m.id)).toContain('claude-fable-5-2')
    expect(state.queryCalls).toHaveLength(1)
    const options = state.queryCalls[0]!.options as {
      env: Record<string, string>
      settings: { env: Record<string, string> }
      settingsDelivery?: string
    }
    expect(options.settingsDelivery).toBe('initialize')
    expect(options.env.ANTHROPIC_BASE_URL).toBe('https://relay.example.com')
    expect(options.env.ANTHROPIC_API_KEY).toBe('sk-custom')
    expect(options.env.ANTHROPIC_DEFAULT_FABLE_MODEL).toBe('claude-fable-5-2')
    expect(options.settings.env).toEqual({
      ANTHROPIC_BASE_URL: 'https://relay.example.com',
      ANTHROPIC_API_KEY: 'sk-custom',
      ANTHROPIC_AUTH_TOKEN: '',
      ANTHROPIC_DEFAULT_FABLE_MODEL: 'claude-fable-5-2',
      CLAUDE_CODE_MODEL_CAPABILITIES: '-mid_conv_tool_change',
    })
  })

  it('uses bound chat:claude custom provider and invalidates cache when extraEnv changes', async () => {
    state.bindings.set('chat:claude', { consumer: 'chat:claude', credentialId: 'cred-bound' })
    state.resolvedServices.set('cred-bound', {
      platformId: 'custom:1',
      brand: 'custom',
      planId: 'default',
      endpointId: 'anthropic',
      credentialId: 'cred-bound',
      task: 'chat',
      protocol: 'anthropic-messages',
      baseUrl: 'https://relay.example.com',
      apiKey: 'sk-bound',
      auth: 'api-key',
      models: [],
      extraEnv: { ANTHROPIC_DEFAULT_FABLE_MODEL: 'claude-fable-5-1' },
    })

    const catalog = createHarnessCatalog({} as never)
    await catalog.connectClaude(false)
    expect(state.queryCalls).toHaveLength(1)
    expect(state.cachedResources.get('claude')?.cacheKey).toContain(':cred-bound:')

    await catalog.connectClaude(false)
    expect(state.queryCalls).toHaveLength(1)

    state.resolvedServices.set('cred-bound', {
      platformId: 'custom:1',
      brand: 'custom',
      planId: 'default',
      endpointId: 'anthropic',
      credentialId: 'cred-bound',
      task: 'chat',
      protocol: 'anthropic-messages',
      baseUrl: 'https://relay.example.com',
      apiKey: 'sk-bound',
      auth: 'api-key',
      models: [],
      extraEnv: { ANTHROPIC_DEFAULT_FABLE_MODEL: 'claude-fable-5-2' },
    })
    await catalog.connectClaude(false)
    expect(state.queryCalls).toHaveLength(2)
  })
})
