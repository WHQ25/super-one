import { describe, it, expect } from 'vitest'
import type { AppSettings } from '@superone/shared/agent-types'
import { GENERAL_EXTRA_FIELDS } from './settings-extra-fields'
import { DEFAULT_NOTIFICATION_SETTINGS } from '@superone/shared/notifications'
import {
  buildDomainGuide,
  buildPatchFromValues,
  listDomainSummaries,
  settingsDomainsForPlatform,
  toConfirmFields,
  validateChanges,
} from './settings-registry'

function makeSettings(overrides: Partial<AppSettings> = {}): AppSettings {
  return {
    analyticsEnabled: true,
    powerMode: 'system',
    experimentalAgentsEnabled: false,
    enabledExperimentalAgents: [],
    experimentalClaudeOpenAiChatEnabled: false,
    defaultLaunchPreapprovalEnabled: false,
    experimentalBotsEnabled: false,
    experimentalRemoteNodesEnabled: false,
    experimentalMeshEnabled: false,
    jevFastLoopEnabled: false,
    notifications: DEFAULT_NOTIFICATION_SETTINGS,
    dshSubagentModelSelection: { enabled: false, allowedModels: [] },
    crispText: true,
    autoExpandFileDiffs: false,
    allowControllerAppUpdate: true,
    editorVimMode: false,
    editorRelativeLineNumbers: false,
    autoExpandReasoning: false,
    detailChatMode: false,
    sessionContinuationHint: { enabled: true, minContextTokens: 300_000 },
    locale: '',
    themeMode: 'system',
    terminalLightPalette: null,
    terminalDarkPalette: null,
    terminalFontSize: 14,
    terminalFontFamily: null,
    mermaidLightTheme: null,
    mermaidDarkTheme: null,
    uiFontFamily: null,
    liquidGlass: false,
    cdpEnabled: false,
    webmcpEnabled: false,
    webmcpAlwaysAllowTools: [],
    computerUseEnabled: false,
    computerUsePictureInPicture: true,
    computerUseDedicatedDisplayId: null,
    computerUseAllowAllApps: false,
    computerUseAlwaysAllowApps: [],
    cdpCookiesEnabled: false,
    cdpMockEnabled: false,
    cdpEmulateEnabled: false,
    miniAppOrder: {},
    customAppIconPath: null,
    browserBookmarks: [],
    browserBookmarkGroups: [],
    defaultClonePaths: {},
    harnessOrder: [],
    suggestionHarness: null,
    secondaryHarness: null,
    suggestionMenuHarness: null,
    agentPreference: {
      claude: { defaultModel: '', defaultEffort: '', defaultPermissionMode: '', defaultSandboxMode: '', brandHue: null, tokenOverrides: {}, disabledSkills: [], askUserQuestionPreviewFormat: 'markdown' },
      codex: { defaultModel: '', defaultReasoningEffort: '', defaultPermissionPreset: '', defaultFastMode: false, realtimeVoice: '', brandHue: null, tokenOverrides: {} },
      'acp-grok': { defaultModel: '', defaultEffort: '', defaultPermissionMode: '', brandHue: null, tokenOverrides: {} },
      'acp-antigravity': { defaultModel: '', defaultEffort: '', defaultPermissionMode: '', brandHue: null, tokenOverrides: {} },
      cursor: { defaultPermissionMode: '', defaultSandboxMode: '', brandHue: null, tokenOverrides: {} },
      dsh: { defaultPermissionMode: '', brandHue: null, tokenOverrides: {} },
      opencode: { defaultPermissionMode: '', brandHue: null, tokenOverrides: {} },
    },
    ...overrides,
  }
}

