import type {
  AcpAgentConfigCatalog,
  AcpConfigOption,
  AcpConfigSelectValue,
  AcpSessionCatalog,
  ModelOption,
} from '@superone/shared/agent-types'
import { isAcpEffortConfigOption, sortEffortsAscending } from '@superone/shared/effort-labels'
import { isAcpPermissionModeValues, overlayAcpModelList } from '@superone/shared/harness/acp-mode-catalog'
import type { SessionConfigOption } from '@agentclientprotocol/sdk'

export interface AcpModelConfig {
  /** ACP configId for session/set_config_option; null when agent uses non-standard model API. */
  configId: string | null
  models: ModelOption[]
  selectedModelId: string | null
}

/** Loose config option shape (SDK SessionConfigOption or cached AcpConfigOption). */
export type ConfigOptionLike = {
  id?: string
  name?: string
  description?: string | null
  category?: string | null
  type?: string
  currentValue?: string | boolean | null
  options?: unknown
}

type SelectOptionLike = {
  value?: string
  name?: string
  description?: string | null
  options?: SelectOptionLike[]
}

function flattenSelectOptions(options: unknown): Array<{ value: string; name: string; description: string }> {
  if (!Array.isArray(options)) return []
  const out: Array<{ value: string; name: string; description: string }> = []
  for (const item of options as SelectOptionLike[]) {
    if (typeof item?.value === 'string' && typeof item?.name === 'string') {
      out.push({
        value: item.value,
        name: item.name,
        description: typeof item.description === 'string' ? item.description : '',
      })
      continue
    }
    if (Array.isArray(item?.options)) {
      for (const nested of item.options) {
        if (typeof nested?.value === 'string' && typeof nested?.name === 'string') {
          out.push({
            value: nested.value,
            name: nested.name,
            description: typeof nested.description === 'string' ? nested.description : '',
          })
        }
      }
    }
  }
  return out
}

export interface AcpModeConfig {
  /**
   * ACP configId for session/set_config_option.
   * `reasoning_effort` is Grok thought_level (effort slider, session/set_config_option).
   * null when modes come from Grok x.ai/sessionConfig (effort via session/set_model + _meta.reasoningEffort).
   * `mode` is a real session mode (OpenCode), not reasoning effort.
   */
  configId: string | null
  modes: ModelOption[]
  selectedModeId: string | null
}

function isModeSelect(o: ConfigOptionLike): boolean {
  return o.type === 'select' && (o.category === 'mode' || o.id === 'mode')
}

function isReasoningEffortSelect(o: ConfigOptionLike): boolean {
  return (o.type == null || o.type === 'select') && isAcpEffortConfigOption(o)
}

function sortEffortModeOptions(modes: ModelOption[]): ModelOption[] {
  return sortEffortsAscending(modes.map((mode) => ({
    value: mode.id,
    label: mode.name,
    mode,
  }))).map((item) => item.mode)
}

function serializeSelectValues(options: unknown): AcpConfigSelectValue[] | undefined {
  if (!Array.isArray(options)) return undefined
  const out: AcpConfigSelectValue[] = []
  for (const item of options as SelectOptionLike[]) {
    if (typeof item?.value === 'string' && typeof item?.name === 'string') {
      out.push({
        value: item.value,
        name: item.name,
        description: typeof item.description === 'string' ? item.description : null,
      })
      continue
    }
    if (Array.isArray(item?.options)) {
      const nested = serializeSelectValues(item.options)
      if (nested?.length) {
        out.push({
          name: typeof item?.name === 'string' ? item.name : undefined,
          options: nested,
        })
      }
    }
  }
  return out.length ? out : undefined
}

/** Strip SDK-only fields so configOptions can live in harness_resource_cache JSON. */
export function serializeConfigOptions(
  configOptions: Array<ConfigOptionLike | SessionConfigOption> | null | undefined,
): AcpConfigOption[] {
  if (!configOptions?.length) return []
  const out: AcpConfigOption[] = []
  for (const o of configOptions) {
    if (!o || typeof o !== 'object') continue
    const id = typeof o.id === 'string' ? o.id : null
    const name = typeof o.name === 'string' ? o.name : id
    if (!id || !name) continue
    const type = typeof o.type === 'string' ? o.type : 'select'
    const entry: AcpConfigOption = {
      id,
      name,
      type,
      description: typeof o.description === 'string' ? o.description : null,
      category: typeof o.category === 'string' ? o.category : null,
      currentValue:
        typeof o.currentValue === 'string' || typeof o.currentValue === 'boolean'
          ? o.currentValue
          : null,
    }
    if (type === 'select') {
      entry.options = serializeSelectValues((o as ConfigOptionLike).options)
    }
    out.push(entry)
  }
  return out
}

