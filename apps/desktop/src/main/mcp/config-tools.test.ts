import { beforeEach, describe, expect, it, vi } from 'vitest'

const { getDbMock } = vi.hoisted(() => ({
  getDbMock: vi.fn(),
}))

vi.mock('../db/database', () => ({
  getDb: getDbMock,
  maskApiKey: (key: string) => (key.length <= 6 ? '***' : '***' + key.slice(-6)),
}))

vi.mock('../logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

// A working key store: on macOS an unavailable one refuses to write secrets
// (see crypto/secret-store.ts), which is not what these cases exercise.
vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => Buffer.from(s),
    decryptString: (b: Buffer) => b.toString(),
  },
}))

import { CONFIG_APPLY_FIELD, type AgentEvent } from '@superone/shared/agent-types'
import { configApplyHandler, configReadHandler, rejectConfigConfirm, resolveConfigConfirm } from './config-tools'
import type { BuiltInSuperoneToolDeps } from './superone-mcp-builtins'

function createMockDb() {
  const runMock = vi.fn().mockReturnValue({ changes: 1 })
  const getMock = vi.fn()
  const allMock = vi.fn().mockReturnValue([])
  const prepareMock = vi.fn().mockReturnValue({ run: runMock, get: getMock, all: allMock })
  getDbMock.mockReturnValue({ prepare: prepareMock })
  return { prepareMock, runMock, getMock, allMock }
}

function makeDepsNoProject(emitHostEvent: (event: AgentEvent) => void): BuiltInSuperoneToolDeps {
  return {
    notifyDevAppReady: vi.fn(),
    sessionId: 'sess-1',
    sessionHost: {
      getSession: () => ({ setTitle: vi.fn(), projectPath: null, emitHostEvent }),
    },
    applyAppSettings: vi.fn(),
  }
}

function parseResult(result: { content: Array<{ text: string }> }): Record<string, unknown> {
  return JSON.parse(result.content[0].text) as Record<string, unknown>
}

function capturedRequestId(emitHostEvent: ReturnType<typeof vi.fn>): string {
  const event = emitHostEvent.mock.calls[0][0] as { request: { requestId: string } }
  return event.request.requestId
}

