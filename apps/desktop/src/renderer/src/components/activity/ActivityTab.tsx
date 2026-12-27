import { mcpAppPresentationIcon } from '@superone/shared/mcp-apps-metadata'
import { useCallback, useLayoutEffect, useSyncExternalStore } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useTranslation } from 'react-i18next'
import type { IDockviewPanelHeaderProps } from 'dockview-core'
import { AudioLines, Blocks, Bot, Bug, Code2, FileDiff, Globe, Hexagon, Maximize, MessageCirclePlus, MessageSquare, MessagesSquare, RotateCw, Route, Settings, Shrink, Smartphone, SquareTerminal, Terminal as TerminalIcon, Volume2, VolumeOff, Waypoints, X } from 'lucide-react'
import { isPowerShellTitle } from '@superone/shared/terminal-title'
import { cn } from '@superone/ui/lib/utils'
import { tabChipClass, TabTitle, TabActionButton } from './ActivityTabChrome'
export { tabChipClass, TabTitle, TabActionButton } from './ActivityTabChrome'
import { getTabFlowLeft } from './sticky-active-tab'
import { isDevAppEntry } from '@superone/shared/miniapp-types'
import { FileIcon } from '@superone/ui/components/icons/file-icon'
import { MiniAppIcon } from '@/components/miniapp/MiniAppIcon'
import { MiniAppDevServerBadge } from '@/components/miniapp/MiniAppDevServerBadge'
import { useMiniAppStore } from '@/stores/miniapp'
import { useToolUiPreviewStore } from '@/stores/miniapp-tool-preview'
import { useBrowserStore } from '@/stores/browser'
import { useActivityPanelStore } from '@/stores/activity-panel'
import { BrowserFavicon } from '@/components/browser/BrowserFavicon'
import { browserSetMuted } from '@/components/browser/browser-host-api'
import { useDeviceTabActions } from '@/components/device/device-tab-actions'
import { deviceFamilyIcon } from '@/components/device/device-icons'
import { ResolvedIcon } from '@/components/chat/composer/resolved-icon'
import { AUTOMATIONS_PANEL_ID, WEBHOOKS_PANEL_ID, closeActivityTerminalTab, closeBrowserTab, closeDeviceTab, closeReviewTab, closeSwarmBoardTab, closeToolUiPreviewTab, closeTrajectoryTab, toggleMaximizedActivityGroup } from '@/lib/activity/activity-panel-api'
import { useTerminalAgentControl } from '@/hooks/useTerminalAgentControl'
import { requestCloseSideChat } from '@/lib/side-chat-actions'
import { useBotForSession } from '@/components/bots/use-active-bot'
import { resolveSessionIcon } from '@superone/ui/components/harness/resolve-session-icon'
import { harnessGlyphStatus, sessionRowStoreSlice } from '@/components/sidebar/session-state-utils'
import { backingAgentName } from '@superone/shared/harness/backing-agent-name'
import { useCodexRealtimeViewStore } from '@/stores/codex-realtime-view'
import { CodexConversationViewToggle } from '@/components/chat/realtime/CodexConversationViewToggle'
import { maximizeBotWorkSession } from '@/stores/bot-session-maximize'
import { useChatStore } from '@/stores/chat'
import { ToolBrandIcon } from '@superone/chat-view/presenters/ToolIcon'
import { useMcpServerIcon } from '@/components/chat/use-mcp-server-icon'
import { getToolDisplay } from '@superone/chat-view/presenters/tool-display'
import { useMcpAppLayout } from '@/stores/mcp-app-layout'

/** Matches the edge fade on `.dv-tabs-container` in dockview-theme.css. */
const TAB_STRIP_EDGE_FADE_PX = 24

/**
 * Keeps the active tab wholly inside the strip. dockview scrolls a newly active
 * tab into view synchronously, but dockview-react fills the tab through a portal
 * that renders later — so it measures an empty tab, sees it "fits", and the real
 * chip then spills past the edge. The tab growing to the active max-width does
 * the same. Watching the tab's size catches both, after layout and before paint.
 */
