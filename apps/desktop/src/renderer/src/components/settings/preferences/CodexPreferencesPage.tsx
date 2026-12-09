import { useCallback, useEffect, useRef, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { toast } from 'sonner'
import { useTranslation } from 'react-i18next'
import { Popover, PopoverContent, PopoverTrigger } from '@superone/ui/components/ui/popover'
import { Switch } from '@superone/ui/components/ui/switch'
import { cn } from '@superone/ui/lib/utils'
import { DefaultProviderRow, ProviderOptionLabel, SubscriptionAccountOptionLabel } from '@/components/settings/providers/DefaultProviderRow'
import {
  ResourceScopeToolbar,
  type ResourceScopeView,
} from '@/components/settings/ResourceScopeToolbar'
import { CodexImportConfigSection } from '@/components/settings/preferences/CodexImportConfigSection'
import { CodexRealtimeVoicePreference } from '@/components/settings/preferences/CodexRealtimeVoicePreference'
import { formatCodexModelName, formatReasoningEffortLabel } from '@/components/chat/chat-input-utils'
import { CodexPermissionPresetList, codexPermissionPresetOptions } from '@/harness-ui/codex/CodexPermissionPresetList'
import { PERMISSION_POPOVER_CLASS } from '@/components/chat/permissionPopoverStyles'
import { CodexModelList, CodexReasoningEffortList } from '@/components/chat/ModelSelectorLists'
import { SettingsRow, SettingsSection } from '@/components/settings/SettingsSection'
import { SettingsEmptyState } from '@/components/settings/SettingsEmptyState'
import { settingsSelectTriggerClassName } from '@/components/settings/select-trigger-class'
import { useSettingsStore } from '@/stores/settings'
import { selectSettingsProjectPath, useAppStore } from '@/stores/app'
import { codexProjectForScope } from '@/lib/provider-host'
import { invalidateDefaultCodexPreferencesCache, resolveCodexReasoningEffort, useChatStore } from '@/stores/chat'
import { codexSettingsDisplayedEffort } from '@/stores/chat-store/helpers/codex-helpers'
import { DEFAULT_CODEX_PERMISSION_PRESET, type AppSettings, type CodexPermissionPreset, type CodexReasoningEffort, type ModelOption } from '@superone/shared/agent-types'
import { afterLocalSave, useAgentPreferenceSource } from './agent-preference-source'
import { NodeSettingsLoadError, useRemoteModels } from './node-preferences'
import { codexAccountProviderId, type CodexAccount } from '@superone/shared/codex-accounts'

export function CodexPreferencesPage() {
  const { t } = useTranslation()
  const currentFolder = useAppStore(selectSettingsProjectPath)
  const bindings = useSettingsStore((s) => s.bindings)
  const providerScope = useSettingsStore((s) => s.providerScope)
  const loadCodexModels = useChatStore((s) => s.loadCodexModels)
  const accountPath = providerScope === 'local' ? '' : codexProjectForScope(currentFolder, providerScope)
  // A remote settings target shows only what that node stores: its account,
  // provider and session defaults. Voice, Fast mode and imports stay on this desktop.
  const remote = providerScope !== 'local'
  const source = useAgentPreferenceSource()
  const [accountList, setAccountList] = useState<{ path: string; accounts: CodexAccount[] }>()
  const [savingAccount, setSavingAccount] = useState(false)
  const accounts = accountList?.path === accountPath ? accountList.accounts : []
  const defaultAccount = accounts.find((account) => account.isDefault && account.signedIn)
  const boundProviderId = bindings.find((binding) => binding.consumer === 'chat:codex')?.credentialId
  const defaultProviderId = boundProviderId ?? (defaultAccount ? codexAccountProviderId(defaultAccount.id) : null)

  const [scope, setScope] = useState<ResourceScopeView>('user')
  const [defaultModel, setDefaultModel] = useState('')
  const [defaultReasoningEffort, setDefaultReasoningEffort] = useState<CodexReasoningEffort | ''>('')
  const [defaultPermissionPreset, setDefaultPermissionPreset] = useState<CodexPermissionPreset | ''>('')
  const [defaultFastMode, setDefaultFastMode] = useState(false)
  const [realtimeVoice, setRealtimeVoice] = useState('')
  const [localModels, setCodexModels] = useState<ModelOption[]>([])
  const [loading, setLoading] = useState(true)
  const [loadFailed, setLoadFailed] = useState(false)
  const [reload, setReload] = useState(0)
  const [saving, setSaving] = useState(false)
  const [localModelsLoading, setModelsLoading] = useState(false)
  const [modelOpen, setModelOpen] = useState(false)
  const [effortOpen, setEffortOpen] = useState(false)
  const [permissionOpen, setPermissionOpen] = useState(false)
  const modelRequest = useRef(0)

  useEffect(() => {
    if (accountPath === null) return
    let request = 0
    const refresh = async () => {
      const current = ++request
      try {
        const result = await window.app.codexListAccounts(accountPath)
        if (current === request) setAccountList({ path: accountPath, accounts: result ?? [] })
      } catch { /* Keep the last known accounts when a refresh fails. */ }
    }
    void refresh()
    window.addEventListener('codex-accounts-changed', refresh)
    return () => {
      request++
      window.removeEventListener('codex-accounts-changed', refresh)
    }
  }, [accountPath])

  /** Voice is this desktop's own: a node's answer carries none and leaves it alone. */
  function showCodexDefaults(codex: AppSettings['agentPreference']['codex']) {
    setDefaultModel(codex.defaultModel)
    setDefaultReasoningEffort(codex.defaultReasoningEffort)
    setDefaultPermissionPreset(codex.defaultPermissionPreset)
    setDefaultFastMode(codex.defaultFastMode)
    if (codex.realtimeVoice !== undefined) setRealtimeVoice(codex.realtimeVoice)
  }

  const [loadingFor, setLoadingFor] = useState({ source, reload })
  if (loadingFor.source !== source || loadingFor.reload !== reload) {
    setLoadingFor({ source, reload })
    setLoading(true)
    setLoadFailed(false)
  }

  useEffect(() => {
    let mounted = true
    source.load()
      .then((agentPreference) => { if (mounted) showCodexDefaults(agentPreference.codex) }, () => { if (mounted) setLoadFailed(true) })
      .finally(() => {
        if (mounted) setLoading(false)
      })
    return () => { mounted = false }
  }, [source, reload])

  // Callers bump modelRequest and set the list and loading state first.
  const fetchModels = useCallback(async (request: number, force: boolean) => {
    // A node's catalog comes from useRemoteModels below.
    if (!currentFolder || remote) return
    try {
      const models = await loadCodexModels(currentFolder, defaultProviderId, force)
      if (request === modelRequest.current) setCodexModels(models)
    } catch { /* Keep the model picker usable after a failed refresh. */ }
    finally {
      if (request === modelRequest.current) setModelsLoading(false)
    }
  }, [currentFolder, defaultProviderId, loadCodexModels, remote])

  const refreshModels = useCallback((force = false) => {
    const request = ++modelRequest.current
    if (!force) setCodexModels([])
    setModelsLoading(Boolean(currentFolder))
    void fetchModels(request, force)
  }, [currentFolder, fetchModels])

  // A new folder or provider clears the list and reloads it in the same render.
  const [modelsFor, setModelsFor] = useState<{ currentFolder: typeof currentFolder; defaultProviderId: typeof defaultProviderId } | null>(null)
  if (!modelsFor || modelsFor.currentFolder !== currentFolder || modelsFor.defaultProviderId !== defaultProviderId) {
    setModelsFor({ currentFolder, defaultProviderId })
    setCodexModels([])
    setModelsLoading(Boolean(currentFolder))
  }

  useEffect(() => {
    const latestRequest = modelRequest
    void fetchModels(++latestRequest.current, false)
    return () => { ++latestRequest.current }
  }, [fetchModels])

  // A node lists its own catalog, with or without a project picked.
  const nodeModels = useRemoteModels(source.connectionId, 'codex', defaultProviderId)
  const codexModels = remote ? nodeModels.models : localModels
  const modelsLoading = remote ? nodeModels.loading : localModelsLoading

  async function handleAccountSelect(id: string) {
    if (accountPath === null || savingAccount || (!boundProviderId && defaultAccount?.id === id)) return
    setSavingAccount(true)
    try {
      if (defaultAccount?.id !== id) {
        await window.app.codexSetDefaultAccount(accountPath, id)
        setAccountList((list) => list?.path === accountPath
          ? { ...list, accounts: list.accounts.map((account) => ({ ...account, isDefault: account.id === id })) }
          : list)
        window.dispatchEvent(new Event('codex-accounts-changed'))
      }
      const { providerScope: activeScope, clearBinding } = useSettingsStore.getState()
      if (boundProviderId && activeScope === providerScope) await clearBinding('chat:codex')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      setSavingAccount(false)
    }
  }

  const selectedModel = codexModels.find((entry) => entry.id === defaultModel)
  const supportedReasoningEfforts = selectedModel?.supportedReasoningEfforts ?? []
  const displayedReasoningEffort = codexSettingsDisplayedEffort(selectedModel, defaultReasoningEffort, !modelsLoading)
  const disabled = loading || saving || loadFailed
  const activePermissionPreset = defaultPermissionPreset || DEFAULT_CODEX_PERMISSION_PRESET
  const currentPermissionPreset = codexPermissionPresetOptions.find((option) => option.id === activePermissionPreset) ?? codexPermissionPresetOptions[1]

  async function saveCodexDefaults(patch: {
    defaultModel?: string
    defaultReasoningEffort?: CodexReasoningEffort | ''
    defaultPermissionPreset?: CodexPermissionPreset | ''
    defaultFastMode?: boolean
    realtimeVoice?: string
  }, successMessage: string) {
    if (saving) return
    setSaving(true)
    try {
      const result = await source.save({
        codex: {
          defaultModel: patch.defaultModel ?? defaultModel,
          defaultReasoningEffort: patch.defaultReasoningEffort ?? defaultReasoningEffort,
          defaultPermissionPreset: patch.defaultPermissionPreset ?? defaultPermissionPreset,
          defaultFastMode: patch.defaultFastMode ?? defaultFastMode,
          realtimeVoice: patch.realtimeVoice ?? realtimeVoice,
        },
      })
      showCodexDefaults(result.codex)
      await afterLocalSave(source, invalidateDefaultCodexPreferencesCache)
      toast.success(successMessage)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      setSaving(false)
    }
  }

  async function handleModelSelect(modelId: string) {
    const nextModel = codexModels.find((entry) => entry.id === modelId)
    const nextReasoningEffort = nextModel
      ? (resolveCodexReasoningEffort(nextModel, defaultReasoningEffort || undefined) ?? '')
      : ''
    await saveCodexDefaults(
      { defaultModel: modelId, defaultReasoningEffort: nextReasoningEffort },
      modelId ? t('settings.preferences.defaultModel.codexUpdated') : t('settings.preferences.defaultModel.codexSystemDefault'),
    )
    setModelOpen(false)
  }

  async function handleReasoningEffortSelect(effort: CodexReasoningEffort | '') {
    const nextReasoningEffort = selectedModel
      ? (resolveCodexReasoningEffort(selectedModel, effort || undefined) ?? '')
      : ''
    await saveCodexDefaults(
      { defaultReasoningEffort: nextReasoningEffort },
      nextReasoningEffort ? t('settings.preferences.reasoningEffort.updated') : t('settings.preferences.reasoningEffort.systemDefault'),
    )
    setEffortOpen(false)
  }

  async function handlePermissionPresetSelect(preset: CodexPermissionPreset) {
    await saveCodexDefaults({ defaultPermissionPreset: preset }, t('settings.preferences.permissionMode.updated'))
    setPermissionOpen(false)
  }

  async function handleRealtimeVoiceSelect(voice: string) {
    await saveCodexDefaults(
      { realtimeVoice: voice },
      t('settings.preferences.realtimeVoice.updated', { voice }),
    )
  }

  async function handleFastModeChange(enabled: boolean) {
    await saveCodexDefaults(
      { defaultFastMode: enabled },
      t('settings.preferences.fastMode.updated'),
    )
  }

  const emptyModelsMessage = remote || currentFolder
    ? t('settings.preferences.defaultModel.empty')
    : t('settings.preferences.defaultModel.emptyNoProject')

  return (
    <div className="w-full">
      {!remote && <ResourceScopeToolbar scope={scope} onScopeChange={setScope} />}

      {scope === 'user' || remote ? (
        <div className="space-y-5">
          <SettingsSection title={t('settings.preferences.sections.user')}>
            <DefaultProviderRow
              consumer="chat:codex"
              title={t('settings.preferences.defaultProvider.label')}
              description={t('settings.preferences.defaultProvider.codexDescription')}
              fallback={<ProviderOptionLabel brandKey="openai" />}
              disabled={savingAccount}
              fallbackChoices={{
                selectedId: defaultAccount?.id,
                onSelect: (id) => { void handleAccountSelect(id) },
                options: accounts.filter((account) => account.signedIn && !account.unavailable).map((account) => ({
                  id: account.id,
                  label: <SubscriptionAccountOptionLabel brandKey="openai" name={account.email || account.id} />,
                })),
              }}
            />

            {loadFailed && <NodeSettingsLoadError onRetry={() => setReload((n) => n + 1)} />}
            {!remote && (
              <CodexRealtimeVoicePreference
                projectPath={currentFolder}
                value={realtimeVoice}
                disabled={disabled}
                onChange={handleRealtimeVoiceSelect}
              />
            )}

                <SettingsRow
                  label={t('settings.preferences.permissionMode.label')}
                  description={t('settings.preferences.permissionMode.description')}
                >
                  <Popover open={permissionOpen} onOpenChange={setPermissionOpen}>
                    <PopoverTrigger asChild>
                      <button disabled={disabled} className={cn(settingsSelectTriggerClassName, currentPermissionPreset.triggerToneClass)}>
                        {currentPermissionPreset.triggerIcon}
                        <span className="truncate">{t(currentPermissionPreset.labelKey)}</span>
                        <ChevronDown className={cn('size-3.5 shrink-0 transition-transform duration-200', permissionOpen && 'rotate-180')} />
                      </button>
                    </PopoverTrigger>
                    <PopoverContent align="end" side="bottom" className={PERMISSION_POPOVER_CLASS}>
                      <CodexPermissionPresetList activePreset={activePermissionPreset} onSelect={handlePermissionPresetSelect} />
                    </PopoverContent>
                  </Popover>
                </SettingsRow>

                {!remote && (
                  <SettingsRow
                    label={t('settings.preferences.fastMode.label')}
                    description={t('settings.preferences.fastMode.description')}
                  >
                    <Switch
                      checked={defaultFastMode}
                      onCheckedChange={(checked) => void handleFastModeChange(checked)}
                      disabled={disabled}
                    />
                  </SettingsRow>
                )}

                <SettingsRow
                  label={t('settings.preferences.defaultModel.label')}
                  description={t('settings.preferences.defaultModel.codexDescription')}
                >
                  <Popover open={modelOpen} onOpenChange={setModelOpen}>
                    <PopoverTrigger asChild>
                      <button disabled={disabled || (modelsLoading && codexModels.length === 0)} className={settingsSelectTriggerClassName}>
                        <span className="max-w-[160px] truncate">
                          {defaultModel ? formatCodexModelName(selectedModel?.name, defaultModel) : t('common.systemDefault')}
                        </span>
                        <ChevronDown className={cn('size-3.5 shrink-0 text-muted-foreground transition-transform duration-200', modelOpen && 'rotate-180')} />
                      </button>
                    </PopoverTrigger>
                    <PopoverContent align="end" side="bottom" className="max-h-60 w-64 overflow-y-auto border-border bg-card p-1">
                      <CodexModelList
                        title={t('settings.preferences.defaultModel.label')}
                        models={codexModels}
                        activeId={defaultModel}
                        onSelect={handleModelSelect}
                        clearOption={{ label: t('common.systemDefault'), isActive: !defaultModel, onSelect: () => void handleModelSelect('') }}
                        loading={modelsLoading}
                        loadingMessage={t('settings.preferences.defaultModel.loading')}
                        emptyMessage={emptyModelsMessage}
                        onRefresh={() => { if (remote) nodeModels.refresh(); else refreshModels(true) }}
                        refreshing={modelsLoading}
                      />
                    </PopoverContent>
                  </Popover>
                </SettingsRow>

                <SettingsRow
                  label={t('settings.preferences.reasoningEffort.label')}
                  description={t('settings.preferences.reasoningEffort.description')}
                >
                  <Popover open={effortOpen} onOpenChange={setEffortOpen}>
                    <PopoverTrigger asChild>
                      <button
                        disabled={disabled || (!modelsLoading && supportedReasoningEfforts.length === 0) || (modelsLoading && !displayedReasoningEffort)}
                        className={settingsSelectTriggerClassName}
                      >
                        <span className="truncate">
                          {displayedReasoningEffort ? formatReasoningEffortLabel(displayedReasoningEffort) : t('common.systemDefault')}
                        </span>
                        <ChevronDown className={cn('size-3.5 shrink-0 text-muted-foreground transition-transform duration-200', effortOpen && 'rotate-180')} />
                      </button>
                    </PopoverTrigger>
                    <PopoverContent align="end" side="bottom" className="w-48 border-border bg-card p-1">
                      {!selectedModel ? (
                        <div className="px-2 py-1.5 text-xs text-muted-foreground">{t('settings.preferences.effort.chooseModel')}</div>
                      ) : (
                        <CodexReasoningEffortList
                          title={t('settings.preferences.reasoningEffort.label')}
                          options={supportedReasoningEfforts}
                          activeValue={displayedReasoningEffort}
                          onSelect={handleReasoningEffortSelect}
                          clearOption={{ label: t('common.systemDefault'), isActive: !displayedReasoningEffort, onSelect: () => void handleReasoningEffortSelect('') }}
                          emptyMessage={t('settings.preferences.effort.unsupported')}
                        />
                      )}
                    </PopoverContent>
                  </Popover>
                </SettingsRow>
          </SettingsSection>

          {/* Migration / external-agent import is user-level, not project-scoped. */}
          {!remote && <CodexImportConfigSection projectPath={currentFolder} />}
        </div>
      ) : (
        <SettingsEmptyState title={t('settings.preferences.sections.projectEmptyCodex')} />
      )}
    </div>
  )
}
