import { describe, expect, it } from 'vitest'
import { buildSetModelParams, readAgentCapabilities } from './acp-capabilities'

describe('readAgentCapabilities', () => {
  it('defaults mcp transports to false when mcpCapabilities is omitted on generic agents', () => {
    expect(
      readAgentCapabilities({
        protocolVersion: 1,
        agentCapabilities: { loadSession: true },
        agentInfo: { name: 'Generic ACP Agent', version: '1.0.0' },
      }),
    ).toEqual({
      loadSession: true,
      mcp: { http: false, sse: false, acp: false },
      sessionCapabilities: { additionalDirectories: false },
    })
  })

  it('enables mcp.http when initialize identifies Antigravity via _meta.antigravity', () => {
    expect(
      readAgentCapabilities({
        protocolVersion: 1,
        agentCapabilities: {
          loadSession: true,
          _meta: {
            antigravity: {
              supportsSessionResume: true,
            },
          },
        } as never,
      }),
    ).toEqual({
      loadSession: true,
      mcp: { http: true, sse: false, acp: false },
      sessionCapabilities: { additionalDirectories: false },
    })
  })

  it('enables mcp.http when initialize identifies Antigravity via agentInfo.name', () => {
    expect(
      readAgentCapabilities({
        protocolVersion: 1,
        agentCapabilities: {},
        agentInfo: { name: 'Antigravity ACP Server', version: '1.5.3' },
      }),
    ).toEqual({
      loadSession: false,
      mcp: { http: true, sse: false, acp: false },
      sessionCapabilities: { additionalDirectories: false },
    })
  })
})

describe('buildSetModelParams', () => {
  it('includes sessionId and modelId', () => {
    expect(buildSetModelParams('s1', 'grok-4.5')).toEqual({
      sessionId: 's1',
      modelId: 'grok-4.5',
    })
  })

  it('adds _meta.reasoningEffort when provided', () => {
    expect(buildSetModelParams('s1', 'grok-4.5', { reasoningEffort: 'xhigh' })).toEqual({
      sessionId: 's1',
      modelId: 'grok-4.5',
      _meta: { reasoningEffort: 'xhigh' },
    })
  })

  it('omits empty effort', () => {
    expect(buildSetModelParams('s1', 'm', { reasoningEffort: '  ' })).toEqual({
      sessionId: 's1',
      modelId: 'm',
    })
  })

  it('sends contextWindow only when the caller picked one, including an invalid number', () => {
    expect(buildSetModelParams('s1', 'grok-4.5', { contextWindow: 256000 })).toEqual({
      sessionId: 's1',
      modelId: 'grok-4.5',
      _meta: { contextWindow: 256000 },
    })
    expect(buildSetModelParams('s1', 'grok-4.5', { contextWindow: 0, reasoningEffort: 'low' })).toEqual({
      sessionId: 's1',
      modelId: 'grok-4.5',
      _meta: { reasoningEffort: 'low', contextWindow: 0 },
    })
    expect(buildSetModelParams('s1', 'grok-4.5')).not.toHaveProperty('_meta.contextWindow')
  })
})