function useRevealActiveTab(api: IDockviewPanelHeaderProps['api'], active: boolean) {
  useLayoutEffect(() => {
    if (!active) return
    const tab = api.group.element.querySelector<HTMLElement>('.dv-tab[aria-selected="true"]')
    const strip = tab?.parentElement
    if (!tab || !strip) return
    const reveal = () => {
      const flowLeft = getTabFlowLeft(strip, tab)
      const start = flowLeft - TAB_STRIP_EDGE_FADE_PX
      const end = flowLeft + tab.offsetWidth + TAB_STRIP_EDGE_FADE_PX
      if (start < strip.scrollLeft) strip.scrollLeft = Math.max(0, start)
      else if (end > strip.scrollLeft + strip.clientWidth) strip.scrollLeft = end - strip.clientWidth
    }
    const observer = new ResizeObserver(reveal)
    observer.observe(tab)
    return () => observer.disconnect()
  }, [api, active])
}

/** Every tab reads its active state here, which is also what keeps it revealed. */
function useIsActive(api: IDockviewPanelHeaderProps['api']) {
  const subscribe = useCallback((onChange: () => void) => {
    const d = api.onDidActiveChange(onChange)
    return () => d.dispose()
  }, [api])
  const active = useSyncExternalStore(subscribe, () => api.isActive)
  useRevealActiveTab(api, active)
  return active
}

function usePanelTitle(api: IDockviewPanelHeaderProps['api']) {
  const subscribe = useCallback((onChange: () => void) => {
    const d = api.onDidTitleChange(onChange)
    return () => d.dispose()
  }, [api])
  return useSyncExternalStore(subscribe, () => api.title)
}

/**
 * A leading icon that becomes a dismiss button while its row is hovered.
 *
 * The X takes the icon's place rather than sitting beside it, so the row never
 * changes width — and it carries its own round fill, which is what makes it
 * read as a hit target instead of a decoration on the row behind it.
 *
 * `label` names what is being dismissed. It defaults to "Close" for tabs, where
 * the row title already says what would close; anywhere else, say it.
 */
export function HoverCloseSlot({
  children,
  onClose,
  label = 'Close',
}: {
  children: React.ReactNode
  onClose: () => void
  label?: string
}) {
  return (
    <div className="relative size-3.5 shrink-0">
      <div className="absolute inset-0 transition-opacity [div:hover>div>&]:opacity-0">
        {children}
      </div>
      <button
        onClick={(e) => { e.stopPropagation(); onClose() }}
        className="absolute inset-0 flex items-center justify-center rounded-full bg-foreground/15 text-foreground/80 opacity-0 transition-opacity hover:bg-foreground/25 [div:hover>div>&]:opacity-100"
        title={label}
        aria-label={label}
      >
        <X className="size-2.5" strokeWidth={2.5} />
      </button>
    </div>
  )
}

export function FilePreviewTab(props: IDockviewPanelHeaderProps<{ filePath: string }>) {
  const fileName = props.params.filePath.split('/').pop() ?? ''
  const active = useIsActive(props.api)

  return (
    <div className={tabChipClass(active)}>
      <HoverCloseSlot onClose={() => props.api.close()}>
        {fileName && <FileIcon name={fileName} size={14} className="shrink-0" />}
      </HoverCloseSlot>
      <TabTitle>{fileName || 'File'}</TabTitle>
      <MaximizeTabAction api={props.api} active={active} />
    </div>
  )
}

function MaximizeTabAction({ api, active }: { api: IDockviewPanelHeaderProps['api']; active: boolean }) {
  const { t } = useTranslation()
  const maximizedGroupId = useActivityPanelStore((s) => s.maximizedGroupId)
  const maximized = maximizedGroupId === api.group.id
  const Icon = maximized ? Shrink : Maximize
  return (
    <TabActionButton
      active={active}
      onClick={(e) => { e.stopPropagation(); toggleMaximizedActivityGroup(api.id) }}
      title={t(maximized ? 'tooltips.restoreActivityPanel' : 'tooltips.maximizeActivityPanel')}
    >
      <Icon className="size-3 shrink-0" />
    </TabActionButton>
  )
}

