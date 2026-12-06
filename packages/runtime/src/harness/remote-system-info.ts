import type {
  AcpAgentConfigCatalog,
  AcpSessionCatalog,
  AppSettings,
  DeepseekPresetRoster,
  HarnessId,
  HarnessResourcesMap,
  Locale,
  ModelOption,
  OpenCodeResources,
  RemoteActiveProvider,
  RemoteProviderOption,
  RemoteSystemInfo,
  SandboxMode,
  SandboxSupportLevel,
} from '@superone/shared/agent-types'
import { findCodexFastServiceTier } from '@superone/shared/codex-fast-mode'
import { HARNESS_LAUNCH_OPTIONS } from '@superone/shared/launch-options'
import { HARNESS_CAPABILITIES } from '@superone/shared/harness/harness-capabilities'
import { acpAgentDefaultsFor, sessionDefaultsForHarness } from '@superone/shared/harness/session-defaults'
import {
  coerceSandboxModeForHarness,
  harnessSandboxModes,
} from '@superone/shared/harness/harness-sandbox'
import { lookupCatalogContextWindow } from '@superone/shared/platform-registry'
import { acpAgentIdForHarness, isAntigravityAcpAgent } from '@superone/shared/acp-brand'
import { formatEffortOptionLabel, sortEffortsAscending } from '@superone/shared/effort-labels'
import {
  acpEffortOptionsForModel,
  acpModeCatalog,
  clampAcpEffortForModel,
  splitAntigravityModelEffort,
} from '@superone/shared/harness/acp-mode-catalog'
import { deepseekModeCatalog, openCodeAgentCatalog } from './remote-selector-catalog'

type ResourceReader = <H extends HarnessId>(harnessId: H) => HarnessResourcesMap[H] | null

export interface RemoteHarnessSystemInfoDependencies {
  /** The host's defaults; a node without a stored preference leaves slots absent. */
  settings: { agentPreference: AppSettings['agentPreference'] }
  /**
   * `@superone/acp`'s `deriveSessionCatalog`. Injected because that package
   * depends on this one.
   */
  deriveAcpSessionCatalog: (catalog: AcpAgentConfigCatalog) => AcpSessionCatalog
  /** Explicit ACP agent requested by the remote client (e.g. `grok-build` vs `antigravity`). */
  acpAgentId?: string | null
  /**
   * Locale already resolved by main (`settings.locale` or the system fallback).
   * Absent on a node, which has no locale of its own; the client keeps its own.
   */
  currentLocale?: Locale
  getCachedResources: ResourceReader
  fetchClaudeModels: (projectPath: string) => Promise<ModelOption[]>
  listCodexModels?: (projectPath: string) => Promise<ModelOption[]>
  connectOpenCodeResources: (projectPath: string) => Promise<OpenCodeResources>
  codexAccount?: (projectPath: string) => unknown
  activeProvider: (harnessId: 'claude' | 'codex') => RemoteActiveProvider | null
  /** Credentials/accounts the harness can run on, already shaped for the client. */
  providerCatalog?: (harnessId: HarnessId) => {
    providers: RemoteProviderOption[]
    selectedProviderId: string | null
  }
  /** DeepSeek preset roster. Project-level, so it names no live session. */
  deepseekPresets?: () => Promise<DeepseekPresetRoster | null>
  /**
   * Sandbox a new session would start in, already coerced to what this platform
   * can actually provide. Passed in so this module stays free of the electron
   * settings/capability probes behind it.
   */
  defaultSandboxMode?: () => SandboxMode | undefined
  /**
   * Whether this host can sandbox at all. Separate from `defaultSandboxMode`,
   * which coerces to `off` on a platform without one — a client cannot tell
   * "the user chose off" from "this host has no sandbox" out of that alone.
   */
  sandboxSupport?: () => SandboxSupportLevel
  /**
   * models.dev index keyed by bare model id. A remote shell carries no catalog,
   * so each row's context window is resolved here the way the desktop ring does.
   */
  catalogModels?: () => Promise<ReadonlyMap<string, { contextWindow?: number }>>
}

const CODEX_PERMISSION_PRESETS = ['read-only', 'default', 'auto-review', 'full-access'] as const

function present(value: string | null | undefined): string | null {
  return value?.trim() || null
}

