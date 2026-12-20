import { describe, expect, it } from 'vitest'
import type { RemoteSystemInfo } from '@superone/shared/agent-types'
import {
  effortOptionsForModel,
  resolveSelectedEffort,
  selectedProviderModelEnv,
  resolveSelectedModel,
} from './model-selection-state'

const codexInfo: RemoteSystemInfo = {
  models: [{
    id: 'gpt-5.6',
    name: 'GPT-5.6',
    description: '',
    isDefault: true,
    defaultReasoningEffort: 'high',
    supportedReasoningEfforts: [
      { value: 'medium', description: 'Balanced' },
      { value: 'high', description: 'Deeper' },
    ],
  }],
  defaults: { model: 'gpt-5.6', effort: 'high' },
}

describe('mobile model selection state', () => {
  it('resolves the configured model and model-specific Codex efforts', () => {
    const model = resolveSelectedModel(codexInfo)
    const efforts = effortOptionsForModel('codex', codexInfo, model)

    expect(model).toBe('gpt-5.6')
    expect(efforts.map((option) => option.value)).toEqual(['medium', 'high'])
    expect(resolveSelectedEffort(efforts, codexInfo.defaults?.effort)).toBe('high')
  })

  it('uses ACP session modes as effort choices', () => {
    const info: RemoteSystemInfo = {
      models: [{ id: 'grok-4', name: 'Grok 4', description: '' }],
      efforts: [
        { value: 'fast', label: 'Fast' },
        { value: 'deep', label: 'Deep' },
      ],
    }
    expect(effortOptionsForModel('acp-grok', info, 'grok-4')).toEqual(info.efforts)
  })

  it('scopes Antigravity effort options per model on mobile', () => {
    const info: RemoteSystemInfo = {
      models: [
        {
          id: 'gemini-4-hydrogen',
          name: 'Gemini 4 Hydrogen',
          description: '',
          supportsEffort: true,
          supportedEffortLevels: ['low', 'medium', 'high', 'xhigh'],
        },
        {
          id: 'gemini-4-carbon',
          name: 'Gemini 4 Carbon',
          description: '',
          supportsEffort: true,
          supportedEffortLevels: ['low', 'medium', 'high'],
        },
        {
          id: 'gemini-pro-orchestrator',
          name: 'Gemini Pro Orchestrator',
          description: '',
          supportsEffort: false,
          supportedEffortLevels: [],
        },
      ],
      efforts: [
        { value: 'low', label: 'Low' },
        { value: 'medium', label: 'Medium' },
        { value: 'high', label: 'High' },
        { value: 'xhigh', label: 'Extra' },
      ],
    }
    expect(effortOptionsForModel('acp-antigravity', info, 'gemini-4-hydrogen').map((e) => e.value))
      .toEqual(['low', 'medium', 'high', 'xhigh'])
    expect(effortOptionsForModel('acp-antigravity', info, 'gemini-4-carbon').map((e) => e.value))
      .toEqual(['low', 'medium', 'high'])
    expect(effortOptionsForModel('acp-antigravity', info, 'gemini-pro-orchestrator')).toEqual([])
  })

  const claudeCatalog: RemoteSystemInfo = {
    models: [{
      id: 'sonnet',
      name: 'Sonnet',
      description: '',
      supportedEffortLevels: ['low', 'medium', 'high'],
    }],
  }

  it('hides Claude effort when the model is owned by an API mapping', () => {
    const info: RemoteSystemInfo = {
      ...claudeCatalog,
      activeProvider: {
        id: 'mapped',
        name: 'Mapped provider',
        presetKey: null,
        modelEnv: { default: { id: 'kimi-k2' } },
        forcedEffort: null,
      },
    }
    expect(effortOptionsForModel('claude', info, 'sonnet')).toEqual([])
  })

  it('hides Claude effort for a picked credential that remaps, whatever the global binding', () => {
    // The session runs on `kimi`; the host's bound credential is a plain relay.
    const info: RemoteSystemInfo = {
      ...claudeCatalog,
      activeProvider: { id: 'relay', name: 'Relay', presetKey: null, modelEnv: {}, forcedEffort: null },
      providers: [
        { id: null, name: 'Claude' },
        { id: 'relay', name: 'Relay' },
        { id: 'kimi', name: 'Kimi', modelEnv: { opus: { id: 'kimi-k2' } } },
      ],
    }
    expect(effortOptionsForModel('claude', info, 'sonnet', 'kimi')).toEqual([])
    expect(effortOptionsForModel('claude', info, 'sonnet', 'relay').map((option) => option.value))
      .toEqual(['low', 'medium', 'high'])
  })

  it('keeps Claude effort for a credential that remaps no models', () => {
    const info: RemoteSystemInfo = {
      ...claudeCatalog,
      activeProvider: {
        id: 'passthrough',
        name: 'Anthropic-compatible endpoint',
        presetKey: null,
        modelEnv: {},
        forcedEffort: null,
      },
    }
    expect(effortOptionsForModel('claude', info, 'sonnet').map((option) => option.value))
      .toEqual(['low', 'medium', 'high'])
  })

  it('falls back to the catalog default and medium effort', () => {
    const info: RemoteSystemInfo = {
      models: [{
        id: 'cursor-1',
        name: 'Cursor 1',
        description: '',
        isDefault: true,
        supportedEffortLevels: ['low', 'medium', 'high'],
      }],
    }
    const model = resolveSelectedModel(info, 'stale-model')
    const efforts = effortOptionsForModel('cursor', info, model)
    expect(model).toBe('cursor-1')
    expect(resolveSelectedEffort(efforts, 'unsupported')).toBe('medium')
  })

  it('skips persistent when falling back to a default effort while still honoring an explicit pick', () => {
    const options = [
      { value: 'persistent', label: 'Persistent' },
      { value: 'high', label: 'High' },
    ]
    expect(resolveSelectedEffort(options, undefined)).toBe('high')
    expect(resolveSelectedEffort(options, 'persistent')).toBe('persistent')
  })
})

describe('selectedProviderModelEnv', () => {
  const kimi = { opus: { id: 'kimi-k2', name: 'Kimi K2' } }
  const info: RemoteSystemInfo = {
    activeProvider: { id: 'bound', name: 'Bound', presetKey: null, modelEnv: kimi, forcedEffort: null },
    providers: [
      { id: null, name: 'Claude' },
      { id: 'bound', name: 'Bound' },
      { id: 'plain', name: 'Plain', modelEnv: {} },
      { id: 'other', name: 'Other', modelEnv: { sonnet: { id: 'glm-5' } } },
    ],
  }

  it('reads the picked row, and only counts a mapping that remaps something', () => {
    expect(selectedProviderModelEnv(info, 'other')).toEqual({ sonnet: { id: 'glm-5' } })
    expect(selectedProviderModelEnv(info, 'plain')).toBeNull()
  })

  it('falls back to the active provider for the host default and for its own row', () => {
    // `null` follows the global binding, and a row for the bound credential on a
    // host that predates per-row mappings still resolves through `activeProvider`.
    expect(selectedProviderModelEnv(info, null)).toEqual(kimi)
    expect(selectedProviderModelEnv(info, 'bound')).toEqual(kimi)
  })

  it('does not let the global binding leak onto an unrelated credential', () => {
    expect(selectedProviderModelEnv({ ...info, providers: [] }, 'unknown')).toBeNull()
  })
})
