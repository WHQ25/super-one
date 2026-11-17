import type { AppSettings, AppSettingsPatch, ConfigConfirmField, HarnessId } from '@superone/shared/agent-types'
import { HARNESS_CAPABILITIES } from '@superone/shared/harness/harness-capabilities'
import { HARNESS_LAUNCH_OPTIONS } from '@superone/shared/launch-options'
import { SESSION_CONTINUATION_MIN_CONTEXT_TOKENS } from '@superone/shared/session-continuation'
import { CLAUDE_EXTRA_FIELDS, DSH_SUBAGENT_FIELD, GENERAL_EXTRA_FIELDS, THEME_MODE_FIELD } from './settings-extra-fields'
import {
  parseSuggestionHarnessKey,
  readCodexRealtimeVoice,
  serializeSuggestionHarness,
} from '../app-settings-service'

export type ConfigValue = string | number | boolean | null | unknown[] | Record<string, unknown>

export interface SettingsFieldDef {
  key: string
  label: string
  type: 'boolean' | 'enum' | 'number' | 'string' | 'json'
  parse?: (raw: unknown) => ConfigValue
  enumValues?: readonly string[]
  min?: number
  max?: number
  /** Empty representation when the field is reset to default. undefined = not clearable. */
  clearTo?: '' | null
  note?: string
  read: (s: AppSettings) => ConfigValue
  toPatch: (value: ConfigValue) => AppSettingsPatch
}

export interface SettingsDomainDef {
  domain: string
  label: string
  description: string
  fields: SettingsFieldDef[]
}

/**
 * Session defaults for the harnesses whose only app-level settings are these.
 * Generated from the harness table rather than hand-listed, so adding a harness
 * cannot silently leave it unconfigurable. Harnesses whose permissions are
 * configured natively expose no permission-mode setting here.
 *
 * Claude and Codex are excluded because they own richer domains of their own.
 */
const SESSION_DEFAULT_HARNESSES = ['acp-grok', 'acp-antigravity', 'cursor', 'dsh', 'opencode'] as const

const SESSION_DEFAULT_DOMAINS: SettingsDomainDef[] = SESSION_DEFAULT_HARNESSES
  .filter((harnessId) => HARNESS_LAUNCH_OPTIONS[harnessId].permissionModes.length > 0)
  .map((harnessId) => ({
  domain: `agent-${harnessId}`,
  label: `${HARNESS_CAPABILITIES[harnessId].displayName} Defaults`,
  description: `Default settings for new ${HARNESS_CAPABILITIES[harnessId].displayName} chat sessions.`,
  fields: [
    ...(harnessId === 'dsh' ? [DSH_SUBAGENT_FIELD] : []),
    {
      key: `${harnessId}DefaultPermissionMode`,
      label: 'Default Permission Mode',
      type: 'enum',
      // Each harness advertises only the modes it can execute.
      enumValues: HARNESS_LAUNCH_OPTIONS[harnessId].permissionModes,
      clearTo: '',
      note: 'Permission mode new sessions on this harness start in. Clear to use its own default.',
      read: (s) => s.agentPreference[harnessId].defaultPermissionMode,
      toPatch: (v) => ({
        agentPreference: { [harnessId]: { defaultPermissionMode: (v ?? '') as PermissionModeValue } },
      }),
    },
    ...(HARNESS_LAUNCH_OPTIONS[harnessId].sandboxModes.length > 0 ? [{
      key: `${harnessId}DefaultSandboxMode`,
      label: 'Default Sandbox Mode',
      type: 'enum' as const,
      enumValues: HARNESS_LAUNCH_OPTIONS[harnessId].sandboxModes,
      clearTo: '' as const,
      read: (s: AppSettings) => (s.agentPreference[harnessId] as { defaultSandboxMode?: string }).defaultSandboxMode ?? '',
      toPatch: (v: ConfigValue) => ({
        agentPreference: { [harnessId]: { defaultSandboxMode: (v ?? '') as SandboxModeValue } },
      }),
    }] : []),
  ],
}))

type PermissionModeValue = AppSettings['agentPreference']['claude']['defaultPermissionMode']
type SandboxModeValue = AppSettings['agentPreference']['claude']['defaultSandboxMode']

