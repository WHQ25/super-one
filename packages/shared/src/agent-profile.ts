/**
 * Agent Profile: a named, harness-agnostic agent stored on a
 * `session_providers` row as `config.profile`, next to (never inside) the
 * harness connection fields. Every provider row is already a launchable agent;
 * the profile adds who it is, what it is told, and how it runs by default.
 *
 * Runtime values are checked against the harness's model catalog, and options
 * against what the harness offers (`agent-launch-options.ts`) — a value the
 * catalog cannot carry is rejected by name, never dropped silently.
 */

import type { HarnessId, PermissionMode, SessionAgentLaunchConfig } from './agent-types'
import { HARNESS_LAUNCH_OPTIONS } from './launch-options'
import { codexPresetForPermissionMode } from './harness/harness-sandbox'
import {
  HARNESS_PROFILE_OPTIONS,
  MODEL_REQUIRED_OPTIONS,
  optionShapeError,
  type AgentProfileOptionKey,
  type AgentProfileOptions,
} from './agent-launch-options'
import {
  composeSystemPromptAppend,
  launchConfigFromDefaults,
  launchDefaultsFromConfig,
  resolveAgentLaunchDefaults,
  type AgentProfileCatalog,
  type AgentProfileRuntime,
} from './agent-launch-defaults'

/** The resolver moved to `agent-launch-defaults.ts`; re-exported until saved profiles are removed. */
export * from './agent-launch-defaults'

export const AGENT_PROFILE_VERSION = 1

export const AGENT_PROFILE_NAME_MAX = 60
export const AGENT_PROFILE_DESCRIPTION_MAX = 500
export const AGENT_PROFILE_INSTRUCTIONS_MAX = 20_000

export interface AgentProfileSpec {
  version: typeof AGENT_PROFILE_VERSION
  identity: {
    /** Mirrors `session_providers.name`. */
    name: string
    /** What this agent is for. Other agents read it to pick whom to delegate to. */
    description: string
  }
  /** Appended to the harness system prompt, ahead of the collaboration protocol. */
  instructions?: string
  runtime?: AgentProfileRuntime
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function nonEmpty(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

type Parsed<T> = { ok: true; value: T } | { ok: false; error: string }

function parseOptions(raw: unknown, harnessId: HarnessId | undefined): Parsed<AgentProfileOptions | undefined> {
  if (raw === undefined) return { ok: true, value: undefined }
  if (!isRecord(raw)) return { ok: false, error: 'profile.runtime.options must be an object.' }
  const allowed = harnessId ? HARNESS_PROFILE_OPTIONS[harnessId] : undefined
  const options: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(raw)) {
    const shape = optionShapeError(key, value)
    if (shape) return { ok: false, error: shape }
    if (allowed && !allowed.includes(key as AgentProfileOptionKey)) {
      return { ok: false, error: `profile.runtime.options.${key} is not a ${harnessId} setting (${harnessId} has: ${allowed.join(', ') || 'none'}).` }
    }
    options[key] = typeof value === 'string' ? value.trim() : value
  }
  return { ok: true, value: Object.keys(options).length ? options as AgentProfileOptions : undefined }
}

function parseRuntime(raw: unknown, harnessId: HarnessId | undefined): Parsed<AgentProfileRuntime | undefined> {
  if (raw === undefined) return { ok: true, value: undefined }
  if (!isRecord(raw)) return { ok: false, error: 'profile.runtime must be an object.' }
  const unknown = Object.keys(raw).filter((key) => !['model', 'effort', 'options', 'permissionMode'].includes(key))
  if (unknown.length) return { ok: false, error: `profile.runtime has unknown field(s): ${unknown.join(', ')}.` }
  const runtime: AgentProfileRuntime = {}
  if (raw.model !== undefined) {
    const model = nonEmpty(raw.model)
    if (!model) return { ok: false, error: 'profile.runtime.model must be a non-empty string.' }
    runtime.model = model
  }
  if (raw.effort !== undefined) {
    const effort = nonEmpty(raw.effort)
    if (!effort) return { ok: false, error: 'profile.runtime.effort must be a non-empty string.' }
    runtime.effort = effort
  }
  if (raw.permissionMode !== undefined) {
    const mode = nonEmpty(raw.permissionMode)
    if (!mode) return { ok: false, error: 'profile.runtime.permissionMode must be a non-empty string.' }
    if (harnessId) {
      const offered = HARNESS_LAUNCH_OPTIONS[harnessId].permissionModes
      if (!offered.includes(mode as PermissionMode)) {
        return {
          ok: false,
          error: offered.length
            ? `profile.runtime.permissionMode "${mode}" is not a ${harnessId} mode (${harnessId} has: ${offered.join(', ')}).`
            : `profile.runtime.permissionMode is not supported by ${harnessId}: it runs its own permission configuration.`,
        }
      }
    }
    runtime.permissionMode = mode as PermissionMode
  }
  const options = parseOptions(raw.options, harnessId)
  if (!options.ok) return options
  if (options.value) {
    const needsModel = Object.keys(options.value).find((key) => MODEL_REQUIRED_OPTIONS.has(key as AgentProfileOptionKey))
    if (needsModel && !runtime.model) return { ok: false, error: `profile.runtime.options.${needsModel} requires profile.runtime.model.` }
    runtime.options = options.value
  }
  return { ok: true, value: Object.keys(runtime).length ? runtime : undefined }
}

/**
 * Structural check of a stored or proposed profile; with `harnessId`, option
 * keys must be that harness's. Catalog support is {@link validateAgentProfileRuntime}.
 */
export function parseAgentProfileSpec(raw: unknown, harnessId?: HarnessId): Parsed<AgentProfileSpec> {
  if (!isRecord(raw)) return { ok: false, error: 'profile must be an object.' }
  if (raw.version !== AGENT_PROFILE_VERSION) {
    return { ok: false, error: `profile.version must be ${AGENT_PROFILE_VERSION}.` }
  }
  const unknown = Object.keys(raw).filter((key) => !['version', 'identity', 'instructions', 'runtime'].includes(key))
  if (unknown.length) return { ok: false, error: `profile has unknown field(s): ${unknown.join(', ')}.` }
  const identity = isRecord(raw.identity) ? raw.identity : null
  const name = nonEmpty(identity?.name)
  if (!name) return { ok: false, error: 'profile.identity.name must be a non-empty string.' }
  if (name.length > AGENT_PROFILE_NAME_MAX) {
    return { ok: false, error: `profile.identity.name must be at most ${AGENT_PROFILE_NAME_MAX} characters.` }
  }
  const description = nonEmpty(identity?.description)
  if (!description) return { ok: false, error: 'profile.identity.description must be a non-empty string.' }
  if (description.length > AGENT_PROFILE_DESCRIPTION_MAX) {
    return { ok: false, error: `profile.identity.description must be at most ${AGENT_PROFILE_DESCRIPTION_MAX} characters.` }
  }
  let instructions: string | undefined
  if (raw.instructions !== undefined) {
    if (typeof raw.instructions !== 'string') return { ok: false, error: 'profile.instructions must be a string.' }
    instructions = raw.instructions.trim() || undefined
    if (instructions && instructions.length > AGENT_PROFILE_INSTRUCTIONS_MAX) {
      return { ok: false, error: `profile.instructions must be at most ${AGENT_PROFILE_INSTRUCTIONS_MAX} characters.` }
    }
  }
  const runtime = parseRuntime(raw.runtime, harnessId)
  if (!runtime.ok) return runtime
  return {
    ok: true,
    value: {
      version: AGENT_PROFILE_VERSION,
      identity: { name, description },
      ...(instructions ? { instructions } : {}),
      ...(runtime.value ? { runtime: runtime.value } : {}),
    },
  }
}

/** The profile on a provider row's config, or null for base rows and unreadable specs. */
export function readAgentProfile(config: unknown): AgentProfileSpec | null {
  if (!isRecord(config) || config.profile === undefined) return null
  const parsed = parseAgentProfileSpec(config.profile)
  return parsed.ok ? parsed.value : null
}

/**
 * The runtime defaults a provider row asks its launches for. A profile owns
 * them whole once it exists; a row written before profiles carries them as
 * top-level `model` / `effort` (codex `reasoningEffort`) / `fastMode`.
 */
export function providerLaunchRuntime(config: unknown): AgentProfileRuntime | undefined {
  const profile = readAgentProfile(config)
  if (profile) return profile.runtime
  if (!isRecord(config)) return undefined
  const model = nonEmpty(config.model)
  const effort = nonEmpty(config.effort) ?? nonEmpty(config.reasoningEffort)
  const runtime: AgentProfileRuntime = {
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {}),
    ...(typeof config.fastMode === 'boolean' ? { options: { fastMode: config.fastMode } } : {}),
  }
  return Object.keys(runtime).length ? runtime : undefined
}

