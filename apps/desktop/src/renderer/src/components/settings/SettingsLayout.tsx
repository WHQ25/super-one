import { lazy, Suspense, useEffect, useRef } from 'react'
import { SlotList, useSlotList, useSlotVersion } from '@superone/ui-slots/react'
import { PluginSlotErrorBoundary } from '@/lib/ui-slots'
import { ArrowLeft, BarChart3, Bot, Brain, Code2, Cpu, Globe, HardDrive, LayoutGrid, Loader2, MousePointer2, Paintbrush, Settings, Smartphone, SquareTerminal } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { SettingsTab } from '@/stores/app'
import { useAppStore } from '@/stores/app'
import { ProvidersPage } from './pages/ProvidersPage'
import { RemotePage } from './pages/RemotePage'
import { AppsSettingsPage } from './pages/AppsSettingsPage'
import { AppSettingsPage } from './pages/AppSettingsPage'
import { AppearancePage } from './pages/AppearancePage'
import { StorageSettingsPage } from './pages/StorageSettingsPage'
import { BrowserSettingsPage } from './pages/BrowserSettingsPage'
import { ComputerUseSettingsPage } from './pages/ComputerUseSettingsPage'
import { HarnessesSettingsPage } from './pages/HarnessesSettingsPage'
import { TerminalSettingsPage } from './pages/TerminalSettingsPage'
import { EditorSettingsPage } from './pages/EditorSettingsPage'
import { SettingsNavGroup, SettingsNavItem } from './SettingsNav'
import { SettingsAccessDenied, SettingsTargetMenu, useUnmanageableTarget } from './SettingsTargetMenu'
import { useProviderScopeSync } from '@/hooks/useProviderScopeSync'
import { isComputerUseSupportedPlatform } from '@superone/shared/mention-capabilities'

const BotsPage = lazy(() => import('./pages/BotsPage').then((m) => ({ default: m.BotsPage })))

const UsagePage = lazy(() => import('./pages/UsagePage').then((m) => ({ default: m.UsagePage })))

/**
 * `remote` marks pages that read and write the settings target machine; the rest
 * configure this desktop only and are hidden while a remote node is targeted.
 */
const tabGroups = [
  {
    labelKey: 'settings.layout.groups.app',
    tabs: [
      { id: 'app-settings' as const, labelKey: 'settings.layout.tabs.general', icon: Settings },
      { id: 'appearance' as const, labelKey: 'settings.layout.tabs.appearance', icon: Paintbrush },
      { id: 'storage' as const, labelKey: 'settings.layout.tabs.storage', icon: HardDrive },
      { id: 'usage' as const, labelKey: 'settings.layout.tabs.usage', icon: BarChart3, remote: true },
    ],
  },
  {
    labelKey: 'settings.layout.groups.agent',
    tabs: [
      { id: 'providers' as const, labelKey: 'settings.layout.tabs.providers', icon: Brain, remote: true },
      { id: 'harnesses' as const, labelKey: 'settings.layout.tabs.harnesses', icon: Cpu, remote: true },
      { id: 'bots' as const, labelKey: 'settings.layout.tabs.bots', icon: Bot },
    ],
  },
  {
    labelKey: 'settings.layout.groups.capabilities',
    tabs: [
      { id: 'browser' as const, labelKey: 'settings.layout.tabs.browser', icon: Globe },
      { id: 'computer-use' as const, labelKey: 'settings.layout.tabs.computerUse', icon: MousePointer2 },
      { id: 'terminal' as const, labelKey: 'settings.layout.tabs.terminal', icon: SquareTerminal },
      { id: 'editor' as const, labelKey: 'settings.layout.tabs.editor', icon: Code2 },
      { id: 'apps' as const, labelKey: 'settings.layout.tabs.apps', icon: LayoutGrid },
    ],
  },
  {
    labelKey: 'settings.layout.groups.connections',
    tabs: [
      { id: 'remote' as const, labelKey: 'settings.layout.tabs.remote', icon: Smartphone },
    ],
  },
]