const EFFORT_VALUES = ['low', 'medium', 'high', 'xhigh', 'max'] as const
const PERMISSION_VALUES = ['default', 'acceptEdits', 'bypassPermissions', 'plan', 'dontAsk', 'auto'] as const
const SANDBOX_VALUES = ['off', 'on', 'auto'] as const
const CODEX_EFFORT_VALUES = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'] as const
const CODEX_PERMISSION_VALUES = ['read-only', 'default', 'auto-review', 'full-access'] as const
const QUESTION_PREVIEW_FORMAT_VALUES = ['markdown', 'html'] as const
const TERMINAL_LIGHT_PALETTE_VALUES = ['catppuccin-latte', 'github-light', 'atom-one-light', 'ayu-light', 'dayfox', 'bluloco-light'] as const
const TERMINAL_DARK_PALETTE_VALUES = ['monokai-remastered', 'catppuccin-mocha', 'tokyo-night', 'dracula', 'gruvbox-dark', 'nord', 'rose-pine'] as const
const MERMAID_LIGHT_THEME_VALUES = ['default', 'forest', 'neutral', 'neo', 'redux', 'redux-color'] as const
const MERMAID_DARK_THEME_VALUES = ['dark', 'neutral', 'neo-dark', 'redux-dark', 'redux-dark-color'] as const