function preferredModel(models: ModelOption[], requested?: string | null): ModelOption | undefined {
  return models.find((model) => model.id === requested)
    ?? models.find((model) => model.isDefault)
    ?? models[0]
}

function preferredEffort(
  model: ModelOption | undefined,
  requested?: string | null,
  fallback: 'medium' | 'high' | 'highest' = 'medium',
): string | null {
  const values: string[] = model?.supportedReasoningEfforts?.map((option) => option.value)
    ?? model?.supportedEffortLevels
    ?? []
  if (requested && (values.length === 0 || values.includes(requested))) return requested
  if (model?.defaultReasoningEffort && values.includes(model.defaultReasoningEffort)) {
    return model.defaultReasoningEffort
  }
  if (fallback === 'high') {
    if (values.includes('high')) return 'high'
    if (values.includes('medium')) return 'medium'
    return values[0] ?? null
  }
  if (fallback === 'highest') {
    return values[values.length - 1] ?? null
  }
  return values.includes('medium') ? 'medium' : values[0] ?? null
}

function resolveAntigravityDefaultSelection(
  models: ModelOption[],
  requestedModel: string | null,
  configuredEffort: string | null,
  sessionEffort: string | null,
): { model: ModelOption | undefined; inferredEffort: string | null } {
  if (!requestedModel) return { model: undefined, inferredEffort: null }
  const parsed = splitAntigravityModelEffort(requestedModel)
  const variants = models.filter(
    (candidate) => splitAntigravityModelEffort(candidate.id, candidate.name).baseId === parsed.baseId,
  )
  const targetEffort = (configuredEffort ?? parsed.effort ?? sessionEffort)?.toLowerCase() ?? null
  if (configuredEffort && variants.length > 1 && targetEffort) {
    const effortMatch = variants.find(
      (candidate) => splitAntigravityModelEffort(candidate.id, candidate.name).effort === targetEffort,
    )
    if (effortMatch) return { model: effortMatch, inferredEffort: parsed.effort }
  }
  const exact = models.find((candidate) => candidate.id === requestedModel)
  if (exact) return { model: exact, inferredEffort: null }
  const baseMatch = models.find((candidate) => candidate.id === parsed.baseId)
  if (baseMatch) return { model: baseMatch, inferredEffort: parsed.effort }
  if (variants.length === 0) return { model: undefined, inferredEffort: null }
  const effortMatch = targetEffort
    ? variants.find((candidate) => splitAntigravityModelEffort(candidate.id, candidate.name).effort === targetEffort)
    : undefined
  return { model: effortMatch ?? variants[0], inferredEffort: parsed.effort }
}

function defaultInfo(
  harnessId: HarnessId,
  preferences: AppSettings['agentPreference'],
  models: ModelOption[],
  permissionModes: readonly string[],
  requestedModel?: string | null,
): RemoteSystemInfo {
  const model = preferredModel(models, requestedModel)
  return {
    models,
    slashCommands: [],
    permissionModes: [...permissionModes],
    defaults: {
      model: model?.id ?? null,
      effort: preferredEffort(model),
      permissionMode: sessionDefaultsForHarness(preferences, harnessId).permissionMode,
    },
  }
}

function withCatalogContextWindow(
  model: ModelOption,
  catalog: ReadonlyMap<string, { contextWindow?: number }>,
): ModelOption {
  const contextWindow = lookupCatalogContextWindow([model.id, model.resolvedModel], catalog)
  return contextWindow ? { ...model, contextWindow } : model
}

/**
 * A remote shell has no settings store of its own, so the brand hue, locale and
 * sandbox capability of this host travel with the harness catalog rather than as
 * a second round trip. They are appended once, around the per-harness switch, so
 * no branch can forget them.
 */
export async function buildRemoteHarnessSystemInfo(
  projectPath: string,
  harnessId: HarnessId,
  deps: RemoteHarnessSystemInfoDependencies,
): Promise<RemoteSystemInfo> {
  const info = await harnessSystemInfo(projectPath, harnessId, deps)
  // Cursor's window is its own `context` param and never comes from models.dev.
  const catalog = harnessId === 'cursor' ? null : await deps.catalogModels?.()
  return {
    ...info,
    realtimeVoice: { protocol: 1, supported: HARNESS_CAPABILITIES[harnessId]?.supportsRealtimeVoice === true },
    ...(catalog && info.models ? { models: info.models.map((model) => withCatalogContextWindow(model, catalog)) } : {}),
    brandHue: deps.settings.agentPreference[harnessId]?.brandHue ?? null,
    ...(deps.currentLocale ? { locale: deps.currentLocale } : {}),
    sandboxSupport: deps.sandboxSupport?.() ?? 'always',
  }
}

