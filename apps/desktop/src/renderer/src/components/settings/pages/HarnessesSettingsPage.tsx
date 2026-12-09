import { CONFIG_TAB_META, configTabsFor } from '../harnesses-settings/harness-config-tabs'
import { SettingsEmptyState } from '../SettingsEmptyState'
import { SettingsProjectSelector } from '../SettingsTargetMenu'
/**
 * Settings → Harnesses — Provider-style Enabled/Disabled list + detail.
 * Claude/Codex/Cursor detail uses tabs (preferences / skills / MCP / …) and reuses
 * the existing settings page components under the active tab.
 */

import {
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'
import { useTranslation } from 'react-i18next'
import AntigravityText from '@lobehub/icons/es/Antigravity/components/Text'
import CodexText from '@lobehub/icons/es/Codex/components/Text'
import CursorText from '@lobehub/icons/es/Cursor/components/Text'
import DeepSeekText from '@lobehub/icons/es/DeepSeek/components/Text'
import GrokText from '@lobehub/icons/es/Grok/components/Text'
import OpenCodeText from '@lobehub/icons/es/OpenCode/components/Text'
import { toast } from 'sonner'
import {
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core'
import { arrayMove } from '@dnd-kit/sortable'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@superone/ui/components/ui/tabs'
import { acpAgentIdForHarness, isAcpProtocolHarness, isAntigravityAcpAgent, isGrokAcpAgent, resolveLegacyHarnessId } from '@superone/shared/acp-brand'
import type { AcpAgentDescriptor } from '@superone/shared/agent-types'
import {
  isExternalCliHarnessId,
  type ExternalCliHarnessId,
  type ExternalCliUpdateInfo,
} from '@superone/shared/environment/external-cli-install'
import { suggestionHarnessKey } from '@superone/shared/suggestion-harness-order'
import { refreshAcpResourcesAfterToggle } from '@/harness-ui/acp/refresh-after-toggle'
import { useChatStore } from '@/stores/chat'
import { useAppStore, type HarnessConfigSection } from '@/stores/app'
import { ClaudeCodeTextInline } from '@/components/settings/harnesses-settings/ClaudeCodeTextInline'
import { AgentsPage } from '../harnesses-settings/AgentsPage'
import { SkillsPage } from '../harnesses-settings/SkillsPage'
import { McpPage } from '../harnesses-settings/McpPage'
import { HooksPage } from '../harnesses-settings/HooksPage'
import { PluginsPage } from '../plugins/PluginsPage'
import { DshPluginsPage } from '../plugins/DshPluginsPage'
import { PreferencesPage } from '../preferences/PreferencesPage'
import { CursorAuthSettings, type CursorSettingsSection } from '../harnesses-settings/CursorAuthSettings'
import { GrokAuthSettings } from '../harnesses-settings/GrokAuthSettings'
import { AntigravityAuthSettings } from '../harnesses-settings/AntigravityAuthSettings'
import { HarnessPreferencesPage } from '../preferences/SessionDefaultsSection'
import type { CliInstallUiState } from '../harnesses-settings/ExternalCliInstallBlock'
import {
  buildHarnessListItems,
  HarnessDetailHeaderAndStatus,
  HarnessesSidebar,
  type CatalogRow,
  type ListItem,
  type ProgressState,
} from '../harnesses-settings/HarnessesSettingsParts'
import {
  sortHarnessItemsByOrder,
  useHarnessesCatalogState,
} from '../harnesses-settings/use-harnesses-catalog'

const EMPTY_ACP: AcpAgentDescriptor[] = []

/** Tabs whose pages read files under a project path, so a remote target needs a node project first. */
const RESOURCE_SECTIONS: ReadonlySet<HarnessConfigSection> = new Set(['agents', 'skills', 'mcp', 'hooks', 'plugins'])

export function listKeyForSettingsProvider(provider: string): string {
  return resolveLegacyHarnessId(provider) ?? provider
}

/** True when the nested harness tab is one of Cursor's config pages. */
function isCursorSettingsSection(section: HarnessConfigSection): section is CursorSettingsSection {
  return (
    section === 'account'
    || section === 'preferences'
    || section === 'models'
    || section === 'cloud'
  )
}

/** Suggestion-key used for harnessOrder / ChatSuggestions ranking. */
function orderKeyForItem(item: ListItem): string {
  return suggestionHarnessKey(item.provider)
}

/**
 * LobeHub brand Text wordmark for detail header (no icon).
 * All brands share the same `size` (SVG height). LobeHub Text icons use a
 * 24-tall viewBox; ClaudeCodeTextInline is normalized to the same canvas.
 */
function HarnessBrandTitle({
  provider,
  acpAgentId,
  label,
  size = 32,
}: {
  provider: ListItem['provider']
  acpAgentId?: string | null
  label: string
  size?: number
}) {
  const wrap = (node: ReactNode) => (
    <span className="inline-flex shrink-0 items-center text-foreground leading-none">
      {node}
    </span>
  )

  if (provider === 'claude') {
    return wrap(<ClaudeCodeTextInline size={size} />)
  }
  if (provider === 'codex') {
    return wrap(<CodexText size={size} />)
  }
  if (provider === 'opencode') {
    return wrap(<OpenCodeText size={size} />)
  }
  if (provider === 'cursor') {
    return wrap(<CursorText size={size} />)
  }
  if (provider === 'dsh') {
    return wrap(<DeepSeekText size={size} />)
  }
  if (isAcpProtocolHarness(provider)) {
    const agentId = acpAgentId ?? acpAgentIdForHarness(provider)
    if (isGrokAcpAgent(agentId)) return wrap(<GrokText size={size} />)
    if (isAntigravityAcpAgent(agentId)) return wrap(<AntigravityText size={size} />)
  }
  return (
    <span
      className="truncate font-semibold leading-none text-foreground"
      style={{ fontSize: size * 0.75 }}
    >
      {label}
    </span>
  )
}

export function HarnessesSettingsPage() {
  const { t } = useTranslation()
  const {
    catalog,
    catalogById,
    loading,
    busyKey,
    setBusyKey,
    error,
    setError,
    progress,
    cliInstalls,
    cliUpdates,
    checkingCliUpdates,
    authRefreshSeq,
    harnessOrder,
    setHarnessOrder,
    savingOrder,
    refreshCatalog,
    checkCliUpdates,
    isItemEnabled,
    installExternalCli,
    persistEnabledOrder,
  } = useHarnessesCatalogState(orderKeyForItem)

  const [selectedKey, setSelectedKey] = useState<string | null>(() => {
    const { harnessListFocusKey: focusKey, settingsProvider: provider } = useAppStore.getState()
    return focusKey ?? listKeyForSettingsProvider(provider)
  })

  const grokAgents = useChatStore((s) => s.harnessResources['acp-grok']?.agents ?? EMPTY_ACP)
  const antiAgents = useChatStore((s) => s.harnessResources['acp-antigravity']?.agents ?? EMPTY_ACP)
  const initializeHarness = useChatStore((s) => s.initializeHarness)
  const settingsProvider = useAppStore((s) => s.settingsProvider)
  const setSettingsProvider = useAppStore((s) => s.setSettingsProvider)
  const harnessConfigSection = useAppStore((s) => s.harnessConfigSection)
  const setHarnessConfigSection = useAppStore((s) => s.setHarnessConfigSection)
  const harnessListFocusKey = useAppStore((s) => s.harnessListFocusKey)
  const remote = useAppStore((s) => s.settingsTarget.connectionId !== 'local')

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
  )

  useEffect(() => {
    void initializeHarness('acp-grok')
    void initializeHarness('acp-antigravity')
  }, [initializeHarness])

  // Deep links (MCP popup / sandbox → preferences) land with a config section;
  // keep the list selection aligned with settingsProvider.
  const [alignedFor, setAlignedFor] = useState<{ section: typeof harnessConfigSection; provider: typeof settingsProvider } | null>(null)
  if (!alignedFor || alignedFor.section !== harnessConfigSection || alignedFor.provider !== settingsProvider) {
    setAlignedFor({ section: harnessConfigSection, provider: settingsProvider })
    if (harnessConfigSection) setSelectedKey(listKeyForSettingsProvider(settingsProvider))
  }

  // Chat "Re-enable" (and similar) open this page with a specific row focused.
  // Applied after the alignment above so a focused row wins, then consumed.
  const [appliedFocusKey, setAppliedFocusKey] = useState<string | null>(null)
  if (appliedFocusKey !== harnessListFocusKey) {
    setAppliedFocusKey(harnessListFocusKey)
    if (harnessListFocusKey) setSelectedKey(harnessListFocusKey)
  }
  useEffect(() => {
    if (harnessListFocusKey) useAppStore.setState({ harnessListFocusKey: null })
  }, [harnessListFocusKey])

  const items = useMemo((): ListItem[] => {
    const agents = [...grokAgents, ...antiAgents].filter((a) => a.id !== 'opencode')
    const all = buildHarnessListItems(agents, t)
    // A remote target lists only harnesses with settings that node stores.
    return remote ? all.filter((i) => configTabsFor(i.configProvider, true) !== null) : all
  }, [antiAgents, grokAgents, t, remote])

  // Enablement and order are this machine's catalog; a remote target shows its harnesses as one list.
  const enabledItems = useMemo(
    () => remote ? items : sortHarnessItemsByOrder(items.filter(isItemEnabled), harnessOrder, orderKeyForItem),
    [items, isItemEnabled, harnessOrder, remote],
  )
  const disabledItems = useMemo(
    () => remote ? [] : items.filter((i) => !isItemEnabled(i)),
    [items, isItemEnabled, remote],
  )
  const selected = items.find((i) => i.key === selectedKey) ?? items[0] ?? null
  const enabledOrderIds = useMemo(() => enabledItems.map((i) => i.key), [enabledItems])

  async function setEnabled(item: ListItem, enabled: boolean): Promise<void> {
    if (isItemEnabled(item) === enabled) return
    setBusyKey(item.key)
    setError('')
    try {
      if (enabled) {
        await window.app.enableHarness({ harnessId: item.catalogId })
        toast.success(t('settings.harnesses.enabled', { id: item.label }))
      } else {
        await window.app.disableHarness(item.catalogId)
        toast.success(t('settings.harnesses.disabled', { id: item.label }))
      }
      await refreshCatalog()
      const refreshedAcp = await refreshAcpResourcesAfterToggle(item.provider, item.acpAgentId, enabled)
      if (!refreshedAcp && enabled) {
        void useChatStore.getState().initializeHarness(item.provider, { force: true })
      }
      // Keep explicit order: newly enabled keys append; disabled keys stay so
      // re-enable restores rank. Only when the user has set a manual order.
      if (harnessOrder.length > 0) {
        const key = orderKeyForItem(item)
        if (enabled && !harnessOrder.includes(key)) {
          const nextOrder = [...harnessOrder, key]
          setHarnessOrder(nextOrder)
          const result = await window.app.saveAppSettings({ harnessOrder: nextOrder })
          setHarnessOrder(Array.isArray(result.harnessOrder) ? result.harnessOrder : nextOrder)
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      // Catalog enable/disable already surfaces the message via install progress
      // + catalog diagnostic in the detail pane — only toast here to avoid triplicates.
      toast.error(msg)
      await refreshCatalog()
    } finally {
      setBusyKey(null)
    }
  }

  function selectItem(item: ListItem): void {
    setSelectedKey(item.key)
    if (item.configProvider) {
      setSettingsProvider(item.configProvider)
      const tabs = configTabsFor(item.configProvider, remote) ?? []
      // Keep current tab when switching harnesses if it exists on both;
      // otherwise fall back to the first tab.
      const next =
        harnessConfigSection && tabs.includes(harnessConfigSection)
          ? harnessConfigSection
          : (tabs[0] ?? 'preferences')
      setHarnessConfigSection(next)
    } else {
      setHarnessConfigSection(null)
    }
  }

  function handleEnabledDragEnd(event: DragEndEvent): void {
    const { active, over } = event
    if (!over || active.id === over.id) return
    const oldIndex = enabledItems.findIndex((i) => i.key === active.id)
    const newIndex = enabledItems.findIndex((i) => i.key === over.id)
    if (oldIndex < 0 || newIndex < 0 || oldIndex === newIndex) return
    if (remote) return
    const nextEnabled = arrayMove(enabledItems, oldIndex, newIndex)
    void persistEnabledOrder(nextEnabled)
  }

  return (
    <div className="flex h-full min-h-0">
      <HarnessesSidebar
        loading={loading}
        hasCatalog={catalog !== null}
        busyKey={busyKey}
        savingOrder={savingOrder}
        selectedKey={selectedKey}
        enabledItems={enabledItems}
        disabledItems={disabledItems}
        enabledOrderIds={enabledOrderIds}
        catalogById={catalogById}
        cliUpdates={cliUpdates}
        sensors={sensors}
        onRefresh={() => {
          void refreshCatalog()
          void checkCliUpdates({ force: true })
        }}
        onSelectItem={selectItem}
        onDragEnd={handleEnabledDragEnd}
      />

      {selected ? (
        // Stable gutter: User↔Project height changes must not toggle the scrollbar and jank width.
        <div className="min-h-0 min-w-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]">
          <div className="px-7 pt-5 pb-8">
            <div className="mx-auto max-w-3xl">
              {error && selected.kind !== 'catalog' ? (
                <p className="mb-4 text-sm break-words text-error">{error}</p>
              ) : null}
              <HarnessDetail
                key={selected.key}
                item={selected}
                catalog={selected.kind === 'catalog' ? catalogById.get(selected.catalogId) : undefined}
                enabled={isItemEnabled(selected)}
                busy={busyKey === selected.key}
                progress={
                  selected.kind === 'catalog' ? progress[selected.catalogId] : undefined
                }
                cliInstall={
                  selected.kind === 'catalog' ? cliInstalls[selected.catalogId] : undefined
                }
                cliUpdate={
                  selected.kind === 'catalog' && isExternalCliHarnessId(selected.catalogId)
                    ? cliUpdates[selected.catalogId]
                    : undefined
                }
                checkingCliUpdates={checkingCliUpdates}
                authRefreshSeq={authRefreshSeq}
                configSection={harnessConfigSection}
                remote={remote}
                onEnabledChange={(v) => void setEnabled(selected, v)}
                onInstallCli={(harnessId) => installExternalCli(selected, harnessId)}
                onCheckCliUpdates={(harnessId) =>
                  checkCliUpdates({ harnessIds: [harnessId], force: true })
                }
                onConfigSectionChange={(section) => {
                  if (selected.configProvider) setSettingsProvider(selected.configProvider)
                  setHarnessConfigSection(section)
                }}
                onRefresh={() => void refreshCatalog()}
              />
            </div>
          </div>
        </div>
      ) : (
        <div className="flex min-w-0 flex-1 items-center justify-center">
          <p className="text-sm text-muted-foreground">{t('settings.harnesses.selectHint')}</p>
        </div>
      )}
    </div>
  )
}

function HarnessDetail({
  item,
  catalog,
  enabled,
  busy,
  progress,
  cliInstall,
  cliUpdate,
  checkingCliUpdates,
  authRefreshSeq,
  configSection,
  remote,
  onEnabledChange,
  onInstallCli,
  onCheckCliUpdates,
  onConfigSectionChange,
  onRefresh,
}: {
  item: ListItem
  catalog?: CatalogRow
  enabled: boolean
  busy: boolean
  progress?: ProgressState
  cliInstall?: CliInstallUiState
  cliUpdate?: ExternalCliUpdateInfo
  checkingCliUpdates?: boolean
  authRefreshSeq: number
  configSection: HarnessConfigSection | null
  remote: boolean
  onEnabledChange: (enabled: boolean) => void
  onInstallCli: (harnessId: ExternalCliHarnessId) => Promise<void>
  onCheckCliUpdates: (harnessId: ExternalCliHarnessId) => Promise<void>
  onConfigSectionChange: (section: HarnessConfigSection) => void
  onRefresh?: () => void
}) {
  const { t } = useTranslation()
  const acpAgentId = item.acpAgentId
  const configTabs = configTabsFor(item.configProvider, remote)
  // Without a node project, the resource tabs would read this machine's files.
  const needsRemoteProject = useAppStore((s) => remote && s.settingsTarget.projectPath === null)
  const activeTab =
    configTabs && configSection && configTabs.includes(configSection)
      ? configSection
      : (configTabs?.[0] ?? 'preferences')

  // SDK harnesses (claude/codex/opencode): runtime path is internal. ACP harnesses
  // (Grok, experimental agents): show launch command for verify/debug.
  const showCommand = !!catalog?.command && isAcpProtocolHarness(item.provider)

  return (
    <div className="flex flex-col gap-5">
      {remote ? (
        // Install, enable and CLI status describe this machine, not the remote target.
        <HarnessBrandTitle provider={item.provider} acpAgentId={acpAgentId} label={item.label} size={22} />
      ) : (
        <HarnessDetailHeaderAndStatus
          item={item}
          catalog={catalog}
          enabled={enabled}
          busy={busy}
          progress={progress}
          cliInstall={cliInstall}
          cliUpdate={cliUpdate}
          checkingCliUpdates={checkingCliUpdates}
          showCommand={showCommand}
          brandTitle={(
            <HarnessBrandTitle
              provider={item.provider}
              acpAgentId={acpAgentId}
              label={item.label}
              size={22}
            />
          )}
          onEnabledChange={onEnabledChange}
          onInstallCli={onInstallCli}
          onCheckCliUpdates={onCheckCliUpdates}
        />
      )}

      {configTabs ? (
        <Tabs
          value={activeTab}
          onValueChange={(v) => onConfigSectionChange(v as HarnessConfigSection)}
          className="flex min-h-0 flex-col gap-5"
        >
          <TabsList className="h-auto min-h-10 w-full flex-wrap justify-start gap-1 p-1">
            {configTabs.map((section) => {
              const meta = CONFIG_TAB_META[section]
              const TabIcon = meta.icon
              return (
                <TabsTrigger
                  key={section}
                  value={section}
                  className="gap-1.5 px-3 py-2 text-xs"
                >
                  <TabIcon className="size-3.5 shrink-0" />
                  {t(meta.labelKey)}
                </TabsTrigger>
              )
            })}
          </TabsList>
          {item.provider === 'cursor' ? (
            // Cursor keeps its own settings component; its session defaults are
            // composed above it rather than duplicated inside it.
            <div className="space-y-5">
              {activeTab === 'preferences' && <HarnessPreferencesPage harnessId="cursor" />}
              <CursorAuthSettings
                section={isCursorSettingsSection(activeTab) ? activeTab : 'account'}
                onAuthChanged={onRefresh}
              />
            </div>
          ) : (
            configTabs.map((section) => (
              <TabsContent key={section} value={section} className="mt-0 min-h-0 outline-none">
                {section === 'preferences' && (
                  <PreferencesPage provider={item.configProvider} acpAgentId={acpAgentId} />
                )}
                {section === 'account' && item.configProvider && isAcpProtocolHarness(item.configProvider) && (
                  isAntigravityAcpAgent(acpAgentId)
                    ? <AntigravityAuthSettings key={authRefreshSeq} onAuthChanged={onRefresh} />
                    : <GrokAuthSettings key={authRefreshSeq} onAuthChanged={onRefresh} />
                )}
                {RESOURCE_SECTIONS.has(section) && needsRemoteProject ? <RemoteProjectPrompt /> : (
                  <>
                    {section === 'agents' && <AgentsPage />}
                    {section === 'skills' && <SkillsPage />}
                    {section === 'mcp' && <McpPage />}
                    {section === 'hooks' && <HooksPage />}
                    {/* dsh's plugin surface is its own: third-party cordis plugins, not
                        the Claude/Codex marketplace this page otherwise shows. */}
                    {section === 'plugins'
                      && (item.provider === 'dsh' ? <DshPluginsPage /> : <PluginsPage />)}
                  </>
                )}
              </TabsContent>
            ))
          )}
        </Tabs>
      ) : null}
    </div>
  )
}

function RemoteProjectPrompt() {
  const { t } = useTranslation()
  return (
    <div className="flex flex-col gap-4">
      <div className="flex justify-end">
        <SettingsProjectSelector />
      </div>
      <SettingsEmptyState title={t('settings.layout.target.remoteNoProjectHint')} />
    </div>
  )
}