const ALL_SETTINGS_DOMAINS: SettingsDomainDef[] = [
  {
    domain: 'general',
    label: 'General',
    description: 'Language, notifications, power, privacy, and experimental features — matches the General settings page.',
    fields: [
      {
        key: 'locale',
        label: 'Language',
        type: 'enum',
        enumValues: ['en', 'zh'],
        clearTo: '',
        note: 'Clear to follow the system language.',
        read: (s) => s.locale,
        toPatch: (v) => ({ locale: (v ?? '') as AppSettings['locale'] }),
      },
      {
        key: 'analyticsEnabled',
        label: 'Analytics',
        type: 'boolean',
        note: 'Anonymous usage analytics.',
        read: (s) => s.analyticsEnabled,
        toPatch: (v) => ({ analyticsEnabled: v as boolean }),
      },
      {
        key: 'experimentalAgentsEnabled',
        label: 'Enable Experimental Agents',
        type: 'boolean',
        read: (s) => s.experimentalAgentsEnabled,
        toPatch: (v) => ({ experimentalAgentsEnabled: v as boolean }),
      },
      {
        key: 'defaultLaunchPreapprovalEnabled',
        label: 'Pre-approve default launches',
        type: 'boolean',
        note: 'Experimental: a local same-project collaboration launch of a built-in agent at the user\'s current defaults starts without a confirmation card. Other launches still ask.',
        read: (s) => s.defaultLaunchPreapprovalEnabled,
        toPatch: (v) => ({ defaultLaunchPreapprovalEnabled: v as boolean }),
      },
      {
        key: 'experimentalBotsEnabled',
        label: 'Enable Bots',
        type: 'boolean',
        note: 'Experimental: a main bot that manages other bots, the Bots sidebar group and page, and the bot tools. Off pauses every routine; bots and their files are kept.',
        read: (s) => s.experimentalBotsEnabled,
        toPatch: (v) => ({ experimentalBotsEnabled: v as boolean }),
      },
      {
        key: 'experimentalRemoteNodesEnabled',
        label: 'Enable Remote Nodes',
        type: 'boolean',
        note: 'Show Other Devices and the sidebar host switcher for remote execution environments.',
        read: (s) => s.experimentalRemoteNodesEnabled,
        toPatch: (v) => ({ experimentalRemoteNodesEnabled: v as boolean }),
      },
      {
        key: 'experimentalMeshEnabled',
        label: 'Enable Device Mesh',
        type: 'boolean',
        note: 'Experimental: share capabilities with this person\'s other devices. Default off.',
        read: (s) => s.experimentalMeshEnabled,
        toPatch: (v) => ({ experimentalMeshEnabled: v as boolean }),
      },
      {
        key: 'jevFastLoopEnabled',
        label: 'Jev Fast Inner Loop',
        type: 'boolean',
        note: 'Experimental browser_run / computer_run / device_run tools driven by TypeSafe Jev. Needs a Jev API key entered in Settings → General → Experimental; browser runs also need CDP.',
        read: (s) => s.jevFastLoopEnabled,
        toPatch: (v) => ({ jevFastLoopEnabled: v as boolean }),
      },
      {
        key: 'harnessOrder',
        label: 'Harness Order',
        type: 'string',
        clearTo: null,
        note:
          'Comma-separated ChatSuggestions harness order. First = default (fixed tab), second = secondary '
          + '(menu default), rest follow. Values: "claude" | "codex" | "opencode" | "acp-grok" | "acp-antigravity" '
          + '(legacy "acp" and "acp:<agentId>" still parse). Clear / empty for Auto (session-count ranking + pins).',
        read: (s) => (s.harnessOrder.length > 0 ? s.harnessOrder.join(',') : null),
        toPatch: (v) => {
          if (v == null || v === '') return { harnessOrder: [] }
          if (typeof v !== 'string') return { harnessOrder: [] }
          return {
            harnessOrder: v.split(',').map((part) => part.trim()).filter(Boolean),
          }
        },
      },
      {
        key: 'defaultHarness',
        label: 'Default Harness',
        type: 'string',
        clearTo: null,
        note:
          'ChatSuggestions primary harness (rank #1). Prefer reordering via harnessOrder. '
          + 'When harnessOrder is set, moves that key to index 0. Clear / "auto" only applies when '
          + 'harnessOrder is empty. Values: "claude" | "codex" | "opencode" | "acp-grok" | "acp-antigravity" '
          + '(legacy "acp:<agentId>" still parses).',
        read: (s) => serializeSuggestionHarness(s.suggestionHarness),
        toPatch: (v) => ({ suggestionHarness: parseSuggestionHarnessKey(v) }),
      },
      {
        key: 'secondaryHarness',
        label: 'Secondary Harness',
        type: 'string',
        clearTo: null,
        note:
          'ChatSuggestions secondary harness (rank #2 / menu default). Prefer harnessOrder. '
          + 'When harnessOrder is set, moves that key to index 1. Same value strings as defaultHarness.',
        read: (s) => serializeSuggestionHarness(s.secondaryHarness),
        toPatch: (v) => ({ secondaryHarness: parseSuggestionHarnessKey(v) }),
      },
      ...GENERAL_EXTRA_FIELDS,
    ],
  },
  {
    domain: 'appearance',
    label: 'Appearance',
    description: 'Visual look of the app window, built-in terminal, and mermaid diagrams — matches the Appearance settings page.',
    fields: [
      THEME_MODE_FIELD,
      {
        key: 'liquidGlass',
        label: 'Liquid Glass',
        type: 'boolean',
        note: 'Translucent glass window material on macOS and Windows 11 (opt-in).',
        read: (s) => s.liquidGlass,
        toPatch: (v) => ({ liquidGlass: v as boolean }),
      },
      {
        key: 'uiFontFamily',
        label: 'UI Font',
        type: 'string',
        clearTo: null,
        note: 'Font family for the app UI. Clear to use the default.',
        read: (s) => s.uiFontFamily,
        toPatch: (v) => ({ uiFontFamily: v as string | null }),
      },
      {
        key: 'crispText',
        label: 'Crisp Text',
        type: 'boolean',
        read: (s) => s.crispText,
        toPatch: (v) => ({ crispText: v as boolean }),
      },
      {
        key: 'autoExpandFileDiffs',
        label: 'Auto-Expand File Diffs',
        type: 'boolean',
        note: 'When true, Edit/Write/FileChange tools expand to show the live diff while streaming. Default off: header with line counts only until expanded.',
        read: (s) => s.autoExpandFileDiffs,
        toPatch: (v) => ({ autoExpandFileDiffs: v as boolean }),
      },
      {
        key: 'autoExpandReasoning',
        label: 'Auto-Expand Reasoning',
        type: 'boolean',
        note: 'When true (default), reasoning blocks open while they stream. When false, they stay collapsed until the header is clicked.',
        read: (s) => s.autoExpandReasoning,
        toPatch: (v) => ({ autoExpandReasoning: v as boolean }),
      },
      {
        key: 'detailChatMode',
        label: 'Detail Mode',
        type: 'boolean',
        note: 'When true, completed turns show the full process (tools, reasoning, intermediate narration). When false (default), process is collapsed under a disclosure. Streaming turns always render fully.',
        read: (s) => s.detailChatMode,
        toPatch: (v) => ({ detailChatMode: v as boolean }),
      },
      {
        key: 'sessionContinuationHint',
        label: 'Suggest Continuing Long Sessions',
        type: 'boolean',
        note: 'When true (default), a long session whose prompt cache expired offers continuing in a new session that mentions it.',
        read: (s) => s.sessionContinuationHint.enabled,
        toPatch: (v) => ({ sessionContinuationHint: { enabled: v as boolean } }),
      },
      {
        key: 'sessionContinuationMinContextTokens',
        label: 'Long Session Threshold',
        type: 'number',
        min: SESSION_CONTINUATION_MIN_CONTEXT_TOKENS.min,
        max: SESSION_CONTINUATION_MIN_CONTEXT_TOKENS.max,
        note: 'Context tokens at or above which a session counts as long for the continuation suggestion. Default 300000.',
        read: (s) => s.sessionContinuationHint.minContextTokens,
        toPatch: (v) => ({ sessionContinuationHint: { minContextTokens: v as number } }),
      },
      {
        key: 'terminalFontSize',
        label: 'Terminal Font Size',
        type: 'number',
        min: 12,
        max: 22,
        read: (s) => s.terminalFontSize,
        toPatch: (v) => ({ terminalFontSize: v as number }),
      },
      {
        key: 'terminalFontFamily',
        label: 'Terminal Font',
        type: 'string',
        clearTo: null,
        note: 'Monospace font family. Clear to use the default.',
        read: (s) => s.terminalFontFamily,
        toPatch: (v) => ({ terminalFontFamily: v as string | null }),
      },
      {
        key: 'terminalLightPalette',
        label: 'Terminal Light Palette',
        type: 'enum',
        enumValues: TERMINAL_LIGHT_PALETTE_VALUES,
        clearTo: null,
        note: 'Clear to use the default.',
        read: (s) => s.terminalLightPalette,
        toPatch: (v) => ({ terminalLightPalette: v as string | null }),
      },
      {
        key: 'terminalDarkPalette',
        label: 'Terminal Dark Palette',
        type: 'enum',
        enumValues: TERMINAL_DARK_PALETTE_VALUES,
        clearTo: null,
        note: 'Clear to use the default.',
        read: (s) => s.terminalDarkPalette,
        toPatch: (v) => ({ terminalDarkPalette: v as string | null }),
      },
      {
        key: 'mermaidLightTheme',
        label: 'Mermaid Light Theme',
        type: 'enum',
        enumValues: MERMAID_LIGHT_THEME_VALUES,
        clearTo: null,
        note: 'Built-in mermaid theme for light mode. Clear to use default.',
        read: (s) => s.mermaidLightTheme,
        toPatch: (v) => ({ mermaidLightTheme: v as string | null }),
      },
      {
        key: 'mermaidDarkTheme',
        label: 'Mermaid Dark Theme',
        type: 'enum',
        enumValues: MERMAID_DARK_THEME_VALUES,
        clearTo: null,
        note: 'Built-in mermaid theme for dark mode. Clear to use dark.',
        read: (s) => s.mermaidDarkTheme,
        toPatch: (v) => ({ mermaidDarkTheme: v as string | null }),
      },
    ],
  },
  {
    domain: 'computer-use',
    label: 'Computer Use',
    description: 'Desktop GUI automation (fallback tier). Opt-in; requires a signed helper and per-session app grants.',
    fields: [
      {
        key: 'computerUseEnabled',
        label: 'Enable Computer Use',
        type: 'boolean',
        read: (s) => s.computerUseEnabled,
        toPatch: (v) => ({ computerUseEnabled: v as boolean }),
      },
      {
        key: 'computerUsePictureInPicture',
        label: 'Live Picture in Picture',
        type: 'boolean',
        read: (s) => s.computerUsePictureInPicture,
        toPatch: (v) => ({ computerUsePictureInPicture: v as boolean }),
      },
      {
        key: 'computerUseDedicatedDisplayId',
        label: 'Dedicated Display ID',
        type: 'string',
        note: 'null keeps target windows on their current display.',
        read: (s) => s.computerUseDedicatedDisplayId,
        toPatch: (v) => ({ computerUseDedicatedDisplayId: (v || null) as string | null }),
      },
      {
        key: 'computerUseAllowAllApps',
        label: 'Allow All Apps',
        type: 'boolean',
        read: (s) => s.computerUseAllowAllApps,
        toPatch: (v) => ({ computerUseAllowAllApps: v as boolean }),
      },
    ],
  },
  {
    domain: 'browser',
    label: 'Browser',
    description: 'Built-in browser download location and Chrome DevTools Protocol (CDP) automation toggles.',
    fields: [
      {
        key: 'browserDownloadDir',
        label: 'Download Directory',
        type: 'string',
        clearTo: null,
        note: 'Absolute path where browser downloads are saved. Clear to use the OS Downloads folder.',
        read: (s) => s.browserDownloadDir,
        toPatch: (v) => ({ browserDownloadDir: (v ?? null) as string | null }),
      },
      {
        key: 'cdpEnabled',
        label: 'Enable CDP',
        type: 'boolean',
        read: (s) => s.cdpEnabled,
        toPatch: (v) => ({ cdpEnabled: v as boolean }),
      },
      {
        key: 'webmcpEnabled',
        label: 'Enable WebMCP page tools',
        type: 'boolean',
        read: (s) => s.webmcpEnabled,
        toPatch: (v) => ({ webmcpEnabled: v as boolean }),
      },
      {
        key: 'cdpCookiesEnabled',
        label: 'CDP Cookies Access',
        type: 'boolean',
        read: (s) => s.cdpCookiesEnabled,
        toPatch: (v) => ({ cdpCookiesEnabled: v as boolean }),
      },
      {
        key: 'cdpMockEnabled',
        label: 'CDP Network Mocking',
        type: 'boolean',
        read: (s) => s.cdpMockEnabled,
        toPatch: (v) => ({ cdpMockEnabled: v as boolean }),
      },
      {
        key: 'cdpEmulateEnabled',
        label: 'CDP Device Emulation',
        type: 'boolean',
        read: (s) => s.cdpEmulateEnabled,
        toPatch: (v) => ({ cdpEmulateEnabled: v as boolean }),
      },
    ],
  },
  {
    domain: 'agent-claude',
    label: 'Claude Defaults',
    description: 'Default settings for new Claude chat sessions.',
    fields: [
      ...CLAUDE_EXTRA_FIELDS,
      {
        key: 'claudeDefaultModel',
        label: 'Default Model',
        type: 'string',
        clearTo: '',
        note: 'Model id, e.g. "claude-opus-4-8". Clear to use the app default.',
        read: (s) => s.agentPreference.claude.defaultModel,
        toPatch: (v) => ({ agentPreference: { claude: { defaultModel: (v ?? '') as string } } }),
      },
      {
        key: 'claudeDefaultEffort',
        label: 'Default Effort',
        type: 'enum',
        enumValues: EFFORT_VALUES,
        clearTo: '',
        read: (s) => s.agentPreference.claude.defaultEffort,
        toPatch: (v) => ({ agentPreference: { claude: { defaultEffort: (v ?? '') as AppSettings['agentPreference']['claude']['defaultEffort'] } } }),
      },
      {
        key: 'claudeDefaultPermissionMode',
        label: 'Default Permission Mode',
        type: 'enum',
        enumValues: HARNESS_LAUNCH_OPTIONS.claude.permissionModes,
        clearTo: '',
        note: 'Controls how much the agent may execute without asking. "bypassPermissions" removes prompts.',
        read: (s) => s.agentPreference.claude.defaultPermissionMode,
        toPatch: (v) => ({ agentPreference: { claude: { defaultPermissionMode: (v ?? '') as AppSettings['agentPreference']['claude']['defaultPermissionMode'] } } }),
      },
      {
        key: 'claudeDefaultSandboxMode',
        label: 'Default Sandbox Mode',
        type: 'enum',
        enumValues: HARNESS_LAUNCH_OPTIONS.claude.sandboxModes,
        clearTo: '',
        read: (s) => s.agentPreference.claude.defaultSandboxMode,
        toPatch: (v) => ({ agentPreference: { claude: { defaultSandboxMode: (v ?? '') as AppSettings['agentPreference']['claude']['defaultSandboxMode'] } } }),
      },
      {
        key: 'claudeBrandHue',
        label: 'Brand Hue',
        type: 'number',
        min: 0,
        max: 360,
        clearTo: null,
        note: 'Light-mode accent hue (0-360). Clear to use the Claude default.',
        read: (s) => s.agentPreference.claude.brandHue,
        toPatch: (v) => ({ agentPreference: { claude: { brandHue: (v as number | null) } } }),
      },
      {
        key: 'claudeAskUserQuestionPreviewFormat',
        label: 'Ask-User-Question Preview Format',
        type: 'enum',
        enumValues: QUESTION_PREVIEW_FORMAT_VALUES,
        note: 'How AskUserQuestion option previews are rendered.',
        read: (s) => s.agentPreference.claude.askUserQuestionPreviewFormat,
        toPatch: (v) => ({ agentPreference: { claude: { askUserQuestionPreviewFormat: v as AppSettings['agentPreference']['claude']['askUserQuestionPreviewFormat'] } } }),
      },
    ],
  },
  {
    domain: 'agent-codex',
    label: 'Codex Defaults',
    description: 'Default settings for new Codex chat sessions.',
    fields: [
      {
        key: 'codexRealtimeVoice', label: 'Realtime Voice', type: 'string', clearTo: '',
        note: 'Codex realtime voice id. Empty restores the harness default.',
        parse: (value) => {
          const voice = readCodexRealtimeVoice(value)
          if (voice === null) throw new Error('Invalid Codex realtime voice id')
          return voice
        },
        read: (s) => s.agentPreference.codex.realtimeVoice,
        toPatch: (v) => ({ agentPreference: { codex: { realtimeVoice: (v ?? '') as string } } }),
      },
      {
        key: 'codexDefaultModel',
        label: 'Default Model',
        type: 'string',
        clearTo: '',
        read: (s) => s.agentPreference.codex.defaultModel,
        toPatch: (v) => ({ agentPreference: { codex: { defaultModel: (v ?? '') as string } } }),
      },
      {
        key: 'codexDefaultReasoningEffort',
        label: 'Default Reasoning Effort',
        type: 'enum',
        enumValues: CODEX_EFFORT_VALUES,
        clearTo: '',
        read: (s) => s.agentPreference.codex.defaultReasoningEffort,
        toPatch: (v) => ({ agentPreference: { codex: { defaultReasoningEffort: (v ?? '') as AppSettings['agentPreference']['codex']['defaultReasoningEffort'] } } }),
      },
      {
        key: 'codexDefaultPermissionPreset',
        label: 'Default Permission Mode',
        type: 'enum',
        enumValues: CODEX_PERMISSION_VALUES,
        clearTo: '',
        read: (s) => s.agentPreference.codex.defaultPermissionPreset,
        toPatch: (v) => ({ agentPreference: { codex: { defaultPermissionPreset: (v ?? '') as AppSettings['agentPreference']['codex']['defaultPermissionPreset'] } } }),
      },
      {
        key: 'codexDefaultFastMode',
        label: 'Default Fast Mode',
        type: 'boolean',
        note: 'Enable the model Fast service tier for new Codex sessions when supported.',
        read: (s) => s.agentPreference.codex.defaultFastMode,
        toPatch: (v) => ({ agentPreference: { codex: { defaultFastMode: v as boolean } } }),
      },
      {
        key: 'codexBrandHue',
        label: 'Brand Hue',
        type: 'number',
        min: 0,
        max: 360,
        clearTo: null,
        note: 'Light-mode accent hue (0-360). Clear to use the Codex default.',
        read: (s) => s.agentPreference.codex.brandHue,
        toPatch: (v) => ({ agentPreference: { codex: { brandHue: (v as number | null) } } }),
      },
    ],
  },
  ...SESSION_DEFAULT_DOMAINS,
]

