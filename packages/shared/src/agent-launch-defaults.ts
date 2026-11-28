/**
 * Launch defaults: what a session runs with when a launch, a bot's runtime and
 * the user's global preferences each set some of model, effort, harness
 * options and permission mode. Values are checked against the harness's model
 * catalog and option list (`agent-launch-options.ts`) — a value the catalog
 * cannot carry is rejected by name, never dropped silently.
 */

import type { HarnessId, PermissionMode, SessionAgentLaunchConfig } from './agent-types'
import { HARNESS_LAUNCH_OPTIONS } from './launch-options'
import {
  agentProfileOptionChoices,
  HARNESS_PROFILE_OPTIONS,
  isModelBoundOption,
  optionValueError,
  type AgentProfileOptionChoices,
  type AgentProfileOptionHost,
  type AgentProfileOptionKey,
  type AgentProfileOptions,
  type OptionCatalogModel,
} from './agent-launch-options'

export interface AgentProfileRuntime {
  /** A catalog model id of the harness. */
  model?: string
  effort?: string
  /** The harness's own settings, keys from `HARNESS_PROFILE_OPTIONS`. */
  options?: AgentProfileOptions
  /** One of the harness's `HARNESS_LAUNCH_OPTIONS.permissionModes`; a harness without modes has none. */
  permissionMode?: PermissionMode
}

/** Launch fields a profile, a global preference or the launch itself can set. */
export type AgentLaunchDefaults = AgentProfileRuntime

/** The model fields a profile is checked against — structural, so desktop and CLI catalogs both fit. */
export interface CatalogModel extends OptionCatalogModel {
  supportsEffort?: boolean
  supportedReasoningEfforts?: ReadonlyArray<{ value: string }>
  defaultReasoningEffort?: string | null
}

export interface AgentProfileCatalog {
  models: readonly CatalogModel[]
  /** Efforts a catalog lists outside its models (ACP session modes). */
  efforts?: readonly string[]
  /** Harness-wide option lists and what this host can apply. */
  host?: AgentProfileOptionHost
}

/** What one model can carry: its efforts and the harness options it allows. */
export interface AgentProfileModelSupport {
  efforts: string[]
  options: Partial<Record<AgentProfileOptionKey, AgentProfileOptionChoices | null>>
}

/** A bot's prompt first, then any host protocol (collaboration), blank-line separated. */
export function composeSystemPromptAppend(...parts: Array<string | null | undefined>): string | undefined {
  const text = parts.map((part) => part?.trim()).filter(Boolean).join('\n\n')
  return text || undefined
}

function nonEmpty(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

/**
 * The runtime defaults a non-base provider row asks its launches for: the
 * top-level `model` / `effort` (codex `reasoningEffort`) / `fastMode` a custom
 * run configuration carries.
 */
export function providerLaunchRuntime(config: unknown): AgentProfileRuntime | undefined {
  if (!config || typeof config !== 'object' || Array.isArray(config)) return undefined
  const row = config as Record<string, unknown>
  const model = nonEmpty(row.model)
  const effort = nonEmpty(row.effort) ?? nonEmpty(row.reasoningEffort)
  const runtime: AgentProfileRuntime = {
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {}),
    ...(typeof row.fastMode === 'boolean' ? { options: { fastMode: row.fastMode } } : {}),
  }
  return Object.keys(runtime).length ? runtime : undefined
}

function findModel(catalog: AgentProfileCatalog, id: string | undefined): CatalogModel | undefined {
  return id ? catalog.models.find((model) => model.id === id) : undefined
}

function modelEfforts(catalog: AgentProfileCatalog, model: CatalogModel | undefined): string[] {
  if (model?.supportsEffort === false) return []
  if (model?.supportedEffortLevels) return [...model.supportedEffortLevels]
  if (model?.supportedReasoningEfforts) return model.supportedReasoningEfforts.map((effort) => effort.value)
  return [...(catalog.efforts ?? [])]
}

