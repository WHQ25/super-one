import { readFileSync, writeFileSync } from 'fs'
import { isAbsolute, join } from 'path'
import { app } from 'electron'
import type {
  AppSettings,
  AppSettingsPatch,
  BrowserBookmark,
  BrowserBookmarkGroup,
  BrowserProfile,
  BrowserUserAgentPreset,
  CloseAction,
  CodexPermissionPreset,
  ComputerUseAlwaysAllowApp,
  DeviceControlGrant,
  EffortLevel,
  HarnessId,
  Locale,
  PermissionMode,
  PowerMode,
  QuestionPreviewFormat,
  SandboxMode,
  SuggestionHarnessPreference,
  ThemeMode,
  WebmcpTrustedOrigin,
  DshSubagentModelSelection,
  SchedulingProvider,
} from '@superone/shared/agent-types'
import {
  DEFAULT_BROWSER_PROFILE_ID,
} from '@superone/shared/agent-types'
import { DEFAULT_NOTIFICATION_SETTINGS, NOTIFICATION_KINDS, normalizeNotificationSettings } from '@superone/shared/notifications'
import { DEFAULT_SESSION_CONTINUATION_HINT, readSessionContinuationHint } from '@superone/shared/session-continuation'
import { acpAgentIdForHarness, isAcpProtocolHarness, resolveLegacyHarnessId } from '@superone/shared/acp-brand'
import { readHarnessBrandPreference } from '@superone/shared/harness-brand'
import { HARNESS_CAPABILITIES } from '@superone/shared/harness/harness-capabilities'
import { explicitClaudeModelId } from '@superone/claude'
import { HARNESS_LAUNCH_OPTIONS } from '@superone/shared/launch-options'
import { canonicalSuggestionHarnessKey, suggestionPreferenceFromKey } from '@superone/shared/suggestion-harness-order'

export type { AppSettings, AppSettingsPatch }

type ClaudePref = AppSettings['agentPreference']['claude']
type CodexPref = AppSettings['agentPreference']['codex']
type AcpSlot = AppSettings['agentPreference']['acp-grok']
type BrandOnlyPref = AppSettings['agentPreference']['dsh']

function readEnabledExperimentalAgents(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const id = item.trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    out.push(id)
  }
  return out
}

function normalizeComputerUseDisplayId(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const displayId = value.trim()
  return displayId || null
}

/** Only absolute paths are usable as a save root; anything else means "use the OS default". */
function readBrowserDownloadDir(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const dir = value.trim()
  return dir && isAbsolute(dir) ? dir : null
}

function readSchedulingProvider(value: unknown): SchedulingProvider {
  return value === 'superone' ? 'superone' : 'native'
}

function readPowerMode(data: Record<string, unknown>): PowerMode {
  if (data.powerMode === 'system'
    || data.powerMode === 'prevent-idle-sleep'
    || data.powerMode === 'lid-closed-on-ac') {
    return data.powerMode
  }
  // Compatibility with builds that briefly exposed the closed-lid boolean.
  if (data.keepRunningWithLidClosedOnAc === true) return 'lid-closed-on-ac'
  return 'system'
}

function readCloseAction(value: unknown): CloseAction {
  if (value === 'ask' || value === 'minimize-to-tray') {
    return value
  }
  return 'minimize-to-tray'
}

/**
 * Patch merge for the nested notification settings. `kinds` is patched
 * per-key rather than replaced so a UI that toggles one switch never has to
 * round-trip the whole map (and so a stale renderer can't silently reset the
 * others).
 */
function mergeNotificationSettings(
  current: AppSettings['notifications'],
  patch: AppSettingsPatch['notifications'],
): AppSettings['notifications'] {
  if (!patch) return current
  const kinds = { ...current.kinds }
  for (const kind of NOTIFICATION_KINDS) {
    const next = patch.kinds?.[kind]
    if (typeof next === 'boolean') kinds[kind] = next
  }
  const channels = { ...current.channels, ...Object.fromEntries(Object.entries(patch.channels ?? {}).filter(([, value]) => typeof value === 'boolean')) }
  return { enabled: patch.enabled ?? current.enabled, kinds, ...(Object.keys(channels).length ? { channels } : {}) }
}

/** A TCP port the user may pick for the node surface; anything else means the default. */
function readNodePort(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1024 && value <= 65535 ? value : null
}

const DEFAULT_BROWSER_PROFILE: BrowserProfile = {
  id: DEFAULT_BROWSER_PROFILE_ID,
  name: 'Default',
  shareWithAgent: true,
}

const defaults: AppSettings = {
  analyticsEnabled: true,
  notifications: DEFAULT_NOTIFICATION_SETTINGS,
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
  sessionContinuationHint: DEFAULT_SESSION_CONTINUATION_HINT,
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
  cdpEnabled: true,
  webmcpEnabled: true,
  webmcpTrustedOrigins: [],
  dshSubagentModelSelection: { enabled: false, allowedModels: [] },
  cdpCookiesEnabled: false,
  cdpMockEnabled: false,
  cdpEmulateEnabled: false,
  jevFastLoopEnabled: false,
  schedulingProvider: 'native',
  browserDownloadDir: null,
  browserUserAgentPreset: 'superone',
  browserUserAgentCustom: '',
  browserMultiProfileEnabled: false,
  browserProfiles: [DEFAULT_BROWSER_PROFILE],
  browserUserDefaultProfileId: DEFAULT_BROWSER_PROFILE_ID,
  browserAgentDefaultProfileId: DEFAULT_BROWSER_PROFILE_ID,
  chromeBridgeDisabledBrowsers: [],
  computerUseEnabled: false,
  computerUsePictureInPicture: true,
  computerUseDedicatedDisplayId: null,
  computerUseAllowAllApps: false,
  computerUseAlwaysAllowApps: [],
  deviceControlGrants: [],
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
  agentPreference: {
    claude: {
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
    },
    codex: {
      defaultModel: '',
      defaultReasoningEffort: '',
      defaultPermissionPreset: 'auto-review',
      defaultFastMode: false,
      realtimeVoice: '',
      brandHue: null,
      darkBrandHue: null,
      tokenOverrides: {}, darkTokenOverrides: {},
    },
    'acp-grok': {
      brandHue: null,
      darkBrandHue: null,
      tokenOverrides: {}, darkTokenOverrides: {},
      defaultModel: '',
      defaultEffort: '',
      defaultPermissionMode: '',
    },
    'acp-antigravity': {
      brandHue: null,
      darkBrandHue: null,
      tokenOverrides: {}, darkTokenOverrides: {},
      defaultModel: '',
      defaultEffort: '',
      defaultPermissionMode: '',
    },
    cursor: { brandHue: null, darkBrandHue: null, tokenOverrides: {}, darkTokenOverrides: {}, defaultPermissionMode: '', defaultSandboxMode: '' },
    dsh: { brandHue: null, darkBrandHue: null, tokenOverrides: {}, darkTokenOverrides: {}, defaultPermissionMode: '' },
    opencode: { brandHue: null, darkBrandHue: null, tokenOverrides: {}, darkTokenOverrides: {}, defaultPermissionMode: '' },
  },
}

const HARNESS_IDS = new Set(Object.keys(HARNESS_CAPABILITIES) as HarnessId[])

function isHarnessId(value: string): value is HarnessId {
  return HARNESS_IDS.has(value as HarnessId)
}