describe('config_apply — ai-provider / custom-platform resources (global, not project-scoped)', () => {
  beforeEach(() => {
    getDbMock.mockReset()
  })

  it('creates a credential with no active project and masks the secret in the result', async () => {
    const { runMock, getMock } = createMockDb()
    getMock.mockReturnValue({
      id: 'cred-1',
      platform_id: 'zhipu-cn',
      plan_id: 'default',
      name: 'My Key',
      secret: 'sk-abcdef123456',
      secret_env: '',
      overrides_json: '{}',
      notes: '',
      sort_order: 0,
    })

    const emitHostEvent = vi.fn()
    const deps = makeDepsNoProject(emitHostEvent)

    const handlerPromise = configApplyHandler(
      {
        resource: {
          resource: 'ai-provider',
          operation: 'create',
          values: { platformId: 'zhipu-cn', planId: 'default', name: 'My Key', secret: 'sk-abcdef123456' },
        },
      },
      deps,
    )

    expect(emitHostEvent).toHaveBeenCalledTimes(1)
    const requestId = capturedRequestId(emitHostEvent)
    resolveConfigConfirm(requestId, 'accept', {
      [CONFIG_APPLY_FIELD]: JSON.stringify({ platformId: 'zhipu-cn', planId: 'default', name: 'My Key', secret: 'sk-abcdef123456' }),
    })

    const result = parseResult(await handlerPromise)
    expect(result.status).toBe('applied')
    const record = result.record as Record<string, unknown>
    expect(record.secret).toBe('***123456')
    // Stored encrypted, never as the raw key.
    expect(runMock.mock.calls[0]).toContain(`enc:v1:${Buffer.from('sk-abcdef123456').toString('base64')}`)
    expect(runMock.mock.calls[0]).not.toContain('sk-abcdef123456')
  })

  it('merges one model-mapping slot into a credential override, leaving the other overrides intact', async () => {
    const { allMock, getMock, runMock } = createMockDb()
    const row = {
      id: 'cred-1',
      platform_id: 'zhipu-cn',
      plan_id: 'coding',
      name: 'My Key',
      secret: 'sk-abcdef123456',
      secret_env: '',
      overrides_json: JSON.stringify({
        anthropic: { extraEnv: { KEEP_ME: '1' }, modelMapping: { opus: { id: 'glm-4.5' } } },
      }),
      notes: '',
      sort_order: 0,
    }
    allMock.mockReturnValue([row])
    getMock.mockReturnValue(row)

    const emitHostEvent = vi.fn()
    const deps = makeDepsNoProject(emitHostEvent)

    const handlerPromise = configApplyHandler(
      {
        resource: {
          resource: 'ai-provider',
          operation: 'update',
          recordId: 'cred-1',
          // zhipu-cn/coding has anthropic + openai endpoints — must name the target.
          values: { endpointId: 'anthropic', modelMapping: { sonnet: { id: 'glm-4.6' } } },
        },
      },
      deps,
    )

    const event = emitHostEvent.mock.calls[0][0] as {
      request: { requestId: string; configConfirm: { resource: { context: { endpointId?: string }; fields: Array<{ key: string; type: string; currentValue: unknown }> } } }
    }
    expect(event.request.configConfirm.resource.context.endpointId).toBe('anthropic')
    expect(event.request.configConfirm.resource.fields[0].type).toBe('model-mapping')
    expect(event.request.configConfirm.resource.fields[0].currentValue).toEqual({ opus: { id: 'glm-4.5' } })

    resolveConfigConfirm(event.request.requestId, 'accept', {
      [CONFIG_APPLY_FIELD]: JSON.stringify({
        endpointId: 'anthropic',
        modelMapping: { sonnet: { id: 'glm-4.6' } },
      }),
    })

    const result = parseResult(await handlerPromise)
    expect(result.status).toBe('applied')
    // Positional, so adding a column shifts it — find the overrides payload by shape instead.
    const savedOverrides = JSON.parse(
      (runMock.mock.calls.at(-1)! as unknown[]).find(
        (a): a is string => typeof a === 'string' && a.includes('"modelMapping"'),
      )!,
    ) as Record<string, Record<string, unknown>>
    expect(savedOverrides.anthropic.modelMapping).toEqual({ opus: { id: 'glm-4.5' }, sonnet: { id: 'glm-4.6' } })
    expect(savedOverrides.anthropic.extraEnv).toEqual({ KEEP_ME: '1' })
  })

  it('derives the endpoints of a new custom platform from a base URL and a capability selection', async () => {
    createMockDb()
    const values = {
      name: 'My Relay',
      baseUrl: 'https://relay.example.com',
      capabilities: { protocols: ['openai-chat', 'openai-images'] },
    }

    const emitHostEvent = vi.fn()
    const deps = makeDepsNoProject(emitHostEvent)

    const handlerPromise = configApplyHandler(
      { resource: { resource: 'custom-platform', operation: 'create', values } },
      deps,
    )

    const requestId = capturedRequestId(emitHostEvent)
    resolveConfigConfirm(requestId, 'accept', { [CONFIG_APPLY_FIELD]: JSON.stringify(values) })

    const result = parseResult(await handlerPromise)
    expect(result.status).toBe('applied')
    const record = result.record as { id: string; plans: Array<{ baseUrl: string; endpoints: Array<{ protocols: string[] }> }> }
    expect(record.id.startsWith('custom:')).toBe(true)
    // The base URL is the plan's; the endpoint says only which wires it speaks.
    expect(record.plans[0].baseUrl).toBe('https://relay.example.com')
    expect(record.plans[0].endpoints).toHaveLength(1)
    expect(record.plans[0].endpoints[0].protocols).toEqual(['openai-chat', 'openai-images'])
  })

  it('merges a single env var into a custom platform without disturbing its other settings', async () => {
    const { allMock, runMock } = createMockDb()
    const existing = {
      id: 'custom:relay',
      brand: 'custom',
      name: 'My Relay',
      plans: [
        {
          id: 'api',
          name: 'API',
          auth: 'api-key',
          endpoints: [
            {
              id: 'openai',
              baseUrl: 'https://relay.example.com/v1',
              protocols: ['openai-chat'],
              defaults: { extraEnv: { KEEP_ME: '1', API_TIMEOUT_MS: '60000' } },
            },
          ],
        },
      ],
    }
    allMock.mockReturnValue([{ id: existing.id, definition_json: JSON.stringify(existing) }])

    const emitHostEvent = vi.fn()
    const deps = makeDepsNoProject(emitHostEvent)

    const handlerPromise = configApplyHandler(
      {
        resource: {
          resource: 'custom-platform',
          operation: 'update',
          recordId: 'custom:relay',
          values: { extraEnv: { API_TIMEOUT_MS: '120000' } },
        },
      },
      deps,
    )

    const confirmEvent = emitHostEvent.mock.calls[0][0] as {
      request: { requestId: string; configConfirm: { resource: { fields: Array<{ key: string; type: string; currentValue: unknown; proposedValue: unknown }> } } }
    }
    const field = confirmEvent.request.configConfirm.resource.fields[0]
    expect(field.key).toBe('extraEnv')
    expect(field.type).toBe('env')
    expect(field.currentValue).toEqual({ KEEP_ME: '1', API_TIMEOUT_MS: '60000' })
    expect(field.proposedValue).toEqual({ API_TIMEOUT_MS: '120000' })

    resolveConfigConfirm(confirmEvent.request.requestId, 'accept', {
      [CONFIG_APPLY_FIELD]: JSON.stringify({ extraEnv: { API_TIMEOUT_MS: '120000' } }),
    })

    const result = parseResult(await handlerPromise)
    expect(result.status).toBe('applied')
    const saved = JSON.parse(runMock.mock.calls.at(-1)![1] as string) as typeof existing
    expect(saved.plans[0].endpoints[0].defaults.extraEnv).toEqual({ KEEP_ME: '1', API_TIMEOUT_MS: '120000' })
    expect(saved.plans[0].endpoints[0].baseUrl).toBe('https://relay.example.com/v1')
  })

  it('rejects a field key that is not part of the resource schema', async () => {
    createMockDb()
    const emitHostEvent = vi.fn()
    const deps = makeDepsNoProject(emitHostEvent)

    const result = parseResult(
      await configApplyHandler(
        { resource: { resource: 'custom-platform', operation: 'create', values: { name: 'x', plans: [] } } },
        deps,
      ),
    )

    expect(result.status).toBe('error')
    expect(String(result.message)).toContain('plans')
    expect(emitHostEvent).not.toHaveBeenCalled()
  })

  it('lists ai-provider records as an identity index rather than dumping every record', () => {
    const { allMock } = createMockDb()
    allMock.mockReturnValue([])
    const deps = makeDepsNoProject(vi.fn())

    const result = parseResult(configReadHandler({ domain: 'ai-provider' }, deps))
    expect(result.resource).toBe('ai-provider')
    expect(result.records).toEqual([])
    expect(String(result.hint)).toContain('recordId')
  })
})