/**
 * Who a session of this profile is and what it is for, then the user's
 * instructions. Tagged like the collaboration block, so Markdown headings in
 * the instructions never clash with the prompt around them.
 */
export function agentProfilePrompt(profile: AgentProfileSpec): string {
  const { name, description } = profile.identity
  return [
    '<superone-agent-profile>',
    `You are running as "${name}", an agent profile the user saved in SuperOne. What it is for: ${description}`,
    ...(profile.instructions
      ? [
          'Follow the profile instructions below for this whole session.',
          '<instructions>',
          profile.instructions,
          '</instructions>',
        ]
      : []),
    '</superone-agent-profile>',
  ].join('\n')
}

/**
 * The append a session on this provider row starts with: its profile block
 * (none for a built-in row), then the host protocol. Read from the row on
 * every create and resume, so a profile edit reaches its sessions' next launch.
 */
export function providerSystemPromptAppend(config: unknown, protocol?: string): string | undefined {
  const profile = readAgentProfile(config)
  return composeSystemPromptAppend(profile ? agentProfilePrompt(profile) : undefined, protocol)
}

/** Freeze the user-reviewed default layer, then apply an editable Profile proposal. */
export function profileApprovalConfig(
  harnessId: HarnessId,
  catalog: AgentProfileCatalog,
  baseConfig: SessionAgentLaunchConfig,
  profile: AgentProfileRuntime | undefined,
): SessionAgentLaunchConfig {
  const { model: _model, effort: _effort, fastMode: _fast, options: _options, permissionMode: _mode, codexPermissionPreset, ...host } = baseConfig
  const resolved = launchConfigFromDefaults(resolveAgentLaunchDefaults({ harnessId, catalog, base: { ...launchDefaultsFromConfig(baseConfig), permissionMode: baseConfig.permissionMode }, profile }))
  const permissionMode = resolved.permissionMode ?? baseConfig.permissionMode
  const preset = profile?.permissionMode && harnessId === 'codex' ? codexPresetForPermissionMode(profile.permissionMode) : codexPermissionPreset
  return { ...host, ...resolved, ...(permissionMode ? { permissionMode } : {}), ...(preset ? { codexPermissionPreset: preset } : {}) }
}