describe('settings registry validation', () => {
  it('merges independent notification changes without losing other kinds', () => {
    const { patch, rejected } = buildPatchFromValues({
      notificationsEnabled: true, notificationQuestion: false, notificationCompleted: false,
    }, makeSettings())
    expect(rejected).toEqual([])
    expect(patch.notifications).toEqual({ enabled: true, kinds: { question: false, completed: false } })
  })

  it('exposes theme, power, voice, Claude Mod and protocol preferences', () => {
    const { patch, rejected } = buildPatchFromValues({
      themeMode: 'dark', powerMode: 'lid-closed-on-ac', codexRealtimeVoice: 'marin',
      claudeDrawModInterfaces: false, experimentalClaudeOpenAiChatEnabled: true,
    }, makeSettings())
    expect(rejected).toEqual([])
    expect(patch).toMatchObject({
      themeMode: 'dark', powerMode: 'lid-closed-on-ac', experimentalClaudeOpenAiChatEnabled: true,
      agentPreference: { claude: { drawModInterfaces: false }, codex: { realtimeVoice: 'marin' } },
    })
  })

  it('rejects invalid voice and power choices instead of reporting an unapplied change', () => {
    expect(buildPatchFromValues({ codexRealtimeVoice: '../voice', powerMode: 'never' }, makeSettings()).applied).toEqual([])
    expect(buildPatchFromValues({ codexRealtimeVoice: ' MARIN ' }, makeSettings()).patch.agentPreference?.codex?.realtimeVoice).toBe('marin')
  })

  it('accepts native lists and revalidates edited JSON before saving Mod directories', () => {
    const first = validateChanges([{ key: 'claudeModDevFolders', value: ['/tmp/mods'] }], makeSettings())
    expect(first.rejected).toEqual([])
    expect(toConfirmFields(first.valid)[0].proposedValue).toBe('[\n  "/tmp/mods"\n]')
    expect(buildPatchFromValues({ claudeModDevFolders: '["/tmp/edited"]' }, makeSettings()).patch.agentPreference?.claude?.modDevFolders).toEqual(['/tmp/edited'])
    expect(buildPatchFromValues({ claudeModDevFolders: '[42]' }, makeSettings()).applied).toEqual([])
    expect(buildPatchFromValues({ claudeModDevFolders: [] }, makeSettings()).patch.agentPreference?.claude?.modDevFolders).toEqual([])
  })

  it('validates DeepSeek subagent selection instead of silently dropping malformed models', () => {
    const selection = { enabled: true, allowedModels: [{ provider: 'deepseek-official', model: 'deepseek-flash' }] }
    const result = buildPatchFromValues({ dshSubagentModelSelection: selection }, makeSettings())
    expect(result.rejected).toEqual([])
    expect(result.patch.dshSubagentModelSelection).toEqual(selection)
    expect(buildPatchFromValues({ dshSubagentModelSelection: { enabled: 'yes', allowedModels: [] } }, makeSettings()).applied).toEqual([])
    expect(buildPatchFromValues({ dshSubagentModelSelection: { enabled: true, allowedModels: [{ model: 'x' }] } }, makeSettings()).applied).toEqual([])
  })
  it('does not expose an OpenCode permission preset through config tools', () => {
    const { valid, rejected } = validateChanges([{ key: 'opencodeDefaultPermissionMode', value: 'bypassPermissions' }], makeSettings())
    expect(valid).toEqual([])
    expect(rejected).toEqual([{ key: 'opencodeDefaultPermissionMode', reason: 'unknown settings key' }])
  })
  it('keeps the Cursor MCP policy-bypass opt-in unavailable to agent config tools', () => {
    const { valid, rejected } = validateChanges([{ key: 'mcpAppsCompatEnabled', value: true }], makeSettings())
    expect(valid).toEqual([])
    expect(rejected).toEqual([{ key: 'mcpAppsCompatEnabled', reason: 'unknown settings key' }])
  })
  it('hides Computer Use configuration outside macOS', () => {
    expect(settingsDomainsForPlatform('darwin').some((domain) => domain.domain === 'computer-use')).toBe(true)
    expect(settingsDomainsForPlatform('win32').some((domain) => domain.domain === 'computer-use')).toBe(false)
    expect(settingsDomainsForPlatform('linux').some((domain) => domain.domain === 'computer-use')).toBe(false)
  })

  it('rejects an unknown key while keeping valid ones', () => {
    const { valid, rejected } = validateChanges(
      [{ key: 'liquidGlass', value: true }, { key: 'nonexistent', value: 1 }],
      makeSettings(),
    )
    expect(valid.map((v) => v.field.key)).toEqual(['liquidGlass'])
    expect(rejected).toEqual([{ key: 'nonexistent', reason: 'unknown settings key' }])
  })

  it('accepts defaultHarness / secondaryHarness string keys and clears to Auto', () => {
    const settings = makeSettings({
      suggestionHarness: { provider: 'claude', acpAgentId: null },
      secondaryHarness: { provider: 'codex', acpAgentId: null },
    })
    const { patch, applied, rejected } = buildPatchFromValues({
      defaultHarness: 'acp:grok-build',
      secondaryHarness: null,
    }, settings)
    expect(rejected).toEqual([])
    expect(applied).toEqual([
      {
        key: 'defaultHarness',
        label: 'Default Harness',
        oldValue: 'claude',
        newValue: 'acp:grok-build',
      },
      {
        key: 'secondaryHarness',
        label: 'Secondary Harness',
        oldValue: 'codex',
        newValue: null,
      },
    ])
    expect(patch.suggestionHarness).toEqual({ provider: 'acp-grok', acpAgentId: 'grok-build' })
    expect(patch.secondaryHarness).toBeNull()
  })

  it('accepts harnessOrder as a comma-separated string', () => {
    const settings = makeSettings({
      harnessOrder: ['claude', 'codex'],
    })
    const { patch, applied, rejected } = buildPatchFromValues({
      harnessOrder: 'codex,acp:grok-build,claude',
    }, settings)
    expect(rejected).toEqual([])
    expect(applied).toEqual([
      {
        key: 'harnessOrder',
        label: 'Harness Order',
        oldValue: 'claude,codex',
        newValue: 'codex,acp:grok-build,claude',
      },
    ])
    expect(patch.harnessOrder).toEqual(['codex', 'acp:grok-build', 'claude'])
  })

  it('rejects a non-boolean for a boolean field', () => {
    const { valid, rejected } = validateChanges([{ key: 'liquidGlass', value: 'yes' }], makeSettings())
    expect(valid).toHaveLength(0)
    expect(rejected[0].key).toBe('liquidGlass')
  })

  it('clamps-checks a number field against its range', () => {
    expect(validateChanges([{ key: 'terminalFontSize', value: 40 }], makeSettings()).rejected).toHaveLength(1)
    expect(validateChanges([{ key: 'terminalFontSize', value: 10 }], makeSettings()).rejected).toHaveLength(1)
    expect(validateChanges([{ key: 'terminalFontSize', value: 16 }], makeSettings()).valid[0].proposedValue).toBe(16)
  })

  it('rejects an enum value outside the allowed set', () => {
    expect(validateChanges([{ key: 'locale', value: 'de' }], makeSettings()).rejected).toHaveLength(1)
    expect(validateChanges([{ key: 'locale', value: 'zh' }], makeSettings()).valid[0].proposedValue).toBe('zh')
  })

  it('treats empty as clear-to-default for clearable fields', () => {
    expect(validateChanges([{ key: 'locale', value: '' }], makeSettings()).valid[0].proposedValue).toBe('')
    expect(validateChanges([{ key: 'claudeBrandHue', value: null }], makeSettings()).valid[0].proposedValue).toBe(null)
  })

  it('reads the current value from settings for confirm fields', () => {
    const fields = toConfirmFields(validateChanges([{ key: 'terminalFontSize', value: 18 }], makeSettings({ terminalFontSize: 15 })).valid)
    expect(fields[0]).toMatchObject({ key: 'terminalFontSize', currentValue: 15, proposedValue: 18, min: 12, max: 22 })
  })
})

