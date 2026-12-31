import { memo, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { GitFork, Smartphone } from 'lucide-react'
import { toast } from 'sonner'
import type { ForwardableMessage } from '@superone/shared/bot'
import { SlotChain } from '@superone/ui-slots/react'
import { PluginSlotErrorBoundary } from '@/lib/ui-slots'
import { getActiveSessionView, useChatStore, useActiveSession, useIsRemoteLocked, useRemoteControlReleased, useSessionControlHolder, useSessionRemoteController, useSessionRoutedControlHolder, useSessionScope } from '@/stores/chat'
import { applyControlHolder, applyRemoteControlChange } from '@/stores/chat-store/helpers/remote-control'
import { parseRemoteProjectKey } from '@superone/shared/remote-resource-key'
import { withSessionBotControl } from '@/lib/session-list-ops'
import { openBotInWorkspace } from '@/lib/open-bot-home'
import { useAppStore } from '@/stores/app'
import { useEnvironmentLabel } from '@/hooks/use-environment-label'
import { isExternalCliHarnessId } from '@superone/shared/environment/external-cli-install'
import { useProjectHarnessCatalog } from '@/hooks/use-project-harness-catalog'
import {
  catalogIdForSessionProvider,
  isCatalogHarnessDisabled,
  isCatalogHarnessIncompatible,
} from '@/lib/harness-visibility'
import { resolveSessionIcon, resolveSessionIconFromBrandKey } from '@superone/ui/components/harness/resolve-session-icon'
import { resolveProvider } from '@/stores/chat-store/helpers/provider-routing'
import { ChatInput } from './ChatInput'
import { ChatStatusBar } from '../chat-status-bar/ChatStatusBar'
import { BotForwardDialog, BotSelectionBar } from '@/components/bots/BotForwardDialog'
import { isBotDmSession, isBotListedHomeSession, useBotForProject } from '@/components/bots/use-active-bot'
import { useMiniAppStore } from '@/stores/miniapp'
import { buildDesktopBotDmSegments } from '../transcript/chat-content/BotDmMessageRow'
import { useBotSelectionStore } from '../transcript/chat-content/bot-selection-store'
import { HarnessUpgradeComposer } from './HarnessUpgradeComposer'
import { RemoteComposerBanner } from './RemoteComposerBanner'
import { RemoteControlBanner } from './RemoteControllerBanner'
import { RuntimeHandoffBanner } from './RuntimeHandoffBanner'
import { SessionContinuationBanner } from './SessionContinuationBanner'
import { useContinuationReclaimed } from './continuation-reclaim'
import { callSession } from '@/lib/session-client'
import { useEnvironmentServes } from '@/hooks/use-environment-serves'
import { BotControlBanner } from './BotControlBanner'
import { CursorApiKeyDialog } from '../CursorApiKeyDialog'
import { TodoPopup } from '../TodoPopup'

/**
 * Composer stack — owns NO messages subscription. Stream ticks that only update
 * transcript text should not re-render TipTap / status chrome.
 */
export const ChatComposerShell = memo(function ChatComposerShell({
  showTodoPopup,
  autoFocusOnMount = true,
  onMounted,
}: {
  showTodoPopup: boolean
  autoFocusOnMount?: boolean
  onMounted?: () => void
}) {
  const { t } = useTranslation()
  const worktreeRemoved = useActiveSession((s) => s._worktreeRemoved)
  const runtimeHandoffWaiting = useActiveSession((s) => s.runtimeHandoffWaiting)
  const sending = useActiveSession((s) => s.status === 'streaming')
  const interrupt = useChatStore((s) => s.interrupt)
  const sessionProvider = useActiveSession((s) => s.sessionProvider)
  const preferredProvider = useActiveSession((s) => s.preferredProvider)
  const acpAgentId = useActiveSession((s) => s.acpAgentId)
  const disconnectRemoteSessionAction = useChatStore((s) => s.disconnectRemoteSession)
  const isRemoteLocked = useIsRemoteLocked()
  const remoteController = useSessionRemoteController()
  const remoteControlReleased = useRemoteControlReleased()
  const controlHolder = useSessionControlHolder()
  const routedControlHolder = useSessionRoutedControlHolder()
  const scope = useSessionScope()
  const projectPath = useChatStore((s) => scope?.projectPath ?? s.activeProject)
  const [controlBusy, setControlBusy] = useState(false)
  const [unlockedHomeSessions, setUnlockedHomeSessions] = useState<Record<string, true>>({})
  const servesForceQuit = useEnvironmentServes(projectPath, 'session.forceQuitPreviousRuntime')
  /** Connection of the computer this session runs on; null for this computer's own sessions. */
  const remoteOn = projectPath ? parseRemoteProjectKey(projectPath)?.connectionId ?? null : null
  /** Connection of the computer that took this session back; null while this pane may drive it. */
  const releasedOn = remoteControlReleased ? remoteOn : null
  const hostLabel = useEnvironmentLabel(releasedOn ?? (controlHolder?.kind === 'window' ? remoteOn : null))
  /** The pane's session, read when acted on so an unscoped pane does not follow every switch. */
  const sessionId = (): string | null => scope?.sessionId
    ?? (projectPath ? useChatStore.getState().projectSessions[projectPath]?._activeSessionId ?? null : null)
  const remoteDraftId = useActiveSession((s) => s.draftRemoteDeviceId ? s.draftId : null)
  const [disconnectingDraft, setDisconnectingDraft] = useState(false)
  const harnessCatalog = useProjectHarnessCatalog(useAppStore((s) => s.harnessCatalog))
  const openHarnessSettings = useAppStore((s) => s.openHarnessSettings)
  const activeBot = useBotForProject(projectPath)
  const currentSessionId = useActiveSession((s) => scope?.sessionId ?? s._activeSessionId)
  const continuedIn = useActiveSession((s) => s._continuedIn ?? null)
  const continuationReclaimed = useContinuationReclaimed(currentSessionId)
  const displayedSessionId = activeBot ? currentSessionId : null
  const isBotDm = isBotDmSession(activeBot, displayedSessionId, scope)
  const sessionEntry = useChatStore((s) => {
    if (!projectPath || !currentSessionId) return undefined
    return s.projectSessions[projectPath]?.sessions.find((entry) => entry.sessionId === currentSessionId)
  })
  const apps = useMiniAppStore((s) => s.apps)
  const selectionScope = useBotSelectionStore((s) => s.activeScopeId)
  const selectedIds = useBotSelectionStore((s) => s.selectedIds)
  const singleForward = useBotSelectionStore((s) => s.singleForward)
  const clearSelection = useBotSelectionStore((s) => s.clearSelection)
  const closeSingleForward = useBotSelectionStore((s) => s.closeSingleForward)
  const [forwardOpen, setForwardOpen] = useState(false)
  const isBotSelectionActive = isBotDm && Boolean(displayedSessionId) && selectionScope === displayedSessionId
  const isSingleForwardOpen = isBotDm && Boolean(displayedSessionId) && singleForward?.scopeId === displayedSessionId
  const forwardableMessages = useMemo<ForwardableMessage[]>(() => {
    const activeIds = isSingleForwardOpen && singleForward
      ? [singleForward.messageId]
      : forwardOpen && isBotSelectionActive
        ? selectedIds
        : null
    if (!activeIds?.length) return []
    const view = getActiveSessionView(scope)
    const selectedSet = new Set(activeIds)
    const result: ForwardableMessage[] = []
    for (const msg of view.messages) {
      if (msg.role === 'user') {
        if (!selectedSet.has(msg.id)) continue
        const content = msg.content
          .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
          .map((b) => b.text.trim())
          .filter(Boolean)
          .join('\n\n')
        if (!content) continue
        result.push({
          id: msg.id,
          senderName: t('bots.forward.you'),
          content,
          createdAt: msg.createdAt,
        })
        continue
      }
      const segments = buildDesktopBotDmSegments(msg, apps, projectPath)
      const wholeMessage = selectedSet.has(msg.id)
      const picked = segments.filter((seg) => wholeMessage || selectedSet.has(seg.segmentId))
      const content = picked.map((seg) => seg.forwardContent.trim()).filter(Boolean).join('\n\n')
      if (!content) continue
      result.push({
        id: msg.id,
        senderName: activeBot?.name ?? 'Bot',
        content,
        createdAt: msg.createdAt,
      })
    }
    return result
  }, [forwardOpen, isBotSelectionActive, isSingleForwardOpen, singleForward, scope, selectedIds, activeBot?.name, apps, projectPath, t])

  const provider = resolveProvider({ sessionProvider, preferredProvider })
  const catalogId = catalogIdForSessionProvider(provider, acpAgentId)
  const harnessRow = catalogId ? harnessCatalog?.find((r) => r.id === catalogId) : undefined
  const harnessDisabled = catalogId != null && isCatalogHarnessDisabled(harnessCatalog, catalogId)
  const harnessIncompatible = catalogId != null && isCatalogHarnessIncompatible(harnessCatalog, catalogId)
  const harnessLabel = catalogId
    ? t(`settings.harnesses.ids.${catalogId}` as 'settings.harnesses.ids.claude', {
        defaultValue: catalogId,
      })
    : ''
  const HarnessIcon =
    (catalogId ? resolveSessionIconFromBrandKey(catalogId) : null)
    ?? resolveSessionIcon(provider, acpAgentId)

  if (worktreeRemoved) {
    return (
      <div className="flex flex-wrap items-center justify-center gap-x-2 gap-y-0.5 px-4 py-3 text-sm text-muted-foreground">
        <GitFork className="size-3.5 shrink-0" />
        <span>Worktree has been removed.</span>
        <span>This session is now <em>READ ONLY</em>.</span>
      </div>
    )
  }
  // Disabled harness keeps its binary on disk (re-enable is instant) but must
  // not accept new turns — same composer withdrawal as worktree-removed. Main
  // process also refuses to resolve a disabled runtime, so mobile/automation
  // cannot bypass this banner.
  if (harnessDisabled && catalogId) {
    return (
      <div className="flex flex-wrap items-center justify-center gap-x-2 gap-y-0.5 px-4 py-3 text-sm text-muted-foreground">
        {HarnessIcon ? (
          <span className="inline-flex shrink-0">
            <HarnessIcon status="default" size={18} renderLevel="compact" />
          </span>
        ) : null}
        <span>
          <span className="font-medium text-foreground">{harnessLabel}</span>
          {' '}is disabled.
        </span>
        <span>This session is now <em>READ ONLY</em>.</span>
        {/* Settings → Harnesses manages this desktop; a node's harness is enabled on the node. */}
        {!remoteOn && (
          <button
            type="button"
            onClick={() => openHarnessSettings(catalogId)}
            className="text-foreground underline underline-offset-2 hover:opacity-80"
          >
            Re-enable {harnessLabel}
          </button>
        )}
      </div>
    )
  }
  if (harnessIncompatible && catalogId && isExternalCliHarnessId(catalogId)) {
    return (
      <HarnessUpgradeComposer
        harnessId={catalogId}
        label={harnessLabel}
        provider={provider}
        acpAgentId={acpAgentId}
        currentVersion={harnessRow?.runtimeVersion}
        remoteOn={Boolean(remoteOn)}
      />
    )
  }
  /** Runs one banner action on the pane's session; the toast says what failed. */
  const runBannerAction = (change: (sid: string) => Promise<unknown>, failed: (message: string) => string) => {
    const sid = sessionId()
    if (!sid) return
    setControlBusy(true)
    void change(sid)
      .catch((error) => toast.error(failed(error instanceof Error ? error.message : String(error))))
      .finally(() => setControlBusy(false))
  }
  /** Disconnect, Reconnect or Take over. */
  const changeControl = (action: 'disconnect' | 'reconnect' | 'takeOver', change: (sid: string) => Promise<unknown>) =>
    runBannerAction(change, (message) => t(`chat.remoteController.${action}Failed`, { message }))
  if (remoteController) {
    // The session announces the change, which reopens the composer here.
    return <RemoteControlBanner label={remoteController.label} action="disconnect" busy={controlBusy}
      onAction={() => changeControl('disconnect', (sid) => window.app.releaseNodeHostSession(sid))} />
  }
  /** A device this computer serves drives the session: here, or through this computer on another one. */
  const servedHolder = remoteOn ? routedControlHolder : controlHolder
  if (servedHolder) {
    // Disconnect ends its lease; a session here then goes to this window.
    return <RemoteControlBanner label={servedHolder.label} device={servedHolder.kind === 'phone' ? 'phone' : 'computer'}
      action="disconnect" busy={controlBusy}
      onAction={() => changeControl('disconnect', (sid) => window.environment.disconnectSessionController(sid))} />
  }
  if (releasedOn && projectPath) {
    return <RemoteControlBanner label={hostLabel} action="reconnect" busy={controlBusy}
      onAction={() => changeControl('reconnect', (sid) => window.environment.reclaimSessionControl(releasedOn, sid)
        .then(() => useChatStore.setState((s) => applyRemoteControlChange(s, projectPath, sid, false))))} />
  }
  if (controlHolder && remoteOn && projectPath) {
    // Someone drives it on the computer it runs on: that computer's window yields to Take over, a phone or another controller does not.
    const byWindow = controlHolder.kind === 'window'
    return <RemoteControlBanner label={byWindow ? hostLabel : controlHolder.label} device={controlHolder.kind === 'phone' ? 'phone' : 'computer'}
      action={byWindow ? 'takeOver' : undefined} busy={controlBusy}
      onAction={() => changeControl('takeOver', (sid) => window.environment.reclaimSessionControl(remoteOn, sid)
        .then(() => useChatStore.setState((s) => applyControlHolder(s, projectPath, sid, null))))} />
  }
  if (runtimeHandoffWaiting && projectPath) {
    // The session announces the end of the wait, which reopens the composer.
    // Stop interrupts this pane's session, as the composer's Stop does.
    return <RuntimeHandoffBanner busy={controlBusy} onStop={sending ? () => void interrupt(scope ?? undefined) : undefined} onForceQuit={servesForceQuit
      ? () => runBannerAction((sid) => callSession(projectPath, sid, 'session.forceQuitPreviousRuntime', {}),
        (message) => t('chat.runtimeHandoff.forceQuitFailed', { message }))
      : undefined} />
  }
  if (continuedIn && !continuationReclaimed && projectPath) {
    // Unsettle reopens the composer here. The successor stays the handed-off session.
    return <SessionContinuationBanner />
  }
  const sessionKey = projectPath && currentSessionId ? `${projectPath}\0${currentSessionId}` : ''
  const isBotWorkControlled = Boolean(sessionEntry?.botSource && sessionEntry.botControl === 'bot' && !isBotDm)
  const isBotHomeControlled = Boolean(
    !isBotWorkControlled
    && scope?.plainSession
    && activeBot
    && currentSessionId
    && isBotListedHomeSession(activeBot, currentSessionId)
    && !unlockedHomeSessions[sessionKey],
  )
  const controlledBotSource = isBotWorkControlled
    ? sessionEntry!.botSource!
    : isBotHomeControlled && activeBot
      ? { botId: activeBot.id, name: activeBot.name, ...(activeBot.avatar ? { avatar: activeBot.avatar } : {}) }
      : null
  if (controlledBotSource) {
    return (
      <BotControlBanner
        botSource={controlledBotSource}
        busy={controlBusy}
        onOpenBot={() => void openBotInWorkspace(controlledBotSource.botId)}
        onTakeOver={() => {
          const sid = sessionId()
          if (!sid || !projectPath) return
          if (!isBotWorkControlled) {
            setUnlockedHomeSessions((prev) => (prev[sessionKey] ? prev : { ...prev, [sessionKey]: true }))
            return
          }
          setControlBusy(true)
          void (window.app.bots?.takeOverWorkSession?.(sid) ?? Promise.resolve({ botControl: 'user' as const }))
            .then(() => {
              useChatStore.setState((s) => {
                const proj = s.projectSessions[projectPath]
                if (!proj) return s
                return {
                  projectSessions: {
                    ...s.projectSessions,
                    [projectPath]: {
                      ...proj,
                      sessions: withSessionBotControl(proj.sessions, sid, 'user'),
                    },
                  },
                }
              })
            })
            .catch((error) => toast.error(t('chat.botControl.takeOverFailed', { message: error instanceof Error ? error.message : String(error) })))
            .finally(() => setControlBusy(false))
        }}
      />
    )
  }
  const statusBar = isBotDm
    ? null
    : (
      <PluginSlotErrorBoundary resetKey={scope?.sessionId ?? 'status-bar'} fallback={() => <ChatStatusBar />}>
        <SlotChain
          name="chat.statusBar"
          props={{ sessionId: scope?.sessionId ?? null, projectPath: projectPath ?? null }}
          fallback={() => <ChatStatusBar />}
        />
      </PluginSlotErrorBoundary>
    )
  if (isRemoteLocked) {
    if (remoteDraftId) return <>
      <RemoteComposerBanner busy={disconnectingDraft} onDisconnect={() => {
        setDisconnectingDraft(true)
        void window.environment.disconnectDraft('local', remoteDraftId)
          .catch((error) => toast.error(error instanceof Error ? error.message : 'Could not disconnect draft'))
          .finally(() => setDisconnectingDraft(false))
      }} />
      <ChatInput />
      <div inert className="opacity-60">{isBotDm ? null : <ChatStatusBar />}</div>
    </>
    return (
      <div className="flex flex-wrap items-center justify-center gap-x-2 gap-y-0.5 px-4 py-3 text-sm text-muted-foreground">
        <Smartphone className="size-3.5 shrink-0" />
        <span>Remote session active — observation mode.</span>
        <button
          onClick={disconnectRemoteSessionAction}
          className="text-foreground underline underline-offset-2 hover:opacity-80"
        >
          Disconnect
        </button>
      </div>
    )
  }
  if (isBotSelectionActive) {
    return (
      <>
        <div className="px-4 py-2">
          <BotSelectionBar
            count={selectedIds.length}
            onForward={() => setForwardOpen(true)}
            onCancel={clearSelection}
          />
        </div>
        <BotForwardDialog
          open={forwardOpen}
          messages={forwardableMessages}
          excludeBotId={activeBot?.id}
          onOpenChange={setForwardOpen}
          onForwarded={clearSelection}
        />
      </>
    )
  }
  return (
    <>
      <CursorApiKeyDialog />
      {showTodoPopup && <TodoPopup />}
      <ChatInput autoFocusOnMount={autoFocusOnMount} onMounted={onMounted} />
      {statusBar}
      {isSingleForwardOpen && (
        <BotForwardDialog
          open
          messages={forwardableMessages}
          excludeBotId={activeBot?.id}
          onOpenChange={(open) => { if (!open) closeSingleForward() }}
          onForwarded={closeSingleForward}
        />
      )}
    </>
  )
})