export function MiniAppTab(props: IDockviewPanelHeaderProps<{ instanceKey: string; appId: string }>) {
  const { instanceKey, appId } = props.params
  const app = useMiniAppStore((s) => s.apps.find((a) => a.id === appId))
  const closeApp = useMiniAppStore((s) => s.closeApp)
  const devControls = useMiniAppStore((s) => s.devControls[instanceKey])
  const isDev = app?.manifest.isDev === true
  const active = useIsActive(props.api)

  return (
    <div className={tabChipClass(active)}>
      <HoverCloseSlot onClose={() => { void closeApp(instanceKey) }}>
        <MiniAppIcon appId={appId} className="size-3.5 shrink-0" />
      </HoverCloseSlot>
      <TabTitle>{props.api.title}</TabTitle>
      {app && isDevAppEntry(app) && <MiniAppDevServerBadge appId={appId} />}
      {isDev && devControls && (
        <>
          <TabActionButton
            active={active}
            onClick={(e) => { e.stopPropagation(); devControls.reload() }}
            title="Reload"
          >
            <RotateCw className="size-3 shrink-0" />
          </TabActionButton>
          <TabActionButton
            active={active}
            onClick={(e) => { e.stopPropagation(); devControls.openDevTools() }}
            title="Open devtools"
          >
            <Bug className="size-3 shrink-0" />
          </TabActionButton>
        </>
      )}
      <MaximizeTabAction api={props.api} active={active} />
    </div>
  )
}

export function ToolUiPreviewTab(props: IDockviewPanelHeaderProps<{ previewKey: string }>) {
  const { t } = useTranslation()
  const { previewKey } = props.params
  const active = useIsActive(props.api)
  const title = usePanelTitle(props.api)
  const appId = useToolUiPreviewStore((s) => s.previews[previewKey]?.appId)
  const close = () => {
    closeToolUiPreviewTab(previewKey)
    useToolUiPreviewStore.getState().remove(previewKey)
  }
  return (
    <div className={tabChipClass(active)}>
      <HoverCloseSlot onClose={close}>
        {appId ? <MiniAppIcon appId={appId} className="size-3.5 shrink-0" /> : <Bug className="size-3.5 shrink-0" />}
      </HoverCloseSlot>
      <TabTitle>{title || t('activity.toolPreview.title')}</TabTitle>
      {appId && <MiniAppDevServerBadge appId={appId} />}
      <MaximizeTabAction api={props.api} active={active} />
    </div>
  )
}

export function BrowserTab(props: IDockviewPanelHeaderProps<{ browserId: string }>) {
  const { browserId } = props.params
  const active = useIsActive(props.api)
  const state = useBrowserStore((s) => s.tabs[browserId])
  const title = state?.title || 'New Tab'

  return (
    <div className={tabChipClass(active)}>
      <HoverCloseSlot onClose={() => closeBrowserTab(browserId)}>
        <BrowserFavicon
          src={state?.favicon}
          url={state?.url}
          preferSrc
          className="size-3.5 shrink-0"
          fallback={<Globe className="size-3.5 shrink-0" />}
        />
      </HoverCloseSlot>
      <TabTitle>{title}</TabTitle>
      <BrowserAudioToggle browserId={browserId} />
      <MaximizeTabAction api={props.api} active={active} />
    </div>
  )
}

/**
 * Chrome's tab speaker: shown on every tab that is making sound, not just the
 * active one, since finding the noisy tab is the whole point. A muted tab keeps
 * its icon so it stays one click from unmuting.
 */
function BrowserAudioToggle({ browserId }: { browserId: string }) {
  const { t } = useTranslation()
  const audible = useBrowserStore((s) => s.tabs[browserId]?.audible ?? false)
  const muted = useBrowserStore((s) => s.tabs[browserId]?.muted ?? false)
  if (!audible && !muted) return null
  const Icon = muted ? VolumeOff : Volume2
  const label = t(muted ? 'tooltips.unmuteTab' : 'tooltips.muteTab')
  const toggle = (e: React.MouseEvent) => {
    e.stopPropagation()
    if (browserSetMuted(browserId, !muted)) useBrowserStore.getState().patch(browserId, { muted: !muted })
  }
  return (
    <button
      onClick={toggle}
      className="flex size-4 shrink-0 items-center justify-center rounded text-foreground/60 hover:text-foreground"
      title={label}
      aria-label={label}
      aria-pressed={muted}
    >
      <Icon className="size-3 shrink-0" />
    </button>
  )
}

