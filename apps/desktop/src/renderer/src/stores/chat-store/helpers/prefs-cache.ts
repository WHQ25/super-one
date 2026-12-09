import type {
  AppSettings,
  CodexPermissionPreset,
  CodexReasoningEffort,
  EffortLevel,
  HarnessId,
  PermissionMode,
  SandboxCapability,
  SandboxInfo,
  SandboxMode,
} from '@superone/shared/agent-types'
import type { NodeAgentSettings } from '@superone/shared/environment'
import { nodeAgentPreference } from '@superone/shared/environment/settings-rpc'
import { parseRemoteProjectKey } from '@superone/shared/remote-resource-key'
import { DEFAULT_CODEX_PERMISSION_PRESET } from '@superone/shared/agent-types'
import { sandboxInfoFromMode } from '@superone/shared/harness/harness-sandbox'
import { sessionDefaultsForHarness } from '@superone/shared/harness/session-defaults'
import { useAppStore } from '../../app'
import type { PerSessionState } from '../types'

export interface DefaultPrefsCache {
  /**
   * The whole per-harness block rather than one resolved mode. Caching a single
   * answer is precisely what let one harness's setting reach all the others;
   * `sessionDefaultsForHarness` resolves it per harness at the point of use.
   * `null` means "not loaded yet", which is not the same as "not configured".
   */
  agentPreference: AppSettings['agentPreference'] | null
  claudeSelection: { modelId: string; effort?: EffortLevel } | null
  codexSelection: { modelId: string; reasoningEffort?: CodexReasoningEffort; fastMode: boolean } | null
  codexPermissionPreset: CodexPermissionPreset
}

/** This desktop's defaults, for its own projects. */
export const defaultPrefsCache: DefaultPrefsCache = {
  agentPreference: null,
  claudeSelection: null,
  codexSelection: null,
  codexPermissionPreset: DEFAULT_CODEX_PERMISSION_PRESET,
}

export interface NodePrefs extends DefaultPrefsCache {
  /** The node's platform sandbox capability; `null` when its probe failed, `undefined` before one ran. */
  sandboxCapability: SandboxCapability | null | undefined
}

/**
 * Each connected node's defaults, keyed by connection. A remote project's new
 * sessions start on its node's preferences, never on this desktop's: the node
 * runs them, and its catalog and permission vocabulary are its own.
 */
const nodePrefsCache = new Map<string, NodePrefs>()

/** A node whose settings have not loaded: every default is "not loaded yet". */
const UNLOADED_NODE_PREFS: NodePrefs = {
  agentPreference: null,
  claudeSelection: null,
  codexSelection: null,
  codexPermissionPreset: DEFAULT_CODEX_PERMISSION_PRESET,
  sandboxCapability: undefined,
}

/** The defaults that apply to new sessions in `projectKey`: its node's for a remote project. */
export function prefsFor(projectKey: string): DefaultPrefsCache {
  const remote = parseRemoteProjectKey(projectKey)
  if (!remote) return defaultPrefsCache
  return nodePrefsFor(remote.connectionId)
}

export function nodePrefsFor(connectionId: string): NodePrefs {
  return nodePrefsCache.get(connectionId) ?? UNLOADED_NODE_PREFS
}

/** Whether a node's settings and its sandbox probe have both been read. */
export function nodePrefsLoaded(connectionId: string): boolean {
  return nodePrefsCache.get(connectionId)?.sandboxCapability !== undefined
}

/**
 * Cache a node's settings as `settings.get` or `settings.patch` returned them.
 * Returns what the node seeded drafts with before, or `null` when nothing changed.
 */
export function cacheNodePrefs(
  connectionId: string,
  settings: NodeAgentSettings,
  sandboxCapability?: SandboxCapability | null,
): NodePrefs | null {
  const previous = nodePrefsCache.get(connectionId)
  const next: NodePrefs = {
    ...projectAgentPreferences(nodeAgentPreference(settings)),
    sandboxCapability: sandboxCapability === undefined ? previous?.sandboxCapability : sandboxCapability,
  }
  if (previous && JSON.stringify(previous) === JSON.stringify(next)) return null
  nodePrefsCache.set(connectionId, next)
  return previous ?? UNLOADED_NODE_PREFS
}

/** The permission mode a new draft on these preferences starts with. */
export function seededPermissionMode(
  prefs: DefaultPrefsCache,
  harnessId: HarnessId,
  acpAgentId?: string | null,
): PermissionMode {
  return (prefs.agentPreference && sessionDefaultsForHarness(prefs.agentPreference, harnessId, acpAgentId).permissionMode) || 'default'
}

export function _clearNodePrefsCache(): void {
  nodePrefsCache.clear()
}

function sandboxCapabilityFor(projectKey: string): SandboxCapability | null {
  const remote = parseRemoteProjectKey(projectKey)
  if (!remote) return useAppStore.getState().sandboxCapability ?? null
  return nodePrefsCache.get(remote.connectionId)?.sandboxCapability ?? null
}

/**
 * Session defaults for one harness in `projectKey`, with the sandbox coerced
 * for what that host can provide. `null` fields mean the defaults have not
 * loaded yet — the callers leave the session on its own default rather than
 * guessing.
 */
export function sessionDefaultsFor(
  projectKey: string,
  harnessId: HarnessId,
  acpAgentId?: string | null,
): HarnessDraftDefaults {
  return draftDefaults(prefsFor(projectKey), sandboxCapabilityFor(projectKey), harnessId, acpAgentId)
}

/** What a new draft starts with on one node's cached preferences. */
export function nodeSessionDefaults(prefs: NodePrefs, harnessId: HarnessId, acpAgentId?: string | null): HarnessDraftDefaults {
  return draftDefaults(prefs, prefs.sandboxCapability ?? null, harnessId, acpAgentId)
}