/** Prefer category "model", else option id "model", else first select that is neither a session mode nor reasoning effort. */
export function extractModelConfig(
  configOptions: Array<ConfigOptionLike | SessionConfigOption> | null | undefined,
): AcpModelConfig | null {
  if (!configOptions?.length) return null

  const selects = configOptions.filter((o) => o.type === 'select')
  if (selects.length === 0) return null

  const byCategory = selects.find((o) => o.category === 'model')
  const byId = selects.find((o) => o.id === 'model')
  const fallback = selects.find((o) => !isModeSelect(o) && !isReasoningEffortSelect(o))
  const chosen = byCategory ?? byId ?? fallback
  if (!chosen || chosen.type !== 'select' || typeof chosen.id !== 'string') return null

  const models: ModelOption[] = flattenSelectOptions(chosen.options).map((opt) => ({
    id: opt.value,
    name: opt.name,
    description: opt.description,
  }))
  if (models.length === 0) return null

  const selected =
    typeof chosen.currentValue === 'string' && models.some((m) => m.id === chosen.currentValue)
      ? chosen.currentValue
      : (models[0]?.id ?? null)

  return {
    configId: chosen.id,
    models,
    selectedModelId: selected,
  }
}

function selectToModeConfig(
  chosen: ConfigOptionLike,
  opts?: { sortEffort?: boolean },
): AcpModeConfig | null {
  if ((chosen.type != null && chosen.type !== 'select') || typeof chosen.id !== 'string') return null
  const modes: ModelOption[] = flattenSelectOptions(chosen.options).map((opt) => ({
    id: opt.value,
    name: opt.name,
    description: opt.description,
  }))
  if (modes.length === 0) return null
  const ordered = opts?.sortEffort ? sortEffortModeOptions(modes) : modes
  const selected =
    typeof chosen.currentValue === 'string' && ordered.some((m) => m.id === chosen.currentValue)
      ? chosen.currentValue
      : opts?.sortEffort &&
          (chosen.currentValue === 'xhigh' || chosen.currentValue === 'max') &&
          ordered.some((m) => m.id === 'high')
        ? 'high'
        : (ordered[0]?.id ?? null)
  return {
    configId: chosen.id,
    modes: ordered,
    selectedModeId: selected,
  }
}

/**
 * Grok reasoning effort: config id `reasoning_effort`, category `thought_level`.
 * Values stay on the model-selector slider and change via session/set_config_option.
 */
export function extractReasoningEffortConfig(
  configOptions: Array<ConfigOptionLike | SessionConfigOption> | null | undefined,
): AcpModeConfig | null {
  if (!configOptions?.length) return null
  const chosen = configOptions.find((o) => isReasoningEffortSelect(o))
  if (!chosen) return null
  return selectToModeConfig(chosen, { sortEffort: true })
}

export function extractModeConfig(
  configOptions: Array<ConfigOptionLike | SessionConfigOption> | null | undefined,
): AcpModeConfig | null {
  if (!configOptions?.length) return null

  const selects = configOptions.filter((o) => o.type === 'select')
  const chosen = selects.find((o) => o.category === 'mode')
    ?? selects.find((o) => o.id === 'mode')
  if (!chosen) return null
  const parsed = selectToModeConfig(chosen)
  if (!parsed || isAcpPermissionModeValues(parsed.modes.map((m) => m.id))) return null
  return parsed
}

/** Grok reasoning effort when present, otherwise a real session-mode select. */
export function modesFromConfigOptions(
  configOptions: Array<ConfigOptionLike | SessionConfigOption> | null | undefined,
): AcpModeConfig | null {
  return extractReasoningEffortConfig(configOptions) ?? extractModeConfig(configOptions)
}