export function settingsDomainsForPlatform(platform: NodeJS.Platform): SettingsDomainDef[] {
  return platform === 'darwin'
    ? ALL_SETTINGS_DOMAINS
    : ALL_SETTINGS_DOMAINS.filter((domain) => domain.domain !== 'computer-use')
}

export const SETTINGS_DOMAINS = settingsDomainsForPlatform(process.platform)

export const SETTINGS_DOMAIN_IDS = SETTINGS_DOMAINS.map((d) => d.domain)

const FIELD_INDEX: Map<string, { field: SettingsFieldDef; domain: string }> = (() => {
  const index = new Map<string, { field: SettingsFieldDef; domain: string }>()
  for (const domain of SETTINGS_DOMAINS) {
    for (const field of domain.fields) index.set(field.key, { field, domain: domain.domain })
  }
  return index
})()

export function findField(key: string): { field: SettingsFieldDef; domain: string } | null {
  return FIELD_INDEX.get(key) ?? null
}

export type CoerceResult = { ok: true; value: ConfigValue } | { ok: false; reason: string }

export function coerceValue(field: SettingsFieldDef, raw: unknown): CoerceResult {
  if (field.type === 'json') {
    try {
      const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw
      if (!field.parse) return { ok: false, reason: `${field.key} has no JSON validator` }
      return { ok: true, value: field.parse(parsed) }
    } catch (error) {
      return { ok: false, reason: `${field.key}: ${error instanceof Error ? error.message : String(error)}` }
    }
  }
  const isEmpty = raw === null || raw === undefined || raw === ''
  if (isEmpty) {
    if (field.clearTo !== undefined) return { ok: true, value: field.clearTo }
    return { ok: false, reason: `${field.key} cannot be empty` }
  }
  switch (field.type) {
    case 'boolean':
      if (typeof raw !== 'boolean') return { ok: false, reason: `${field.key} must be a boolean` }
      return { ok: true, value: raw }
    case 'number': {
      const num = typeof raw === 'number' ? raw : Number(raw)
      if (!Number.isFinite(num)) return { ok: false, reason: `${field.key} must be a number` }
      const rounded = Math.round(num)
      if (field.min !== undefined && rounded < field.min) return { ok: false, reason: `${field.key} must be >= ${field.min}` }
      if (field.max !== undefined && rounded > field.max) return { ok: false, reason: `${field.key} must be <= ${field.max}` }
      return { ok: true, value: rounded }
    }
    case 'enum': {
      const str = String(raw)
      if (!field.enumValues?.includes(str)) return { ok: false, reason: `${field.key} must be one of: ${field.enumValues?.join(', ')}` }
      return { ok: true, value: str }
    }
    case 'string':
      if (typeof raw !== 'string') return { ok: false, reason: `${field.key} must be a string` }
      try {
        return { ok: true, value: field.parse ? field.parse(raw) : raw }
      } catch (error) {
        return { ok: false, reason: error instanceof Error ? error.message : String(error) }
      }
  }
}

