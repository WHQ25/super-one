import { lazy, Suspense, useEffect } from 'react'
import type { IDockviewPanelProps } from 'dockview-core'
import type { ReviewScope } from '@superone/shared/review-types'
import { DesktopModUi } from '@/lib/mod-ui/DesktopModUi'
import { ModPaneBody } from '@/components/chat/mod/ModSurfaces'
import type { ModPaneTabParams } from '@/lib/activity/activity-panel-api'
import { FilePreview } from '@/components/coding/FilePreview'
import { MiniAppSlot } from '@/components/miniapp/MiniAppSlot'
import { toolUiPreviewSlotKey } from '@/stores/miniapp-tool-preview'
import { useActivityDropStore } from '@/stores/activity-drop'
import { BrowserView } from '@/components/browser/BrowserView'
import { DeviceDockPanel } from '@/components/device/DeviceDockPanel'
import { SideChatPanel } from '@/components/chat/SideChatPanel'
import { SessionPane } from '@/components/chat/SessionPane'
import { McpAppPanel } from '@/components/mcp-apps/McpAppPanel'
import { botPermissionMode } from '@superone/shared/bot'
import { BotHomePanel } from '@/components/bots/BotHomePanel'
import { BotBehaviorsPanel } from '@/components/bots/BotBehaviorsPanel'
import { BotActionsPanel } from '@/components/bots/BotActionsPanel'
import { BotProfilePanel } from '@/components/bots/BotProfilePanel'
import { RoomHomePanel } from '@/components/rooms/RoomHomePanel'
import { WebhooksDockPanel as WebhooksAppPanel } from '@/components/webhooks/WebhooksDockPanel'
import { AutomationsDockPanel as AutomationsAppPanel } from '@/components/automation/AutomationsDockPanel'
import { hydrateScopedSession, useChatStore } from '@/stores/chat'
import { useBotForSession } from '@/components/bots/use-active-bot'
import { switchToProjectSession } from '@/stores/chat-store/helpers/switch-to-session'
import { openBotSessionTab, openBotSettingsTab } from '@/lib/activity/activity-panel-api'
import { leaveDeletedRoom, openRoomMemberHome } from '@/components/rooms/room-panel-actions'
import { PluginDockPanel } from './PluginDockPanel'

// xterm and its CSS stay out of the startup chunk until a terminal tab renders.
const ActivityTerminalPanel = lazy(() => import('./ActivityTerminalPanel').then((m) => ({ default: m.ActivityTerminalPanel })))

function FilePreviewPanel(props: IDockviewPanelProps<{ filePath: string; fileRoot?: string }>) {
  return <FilePreview filePath={props.params.filePath} fileRoot={props.params.fileRoot} />
}

function MiniAppPanel(props: IDockviewPanelProps<{ instanceKey: string; appId: string }>) {
  const tabDragging = useActivityDropStore((s) => s.tabDragging)
  return <MiniAppSlot slotKey={props.params.instanceKey} mode="panel" className="h-full w-full" trackBoundsContinuously={tabDragging} />
}

function ToolUiPreviewPanel(props: IDockviewPanelProps<{ previewKey: string }>) {
  const tabDragging = useActivityDropStore((s) => s.tabDragging)
  return <MiniAppSlot slotKey={toolUiPreviewSlotKey(props.params.previewKey)} mode="panel" className="h-full w-full" trackBoundsContinuously={tabDragging} />
}

function BrowserPanel(props: IDockviewPanelProps<{ browserId: string; url: string }>) {
  const tabDragging = useActivityDropStore((s) => s.tabDragging)
  return <BrowserView browserId={props.params.browserId} mode="panel" trackBoundsContinuously={tabDragging} />
}

function TerminalHostPanel(props: IDockviewPanelProps<{ terminalId: string }>) {
  return (
    <Suspense fallback={null}>
      <ActivityTerminalPanel terminalId={props.params.terminalId} api={props.api} />
    </Suspense>
  )
}

function TrajectoryDockPanel(props: IDockviewPanelProps<{ sessionId: string }>) {
  return <PluginDockPanel api={props.api} containerApi={props.containerApi} params={{ ...props.params, panelKey: 'trajectory' }} />
}

function SwarmBoardDockPanel(props: IDockviewPanelProps<{ sessionId: string }>) {
  return <PluginDockPanel api={props.api} containerApi={props.containerApi} params={{ ...props.params, panelKey: 'swarm-board' }} />
}

function SideChatDockPanel(props: IDockviewPanelProps<{ projectPath: string; sessionId: string }>) {
  return <SideChatPanel projectPath={props.params.projectPath} sessionId={props.params.sessionId} />
}

function ModPaneDockPanel(props: IDockviewPanelProps<ModPaneTabParams>) {
  const { projectPath, sessionId, paneId } = props.params
  return (
    <DesktopModUi projectPath={projectPath} sessionId={sessionId} enabled>
      <div className="contents" data-mod-pane-session={sessionId} data-mod-pane-id={paneId}>
        <ModPaneBody paneId={paneId} placement="dock" className="h-full px-3 py-2" />
      </div>
    </DesktopModUi>
  )
}

function ReviewDockPanel(
  props: IDockviewPanelProps<{ sessionId?: string; projectPath?: string; initialScope?: ReviewScope }>,
) {
  return <PluginDockPanel api={props.api} containerApi={props.containerApi} params={{ ...props.params, panelKey: 'review' }} />
}

function BotHomeDockPanel(props: IDockviewPanelProps<{ botId: string }>) {
  return (
    <BotHomePanel
      botId={props.params.botId}
      onOpenSettings={(bot) => openBotSettingsTab(bot.id, bot.name)}
      onOpenSession={(projectPath, sessionId) => {
        const session = useChatStore.getState().projectSessions[projectPath]?.sessions?.find((s) => s.sessionId === sessionId)
        openBotSessionTab(projectPath, sessionId, session?.title || sessionId)
      }}
      onTitleChange={(name) => {
        if (props.api.title !== name) props.api.setTitle(name)
      }}
    />
  )
}