function readSuggestionHarness(value: unknown): SuggestionHarnessPreference | null {
  if (typeof value === 'string') return suggestionPreferenceFromKey(value)
  if (value == null || typeof value !== 'object' || Array.isArray(value)) return null
  const raw = value as Record<string, unknown>
  const provider = typeof raw.provider === 'string' ? raw.provider.trim() : ''
  if (!provider) return null
  const acpAgentId = typeof raw.acpAgentId === 'string' && raw.acpAgentId.trim()
    ? raw.acpAgentId.trim()
    : null
  const resolved = resolveLegacyHarnessId(provider, { acpAgentId })
  if (!resolved) return null
  return {
    provider: resolved,
    acpAgentId: isAcpProtocolHarness(resolved) ? (acpAgentId ?? acpAgentIdForHarness(resolved)) : null,
  }
}

export function serializeSuggestionHarness(pref: SuggestionHarnessPreference | null): string | null {
  if (!pref) return null
  return resolveLegacyHarnessId(pref.provider, { acpAgentId: pref.acpAgentId })
}

export function parseSuggestionHarnessKey(value: unknown): SuggestionHarnessPreference | null {
  if (value == null || value === '' || value === 'auto') return null
  if (typeof value === 'object') return readSuggestionHarness(value)
  if (typeof value !== 'string') return null
  const key = value.trim()
  if (!key || key === 'auto') return null
  return suggestionPreferenceFromKey(key)
}

export function isHarnessOrderKey(key: string): boolean {
  return canonicalSuggestionHarnessKey(key) != null
}

export function readHarnessOrder(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of value) {
    if (typeof item !== 'string') continue
    const key = canonicalSuggestionHarnessKey(item.trim())
    if (!key || seen.has(key)) continue
    seen.add(key)
    out.push(key)
  }
  return out
}

/** Move `key` to `index` (clamped), creating the list if needed. */
export function moveHarnessOrderKey(order: string[], key: string, index: number): string[] {
  const canonical = canonicalSuggestionHarnessKey(key)
  if (!canonical) return order
  const without = order.filter((entry) => entry !== canonical)
  const next = [...without]
  const at = Math.max(0, Math.min(index, next.length))
  next.splice(at, 0, canonical)
  return next
}

function preferenceFromOrderKey(key: string | undefined): SuggestionHarnessPreference | null {
  if (!key) return null
  return parseSuggestionHarnessKey(key)
}

function isLocale(value: unknown): value is Locale {
  return value === 'en' || value === 'zh'
}

function isEffortLevel(value: unknown): value is EffortLevel {
  return value === 'low' || value === 'medium' || value === 'high' || value === 'xhigh' || value === 'max'
}

function isPermissionMode(value: unknown): value is PermissionMode {
  return value === 'default' || value === 'acceptEdits' || value === 'bypassPermissions' || value === 'plan' || value === 'dontAsk' || value === 'auto'
}

/**
 * A stored permission mode counts only while the harness still offers it.
 * `HARNESS_LAUNCH_OPTIONS` is the one list of what each harness can actually
 * execute, so a mode it dropped (or never had — Cursor's ladder shares no
 * spelling with Claude's) degrades to "not configured" instead of being handed
 * to a harness that would reject it.
 */
function readHarnessPermissionMode(
  pref: Record<string, unknown> | undefined,
  harnessId: HarnessId,
): PermissionMode | '' {
  const value = pref?.defaultPermissionMode
  const offered: readonly string[] = HARNESS_LAUNCH_OPTIONS[harnessId].permissionModes
  return typeof value === 'string' && offered.includes(value) ? value as PermissionMode : ''
}

function isSandboxMode(value: unknown): value is SandboxMode {
  return value === 'off' || value === 'on' || value === 'auto'
}

function isQuestionPreviewFormat(value: unknown): value is QuestionPreviewFormat {
  return value === 'markdown' || value === 'html'
}


function isThemeMode(value: unknown): value is ThemeMode {
  return value === 'system' || value === 'light' || value === 'dark'
}

function readTerminalFontSize(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return defaults.terminalFontSize
  return Math.min(22, Math.max(12, Math.round(value)))
}

function readMiniAppOrder(value: unknown): Record<string, string[]> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const out: Record<string, string[]> = {}
  for (const [key, list] of Object.entries(value as Record<string, unknown>)) {
    if (Array.isArray(list)) out[key] = list.filter((x): x is string => typeof x === 'string')
  }
  return out
}

function readDefaultClonePaths(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const out: Record<string, string> = {}
  for (const [key, path] of Object.entries(value as Record<string, unknown>)) {
    if (!key || typeof path !== 'string') continue
    const trimmed = path.trim()
    if (trimmed) out[key] = trimmed
  }
  return out
}

/** Merge patch into current; empty-string values remove that connection's entry. */
function mergeDefaultClonePaths(
  current: Record<string, string>,
  patch: Record<string, string> | undefined,
): Record<string, string> {
  if (!patch) return current
  const next = { ...current }
  for (const [key, path] of Object.entries(patch)) {
    if (!key) continue
    const trimmed = typeof path === 'string' ? path.trim() : ''
    if (!trimmed) delete next[key]
    else next[key] = trimmed
  }
  return next
}

/** Voice ids are short (OpenAI names, Gemini names, ElevenLabs voice ids). */
const SPEECH_VOICE_MAX = 128

function readSpeechVoices(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const out: Record<string, string> = {}
  for (const [key, voice] of Object.entries(value as Record<string, unknown>)) {
    if (!key || key.length > SPEECH_VOICE_MAX || typeof voice !== 'string') continue
    const trimmed = voice.trim()
    if (!trimmed || trimmed.length > SPEECH_VOICE_MAX) continue
    out[key] = trimmed
  }
  return out
}

/** Merge patch into current; empty-string values remove that credential's choice. */
function mergeSpeechVoices(
  current: Record<string, string>,
  patch: Record<string, string> | undefined,
): Record<string, string> {
  if (!patch) return current
  const next = { ...current }
  for (const [key, voice] of Object.entries(patch)) {
    if (!key || key.length > SPEECH_VOICE_MAX) continue
    const trimmed = typeof voice === 'string' ? voice.trim() : ''
    if (!trimmed) delete next[key]
    else if (trimmed.length <= SPEECH_VOICE_MAX) next[key] = trimmed
  }
  return next
}

function readComputerUseAlwaysAllowApps(value: unknown): ComputerUseAlwaysAllowApp[] {
  if (!Array.isArray(value)) return []
  const out: ComputerUseAlwaysAllowApp[] = []
  const seen = new Set<string>()
  for (const item of value) {
    if (!item || typeof item !== 'object') continue
    const a = item as Record<string, unknown>
    if (typeof a.bundleId !== 'string' || !a.bundleId.trim()) continue
    const bundleId = a.bundleId.trim()
    if (seen.has(bundleId)) continue
    seen.add(bundleId)
    out.push({
      app: typeof a.app === 'string' && a.app.trim() ? a.app.trim() : bundleId,
      bundleId,
    })
  }
  return out
}

/**
 * Standing device-control grants, de-duplicated by device id.
 *
 * A row with no device id is dropped rather than repaired: a grant that cannot say
 * WHICH device it covers is not a grant, and keeping a half-read one would silently
 * widen it to whatever the caller happens to ask about.
 */