interface HarnessDraftDefaults {
  permissionMode: PermissionMode | null
  sandboxMode: SandboxMode | null
}

function draftDefaults(
  prefs: DefaultPrefsCache,
  sandboxCapability: SandboxCapability | null,
  harnessId: HarnessId,
  acpAgentId?: string | null,
): HarnessDraftDefaults {
  if (!prefs.agentPreference) return { permissionMode: null, sandboxMode: null }
  const defaults = sessionDefaultsForHarness(prefs.agentPreference, harnessId, acpAgentId)
  return {
    permissionMode: defaults.permissionMode,
    sandboxMode: resolveDefaultSandboxMode(defaults.sandboxMode, sandboxCapability),
  }
}

let defaultPrefsLoadGeneration = 0

/** One projection for every host's stored preferences. */
function projectAgentPreferences(agentPreference: AppSettings['agentPreference'] | null | undefined): DefaultPrefsCache {
  const claude = agentPreference?.claude
  const codex = agentPreference?.codex
  return {
    agentPreference: agentPreference ?? null,
    claudeSelection: {
      modelId: typeof claude?.defaultModel === 'string' ? claude.defaultModel : '',
      effort: toEffortLevel(claude?.defaultEffort),
    },
    codexSelection: {
      modelId: typeof codex?.defaultModel === 'string' ? codex.defaultModel : '',
      reasoningEffort: toCodexReasoningEffort(codex?.defaultReasoningEffort),
      fastMode: codex?.defaultFastMode === true,
    },
    codexPermissionPreset: toCodexPermissionPreset(codex?.defaultPermissionPreset),
  }
}

/** The initial load and every later settings broadcast. */
function cacheAgentPreferences(appSettings: Pick<AppSettings, 'agentPreference'>): void {
  Object.assign(defaultPrefsCache, projectAgentPreferences(appSettings.agentPreference))
}

export function toCodexReasoningEffort(value: unknown): CodexReasoningEffort | undefined {
  switch (value) {
    case 'minimal':
    case 'low':
    case 'medium':
    case 'high':
    case 'xhigh':
    case 'max':
    case 'ultra':
      return value
    default:
      return undefined
  }
}

export function toCodexPermissionPreset(value: unknown): CodexPermissionPreset {
  return value === 'read-only' || value === 'default' || value === 'auto-review' || value === 'full-access'
    ? value
    : DEFAULT_CODEX_PERMISSION_PRESET
}

export function toEffortLevel(value: unknown): EffortLevel | undefined {
  switch (value) {
    case 'low':
    case 'medium':
    case 'high':
    case 'xhigh':
    case 'max':
      return value
    default:
      return undefined
  }
}

export function resolveDefaultSandboxMode(stored: SandboxMode | null, capability: SandboxCapability | null): SandboxMode | null {
  if (capability?.supportLevel === 'unsupported') return 'off'
  if (stored) return stored
  return capability?.defaultMode ?? null
}

let appSettingsChangeSubscribed = false

// config_apply writes settings in the main process, then broadcasts this event.
// Keep future session initialization in sync even when no preferences page is open.
// Registered from the loader, not at module init: importing this module must not
// touch `window`, or every main-process-shaped test that reaches store-helpers
// dies at import. The eager load below still subscribes on first evaluation.
function subscribeToAppSettingsChanges(): void {
  if (appSettingsChangeSubscribed) return
  window.app.onAppSettingsChange?.((settings) => {
    defaultPrefsLoadGeneration += 1
    cacheAgentPreferences(settings)
  })
  appSettingsChangeSubscribed = true
}

export async function _loadDefaultSessionPrefs(): Promise<void> {
  const generation = ++defaultPrefsLoadGeneration
  try {
    subscribeToAppSettingsChanges()
    const appSettings = await window.app.getAppSettings()
    if (generation !== defaultPrefsLoadGeneration) return
    cacheAgentPreferences(appSettings)
  } catch {
    if (generation !== defaultPrefsLoadGeneration) return
    defaultPrefsCache.agentPreference = null
    defaultPrefsCache.claudeSelection = { modelId: '', effort: undefined }
    defaultPrefsCache.codexSelection = { modelId: '', reasoningEffort: undefined, fastMode: false }
    defaultPrefsCache.codexPermissionPreset = DEFAULT_CODEX_PERMISSION_PRESET
  }
}

export function applyCachedCodexPermissionPreset(projectKey: string, session: PerSessionState): PerSessionState {
  session.selectedCodexPermissionPreset = prefsFor(projectKey).codexPermissionPreset
  return session
}

export async function _getDefaultPermissionMode(
  projectKey: string,
  harnessId: HarnessId = 'claude',
  acpAgentId?: string | null,
): Promise<PermissionMode> {
  if (!parseRemoteProjectKey(projectKey) && defaultPrefsCache.agentPreference === null) await _loadDefaultSessionPrefs()
  return seededPermissionMode(prefsFor(projectKey), harnessId, acpAgentId)
}

export function sandboxModeToInfo(mode: SandboxMode): SandboxInfo {
  return sandboxInfoFromMode(mode)
}

export function _clearDefaultPrefsCache(): void {
  defaultPrefsLoadGeneration += 1
  defaultPrefsCache.agentPreference = null
  defaultPrefsCache.claudeSelection = null
  defaultPrefsCache.codexSelection = null
  defaultPrefsCache.codexPermissionPreset = DEFAULT_CODEX_PERMISSION_PRESET
}

// Eager load on module init — same side-effect as the original index.ts.
void _loadDefaultSessionPrefs()