describe('settings registry patch building', () => {
  it('builds an independent WebMCP browser patch', () => {
    const { patch, applied, rejected } = buildPatchFromValues({ webmcpEnabled: true }, makeSettings())
    expect(patch).toEqual({ webmcpEnabled: true })
    expect(applied).toEqual([
      { key: 'webmcpEnabled', label: 'Enable WebMCP page tools', oldValue: false, newValue: true },
    ])
    expect(rejected).toEqual([])
  })

  it('builds a top-level patch and applied list', () => {
    const { patch, applied } = buildPatchFromValues({ liquidGlass: true, terminalFontSize: 20 }, makeSettings())
    expect(patch).toMatchObject({ liquidGlass: true, terminalFontSize: 20 })
    expect(applied).toEqual([
      { key: 'liquidGlass', label: 'Liquid Glass', oldValue: false, newValue: true },
      { key: 'terminalFontSize', label: 'Terminal Font Size', oldValue: 14, newValue: 20 },
    ])
  })

  it('deep-merges multiple agentPreference fields into one nested patch', () => {
    const { patch } = buildPatchFromValues(
      { claudeDefaultModel: 'claude-opus-4-8', claudeDefaultEffort: 'high', codexDefaultModel: 'gpt-5', codexDefaultPermissionPreset: 'full-access', codexDefaultFastMode: true },
      makeSettings(),
    )
    expect(patch.agentPreference?.claude).toMatchObject({ defaultModel: 'claude-opus-4-8', defaultEffort: 'high' })
    expect(patch.agentPreference?.codex).toMatchObject({ defaultModel: 'gpt-5', defaultPermissionPreset: 'full-access', defaultFastMode: true })
  })

  it('maps a cleared nullable field to its empty representation in the patch', () => {
    const { patch } = buildPatchFromValues({ uiFontFamily: null, locale: '', claudeBrandHue: null }, makeSettings())
    expect(patch.uiFontFamily).toBe(null)
    expect(patch.locale).toBe('')
    expect(patch.agentPreference?.claude?.brandHue).toBe(null)
  })

  it('drops invalid edited values instead of writing them', () => {
    const { patch, applied, rejected } = buildPatchFromValues({ terminalFontSize: 999, liquidGlass: true }, makeSettings())
    expect(patch).toEqual({ liquidGlass: true })
    expect(applied).toEqual([{ key: 'liquidGlass', label: 'Liquid Glass', oldValue: false, newValue: true }])
    expect(rejected[0].key).toBe('terminalFontSize')
  })
})