function readDeviceControlGrants(value: unknown): DeviceControlGrant[] {
  if (!Array.isArray(value)) return []
  const out: DeviceControlGrant[] = []
  const seen = new Set<string>()
  for (const item of value) {
    if (!item || typeof item !== 'object') continue
    const entry = item as Record<string, unknown>
    const deviceId = typeof entry.deviceId === 'string' ? entry.deviceId.trim() : ''
    if (!deviceId || seen.has(deviceId)) continue
    seen.add(deviceId)
    out.push({
      deviceId,
      deviceName: typeof entry.deviceName === 'string' && entry.deviceName.trim()
        ? entry.deviceName.trim()
        : deviceId,
      ...(typeof entry.platformVersion === 'string' && entry.platformVersion.trim()
        ? { platformVersion: entry.platformVersion.trim() }
        : {}),
    })
  }
  return out
}

function readWebmcpTrustedOrigins(value: unknown): WebmcpTrustedOrigin[] {
  if (!Array.isArray(value)) return []
  const out: WebmcpTrustedOrigin[] = []
  const seen = new Set<string>()
  for (const item of value) {
    if (!item || typeof item !== 'object') continue
    const entry = item as Record<string, unknown>
    if (typeof entry.origin !== 'string') continue
    const origin = entry.origin.trim()
    if (!origin || seen.has(origin)) continue
    seen.add(origin)
    const tools: Record<string, string> = {}
    if (entry.tools && typeof entry.tools === 'object' && !Array.isArray(entry.tools)) {
      for (const [name, fingerprint] of Object.entries(entry.tools as Record<string, unknown>)) {
        if (typeof fingerprint === 'string' && fingerprint) tools[name] = fingerprint
      }
    }
    out.push({ origin, tools })
  }
  return out
}

/** Validated, de-duplicated preference; anything malformed reads as off. */
function readDshSubagentModelSelection(value: unknown): DshSubagentModelSelection {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { enabled: false, allowedModels: [] }
  const record = value as Record<string, unknown>
  const allowedModels: DshSubagentModelSelection['allowedModels'] = []
  const seen = new Set<string>()
  for (const item of Array.isArray(record.allowedModels) ? record.allowedModels : []) {
    if (!item || typeof item !== 'object') continue
    const { provider, model } = item as Record<string, unknown>
    if (typeof provider !== 'string' || !provider || typeof model !== 'string' || !model) continue
    const key = `${provider}\u0000${model}`
    if (seen.has(key)) continue
    seen.add(key)
    allowedModels.push({ provider, model })
  }
  return { enabled: record.enabled === true, allowedModels }
}

function readBookmarks(value: unknown): BrowserBookmark[] {
  if (!Array.isArray(value)) return []
  const out: BrowserBookmark[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object') continue
    const b = item as Record<string, unknown>
    if (typeof b.id !== 'string' || typeof b.url !== 'string') continue
    out.push({
      id: b.id,
      title: typeof b.title === 'string' ? b.title : '',
      url: b.url,
      favicon: typeof b.favicon === 'string' ? b.favicon : null,
      groupId: typeof b.groupId === 'string' ? b.groupId : null,
      createdAt: typeof b.createdAt === 'number' && Number.isFinite(b.createdAt) ? b.createdAt : 0,
    })
  }
  return out
}

function readBookmarkGroups(value: unknown): BrowserBookmarkGroup[] {
  if (!Array.isArray(value)) return []
  const out: BrowserBookmarkGroup[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object') continue
    const g = item as Record<string, unknown>
    if (typeof g.id !== 'string' || typeof g.name !== 'string') continue
    out.push({
      id: g.id,
      name: g.name,
      createdAt: typeof g.createdAt === 'number' && Number.isFinite(g.createdAt) ? g.createdAt : 0,
    })
  }
  return out
}

const BROWSER_PROFILE_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/

function isBrowserUserAgentPreset(value: unknown): value is BrowserUserAgentPreset {
  return value === 'superone' || value === 'chrome' || value === 'safari' || value === 'mobile' || value === 'custom'
}

function readBrowserUserAgentPreset(value: unknown): BrowserUserAgentPreset {
  return isBrowserUserAgentPreset(value) ? value : 'superone'
}

function readBrowserUserAgentCustom(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function readProfileUserAgent(raw: Record<string, unknown> | undefined): Pick<BrowserProfile, 'userAgentPreset' | 'userAgentCustom'> {
  const preset = isBrowserUserAgentPreset(raw?.userAgentPreset) ? raw.userAgentPreset : undefined
  const custom = readBrowserUserAgentCustom(raw?.userAgentCustom)
  return {
    ...(preset ? { userAgentPreset: preset } : {}),
    ...(custom ? { userAgentCustom: custom } : {}),
  }
}

function readBrowserProfiles(value: unknown): BrowserProfile[] {
  const rawList = Array.isArray(value) ? value : []
  const rawDefault = rawList.find(
    (item): item is Record<string, unknown> =>
      Boolean(item && typeof item === 'object' && (item as Record<string, unknown>).id === DEFAULT_BROWSER_PROFILE_ID),
  )
  const defaultName = typeof rawDefault?.name === 'string' && rawDefault.name.trim()
    ? rawDefault.name.trim()
    : DEFAULT_BROWSER_PROFILE.name
  const defaultProfile: BrowserProfile = {
    id: DEFAULT_BROWSER_PROFILE_ID,
    name: defaultName,
    shareWithAgent: typeof rawDefault?.shareWithAgent === 'boolean'
      ? rawDefault.shareWithAgent
      : DEFAULT_BROWSER_PROFILE.shareWithAgent,
    ...readProfileUserAgent(rawDefault),
  }
  const out: BrowserProfile[] = [defaultProfile]
  const seenIds = new Set<string>([DEFAULT_BROWSER_PROFILE_ID])
  const seenNames = new Set<string>([defaultName.toLowerCase()])
  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue
    const p = item as Record<string, unknown>
    if (typeof p.id !== 'string' || typeof p.name !== 'string') continue
    const id = p.id.trim()
    const name = p.name.trim()
    if (!id || !BROWSER_PROFILE_ID_RE.test(id) || !name || seenIds.has(id)) continue
    const lower = name.toLowerCase()
    if (seenNames.has(lower)) continue
    seenIds.add(id)
    seenNames.add(lower)
    out.push({
      id,
      name,
      shareWithAgent: typeof p.shareWithAgent === 'boolean' ? p.shareWithAgent : false,
      ...readProfileUserAgent(p),
    })
  }
  return out
}

function normalizeBrowserProfileDefaults(
  profiles: BrowserProfile[],
  userDefaultRaw: unknown,
  agentDefaultRaw: unknown,
): {
  browserProfiles: BrowserProfile[]
  browserUserDefaultProfileId: string
  browserAgentDefaultProfileId: string | null
} {
  const ids = new Set(profiles.map((p) => p.id))
  const browserUserDefaultProfileId =
    typeof userDefaultRaw === 'string' && ids.has(userDefaultRaw)
      ? userDefaultRaw
      : DEFAULT_BROWSER_PROFILE_ID
  const shared = profiles.filter((p) => p.shareWithAgent)
  const sharedIds = new Set(shared.map((p) => p.id))
  const browserAgentDefaultProfileId =
    typeof agentDefaultRaw === 'string' && sharedIds.has(agentDefaultRaw)
      ? agentDefaultRaw
      : (shared[0]?.id ?? null)
  return {
    browserProfiles: profiles,
    browserUserDefaultProfileId,
    browserAgentDefaultProfileId,
  }
}

function isCodexReasoningEffort(value: unknown): value is CodexPref['defaultReasoningEffort'] {
  return value === '' || value === 'minimal' || value === 'low' || value === 'medium' || value === 'high' || value === 'xhigh' || value === 'max' || value === 'ultra'
}