/** Grok / some agents: initialize or session/new `_meta.modelState` / top-level `models`. */
export function extractModelsFromAgentModelsField(raw: unknown): AcpModelConfig | null {
  if (!raw || typeof raw !== 'object') return null
  const obj = raw as Record<string, unknown>
  const available = obj.availableModels
  if (!Array.isArray(available) || available.length === 0) return null

  const models: ModelOption[] = []
  for (const item of available) {
    if (!item || typeof item !== 'object') continue
    const m = item as Record<string, unknown>
    const id = typeof m.modelId === 'string' ? m.modelId : typeof m.id === 'string' ? m.id : null
    const name = typeof m.name === 'string' ? m.name : id
    if (!id || !name) continue
    // Grok stamps window on model meta as totalContextTokens; also accept common aliases.
    const meta = (m._meta && typeof m._meta === 'object' && !Array.isArray(m._meta)
      ? m._meta
      : m.meta && typeof m.meta === 'object' && !Array.isArray(m.meta)
        ? m.meta
        : null) as Record<string, unknown> | null
    const rawCw =
      (typeof m.contextWindow === 'number' ? m.contextWindow : undefined)
      ?? (meta && typeof meta.totalContextTokens === 'number' ? meta.totalContextTokens : undefined)
      ?? (meta && typeof meta.context_window === 'number' ? meta.context_window : undefined)
      ?? (meta && typeof meta.contextWindow === 'number' ? meta.contextWindow : undefined)
    const contextWindow = typeof rawCw === 'number' && Number.isFinite(rawCw) && rawCw > 0 ? rawCw : undefined
    const listedWindows = parseContextWindows(meta?.contextWindows ?? m.contextWindows)
    const effortLevels = parseModelEffortLevels(m, meta)
    models.push({
      id,
      name,
      description: typeof m.description === 'string' ? m.description : '',
      ...(contextWindow != null ? { contextWindow } : {}),
      ...(listedWindows ? { contextWindows: listedWindows } : {}),
      ...(effortLevels ? { supportsEffort: true, supportedEffortLevels: effortLevels } : {}),
    })
  }
  if (models.length === 0) return null

  const current =
    typeof obj.currentModelId === 'string' && models.some((m) => m.id === obj.currentModelId)
      ? obj.currentModelId
      : (models[0]?.id ?? null)

  return { configId: null, models, selectedModelId: current }
}

function parseContextWindows(raw: unknown): number[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const windows = raw.filter((item): item is number => typeof item === 'number' && Number.isFinite(item) && item > 0)
  return windows.length > 0 ? windows : undefined
}

const ACP_EFFORT_LEVELS = new Set(['low', 'medium', 'high', 'xhigh', 'max'])

function parseModelEffortLevels(
  model: Record<string, unknown>,
  meta: Record<string, unknown> | null,
): ModelOption['supportedEffortLevels'] {
  const raw = model.reasoningEfforts
    ?? model.reasoning_efforts
    ?? meta?.reasoningEfforts
    ?? meta?.reasoning_efforts
  if (!Array.isArray(raw)) return undefined
  const out: NonNullable<ModelOption['supportedEffortLevels']> = []
  for (const item of raw) {
    const value = typeof item === 'string'
      ? item
      : (item && typeof item === 'object' && !Array.isArray(item)
        ? (item as { value?: unknown }).value
        : null)
    if (typeof value !== 'string') continue
    const key = value.trim().toLowerCase()
    if (ACP_EFFORT_LEVELS.has(key)) out.push(key as NonNullable<ModelOption['supportedEffortLevels']>[number])
  }
  return out.length > 0 ? out : undefined
}


export function modelsFromSessionResult(result: unknown): AcpModelConfig | null {
  if (!result || typeof result !== 'object') return null
  const raw = result as Record<string, unknown>
  const options = extractModelConfig(raw.configOptions as ConfigOptionLike[] | undefined)
  const legacy = extractModelsFromAgentModelsField(raw.models ?? raw.modelState)
  if (!options) return legacy
  return {
    ...options,
    models: legacy?.models.length ? overlayAcpModelList(options.models, legacy.models) : options.models,
  }
}
