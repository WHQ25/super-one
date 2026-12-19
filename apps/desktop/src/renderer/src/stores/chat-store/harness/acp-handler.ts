import { isAcpProtocolHarness, isAntigravityAcpAgent } from '@superone/shared/acp-brand'
import type {
  AcpAgentConfigCatalog,
  AcpAgentModelCatalog,
  AcpConfigOption,
  AcpResources,
  AcpSessionCatalog,
  ModelOption,
} from '@superone/shared/agent-types'
import { isAcpEffortConfigId, isAcpEffortConfigOption, sortEffortsAscending } from '@superone/shared/effort-labels'
import {
  acpEffortOptionsForModel,
  acpModeCatalog,
  clampAcpEffortForModel,
  isAcpPermissionModeValues,
  overlayAcpModelList,
} from '@superone/shared/harness/acp-mode-catalog'
import { acpAgentDefaultsFor } from '@superone/shared/harness/session-defaults'
import { withoutProjectScopedWorkflows } from '@superone/shared/workflow-commands'
import { projectAntigravityModels } from '@/harness-ui/acp/model-options'
import { prefsFor } from '../helpers/prefs-cache'
import { resolveProvider, type ProviderResolvableSession } from '../helpers/provider-routing'
import { acpHarnessForAgent, applySplitAcpResources, combineAcpResources } from './acp-slots'
import type { ChatStore, PerSessionState } from '../types'

export function sessionUsesAcpHarness(session: ProviderResolvableSession): boolean {
  return isAcpProtocolHarness(resolveProvider(session))
}

export interface ApplyAcpResourcesOptions {
  overwriteModels?: boolean
  agentIds?: string[]
  apiProviderId?: string | null
}

export function applyAcpResources(
  s: ChatStore,
  r: AcpResources,
  opts?: ApplyAcpResourcesOptions,
): Partial<ChatStore> {
  let projectSessions = s.projectSessions
  for (const [projectPath, ps] of Object.entries(s.projectSessions ?? {})) {
    let sessionsChanged = false
    const nextSessions: Record<string, PerSessionState> = { ...ps._sessions }
    for (const [sessionId, session] of Object.entries(ps._sessions ?? {})) {
      const isAcp = isAcpProtocolHarness(session.sessionProvider || session.preferredProvider)
      if (!isAcp || !session.acpAgentId) continue
      if (opts?.agentIds?.length && !opts.agentIds.includes(session.acpAgentId)) continue
      if (opts?.apiProviderId !== undefined && (session.apiProviderId ?? null) !== opts.apiProviderId) continue
      const catalog = getCachedAcpCatalog(r, session.acpAgentId)
      if (!catalog) continue
      const needsModels = (session.acpModels.length === 0 || Boolean(opts?.overwriteModels)) && catalog.models.length > 0
      const needsModes = session.acpModes.length === 0 && catalog.modes.length > 0
      const needsSlash = session.acpSlashCommands.length === 0 && catalog.slashCommands.length > 0
      if (!needsModels && !needsModes && !needsSlash) continue
      sessionsChanged = true
      nextSessions[sessionId] = {
        ...session,
        ...(needsModels
          ? sessionPatchFromAcpCatalog(catalog, {
              projectKey: projectPath,
              preferSelected: session.selectedModel || null,
              preferModeId: session.selectedAcpModeId || null,
              agentId: session.acpAgentId,
            })
          : {
              ...(needsModes
                ? {
                    acpModes: catalog.modes,
                    acpModeConfigId: catalog.modeConfigId,
                    selectedAcpModeId:
                      session.selectedAcpModeId
                      ?? resolveDefaultAcpModeId(catalog, {
                        projectKey: projectPath,
                        preferSelected: session.selectedModel || null,
                        agentId: session.acpAgentId,
                      }),
                    acpModesStatus: 'ready' as const,
                  }
                : {}),
              ...(needsSlash
                ? {
                    acpSlashCommands: catalog.slashCommands,
                    acpSlashCommandsStatus: 'ready' as const,
                  }
                : {}),
            }),
      }
    }
    if (sessionsChanged) {
      if (projectSessions === s.projectSessions) projectSessions = { ...s.projectSessions }
      projectSessions[projectPath] = { ...ps, _sessions: nextSessions }
    }
  }
  return {
    harnessResources: applySplitAcpResources(s.harnessResources, r),
    ...(projectSessions !== s.projectSessions ? { projectSessions } : {}),
  }
}