/** What a catalog model can carry on this harness, or null when the catalog does not list it. */
export function agentProfileModelSupport(
  harnessId: HarnessId,
  catalog: AgentProfileCatalog,
  modelId: string,
): AgentProfileModelSupport | null {
  const model = findModel(catalog, modelId)
  if (!model) return null
  return { efforts: modelEfforts(catalog, model), options: agentProfileOptionChoices(harnessId, [model], catalog.host) }
}

/**
 * Catalog check for a profile's runtime. Each message names the field and the
 * harness, so the authoring agent can correct the call instead of guessing.
 */
export function validateAgentProfileRuntime(
  runtime: AgentProfileRuntime | undefined,
  catalog: AgentProfileCatalog,
  harness: { id: HarnessId; name: string },
): string[] {
  if (!runtime) return []
  const optionKeys = Object.keys(runtime.options ?? {}) as AgentProfileOptionKey[]
  const needsCatalog = !!runtime.model || !!runtime.effort || optionKeys.some(isModelBoundOption)
  if (needsCatalog && catalog.models.length === 0) {
    return [`${harness.name} has no model catalog yet. Open a ${harness.name} session once, or leave runtime out.`]
  }
  const errors: string[] = []
  const model = findModel(catalog, runtime.model)
  if (runtime.model && !model) {
    const ids = catalog.models.map((option) => option.id)
    return [`runtime.model "${runtime.model}" is not in the ${harness.name} catalog. Available: ${ids.slice(0, 30).join(', ')}.`]
  }
  const label = model ? `${harness.name} model "${model.id}"` : harness.name
  if (runtime.effort) {
    const efforts = model
      ? modelEfforts(catalog, model)
      : [...new Set(catalog.models.flatMap((option) => modelEfforts(catalog, option)))]
    if (!efforts.includes(runtime.effort)) {
      errors.push(efforts.length
        ? `runtime.effort "${runtime.effort}" is not supported by ${model ? label : `any ${harness.name} model`} (supported: ${efforts.join(', ')}).`
        : `runtime.effort is not supported by ${label}.`)
    }
  }
  const choices = agentProfileOptionChoices(harness.id, model ? [model] : catalog.models, catalog.host)
  for (const key of optionKeys) {
    const choice = choices[key]
    if (choice === undefined) {
      errors.push(`options.${key} is not a ${harness.name} setting.`)
    } else if (choice === null) {
      errors.push(`options.${key} is not supported by ${label}.`)
    } else if (choice.kind === 'unlisted') {
      errors.push(`${harness.name} has not listed its ${key} values yet. Open a ${harness.name} session once, or leave options.${key} out.`)
    } else {
      const invalid = optionValueError(key, runtime.options![key], choice)
      if (invalid) errors.push(invalid)
    }
  }
  return errors
}

function fallbackEffort(model: CatalogModel | undefined, supported: readonly string[]): string | undefined {
  if (model?.defaultReasoningEffort && supported.includes(model.defaultReasoningEffort)) return model.defaultReasoningEffort
  if (supported.includes('high')) return 'high'
  if (supported.includes('medium')) return 'medium'
  return supported[0]
}

/**
 * What a launch runs with: its explicit values (`launch`), then the row's
 * runtime (`profile`, see {@link providerLaunchRuntime}), then the host's
 * global preference layer (`base`). The model is settled first; inherited
 * effort and options are kept only while that model (and this host) can carry
 * them. A launch model the catalog does not list (a provider's own model)
 * leaves nothing to check the inherited values against.
 */