function BotSessionDockPanel(props: IDockviewPanelProps<{ projectPath: string; sessionId: string; preferVoiceView?: boolean; readOnly?: boolean }>) {
  const { projectPath, sessionId, preferVoiceView, readOnly } = props.params
  const liveTitle = useChatStore((s) => (
    s.projectSessions[projectPath]?.sessions?.find((x) => x.sessionId === sessionId)?.title
  ))
  const botForSession = useBotForSession(projectPath, sessionId)
  const fallbackTitle = botForSession?.workSessions?.find((w) => w.sessionId === sessionId)?.title
    ?? botForSession?.homeSessions?.find((h) => h.sessionId === sessionId)?.title
  const resolvedTitle = liveTitle || fallbackTitle

  const botPermission = botForSession ? botPermissionMode(botForSession.spec.runtime) : undefined

  useEffect(() => {
    hydrateScopedSession(projectPath, sessionId, botPermission ? { fallbackPermissionMode: botPermission } : undefined)
  }, [projectPath, sessionId, botPermission])

  useEffect(() => {
    if (resolvedTitle && props.api.title !== resolvedTitle) {
      props.api.setTitle(resolvedTitle)
    }
  }, [props.api, resolvedTitle])

  return (
    <SessionPane
      scope={{
        projectPath,
        sessionId,
        plainSession: true,
        ...(preferVoiceView ? { preferVoiceView: true } : {}),
        ...(readOnly ? { readOnly: true } : {}),
      }}
      className="h-full"
    />
  )
}

function BotSettingsDockPanel(props: IDockviewPanelProps<{ botId: string }>) {
  return (
    <BotProfilePanel
      botId={props.params.botId}
      onClose={() => props.api.close()}
      onOpenSession={(projectPath, sessionId) => switchToProjectSession(() => useChatStore.getState(), projectPath, sessionId)}
      onTitleChange={(name) => {
        if (props.api.title !== name) props.api.setTitle(name)
      }}
    />
  )
}

function BotBehaviorsDockPanel(props: IDockviewPanelProps<{ botId: string }>) {
  return (
    <BotBehaviorsPanel
      botId={props.params.botId}
      onTitleChange={(title) => {
        if (props.api.title !== title) props.api.setTitle(title)
      }}
    />
  )
}

function BotActionsDockPanel(props: IDockviewPanelProps<{ botId: string }>) {
  return (
    <BotActionsPanel
      botId={props.params.botId}
      onTitleChange={(title) => {
        if (props.api.title !== title) props.api.setTitle(title)
      }}
    />
  )
}

function RoomHomeDockPanel(props: IDockviewPanelProps<{ roomId: string }>) {
  return (
    <RoomHomePanel
      roomId={props.params.roomId}
      onOpenBot={openRoomMemberHome}
      onDeleted={() => leaveDeletedRoom(props.params.roomId)}
      onTitleChange={(name) => {
        if (props.api.title !== name) props.api.setTitle(name)
      }}
    />
  )
}

function WebhooksDockPanel(props: IDockviewPanelProps<{ initialWebhookId?: string }>) {
  return <WebhooksAppPanel initialWebhookId={props.params.initialWebhookId} />
}

function AutomationsDockPanel() {
  return <AutomationsAppPanel />
}

export const activityPanelComponents: Record<string, React.FunctionComponent<IDockviewPanelProps>> = {
  'mod-pane': ModPaneDockPanel as React.FunctionComponent<IDockviewPanelProps>,
  'mcp-app': McpAppPanel as React.FunctionComponent<IDockviewPanelProps>,
  'file-preview': FilePreviewPanel,
  'miniapp': MiniAppPanel as React.FunctionComponent<IDockviewPanelProps>,
  'miniapp-tool-preview': ToolUiPreviewPanel as React.FunctionComponent<IDockviewPanelProps>,
  'browser': BrowserPanel as React.FunctionComponent<IDockviewPanelProps>,
  'terminal': TerminalHostPanel as React.FunctionComponent<IDockviewPanelProps>,
  'trajectory': TrajectoryDockPanel as React.FunctionComponent<IDockviewPanelProps>,
  'swarm-board': SwarmBoardDockPanel as React.FunctionComponent<IDockviewPanelProps>,
  'review': ReviewDockPanel as React.FunctionComponent<IDockviewPanelProps>,
  'device': DeviceDockPanel as React.FunctionComponent<IDockviewPanelProps>,
  'side-chat': SideChatDockPanel as React.FunctionComponent<IDockviewPanelProps>,
  'bot-home': BotHomeDockPanel as React.FunctionComponent<IDockviewPanelProps>,
  'bot-session': BotSessionDockPanel as React.FunctionComponent<IDockviewPanelProps>,
  'bot-settings': BotSettingsDockPanel as React.FunctionComponent<IDockviewPanelProps>,
  'bot-behaviors': BotBehaviorsDockPanel as React.FunctionComponent<IDockviewPanelProps>,
  'bot-actions': BotActionsDockPanel as React.FunctionComponent<IDockviewPanelProps>,
  'room-home': RoomHomeDockPanel as React.FunctionComponent<IDockviewPanelProps>,
  'webhooks': WebhooksDockPanel as React.FunctionComponent<IDockviewPanelProps>,
  'automations': AutomationsDockPanel as React.FunctionComponent<IDockviewPanelProps>,
  'plugin-panel': PluginDockPanel as React.FunctionComponent<IDockviewPanelProps>,
}