export interface DomainGuide {
  domain: string
  label: string
  description: string
  fields: Array<{
    key: string
    label: string
    type: SettingsFieldDef['type']
    currentValue: ConfigValue
    allowedValues?: readonly string[]
    min?: number
    max?: number
    clearable: boolean
    note?: string
  }>
}

export function buildDomainGuide(domainId: string, settings: AppSettings): DomainGuide | null {
  const domain = SETTINGS_DOMAINS.find((d) => d.domain === domainId)
  if (!domain) return null
  return {
    domain: domain.domain,
    label: domain.label,
    description: domain.description,
    fields: domain.fields.map((field) => ({
      key: field.key,
      label: field.label,
      type: field.type,
      currentValue: field.read(settings),
      ...(field.enumValues ? { allowedValues: field.enumValues } : {}),
      ...(field.min !== undefined ? { min: field.min } : {}),
      ...(field.max !== undefined ? { max: field.max } : {}),
      clearable: field.clearTo !== undefined,
      ...(field.note ? { note: field.note } : {}),
    })),
  }
}

export function listDomainSummaries(): Array<{ domain: string; label: string; description: string; fieldCount: number }> {
  return SETTINGS_DOMAINS.map((d) => ({
    domain: d.domain,
    label: d.label,
    description: d.description,
    fieldCount: d.fields.length,
  }))
}