function isCodexPermissionPreset(value: unknown): value is CodexPermissionPreset {
  return value === 'read-only' || value === 'default' || value === 'auto-review' || value === 'full-access'
}

function readClaudePreference(data: Record<string, unknown>): ClaudePref {
  const agentPreference = data.agentPreference && typeof data.agentPreference === 'object'
    ? data.agentPreference as Record<string, unknown>
    : undefined
  const claudePreference = agentPreference?.claude && typeof agentPreference.claude === 'object'
    ? agentPreference.claude as Record<string, unknown>
    : undefined

  return {
    defaultModel: typeof claudePreference?.defaultModel === 'string'
      ? explicitClaudeModelId(claudePreference.defaultModel) ?? ''
      : defaults.agentPreference.claude.defaultModel,
    defaultEffort: claudePreference?.defaultEffort === '' || isEffortLevel(claudePreference?.defaultEffort)
      ? (claudePreference.defaultEffort as EffortLevel | '')
      : defaults.agentPreference.claude.defaultEffort,
    defaultPermissionMode: readHarnessPermissionMode(claudePreference, 'claude'),
    defaultSandboxMode: claudePreference?.defaultSandboxMode === '' || isSandboxMode(claudePreference?.defaultSandboxMode)
      ? (claudePreference.defaultSandboxMode as SandboxMode | '')
      : defaults.agentPreference.claude.defaultSandboxMode,
    ...readHarnessBrandPreference(claudePreference),
    disabledSkills: Array.isArray(claudePreference?.disabledSkills)
      ? claudePreference.disabledSkills.filter((x): x is string => typeof x === 'string')
      : defaults.agentPreference.claude.disabledSkills,
    askUserQuestionPreviewFormat: isQuestionPreviewFormat(claudePreference?.askUserQuestionPreviewFormat)
      ? claudePreference.askUserQuestionPreviewFormat
      : defaults.agentPreference.claude.askUserQuestionPreviewFormat,
    drawModInterfaces: typeof claudePreference?.drawModInterfaces === 'boolean'
      ? claudePreference.drawModInterfaces
      : defaults.agentPreference.claude.drawModInterfaces,
    modDevFolders: Array.isArray(claudePreference?.modDevFolders)
      ? claudePreference.modDevFolders.filter((f: unknown): f is string => typeof f === 'string' && f.length > 0)
      : defaults.agentPreference.claude.modDevFolders,
  }
}

export function readCodexRealtimeVoice(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const voice = value.trim().toLowerCase()
  return voice === '' || /^[a-z][a-z0-9_-]{0,63}$/.test(voice) ? voice : null
}

function readCodexPreference(data: Record<string, unknown>): CodexPref {
  const agentPreference = data.agentPreference && typeof data.agentPreference === 'object'
    ? data.agentPreference as Record<string, unknown>
    : undefined
  const codexPreference = agentPreference?.codex && typeof agentPreference.codex === 'object'
    ? agentPreference.codex as Record<string, unknown>
    : undefined

  const legacyDefaultModel = typeof data.codexDefaultModel === 'string' ? data.codexDefaultModel : undefined
  const legacyDefaultReasoningEffort = isCodexReasoningEffort(data.codexDefaultReasoningEffort)
    ? data.codexDefaultReasoningEffort
    : undefined

  return {
    defaultModel: typeof codexPreference?.defaultModel === 'string'
      ? codexPreference.defaultModel
      : (legacyDefaultModel ?? defaults.agentPreference.codex.defaultModel),
    defaultReasoningEffort: isCodexReasoningEffort(codexPreference?.defaultReasoningEffort)
      ? codexPreference.defaultReasoningEffort
      : (legacyDefaultReasoningEffort ?? defaults.agentPreference.codex.defaultReasoningEffort),
    defaultPermissionPreset: codexPreference?.defaultPermissionPreset === '' || isCodexPermissionPreset(codexPreference?.defaultPermissionPreset)
      ? (codexPreference.defaultPermissionPreset as CodexPermissionPreset | '')
      : defaults.agentPreference.codex.defaultPermissionPreset,
    defaultFastMode: typeof codexPreference?.defaultFastMode === 'boolean'
      ? codexPreference.defaultFastMode
      : defaults.agentPreference.codex.defaultFastMode,
    realtimeVoice: readCodexRealtimeVoice(codexPreference?.realtimeVoice)
      ?? defaults.agentPreference.codex.realtimeVoice,
    ...readHarnessBrandPreference(codexPreference),
  }
}

function legacyAcpPreference(data: Record<string, unknown>): Record<string, unknown> | undefined {
  const agentPreference = data.agentPreference && typeof data.agentPreference === 'object'
    ? data.agentPreference as Record<string, unknown>
    : undefined
  const acp = agentPreference?.acp
  return acp && typeof acp === 'object' ? acp as Record<string, unknown> : undefined
}

function readAcpHarnessPreference(
  data: Record<string, unknown>,
  harnessId: 'acp-grok' | 'acp-antigravity',
): AcpSlot {
  const slot = readAgentPreferenceSlot(data, harnessId)
  const legacy = legacyAcpPreference(data)
  const modelKey = harnessId === 'acp-antigravity' ? 'antigravityDefaultModel' : 'defaultModel'
  const effortKey = harnessId === 'acp-antigravity' ? 'antigravityDefaultEffort' : 'defaultEffort'
  const model = slot?.defaultModel ?? legacy?.[modelKey]
  const effort = slot?.defaultEffort ?? legacy?.[effortKey]
  const permission = slot ?? (
    harnessId === 'acp-antigravity'
      ? { defaultPermissionMode: legacy?.antigravityDefaultPermissionMode }
      : legacy
  )
  return {
    ...readHarnessBrandPreference(slot ?? legacy),
    defaultModel: typeof model === 'string' ? model : '',
    defaultEffort: typeof effort === 'string' ? effort : '',
    defaultPermissionMode: readHarnessPermissionMode(permission, harnessId),
  }
}

/** Harnesses storing only brand theming plus their session defaults. */
function readBrandOnlyPreference(data: Record<string, unknown>, key: 'dsh' | 'opencode'): BrandOnlyPref {
  const pref = readAgentPreferenceSlot(data, key)
  return {
    ...readHarnessBrandPreference(pref),
    defaultPermissionMode: readHarnessPermissionMode(pref, key),
  }
}

/** Cursor adds a sandbox toggle of its own on top of the brand-only shape. */
function readCursorPreference(data: Record<string, unknown>): AppSettings['agentPreference']['cursor'] {
  const pref = readAgentPreferenceSlot(data, 'cursor')
  const sandboxMode = pref?.defaultSandboxMode
  const offered: readonly string[] = HARNESS_LAUNCH_OPTIONS.cursor.sandboxModes
  return {
    ...readHarnessBrandPreference(pref),
    defaultPermissionMode: readHarnessPermissionMode(pref, 'cursor'),
    defaultSandboxMode: typeof sandboxMode === 'string' && offered.includes(sandboxMode)
      ? sandboxMode as SandboxMode
      : '',
  }
}

function readAgentPreferenceSlot(
  data: Record<string, unknown>,
  key: HarnessId,
): Record<string, unknown> | undefined {
  const agentPreference = data.agentPreference && typeof data.agentPreference === 'object'
    ? data.agentPreference as Record<string, unknown>
    : undefined
  return agentPreference?.[key] && typeof agentPreference[key] === 'object'
    ? agentPreference[key] as Record<string, unknown>
    : undefined
}