describe('config_apply — keys entered in the dialog', () => {
  const ROW = {
    id: 'cred-1', platform_id: 'zhipu-cn', plan_id: 'coding', name: 'My Key',
    secret: 'sk-abcdef123456', secret_env: '', overrides_json: '{}', notes: '', sort_order: 0,
  }
  const CREATE = { platformId: 'zhipu-cn', planId: 'coding', name: 'My Key' }
  const encrypted = (key: string) => `enc:v1:${Buffer.from(key).toString('base64')}`

  beforeEach(() => {
    getDbMock.mockReset()
  })

  function propose(
    resource: string,
    operation: 'create' | 'update',
    values: Record<string, unknown>,
  ) {
    const db = createMockDb()
    db.allMock.mockReturnValue([ROW])
    db.getMock.mockReturnValue(ROW)
    const emitHostEvent = vi.fn()
    const pending = configApplyHandler(
      { resource: { resource, operation, values, ...(operation === 'update' ? { recordId: 'cred-1' } : {}) } },
      makeDepsNoProject(emitHostEvent),
    )
    const { request } = emitHostEvent.mock.calls[0][0] as {
      request: { requestId: string; configConfirm: { resource: { fields: Array<{ key: string; secret?: boolean; proposedValue: unknown }> } } }
    }
    const fields = request.configConfirm.resource.fields
    return {
      ...db,
      fields,
      accept: async (edits: Record<string, unknown>) => {
        const proposed = Object.fromEntries(fields.map((f) => [f.key, f.proposedValue]))
        resolveConfigConfirm(request.requestId, 'accept', { [CONFIG_APPLY_FIELD]: JSON.stringify({ ...proposed, ...edits }) })
        return (await pending).content[0].text
      },
    }
  }

  it('asks for a key the agent left out, stores it, and returns only a masked value', async () => {
    const { fields, accept, runMock } = propose('ai-provider', 'create', CREATE)
    expect(fields.find((f) => f.key === 'secret')).toMatchObject({ secret: true, proposedValue: '' })

    const text = await accept({ secret: 'sk-typed-by-the-user' })

    expect(runMock.mock.calls[0]).toContain(encrypted('sk-typed-by-the-user'))
    expect(text).not.toContain('sk-typed-by-the-user')
    expect(JSON.parse(text)).toMatchObject({ status: 'applied' })
    expect(JSON.parse(text).hint).toBeUndefined()
  })

  it('asks for the first key of a new custom platform', () => {
    const { fields } = propose('custom-platform', 'create', {
      name: 'Relay', baseUrl: 'https://relay.example.com', capabilities: { protocols: ['openai-chat'] },
    })
    expect(fields.find((f) => f.key === 'apiKey')).toMatchObject({ secret: true, proposedValue: '' })
  })

  it('does not ask for a key that is read from an environment variable', () => {
    const { fields } = propose('ai-provider', 'create', { ...CREATE, secretEnv: 'ZHIPU_KEY' })
    expect(fields.some((f) => f.key === 'secret')).toBe(false)
  })

  it('creates without a key when the user leaves it empty, and tells the agent', async () => {
    const result = JSON.parse(await propose('ai-provider', 'create', CREATE).accept({ secret: '  ' }))
    expect(result.status).toBe('applied')
    expect(result.applied.find((c: { key: string }) => c.key === 'secret').newValue).toBe('')
    expect(result.hint).toContain('no key was saved')
  })

  it('does not ask for the key on an update that does not change it', () => {
    const { fields } = propose('ai-provider', 'update', { name: 'Renamed' })
    expect(fields.map((f) => f.key)).toEqual(['name'])
  })

  it('keeps the stored key when an update leaves it empty', async () => {
    const { accept, runMock } = propose('ai-provider', 'update', { name: 'Renamed', secret: '' })
    const result = JSON.parse(await accept({}))
    expect(result.status).toBe('applied')
    expect(result.applied.map((c: { key: string }) => c.key)).toEqual(['name'])
    expect(result.hint).toContain('stored value was kept')
    expect(runMock.mock.calls[0]).toContain(ROW.secret)
  })

  it('writes nothing when an update only asked for a key and got none', async () => {
    const { accept, runMock } = propose('ai-provider', 'update', { secret: '' })
    expect(JSON.parse(await accept({})).status).toBe('cancelled')
    expect(runMock).not.toHaveBeenCalled()
  })
})

