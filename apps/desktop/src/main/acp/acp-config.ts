import type {
  AcpAgentConfigCatalog,
  AcpSessionCatalog,
  ModelOption,
} from '@superone/shared/agent-types'
import { isAcpEffortConfigOption } from '@superone/shared/effort-labels'
import { overlayAcpModelList } from '@superone/shared/harness/acp-mode-catalog'
import { withoutProjectScopedWorkflows } from '@superone/shared/workflow-commands'
import type { SessionConfigOption } from '@agentclientprotocol/sdk'
import {
  type AcpModeConfig,
  type AcpModelConfig,
  type ConfigOptionLike,
  extractModeConfig,
  extractModelsFromAgentModelsField,
  extractReasoningEffortConfig,
  modesFromConfigOptions,
  serializeConfigOptions,
} from '@superone/acp/config-map'
import {
  asEffortLevel,
  asGrokReasoningEffort,
  extractModelsFromXaiSessionConfig,
  extractModesFromXaiSessionConfig,
  sortEffortModesAscending,
} from './acp-xai-config'
import {
  ACP_SESSION_SET_MODEL,
  type AcpAgentCapabilities,
  type AcpSetModelOptions,
  buildSetModelParams,
  readAgentCapabilities,
} from './acp-capabilities'

export {
  type AcpModeConfig,
  type AcpModelConfig,
  type ConfigOptionLike,
  extractModeConfig,
  extractModelsFromAgentModelsField,
  extractReasoningEffortConfig,
  modesFromConfigOptions,
  serializeConfigOptions,
}

export {
  ACP_SESSION_SET_MODEL,
  type AcpAgentCapabilities,
  type AcpSetModelOptions,
  asEffortLevel,
  asGrokReasoningEffort,
  buildSetModelParams,
  extractModelsFromXaiSessionConfig,
  extractModesFromXaiSessionConfig,
  readAgentCapabilities,
  sortEffortModesAscending,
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

function isModeSelect(o: ConfigOptionLike): boolean {
  return o.type === 'select' && (o.category === 'mode' || o.id === 'mode')
}

function isReasoningEffortSelect(o: ConfigOptionLike): boolean {
  return (o.type == null || o.type === 'select') && isAcpEffortConfigOption(o)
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

  const names = new Set<string>()
  const models: ModelOption[] = flattenSelectOptions(chosen.options).map((opt) => {
    const baseName = opt.name.trim() ? opt.name : opt.value
    const name = names.has(baseName) ? `${baseName} (${opt.value})` : baseName
    names.add(baseName)
    return {
      id: opt.value,
      name,
      description: opt.description,
    }
  })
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

export function mergeModelConfig(
  primary: AcpModelConfig,
  ...sources: Array<AcpModelConfig | null | undefined>
): AcpModelConfig {
  let models = primary.models
  for (const source of sources) {
    if (source?.models.length) models = overlayAcpModelList(models, source.models)
  }
  return models === primary.models ? primary : { ...primary, models }
}

export function deriveSessionCatalog(catalog: AcpAgentConfigCatalog): AcpSessionCatalog {
  const fromOptions = extractModelConfig(catalog.configOptions)
  const extras = catalog.extraModels ?? []
  const models = fromOptions?.models.length
    ? overlayAcpModelList(fromOptions.models, extras)
    : extras
  const selectedModelId =
    (fromOptions?.selectedModelId
      ?? catalog.selectedModelId
      ?? models[0]?.id
      ?? null)
  const modelConfigId = fromOptions?.configId ?? catalog.modelConfigId ?? null
  // Grok thought_level wins over a session mode and over legacy extraModes.
  const modesCfg = modesFromConfigOptions(catalog.configOptions)
  // Prefer standard configOptions modes; else Grok-style extraModes (modeConfigId may be null).
  const modes = modesCfg?.modes.length
    ? modesCfg.modes
    : (catalog.extraModes ?? [])
  const selectedModeId = modesCfg?.selectedModeId
    ?? (catalog.selectedModeId && modes.some((m) => m.id === catalog.selectedModeId)
      ? catalog.selectedModeId
      : null)
    ?? modes[0]?.id
    ?? null
  const modeConfigId = modesCfg?.configId
    ?? (modes.length > 0 ? (catalog.modeConfigId ?? null) : null)
  return {
    configOptions: catalog.configOptions,
    models,
    selectedModelId:
      selectedModelId && models.some((m) => m.id === selectedModelId)
        ? selectedModelId
        : (models[0]?.id ?? null),
    modelConfigId,
    modes,
    selectedModeId:
      selectedModeId && modes.some((m) => m.id === selectedModeId)
        ? selectedModeId
        : (modes[0]?.id ?? null),
    modeConfigId,
    slashCommands: withoutProjectScopedWorkflows(catalog.slashCommands ?? []),
    updatedAt: catalog.updatedAt,
  }
}

export function modelCatalogFromSession(session: AcpSessionCatalog): {
  models: ModelOption[]
  selectedModelId: string | null
  configId: string | null
  updatedAt: string
} | null {
  if (!session.models.length) return null
  return {
    models: session.models,
    selectedModelId: session.selectedModelId,
    configId: session.modelConfigId,
    updatedAt: session.updatedAt,
  }
}

/** Modes from session/new: Grok reasoning_effort, else session mode, else x.ai sessionConfig. */
export function extractModesFromNewSessionResult(result: unknown): AcpModeConfig | null {
  if (!result || typeof result !== 'object') return null
  const r = result as Record<string, unknown>
  const fromConfig = modesFromConfigOptions(r.configOptions as SessionConfigOption[] | undefined)
  if (fromConfig) return fromConfig
  return extractModesFromXaiSessionConfig(r._meta)
}

export function coalesceModeConfig(...candidates: Array<AcpModeConfig | null | undefined>): AcpModeConfig | null {
  for (const c of candidates) {
    if (c && c.modes.length > 0) return c
  }
  return null
}

export function extractModelsFromInitializeResult(result: unknown): AcpModelConfig | null {
  if (!result || typeof result !== 'object') return null
  const meta = (result as Record<string, unknown>)._meta
  if (!meta || typeof meta !== 'object') return null
  const modelState = (meta as Record<string, unknown>).modelState
  return extractModelsFromAgentModelsField(modelState)
}

export function extractModelsFromNewSessionResult(result: unknown): AcpModelConfig | null {
  if (!result || typeof result !== 'object') return null
  const r = result as Record<string, unknown>

  const fromConfig = extractModelConfig(r.configOptions as SessionConfigOption[] | undefined)
  const fromModels = extractModelsFromAgentModelsField(r.models)
  const fromXai = extractModelsFromXaiSessionConfig(r._meta)
  if (fromConfig) return mergeModelConfig(fromConfig, fromModels, fromXai)
  return fromModels ?? fromXai
}

/** First non-empty catalog wins the picker; later catalogs fill missing metadata. */
export function coalesceModelConfig(...candidates: Array<AcpModelConfig | null | undefined>): AcpModelConfig | null {
  const present = candidates.filter((c): c is AcpModelConfig => !!c && c.models.length > 0)
  if (present.length === 0) return null
  return mergeModelConfig(present[0]!, ...present.slice(1))
}