export interface ValidatedChange {
  field: SettingsFieldDef
  domain: string
  currentValue: ConfigValue
  proposedValue: ConfigValue
}

export interface ValidationResult {
  valid: ValidatedChange[]
  rejected: Array<{ key: string; reason: string }>
}

export function validateChanges(
  changes: Array<{ key: string; value: unknown }>,
  settings: AppSettings,
): ValidationResult {
  const valid: ValidatedChange[] = []
  const rejected: Array<{ key: string; reason: string }> = []
  for (const change of changes) {
    const entry = findField(change.key)
    if (!entry) {
      rejected.push({ key: change.key, reason: 'unknown settings key' })
      continue
    }
    const coerced = coerceValue(entry.field, change.value)
    if (!coerced.ok) {
      rejected.push({ key: change.key, reason: coerced.reason })
      continue
    }
    valid.push({
      field: entry.field,
      domain: entry.domain,
      currentValue: entry.field.read(settings),
      proposedValue: coerced.value,
    })
  }
  return { valid, rejected }
}

export function toConfirmFields(valid: ValidatedChange[]): ConfigConfirmField[] {
  return valid.map(({ field, domain, currentValue, proposedValue }) => ({
    key: field.key,
    domain,
    label: field.label,
    type: field.type,
    ...(field.enumValues ? { enumValues: [...field.enumValues] } : {}),
    ...(field.min !== undefined ? { min: field.min } : {}),
    ...(field.max !== undefined ? { max: field.max } : {}),
    clearable: field.clearTo !== undefined,
    ...(field.note ? { note: field.note } : {}),
    currentValue: field.type === 'json' ? JSON.stringify(currentValue, null, 2) : currentValue,
    proposedValue: field.type === 'json' ? JSON.stringify(proposedValue, null, 2) : proposedValue,
  }))
}