describe('settings registry — new field groups', () => {
  it('round-trips terminal palette enum fields, clearable to null', () => {
    const { patch, applied } = buildPatchFromValues({ terminalLightPalette: 'dayfox', terminalDarkPalette: null }, makeSettings())
    expect(applied).toEqual([
      { key: 'terminalLightPalette', label: 'Terminal Light Palette', oldValue: null, newValue: 'dayfox' },
      { key: 'terminalDarkPalette', label: 'Terminal Dark Palette', oldValue: null, newValue: null },
    ])
    expect(patch.terminalLightPalette).toBe('dayfox')
    expect(patch.terminalDarkPalette).toBe(null)
  })

  it('rejects a terminal palette value outside its scheme’s allowed set', () => {
    expect(validateChanges([{ key: 'terminalLightPalette', value: 'monokai-remastered' }], makeSettings()).rejected).toHaveLength(1)
    expect(validateChanges([{ key: 'terminalDarkPalette', value: 'dayfox' }], makeSettings()).rejected).toHaveLength(1)
    expect(validateChanges([{ key: 'terminalLightPalette', value: 'github-light' }], makeSettings()).valid[0].proposedValue).toBe('github-light')
  })

  it('rejects an unknown ask-user-question preview format and cannot be cleared', () => {
    const rejectedFormat = validateChanges([{ key: 'claudeAskUserQuestionPreviewFormat', value: 'pdf' }], makeSettings())
    expect(rejectedFormat.rejected).toHaveLength(1)
    const rejectedEmpty = validateChanges([{ key: 'claudeAskUserQuestionPreviewFormat', value: null }], makeSettings())
    expect(rejectedEmpty.rejected).toEqual([{ key: 'claudeAskUserQuestionPreviewFormat', reason: 'claudeAskUserQuestionPreviewFormat cannot be empty' }])
    const { patch } = buildPatchFromValues({ claudeAskUserQuestionPreviewFormat: 'html' }, makeSettings())
    expect(patch.agentPreference?.claude?.askUserQuestionPreviewFormat).toBe('html')
  })

  it('keeps the experimental agents flag and drops the removed ACP selection key', () => {
    const { patch, applied, rejected } = buildPatchFromValues({
      experimentalAgentsEnabled: true,
      acpSelectedAgentId: 'gemini-cli',
    }, makeSettings())
    expect(rejected).toEqual([{ key: 'acpSelectedAgentId', reason: 'unknown settings key' }])
    expect(applied).toEqual([
      { key: 'experimentalAgentsEnabled', label: 'Enable Experimental Agents', oldValue: false, newValue: true },
    ])
    expect(patch.experimentalAgentsEnabled).toBe(true)
  })

  it('lists experimental and ACP fields under the general domain', () => {
    const domains = listDomainSummaries()
    expect(domains.find((d) => d.domain === 'general')).toBeTruthy()
    // ACP owns a session-defaults domain now: every harness must be
    // configurable, which is what the per-harness split is for.
    expect(domains.find((d) => d.domain === 'agent-acp-grok')).toBeTruthy()
    expect(domains.find((d) => d.domain === 'agent-acp-antigravity')).toBeTruthy()
    const guide = buildDomainGuide('general', makeSettings({
      experimentalAgentsEnabled: true,
    }))
    expect(guide?.fields).toMatchObject([
      { key: 'locale' },
      { key: 'analyticsEnabled' },
      { key: 'experimentalAgentsEnabled', currentValue: true },
      { key: 'defaultLaunchPreapprovalEnabled', currentValue: false },
      { key: 'experimentalBotsEnabled', currentValue: false },
      { key: 'experimentalRemoteNodesEnabled', currentValue: false },
      { key: 'experimentalMeshEnabled', currentValue: false },
      { key: 'jevFastLoopEnabled', currentValue: false },
      { key: 'harnessOrder', currentValue: null },
      { key: 'defaultHarness', currentValue: null },
      { key: 'secondaryHarness', currentValue: null },
      ...GENERAL_EXTRA_FIELDS.map((field) => ({ key: field.key })),
    ])
  })
})

