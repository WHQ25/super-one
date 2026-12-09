/**
 * Node agent defaults + sandbox probe RPC contracts.
 *
 * Electron-free. Agent-relevant prefs live on the node under SUPERONE_NODE_HOME
 * (config.json). Desktop remote settings UI reads/writes via these methods.
 */

import type {
  AppSettings,
  CodexPermissionPreset,
  SandboxCapability,
  SandboxMode,
  SandboxProbeResult,
  SandboxSupportLevel,
} from '../agent-types'
import type { SessionContinuationHintSettings } from '../session-continuation'

/** Per-harness agent defaults stored on the node. */
export interface NodeClaudeAgentDefaults {
  defaultModel: string
  defaultEffort: string
  /** Claude SDK permissionMode (default | acceptEdits | bypassPermissions | plan | …). */
  permissionMode: string
  /** off | on | auto; empty = unset (use platform default). */
  sandboxMode: string
  disabledSkills: string[]
  /**
   * AskUserQuestion option-preview format the node asks the model for
   * (SDK `toolConfig.askUserQuestion.previewFormat`): markdown | html.
   * Empty = unset (SDK default). Node-local rendering preference — the
   * controlling client does not push its own value down.
   */
  askUserQuestionPreviewFormat: string
}

export interface NodeCodexAgentDefaults {
  defaultModel: string
  defaultEffort: string
  permissionPreset: CodexPermissionPreset | ''
}

/**
 * Agent keys only — intentionally not full desktop AppSettings.
 * Wire shape matches settings.get / settings.patch.
 */
export interface NodeAgentSettings {
  claude: NodeClaudeAgentDefaults
  codex: NodeCodexAgentDefaults
  experimentalClaudeOpenAiChatEnabled: boolean
  /** Opt-in: local same-project launches of a built-in agent at current defaults skip the confirm card. */
  defaultLaunchPreapprovalEnabled: boolean
  /**
   * Opt-in device mesh on this node. Default off. Headless nodes read this
   * from config.json; it is not an Electron setting.
   */
  experimentalMeshEnabled: boolean
  /**
   * Directory `git.clone` puts a repository in when the caller names none, as
   * when another machine launches an agent here for a repository this machine
   * lacks. Empty or absent means {@link DEFAULT_NODE_PROJECTS_DIR}.
   */
  projectsDir?: string
  /**
   * The desktop's long-session continuation hint, which its phone follows
   * (docs/features/session-continuation.md). Absent on hosts without one.
   */
  sessionContinuationHint?: SessionContinuationHintSettings
}

/** Default parent directory for clones a remote launch asks for (`~` is the node user's home). */
export const DEFAULT_NODE_PROJECTS_DIR = '~/SuperOne/Projects'

/** The directory `git.clone` uses when the caller names none. */
export function nodeProjectsDir(settings: Pick<NodeAgentSettings, 'projectsDir'>): string {
  return settings.projectsDir?.trim() || DEFAULT_NODE_PROJECTS_DIR
}

export type NodeAgentSettingsPatch = {
  claude?: Partial<NodeClaudeAgentDefaults>
  codex?: Partial<
    Omit<NodeCodexAgentDefaults, 'permissionPreset'> & {
      permissionPreset?: CodexPermissionPreset | ''
    }
  >
  experimentalClaudeOpenAiChatEnabled?: boolean
  defaultLaunchPreapprovalEnabled?: boolean
  experimentalMeshEnabled?: boolean
  projectsDir?: string
}

export interface SettingsGetRequest {
  /** Reserved for future scoping; currently ignored. */
  keys?: string[]
}

export interface SettingsGetResult {
  settings: NodeAgentSettings
}

export interface SettingsPatchRequest {
  patch: NodeAgentSettingsPatch
}

export interface SettingsPatchResult {
  settings: NodeAgentSettings
}

/**
 * sandbox.probe result: capability booleans + desktop-compatible probe fields.
 */
export interface SandboxProbeRpcResult {
  ok: boolean
  supportLevel: SandboxSupportLevel
  platform: string
  defaultMode: SandboxMode
  /** Linux: bubblewrap (bwrap) binary present. */
  bwrap: boolean
  /** Linux: socat binary present. */
  socat: boolean
  missing: string[]
  installHint?: string
  unsupportedReason?: string
  /** Desktop SandboxProbeResult-compatible summary. */
  probe: SandboxProbeResult
  capability: SandboxCapability
}

/**
 * The node's Claude and Codex defaults in the `agentPreference` shape the shared
 * session-default resolvers read. Slots the node does not store stay absent and
 * read as "not configured", so another harness never inherits Claude's values.
 */
export function nodeAgentPreference(settings: NodeAgentSettings): AppSettings['agentPreference'] {
  return {
    claude: {
      defaultModel: settings.claude.defaultModel,
      defaultEffort: settings.claude.defaultEffort,
      defaultPermissionMode: settings.claude.permissionMode,
      defaultSandboxMode: settings.claude.sandboxMode,
      disabledSkills: settings.claude.disabledSkills,
      // Unset asks the SDK for its default, which is Markdown.
      askUserQuestionPreviewFormat: settings.claude.askUserQuestionPreviewFormat || 'markdown',
    },
    codex: {
      defaultModel: settings.codex.defaultModel,
      defaultReasoningEffort: settings.codex.defaultEffort,
      defaultPermissionPreset: settings.codex.permissionPreset,
      defaultFastMode: false,
    },
  } as unknown as AppSettings['agentPreference']
}

type AgentPreference = AppSettings['agentPreference']

/** The `agentPreference` fields a node stores, as a desktop preferences page edits them. */
export interface NodeAgentPreferencePatch {
  claude?: Partial<Pick<AgentPreference['claude'],
    'defaultModel' | 'defaultEffort' | 'defaultPermissionMode' | 'defaultSandboxMode' | 'disabledSkills' | 'askUserQuestionPreviewFormat'>>
  codex?: Partial<Pick<AgentPreference['codex'], 'defaultModel' | 'defaultReasoningEffort' | 'defaultPermissionPreset'>>
}

/** The inverse of {@link nodeAgentPreference} for a patch: only the fields given are written. */
export function nodeAgentSettingsPatch(patch: NodeAgentPreferencePatch): NodeAgentSettingsPatch {
  const pick = <T extends object>(entries: Array<[string, unknown]>): T =>
    Object.fromEntries(entries.filter(([, value]) => value !== undefined)) as T
  const { claude, codex } = patch
  return {
    ...(claude ? { claude: pick<Partial<NodeClaudeAgentDefaults>>([
      ['defaultModel', claude.defaultModel],
      ['defaultEffort', claude.defaultEffort],
      ['permissionMode', claude.defaultPermissionMode],
      ['sandboxMode', claude.defaultSandboxMode],
      ['disabledSkills', claude.disabledSkills],
      ['askUserQuestionPreviewFormat', claude.askUserQuestionPreviewFormat],
    ]) } : {}),
    ...(codex ? { codex: pick<NonNullable<NodeAgentSettingsPatch['codex']>>([
      ['defaultModel', codex.defaultModel],
      ['defaultEffort', codex.defaultReasoningEffort],
      ['permissionPreset', codex.defaultPermissionPreset],
    ]) } : {}),
  }
}

export type { SandboxMode, SandboxProbeResult, SandboxCapability, SandboxSupportLevel }
