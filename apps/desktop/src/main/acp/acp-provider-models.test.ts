import { describe, expect, it } from 'vitest'
import { buildCatalogFromGeminiProvider } from './acp-provider-models'
import type { AcpAgentConfigCatalog } from '@superone/shared/agent-types'

describe('buildCatalogFromGeminiProvider', () => {
  it('replaces models with the enabled provider models while preserving non-model options and modes', () => {
    const prev: AcpAgentConfigCatalog = {
      configOptions: [
        {
          id: 'model',
          name: 'Model',
          category: 'model',
          type: 'select',
          currentValue: 'old-model',
          options: [{ value: 'old-model', name: 'Old Model' }],
        },
        {
          id: 'thought_level',
          name: 'Effort',
          type: 'select',
          currentValue: 'high',
          options: [{ value: 'high', name: 'High' }],
        },
      ],
      extraModels: [{ id: 'stale-model', name: 'Stale' }],
      selectedModelId: 'old-model',
      modelConfigId: 'model',
      extraModes: [{ id: 'high', name: 'High', description: '' }],
      selectedModeId: 'high',
      modeConfigId: 'thought_level',
      updatedAt: '2026-12-19T00:00:00.000Z',
    }

    const next = buildCatalogFromGeminiProvider(prev, [
      { id: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro' },
      { id: 'my-new-model' },
    ])

    expect(next.configOptions).toEqual([
      {
        id: 'model',
        name: 'Model',
        category: 'model',
        type: 'select',
        currentValue: 'gemini-2.5-pro',
        options: [
          { value: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro' },
          { value: 'my-new-model', name: 'my-new-model' },
        ],
      },
      prev.configOptions[1],
    ])
    expect(next.extraModels).toBeUndefined()
    expect(next.selectedModelId).toBe('gemini-2.5-pro')
    expect(next.extraModes).toEqual(prev.extraModes)
    expect(next.selectedModeId).toBe('high')
  })

  it('returns an empty model option list when no provider models are enabled', () => {
    const next = buildCatalogFromGeminiProvider(undefined, [])
    expect(next.configOptions[0]?.options).toEqual([])
    expect(next.selectedModelId).toBeNull()
  })
})
