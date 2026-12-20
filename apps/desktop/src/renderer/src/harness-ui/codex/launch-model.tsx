import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Zap } from 'lucide-react'
import type { ModelOption } from '@superone/shared/agent-types'
import {
  codexModelSwitchSpeedPatch,
  codexSelectedServiceTier,
  codexServiceTierFromSpeedParam,
  codexSpeedOptionParam,
  codexSpeedSelectionPatch,
  findCodexFastServiceTier,
} from '@superone/shared/codex-fast-mode'
import { IconButton } from '@superone/ui/components/ui/icon-button'
import { cn } from '@superone/ui/lib/utils'
import { useChatStore } from '@/stores/chat'
import { formatCodexModelName, formatReasoningEffortLabel } from '@/components/chat/chat-input-utils'
import {
  GroupedModelEffortSelector,
  type SelectorEffortOption,
  type SelectorModelOption,
} from '@/components/chat/model-selector/GroupedModelEffortSelector'
import { pickLaunchRefresh } from '../catalog-refresh'
import {
  effortLabel,
  liveOrProfile,
  useLaunchProviders,
  useProfileCatalog,
  type LaunchModelProps,
} from '../launch-model'
import { toSelectorModels } from '../selector-models'

const NO_MODELS: ModelOption[] = []

export function codexModelsToSelectorOptions(models: ModelOption[]): SelectorModelOption[] {
  return toSelectorModels(models, (model) => formatCodexModelName(model.name, model.id))
}

/** Keep the current effort when the model offers it, else the model's default, else its highest. */
function codexEffortFor(model: ModelOption | undefined, current: string | null | undefined): string | undefined {
  const efforts = model?.supportedReasoningEfforts?.flatMap(({ value }) => value === 'persistent' ? [] : [value]) ?? []
  if (current && efforts.some((value) => value === current)) return current
  if (model?.defaultReasoningEffort && efforts.some((value) => value === model.defaultReasoningEffort)) return model.defaultReasoningEffort
  return efforts[efforts.length - 1]
}

/** Codex lists models per API key, so a local launch asks app-server for the selected key's catalog. */
function useCodexLaunchCatalog(enabled: boolean, apiProviderId: string | null) {
  const activeProject = useChatStore((s) => s.activeProject)
  const canLoad = enabled && !!activeProject && typeof window.app?.codexListModels === 'function'
  const [models, setModels] = useState<ModelOption[]>(NO_MODELS)
  const [loading, setLoading] = useState(canLoad)
  const requestId = useRef(0)

  // A new key or project starts a load (or clears the list) in the same render.
  const [inputs, setInputs] = useState({ enabled, activeProject, apiProviderId })
  if (inputs.enabled !== enabled || inputs.activeProject !== activeProject || inputs.apiProviderId !== apiProviderId) {
    setInputs({ enabled, activeProject, apiProviderId })
    if (canLoad) setLoading(true)
    else setModels(NO_MODELS)
  }

  const fetchModels = useCallback((force: boolean) => {
    const listModels = window.app?.codexListModels
    if (!enabled || !activeProject || typeof listModels !== 'function') return
    const id = ++requestId.current
    const isLatest = () => id === requestId.current
    void (async () => listModels(activeProject, apiProviderId, force))()
      .then(
        (next) => { if (isLatest()) setModels(Array.isArray(next) ? next : NO_MODELS) },
        () => { if (isLatest()) setModels(NO_MODELS) },
      )
      .finally(() => { if (isLatest()) setLoading(false) })
  }, [enabled, activeProject, apiProviderId])

  useEffect(() => { fetchModels(false) }, [fetchModels])
  const refresh = () => {
    if (!canLoad) {
      setModels(NO_MODELS)
      return
    }
    setLoading(true)
    fetchModels(true)
  }
  return { models, loading, refresh: enabled ? refresh : undefined }
}