describe('settings registry guide', () => {
  it('lists every domain with a field count', () => {
    const domains = listDomainSummaries()
    expect(domains.find((d) => d.domain === 'appearance')).toBeTruthy()
    expect(domains.every((d) => d.fieldCount > 0)).toBe(true)
  })

  it('groups appearance + terminal fields under one appearance domain (matches the Appearance settings page)', () => {
    expect(listDomainSummaries().find((d) => d.domain === 'terminal')).toBeFalsy()
    const guide = buildDomainGuide('appearance', makeSettings({ terminalFontSize: 15 }))
    expect(guide?.fields.map((f) => f.key)).toEqual([
      'themeMode',
      'liquidGlass',
      'uiFontFamily',
      'crispText',
      'autoExpandFileDiffs',
      'autoExpandReasoning',
      'detailChatMode',
      'sessionContinuationHint',
      'sessionContinuationMinContextTokens',
      'terminalFontSize',
      'terminalFontFamily',
      'terminalLightPalette',
      'terminalDarkPalette',
      'mermaidLightTheme',
      'mermaidDarkTheme',
    ])
  })

  it('returns null for an unknown domain and a guide for a known one', () => {
    expect(buildDomainGuide('bogus', makeSettings())).toBeNull()
    expect(buildDomainGuide('updater', makeSettings())).toBeNull()
    const guide = buildDomainGuide('general', makeSettings({ locale: 'zh' }))
    expect(guide?.fields.find((f) => f.key === 'locale')).toMatchObject({ currentValue: 'zh', allowedValues: ['en', 'zh'], clearable: true })
  })
})
