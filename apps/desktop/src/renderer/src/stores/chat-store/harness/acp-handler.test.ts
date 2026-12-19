import { describe, it, expect } from 'vitest'
import type { AcpResources } from '@superone/shared/agent-types'
import type { ChatStore, PerSessionState } from '../types'
import { applyAcpResources, getCachedAcpCatalog, sessionPatchFromAcpCatalog } from './acp-handler'

const resources: AcpResources = {
  agents: [
    { id: 'grok-build', name: 'Grok Build', installed: true, commandPreview: 'grok agent stdio' },
    { id: 'opencode', name: 'OpenCode', installed: true, commandPreview: 'opencode acp' },
  ],
  selectedAgentId: 'opencode',
  modelsByAgentId: {
    'grok-build': {
      models: [{ id: 'grok-4.5', name: 'Grok 4.5', description: '' }],
      selectedModelId: 'grok-4.5',
      configId: null,
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
  },
  configByAgentId: {
    opencode: {
      configOptions: [
        {
          id: 'mode',
          name: 'Session Mode',
          category: 'mode',
          type: 'select',
          currentValue: 'code',
          options: [
            { value: 'ask', name: 'Ask', description: 'prompt first' },
            { value: 'code', name: 'Code', description: 'full access' },
          ],
        },
        {
          id: 'model',
          name: 'Model',
          category: 'model',
          type: 'select',
          currentValue: 'opencode/big-pickle',
          options: [
            { value: 'openai/gpt-5.4', name: 'OpenAI/GPT-5.4' },
            { value: 'opencode/big-pickle', name: 'OpenCode Zen/Big Pickle' },
          ],
        },
      ],
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
  },
}

describe('getCachedAcpCatalog', () => {
  it('returns per-agent catalog from configByAgentId (models + modes)', () => {
    const catalog = getCachedAcpCatalog(resources, 'opencode')
    expect(catalog?.models).toHaveLength(2)
    expect(catalog?.selectedModelId).toBe('opencode/big-pickle')
    expect(catalog?.modelConfigId).toBe('model')
    expect(catalog?.modes.map((m) => m.id)).toEqual(['ask', 'code'])
    expect(catalog?.selectedModeId).toBe('code')
    expect(catalog?.modeConfigId).toBe('mode')
  })

  it('falls back to legacy modelsByAgentId', () => {
    const catalog = getCachedAcpCatalog(resources, 'grok-build')
    expect(catalog?.models).toEqual([{ id: 'grok-4.5', name: 'Grok 4.5', description: '' }])
    expect(catalog?.modes).toEqual([])
  })

  it('hydrates Grok effort modes from extraModes with null modeConfigId', () => {
    const withEffort: AcpResources = {
      ...resources,
      configByAgentId: {
        ...resources.configByAgentId,
        'grok-build': {
          configOptions: [],
          extraModels: [{ id: 'grok-4.5', name: 'Grok 4.5', description: '' }],
          selectedModelId: 'grok-4.5',
          modelConfigId: null,
          extraModes: [
            { id: 'low', name: 'Low', description: '' },
            { id: 'high', name: 'High', description: '' },
          ],
          selectedModeId: 'high',
          modeConfigId: null,
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
      },
    }
    const catalog = getCachedAcpCatalog(withEffort, 'grok-build')
    expect(catalog?.modes.map((m) => m.id)).toEqual(['low', 'high'])
    expect(catalog?.selectedModeId).toBe('high')
    expect(catalog?.modeConfigId).toBeNull()
    const patch = sessionPatchFromAcpCatalog(catalog!, { projectKey: '/repo' })
    expect(patch.acpModes?.map((m) => m.id)).toEqual(['low', 'high'])
    expect(patch.acpModeConfigId).toBeNull()
    expect(patch.selectedAcpModeId).toBe('high')
  })

  it('hydrates Grok reasoning_effort as effort, not a session mode', () => {
    const withEffort: AcpResources = {
      ...resources,
      configByAgentId: {
        ...resources.configByAgentId,
        'grok-build': {
          configOptions: [
            {
              id: 'model',
              name: 'Model',
              category: 'model',
              type: 'select',
              currentValue: 'grok-4.6',
              options: [{ value: 'grok-4.6', name: 'Grok 4.6' }],
            },
            {
              id: 'reasoning_effort',
              name: 'Reasoning Effort',
              category: 'thought_level',
              type: 'select',
              currentValue: 'high',
              options: [
                { value: 'xhigh', name: 'X-High' },
                { value: 'high', name: 'High' },
                { value: 'low', name: 'Low' },
              ],
            },
          ],
          selectedModelId: 'grok-4.6',
          modelConfigId: 'model',
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
      },
    }
    const catalog = getCachedAcpCatalog(withEffort, 'grok-build')
    expect(catalog?.modelConfigId).toBe('model')
    expect(catalog?.modeConfigId).toBe('reasoning_effort')
    expect(catalog?.modes.map((mode) => mode.id)).toEqual(['low', 'high', 'xhigh'])
    expect(catalog?.selectedModeId).toBe('high')
    expect(sessionPatchFromAcpCatalog(catalog!, { projectKey: '/repo' }).acpModeConfigId).toBe('reasoning_effort')
  })

  it('returns null for missing agent or empty models', () => {
    expect(getCachedAcpCatalog(resources, 'missing')).toBeNull()
    expect(getCachedAcpCatalog(null, 'opencode')).toBeNull()
    expect(getCachedAcpCatalog({
      ...resources,
      modelsByAgentId: {
        empty: { models: [], selectedModelId: null, configId: null, updatedAt: '' },
      },
      configByAgentId: {},
    }, 'empty')).toBeNull()
  })
})

describe('sessionPatchFromAcpCatalog', () => {
  it('hydrates session model, mode, and slash command fields from catalog defaults', () => {
    const withCommands = {
      ...resources,
      configByAgentId: {
        ...resources.configByAgentId,
        opencode: {
          ...resources.configByAgentId!.opencode!,
          slashCommands: [
            { name: 'web', description: 'Search', argumentHint: 'q', isSkill: false },
            { name: 'plan', description: 'Plan', argumentHint: '', isSkill: false },
          ],
        },
      },
    }
    const catalog = getCachedAcpCatalog(withCommands, 'opencode')!
    const patch = sessionPatchFromAcpCatalog(catalog, { projectKey: '/repo' })
    expect(patch.acpModelsStatus).toBe('ready')
    expect(patch.selectedModel).toBe('opencode/big-pickle')
    expect(patch.modelUserChosen).toBe(false)
    expect(patch.acpModelConfigId).toBe('model')
    expect(patch.acpModesStatus).toBe('ready')
    expect(patch.selectedAcpModeId).toBe('code')
    expect(patch.acpModeConfigId).toBe('mode')
    expect(patch.acpModes?.map((m) => m.id)).toEqual(['ask', 'code'])
    expect(patch.acpSlashCommands?.map((c) => c.name)).toEqual(['web', 'plan'])
  })

  it('does not seed another project workflow from the grok-build agent cache', () => {
    const withCommands = {
      ...resources,
      configByAgentId: {
        ...resources.configByAgentId,
        'grok-build': {
          configOptions: [],
          slashCommands: [
            { name: 'web', description: 'Search', argumentHint: '', isSkill: false },
            {
              name: 'client-cli-coverage-scan',
              description: 'Scan desktop client',
              argumentHint: '',
              isSkill: false,
              isWorkflow: true,
              workflowSource: 'project',
            },
            {
              name: 'deep-research',
              description: 'Research',
              argumentHint: '',
              isSkill: false,
              isWorkflow: true,
              workflowSource: 'builtin',
            },
          ],
          updatedAt: '',
        },
      },
    }
    const catalog = getCachedAcpCatalog(withCommands, 'grok-build')!
    const patch = sessionPatchFromAcpCatalog(catalog, { projectKey: '/repo' })
    expect(patch.acpSlashCommands?.map((c) => c.name)).toEqual(['web', 'deep-research'])
  })

  it('honors preferSelected when present in catalog', () => {
    const catalog = getCachedAcpCatalog(resources, 'opencode')!
    const patch = sessionPatchFromAcpCatalog(catalog, { projectKey: '/repo', preferSelected: 'openai/gpt-5.4' })
    expect(patch.selectedModel).toBe('openai/gpt-5.4')
  })

  it('ignores preferSelected when not in catalog', () => {
    const catalog = getCachedAcpCatalog(resources, 'opencode')!
    const patch = sessionPatchFromAcpCatalog(catalog, { projectKey: '/repo', preferSelected: 'missing' })
    expect(patch.selectedModel).toBe('opencode/big-pickle')
  })

  it('hydrates missing slash commands on open ACP sessions when applyAcpResources runs', () => {
    const antigravityResources: AcpResources = {
      agents: [{ id: 'antigravity', name: 'Antigravity', installed: true, commandPreview: 'agy acp' }],
      selectedAgentId: 'antigravity',
      modelsByAgentId: {},
      configByAgentId: {
        antigravity: {
          configOptions: [
            {
              id: 'model',
              name: 'Model',
              category: 'model',
              type: 'select',
              currentValue: 'gemini-3.1-pro-high',
              options: [{ value: 'gemini-3.1-pro-high', name: 'Gemini 3.1 Pro (High)', description: null }],
            },
          ],
          slashCommands: [
            { name: 'plan', description: 'Plan mode', argumentHint: '', isSkill: false },
            { name: 'superone-harness', description: 'Harness skill', argumentHint: '', isSkill: true },
          ],
          updatedAt: '2026-04-01T00:00:00.000Z',
        },
      },
    }
    const existingSession = {
      preferredProvider: 'acp-grok',
      sessionProvider: 'acp-grok',
      acpAgentId: 'antigravity',
      acpModels: [{ id: 'gemini-3.1-pro-high', name: 'Gemini 3.1 Pro (High)', description: '' }],
      acpModelsStatus: 'ready',
      acpModes: [],
      acpModesStatus: 'idle',
      acpSlashCommands: [],
      acpSlashCommandsStatus: 'idle',
      selectedModel: 'gemini-3.1-pro-high',
    } as unknown as PerSessionState
    const store = {
      harnessResources: { 'acp-grok': null, 'acp-antigravity': null },
      projectSessions: {
        '/proj': {
          _activeSessionId: 'sid-1',
          _sessions: { 'sid-1': existingSession },
        },
      },
    } as unknown as ChatStore

    const result = applyAcpResources(store, antigravityResources)
    const updated = result.projectSessions?.['/proj']?._sessions['sid-1']
    expect(updated?.acpSlashCommands.map((c) => c.name)).toEqual(['plan', 'superone-harness'])
    expect(updated?.acpSlashCommandsStatus).toBe('ready')
  })

  it('uses configured defaultEffort instead of catalog selectedModeId when modes hydrate after models', async () => {
    const { defaultPrefsCache } = await import('../helpers/prefs-cache')
    const prevPrefs = defaultPrefsCache.agentPreference
    defaultPrefsCache.agentPreference = {
      'acp-antigravity': { defaultModel: 'gemini-4-hydrogen', defaultEffort: 'medium', defaultPermissionMode: 'default' },
    } as unknown as typeof prevPrefs
    try {
      const antigravityResources: AcpResources = {
        agents: [{ id: 'antigravity', name: 'Antigravity', installed: true, commandPreview: 'agy acp' }],
        selectedAgentId: 'antigravity',
        modelsByAgentId: {},
        configByAgentId: {
          antigravity: {
            configOptions: [
              {
                id: 'model',
                name: 'Model',
                category: 'model',
                type: 'select',
                currentValue: 'gemini-4-hydrogen',
                options: [{ value: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen', description: null }],
              },
              {
                id: 'thought_level',
                name: 'Thinking Level',
                category: 'thought_level',
                type: 'select',
                currentValue: 'high',
                options: [
                  { value: 'low', name: 'Low', description: null },
                  { value: 'medium', name: 'Medium', description: null },
                  { value: 'high', name: 'High', description: null },
                ],
              },
            ],
            updatedAt: '2026-04-01T00:00:00.000Z',
          },
        },
      }
      const existingSession = {
        preferredProvider: 'acp-antigravity',
        sessionProvider: 'acp-antigravity',
        acpAgentId: 'antigravity',
        acpModels: [{ id: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen', description: '' }],
        acpModelsStatus: 'ready',
        acpModes: [],
        acpModesStatus: 'idle',
        acpSlashCommands: [],
        acpSlashCommandsStatus: 'idle',
        selectedModel: 'gemini-4-hydrogen',
        selectedAcpModeId: null,
      } as unknown as PerSessionState
      const store = {
        harnessResources: { 'acp-grok': null, 'acp-antigravity': null },
        projectSessions: {
          '/proj': {
            _activeSessionId: 'sid-1',
            _sessions: { 'sid-1': existingSession },
          },
        },
      } as unknown as ChatStore

      const result = applyAcpResources(store, antigravityResources)
      const updated = result.projectSessions?.['/proj']?._sessions['sid-1']
      expect(updated?.selectedAcpModeId).toBe('medium')
    } finally {
      defaultPrefsCache.agentPreference = prevPrefs
    }
  })

  it('preserves catalog system-default effort when antigravity defaultEffort is empty string', async () => {
    const { defaultPrefsCache } = await import('../helpers/prefs-cache')
    const prevPrefs = defaultPrefsCache.agentPreference
    defaultPrefsCache.agentPreference = {
      'acp-antigravity': { defaultModel: 'gemini-4-hydrogen', defaultEffort: '' },
    } as never
    try {
      const antigravityResources: AcpResources = {
        agents: [{ id: 'antigravity', name: 'Antigravity', installed: true, commandPreview: 'agy --acp' }],
        selectedAgentId: 'antigravity',
        modelsByAgentId: {},
        configByAgentId: {
          antigravity: {
            configOptions: [
              {
                id: 'model',
                name: 'Model',
                category: 'model',
                type: 'select',
                currentValue: 'gemini-4-hydrogen',
                options: [{ value: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen', description: null }],
              },
              {
                id: 'thought_level',
                name: 'Thinking Level',
                category: 'thought_level',
                type: 'select',
                currentValue: 'xhigh',
                options: [
                  { value: 'low', name: 'Low', description: null },
                  { value: 'medium', name: 'Medium', description: null },
                  { value: 'high', name: 'High', description: null },
                  { value: 'xhigh', name: 'Extra High', description: null },
                ],
              },
            ],
            extraModels: [
              { id: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen', description: '', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'xhigh'] },
            ],
            updatedAt: '2026-11-27T00:00:00.000Z',
          },
        },
      }
      const catalog = getCachedAcpCatalog(antigravityResources, 'antigravity')!
      const patch = sessionPatchFromAcpCatalog(catalog, { projectKey: '/repo', agentId: 'antigravity' })
      expect(patch.selectedModel).toBe('gemini-4-hydrogen')
      expect(patch.selectedAcpModeId).toBe('xhigh')
    } finally {
      defaultPrefsCache.agentPreference = prevPrefs
    }
  })

  it('does not overwrite existing catalog default model/effort on session-specific acp_models/acp_modes events', async () => {
    const { patchAcpResourcesFromEvent } = await import('./acp-event-patch')
    const base: AcpResources = {
      agents: [{ id: 'antigravity', name: 'Antigravity', installed: true, commandPreview: 'agy --acp' }],
      selectedAgentId: 'antigravity',
      modelsByAgentId: {},
      configByAgentId: {
        antigravity: {
          configOptions: [
            {
              id: 'model',
              name: 'Model',
              category: 'model',
              type: 'select',
              currentValue: 'gemini-4-hydrogen',
              options: [
                { value: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen', description: null },
                { value: 'claude-opus-5-5', name: 'Claude Opus 5.5', description: null },
              ],
            },
            {
              id: 'thought_level',
              name: 'Thinking Level',
              category: 'thought_level',
              type: 'select',
              currentValue: 'xhigh',
              options: [
                { value: 'low', name: 'Low', description: null },
                { value: 'xhigh', name: 'Extra High', description: null },
              ],
            },
          ],
          selectedModelId: 'gemini-4-hydrogen',
          modelConfigId: 'model',
          selectedModeId: 'xhigh',
          modeConfigId: 'thought_level',
          updatedAt: '2026-11-27T00:00:00.000Z',
        },
      },
    }
    const slots = { 'acp-grok': null, 'acp-antigravity': base }
    const afterModel = patchAcpResourcesFromEvent(
      slots,
      {
        type: 'acp_models',
        models: [
          { id: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen', description: '' },
          { id: 'claude-opus-5-5', name: 'Claude Opus 5.5', description: '' },
        ],
        selectedModelId: 'claude-opus-5-5',
        configId: 'model',
        status: 'ready',
        agentId: 'antigravity',
      },
      'antigravity',
    )!
    const afterMode = patchAcpResourcesFromEvent(
      afterModel,
      {
        type: 'acp_modes',
        modes: [
          { id: 'low', name: 'Low', description: '' },
          { id: 'xhigh', name: 'Extra High', description: '' },
        ],
        selectedModeId: 'low',
        configId: 'thought_level',
        status: 'ready',
        agentId: 'antigravity',
      },
      'antigravity',
    )!
    expect(afterMode['acp-antigravity']?.configByAgentId?.antigravity?.selectedModelId).toBe('gemini-4-hydrogen')
    expect(afterMode['acp-antigravity']?.configByAgentId?.antigravity?.selectedModeId).toBe('xhigh')
  })

  it('overwrites existing session models only for matching agentId and apiProviderId when overwriteModels is true', () => {
    const r: AcpResources = {
      agents: [{ id: 'antigravity', name: 'Antigravity', installed: true, commandPreview: 'agy' }],
      selectedAgentId: 'antigravity',
      modelsByAgentId: {},
      configByAgentId: {
        antigravity: {
          configOptions: [
            {
              id: 'model',
              name: 'Model',
              category: 'model',
              type: 'select',
              currentValue: 'new-model',
              options: [{ value: 'new-model', name: 'New Model' }],
            },
          ],
          selectedModelId: 'new-model',
          modelConfigId: 'model',
          selectedModeId: null,
          modeConfigId: null,
          updatedAt: new Date().toISOString(),
        },
      },
    }
    const store = {
      harnessResources: { 'acp-grok': null, 'acp-antigravity': null },
      projectSessions: {
        '/proj': {
          _activeSessionId: 's1',
          _sessions: {
            s1: {
              preferredProvider: 'acp-antigravity',
              sessionProvider: 'acp-antigravity',
              acpAgentId: 'antigravity',
              apiProviderId: 'antigravity-account:11111111-1111-4111-8111-111111111111',
              acpModels: [{ id: 'old-model', name: 'Old Model' }],
              acpModes: [],
              acpModeConfigId: null,
              acpSlashCommands: [],
              selectedModel: 'old-model',
              selectedAcpModeId: null,
            },
            s2: {
              preferredProvider: 'acp-antigravity',
              sessionProvider: 'acp-antigravity',
              acpAgentId: 'antigravity',
              apiProviderId: 'antigravity-account:22222222-2222-4222-8222-222222222222',
              acpModels: [{ id: 'other-model', name: 'Other Model' }],
              acpModes: [],
              acpModeConfigId: null,
              acpSlashCommands: [],
              selectedModel: 'other-model',
              selectedAcpModeId: null,
            },
          },
        },
      },
    } as unknown as ChatStore

    const patch = applyAcpResources(store, r, {
      overwriteModels: true,
      agentIds: ['antigravity'],
      apiProviderId: 'antigravity-account:11111111-1111-4111-8111-111111111111',
    })
    const sessions = patch.projectSessions!['/proj']!._sessions
    expect(sessions.s1?.acpModels.map((m) => m.id)).toEqual(['new-model'])
    expect(sessions.s1?.selectedModel).toBe('new-model')
    expect(sessions.s2?.acpModels.map((m) => m.id)).toEqual(['other-model'])
  })
})
