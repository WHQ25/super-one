import { useEffect, useMemo, useState } from 'react'
import type { AppSettings, ModelOption } from '@superone/shared/agent-types'
import { Check, ChevronDown, X } from 'lucide-react'
import { Button } from '@superone/ui/components/ui/button'
import { IconButton } from '@superone/ui/components/ui/icon-button'
import { toast } from 'sonner'
import { useTranslation } from 'react-i18next'
import { DefaultProviderRow, ProviderOptionLabel, SubscriptionAccountOptionLabel } from '@/components/settings/providers/DefaultProviderRow'
import { CodexPreferencesPage } from '@/components/settings/preferences/CodexPreferencesPage'
import { resolveHarnessControls } from '@/harness-ui/controls'
import { selectSettingsProjectPath, useAppStore } from '@/stores/app'
import {
  ResourceScopeToolbar,
  type ResourceScopeView,
} from '@/components/settings/ResourceScopeToolbar'
import { invalidateDefaultClaudePreferencesCache, useChatStore, selectClaudeModels, selectClaudeAccount, selectClaudeOutputStyles } from '@/stores/chat'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@superone/ui/components/ui/dropdown-menu'
import { Popover, PopoverContent, PopoverTrigger } from '@superone/ui/components/ui/popover'
import { Switch } from '@superone/ui/components/ui/switch'
import { cn } from '@superone/ui/lib/utils'
import {
  ClaudeModelList,
  EffortList,
} from '@/components/chat/ModelSelectorLists'
import { checkAutoModePlanEligibility } from '@/lib/auto-mode-eligibility'
import { claudeAccountProviderId, type EffortLevel, type QuestionPreviewFormat, type SettingsProvider } from '@superone/shared/agent-types'
import type { AntigravityAccountSummary } from '@superone/shared/antigravity-auth'
import { activeClaudeModelEnv, claudeEffortLevelsForProvider, resolveClaudeDisplayName } from '@superone/shared/claude-model-mapping'
import { consumerForHarness, resolveEffective } from '@/lib/provider-resolve'
import { useSettingsStore } from '@/stores/settings'
import { claudeAccountKeyName, claudeAccountsChanged, useHostClaudeAccounts } from '@/hooks/useClaudeAccounts'
import { HarnessPreferencesPage, SessionDefaultsSection } from '@/components/settings/preferences/SessionDefaultsSection'
import { DshSubagentModelsSettings } from '@/components/settings/preferences/DshSubagentModelsSection'
import { SettingsRow, SettingsSection } from '@/components/settings/SettingsSection'
import { afterLocalSave, useAgentPreferenceSource } from './agent-preference-source'
import { NodeSettingsLoadError, useRemoteModels } from './node-preferences'
import { settingsSelectTriggerClassName } from '@/components/settings/select-trigger-class'