export function TerminalTab(props: IDockviewPanelHeaderProps<{ terminalId: string }>) {
  const active = useIsActive(props.api)
  const title = usePanelTitle(props.api)
  const agentControl = useTerminalAgentControl(props.params.terminalId)
  return (
    <div className={tabChipClass(active)}>
      <HoverCloseSlot onClose={() => closeActivityTerminalTab(props.params.terminalId)}>
        {agentControl
          ? <Bot className="size-3.5 shrink-0" />
          : isPowerShellTitle(title ?? '')
            ? <SquareTerminal className="size-3.5 shrink-0" />
            : <TerminalIcon className="size-3.5 shrink-0" />}
      </HoverCloseSlot>
      <TabTitle>{title || 'Terminal'}</TabTitle>
      <MaximizeTabAction api={props.api} active={active} />
    </div>
  )
}

export function TrajectoryTab(props: IDockviewPanelHeaderProps<{ sessionId: string }>) {
  const { t } = useTranslation()
  const active = useIsActive(props.api)
  const title = usePanelTitle(props.api)
  return (
    <div className={tabChipClass(active)}>
      <HoverCloseSlot onClose={() => closeTrajectoryTab(props.params.sessionId)}>
        <Route className="size-3.5 shrink-0" />
      </HoverCloseSlot>
      <TabTitle>{title || t('trajectory.title')}</TabTitle>
      <MaximizeTabAction api={props.api} active={active} />
    </div>
  )
}

export function SwarmBoardTab(props: IDockviewPanelHeaderProps<{ sessionId: string }>) {
  const { t } = useTranslation()
  const active = useIsActive(props.api)
  const title = usePanelTitle(props.api)
  return (
    <div className={tabChipClass(active)}>
      <HoverCloseSlot onClose={() => closeSwarmBoardTab(props.params.sessionId)}>
        <Hexagon className="size-3.5 shrink-0" />
      </HoverCloseSlot>
      <TabTitle>{title || t('swarmBoard.title')}</TabTitle>
      <MaximizeTabAction api={props.api} active={active} />
    </div>
  )
}

export function DeviceTab(props: IDockviewPanelHeaderProps<{ instanceId: string }>) {
  const { t } = useTranslation()
  const active = useIsActive(props.api)
  const title = usePanelTitle(props.api)
  // Absent until the panel body mounts and registers itself, which is also exactly
  // when there is a device list worth re-reading.
  const actions = useDeviceTabActions((s) => s.byInstance[props.params.instanceId])
  // The device the panel is showing, which is what this tab is FOR. A session can hold
  // two at once, and two tabs both reading "Device" cannot be told apart without
  // clicking one. Falls back only while the panel is empty.
  const device = actions?.device ?? null
  const Icon = device ? deviceFamilyIcon(device.provider, device.kind) : Smartphone
  return (
    <div className={tabChipClass(active)}>
      <HoverCloseSlot onClose={() => closeDeviceTab(props.params.instanceId)}>
        <ResolvedIcon icon={Icon} className="size-3.5 shrink-0" />
      </HoverCloseSlot>
      <TabTitle>{device?.name || title || t('activity.device.title')}</TabTitle>
      {actions && (
        <TabActionButton
          active={active}
          onClick={(e) => { e.stopPropagation(); actions.refresh() }}
          title={t('activity.device.refresh')}
        >
          <RotateCw className={cn('size-3 shrink-0', actions.busy && 'animate-spin')} />
        </TabActionButton>
      )}
      <MaximizeTabAction api={props.api} active={active} />
    </div>
  )
}

export function SideChatTab(props: IDockviewPanelHeaderProps) {
  const { t } = useTranslation()
  const active = useIsActive(props.api)
  const title = usePanelTitle(props.api)
  // Closing is destructive, so the X asks first — `requestCloseSideChat` opens the
  // confirm dialog and only calls back into the dock once the user agrees.
  //
  // No maximize action, unlike every other tab: a side chat only means anything
  // next to the thread it forked from, so covering that thread with it is never
  // what the user wanted.
  return (
    <div className={tabChipClass(active)}>
      <HoverCloseSlot onClose={() => { void requestCloseSideChat() }}>
        <MessageCirclePlus className="size-3.5 shrink-0" />
      </HoverCloseSlot>
      <TabTitle>{title || t('sideChat.title')}</TabTitle>
    </div>
  )
}