const FALLBACK_ACP_RESOURCES: AcpResources = {
  agents: [
    { id: 'grok-build', name: 'Grok Build', installed: false, commandPreview: 'grok agent stdio' },
    { id: 'antigravity', name: 'Antigravity', installed: false, commandPreview: 'agy --acp' },
  ],
  selectedAgentId: null,
  modelsByAgentId: {},
  configByAgentId: {},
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

function extractSelectCategory(
  configOptions: AcpConfigOption[] | undefined,
  category: string,
  idFallback: string,
): { configId: string; options: ModelOption[]; selectedId: string | null } | null {
  if (!configOptions?.length) return null
  const selects = configOptions.filter((o) => o.type === 'select')
  const chosen = selects.find((o) => o.category === category)
    ?? selects.find((o) => o.id === idFallback)
  if (!chosen) return null
  const names = new Set<string>()
  const options = flattenSelectOptions(chosen.options).map((opt) => {
    const baseName = opt.name.trim() ? opt.name : opt.value
    const name =
      category === 'model' && names.has(baseName) ? `${baseName} (${opt.value})` : baseName
    names.add(baseName)
    return {
      id: opt.value,
      name,
      description: opt.description,
    }
  })
  if (options.length === 0) return null
  const selected =
    typeof chosen.currentValue === 'string' && options.some((m) => m.id === chosen.currentValue)
      ? chosen.currentValue
      : (options[0]?.id ?? null)
  return { configId: chosen.id, options, selectedId: selected }
}

function extractReasoningEffort(
  configOptions: AcpConfigOption[] | undefined,
): { configId: string; options: ModelOption[]; selectedId: string | null } | null {
  const chosen = configOptions?.find((option) => option.type === 'select' && isAcpEffortConfigOption(option))
  if (!chosen) return null
  const extracted = extractSelectCategory([chosen], chosen.category ?? 'thought_level', chosen.id)
  if (!extracted) return null
  const options = sortEffortsAscending(extracted.options.map((mode) => ({
    value: mode.id,
    label: mode.name,
    mode,
  }))).map((item) => item.mode)
  return { ...extracted, options }
}

function sessionCatalogFromConfig(catalog: AcpAgentConfigCatalog): AcpSessionCatalog {
  const modelFromOptions = extractSelectCategory(catalog.configOptions, 'model', 'model')
  const extras = catalog.extraModels ?? []
  const models = modelFromOptions?.options.length
    ? overlayAcpModelList(modelFromOptions.options, extras)
    : extras
  const selectedModelId =
    (modelFromOptions?.selectedId
      ?? catalog.selectedModelId
      ?? models[0]?.id
      ?? null)
  const effort = extractReasoningEffort(catalog.configOptions)
  const rawMode = extractSelectCategory(catalog.configOptions, 'mode', 'mode')
  const sessionMode = rawMode && !isAcpPermissionModeValues(rawMode.options.map((o) => o.id))
    ? rawMode
    : null
  const mode = effort ?? sessionMode
  const modes = mode?.options.length ? mode.options : (catalog.extraModes ?? [])
  const selectedModeId = mode?.selectedId
    ?? (catalog.selectedModeId && modes.some((m) => m.id === catalog.selectedModeId)
      ? catalog.selectedModeId
      : null)
    ?? modes[0]?.id
    ?? null
  const modeConfigId = mode?.configId
    ?? (modes.length > 0 ? (catalog.modeConfigId ?? null) : null)
  return {
    configOptions: catalog.configOptions,
    models,
    selectedModelId:
      selectedModelId && models.some((m) => m.id === selectedModelId)
        ? selectedModelId
        : (models[0]?.id ?? null),
    modelConfigId: modelFromOptions?.configId ?? catalog.modelConfigId ?? null,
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

function sessionCatalogFromLegacyModels(catalog: AcpAgentModelCatalog): AcpSessionCatalog {
  return {
    configOptions: catalog.configId
      ? [{
          id: catalog.configId,
          name: 'Model',
          category: 'model',
          type: 'select',
          currentValue: catalog.selectedModelId,
          options: catalog.models.map((m) => ({
            value: m.id,
            name: m.name,
            description: m.description || null,
          })),
        }]
      : [],
    models: catalog.models,
    selectedModelId: catalog.selectedModelId,
    modelConfigId: catalog.configId,
    modes: [],
    selectedModeId: null,
    modeConfigId: null,
    slashCommands: [],
    updatedAt: catalog.updatedAt,
  }
}

/** Read-only first paint; config comes from harness_resource_cache (refreshed once per app open). */
export async function connectAcpResources(opts?: { force?: boolean }): Promise<AcpResources> {
  if (!opts?.force) {
    try {
      const startup = await window.app.getStartupData()
      const cached = startup.cached as typeof startup.cached & { acp?: AcpResources | null }
      const concrete = combineAcpResources(
        cached['acp-grok']?.agents?.length ? cached['acp-grok'] : null,
        cached['acp-antigravity']?.agents?.length ? cached['acp-antigravity'] : null,
      )
      const picked = concrete?.agents?.length
        ? concrete
        : (cached.acp?.agents?.length ? cached.acp : null)
      if (picked?.agents?.length) {
        return {
          ...picked,
          modelsByAgentId: picked.modelsByAgentId ?? {},
          configByAgentId: picked.configByAgentId ?? {},
        }
      }
    } catch {
      /* fall through */
    }
  }
  try {
    if (typeof window.app.listAcpAgents === 'function') {
      const listed = await window.app.listAcpAgents()
      if (listed?.agents) return listed
    }
  } catch (err) {
    console.warn('[acp] listAcpAgents failed:', err)
  }
  return FALLBACK_ACP_RESOURCES
}

/** Once-per-launch config probe for installed agents (or a single agentId). */
export async function refreshAcpModels(
  agentId?: string,
  opts?: { force?: boolean; apiProviderId?: string | null },
): Promise<AcpResources | null> {
  try {
    if (typeof window.app.refreshAcpModels !== 'function') return null
    return await window.app.refreshAcpModels(agentId, opts)
  } catch (err) {
    console.warn('[acp] refreshAcpModels failed:', err)
    return null
  }
}

export function getCachedAcpCatalog(
  acp: AcpResources | null | undefined,
  agentId: string | null | undefined,
): AcpSessionCatalog | null {
  if (!acp || !agentId) return null
  const full = acp.configByAgentId?.[agentId]
  if (
    full
    && (
      full.configOptions?.length
      || full.extraModels?.length
      || full.extraModes?.length
      || full.slashCommands?.length
    )
  ) {
    const session = sessionCatalogFromConfig(full)
    if (session.models.length || session.modes.length || session.slashCommands.length) return session
  }
  const legacy = acp.modelsByAgentId?.[agentId]
  if (!legacy?.models?.length) return null
  return sessionCatalogFromLegacyModels(legacy)
}

/** Which catalog entries a session starts on; `projectKey` picks whose preferences apply. */
export interface AcpCatalogDefaultsOptions {
  projectKey: string
  preferSelected?: string | null
  preferModeId?: string | null
  agentId?: string | null
}

export function resolveDefaultAcpModeId(
  session: AcpSessionCatalog,
  opts: AcpCatalogDefaultsOptions,
): string | null {
  return resolveDefaultAcpModelAndMode(session, opts).selectedModeId
}

function resolveDefaultAcpModelAndMode(
  session: AcpSessionCatalog,
  opts: AcpCatalogDefaultsOptions,
): { selectedModel: string; selectedModeId: string | null } {
  const agentId = opts.agentId
  const defaults = acpAgentDefaultsFor(
    prefsFor(opts.projectKey).agentPreference,
    acpHarnessForAgent(isAntigravityAcpAgent(agentId) ? agentId : 'grok-build'),
  )
  const preferred = opts?.preferSelected
  const preferredModel = preferred && session.models.some((m) => m.id === preferred) ? preferred : null

  const preferMode = opts?.preferModeId
  const preferredMode = preferMode && session.modes.some((m) => m.id === preferMode) ? preferMode : null
  const configuredMode = defaults.defaultEffort && session.modes.some((m) => m.id === defaults.defaultEffort)
    ? defaults.defaultEffort
    : null
  const rawSelectedModeId = preferredMode ?? configuredMode ?? session.selectedModeId
  const clampModeForModel = (modelId: string): string | null => {
    if (!isAcpEffortConfigId(session.modeConfigId)) return rawSelectedModeId
    const target = session.models.find((m) => m.id === modelId)
    if (target?.supportsEffort === undefined && target?.supportedEffortLevels === undefined) {
      return rawSelectedModeId
    }
    const modeEfforts = acpModeCatalog({
      modes: session.modes,
      modeConfigId: session.modeConfigId,
      selectedModeId: rawSelectedModeId,
    }).efforts
    return clampAcpEffortForModel(
      acpEffortOptionsForModel(session.models, modelId, modeEfforts),
      (preferMode || null) ?? (defaults.defaultEffort || null) ?? session.selectedModeId,
    )
  }

  if (isAntigravityAcpAgent(agentId)) {
    if (preferredModel) {
      return { selectedModel: preferredModel, selectedModeId: clampModeForModel(preferredModel) }
    }
    if ((defaults.defaultModel || defaults.defaultEffort) && session.models.length > 0) {
      const projected = projectAntigravityModels(
        session.models as ModelOption[],
        defaults.defaultModel || session.selectedModelId || session.models[0]?.id || null,
        defaults.defaultEffort || null,
      )
      const resolvedId = projected.selectedBaseModelId
        ? projected.resolveModelId(projected.selectedBaseModelId, defaults.defaultEffort || null)
        : null
      if (resolvedId && session.models.some((m) => m.id === resolvedId)) {
        return { selectedModel: resolvedId, selectedModeId: clampModeForModel(resolvedId) }
      }
      if (defaults.defaultModel && session.models.some((m) => m.id === defaults.defaultModel)) {
        return {
          selectedModel: defaults.defaultModel,
          selectedModeId: clampModeForModel(defaults.defaultModel),
        }
      }
    }
    const fallbackModel = session.selectedModelId ?? session.models[0]?.id ?? ''
    return {
      selectedModel: fallbackModel,
      selectedModeId: clampModeForModel(fallbackModel),
    }
  }

  const configuredModel = defaults.defaultModel && session.models.some((m) => m.id === defaults.defaultModel)
    ? defaults.defaultModel
    : null
  const selectedModel = preferredModel
    ?? configuredModel
    ?? session.selectedModelId
    ?? session.models[0]?.id
    ?? ''

  return { selectedModel, selectedModeId: clampModeForModel(selectedModel) }
}

export function resolveAcpModeForModelSwitch(
  session: Pick<PerSessionState, 'acpModels' | 'acpModes' | 'acpModeConfigId' | 'selectedAcpModeId'>,
  nextModelId: string,
): { changed: boolean; nextModeId: string | null } {
  if (!isAcpEffortConfigId(session.acpModeConfigId)) {
    return { changed: false, nextModeId: session.selectedAcpModeId }
  }
  const target = session.acpModels.find((m) => m.id === nextModelId)
  if (target?.supportsEffort === undefined && target?.supportedEffortLevels === undefined) {
    return { changed: false, nextModeId: session.selectedAcpModeId }
  }
  const modeEfforts = acpModeCatalog({
    modes: session.acpModes,
    modeConfigId: session.acpModeConfigId,
    selectedModeId: session.selectedAcpModeId,
  }).efforts
  const nextModeId = clampAcpEffortForModel(
    acpEffortOptionsForModel(session.acpModels, nextModelId, modeEfforts),
    session.selectedAcpModeId,
  )
  return { changed: nextModeId !== session.selectedAcpModeId, nextModeId }
}

export function sessionPatchFromAcpCatalog(
  catalog: AcpSessionCatalog | AcpAgentModelCatalog,
  opts: AcpCatalogDefaultsOptions,
): Partial<PerSessionState> {
  const session: AcpSessionCatalog = 'modes' in catalog && 'modelConfigId' in catalog
    ? catalog as AcpSessionCatalog
    : sessionCatalogFromLegacyModels(catalog as AcpAgentModelCatalog)

  const { selectedModel, selectedModeId } = resolveDefaultAcpModelAndMode(session, opts)

  const patch: Partial<PerSessionState> = {
    acpModels: session.models as ModelOption[],
    acpModelConfigId: session.modelConfigId,
    acpModelsStatus: session.models.length > 0 ? 'ready' : 'idle',
    acpModelsError: null,
    selectedModel,
    modelUserChosen: false,
    acpModes: session.modes as ModelOption[],
    acpModeConfigId: session.modeConfigId,
    selectedAcpModeId: selectedModeId,
    acpModesStatus: session.modes.length > 0 ? 'ready' : 'idle',
    acpSlashCommands: session.slashCommands,
    acpSlashCommandsStatus: session.slashCommands.length > 0 ? 'ready' : 'idle',
  }
  return patch
}