function getSettingsPath(): string {
  return join(app.getPath('userData'), 'app-settings.json')
}

export function readAppSettings(): AppSettings {
  try {
    const data = JSON.parse(readFileSync(getSettingsPath(), 'utf-8'))
    return {
      analyticsEnabled: typeof data.analyticsEnabled === 'boolean' ? data.analyticsEnabled : defaults.analyticsEnabled,
      notifications: normalizeNotificationSettings(data.notifications),
      powerMode: readPowerMode(data),
      closeAction: readCloseAction(data.closeAction),
      experimentalAgentsEnabled: typeof data.experimentalAgentsEnabled === 'boolean'
        ? data.experimentalAgentsEnabled
        : legacyAcpPreference(data)?.enabled === true,
      enabledExperimentalAgents: readEnabledExperimentalAgents(data.enabledExperimentalAgents),
      experimentalClaudeOpenAiChatEnabled: typeof data.experimentalClaudeOpenAiChatEnabled === 'boolean'
        ? data.experimentalClaudeOpenAiChatEnabled
        : defaults.experimentalClaudeOpenAiChatEnabled,
      experimentalRemoteNodesEnabled: typeof data.experimentalRemoteNodesEnabled === 'boolean'
        ? data.experimentalRemoteNodesEnabled
        : defaults.experimentalRemoteNodesEnabled,
      // Until the user sets it, the retired Agent Profiles flag carries their choice.
      defaultLaunchPreapprovalEnabled: typeof data.defaultLaunchPreapprovalEnabled === 'boolean'
        ? data.defaultLaunchPreapprovalEnabled
        : data.experimentalAgentProfilesEnabled === true,
      experimentalBotsEnabled: data.experimentalBotsEnabled === true,
      experimentalMeshEnabled: data.experimentalMeshEnabled === true,
      remoteNodeAccessEnabled: typeof data.remoteNodeAccessEnabled === 'boolean'
        ? data.remoteNodeAccessEnabled
        : defaults.remoteNodeAccessEnabled,
      remoteNodeAccessPort: readNodePort(data.remoteNodeAccessPort),
      crispText: typeof data.crispText === 'boolean' ? data.crispText : defaults.crispText,
      notificationsPrimedAt:
        typeof data.notificationsPrimedAt === 'number' ? data.notificationsPrimedAt : null,
      autoExpandFileDiffs: typeof data.autoExpandFileDiffs === 'boolean' ? data.autoExpandFileDiffs : defaults.autoExpandFileDiffs,
      allowControllerAppUpdate: typeof data.allowControllerAppUpdate === 'boolean' ? data.allowControllerAppUpdate : defaults.allowControllerAppUpdate,
      editorVimMode: typeof data.editorVimMode === 'boolean' ? data.editorVimMode : defaults.editorVimMode,
      editorRelativeLineNumbers:
        typeof data.editorRelativeLineNumbers === 'boolean'
          ? data.editorRelativeLineNumbers
          : defaults.editorRelativeLineNumbers,
      lspEnabledProjects: Array.isArray(data.lspEnabledProjects)
        ? (data.lspEnabledProjects as unknown[]).filter((v): v is string => typeof v === 'string' && v.length > 0)
        : defaults.lspEnabledProjects,
      lspEnabledServers:
        data.lspEnabledServers && typeof data.lspEnabledServers === 'object' && !Array.isArray(data.lspEnabledServers)
          ? Object.fromEntries(
              Object.entries(data.lspEnabledServers as Record<string, unknown>).filter(
                ([k, v]) => typeof k === 'string' && typeof v === 'boolean',
              ),
            ) as Record<string, boolean>
          : defaults.lspEnabledServers,
      customLspServers: Array.isArray(data.customLspServers)
        ? (data.customLspServers as unknown[]).filter(
            (item): item is import('@superone/shared/desktop-lsp').CustomLspServerConfig =>
              Boolean(
                item &&
                typeof item === 'object' &&
                typeof (item as { id?: unknown }).id === 'string' &&
                typeof (item as { label?: unknown }).label === 'string' &&
                typeof (item as { command?: unknown }).command === 'string' &&
                Array.isArray((item as { args?: unknown }).args) &&
                Array.isArray((item as { languages?: unknown }).languages),
              ),
          )
        : defaults.customLspServers,
      autoExpandReasoning: typeof data.autoExpandReasoning === 'boolean' ? data.autoExpandReasoning : defaults.autoExpandReasoning,
      detailChatMode: typeof data.detailChatMode === 'boolean'
        ? data.detailChatMode
        // Migrate inverted legacy key (compactChatMode true meant collapsed process).
        : typeof data.compactChatMode === 'boolean'
          ? !data.compactChatMode
          : defaults.detailChatMode,
      sessionContinuationHint: readSessionContinuationHint(data.sessionContinuationHint),
      locale: data.locale === '' || isLocale(data.locale) ? data.locale : defaults.locale,
      themeMode: isThemeMode(data.themeMode) ? data.themeMode : defaults.themeMode,
      terminalLightPalette: typeof data.terminalLightPalette === 'string' ? data.terminalLightPalette : defaults.terminalLightPalette,
      terminalDarkPalette: typeof data.terminalDarkPalette === 'string' ? data.terminalDarkPalette : defaults.terminalDarkPalette,
      terminalFontSize: readTerminalFontSize(data.terminalFontSize),
      terminalFontFamily: typeof data.terminalFontFamily === 'string' ? data.terminalFontFamily : defaults.terminalFontFamily,
      mermaidLightTheme: typeof data.mermaidLightTheme === 'string' ? data.mermaidLightTheme : defaults.mermaidLightTheme,
      mermaidDarkTheme: typeof data.mermaidDarkTheme === 'string' ? data.mermaidDarkTheme : defaults.mermaidDarkTheme,
      uiFontFamily: typeof data.uiFontFamily === 'string' ? data.uiFontFamily : defaults.uiFontFamily,
      liquidGlass: typeof data.liquidGlass === 'boolean' ? data.liquidGlass : defaults.liquidGlass,
      cdpEnabled: typeof data.cdpEnabled === 'boolean' ? data.cdpEnabled : defaults.cdpEnabled,
      webmcpEnabled: typeof data.webmcpEnabled === 'boolean' ? data.webmcpEnabled : defaults.webmcpEnabled,
      webmcpTrustedOrigins: readWebmcpTrustedOrigins(data.webmcpTrustedOrigins),
      dshSubagentModelSelection: readDshSubagentModelSelection(data.dshSubagentModelSelection),
      cdpCookiesEnabled: typeof data.cdpCookiesEnabled === 'boolean' ? data.cdpCookiesEnabled : defaults.cdpCookiesEnabled,
      cdpMockEnabled: typeof data.cdpMockEnabled === 'boolean' ? data.cdpMockEnabled : defaults.cdpMockEnabled,
      cdpEmulateEnabled: typeof data.cdpEmulateEnabled === 'boolean' ? data.cdpEmulateEnabled : defaults.cdpEmulateEnabled,
      jevFastLoopEnabled: typeof data.jevFastLoopEnabled === 'boolean' ? data.jevFastLoopEnabled : defaults.jevFastLoopEnabled,
      schedulingProvider: readSchedulingProvider(data.schedulingProvider),
      browserDownloadDir: readBrowserDownloadDir(data.browserDownloadDir),
      browserUserAgentPreset: readBrowserUserAgentPreset(data.browserUserAgentPreset),
      browserUserAgentCustom: readBrowserUserAgentCustom(data.browserUserAgentCustom),
      browserMultiProfileEnabled: typeof data.browserMultiProfileEnabled === 'boolean'
        ? data.browserMultiProfileEnabled
        : defaults.browserMultiProfileEnabled,
      ...normalizeBrowserProfileDefaults(
        readBrowserProfiles(data.browserProfiles),
        data.browserUserDefaultProfileId,
        data.browserAgentDefaultProfileId,
      ),
      chromeBridgeDisabledBrowsers: readEnabledExperimentalAgents(data.chromeBridgeDisabledBrowsers),
      computerUseEnabled: typeof data.computerUseEnabled === 'boolean' ? data.computerUseEnabled : defaults.computerUseEnabled,
      computerUsePictureInPicture: typeof data.computerUsePictureInPicture === 'boolean'
        ? data.computerUsePictureInPicture
        : defaults.computerUsePictureInPicture,
      computerUseDedicatedDisplayId: normalizeComputerUseDisplayId(
        data.computerUseDedicatedDisplayId,
      ),
      computerUseAllowAllApps: typeof data.computerUseAllowAllApps === 'boolean' ? data.computerUseAllowAllApps : defaults.computerUseAllowAllApps,
      computerUseAlwaysAllowApps: readComputerUseAlwaysAllowApps(data.computerUseAlwaysAllowApps),
      deviceControlGrants: readDeviceControlGrants(data.deviceControlGrants),
      miniAppOrder: readMiniAppOrder(data.miniAppOrder),
      customAppIconPath: typeof data.customAppIconPath === 'string' ? data.customAppIconPath : defaults.customAppIconPath,
      browserBookmarks: readBookmarks(data.browserBookmarks),
      browserBookmarkGroups: readBookmarkGroups(data.browserBookmarkGroups),
      defaultClonePaths: readDefaultClonePaths(data.defaultClonePaths),
      speechVoices: readSpeechVoices(data.speechVoices),
      ...(() => {
        const harnessOrder = readHarnessOrder(data.harnessOrder)
        // `defaultHarness` is accepted as a legacy/alias key for config-tool clarity.
        let suggestionHarness = readSuggestionHarness(data.suggestionHarness ?? data.defaultHarness)
          ?? parseSuggestionHarnessKey(data.suggestionHarness ?? data.defaultHarness)
        let secondaryHarness = readSuggestionHarness(data.secondaryHarness)
          ?? parseSuggestionHarnessKey(data.secondaryHarness)
        // Full manual order owns pins (index 0 / 1).
        if (harnessOrder.length > 0) {
          suggestionHarness = preferenceFromOrderKey(harnessOrder[0])
          secondaryHarness = preferenceFromOrderKey(harnessOrder[1])
        }
        return { harnessOrder, suggestionHarness, secondaryHarness }
      })(),
      suggestionMenuHarness: readSuggestionHarness(data.suggestionMenuHarness),
      onboardingCompletedAt:
        typeof data.onboardingCompletedAt === 'number'
          ? data.onboardingCompletedAt
          : data.onboardingCompletedAt === null
            ? null
            : null,
      // 0 = never completed current onboarding epoch (force Welcome → Discover).
      onboardingEpoch:
        typeof data.onboardingEpoch === 'number' && Number.isFinite(data.onboardingEpoch)
          ? Math.max(0, Math.floor(data.onboardingEpoch))
          : 0,
      agentPreference: {
        claude: readClaudePreference(data),
        codex: readCodexPreference(data),
        'acp-grok': readAcpHarnessPreference(data, 'acp-grok'),
        'acp-antigravity': readAcpHarnessPreference(data, 'acp-antigravity'),
        cursor: readCursorPreference(data),
        dsh: readBrandOnlyPreference(data, 'dsh'),
        opencode: readBrandOnlyPreference(data, 'opencode'),
      },
    }
  } catch {
    return {
      analyticsEnabled: defaults.analyticsEnabled,
      notifications: normalizeNotificationSettings(undefined),
      powerMode: defaults.powerMode,
      closeAction: defaults.closeAction,
      experimentalAgentsEnabled: defaults.experimentalAgentsEnabled,
      enabledExperimentalAgents: [],
      experimentalClaudeOpenAiChatEnabled: defaults.experimentalClaudeOpenAiChatEnabled,
      defaultLaunchPreapprovalEnabled: defaults.defaultLaunchPreapprovalEnabled,
      experimentalBotsEnabled: defaults.experimentalBotsEnabled,
      experimentalRemoteNodesEnabled: defaults.experimentalRemoteNodesEnabled,
      experimentalMeshEnabled: defaults.experimentalMeshEnabled,
      remoteNodeAccessEnabled: defaults.remoteNodeAccessEnabled,
      remoteNodeAccessPort: defaults.remoteNodeAccessPort,
      crispText: defaults.crispText,
      notificationsPrimedAt: defaults.notificationsPrimedAt,
      autoExpandFileDiffs: defaults.autoExpandFileDiffs,
      allowControllerAppUpdate: defaults.allowControllerAppUpdate,
      editorVimMode: defaults.editorVimMode,
      editorRelativeLineNumbers: defaults.editorRelativeLineNumbers,
      lspEnabledProjects: defaults.lspEnabledProjects,
      lspEnabledServers: defaults.lspEnabledServers,
      customLspServers: defaults.customLspServers,
      autoExpandReasoning: defaults.autoExpandReasoning,
      detailChatMode: defaults.detailChatMode,
      sessionContinuationHint: defaults.sessionContinuationHint,
      locale: defaults.locale,
      themeMode: defaults.themeMode,
      terminalLightPalette: defaults.terminalLightPalette,
      terminalDarkPalette: defaults.terminalDarkPalette,
      terminalFontSize: defaults.terminalFontSize,
      terminalFontFamily: defaults.terminalFontFamily,
      mermaidLightTheme: defaults.mermaidLightTheme,
      mermaidDarkTheme: defaults.mermaidDarkTheme,
      uiFontFamily: defaults.uiFontFamily,
      liquidGlass: defaults.liquidGlass,
      cdpEnabled: defaults.cdpEnabled,
      webmcpEnabled: defaults.webmcpEnabled,
      webmcpTrustedOrigins: [],
      dshSubagentModelSelection: defaults.dshSubagentModelSelection,
      cdpCookiesEnabled: defaults.cdpCookiesEnabled,
      cdpMockEnabled: defaults.cdpMockEnabled,
      cdpEmulateEnabled: defaults.cdpEmulateEnabled,
      jevFastLoopEnabled: defaults.jevFastLoopEnabled,
      schedulingProvider: defaults.schedulingProvider,
      browserDownloadDir: defaults.browserDownloadDir,
      browserUserAgentPreset: defaults.browserUserAgentPreset,
      browserUserAgentCustom: defaults.browserUserAgentCustom,
      browserMultiProfileEnabled: defaults.browserMultiProfileEnabled,
      browserProfiles: defaults.browserProfiles,
      browserUserDefaultProfileId: defaults.browserUserDefaultProfileId,
      browserAgentDefaultProfileId: defaults.browserAgentDefaultProfileId,
      chromeBridgeDisabledBrowsers: defaults.chromeBridgeDisabledBrowsers,
      computerUseEnabled: defaults.computerUseEnabled,
      computerUsePictureInPicture: defaults.computerUsePictureInPicture,
      computerUseDedicatedDisplayId: defaults.computerUseDedicatedDisplayId,
      computerUseAllowAllApps: defaults.computerUseAllowAllApps,
      computerUseAlwaysAllowApps: [],
      deviceControlGrants: [],
      miniAppOrder: {},
      customAppIconPath: defaults.customAppIconPath,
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
      agentPreference: {
        claude: { ...defaults.agentPreference.claude },
        codex: { ...defaults.agentPreference.codex },
        'acp-grok': { ...defaults.agentPreference['acp-grok'] },
        'acp-antigravity': { ...defaults.agentPreference['acp-antigravity'] },
        cursor: { ...defaults.agentPreference.cursor },
        dsh: { ...defaults.agentPreference.dsh },
        opencode: { ...defaults.agentPreference.opencode },
      },
    }
  }
}