function ClaudePreferencesPage() {
  const { t } = useTranslation()
  const CLAUDE_EFFORT_LABELS: Record<EffortLevel, string> = {
    low: t('settings.preferences.effort.levels.low'),
    medium: t('settings.preferences.effort.levels.medium'),
    high: t('settings.preferences.effort.levels.high'),
    xhigh: t('settings.preferences.effort.levels.xhigh'),
    max: t('settings.preferences.effort.levels.max'),
  }
  const currentFolder = useAppStore(selectSettingsProjectPath)
  const experimentalClaudeOpenAiChatEnabled = useAppStore((s) => s.experimentalClaudeOpenAiChatEnabled)
  const platforms = useSettingsStore((s) => s.platforms)
  const credentials = useSettingsStore((s) => s.credentials)
  const bindings = useSettingsStore((s) => s.bindings)
  const providerScope = useSettingsStore((s) => s.providerScope)
  const connectionId = providerScope === 'local' ? null : providerScope
  // A remote settings target shows only what that node stores: its account,
  // provider and session defaults. Mods and output styles stay on this desktop.
  const remote = connectionId !== null
  const source = useAgentPreferenceSource()
  const accounts = useHostClaudeAccounts(connectionId)
  const defaultAccount = accounts.find((account) => account.isDefault)
  const boundProviderId = bindings.find((binding) => binding.consumer === 'chat:claude')?.credentialId
  const availableOutputStyles = useChatStore(selectClaudeOutputStyles)
  const localModels = useChatStore(selectClaudeModels)
  const refreshClaudeResources = useChatStore((state) => state.refreshClaudeResources)
  const localModelsRefreshing = useChatStore((state) => state.claudeResourcesLoading)
  const nodeModels = useRemoteModels(connectionId, 'claude', boundProviderId ?? null)
  const availableModels: ModelOption[] = remote ? nodeModels.models : localModels
  const claudeModelsRefreshing = remote ? nodeModels.loading : localModelsRefreshing
  const account = useChatStore(selectClaudeAccount)
  // The plan gate reads this desktop's Claude account; a node's account is its own.
  const autoPlanEligibility = remote ? undefined : checkAutoModePlanEligibility(account)

  const [scope, setScope] = useState<ResourceScopeView>('user')
  const [outputStyle, setOutputStyle] = useState('')
  const [defaultModel, setDefaultModel] = useState('')
  const [defaultEffort, setDefaultEffort] = useState<EffortLevel | ''>('')
  const [askPreviewFormat, setAskPreviewFormat] = useState<QuestionPreviewFormat>('markdown')
  const [drawMods, setDrawMods] = useState(true)
  const [askWhenUnchecked, setAskWhenUnchecked] = useState(true)
  const [modDevFolders, setModDevFolders] = useState<string[]>([])
  const [loading, setLoading] = useState(true)
  const [loadFailed, setLoadFailed] = useState(false)
  const [reload, setReload] = useState(0)
  const [saving, setSaving] = useState(false)
  const [savingAccount, setSavingAccount] = useState(false)
  const [modelOpen, setModelOpen] = useState(false)
  const [effortOpen, setEffortOpen] = useState(false)

  const [loadingFor, setLoadingFor] = useState({ currentFolder, source, reload })
  if (loadingFor.currentFolder !== currentFolder || loadingFor.source !== source || loadingFor.reload !== reload) {
    setLoadingFor({ currentFolder, source, reload })
    setLoading(true)
    setLoadFailed(false)
  }

  /** Mods are this desktop's own: a node's answer carries no mod fields and leaves them alone. */
  function showClaudeDefaults(claude: AppSettings['agentPreference']['claude']) {
    setDefaultModel(claude.defaultModel)
    setDefaultEffort(claude.defaultEffort)
    setAskPreviewFormat(claude.askUserQuestionPreviewFormat)
    if (claude.drawModInterfaces !== undefined) setDrawMods(claude.drawModInterfaces)
    if (claude.askWhenAutoModeCannotCheck !== undefined) setAskWhenUnchecked(claude.askWhenAutoModeCannotCheck)
    if (claude.modDevFolders !== undefined) setModDevFolders(claude.modDevFolders)
  }

  useEffect(() => {
    let mounted = true
    Promise.all([
      currentFolder && !source.connectionId ? window.app.getProjectPreferences(currentFolder) : Promise.resolve(null),
      source.load(),
    ]).then(([projectPrefs, agentPreference]) => {
      if (!mounted) return
      if (projectPrefs) setOutputStyle(projectPrefs.outputStyle)
      showClaudeDefaults(agentPreference.claude)
    }, () => { if (mounted) setLoadFailed(true) }).finally(() => { if (mounted) setLoading(false) })
    return () => { mounted = false }
  }, [currentFolder, source, reload])

  async function selectDefaultAccount(id: string) {
    const selected = accounts.find((account) => claudeAccountProviderId(account.credentialDir) === id && account.loggedIn)
    if (!selected || savingAccount || (selected.isDefault && !boundProviderId)) return
    setSavingAccount(true)
    try {
      if (!selected.isDefault) {
        if (connectionId) await window.environment.setRemoteDefaultClaudeAccount(connectionId, selected.credentialDir)
        else await window.app.claudeSetDefaultAccount(selected.credentialDir)
        claudeAccountsChanged(providerScope)
      }
      const current = useSettingsStore.getState()
      if (boundProviderId && current.providerScope === providerScope
        && current.bindings.some((binding) => binding.consumer === 'chat:claude' && binding.credentialId === boundProviderId)) {
        await current.clearBinding('chat:claude')
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      setSavingAccount(false)
    }
  }

  async function saveClaudeDefaults(patch: {
    defaultModel?: string
    defaultEffort?: EffortLevel | ''
    askUserQuestionPreviewFormat?: QuestionPreviewFormat
    drawModInterfaces?: boolean
    askWhenAutoModeCannotCheck?: boolean
    modDevFolders?: string[]
  }, successMessage: string) {
    if (saving) return
    setSaving(true)
    try {
      const result = await source.save({
        claude: {
          defaultModel: patch.defaultModel ?? defaultModel,
          defaultEffort: patch.defaultEffort ?? defaultEffort,
          askUserQuestionPreviewFormat: patch.askUserQuestionPreviewFormat ?? askPreviewFormat,
          ...(patch.drawModInterfaces === undefined ? {} : { drawModInterfaces: patch.drawModInterfaces }),
          ...(patch.askWhenAutoModeCannotCheck === undefined ? {} : { askWhenAutoModeCannotCheck: patch.askWhenAutoModeCannotCheck }),
          ...(patch.modDevFolders === undefined ? {} : { modDevFolders: patch.modDevFolders }),
        },
      })
      showClaudeDefaults(result.claude)
      void afterLocalSave(source, invalidateDefaultClaudePreferencesCache)
      toast.success(successMessage)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      setSaving(false)
    }
  }

  async function handleOutputStyleSelect(style: string) {
    if (!currentFolder || saving) return
    setSaving(true)
    try {
      const result = await window.app.saveProjectPreferences(currentFolder, { outputStyle: style })
      setOutputStyle(result.outputStyle)
      toast.success(t('settings.preferences.outputStyle.updated'))
      setSaving(false)
    } catch (e) {
      setSaving(false)
      throw e
    }
  }

  // The default provider is what a new session uses until the composer overrides it.
  // Its slot mapping renames the model list and hides effort, matching that composer.
  const modelEnv = useMemo(
    () => activeClaudeModelEnv(resolveEffective(
      platforms,
      credentials,
      bindings,
      consumerForHarness('claude'),
      null,
      { experimentalClaudeOpenAiChatEnabled },
    )?.modelMapping),
    [platforms, credentials, bindings, experimentalClaudeOpenAiChatEnabled],
  )
  const selectedDefaultModel = availableModels.find((m) => m.id === defaultModel)
  const selectedModelLabel = selectedDefaultModel
    ? (resolveClaudeDisplayName(selectedDefaultModel, modelEnv) ?? selectedDefaultModel.name)
    : (defaultModel || t('common.systemDefault'))
  const supportedEffortLevels = claudeEffortLevelsForProvider(selectedDefaultModel, modelEnv)
  const displayedEffort: EffortLevel | '' =
    defaultEffort && supportedEffortLevels.includes(defaultEffort) ? defaultEffort : ''

  async function handleModelSelect(modelId: string) {
    const nextModel = availableModels.find((m) => m.id === modelId)
    const nextLevels = claudeEffortLevelsForProvider(nextModel, modelEnv)
    // A mapped provider hides effort but does not erase the saved default. Switching
    // back to the official catalog should still show it when the model supports it.
    const nextEffort: EffortLevel | '' = modelEnv
      ? defaultEffort
      : (defaultEffort && nextLevels.includes(defaultEffort) ? defaultEffort : '')
    await saveClaudeDefaults(
      { defaultModel: modelId, defaultEffort: nextEffort },
      modelId ? t('settings.preferences.defaultModel.claudeUpdated') : t('settings.preferences.defaultModel.claudeSystemDefault'),
    )
    setModelOpen(false)
  }

  async function handleEffortSelect(effort: EffortLevel | '') {
    await saveClaudeDefaults(
      { defaultEffort: effort },
      effort ? t('settings.preferences.effort.updated') : t('settings.preferences.effort.systemDefault'),
    )
    setEffortOpen(false)
  }

  async function handleAskPreviewFormatSelect(format: QuestionPreviewFormat) {
    await saveClaudeDefaults(
      { askUserQuestionPreviewFormat: format },
      t('settings.preferences.askPreviewFormat.updated'),
    )
  }

  const disabled = loading || saving || loadFailed

  return (
    <div className="w-full">
      {!remote && <ResourceScopeToolbar scope={scope} onScopeChange={setScope} />}

      {scope === 'project' && !remote ? (
        <SettingsSection title={t('settings.preferences.sections.project')}>
          <SettingsRow
            label={t('settings.preferences.outputStyle.label')}
            description={t('settings.preferences.outputStyle.description')}
          >
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  disabled={disabled || !currentFolder}
                  className={settingsSelectTriggerClassName}
                >
                  <span className="truncate">{outputStyle || t('settings.preferences.outputStyle.defaultName')}</span>
                  <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-48">
                <DropdownMenuItem onClick={() => handleOutputStyleSelect('')} className="flex items-center justify-between">
                  <span>{t('settings.preferences.outputStyle.defaultName')}</span>
                  {!outputStyle && <Check className="size-4 text-muted-foreground" />}
                </DropdownMenuItem>
                {availableOutputStyles.filter((s) => s.toLowerCase() !== 'default').map((style) => (
                  <DropdownMenuItem key={style} onClick={() => handleOutputStyleSelect(style)} className="flex items-center justify-between">
                    <span>{style}</span>
                    {outputStyle === style && <Check className="size-4 text-muted-foreground" />}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </SettingsRow>
        </SettingsSection>
      ) : (
        <SettingsSection title={t('settings.preferences.sections.user')}>
          <DefaultProviderRow
            consumer="chat:claude"
            title={t('settings.preferences.defaultProvider.label')}
            description={t('settings.preferences.defaultProvider.claudeDescription')}
            fallback={<ProviderOptionLabel brandKey="claude" />}
            disabled={savingAccount}
            fallbackChoices={{
              selectedId: defaultAccount ? claudeAccountProviderId(defaultAccount.credentialDir) ?? undefined : undefined,
              onSelect: (id) => { void selectDefaultAccount(id) },
              options: accounts.flatMap((account) => {
                const id = claudeAccountProviderId(account.credentialDir)
                if (!id || !account.loggedIn) return []
                const name = claudeAccountKeyName(account, accounts) ?? t('resources.providers.claudePendingAccount')
                return [{ id, label: <SubscriptionAccountOptionLabel brandKey="claude" name={name} /> }]
              }),
            }}
          />
          {loadFailed && <NodeSettingsLoadError onRetry={() => setReload((n) => n + 1)} />}
          {/* Permission mode and sandbox are per harness now, so both rows
              come from the shared section every harness page renders. Auto's
              plan-eligibility gate is Claude's own knowledge, so it is passed
              in rather than rediscovered inside a generic component. */}
          <SessionDefaultsSection harnessId="claude" autoEligibility={autoPlanEligibility} reload={reload} />

              <SettingsRow
                label={t('settings.preferences.defaultModel.label')}
                description={t('settings.preferences.defaultModel.claudeDescription')}
              >
                <Popover open={modelOpen} onOpenChange={setModelOpen}>
                  <PopoverTrigger asChild>
                    <button
                      disabled={disabled || availableModels.length === 0}
                      className={settingsSelectTriggerClassName}
                    >
                      <span className="max-w-[160px] truncate">
                        {selectedModelLabel}
                      </span>
                      <ChevronDown className={cn('size-3.5 shrink-0 text-muted-foreground transition-transform duration-200', modelOpen && 'rotate-180')} />
                    </button>
                  </PopoverTrigger>
                  <PopoverContent align="end" side="bottom" className="w-64 max-h-60 overflow-y-auto border-border bg-card p-1">
                    <ClaudeModelList
                      title={t('settings.preferences.defaultModel.label')}
                      models={availableModels}
                      modelEnv={modelEnv}
                      activeId={defaultModel}
                      onSelect={handleModelSelect}
                      clearOption={{
                        label: t('common.systemDefault'),
                        isActive: !defaultModel,
                        onSelect: () => void handleModelSelect(''),
                      }}
                      emptyMessage={t('settings.preferences.defaultModel.empty')}
                      onRefresh={() => { if (remote) nodeModels.refresh(); else void refreshClaudeResources(true) }}
                      refreshing={claudeModelsRefreshing}
                    />
                  </PopoverContent>
                </Popover>
              </SettingsRow>

              <SettingsRow
                label={t('settings.preferences.effort.label')}
                description={t('settings.preferences.effort.description')}
              >
                <Popover open={effortOpen} onOpenChange={setEffortOpen}>
                  <PopoverTrigger asChild>
                    <button
                      disabled={disabled || !selectedDefaultModel || supportedEffortLevels.length === 0}
                      className={settingsSelectTriggerClassName}
                    >
                      <span className="truncate">
                        {displayedEffort ? CLAUDE_EFFORT_LABELS[displayedEffort] : t('common.systemDefault')}
                      </span>
                      <ChevronDown className={cn('size-3.5 shrink-0 text-muted-foreground transition-transform duration-200', effortOpen && 'rotate-180')} />
                    </button>
                  </PopoverTrigger>
                  <PopoverContent align="end" side="bottom" className="w-48 border-border bg-card p-1">
                    {!selectedDefaultModel ? (
                      <div className="px-2 py-1.5 text-xs text-muted-foreground">
                        {t('settings.preferences.effort.chooseModel')}
                      </div>
                    ) : (
                      <EffortList
                        title={t('settings.preferences.effort.label')}
                        levels={supportedEffortLevels}
                        labels={CLAUDE_EFFORT_LABELS}
                        activeLevel={displayedEffort}
                        onSelect={handleEffortSelect}
                        clearOption={{
                          label: t('common.systemDefault'),
                          isActive: !displayedEffort,
                          onSelect: () => void handleEffortSelect(''),
                        }}
                        emptyMessage={t('settings.preferences.effort.unsupported')}
                      />
                    )}
                  </PopoverContent>
                </Popover>
              </SettingsRow>

              <SettingsRow
                label={t('settings.preferences.askPreviewFormat.label')}
                description={t('settings.preferences.askPreviewFormat.description')}
              >
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button disabled={disabled} className={settingsSelectTriggerClassName}>
                      <span className="truncate">{t(`settings.preferences.askPreviewFormat.options.${askPreviewFormat}`)}</span>
                      <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-44">
                    {(['markdown', 'html'] as const).map((format) => (
                      <DropdownMenuItem
                        key={format}
                        onClick={() => void handleAskPreviewFormatSelect(format)}
                        className="flex items-center justify-between"
                      >
                        <span>{t(`settings.preferences.askPreviewFormat.options.${format}`)}</span>
                        {askPreviewFormat === format && <Check className="size-4 text-muted-foreground" />}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
              </SettingsRow>

          {!remote && (
            <>
              <SettingsRow
                label={t('settings.preferences.askWhenAutoModeCannotCheck.label')}
                description={t('settings.preferences.askWhenAutoModeCannotCheck.description')}
              >
                <Switch
                  checked={askWhenUnchecked}
                  onCheckedChange={(checked) => void saveClaudeDefaults(
                    { askWhenAutoModeCannotCheck: checked },
                    t(checked ? 'settings.preferences.askWhenAutoModeCannotCheck.on' : 'settings.preferences.askWhenAutoModeCannotCheck.off'),
                  )}
                  disabled={disabled}
                />
              </SettingsRow>

              <SettingsRow
                label={t('settings.preferences.drawModInterfaces.label')}
                description={t('settings.preferences.drawModInterfaces.description')}
              >
                <Switch
                  checked={drawMods}
                  onCheckedChange={(checked) => void saveClaudeDefaults(
                    { drawModInterfaces: checked },
                    t(checked ? 'settings.preferences.drawModInterfaces.on' : 'settings.preferences.drawModInterfaces.off'),
                  )}
                  disabled={disabled}
                />
              </SettingsRow>

              <SettingsRow
                label={t('settings.preferences.modDevFolders.label')}
                description={t('settings.preferences.modDevFolders.description')}
                footer={modDevFolders.length > 0 ? (
                  <ul className="mt-2 space-y-1">
                    {modDevFolders.map((folder) => (
                      <li key={folder} className="flex items-center gap-2 rounded-md bg-muted/50 px-2 py-1 text-xs">
                        <span className="min-w-0 flex-1 truncate font-mono" title={folder}>{folder}</span>
                        <IconButton
                          size="xs"
                          aria-label={t('settings.preferences.modDevFolders.remove', { folder })}
                          disabled={disabled}
                          onClick={() => void saveClaudeDefaults({ modDevFolders: modDevFolders.filter((f) => f !== folder) }, t('settings.preferences.modDevFolders.updated'))}
                        >
                          <X />
                        </IconButton>
                      </li>
                    ))}
                  </ul>
                ) : undefined}
              >
                <Button
                  size="sm"
                  variant="outline"
                  disabled={disabled}
                  onClick={async () => {
                    const folder = await window.app.selectFolder()
                    if (folder && !modDevFolders.includes(folder)) {
                      await saveClaudeDefaults({ modDevFolders: [...modDevFolders, folder] }, t('settings.preferences.modDevFolders.updated'))
                    }
                  }}
                >
                  {t('settings.preferences.modDevFolders.add')}
                </Button>
              </SettingsRow>
            </>
          )}
        </SettingsSection>
      )}
    </div>
  )
}

/** OpenCode declares no permission modes; say where its permissions come from instead. */
function OpenCodeNativePermissionsNote() {
  const { t } = useTranslation()
  return <p className="text-sm text-muted-foreground">{t('chat.opencode.nativePermissions')}</p>
}

function AntigravityDefaultProviderRow() {
  const { t } = useTranslation()
  const [accounts, setAccounts] = useState<AntigravityAccountSummary[]>([])
  const [savingAccount, setSavingAccount] = useState(false)

  useEffect(() => {
    if (typeof window.app?.antigravityAuth !== 'function') return
    let cancelled = false
    const refresh = () => {
      void window.app.antigravityAuth({ action: 'list' })
        .then((snapshot) => {
          if (!cancelled && Array.isArray(snapshot?.accounts)) {
            setAccounts(snapshot.accounts)
          }
        })
        .catch(() => {})
    }
    refresh()
    window.addEventListener('antigravity-accounts-changed', refresh)
    return () => {
      cancelled = true
      window.removeEventListener('antigravity-accounts-changed', refresh)
    }
  }, [])

  const defaultAccount = accounts.find((a) => a.isDefault)
  const accountLabel = (account: AntigravityAccountSummary) =>
    account.label || account.email || (account.isCliDefault ? t('antigravityAuth.cliAccountLabel') : account.id.slice(0, 8))

  const handleAccountSelect = async (accountId: string) => {
    setSavingAccount(true)
    try {
      if (defaultAccount?.id !== accountId) {
        const snapshot = await window.app.antigravityAuth({ action: 'setDefault', accountId })
        if (Array.isArray(snapshot?.accounts)) setAccounts(snapshot.accounts)
        window.dispatchEvent(new Event('antigravity-accounts-changed'))
      }
      const { bindings, clearBinding } = useSettingsStore.getState()
      if (bindings.some((binding) => binding.consumer === 'chat:antigravity')) {
        await clearBinding('chat:antigravity')
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      setSavingAccount(false)
    }
  }

  return (
    <DefaultProviderRow
      consumer="chat:antigravity"
      title={t('settings.preferences.defaultProvider.label')}
      description={t('settings.preferences.defaultProvider.description')}
      fallback={<ProviderOptionLabel brandKey="antigravity" />}
      disabled={savingAccount}
      fallbackChoices={{
        selectedId: defaultAccount?.id,
        onSelect: (id) => { void handleAccountSelect(id) },
        options: accounts.filter((a) => a.signedIn).map((account) => ({
          id: account.id,
          label: <SubscriptionAccountOptionLabel brandKey="antigravity" name={accountLabel(account)} />,
        })),
      }}
    />
  )
}

export function PreferencesPage({
  provider,
  acpAgentId,
}: {
  provider?: SettingsProvider
  acpAgentId?: string | null
} = {}) {
  const storeProvider = useAppStore((s) => s.settingsProvider)
  const settingsProvider = provider ?? storeProvider
  const { t } = useTranslation()

  if (settingsProvider === 'codex') return <CodexPreferencesPage />
  if (settingsProvider === 'claude') return <ClaudePreferencesPage />
  if (settingsProvider === 'dsh') {
    return (
      <HarnessPreferencesPage harnessId="dsh">
        <DefaultProviderRow
          consumer="chat:dsh"
          title={t('settings.preferences.defaultProvider.label')}
          description={t('settings.preferences.defaultProvider.description')}
          fallback={<ProviderOptionLabel brandKey="deepseek" />}
          allowClear={false}
        />
        <DshSubagentModelsSettings />
      </HarnessPreferencesPage>
    )
  }
  if (settingsProvider === 'opencode') {
    return (
      <HarnessPreferencesPage harnessId="opencode">
        <OpenCodeNativePermissionsNote />
      </HarnessPreferencesPage>
    )
  }
  const Extra = resolveHarnessControls(settingsProvider, { acpAgentId })?.controls.PreferencesExtra
  return (
    <HarnessPreferencesPage harnessId={settingsProvider} acpAgentId={acpAgentId}>
      {settingsProvider === 'acp-antigravity' && <AntigravityDefaultProviderRow />}
      {Extra ? <Extra acpAgentId={acpAgentId} /> : null}
    </HarnessPreferencesPage>
  )
}