/** A Claude Code mod's pane: closing asks the plugin, which may keep it open. */
export function ModPaneTab(props: IDockviewPanelHeaderProps) {
  const active = useIsActive(props.api)
  const title = usePanelTitle(props.api)
  return (
    <div className={tabChipClass(active)}>
      <HoverCloseSlot onClose={() => props.api.close()}>
        <Blocks className="size-3.5 shrink-0" />
      </HoverCloseSlot>
      <TabTitle>{title}</TabTitle>
      <MaximizeTabAction api={props.api} active={active} />
    </div>
  )
}

export function McpAppTab(props: IDockviewPanelHeaderProps<{ appInstanceId: string }>) {
  const key = props.params.appInstanceId
  const owner = useMcpAppLayout(state => state.views[key])
  const server = owner?.app.presentation?.serverTitle ?? owner?.app.binding.server ?? props.api.title
  const fallbackIcon = useMcpServerIcon(owner?.app.binding.server)
  const icon = mcpAppPresentationIcon(owner?.app.presentation) ?? fallbackIcon
  const active = useIsActive(props.api)
  return <div className={tabChipClass(active)}>
    <HoverCloseSlot onClose={() => props.api.close()}>
      <ToolBrandIcon src={icon} alt={server} icon={getToolDisplay(owner?.toolName ?? `mcp__${server}__app`, {}).icon} />
    </HoverCloseSlot>
    <TabTitle>{owner?.app.file?.name ?? (owner?.onClose ? owner.title : undefined) ?? server}</TabTitle>
    <MaximizeTabAction api={props.api} active={active} />
  </div>
}

export function ReviewTab(props: IDockviewPanelHeaderProps) {
  const { t } = useTranslation()
  const active = useIsActive(props.api)
  const title = usePanelTitle(props.api)
  return (
    <div className={tabChipClass(active)}>
      <HoverCloseSlot onClose={() => closeReviewTab(props.api.id)}>
        <FileDiff className="size-3.5 shrink-0" />
      </HoverCloseSlot>
      <TabTitle>{title || t('review.title')}</TabTitle>
      <MaximizeTabAction api={props.api} active={active} />
    </div>
  )
}

export function BotHomeTab(props: IDockviewPanelHeaderProps<{ botId: string }>) {
  const { t } = useTranslation()
  const active = useIsActive(props.api)
  const title = usePanelTitle(props.api)
  return (
    <div className={tabChipClass(active)}>
      <HoverCloseSlot onClose={() => props.api.close()}>
        <Bot className="size-3.5 shrink-0" />
      </HoverCloseSlot>
      <TabTitle>{title || t('activity.launcher.botHome')}</TabTitle>
      <MaximizeTabAction api={props.api} active={active} />
    </div>
  )
}

export function BotSettingsTab(props: IDockviewPanelHeaderProps<{ botId: string }>) {
  const { t } = useTranslation()
  const active = useIsActive(props.api)
  const title = usePanelTitle(props.api)
  return (
    <div className={tabChipClass(active)}>
      <HoverCloseSlot onClose={() => props.api.close()}>
        <Settings className="size-3.5 shrink-0" />
      </HoverCloseSlot>
      <TabTitle>{title ? t('bots.panel.settingsTabTitle', { name: title }) : t('activity.launcher.botSettings')}</TabTitle>
      <MaximizeTabAction api={props.api} active={active} />
    </div>
  )
}

export function BotBehaviorsTab(props: IDockviewPanelHeaderProps<{ botId: string }>) {
  const { t } = useTranslation()
  const active = useIsActive(props.api)
  const title = usePanelTitle(props.api)
  return (
    <div className={tabChipClass(active)}>
      <HoverCloseSlot onClose={() => props.api.close()}>
        <Waypoints className="size-3.5 shrink-0" />
      </HoverCloseSlot>
      <TabTitle>{title || t('settings.bots.behaviors.tabTitle')}</TabTitle>
      <MaximizeTabAction api={props.api} active={active} />
    </div>
  )
}