export function CodexLaunchModel({
  profile,
  catalog,
  apiProviderId,
  model,
  effort,
  offerFastMode,
  fastMode,
  serviceTier,
  hideApiProvider,
  optionParams,
  onOptionParamChange,
  onRefreshModels,
  modelsLoading,
  onChange,
}: LaunchModelProps) {
  const { t } = useTranslation()
  const profileOnly = catalog === 'profile'
  const { selector } = useLaunchProviders({
    harnessId: 'codex',
    profile,
    profileOnly,
    apiProviderId,
    hideApiProvider,
    onChange,
  })
  const live = useCodexLaunchCatalog(!profileOnly, selector.selectedProviderId)
  const refresh = pickLaunchRefresh(
    profileOnly,
    { onRefreshModels: live.refresh, modelsLoading: live.loading },
    { onRefreshModels, modelsLoading },
  )
  const emitChange = useEffectEvent(onChange)

  // When the catalog for the selected key arrives, keep the pick valid.
  useEffect(() => {
    if (live.models.length === 0 || (model && live.models.some((entry) => entry.id === model))) return
    const next = live.models.find((entry) => entry.isDefault) ?? live.models[0]!
    const nextEffort = codexEffortFor(next, effort)
    const currentTier = codexSelectedServiceTier(
      profile?.models.find((entry) => entry.id === model),
      { fastMode, serviceTier },
    )
    emitChange({
      model: next.id,
      ...(nextEffort ? { effort: nextEffort } : {}),
      ...(offerFastMode ? codexModelSwitchSpeedPatch(next, currentTier) : {}),
    })
  }, [live.models, model, effort, fastMode, serviceTier, offerFastMode, profile?.models])

  const profileCatalog = useProfileCatalog(profile)
  const catalogModels = liveOrProfile(live.models, profileCatalog)
  const models = useMemo(() => codexModelsToSelectorOptions(catalogModels), [catalogModels])
  const selected = catalogModels.find((entry) => entry.id === model)
  const effortOptions = useMemo<SelectorEffortOption[]>(() => {
    const efforts = selected?.supportedReasoningEfforts ?? []
    if (efforts.length > 0) {
      return efforts.filter((entry) => entry.value !== 'persistent').map((entry) => ({
        value: entry.value,
        label: formatReasoningEffortLabel(entry.value),
        ...(entry.description ? { description: entry.description } : {}),
      }))
    }
    return (profile?.efforts ?? []).filter((value) => value !== 'persistent').map((value) => ({ value, label: formatReasoningEffortLabel(value) }))
  }, [selected, profile?.efforts])

  // The live catalog wins over the profile's copy. Fast-only models keep the bolt;
  // a catalog with another tier (Ultrafast) chooses speed inside the model menu.
  const speedModel = (id: string | null | undefined) =>
    live.models.find((entry) => entry.id === id) ?? profileCatalog.find((entry) => entry.id === id)
  const currentTier = codexSelectedServiceTier(speedModel(model), { fastMode, serviceTier })
  const speedParam = offerFastMode && !profileOnly ? codexSpeedOptionParam(speedModel(model), currentTier) : null
  const showFast = speedParam?.kind === 'toggle'
  const optionRows = [
    ...(speedParam?.kind === 'choice' ? [speedParam] : []),
    ...(optionParams ?? []),
  ]

  return (
    <>
      {/* Fast mode rides in front of the model label as a toggleable glyph, mirroring the
          lightning bolt the chat-input model trigger shows when the Fast tier is on. */}
      {showFast && (
        <IconButton
          size="sm"
          tooltip={t('settings.preferences.fastMode.label')}
          aria-pressed={currentTier != null}
          onClick={() => onChange(codexSpeedSelectionPatch(currentTier ? null : findCodexFastServiceTier(speedModel(model))?.id ?? null))}
        >
          {/* On/off reads as filled-vs-outline in the model label's own color — the same
              contrast the chat-input trigger uses for its Fast bolt. */}
          <Zap className={cn(currentTier != null && 'fill-current')} />
        </IconButton>
      )}
      <GroupedModelEffortSelector
        models={models}
        selectedModelId={model ?? null}
        selectedModelLabel={model ? formatCodexModelName(selected?.name, model) : null}
        onSelectModel={(id) => {
          const next = speedModel(id)
          const nextEffort = codexEffortFor(catalogModels.find((entry) => entry.id === id), effort)
          onChange({
            model: id,
            ...(nextEffort ? { effort: nextEffort } : {}),
            ...(offerFastMode ? codexModelSwitchSpeedPatch(next, currentTier) : {}),
          })
        }}
        shouldCloseAfterModelSelect={(id) => {
          const regularCount = (catalogModels.find((entry) => entry.id === id)?.supportedReasoningEfforts ?? [])
            .filter((option) => option.value !== 'persistent').length
          return regularCount <= 1 && codexSpeedOptionParam(speedModel(id), null)?.kind !== 'choice'
        }}
        effortOptions={effortOptions}
        codexUltraTrack
        selectedEffort={effort ?? null}
        selectedEffortLabel={effortLabel(effortOptions, effort, formatReasoningEffortLabel)}
        effortLabelClassName={effort === 'ultra' ? 'codex-ultra-text' : undefined}
        onSelectEffort={(value) => onChange({ effort: value })}
        {...selector}
        optionParams={optionRows}
        onOptionParamChange={(id, value) => {
          const tier = codexServiceTierFromSpeedParam(speedModel(model), id, value)
          if (tier !== undefined) onChange(codexSpeedSelectionPatch(tier))
          else onOptionParamChange?.(id, value)
        }}
        onRefreshModels={refresh.onRefreshModels}
        modelsLoading={refresh.modelsLoading}
      />
    </>
  )
}