export function saveAppSettings(patch: AppSettingsPatch): AppSettings {
  const current = readAppSettings()

  let suggestionHarness = patch.suggestionHarness === undefined
    ? current.suggestionHarness
    : (readSuggestionHarness(patch.suggestionHarness) ?? parseSuggestionHarnessKey(patch.suggestionHarness))
  let secondaryHarness = patch.secondaryHarness === undefined
    ? current.secondaryHarness
    : (readSuggestionHarness(patch.secondaryHarness) ?? parseSuggestionHarnessKey(patch.secondaryHarness))

  let harnessOrder = patch.harnessOrder !== undefined
    ? readHarnessOrder(patch.harnessOrder)
    : current.harnessOrder

  // Explicit full order owns default/secondary pins (index 0 / 1).
  if (patch.harnessOrder !== undefined) {
    suggestionHarness = preferenceFromOrderKey(harnessOrder[0])
    secondaryHarness = preferenceFromOrderKey(harnessOrder[1])
  } else if (harnessOrder.length > 0) {
    // Pin writes (ChatSuggestions / config tools) keep the ordered list in sync.
    if (patch.suggestionHarness !== undefined) {
      const key = serializeSuggestionHarness(suggestionHarness)
      if (key) harnessOrder = moveHarnessOrderKey(harnessOrder, key, 0)
    }
    if (patch.secondaryHarness !== undefined) {
      const key = serializeSuggestionHarness(secondaryHarness)
      if (key) {
        // Prefer #2; if key is already #1 and default was not also patched, leave at #1.
        const at = harnessOrder.indexOf(key)
        if (at !== 0 || patch.suggestionHarness !== undefined) {
          harnessOrder = moveHarnessOrderKey(harnessOrder, key, 1)
        }
      }
    }
    // Re-derive pins from the resulting order so UI/MCP stay consistent.
    suggestionHarness = preferenceFromOrderKey(harnessOrder[0]) ?? suggestionHarness
    secondaryHarness = preferenceFromOrderKey(harnessOrder[1])
  }

  // Default and secondary must be distinct. Prefer keeping default; drop secondary.
  if (
    suggestionHarness
    && secondaryHarness
    && suggestionHarness.provider === secondaryHarness.provider
  ) {
    secondaryHarness = null
    if (harnessOrder.length > 1) {
      const dupKey = serializeSuggestionHarness(suggestionHarness)
      if (dupKey && harnessOrder[1] === dupKey) {
        harnessOrder = [harnessOrder[0], ...harnessOrder.slice(2)]
      }
    }
  }

  const merged: AppSettings = {
    analyticsEnabled: patch.analyticsEnabled ?? current.analyticsEnabled,
    notifications: mergeNotificationSettings(current.notifications, patch.notifications),
    powerMode: patch.powerMode ?? current.powerMode,
    closeAction: patch.closeAction !== undefined ? readCloseAction(patch.closeAction) : current.closeAction,
    experimentalAgentsEnabled: patch.experimentalAgentsEnabled
      ?? current.experimentalAgentsEnabled,
    enabledExperimentalAgents: patch.enabledExperimentalAgents !== undefined
      ? readEnabledExperimentalAgents(patch.enabledExperimentalAgents)
      : current.enabledExperimentalAgents,
    experimentalClaudeOpenAiChatEnabled: patch.experimentalClaudeOpenAiChatEnabled
      ?? current.experimentalClaudeOpenAiChatEnabled,
    defaultLaunchPreapprovalEnabled: patch.defaultLaunchPreapprovalEnabled
      ?? current.defaultLaunchPreapprovalEnabled,
    experimentalBotsEnabled: patch.experimentalBotsEnabled ?? current.experimentalBotsEnabled,
    experimentalRemoteNodesEnabled: patch.experimentalRemoteNodesEnabled
      ?? current.experimentalRemoteNodesEnabled,
    experimentalMeshEnabled: patch.experimentalMeshEnabled ?? current.experimentalMeshEnabled,
    remoteNodeAccessEnabled: patch.remoteNodeAccessEnabled ?? current.remoteNodeAccessEnabled,
    remoteNodeAccessPort: patch.remoteNodeAccessPort === undefined
      ? current.remoteNodeAccessPort
      : readNodePort(patch.remoteNodeAccessPort),
    crispText: patch.crispText ?? current.crispText,
    notificationsPrimedAt:
      patch.notificationsPrimedAt !== undefined
        ? patch.notificationsPrimedAt
        : current.notificationsPrimedAt,
    autoExpandFileDiffs: patch.autoExpandFileDiffs ?? current.autoExpandFileDiffs,
    allowControllerAppUpdate: patch.allowControllerAppUpdate ?? current.allowControllerAppUpdate,
    editorVimMode: patch.editorVimMode ?? current.editorVimMode,
    editorRelativeLineNumbers: patch.editorRelativeLineNumbers ?? current.editorRelativeLineNumbers,
    lspEnabledProjects: patch.lspEnabledProjects ?? current.lspEnabledProjects,
    lspEnabledServers: patch.lspEnabledServers
      ? { ...current.lspEnabledServers, ...patch.lspEnabledServers }
      : current.lspEnabledServers,
    customLspServers: patch.customLspServers ?? current.customLspServers,
    autoExpandReasoning: patch.autoExpandReasoning ?? current.autoExpandReasoning,
    detailChatMode: patch.detailChatMode ?? current.detailChatMode,
    sessionContinuationHint: patch.sessionContinuationHint === undefined
      ? current.sessionContinuationHint
      : readSessionContinuationHint({ ...current.sessionContinuationHint, ...patch.sessionContinuationHint }),
    locale: patch.locale ?? current.locale,
    themeMode: patch.themeMode === undefined ? current.themeMode : patch.themeMode,
    terminalLightPalette: patch.terminalLightPalette === undefined ? current.terminalLightPalette : patch.terminalLightPalette,
    terminalDarkPalette: patch.terminalDarkPalette === undefined ? current.terminalDarkPalette : patch.terminalDarkPalette,
    terminalFontSize: patch.terminalFontSize === undefined ? current.terminalFontSize : readTerminalFontSize(patch.terminalFontSize),
    terminalFontFamily: patch.terminalFontFamily === undefined ? current.terminalFontFamily : patch.terminalFontFamily,
    mermaidLightTheme: patch.mermaidLightTheme === undefined ? current.mermaidLightTheme : patch.mermaidLightTheme,
    mermaidDarkTheme: patch.mermaidDarkTheme === undefined ? current.mermaidDarkTheme : patch.mermaidDarkTheme,
    uiFontFamily: patch.uiFontFamily === undefined ? current.uiFontFamily : patch.uiFontFamily,
    liquidGlass: patch.liquidGlass === undefined ? current.liquidGlass : patch.liquidGlass,
    cdpEnabled: patch.cdpEnabled === undefined ? current.cdpEnabled : patch.cdpEnabled,
    webmcpEnabled: patch.webmcpEnabled === undefined ? current.webmcpEnabled : patch.webmcpEnabled,
    webmcpTrustedOrigins: patch.webmcpTrustedOrigins === undefined
      ? current.webmcpTrustedOrigins
      : readWebmcpTrustedOrigins(patch.webmcpTrustedOrigins),
    dshSubagentModelSelection: patch.dshSubagentModelSelection === undefined
      ? current.dshSubagentModelSelection
      : readDshSubagentModelSelection(patch.dshSubagentModelSelection),
    cdpCookiesEnabled: patch.cdpCookiesEnabled === undefined ? current.cdpCookiesEnabled : patch.cdpCookiesEnabled,
    cdpMockEnabled: patch.cdpMockEnabled === undefined ? current.cdpMockEnabled : patch.cdpMockEnabled,
    cdpEmulateEnabled: patch.cdpEmulateEnabled === undefined ? current.cdpEmulateEnabled : patch.cdpEmulateEnabled,
    jevFastLoopEnabled: patch.jevFastLoopEnabled === undefined ? current.jevFastLoopEnabled : patch.jevFastLoopEnabled,
    schedulingProvider: patch.schedulingProvider === undefined ? current.schedulingProvider : readSchedulingProvider(patch.schedulingProvider),
    browserDownloadDir: patch.browserDownloadDir === undefined
      ? current.browserDownloadDir
      : readBrowserDownloadDir(patch.browserDownloadDir),
    browserUserAgentPreset: patch.browserUserAgentPreset === undefined
      ? current.browserUserAgentPreset
      : readBrowserUserAgentPreset(patch.browserUserAgentPreset),
    browserUserAgentCustom: patch.browserUserAgentCustom === undefined
      ? current.browserUserAgentCustom
      : readBrowserUserAgentCustom(patch.browserUserAgentCustom),
    browserMultiProfileEnabled: patch.browserMultiProfileEnabled === undefined
      ? current.browserMultiProfileEnabled
      : patch.browserMultiProfileEnabled,
    ...normalizeBrowserProfileDefaults(
      patch.browserProfiles === undefined ? current.browserProfiles : readBrowserProfiles(patch.browserProfiles),
      patch.browserUserDefaultProfileId === undefined ? current.browserUserDefaultProfileId : patch.browserUserDefaultProfileId,
      patch.browserAgentDefaultProfileId === undefined ? current.browserAgentDefaultProfileId : patch.browserAgentDefaultProfileId,
    ),
    chromeBridgeDisabledBrowsers: patch.chromeBridgeDisabledBrowsers === undefined
      ? current.chromeBridgeDisabledBrowsers
      : readEnabledExperimentalAgents(patch.chromeBridgeDisabledBrowsers),
    computerUseEnabled: patch.computerUseEnabled === undefined ? current.computerUseEnabled : patch.computerUseEnabled,
    computerUsePictureInPicture: patch.computerUsePictureInPicture === undefined
      ? current.computerUsePictureInPicture
      : patch.computerUsePictureInPicture,
    computerUseDedicatedDisplayId: patch.computerUseDedicatedDisplayId === undefined
      ? current.computerUseDedicatedDisplayId
      : normalizeComputerUseDisplayId(patch.computerUseDedicatedDisplayId),
    computerUseAllowAllApps: patch.computerUseAllowAllApps === undefined ? current.computerUseAllowAllApps : patch.computerUseAllowAllApps,
    computerUseAlwaysAllowApps: patch.computerUseAlwaysAllowApps === undefined
      ? current.computerUseAlwaysAllowApps
      : readComputerUseAlwaysAllowApps(patch.computerUseAlwaysAllowApps),
    deviceControlGrants: patch.deviceControlGrants === undefined
      ? current.deviceControlGrants
      : readDeviceControlGrants(patch.deviceControlGrants),
    miniAppOrder: patch.miniAppOrder
      ? { ...current.miniAppOrder, ...patch.miniAppOrder }
      : current.miniAppOrder,
    customAppIconPath: patch.customAppIconPath === undefined ? current.customAppIconPath : patch.customAppIconPath,
    browserBookmarks: patch.browserBookmarks === undefined ? current.browserBookmarks : readBookmarks(patch.browserBookmarks),
    browserBookmarkGroups: patch.browserBookmarkGroups === undefined ? current.browserBookmarkGroups : readBookmarkGroups(patch.browserBookmarkGroups),
    defaultClonePaths: mergeDefaultClonePaths(current.defaultClonePaths, patch.defaultClonePaths),
    speechVoices: mergeSpeechVoices(current.speechVoices, patch.speechVoices),
    harnessOrder,
    suggestionHarness,
    secondaryHarness,
    suggestionMenuHarness: patch.suggestionMenuHarness === undefined
      ? current.suggestionMenuHarness
      : readSuggestionHarness(patch.suggestionMenuHarness),
    onboardingCompletedAt: patch.onboardingCompletedAt === undefined
      ? current.onboardingCompletedAt
      : patch.onboardingCompletedAt,
    onboardingEpoch: patch.onboardingEpoch === undefined
      ? current.onboardingEpoch
      : (typeof patch.onboardingEpoch === 'number' && Number.isFinite(patch.onboardingEpoch)
          ? Math.max(0, Math.floor(patch.onboardingEpoch))
          : current.onboardingEpoch),
    agentPreference: {
      claude: {
        ...current.agentPreference.claude,
        ...patch.agentPreference?.claude,
      },
      codex: {
        ...current.agentPreference.codex,
        ...patch.agentPreference?.codex,
        realtimeVoice: patch.agentPreference?.codex?.realtimeVoice === undefined
          ? current.agentPreference.codex.realtimeVoice
          : (readCodexRealtimeVoice(patch.agentPreference.codex.realtimeVoice)
              ?? current.agentPreference.codex.realtimeVoice),
      },
      'acp-grok': {
        ...current.agentPreference['acp-grok'],
        ...patch.agentPreference?.['acp-grok'],
      },
      'acp-antigravity': {
        ...current.agentPreference['acp-antigravity'],
        ...patch.agentPreference?.['acp-antigravity'],
      },
      cursor: {
        ...current.agentPreference.cursor,
        ...patch.agentPreference?.cursor,
      },
      dsh: {
        ...current.agentPreference.dsh,
        ...patch.agentPreference?.dsh,
      },
      opencode: {
        ...current.agentPreference.opencode,
        ...patch.agentPreference?.opencode,
      },
    },
  }
  return commitAppSettings(merged)
}

export function dropMiniAppOrderBucket(projectId: string): void {
  const current = readAppSettings()
  if (!(projectId in current.miniAppOrder)) return
  const next = { ...current.miniAppOrder }
  delete next[projectId]
  commitAppSettings({ ...current, miniAppOrder: next })
}

const savedListeners = new Set<(settings: AppSettings) => void>()

/**
 * Observes every committed write, whichever main-process path made it. The
 * notification belongs to the commit: work a caller does afterwards cannot
 * leave a saved change unannounced.
 */
export function onAppSettingsSaved(listener: (settings: AppSettings) => void): () => void {
  savedListeners.add(listener)
  return () => { savedListeners.delete(listener) }
}

function commitAppSettings(settings: AppSettings): AppSettings {
  writeFileSync(getSettingsPath(), JSON.stringify(settings, null, 2))
  for (const listener of savedListeners) {
    // The write already happened; one failing observer must not hide it from the rest.
    try { listener(settings) } catch (error) { console.warn('[app-settings] saved listener failed:', error) }
  }
  return settings
}