export function BotActionsTab(props: IDockviewPanelHeaderProps<{ botId: string }>) {
  const { t } = useTranslation()
  const active = useIsActive(props.api)
  const title = usePanelTitle(props.api)
  return (
    <div className={tabChipClass(active)}>
      <HoverCloseSlot onClose={() => props.api.close()}>
        <Code2 className="size-3.5 shrink-0" />
      </HoverCloseSlot>
      <TabTitle>{title || t('settings.bots.behaviors.actionsTabTitle')}</TabTitle>
      <MaximizeTabAction api={props.api} active={active} />
    </div>
  )
}

export function BotSessionTab(
  props: IDockviewPanelHeaderProps<{ projectPath: string; sessionId: string; preferVoiceView?: boolean; readOnly?: boolean }>,
) {
  const { t } = useTranslation()
  const active = useIsActive(props.api)
  const title = usePanelTitle(props.api)
  const projectPath = props.params?.projectPath
  const sessionId = props.params?.sessionId
  const bot = useBotForSession(projectPath, sessionId)
  const sessionMeta = useChatStore(useShallow((s) => {
    const entry = projectPath && sessionId
      ? s.projectSessions[projectPath]?.sessions?.find((x) => x.sessionId === sessionId)
      : undefined
    return {
      title: entry?.title,
      provider: entry?.provider,
      acpAgentId: entry?.acpAgentId,
      isAutomation: entry?.isAutomation,
    }
  }))
  const { status, isUnseen } = useChatStore(useShallow((s) => (
    projectPath && sessionId
      ? sessionRowStoreSlice(s, projectPath, sessionId)
      : { activeSid: null, status: undefined, isUnseen: false }
  )))
  const hasVoiceTimeline = useCodexRealtimeViewStore((s) => Boolean(sessionId && s.sessions[sessionId]?.hasTimeline))
  const voiceView = useCodexRealtimeViewStore((s) => (sessionId ? s.sessions[sessionId]?.view ?? 'realtime' : 'realtime'))
  const showVoiceTabIcons = hasVoiceTimeline || Boolean(props.params?.preferVoiceView)
  const provider = sessionMeta.provider ?? bot?.harnessId
  const acpAgentId = sessionMeta.acpAgentId ?? bot?.acpAgentId
  const HarnessIcon = resolveSessionIcon(provider, acpAgentId)
  const tabAgentName = provider ? backingAgentName({ provider, acpAgentId }) : undefined
  const harnessStatus = harnessGlyphStatus({
    isRunning: status === 'streaming',
    isBackground: status === 'background',
    isUnseen,
    isAutomation: sessionMeta.isAutomation,
  })
  const workTitle = bot?.workSessions?.find((w) => w.sessionId === sessionId)?.title
  const displayTitle = sessionMeta.title || workTitle || title
  return (
    <div className={tabChipClass(active)}>
      <HoverCloseSlot onClose={() => props.api.close()}>
        {showVoiceTabIcons ? (
          voiceView === 'thread'
            ? <MessageSquare className="size-3.5 shrink-0" />
            : <AudioLines className="size-3.5 shrink-0" />
        ) : HarnessIcon ? (
          <ResolvedIcon
            icon={HarnessIcon}
            status={harnessStatus}
            active={active}
            renderLevel="compact"
            size={14}
          />
        ) : (
          <MessageSquare className="size-3.5 shrink-0" />
        )}
      </HoverCloseSlot>
      <TabTitle>{displayTitle}</TabTitle>
      {hasVoiceTimeline && sessionId ? (
        <span onClick={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()}>
          <CodexConversationViewToggle sessionId={sessionId} enabled agentName={tabAgentName} compact fixedIcon />
        </span>
      ) : null}
      {bot && projectPath && sessionId && !props.params?.readOnly ? (
        <TabActionButton
          onClick={() => void maximizeBotWorkSession({
            botId: bot.id,
            botName: bot.name,
            homePath: bot.homePath,
            homeSessionId: bot.homeSessionId ?? undefined,
            workProjectPath: projectPath,
            workSessionId: sessionId,
            workTitle: displayTitle || sessionId,
          })}
          active={active}
          title={t('bots.session.maximize')}
        >
          <Maximize className="size-3" />
        </TabActionButton>
      ) : (
        <MaximizeTabAction api={props.api} active={active} />
      )}
    </div>
  )
}