async function harnessSystemInfo(
  projectPath: string,
  harnessId: HarnessId,
  deps: RemoteHarnessSystemInfoDependencies,
): Promise<RemoteSystemInfo> {
  const preferences = deps.settings.agentPreference

  switch (harnessId) {
    case 'claude': {
      const cached = deps.getCachedResources('claude')
      const models = cached?.models?.length
        ? cached.models
        : await deps.fetchClaudeModels(projectPath)
      const model = preferredModel(models, preferences.claude.defaultModel)
      return {
        models,
        userSlashCommands: (cached?.slashCommands ?? []).filter((command) => !command.terminalBound),
        account: cached?.account ?? null,
        permissionModes: [...HARNESS_LAUNCH_OPTIONS.claude.permissionModes],
        sandboxModes: harnessSandboxModes('claude'),
        activeProvider: deps.activeProvider('claude'),
        ...deps.providerCatalog?.('claude'),
        defaults: {
          model: model?.id ?? present(preferences.claude.defaultModel) ?? null,
          effort: preferredEffort(model, preferences.claude.defaultEffort, 'high'),
          permissionMode: sessionDefaultsForHarness(preferences, 'claude').permissionMode,
          sandboxMode: deps.defaultSandboxMode?.() ?? null,
        },
      }
    }
    case 'codex': {
      const cached = deps.getCachedResources('codex')
      const models = deps.listCodexModels
        ? await deps.listCodexModels(projectPath)
        : cached?.models ?? []
      const model = preferredModel(models, preferences.codex.defaultModel)
      const permissionPreset = present(preferences.codex.defaultPermissionPreset)
      const effort = preferredEffort(model, preferences.codex.defaultReasoningEffort, 'highest')
      return {
        models,
        slashCommands: [
          { name: 'reset', description: 'Reset Codex thread', argumentHint: '', isSkill: false },
          { name: 'review', description: 'Review code changes', argumentHint: '', isSkill: false },
          { name: 'compact', description: 'Compact thread context', argumentHint: '', isSkill: false },
          ...(cached?.prompts ?? []),
        ],
        account: deps.codexAccount?.(projectPath) ?? null,
        permissionModes: [...HARNESS_LAUNCH_OPTIONS.codex.permissionModes],
        permissionPresets: [...CODEX_PERMISSION_PRESETS],
        activeProvider: deps.activeProvider('codex'),
        ...deps.providerCatalog?.('codex'),
        defaults: {
          model: model?.id ?? present(preferences.codex.defaultModel) ?? null,
          effort,
          permissionMode: sessionDefaultsForHarness(preferences, 'codex').permissionMode,
          // Same conjunction the desktop's own launch profiles use: the
          // preference only means anything on a model that offers the tier.
          fastMode: preferences.codex.defaultFastMode && !!findCodexFastServiceTier(model),
          reasoningEffort: effort,
          permissionPreset,
        },
      }
    }
    case 'acp-grok':
    case 'acp-antigravity': {
      const cached = deps.getCachedResources(harnessId)
      const acpAgentId = present(deps.acpAgentId) ?? acpAgentIdForHarness(harnessId)
      const catalog = cached?.configByAgentId?.[acpAgentId]
      const sessionCatalog = catalog ? deps.deriveAcpSessionCatalog(catalog) : null
      const models = sessionCatalog?.models ?? []
      const isAntigravity = harnessId === 'acp-antigravity' || isAntigravityAcpAgent(acpAgentId)
      const acpDefaults = acpAgentDefaultsFor(preferences, harnessId)
      const configuredModel = present(acpDefaults.defaultModel)
      const configuredEffort = present(acpDefaults.defaultEffort)
      const antigravitySelection = isAntigravity
        ? resolveAntigravityDefaultSelection(
            models,
            configuredModel ?? present(sessionCatalog?.selectedModelId),
            configuredEffort,
            present(sessionCatalog?.selectedModeId),
          )
        : { model: undefined, inferredEffort: null }
      const model = antigravitySelection.model
        ?? (configuredModel ? models.find((candidate) => candidate.id === configuredModel) : undefined)
        ?? preferredModel(models, sessionCatalog?.selectedModelId)
      // Grok effort is extraModes or config id `reasoning_effort`. A real
      // session mode (`mode`) stays out of the effort slider, and Antigravity's
      // modes are already driven by permissionModes.
      const { efforts: modeEfforts, modes, selectedModeId } = acpModeCatalog(sessionCatalog && {
        modes: sessionCatalog.modes,
        modeConfigId: sessionCatalog.modeConfigId,
        selectedModeId: sessionCatalog.selectedModeId,
      })
      const effortsByValue = new Map(modeEfforts.map((opt) => [opt.value, opt]))
      for (const candidate of models) {
        for (const level of candidate.supportedEffortLevels ?? []) {
          if (!effortsByValue.has(level)) {
            effortsByValue.set(level, { value: level, label: formatEffortOptionLabel(level) })
          }
        }
      }
      const efforts = sortEffortsAscending([...effortsByValue.values()])
      const selectedEffort = configuredEffort ?? antigravitySelection.inferredEffort ?? present(sessionCatalog?.selectedModeId)
      const defaultModelEfforts = acpEffortOptionsForModel(models, model?.id ?? null, efforts)
      const permissionModes = [...HARNESS_LAUNCH_OPTIONS[harnessId].permissionModes]
      const configuredPermissionMode = sessionDefaultsForHarness(preferences, harnessId, acpAgentId).permissionMode
      const defaultPermissionMode = permissionModes.includes(configuredPermissionMode)
        ? configuredPermissionMode
        : permissionModes[0] ?? 'default'
      return {
        models,
        efforts,
        ...(!isAntigravity && modes.length ? { modes, selectedModeId, modeLabel: 'Mode' } : {}),
        slashCommands: sessionCatalog?.slashCommands ?? [],
        permissionModes,
        acpAgentId,
        defaults: {
          model: model?.id ?? null,
          effort: clampAcpEffortForModel(defaultModelEfforts, selectedEffort),
          permissionMode: defaultPermissionMode,
        },
      }
    }
    case 'opencode': {
      const resources = await deps.connectOpenCodeResources(projectPath)
      return {
        ...defaultInfo(
          'opencode',
          preferences,
          resources.models,
          HARNESS_LAUNCH_OPTIONS.opencode.permissionModes,
        ),
        ...openCodeAgentCatalog(resources),
        slashCommands: resources.commands ?? [],
      }
    }
    case 'cursor': {
      const cached = deps.getCachedResources('cursor')
      const disabled = new Set(cached?.disabledModelIds ?? [])
      const info = defaultInfo(
        'cursor',
        preferences,
        (cached?.models ?? []).filter((model) => !disabled.has(model.id)),
        HARNESS_LAUNCH_OPTIONS.cursor.permissionModes,
      )
      // Cursor drives a real sandbox toggle, so it needs the same two facts
      // Claude gets. It has no `auto`, hence the coercion.
      const sandboxMode = deps.defaultSandboxMode?.()
      return {
        ...info,
        sandboxModes: harnessSandboxModes('cursor'),
        defaults: {
          ...info.defaults,
          sandboxMode: sandboxMode ? coerceSandboxModeForHarness('cursor', sandboxMode) : null,
        },
        account: cached?.user ?? null,
      }
    }
    case 'dsh': {
      const info = defaultInfo(
        'dsh',
        preferences,
        deps.getCachedResources('dsh')?.models ?? [],
        HARNESS_LAUNCH_OPTIONS.dsh.permissionModes,
      )
      const { modes, selectedModeId, modesLocked } = deepseekModeCatalog(
        (await deps.deepseekPresets?.()) ?? null,
      )
      if (modes.length === 0) return info
      return {
        ...info,
        modes,
        selectedModeId,
        modeLabel: 'Preset',
        ...(modesLocked ? { modesLocked } : {}),
      }
    }
    default: {
      const exhaustive: never = harnessId
      return exhaustive
    }
  }
}