export function resolveAgentLaunchDefaults(input: {
  harnessId: HarnessId
  catalog: AgentProfileCatalog
  base: AgentLaunchDefaults
  profile?: AgentProfileRuntime | null
  launch?: AgentLaunchDefaults
}): AgentLaunchDefaults {
  const { harnessId, catalog, base, profile } = input
  const launch = input.launch ?? {}
  const appliable = catalog.host?.appliable
  const uncatalogued = catalog.models.length === 0 || (!!launch.model && !findModel(catalog, launch.model))
  const model = uncatalogued
    ? undefined
    : findModel(catalog, launch.model) ?? findModel(catalog, profile?.model) ?? findModel(catalog, base.model)
  const choices = agentProfileOptionChoices(harnessId, model ? [model] : [], catalog.host)
  const options: Record<string, unknown> = {}
  for (const key of HARNESS_PROFILE_OPTIONS[harnessId]) {
    if (launch.options?.[key] !== undefined) {
      options[key] = launch.options[key]
      continue
    }
    const value = profile?.options?.[key] ?? base.options?.[key]
    if (value === undefined || (appliable && !appliable.includes(key))) continue
    // Nothing to check a model-bound value against: it was validated when written.
    const choice = model || !isModelBoundOption(key) ? choices[key] : { kind: 'unlisted' as const }
    if (choice && !optionValueError(key, value, choice)) options[key] = value
  }
  // Not model-bound: the first mode this harness still offers.
  const offeredModes = HARNESS_LAUNCH_OPTIONS[harnessId].permissionModes
  const permissionMode = [launch.permissionMode, profile?.permissionMode, base.permissionMode]
    .find((mode) => mode && offeredModes.includes(mode))
  const result = (modelId: string | undefined, effort: string | undefined): AgentLaunchDefaults => ({
    ...(modelId ? { model: modelId } : {}),
    ...(effort ? { effort } : {}),
    ...(Object.keys(options).length ? { options: options as AgentProfileOptions } : {}),
    ...(permissionMode ? { permissionMode } : {}),
  })
  if (uncatalogued) {
    return result(launch.model ?? profile?.model ?? base.model, launch.effort ?? profile?.effort ?? base.effort)
  }
  const supported = modelEfforts(catalog, model)
  const effort = launch.effort
    ?? [profile?.effort, base.effort].find((value) => value && supported.includes(value))
    ?? fallbackEffort(model, supported)
  return result(model?.id ?? base.model, effort)
}

/**
 * Explicit launch effort / options the launch's catalogued model cannot carry,
 * named by the launch `config` field. Uncatalogued models pass.
 */
export function agentLaunchErrors(
  harness: { id: HarnessId; name: string },
  catalog: AgentProfileCatalog,
  model: string | undefined,
  launch: AgentLaunchDefaults,
): string[] {
  const options = launch.options && Object.keys(launch.options).length ? launch.options : undefined
  if (!model || !findModel(catalog, model) || (!launch.effort && !options)) return []
  return validateAgentProfileRuntime({
    model,
    ...(launch.effort ? { effort: launch.effort } : {}),
    ...(options ? { options } : {}),
  }, catalog, harness).map((message) => message
    .replace(/^runtime\./, 'config.')
    .replace(/^options\.fastMode/, 'config.fastMode')
    .replace(/^options\./, 'config.options.'))
}

type LaunchRuntimeFields = Pick<SessionAgentLaunchConfig, 'model' | 'effort' | 'fastMode' | 'options' | 'permissionMode'>

/** Resolved defaults as launch config fields: Codex Fast keeps its own `fastMode` field. */
export function launchConfigFromDefaults(defaults: AgentLaunchDefaults): LaunchRuntimeFields {
  const { fastMode, ...options } = defaults.options ?? {}
  return {
    ...(defaults.model ? { model: defaults.model } : {}),
    ...(defaults.effort ? { effort: defaults.effort } : {}),
    ...(fastMode !== undefined ? { fastMode } : {}),
    ...(Object.keys(options).length ? { options } : {}),
    ...(defaults.permissionMode ? { permissionMode: defaults.permissionMode } : {}),
  }
}

/** The fields a launch config sets explicitly, as resolver input. */
export function launchDefaultsFromConfig(config: LaunchRuntimeFields | undefined): AgentLaunchDefaults {
  const options = { ...config?.options, ...(typeof config?.fastMode === 'boolean' ? { fastMode: config.fastMode } : {}) }
  return {
    ...(config?.model ? { model: config.model } : {}),
    ...(config?.effort ? { effort: config.effort } : {}),
    ...(Object.keys(options).length ? { options } : {}),
  }
}