export function RoomHomeTab(props: IDockviewPanelHeaderProps<{ roomId: string }>) {
  const { t } = useTranslation()
  const active = useIsActive(props.api)
  const title = usePanelTitle(props.api)
  return (
    <div className={tabChipClass(active)}>
      <HoverCloseSlot onClose={() => props.api.close()}>
        <MessagesSquare className="size-3.5 shrink-0" />
      </HoverCloseSlot>
      <TabTitle>{title || t('activity.launcher.roomHome')}</TabTitle>
      <MaximizeTabAction api={props.api} active={active} />
    </div>
  )
}

export function PluginDockTab(props: IDockviewPanelHeaderProps) {
  const active = useIsActive(props.api)
  const title = usePanelTitle(props.api)
  return (
    <div className={tabChipClass(active)}>
      <HoverCloseSlot onClose={() => props.api.close()}>
        <Blocks className="size-3.5 shrink-0" />
      </HoverCloseSlot>
      <TabTitle>{title}</TabTitle>
      <MaximizeTabAction api={props.api} active={active} />
    </div>
  )
}

export function WebhooksTab(props: IDockviewPanelHeaderProps) {
  const { t } = useTranslation()
  const active = useIsActive(props.api)
  return (
    <div className={tabChipClass(active)}>
      <HoverCloseSlot onClose={() => props.api.close()}>
        <MiniAppIcon appId={WEBHOOKS_PANEL_ID} className="size-3.5 shrink-0" />
      </HoverCloseSlot>
      <TabTitle>{t('webhooks.title', { defaultValue: 'Webhooks' })}</TabTitle>
      <MaximizeTabAction api={props.api} active={active} />
    </div>
  )
}

export function AutomationsTab(props: IDockviewPanelHeaderProps) {
  const { t } = useTranslation()
  const active = useIsActive(props.api)
  return (
    <div className={tabChipClass(active)}>
      <HoverCloseSlot onClose={() => props.api.close()}>
        <MiniAppIcon appId={AUTOMATIONS_PANEL_ID} className="size-3.5 shrink-0" />
      </HoverCloseSlot>
      <TabTitle>{t('resources.automations', { defaultValue: 'Automations' })}</TabTitle>
      <MaximizeTabAction api={props.api} active={active} />
    </div>
  )
}

export const activityTabComponents: Record<string, React.FunctionComponent<IDockviewPanelHeaderProps>> = {
  'mcp-app-tab': McpAppTab as React.FunctionComponent<IDockviewPanelHeaderProps>,
  'file-preview-tab': FilePreviewTab as React.FunctionComponent<IDockviewPanelHeaderProps>,
  'miniapp-tab': MiniAppTab as React.FunctionComponent<IDockviewPanelHeaderProps>,
  'miniapp-tool-preview-tab': ToolUiPreviewTab as React.FunctionComponent<IDockviewPanelHeaderProps>,
  'browser-tab': BrowserTab as React.FunctionComponent<IDockviewPanelHeaderProps>,
  'terminal-tab': TerminalTab as React.FunctionComponent<IDockviewPanelHeaderProps>,
  'trajectory-tab': TrajectoryTab as React.FunctionComponent<IDockviewPanelHeaderProps>,
  'swarm-board-tab': SwarmBoardTab as React.FunctionComponent<IDockviewPanelHeaderProps>,
  'review-tab': ReviewTab,
  'device-tab': DeviceTab as React.FunctionComponent<IDockviewPanelHeaderProps>,
  'side-chat-tab': SideChatTab,
  'mod-pane-tab': ModPaneTab,
  'bot-home-tab': BotHomeTab as React.FunctionComponent<IDockviewPanelHeaderProps>,
  'bot-session-tab': BotSessionTab as React.FunctionComponent<IDockviewPanelHeaderProps>,
  'bot-settings-tab': BotSettingsTab as React.FunctionComponent<IDockviewPanelHeaderProps>,
  'bot-behaviors-tab': BotBehaviorsTab as React.FunctionComponent<IDockviewPanelHeaderProps>,
  'bot-actions-tab': BotActionsTab as React.FunctionComponent<IDockviewPanelHeaderProps>,
  'room-home-tab': RoomHomeTab as React.FunctionComponent<IDockviewPanelHeaderProps>,
  'webhooks-tab': WebhooksTab,
  'automations-tab': AutomationsTab,
  'plugin-panel-tab': PluginDockTab,
}