export function SettingsLayout() {
  const { t } = useTranslation()
  const settingsTab = useAppStore((s) => s.settingsTab)
  const pendingSettingsSection = useAppStore((s) => s.pendingSettingsSection)
  const clearPendingSettingsSection = useAppStore((s) => s.clearPendingSettingsSection)
  const botsEnabled = useAppStore((s) => s.experimentalBotsEnabled)
  const setSettingsTab = useAppStore((s) => s.setSettingsTab)
  const navigateTo = useAppStore((s) => s.navigateTo)
  const contentRef = useRef<HTMLDivElement>(null)
  const remoteTarget = useAppStore((s) => s.settingsTarget.connectionId !== 'local')
  const unmanageable = useUnmanageableTarget()
  useProviderScopeSync()
  const computerUseSupported = isComputerUseSupportedPlatform(window.app.platform)
  const settingsPageEntries = useSlotList('shell.settings.pages')
  const settingsSlotVersion = useSlotVersion('shell.settings.pages')
  const visibleGroups = tabGroups
    .map((group) => ({
      ...group,
      tabs: group.tabs.filter((tab) =>
        (computerUseSupported || tab.id !== 'computer-use')
        && (botsEnabled || tab.id !== 'bots')
        && (!remoteTarget || ('remote' in tab && tab.remote))),
    }))
    .filter((group) => group.tabs.length > 0)
  const visibleTabs = new Set<string>(visibleGroups.flatMap((g) => g.tabs.map((tab) => tab.id)))
  const resolvedSettingsTab =
    (settingsTab as string) === 'environments' || (settingsTab as string) === 'devices' ? 'remote' : settingsTab
  const builtInTab = tabGroups.some((g) => g.tabs.some((tab) => tab.id === resolvedSettingsTab))
  const fallbackTab = visibleGroups[0].tabs[0].id
  const activeSettingsTab =
    (builtInTab && !visibleTabs.has(resolvedSettingsTab))
      || (!builtInTab && (remoteTarget || settingsPageEntries.length === 0))
      ? fallbackTab
      : resolvedSettingsTab

  useEffect(() => {
    if (!pendingSettingsSection) return
    let cancelled = false
    let attempts = 0
    let highlightTimer: ReturnType<typeof setTimeout> | undefined
    let highlightedEl: HTMLElement | null = null

    const tryScroll = () => {
      if (cancelled) return
      const container = contentRef.current
      const escaped = CSS.escape(pendingSettingsSection)
      const row = container?.querySelector<HTMLElement>(`[data-settings-row="${escaped}"]`)
      const section = row ?? container?.querySelector<HTMLElement>(`[data-settings-section="${escaped}"]`)
      if (section) {
        section.scrollIntoView({ behavior: 'smooth', block: 'center' })
        const target = row ?? section.querySelector<HTMLElement>('[data-settings-card]') ?? section
        target.classList.add('ring-2', 'ring-primary/60', 'rounded-md', 'transition-shadow', 'duration-300')
        highlightedEl = target
        clearPendingSettingsSection()
        highlightTimer = setTimeout(() => {
          target.classList.remove('ring-2', 'ring-primary/60', 'rounded-md')
        }, 1600)
        return
      }
      attempts += 1
      if (attempts < 20) {
        requestAnimationFrame(tryScroll)
      } else {
        clearPendingSettingsSection()
      }
    }

    const frame = requestAnimationFrame(tryScroll)
    return () => {
      cancelled = true
      cancelAnimationFrame(frame)
      if (highlightTimer) clearTimeout(highlightTimer)
      highlightedEl?.classList.remove('ring-2', 'ring-primary/60', 'rounded-md')
    }
  }, [activeSettingsTab, pendingSettingsSection, clearPendingSettingsSection])

  return (
    <div className="flex flex-1 overflow-hidden">
      <div className="flex w-64 shrink-0 flex-col border-r border-border px-2.5 pt-1 pb-3">
        <SettingsNavItem
          icon={<ArrowLeft className="size-4 shrink-0" />}
          onClick={() => navigateTo('main')}
        >
          {t('common.back')}
        </SettingsNavItem>

        <nav className="flex min-h-0 flex-1 flex-col overflow-y-auto">
          {visibleGroups.map((group) => (
            <SettingsNavGroup key={group.labelKey} label={t(group.labelKey)}>
              {group.tabs
                .map((tab) => (
                  <SettingsNavItem
                    key={tab.id}
                    selected={activeSettingsTab === tab.id}
                    icon={<tab.icon className="size-4 shrink-0" />}
                    onClick={() => setSettingsTab(tab.id)}
                  >
                    {t(tab.labelKey)}
                  </SettingsNavItem>
                ))}
            </SettingsNavGroup>
          ))}
          {!remoteTarget && (
            <PluginSlotErrorBoundary resetKey={String(settingsSlotVersion)} fallback={null}>
              <SlotList name="shell.settings.pages" props={{ area: 'nav', activeTab: activeSettingsTab, onSelectTab: (tabId) => setSettingsTab(tabId as SettingsTab) }} />
            </PluginSlotErrorBoundary>
          )}
        </nav>
        <SettingsTargetMenu />
      </div>

      <div ref={contentRef} className="min-w-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]">
        {!remoteTarget && (
          <PluginSlotErrorBoundary resetKey={`${activeSettingsTab}:${settingsSlotVersion}`} fallback={null}>
            <SlotList name="shell.settings.pages" props={{ area: 'content', activeTab: activeSettingsTab, onSelectTab: (tabId) => setSettingsTab(tabId as SettingsTab) }} />
          </PluginSlotErrorBoundary>
        )}
        {unmanageable ? <SettingsAccessDenied name={unmanageable.label} /> : <>
        {activeSettingsTab === 'providers' && <ProvidersPage />}
        {activeSettingsTab === 'app-settings' && <AppSettingsPage />}
        {activeSettingsTab === 'appearance' && <AppearancePage />}
        {activeSettingsTab === 'storage' && <StorageSettingsPage />}
        {activeSettingsTab === 'harnesses' && <HarnessesSettingsPage />}
        {activeSettingsTab === 'bots' && <Suspense fallback={<div className="flex h-full items-center justify-center"><Loader2 className="size-5 animate-spin text-muted-foreground" /></div>}><BotsPage onOpenNotifications={() => setSettingsTab('app-settings')} /></Suspense>}
        {activeSettingsTab === 'browser' && <BrowserSettingsPage />}
        {activeSettingsTab === 'computer-use' && <ComputerUseSettingsPage />}
        {activeSettingsTab === 'terminal' && <TerminalSettingsPage />}
        {activeSettingsTab === 'editor' && <EditorSettingsPage />}
        {activeSettingsTab === 'apps' && <AppsSettingsPage />}
        {activeSettingsTab === 'remote' && <RemotePage />}
        {activeSettingsTab === 'usage' && (
          <Suspense fallback={<div className="flex h-full items-center justify-center"><Loader2 className="size-5 animate-spin text-muted-foreground" /></div>}>
            <UsagePage />
          </Suspense>
        )}
        </>}
      </div>
    </div>
  )
}