function mergePatches(patches: AppSettingsPatch[]): AppSettingsPatch {
  const merged: AppSettingsPatch = {}
  for (const patch of patches) {
    for (const [key, value] of Object.entries(patch)) {
      if (key === 'agentPreference' && value && typeof value === 'object') {
        const prev = merged.agentPreference ?? {}
        const next = value as NonNullable<AppSettingsPatch['agentPreference']>
        merged.agentPreference = {
          ...prev,
          ...Object.fromEntries(Object.entries(next).map(([harness, values]) => [
            harness, { ...prev[harness as HarnessId], ...values },
          ])),
        }
      } else if (key === 'notifications') {
        const next = patch.notifications
        merged.notifications = { ...merged.notifications, ...next, kinds: { ...merged.notifications?.kinds, ...next?.kinds } }
      } else {
        ;(merged as Record<string, unknown>)[key] = value
      }
    }
  }
  return merged
}

export interface BuildPatchResult {
  patch: AppSettingsPatch
  applied: Array<{ key: string; label: string; oldValue: ConfigValue; newValue: ConfigValue }>
  rejected: Array<{ key: string; reason: string }>
}

/**
 * Re-validate the user's final (possibly edited) values through the registry and
 * build a single merged patch. Re-validation is intentional: the confirm dialog
 * lets the user edit, so trusting the raw form values blindly would bypass range
 * and enum guards.
 */
export function buildPatchFromValues(values: Record<string, unknown>, settings: AppSettings): BuildPatchResult {
  const changes = Object.entries(values).map(([key, value]) => ({ key, value }))
  const { valid, rejected } = validateChanges(changes, settings)
  const patch = mergePatches(valid.map(({ field, proposedValue }) => field.toPatch(proposedValue)))
  const applied = valid.map(({ field, currentValue, proposedValue }) => ({ key: field.key, label: field.label, oldValue: currentValue, newValue: proposedValue }))
  return { patch, applied, rejected }
}