describe('config_apply — confirmation dialog lifecycle', () => {
  beforeEach(() => {
    getDbMock.mockReset()
  })

  function startPendingConfirm(emitHostEvent: ReturnType<typeof vi.fn>) {
    createMockDb()
    return configApplyHandler(
      {
        resource: {
          resource: 'ai-provider',
          operation: 'create',
          values: { platformId: 'zhipu-cn', planId: 'default', name: 'My Key', secret: 'sk-abcdef123456' },
        },
      },
      makeDepsNoProject(emitHostEvent),
    )
  }

  function resolvedEvents(emitHostEvent: ReturnType<typeof vi.fn>): AgentEvent[] {
    return emitHostEvent.mock.calls
      .map((call) => call[0] as AgentEvent)
      .filter((event) => event.type === 'interaction_resolved')
  }

  it('dismisses the prompt in the UI when the confirmation times out', async () => {
    vi.useFakeTimers()
    try {
      const emitHostEvent = vi.fn()
      const handlerPromise = startPendingConfirm(emitHostEvent)
      const requestId = capturedRequestId(emitHostEvent)

      await vi.advanceTimersByTimeAsync(10 * 60_000 + 1)

      expect(resolvedEvents(emitHostEvent)).toEqual([
        { type: 'interaction_resolved', interactionType: 'permission', requestId, approved: false },
      ])
      const result = parseResult(await handlerPromise)
      // Timeout is a neutral cancel (same as session_cleanup / collab), not a tool error.
      expect(result.status).toBe('cancelled')
      expect(String(result.message)).toContain('timed out')
    } finally {
      vi.useRealTimers()
    }
  })

  it('dismisses the prompt in the UI when the pending confirmation is cancelled', async () => {
    const emitHostEvent = vi.fn()
    const handlerPromise = startPendingConfirm(emitHostEvent)
    const requestId = capturedRequestId(emitHostEvent)

    expect(rejectConfigConfirm(requestId, 'User cancelled')).toBe(true)

    expect(resolvedEvents(emitHostEvent)).toEqual([
      { type: 'interaction_resolved', interactionType: 'permission', requestId, approved: false },
    ])
    // Abort/reject maps to cancelled without isError so the tool card is not "failed".
    expect(parseResult(await handlerPromise).status).toBe('cancelled')
  })

  it('dismisses the prompt in the UI when the user answers the confirmation', async () => {
    const emitHostEvent = vi.fn()
    const handlerPromise = startPendingConfirm(emitHostEvent)
    const requestId = capturedRequestId(emitHostEvent)

    resolveConfigConfirm(requestId, 'decline', { feedback: 'no thanks' })

    expect(resolvedEvents(emitHostEvent)).toEqual([
      { type: 'interaction_resolved', interactionType: 'permission', requestId, approved: false },
    ])
    expect(parseResult(await handlerPromise).status).toBe('rejected')
  })
})

describe('config_apply — unknown resource', () => {
  it('reports automation as no longer a valid resource domain', async () => {
    const emitHostEvent = vi.fn()
    const deps = makeDepsNoProject(emitHostEvent)

    const result = parseResult(
      await configApplyHandler(
        { resource: { resource: 'automation', operation: 'create', values: {} } },
        deps,
      ),
    )

    expect(result.status).toBe('error')
    expect(String(result.message)).toContain('Unknown resource')
    expect(emitHostEvent).not.toHaveBeenCalled()
  })
})
