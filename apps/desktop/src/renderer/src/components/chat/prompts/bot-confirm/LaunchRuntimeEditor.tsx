import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import type { AgentProfileConfirmEditor, AgentProfileDraft, HarnessId, PermissionMode, SandboxMode } from '@superone/shared/agent-types'
import { launchDefaultsFromConfig } from '@superone/shared/agent-launch-defaults'
import { HARNESS_PROFILE_OPTIONS, agentProfileOptionRows, agentProfileOptionsForModel, isModelBoundOption, setAgentProfileOptionRow, type AgentProfileOptionKey } from '@superone/shared/agent-launch-options'
import { resolveHarnessControls } from '@/harness-ui/controls'
import type { LaunchModelPatch } from '@/harness-ui/launch-model'
import { LaunchSettingsBar } from '../../launch-settings-bar'

const P = 'chat.permission.launchRuntime'

/** A launch runtime's model, effort, options and permission mode, as the bot confirm card edits them. */
export type LaunchRuntimeDraft = AgentProfileDraft & { sandboxMode?: SandboxMode; serviceTier?: string | null }

export function LaunchRuntimeEditor({ harnessId, acpAgentId, editor, draft, onChange, catalogMode = 'local', offerSandbox = false, onRefreshModels, modelsLoading }: {
  harnessId: HarnessId
  acpAgentId?: string
  editor: AgentProfileConfirmEditor
  draft: LaunchRuntimeDraft
  onChange: (patch: Partial<LaunchRuntimeDraft>) => void
  catalogMode?: 'local' | 'profile'
  offerSandbox?: boolean
  onRefreshModels?: () => void
  modelsLoading?: boolean
}) {
  const { t } = useTranslation()
  const { agent, catalog } = editor
  const defaults = agent?.defaultConfig
  const resolved = resolveHarnessControls(harnessId, { acpAgentId })
  const resolvedHarnessId = resolved?.harnessId ?? harnessId
  const LaunchModelControl = resolved?.controls.LaunchModelControl
  // An unset field shows what a launch would start with; it stays unset until the user picks.
  const model = draft.model ?? defaults?.model
  const optionDefaults = useMemo(() => launchDefaultsFromConfig(defaults).options, [defaults])
  const optionParams = useMemo(
    () => agentProfileOptionRows(harnessId, catalog, model, draft.options, optionDefaults, {
      field: (key) => t(`${P}.fields.${key}`),
      userDefault: t(`${P}.userDefault`),
      on: t(`${P}.on`),
      off: t(`${P}.off`),
    }).filter((row) => !(HARNESS_PROFILE_OPTIONS[harnessId].includes('fastMode') && row.id === 'fastMode')),
    [harnessId, catalog, model, draft.options, optionDefaults, t],
  )

  const changeModel = (patch: LaunchModelPatch) => {
    const next: Partial<LaunchRuntimeDraft> = {}
    let nextOptions = draft.options
    let optionsChanged = false
    if (patch.model && patch.model !== draft.model) {
      next.model = patch.model
      nextOptions = agentProfileOptionsForModel(harnessId, catalog, patch.model, nextOptions)
      optionsChanged = true
    }
    if ('fastMode' in patch) {
      const merged = { ...nextOptions }
      if (patch.fastMode) merged.fastMode = true
      else delete merged.fastMode
      nextOptions = Object.keys(merged).length ? merged : undefined
      optionsChanged = true
    }
    if (optionsChanged) next.options = nextOptions
    if ('serviceTier' in patch) {
      next.serviceTier = HARNESS_PROFILE_OPTIONS[harnessId].includes('fastMode') && typeof patch.serviceTier === 'string' && patch.serviceTier.trim()
        ? patch.serviceTier.trim()
        : null
    }
    if ('effort' in patch) next.effort = patch.effort
    if (Object.keys(next).length) onChange(next)
  }

  const changeOption = (rowId: string, value: string) => {
    // A model-bound option is only valid for the model it was picked on, so that model is pinned too.
    const key = rowId.split('.')[0] as AgentProfileOptionKey
    onChange({
      options: setAgentProfileOptionRow(draft.options, rowId, value),
      ...(!draft.model && model && isModelBoundOption(key) ? { model } : {}),
    })
  }

  return (
    <LaunchSettingsBar
      harnessId={resolvedHarnessId}
      settings={{ permissionMode: draft.permissionMode ?? defaults?.permissionMode, ...(offerSandbox ? { sandboxMode: draft.sandboxMode } : {}) }}
      offerSandbox={offerSandbox}
      onChange={(patch) => {
        if (patch.permissionMode) onChange({ permissionMode: patch.permissionMode as PermissionMode })
        if (patch.sandboxMode) onChange({ sandboxMode: patch.sandboxMode as SandboxMode })
      }}
    >
      {LaunchModelControl ? (
        <LaunchModelControl
          profile={agent}
          catalog={catalogMode}
          acpAgentId={acpAgentId ?? null}
          apiProviderId={defaults?.apiProviderId}
          hideApiProvider
          model={model}
          effort={draft.effort ?? defaults?.effort}
          offerFastMode
          offerPersistentEffort
          fastMode={draft.options?.fastMode ?? optionDefaults?.fastMode}
          serviceTier={draft.serviceTier}
          optionParams={optionParams}
          onOptionParamChange={changeOption}
          onRefreshModels={onRefreshModels}
          modelsLoading={modelsLoading}
          onChange={changeModel}
        />
      ) : null}
    </LaunchSettingsBar>
  )
}
