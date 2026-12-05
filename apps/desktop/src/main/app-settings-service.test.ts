import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  readFileSync: vi.fn<(path: string, encoding: string) => string>(),
  writeFileSync: vi.fn<(path: string, content: string) => void>(),
  getPath: vi.fn<(name: string) => string>(),
}))

vi.mock('fs', () => ({
  readFileSync: mocks.readFileSync,
  writeFileSync: mocks.writeFileSync,
}))

vi.mock('electron', () => ({
  app: { getPath: mocks.getPath },
}))

import { dropMiniAppOrderBucket, readAppSettings, saveAppSettings } from './app-settings-service'
import { HARNESS_DEFAULT_BRAND_HUE } from '@superone/shared/harness-brand'

function fileNotFound() {
  const err = new Error('ENOENT') as NodeJS.ErrnoException
  err.code = 'ENOENT'
  throw err
}

describe('app-settings-service', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.getPath.mockReturnValue('/mock-user-data')
  })

  const defaultClaude = {
    defaultModel: '',
    defaultEffort: '',
    defaultPermissionMode: '',
    defaultSandboxMode: '',
    brandHue: null,
    darkBrandHue: null,
    tokenOverrides: {}, darkTokenOverrides: {},
    disabledSkills: [],
    askUserQuestionPreviewFormat: 'markdown',
    drawModInterfaces: true,
    modDevFolders: [],
  }
  const defaultCodex = {
    defaultModel: '',
    defaultReasoningEffort: '',
    defaultPermissionPreset: 'auto-review',
    defaultFastMode: false,
    realtimeVoice: '',
    brandHue: null,
    darkBrandHue: null,
    tokenOverrides: {}, darkTokenOverrides: {},
  }
  const defaultAcpSlot = {
    brandHue: null,
    darkBrandHue: null,
    tokenOverrides: {}, darkTokenOverrides: {},
    defaultModel: '',
    defaultEffort: '',
    defaultPermissionMode: '',
  }
  /** Harnesses whose only preferences are brand theming and session defaults. */
  const defaultBrandOnly = { brandHue: null, darkBrandHue: null, tokenOverrides: {}, darkTokenOverrides: {}, defaultPermissionMode: '' }
  /** Cursor adds a sandbox toggle of its own. */
  const defaultCursor = { ...defaultBrandOnly, defaultSandboxMode: '' }
  const defaultSettings = {
    analyticsEnabled: true,
    notifications: {
      enabled: true,
      kinds: { permission: true, question: true, plan: true, confirm: true, agent: true, completed: true, stalled: true },
    },
    powerMode: 'system',
    closeAction: 'minimize-to-tray',
    experimentalAgentsEnabled: false,
    enabledExperimentalAgents: [],
    experimentalClaudeOpenAiChatEnabled: false,
    defaultLaunchPreapprovalEnabled: false,
    experimentalBotsEnabled: false,
    experimentalRemoteNodesEnabled: false,
    experimentalMeshEnabled: false,
    remoteNodeAccessEnabled: false,
    remoteNodeAccessPort: null,
    crispText: true,
    notificationsPrimedAt: null,
    autoExpandFileDiffs: false,
    allowControllerAppUpdate: true,
    editorVimMode: false,
    editorRelativeLineNumbers: false,
    lspEnabledProjects: [],
    lspEnabledServers: {},
    customLspServers: [],
    autoExpandReasoning: true,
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
    miniAppOrder: {},
    customAppIconPath: null,
    browserBookmarks: [],
    browserBookmarkGroups: [],
    defaultClonePaths: {},
    speechVoices: {},
    harnessOrder: [],
    suggestionHarness: null,
    secondaryHarness: null,
    suggestionMenuHarness: null,
    onboardingCompletedAt: null,
    onboardingEpoch: 0,
    cdpEnabled: true,
    webmcpEnabled: true,
    webmcpTrustedOrigins: [],
    dshSubagentModelSelection: { enabled: false, allowedModels: [] },
    computerUseEnabled: false,
    computerUsePictureInPicture: true,
    computerUseDedicatedDisplayId: null,
    computerUseAllowAllApps: false,
    computerUseAlwaysAllowApps: [],
    deviceControlGrants: [],
    cdpCookiesEnabled: false,
    cdpMockEnabled: false,
    cdpEmulateEnabled: false,
    jevFastLoopEnabled: false,
    schedulingProvider: 'native',
    browserDownloadDir: null,
    browserUserAgentPreset: 'superone',
    browserUserAgentCustom: '',
    browserMultiProfileEnabled: false,
    browserProfiles: [{ id: 'default', name: 'Default', shareWithAgent: true }],
    browserUserDefaultProfileId: 'default',
    browserAgentDefaultProfileId: 'default',
    chromeBridgeDisabledBrowsers: [],
    agentPreference: {
      claude: defaultClaude,
      codex: defaultCodex,
      'acp-grok': defaultAcpSlot,
      'acp-antigravity': defaultAcpSlot,
      cursor: defaultCursor,
      dsh: defaultBrandOnly,
      opencode: defaultBrandOnly,
    },
  }

  describe('readAppSettings', () => {
    it('returns defaults when file does not exist', () => {
      mocks.readFileSync.mockImplementation(fileNotFound)
      expect(readAppSettings()).toEqual(defaultSettings)
    })

    it('round-trips trusted sites and drops malformed tool pins', () => {
      mocks.readFileSync.mockReturnValue(JSON.stringify({
        webmcpTrustedOrigins: [
          { origin: 'https://a.test', tools: { search: 'abc123', broken: 42 } },
          { origin: 'https://b.test' },
          { origin: 'https://a.test', tools: { search: 'duplicate-dropped' } },
          { tools: {} },
        ],
      }))
      expect(readAppSettings().webmcpTrustedOrigins).toEqual([
        { origin: 'https://a.test', tools: { search: 'abc123' } },
        { origin: 'https://b.test', tools: {} },
      ])
    })

    it('reads the dsh subagent model preference, dropping malformed and repeated routes', () => {
      mocks.readFileSync.mockReturnValue(JSON.stringify({
        dshSubagentModelSelection: {
          enabled: true,
          allowedModels: [
            { provider: 'deepseek-official', model: 'deepseek-flash' },
            { provider: 'deepseek-official', model: 'deepseek-flash' },
            { provider: '', model: 'x' },
            { model: 'no-provider' },
          ],
        },
      }))
      expect(readAppSettings().dshSubagentModelSelection).toEqual({
        enabled: true,
        allowedModels: [{ provider: 'deepseek-official', model: 'deepseek-flash' }],
      })
    })

    it('reads schedulingProvider, treating anything but superone as native', () => {
      mocks.readFileSync.mockReturnValue(JSON.stringify({ schedulingProvider: 'superone' }))
      expect(readAppSettings().schedulingProvider).toBe('superone')
      mocks.readFileSync.mockReturnValue(JSON.stringify({ schedulingProvider: 'cron' }))
      expect(readAppSettings().schedulingProvider).toBe('native')
    })

    it('reads a malformed dsh subagent model preference as off', () => {
      mocks.readFileSync.mockReturnValue(JSON.stringify({ dshSubagentModelSelection: 'yes' }))
      expect(readAppSettings().dshSubagentModelSelection).toEqual({ enabled: false, allowedModels: [] })
    })

    it('drops device grants that cannot say which device they cover', () => {
      // A half-read grant is not a narrower grant — it is one nobody can match against
      // or revoke, so it must not survive the read at all.
      mocks.readFileSync.mockReturnValue(JSON.stringify({
        deviceControlGrants: [
          { deviceId: 'ios-sim:1', deviceName: 'iPhone 17', platformVersion: 'iOS 26.4' },
          { deviceId: 'ios-sim:1', deviceName: 'duplicate dropped' },
          { deviceName: 'no device id' },
          { deviceId: 'ios-sim:2' },
        ],
      }))

      expect(readAppSettings().deviceControlGrants).toEqual([
        { deviceId: 'ios-sim:1', deviceName: 'iPhone 17', platformVersion: 'iOS 26.4' },
        // Nameless rows still resolve: the id is what the check matches on, and the
        // device-tab toggle would otherwise have nothing to print.
        { deviceId: 'ios-sim:2', deviceName: 'ios-sim:2' },
      ])
    })

    it('reads saved settings for both agents', () => {
      mocks.readFileSync.mockReturnValue(JSON.stringify({
        analyticsEnabled: false,
        agentPreference: {
          claude: {
            defaultModel: 'claude-sonnet-4-6',
            defaultEffort: 'high',
            defaultPermissionMode: 'acceptEdits',
            defaultSandboxMode: 'off',
          },
          codex: {
            defaultModel: 'gpt-5.4',
            defaultReasoningEffort: 'high',
            defaultPermissionPreset: 'full-access',
            defaultFastMode: true,
          },
        },
      }))
      expect(readAppSettings()).toEqual({
        analyticsEnabled: false,
        notifications: defaultSettings.notifications,
        powerMode: 'system',
    closeAction: 'minimize-to-tray',
        experimentalAgentsEnabled: false,
        enabledExperimentalAgents: [],
        experimentalClaudeOpenAiChatEnabled: false,
        defaultLaunchPreapprovalEnabled: false,
        experimentalBotsEnabled: false,
        experimentalRemoteNodesEnabled: false,
        experimentalMeshEnabled: false,
        remoteNodeAccessEnabled: false,
        remoteNodeAccessPort: null,
        crispText: true,
        notificationsPrimedAt: null,
        autoExpandFileDiffs: false,
        allowControllerAppUpdate: true,
        editorVimMode: false,
        editorRelativeLineNumbers: false,
        lspEnabledProjects: [],
        lspEnabledServers: {},
        customLspServers: [],
        autoExpandReasoning: true,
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
        miniAppOrder: {},
        customAppIconPath: null,
        browserBookmarks: [],
        browserBookmarkGroups: [],
        defaultClonePaths: {},
        speechVoices: {},
        harnessOrder: [],
        suggestionHarness: null,
        secondaryHarness: null,
        suggestionMenuHarness: null,
        onboardingCompletedAt: null,
        onboardingEpoch: 0,
        cdpEnabled: true,
        webmcpEnabled: true,
        webmcpTrustedOrigins: [],
        dshSubagentModelSelection: { enabled: false, allowedModels: [] },
        computerUseEnabled: false,
        computerUsePictureInPicture: true,
        computerUseDedicatedDisplayId: null,
        computerUseAllowAllApps: false,
        computerUseAlwaysAllowApps: [],
        deviceControlGrants: [],
        cdpCookiesEnabled: false,
        cdpMockEnabled: false,
        cdpEmulateEnabled: false,
        jevFastLoopEnabled: false,
        schedulingProvider: 'native',
        browserDownloadDir: null,
        browserUserAgentPreset: 'superone',
        browserUserAgentCustom: '',
    browserMultiProfileEnabled: false,
    browserProfiles: [{ id: 'default', name: 'Default', shareWithAgent: true }],
    browserUserDefaultProfileId: 'default',
    browserAgentDefaultProfileId: 'default',
        chromeBridgeDisabledBrowsers: [],
        agentPreference: {
          claude: {
            defaultModel: 'claude-sonnet-4-6',
            defaultEffort: 'high',
            defaultPermissionMode: 'acceptEdits',
            defaultSandboxMode: 'off',
            brandHue: null,
            darkBrandHue: null,
            tokenOverrides: {}, darkTokenOverrides: {},
            disabledSkills: [],
            askUserQuestionPreviewFormat: 'markdown',
            drawModInterfaces: true,
            modDevFolders: [],
          },
          codex: {
            defaultModel: 'gpt-5.4',
            defaultReasoningEffort: 'high',
            defaultPermissionPreset: 'full-access',
            defaultFastMode: true,
            realtimeVoice: '',
            brandHue: null,
            darkBrandHue: null,
            tokenOverrides: {}, darkTokenOverrides: {},
          },
          'acp-grok': defaultAcpSlot,
      'acp-antigravity': defaultAcpSlot,
          cursor: defaultCursor,
          dsh: defaultBrandOnly,
          opencode: defaultBrandOnly,
        },
      })
    })

    it('ignores invalid boolean values and falls back to default', () => {
      mocks.readFileSync.mockReturnValue(JSON.stringify({ analyticsEnabled: 'yes' }))
      expect(readAppSettings()).toEqual(defaultSettings)
    })

    it('normalizes and deduplicates trusted WebMCP sites', () => {
      mocks.readFileSync.mockReturnValue(JSON.stringify({
        webmcpTrustedOrigins: [
          { origin: ' https://example.com ', tools: { 'add-todo': 'fp1' } },
          { origin: 'https://example.com', tools: { 'add-todo': 'later-wins-not' } },
          { origin: 'https://other.test', tools: { 'late-tool': 'fp2' } },
          { origin: '', tools: {} },
          { origin: 42, tools: {} },
          null,
        ],
      }))

      expect(readAppSettings().webmcpTrustedOrigins).toEqual([
        { origin: 'https://example.com', tools: { 'add-todo': 'fp1' } },
        { origin: 'https://other.test', tools: { 'late-tool': 'fp2' } },
      ])
    })

    it('migrates the legacy closed-lid boolean to the highest power mode', () => {
      mocks.readFileSync.mockReturnValue(JSON.stringify({ keepRunningWithLidClosedOnAc: true }))
      expect(readAppSettings().powerMode).toBe('lid-closed-on-ac')
    })

    it('persists the selected close action and falls back to minimize-to-tray on invalid values', () => {
      mocks.readFileSync.mockImplementation(fileNotFound)
      saveAppSettings({ closeAction: 'ask' })
      const written = mocks.writeFileSync.mock.calls[0][1] as string
      mocks.readFileSync.mockReturnValue(written)

      expect(readAppSettings().closeAction).toBe('ask')

      mocks.readFileSync.mockReturnValue(JSON.stringify({ closeAction: 'invalid' }))
      expect(readAppSettings().closeAction).toBe('minimize-to-tray')
    })

    it('migrates the legacy ACP flag to experimental agents', () => {
      mocks.readFileSync.mockReturnValue(JSON.stringify({
        agentPreference: { acp: { enabled: true } },
      }))
      expect(readAppSettings().experimentalAgentsEnabled).toBe(true)
    })

    it('prefers the experimental agents flag over the legacy ACP flag', () => {
      mocks.readFileSync.mockReturnValue(JSON.stringify({
        experimentalAgentsEnabled: false,
        enabledExperimentalAgents: [],
        agentPreference: { acp: { enabled: true } },
      }))
      expect(readAppSettings().experimentalAgentsEnabled).toBe(false)
    })

    it('takes default launch pre-approval from the retired Agent Profiles flag until it is set', () => {
      mocks.readFileSync.mockReturnValue(JSON.stringify({ experimentalAgentProfilesEnabled: true }))
      expect(readAppSettings().defaultLaunchPreapprovalEnabled).toBe(true)
      mocks.readFileSync.mockReturnValue(JSON.stringify({ experimentalAgentProfilesEnabled: true, defaultLaunchPreapprovalEnabled: false }))
      expect(readAppSettings().defaultLaunchPreapprovalEnabled).toBe(false)
    })

    it('ignores invalid claude preference values and falls back to defaults', () => {
      mocks.readFileSync.mockReturnValue(JSON.stringify({
        analyticsEnabled: true,
        agentPreference: {
          claude: {
            defaultModel: 123,
            defaultEffort: 'bogus',
            defaultPermissionMode: 'unknown',
            defaultSandboxMode: 'nope',
          },
        },
      }))
      expect(readAppSettings()).toEqual(defaultSettings)
    })

    it('ignores invalid codex preference values and falls back to defaults', () => {
      mocks.readFileSync.mockReturnValue(JSON.stringify({
        analyticsEnabled: true,
        agentPreference: {
          codex: {
            defaultModel: 123,
            defaultReasoningEffort: 'turbo',
            defaultPermissionPreset: 'unrestricted',
            realtimeVoice: 'Cove!',
          },
        },
      }))
      expect(readAppSettings()).toEqual(defaultSettings)
    })

    it('reads legacy flat codex preference fields for backward compatibility', () => {
      mocks.readFileSync.mockReturnValue(JSON.stringify({
        analyticsEnabled: false,
        codexDefaultModel: 'gpt-5.4',
        codexDefaultReasoningEffort: 'low',
      }))
      expect(readAppSettings()).toEqual({
        analyticsEnabled: false,
        notifications: defaultSettings.notifications,
        powerMode: 'system',
    closeAction: 'minimize-to-tray',
        experimentalAgentsEnabled: false,
        enabledExperimentalAgents: [],
        experimentalClaudeOpenAiChatEnabled: false,
        defaultLaunchPreapprovalEnabled: false,
        experimentalBotsEnabled: false,
        experimentalRemoteNodesEnabled: false,
        experimentalMeshEnabled: false,
        remoteNodeAccessEnabled: false,
        remoteNodeAccessPort: null,
        crispText: true,
        notificationsPrimedAt: null,
        autoExpandFileDiffs: false,
        allowControllerAppUpdate: true,
        editorVimMode: false,
        editorRelativeLineNumbers: false,
        lspEnabledProjects: [],
        lspEnabledServers: {},
        customLspServers: [],
        autoExpandReasoning: true,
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
        miniAppOrder: {},
        customAppIconPath: null,
        browserBookmarks: [],
        browserBookmarkGroups: [],
        defaultClonePaths: {},
        speechVoices: {},
        harnessOrder: [],
        suggestionHarness: null,
        secondaryHarness: null,
        suggestionMenuHarness: null,
        onboardingCompletedAt: null,
        onboardingEpoch: 0,
        cdpEnabled: true,
        webmcpEnabled: true,
        webmcpTrustedOrigins: [],
        dshSubagentModelSelection: { enabled: false, allowedModels: [] },
        computerUseEnabled: false,
        computerUsePictureInPicture: true,
        computerUseDedicatedDisplayId: null,
        computerUseAllowAllApps: false,
        computerUseAlwaysAllowApps: [],
        deviceControlGrants: [],
        cdpCookiesEnabled: false,
        cdpMockEnabled: false,
        cdpEmulateEnabled: false,
        jevFastLoopEnabled: false,
        schedulingProvider: 'native',
        browserDownloadDir: null,
        browserUserAgentPreset: 'superone',
        browserUserAgentCustom: '',
    browserMultiProfileEnabled: false,
    browserProfiles: [{ id: 'default', name: 'Default', shareWithAgent: true }],
    browserUserDefaultProfileId: 'default',
    browserAgentDefaultProfileId: 'default',
        chromeBridgeDisabledBrowsers: [],
        agentPreference: {
          claude: defaultClaude,
          codex: {
            defaultModel: 'gpt-5.4',
            defaultReasoningEffort: 'low',
            defaultPermissionPreset: 'auto-review',
            defaultFastMode: false,
            realtimeVoice: '',
            brandHue: null,
            darkBrandHue: null,
            tokenOverrides: {}, darkTokenOverrides: {},
          },
          'acp-grok': defaultAcpSlot,
      'acp-antigravity': defaultAcpSlot,
          cursor: defaultCursor,
          dsh: defaultBrandOnly,
          opencode: defaultBrandOnly,
        },
      })
    })

    it('reads and clears suggestionHarness preference', () => {
      mocks.readFileSync.mockReturnValue(JSON.stringify({
        suggestionHarness: { provider: 'codex', acpAgentId: null },
      }))
      expect(readAppSettings().suggestionHarness).toEqual({ provider: 'codex', acpAgentId: null })

      mocks.readFileSync.mockReturnValue(JSON.stringify({
        suggestionHarness: { provider: 'acp', acpAgentId: 'grok-build' },
      }))
      expect(readAppSettings().suggestionHarness).toEqual({ provider: 'acp-grok', acpAgentId: 'grok-build' })

      mocks.readFileSync.mockReturnValue(JSON.stringify({
        suggestionHarness: { provider: 'acp' },
      }))
      expect(readAppSettings().suggestionHarness).toEqual({ provider: 'acp-grok', acpAgentId: 'grok-build' })
    })

    it('clears secondaryHarness when save would make it equal default', () => {
      mocks.readFileSync.mockReturnValue(JSON.stringify({
        suggestionHarness: { provider: 'claude', acpAgentId: null },
        secondaryHarness: { provider: 'codex', acpAgentId: null },
      }))
      const result = saveAppSettings({
        secondaryHarness: { provider: 'claude', acpAgentId: null },
      })
      expect(result.suggestionHarness).toEqual({ provider: 'claude', acpAgentId: null })
      expect(result.secondaryHarness).toBeNull()
    })

    it('reads secondaryHarness and string defaultHarness alias keys', () => {
      mocks.readFileSync.mockReturnValue(JSON.stringify({
        secondaryHarness: { provider: 'codex', acpAgentId: null },
      }))
      expect(readAppSettings().secondaryHarness).toEqual({ provider: 'codex', acpAgentId: null })

      mocks.readFileSync.mockReturnValue(JSON.stringify({
        defaultHarness: 'acp:grok-build',
        secondaryHarness: 'claude',
      }))
      expect(readAppSettings().suggestionHarness).toEqual({ provider: 'acp-grok', acpAgentId: 'grok-build' })
      expect(readAppSettings().secondaryHarness).toEqual({ provider: 'claude', acpAgentId: null })

      mocks.readFileSync.mockReturnValue(JSON.stringify({
        secondaryHarness: 'auto',
      }))
      expect(readAppSettings().secondaryHarness).toBeNull()
    })

    it('derives default/secondary pins from harnessOrder on read and save', () => {
      mocks.readFileSync.mockReturnValue(JSON.stringify({
        harnessOrder: ['codex', 'acp:grok-build', 'claude'],
        suggestionHarness: { provider: 'claude', acpAgentId: null },
        secondaryHarness: { provider: 'claude', acpAgentId: null },
      }))
      const read = readAppSettings()
      expect(read.harnessOrder).toEqual(['codex', 'acp-grok', 'claude'])
      expect(read.suggestionHarness).toEqual({ provider: 'codex', acpAgentId: null })
      expect(read.secondaryHarness).toEqual({ provider: 'acp-grok', acpAgentId: 'grok-build' })

      mocks.readFileSync.mockReturnValue(JSON.stringify({
        harnessOrder: ['claude', 'codex'],
      }))
      const saved = saveAppSettings({
        harnessOrder: ['opencode', 'claude', 'codex'],
      })
      expect(saved.harnessOrder).toEqual(['opencode', 'claude', 'codex'])
      expect(saved.suggestionHarness).toEqual({ provider: 'opencode', acpAgentId: null })
      expect(saved.secondaryHarness).toEqual({ provider: 'claude', acpAgentId: null })
    })

    it('round-trips Cursor and dsh in harnessOrder', () => {
      mocks.readFileSync.mockReturnValue(JSON.stringify({
        harnessOrder: ['claude', 'codex'],
      }))
      const expectedOrder = ['dsh', 'cursor', 'opencode', 'claude', 'codex']
      const saved = saveAppSettings({ harnessOrder: expectedOrder })

      expect(saved.harnessOrder).toEqual(expectedOrder)
      expect(saved.suggestionHarness).toEqual({ provider: 'dsh', acpAgentId: null })
      expect(saved.secondaryHarness).toEqual({ provider: 'cursor', acpAgentId: null })

      mocks.readFileSync.mockReturnValue(JSON.stringify(saved))
      const reread = readAppSettings()
      expect(reread.harnessOrder).toEqual(expectedOrder)
      expect(reread.suggestionHarness).toEqual({ provider: 'dsh', acpAgentId: null })
      expect(reread.secondaryHarness).toEqual({ provider: 'cursor', acpAgentId: null })
    })

    it('moves pins within harnessOrder when default/secondary are patched', () => {
      mocks.readFileSync.mockReturnValue(JSON.stringify({
        harnessOrder: ['claude', 'codex', 'acp:grok-build'],
      }))
      const result = saveAppSettings({
        suggestionHarness: { provider: 'acp-grok', acpAgentId: 'grok-build' },
      })
      expect(result.harnessOrder[0]).toBe('acp-grok')
      expect(result.suggestionHarness).toEqual({ provider: 'acp-grok', acpAgentId: 'grok-build' })
      expect(result.secondaryHarness).toEqual({ provider: 'claude', acpAgentId: null })
    })

    it('reads and clears suggestionMenuHarness preference', () => {
      mocks.readFileSync.mockReturnValue(JSON.stringify({
        suggestionMenuHarness: { provider: 'acp', acpAgentId: 'grok-build' },
      }))
      expect(readAppSettings().suggestionMenuHarness).toEqual({
        provider: 'acp-grok',
        acpAgentId: 'grok-build',
      })

      mocks.readFileSync.mockReturnValue(JSON.stringify({
        suggestionMenuHarness: { provider: 'codex', acpAgentId: null },
      }))
      expect(readAppSettings().suggestionMenuHarness).toEqual({ provider: 'codex', acpAgentId: null })

      mocks.readFileSync.mockReturnValue(JSON.stringify({
        suggestionMenuHarness: { provider: 'acp' },
      }))
      expect(readAppSettings().suggestionMenuHarness).toEqual({ provider: 'acp-grok', acpAgentId: 'grok-build' })
    })

    it('returns defaults on corrupt JSON', () => {
      mocks.readFileSync.mockReturnValue('not-json')
      expect(readAppSettings()).toEqual(defaultSettings)
    })
  })

  describe('saveAppSettings', () => {
    it('persists the WebMCP feature flag independently of CDP', () => {
      mocks.readFileSync.mockImplementation(fileNotFound)
      const saved = saveAppSettings({ webmcpEnabled: false })
      expect(saved.webmcpEnabled).toBe(false)
      expect(saved.cdpEnabled).toBe(true)
    })

    it('normalizes trusted WebMCP sites on save', () => {
      mocks.readFileSync.mockImplementation(fileNotFound)
      const saved = saveAppSettings({
        webmcpTrustedOrigins: [
          { origin: ' https://example.com ', tools: { 'add-todo': 'fp1' } },
          { origin: 'https://example.com', tools: { 'add-todo': 'dupe' } },
        ],
      })

      expect(saved.webmcpTrustedOrigins).toEqual([
        { origin: 'https://example.com', tools: { 'add-todo': 'fp1' } },
      ])
    })

    it('persists the selected power mode', () => {
      mocks.readFileSync.mockImplementation(fileNotFound)
      saveAppSettings({ powerMode: 'lid-closed-on-ac' })
      const written = mocks.writeFileSync.mock.calls[0][1] as string
      mocks.readFileSync.mockReturnValue(written)

      expect(readAppSettings().powerMode).toBe('lid-closed-on-ac')
    })

    it('persists the selected close action and falls back to minimize-to-tray on invalid values', () => {
      mocks.readFileSync.mockImplementation(fileNotFound)
      saveAppSettings({ closeAction: 'ask' })
      const written = mocks.writeFileSync.mock.calls[0][1] as string
      mocks.readFileSync.mockReturnValue(written)

      expect(readAppSettings().closeAction).toBe('ask')

      mocks.readFileSync.mockReturnValue(JSON.stringify({ closeAction: 'invalid' }))
      expect(readAppSettings().closeAction).toBe('minimize-to-tray')
    })

    it('does not treat a concrete ACP slot write as the legacy experimental flag', () => {
      mocks.readFileSync.mockImplementation(fileNotFound)
      const result = saveAppSettings({ agentPreference: { 'acp-grok': { defaultModel: 'grok-4' } } })
      expect(result.experimentalAgentsEnabled).toBe(false)
      expect(result.agentPreference['acp-grok'].defaultModel).toBe('grok-4')
    })

    it.each(Object.keys(HARNESS_DEFAULT_BRAND_HUE))(
      'persists a brand hue for every harness — %s',
      (harness) => {
        // Every HarnessId needs its own agentPreference slot. Without one the
        // sanitizer drops the write and APP_SETTINGS_CHANGED then resets the
        // store, so the palette slider snaps back instead of failing loudly.
        mocks.readFileSync.mockImplementation(fileNotFound)
        const saved = saveAppSettings({ agentPreference: { [harness]: { brandHue: 123 } } })
        const slot = (saved.agentPreference as Record<string, { brandHue: number | null }>)[harness]
        expect(slot, `agentPreference.${harness} is missing`).toBeDefined()
        expect(slot.brandHue, `agentPreference.${harness}.brandHue was dropped`).toBe(123)

        mocks.readFileSync.mockReturnValue(JSON.stringify(saved))
        const reread = (readAppSettings().agentPreference as Record<string, { brandHue: number | null }>)[harness]
        expect(reread.brandHue, `agentPreference.${harness}.brandHue did not survive a reload`).toBe(123)
      },
    )

    it('round-trips brand theming for harnesses that store nothing else', () => {
      // dsh and cursor have no other app-level preference, so they had no slot
      // at all: the sanitizer dropped the write and the settings broadcast then
      // reset the store, which read to the user as "the colour will not change".
      mocks.readFileSync.mockImplementation(fileNotFound)
      const saved = saveAppSettings({
        agentPreference: {
          dsh: { brandHue: 312, tokenOverrides: { '--primary': { h: 312 } } },
          cursor: { brandHue: 96 },
        },
      })
      expect(saved.agentPreference.dsh.brandHue).toBe(312)
      expect(saved.agentPreference.dsh.tokenOverrides).toEqual({ '--primary': { h: 312 } })
      expect(saved.agentPreference.cursor.brandHue).toBe(96)

      // and survives a read back from disk
      mocks.readFileSync.mockReturnValue(JSON.stringify(saved))
      const reread = readAppSettings()
      expect(reread.agentPreference.dsh.brandHue).toBe(312)
      expect(reread.agentPreference.cursor.brandHue).toBe(96)
    })

    it('merges claude patch with existing settings', () => {
      mocks.readFileSync.mockReturnValue(JSON.stringify({
        analyticsEnabled: true,
        agentPreference: {
          claude: defaultClaude,
          codex: defaultCodex,
        },
      }))

      const result = saveAppSettings({
        agentPreference: {
          claude: {
            defaultModel: 'claude-sonnet-4-6',
            defaultPermissionMode: 'plan',
          },
        },
      })
      expect(result.agentPreference.claude.defaultModel).toBe('claude-sonnet-4-6')
      expect(result.agentPreference.claude.defaultPermissionMode).toBe('plan')
      expect(result.agentPreference.claude.defaultEffort).toBe('')
      expect(result.agentPreference.claude.defaultSandboxMode).toBe('')
      expect(result.agentPreference.codex).toEqual(defaultCodex)
    })

    it('merges codex patch while preserving claude section', () => {
      mocks.readFileSync.mockReturnValue(JSON.stringify({
        analyticsEnabled: true,
        agentPreference: {
          claude: {
            defaultModel: 'claude-opus-4-8',
            defaultEffort: 'max',
            defaultPermissionMode: 'default',
            defaultSandboxMode: 'on',
          },
          codex: defaultCodex,
        },
      }))

      const result = saveAppSettings({
        agentPreference: {
          codex: { defaultModel: 'gpt-5.4', defaultPermissionPreset: 'read-only', defaultFastMode: true, realtimeVoice: 'juniper' },
        },
      })
      expect(result.agentPreference.claude.defaultModel).toBe('claude-opus-4-8')
      expect(result.agentPreference.codex.defaultModel).toBe('gpt-5.4')
      expect(result.agentPreference.codex.defaultFastMode).toBe(true)
      expect(result.agentPreference.codex.defaultPermissionPreset).toBe('read-only')
      expect(result.agentPreference.codex.realtimeVoice).toBe('juniper')
    })

    it('defaults Codex Fast mode off when the preference is absent', () => {
      mocks.readFileSync.mockReturnValue(JSON.stringify({
        agentPreference: { codex: { defaultModel: 'gpt-5.4' } },
      }))

      expect(readAppSettings().agentPreference.codex.defaultFastMode).toBe(false)
    })

    it('normalizes Codex realtime voice ids and rejects invalid patches', () => {
      mocks.readFileSync.mockReturnValue(JSON.stringify({
        agentPreference: { codex: { ...defaultCodex, realtimeVoice: ' Cove ' } },
      }))

      expect(readAppSettings().agentPreference.codex.realtimeVoice).toBe('cove')
      expect(saveAppSettings({
        agentPreference: { codex: { realtimeVoice: '../voice' } },
      }).agentPreference.codex.realtimeVoice).toBe('cove')
    })

    it('creates file with defaults merged when file does not exist', () => {
      mocks.readFileSync.mockImplementation(fileNotFound)

      const result = saveAppSettings({})
      expect(result).toEqual(defaultSettings)
      expect(mocks.writeFileSync).toHaveBeenCalledOnce()
    })

    it('persists a normalized Computer Use display id and clears it with null', () => {
      mocks.readFileSync.mockImplementation(fileNotFound)

      const selected = saveAppSettings({ computerUseDedicatedDisplayId: ' 69733382 ' })
      expect(selected.computerUseDedicatedDisplayId).toBe('69733382')

      const written = mocks.writeFileSync.mock.calls[0][1] as string
      mocks.readFileSync.mockReturnValue(written)
      expect(readAppSettings().computerUseDedicatedDisplayId).toBe('69733382')

      const cleared = saveAppSettings({ computerUseDedicatedDisplayId: null })
      expect(cleared.computerUseDedicatedDisplayId).toBeNull()
    })

    // The dsh self-referential toolset is an opt-in the user has to make
    // deliberately, so it has to survive a round trip rather than being
    // re-defaulted on the next save.

    it('persists disabledSkills round-trip', () => {
      mocks.readFileSync.mockImplementation(fileNotFound)

      saveAppSettings({ agentPreference: { claude: { disabledSkills: ['release', 'loop'] } } })
      const written = mocks.writeFileSync.mock.calls[0][1] as string
      mocks.readFileSync.mockReturnValue(written)

      const reloaded = readAppSettings()
      expect(reloaded.agentPreference.claude.disabledSkills).toEqual(['release', 'loop'])
    })

    it('rejects non-string entries in disabledSkills on read', () => {
      mocks.readFileSync.mockReturnValue(JSON.stringify({
        agentPreference: { claude: { disabledSkills: ['release', 42, null, 'loop'] } },
      }))
      const reloaded = readAppSettings()
      expect(reloaded.agentPreference.claude.disabledSkills).toEqual(['release', 'loop'])
    })

    it('persists per-project miniAppOrder round-trip', () => {
      mocks.readFileSync.mockImplementation(fileNotFound)

      saveAppSettings({ miniAppOrder: { projA: ['weather', 'notes'] } })
      const written = mocks.writeFileSync.mock.calls[0][1] as string
      mocks.readFileSync.mockReturnValue(written)

      expect(readAppSettings().miniAppOrder).toEqual({ projA: ['weather', 'notes'] })
    })

    it('merges defaultClonePaths per connection and clears with empty string', () => {
      mocks.readFileSync.mockReturnValue(
        JSON.stringify({ defaultClonePaths: { local: '~/Projects/', remote1: '/home/x/' } }),
      )
      const result = saveAppSettings({ defaultClonePaths: { local: '~/Github/', remote1: '' } })
      expect(result.defaultClonePaths).toEqual({ local: '~/Github/' })
    })

    it('merges speechVoices per credential and clears with empty string', () => {
      mocks.readFileSync.mockReturnValue(
        JSON.stringify({ speechVoices: { 'cred-a': 'alloy', 'cred-b': 'Kore' } }),
      )
      const result = saveAppSettings({ speechVoices: { 'cred-a': 'marin', 'cred-b': '' } })
      expect(result.speechVoices).toEqual({ 'cred-a': 'marin' })
    })

    it('merges miniAppOrder per project bucket, leaving other projects intact', () => {
      mocks.readFileSync.mockReturnValue(JSON.stringify({ miniAppOrder: { projA: ['x'], projB: ['y'] } }))
      const result = saveAppSettings({ miniAppOrder: { projA: ['x', 'z'] } })
      expect(result.miniAppOrder).toEqual({ projA: ['x', 'z'], projB: ['y'] })
    })

    it('preserves miniAppOrder when an unrelated patch is saved', () => {
      mocks.readFileSync.mockReturnValue(JSON.stringify({ miniAppOrder: { projA: ['a', 'b'] } }))
      const result = saveAppSettings({ analyticsEnabled: false })
      expect(result.miniAppOrder).toEqual({ projA: ['a', 'b'] })
    })

    it('rejects non-string entries within a project bucket on read', () => {
      mocks.readFileSync.mockReturnValue(JSON.stringify({ miniAppOrder: { projA: ['a', 7, null, 'b'] } }))
      expect(readAppSettings().miniAppOrder).toEqual({ projA: ['a', 'b'] })
    })

    it('resets a legacy flat-array miniAppOrder to an empty map', () => {
      mocks.readFileSync.mockReturnValue(JSON.stringify({ miniAppOrder: ['weather', 'notes'] }))
      expect(readAppSettings().miniAppOrder).toEqual({})
    })

    it('dropMiniAppOrderBucket removes only the given project bucket', () => {
      mocks.readFileSync.mockReturnValue(JSON.stringify({ miniAppOrder: { projA: ['a'], projB: ['b'] } }))
      dropMiniAppOrderBucket('projA')
      const written = JSON.parse(mocks.writeFileSync.mock.calls[0][1] as string)
      expect(written.miniAppOrder).toEqual({ projB: ['b'] })
    })

    it('dropMiniAppOrderBucket is a no-op when the project has no bucket', () => {
      mocks.readFileSync.mockReturnValue(JSON.stringify({ miniAppOrder: { projB: ['b'] } }))
      dropMiniAppOrderBucket('projA')
      expect(mocks.writeFileSync).not.toHaveBeenCalled()
    })


    it('persists light and dark terminal palettes independently', () => {
      mocks.readFileSync.mockImplementation(fileNotFound)
      saveAppSettings({ terminalLightPalette: 'tokyo-day', terminalDarkPalette: 'dracula' })
      const written = mocks.writeFileSync.mock.calls[0][1] as string
      mocks.readFileSync.mockReturnValue(written)
      const reloaded = readAppSettings()
      expect(reloaded.terminalLightPalette).toBe('tokyo-day')
      expect(reloaded.terminalDarkPalette).toBe('dracula')
    })

    it('resets a terminal palette back to null when patch passes null', () => {
      mocks.readFileSync.mockReturnValue(JSON.stringify({ terminalDarkPalette: 'one-dark' }))
      const result = saveAppSettings({ terminalDarkPalette: null })
      expect(result.terminalDarkPalette).toBeNull()
    })

    it('falls back to null when a stored terminal palette is not a string', () => {
      mocks.readFileSync.mockReturnValue(JSON.stringify({ terminalDarkPalette: 42 }))
      expect(readAppSettings().terminalDarkPalette).toBeNull()
    })

    it('persists light and dark mermaid themes independently', () => {
      mocks.readFileSync.mockImplementation(fileNotFound)
      saveAppSettings({ mermaidLightTheme: 'forest', mermaidDarkTheme: 'neo-dark' })
      const written = mocks.writeFileSync.mock.calls[0][1] as string
      mocks.readFileSync.mockReturnValue(written)
      const reloaded = readAppSettings()
      expect(reloaded.mermaidLightTheme).toBe('forest')
      expect(reloaded.mermaidDarkTheme).toBe('neo-dark')
    })

    it('resets a mermaid theme back to null when patch passes null', () => {
      mocks.readFileSync.mockReturnValue(JSON.stringify({ mermaidDarkTheme: 'redux-dark' }))
      const result = saveAppSettings({ mermaidDarkTheme: null })
      expect(result.mermaidDarkTheme).toBeNull()
    })

    it('falls back to null when a stored mermaid theme is not a string', () => {
      mocks.readFileSync.mockReturnValue(JSON.stringify({ mermaidLightTheme: 7 }))
      expect(readAppSettings().mermaidLightTheme).toBeNull()
    })

    it('persists terminalFontSize round-trip and clamps out-of-range values', () => {
      mocks.readFileSync.mockImplementation(fileNotFound)
      saveAppSettings({ terminalFontSize: 16 })
      let written = mocks.writeFileSync.mock.calls[0][1] as string
      mocks.readFileSync.mockReturnValue(written)
      expect(readAppSettings().terminalFontSize).toBe(16)

      mocks.writeFileSync.mockClear()
      saveAppSettings({ terminalFontSize: 200 })
      written = mocks.writeFileSync.mock.calls[0][1] as string
      mocks.readFileSync.mockReturnValue(written)
      expect(readAppSettings().terminalFontSize).toBe(22)
    })

    it('falls back to default 14 when stored terminalFontSize is invalid', () => {
      mocks.readFileSync.mockReturnValue(JSON.stringify({ terminalFontSize: 'large' }))
      expect(readAppSettings().terminalFontSize).toBe(14)
    })

    it('persists terminal and UI font families independently', () => {
      mocks.readFileSync.mockImplementation(fileNotFound)
      saveAppSettings({ terminalFontFamily: 'Maple Mono', uiFontFamily: 'MiSans' })
      const written = mocks.writeFileSync.mock.calls[0][1] as string
      mocks.readFileSync.mockReturnValue(written)
      const reloaded = readAppSettings()
      expect(reloaded.terminalFontFamily).toBe('Maple Mono')
      expect(reloaded.uiFontFamily).toBe('MiSans')
    })

    it('resets a font family to null when patch passes null', () => {
      mocks.readFileSync.mockReturnValue(JSON.stringify({ uiFontFamily: 'MiSans' }))
      expect(saveAppSettings({ uiFontFamily: null }).uiFontFamily).toBeNull()
    })

    it('falls back to null when a stored font family is not a string', () => {
      mocks.readFileSync.mockReturnValue(JSON.stringify({ terminalFontFamily: 123 }))
      expect(readAppSettings().terminalFontFamily).toBeNull()
    })

    it('persists customAppIconPath round-trip', () => {
      mocks.readFileSync.mockImplementation(fileNotFound)
      saveAppSettings({ customAppIconPath: '/mock-user-data/custom-app-icon.png' })
      const written = mocks.writeFileSync.mock.calls[0][1] as string
      mocks.readFileSync.mockReturnValue(written)
      expect(readAppSettings().customAppIconPath).toBe('/mock-user-data/custom-app-icon.png')
    })

    it('resets customAppIconPath back to null when patch passes null', () => {
      mocks.readFileSync.mockReturnValue(JSON.stringify({ customAppIconPath: '/some/icon.png' }))
      const result = saveAppSettings({ customAppIconPath: null })
      expect(result.customAppIconPath).toBeNull()
    })

    it('falls back to null when stored customAppIconPath is not a string', () => {
      mocks.readFileSync.mockReturnValue(JSON.stringify({ customAppIconPath: 123 }))
      expect(readAppSettings().customAppIconPath).toBeNull()
    })

    it('preserves customAppIconPath when an unrelated patch is saved', () => {
      mocks.readFileSync.mockReturnValue(JSON.stringify({ customAppIconPath: '/some/icon.png' }))
      const result = saveAppSettings({ analyticsEnabled: false })
      expect(result.customAppIconPath).toBe('/some/icon.png')
    })
  })

  describe('browserDownloadDir', () => {
    it('defaults to null so downloads follow the OS Downloads folder', () => {
      mocks.readFileSync.mockImplementation(fileNotFound)
      expect(readAppSettings().browserDownloadDir).toBeNull()
    })

    it('stores an absolute directory the user picked', () => {
      mocks.readFileSync.mockImplementation(fileNotFound)
      const result = saveAppSettings({ browserDownloadDir: '/Users/dev/Downloads/SuperOne' })
      expect(result.browserDownloadDir).toBe('/Users/dev/Downloads/SuperOne')
    })

    it('clears back to the OS folder on null or an empty string', () => {
      mocks.readFileSync.mockReturnValue(JSON.stringify({ browserDownloadDir: '/Users/dev/dl' }))
      expect(saveAppSettings({ browserDownloadDir: null }).browserDownloadDir).toBeNull()
      expect(saveAppSettings({ browserDownloadDir: '  ' }).browserDownloadDir).toBeNull()
    })

    it('rejects a relative path, which has no meaningful base in the main process', () => {
      mocks.readFileSync.mockImplementation(fileNotFound)
      expect(saveAppSettings({ browserDownloadDir: 'downloads' }).browserDownloadDir).toBeNull()
    })

    it('drops a stored value that is not a usable absolute path', () => {
      mocks.readFileSync.mockReturnValue(JSON.stringify({ browserDownloadDir: 42 }))
      expect(readAppSettings().browserDownloadDir).toBeNull()
    })
  })
})
