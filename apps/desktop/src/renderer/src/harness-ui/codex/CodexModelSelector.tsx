import { useEffect, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import type { CodexReasoningEffort } from '@superone/shared/agent-types'
import { codexServiceTierFromSpeedParam, codexSpeedOptionParam } from '@superone/shared/codex-fast-mode'
import { useActiveSession, useChatStore, useScopedSessionActions } from '@/stores/chat'
import { formatCodexModelName, formatReasoningEffortLabel } from '@/components/chat/chat-input-utils'
import { CodexModeSelector } from './CodexModeSelector'
import {
  GroupedModelEffortSelector,
  type SelectorCatalogParam,
  type SelectorEffortOption,
  type SelectorModelOption,
} from '@/components/chat/model-selector/GroupedModelEffortSelector'
import { useSelectorProviders } from '@/components/chat/model-selector/useSelectorProviders'
import { currentCodexReasoningEffort } from '@/stores/chat-store/helpers/codex-helpers'

interface Props {
  onCloseAutoFocus?: (e: Event) => void
}

export function CodexModelSelector({ onCloseAutoFocus }: Props) {
  const { t } = useTranslation()
  const selectedCodexModel = useActiveSession((s) => s.selectedCodexModel)
  const selectedCodexReasoningEffort = useActiveSession((s) => s.selectedCodexReasoningEffort)
  const selectedCodexServiceTier = useActiveSession((s) => s.selectedCodexServiceTier)
  const codexModels = useActiveSession((s) => s.codexModels)
  const codexModelsLoading = useActiveSession((s) => s.codexModelsLoading)
  const { setSelectedCodexModel, setSelectedCodexReasoningEffort, setSelectedCodexServiceTier } = useScopedSessionActions()
  const refreshCodexModels = useChatStore((s) => s.refreshCodexModels)
  const providerProps = useSelectorProviders('codex')

  useEffect(() => { void refreshCodexModels() }, [refreshCodexModels])

  const selectedCodexModelOption = codexModels.find((m) => m.id === selectedCodexModel)
  const currentCodexModelName = selectedCodexModelOption
    ? formatCodexModelName(selectedCodexModelOption.name, selectedCodexModelOption.id)
    : selectedCodexModel
      ? formatCodexModelName(undefined, selectedCodexModel)
      : null
  const shownCodexReasoningEffort = currentCodexReasoningEffort(selectedCodexModelOption, selectedCodexReasoningEffort)

  const models = useMemo<SelectorModelOption[]>(
    () => codexModels.map((m) => ({ id: m.id, name: formatCodexModelName(m.name, m.id), description: m.description })),
    [codexModels],
  )
  const codexReasoningEfforts = selectedCodexModelOption?.supportedReasoningEfforts
  const effortOptions = useMemo<SelectorEffortOption[]>(
    () => (codexReasoningEfforts ?? []).map((o) => ({ value: o.value, label: formatReasoningEffortLabel(o.value), description: o.description })),
    [codexReasoningEfforts],
  )
  const optionParams = useMemo<SelectorCatalogParam[]>(() => {
    const speed = codexSpeedOptionParam(selectedCodexModelOption, selectedCodexServiceTier)
    return speed ? [speed] : []
  }, [selectedCodexModelOption, selectedCodexServiceTier])

  return (
    <div className="flex items-center gap-1">
      <GroupedModelEffortSelector
        models={models}
        selectedModelId={selectedCodexModel}
        selectedModelLabel={currentCodexModelName}
        onSelectModel={setSelectedCodexModel}
        shouldCloseAfterModelSelect={(id) => {
          const model = codexModels.find((entry) => entry.id === id)
          return (model?.supportedReasoningEfforts?.length ?? 0) <= 1
            && !codexSpeedOptionParam(model, null)
        }}
        effortOptions={effortOptions}
        selectedEffort={shownCodexReasoningEffort}
        effortLabelClassName={shownCodexReasoningEffort === 'ultra' ? 'codex-ultra-text' : undefined}
        onSelectEffort={(value) => setSelectedCodexReasoningEffort(value as CodexReasoningEffort)}
        optionParams={optionParams}
        onOptionParamChange={(id, value) => {
          const tier = codexServiceTierFromSpeedParam(selectedCodexModelOption, id, value)
          if (tier !== undefined) setSelectedCodexServiceTier(tier)
        }}
        onRefreshModels={() => {
          void refreshCodexModels(true).then((fresh) => {
            if (fresh === null) toast.error(t('chat.codex.modelsRefreshFailed'))
            else toast.success(t('chat.codex.modelsRefreshed', { count: fresh.length }))
          })
        }}
        modelsLoading={codexModelsLoading}
        onCloseAutoFocus={onCloseAutoFocus}
        {...providerProps}
      />
      <CodexModeSelector />
    </div>
  )
}
