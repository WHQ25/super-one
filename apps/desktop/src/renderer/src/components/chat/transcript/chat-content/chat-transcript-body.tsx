import { botFoldedMessageIds } from '@superone/shared/bot'
import type { BotActiveSessionActivity } from '@superone/shared/bot-home'
import { BotWorkingStatusLine } from '@superone/chat-view/presenters/BotWorkingStatusLine'
import { botDmExecutionStatus } from './BotDmMessageRow'
import { useBotHomeStore } from '@/stores/bot-home-store'
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { SlotChain } from '@superone/ui-slots/react'
import { PluginSlotErrorBoundary } from '@/lib/ui-slots'
import { SessionScopeProvider, useChatStore, useSessionScope, type SessionScope } from '@/stores/chat'
import { useTranslation } from 'react-i18next'
import { AnimatePresence, motion } from 'motion/react'
import { ArrowDown, PenLine, Play, ShipWheel, Trash2 } from 'lucide-react'
import { partitionPlacedRows, useModUiState } from '@superone/chat-view/mod-ui'
import type { ChatMessage as ChatMessageModel, ModelOption } from '@superone/shared/agent-types'
import { transcriptView, type TranscriptRow } from '@superone/shared/transcript-segments'
import type { TurnOutlineEntry } from '@superone/shared/turn-outline'
import { TurnDetailStateProvider } from '@superone/chat-view/TurnDetailSection'
import { ScrollArea } from '@superone/ui/components/ui/scroll-area'
import { IconButton } from '@superone/ui/components/ui/icon-button'
import type { ChatStore, PerSessionState, SessionWriteTarget } from '@/stores/chat-store/types'
import { restoreLocalCodexRealtimeTimeline, useCodexRealtimeViewStore } from '@/stores/codex-realtime-view'
import { useMessageJumpStore } from '@/stores/message-jump'
import { useRealtimeCallStore } from '@/stores/realtime-call'
import { resolveVisibleMessageTargetId, useMessageHighlight, type MessageHighlightPhase } from '@/hooks/useMessageHighlight'
import { openBotSessionTab } from '@/lib/activity/activity-panel-api'
import { useQueuedSteeringStore } from '@/stores/queued-steering'
import {
  ChatMessage,
  CompactingIndicator,
  SleepingIndicator,
  RecappingIndicator,
} from '../ChatMessage'
import { OrphanFooterNoticeRow } from '@superone/chat-view/presenters/FooterNoticeBadge'
import { buildCompactErrorFooterItem, partitionFooterNotices } from '@superone/chat-view/presenters/footer-notices'
import { tryCopy } from '@/lib/clipboard'
import { ChatSuggestions } from '../../chat-suggestions/ChatSuggestions'
import { SideChatEmptyState } from '../SideChatEmptyState'
import { BotEmptyState } from '@/components/bots/BotEmptyState'
import { isBotDmSession, useBotForProject } from '@/components/bots/use-active-bot'
import { BotPanelSessionLinkProvider } from '@/lib/session-links'
import { SelectionContextMenuZone } from '../../SelectionContextMenu'
import { ChatScrollIndicator } from '../ChatScrollIndicator'
import { VirtualTranscriptList, type VirtualTranscriptHandle } from '../VirtualTranscriptList'
import { RemoteTranscriptChrome, RemoteTranscriptEdges } from '../RemoteTranscriptChrome'
import { dateSeparators } from '@superone/chat-view/presenters/message-time'
import { SessionProviderState } from '../SessionProviderState'
import { SessionHandoffDividerView, usePredecessorTranscript } from '../SessionHandoffDivider'
import { buildVirtualTranscriptItems, InlineModPlaced } from './build-virtual-items'

export function useTranscriptJump({
  displayedSessionId,
  displayMessages,
  pendingJump,
  historyHydrated,
  stopAutoScroll,
}: {
  displayedSessionId: string | null | undefined
  displayMessages: readonly ChatMessageModel[]
  pendingJump: { view: string; turnId?: string; messageId?: string } | null | undefined
  historyHydrated?: boolean
  stopAutoScroll?: () => void
}) {
  const transcriptRef = useRef<VirtualTranscriptHandle>(null)
  const messageTop = useCallback((id: string) => transcriptRef.current?.topOf(id) ?? null, [])
  const [jumpNonce, setJumpNonce] = useState(0)
  const pendingScrollRef = useRef<{ id: string; align: 'start' | 'center' } | null>(null)
  const { highlightedMessageId, highlightPhase, highlightMessage } = useMessageHighlight(displayedSessionId)
  const jumpToMessage = useCallback(
    (id: string, options?: { align?: 'start' | 'center'; highlight?: boolean }) => {
      stopAutoScroll?.()
      pendingScrollRef.current = { id, align: options?.align ?? 'start' }
      if (options?.highlight) highlightMessage(id)
      setJumpNonce((n) => n + 1)
    },
    [highlightMessage, stopAutoScroll],
  )

  const clearJump = useCodexRealtimeViewStore((state) => state.clearJump)
  useEffect(() => {
    if (!pendingJump || pendingJump.view !== 'thread' || !displayedSessionId) return
    const { turnId, messageId } = pendingJump
    const target =
      displayMessages.find(
        (message) =>
          turnId !== undefined
          && (message.metadata?.codexTimeline?.turnId ?? message.metadata?.codex?.turnId) === turnId,
      ) ?? displayMessages.find((message) => message.id === messageId)
    if (!target) return
    // eslint-disable-next-line react-hooks/set-state-in-effect -- a store-queued jump is an external event; its scroll must wait for the render this schedules
    jumpToMessage(target.id)
    clearJump(displayedSessionId)
  }, [clearJump, displayMessages, displayedSessionId, jumpToMessage, pendingJump])

  const pendingSearchJump = useMessageJumpStore((state) => state.pending)
  const clearSearchJump = useMessageJumpStore((state) => state.clearJump)
  useEffect(() => {
    if (!pendingSearchJump || pendingSearchJump.kind !== 'session' || !displayedSessionId) return
    if (pendingSearchJump.sessionId !== displayedSessionId) return
    const targetId = resolveVisibleMessageTargetId(displayMessages, pendingSearchJump.messageId)
    if (targetId) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- a store-queued jump is an external event; its scroll must wait for the render this schedules
      jumpToMessage(targetId, { align: 'center', highlight: true })
      clearSearchJump(pendingSearchJump.nonce)
      return
    }
    if (historyHydrated) {
      clearSearchJump(pendingSearchJump.nonce)
    }
  }, [clearSearchJump, displayMessages, displayedSessionId, historyHydrated, jumpToMessage, pendingSearchJump])

  useEffect(() => {
    const scroll = pendingScrollRef.current
    if (!scroll) return
    transcriptRef.current?.jumpTo(scroll.id, { align: scroll.align })
    pendingScrollRef.current = null
  }, [jumpNonce])

  return { transcriptRef, messageTop, jumpToMessage, highlightedMessageId, highlightPhase }
}

export interface ChatTranscriptBodyProps {
  displayedSessionId: string | null | undefined
  scrollViewportRef: RefObject<HTMLDivElement | null>
  transcriptRef: RefObject<VirtualTranscriptHandle | null>
  showScrollButton: boolean
  scrollToBottom?: () => void
  liquidGlass: boolean
  displayMessages: readonly ChatMessageModel[]
  rows: TranscriptRow[]
  dateSeparatorAt: Map<string, number>
  modelCatalog: ModelOption[]
  outline: TurnOutlineEntry[]
  messageTop: (id: string) => number | null
  jumpToMessage: (id: string) => void
  highlightedMessageId?: string | null
  highlightPhase?: MessageHighlightPhase
  historyHydrated: boolean
  hasRealtimeTimeline: boolean
  sessionStatus: PerSessionState['status']
  awaitingAssistantReply: boolean
  apiRetry: PerSessionState['apiRetry']
  sideChatParentId: string | null
  continuedFrom?: string | null
  realtimeStarting: boolean
  awaitingRealtimeTimeline: boolean
  draftMode: boolean
  pendingMessageId?: string
  displayLastAssistantMessageId?: string | null
  retryTargetMessageId?: string
  onRetry: () => void
  queuedMessages: ChatMessageModel[]
  canStartCodexQueue: boolean
  canSteerQueue: boolean
  queueTarget: SessionWriteTarget | undefined
  startQueuedMessages: ChatStore['startQueuedMessages']
  steerQueuedMessage: ChatStore['steerQueuedMessage']
  editQueuedMessage: ChatStore['editQueuedMessage']
  deleteQueuedMessage: ChatStore['deleteQueuedMessage']
  isSleeping?: boolean
  isCompacting: boolean
  compactingStartedAt: number | null
  compactError: string | null
  dismissCompactError: () => void
  isRecapping: boolean
}

export function ChatTranscriptBody({
  displayedSessionId,
  scrollViewportRef,
  transcriptRef,
  showScrollButton,
  scrollToBottom,
  liquidGlass,
  displayMessages,
  rows,
  dateSeparatorAt,
  modelCatalog,
  outline,
  messageTop,
  jumpToMessage,
  highlightedMessageId,
  highlightPhase,
  historyHydrated,
  hasRealtimeTimeline,
  sessionStatus,
  awaitingAssistantReply,
  apiRetry,
  sideChatParentId,
  continuedFrom = null,
  realtimeStarting,
  awaitingRealtimeTimeline,
  draftMode,
  pendingMessageId,
  displayLastAssistantMessageId,
  retryTargetMessageId,
  onRetry,
  queuedMessages,
  canStartCodexQueue,
  canSteerQueue,
  queueTarget,
  startQueuedMessages,
  steerQueuedMessage,
  editQueuedMessage,
  deleteQueuedMessage,
  isSleeping,
  isCompacting,
  compactingStartedAt,
  compactError,
  dismissCompactError,
  isRecapping,
}: ChatTranscriptBodyProps) {
  const { t } = useTranslation()
  const sessionScope = useSessionScope()
  const activeProject = useChatStore((s) => s.activeProject)
  const steeringIds = useQueuedSteeringStore((s) => s.ids)
  const { available: modUiAvailable, placed } = useModUiState()
  // Replies a quiet bot heartbeat folded into its row.
  const foldedBotReplies = useMemo(() => botFoldedMessageIds(displayMessages), [displayMessages])
  const projectPath = sessionScope?.projectPath ?? activeProject
  const activeBot = useBotForProject(projectPath)
  const isBotDm = isBotDmSession(activeBot, displayedSessionId, sessionScope)
  const isReadOnly = Boolean(sessionScope?.readOnly)
  const hasPendingDecision = useChatStore((s) => {
    if (!isBotDm || !projectPath || !displayedSessionId) return false
    const entry = s.projectSessions[projectPath]?._sessions?.[displayedSessionId]
    if (!entry) return false
    return (entry.pendingPermissions?.length ?? 0) > 0 || Boolean(entry.pendingQuestion) || Boolean(entry.pendingPlanApproval)
  })
  const botStatusText = useMemo(
    () => (isBotDm ? botDmExecutionStatus(displayMessages, sessionStatus, awaitingAssistantReply, t, hasPendingDecision) : null),
    [isBotDm, displayMessages, sessionStatus, awaitingAssistantReply, t, hasPendingDecision],
  )
  const storeBotActivities = useBotHomeStore((s) => (
    isBotDm && activeBot ? s.byBotId[activeBot.id]?.activeActivities : undefined
  ))
  const [fallbackStartedAt] = useState(() => new Date().toISOString())
  const botWorkingActivities = useMemo<readonly BotActiveSessionActivity[]>(() => {
    if (!isBotDm || !activeBot) return []
    if (storeBotActivities && storeBotActivities.length > 0) return storeBotActivities
    if (!botStatusText) return []
    return [{
      sessionId: activeBot.homeSessionId ?? displayedSessionId ?? `bot-home:${activeBot.id}`,
      environmentId: 'local',
      projectPath: activeBot.homePath,
      harnessId: activeBot.harnessId,
      acpAgentId: activeBot.acpAgentId ?? null,
      title: activeBot.name,
      startedAt: fallbackStartedAt,
      updatedAt: fallbackStartedAt,
      signal: { source: 'thinking', kind: 'thinking' },
    }]
  }, [activeBot, botStatusText, displayedSessionId, fallbackStartedAt, isBotDm, storeBotActivities])
  const handleOpenActivitySession = useCallback((activity: BotActiveSessionActivity) => {
    if (!activeBot || activity.sessionId.startsWith('task:')) return
    openBotSessionTab(
      activity.projectPath || activeBot.homePath,
      activity.sessionId,
      activity.title || activeBot.name,
    )
  }, [activeBot])
  const activeVoiceSessionId = useRealtimeCallStore((s) => (s.state !== 'idle' ? s.sessionId : null))
  const openBotRun = useCallback((sessionId: string) => {
    if (!projectPath) return
    void import('@/stores/chat-store/helpers/switch-to-session').then(async ({ switchToProjectSession }) => {
      const { useChatStore } = await import('@/stores/chat')
      await switchToProjectSession(() => useChatStore.getState(), projectPath, sessionId)
    })
  }, [projectPath])
  const openBotVoice = useCallback((voiceSessionId: string) => {
    if (!projectPath || activeVoiceSessionId === voiceSessionId) return
    void restoreLocalCodexRealtimeTimeline(voiceSessionId)
    useCodexRealtimeViewStore.getState().setView(voiceSessionId, 'realtime')
    openBotSessionTab(projectPath, voiceSessionId, t('chat.botNotice.voice.title'), { preferVoiceView: true, readOnly: true })
  }, [activeVoiceSessionId, projectPath, t])
  const { start: placedStart, after: anchoredPlacedAfter, tail: anchoredPlacedTail } = useMemo(() => {
    if (!modUiAvailable) return { start: [], after: new Map(), tail: [] }
    if (placed.length === 0) return { start: [], after: new Map(), tail: [] }
    const ids = new Set<string>()
    for (const row of rows) {
      ids.add(row.source.id)
      ids.add(row.id)
    }
    return partitionPlacedRows(placed, ids)
  }, [modUiAvailable, placed, rows])

  const footerNoticePlan = useMemo(
    () => partitionFooterNotices(displayMessages, {
      compactError: !isCompacting ? compactError : null,
      disabled: isBotDm,
    }),
    [displayMessages, isCompacting, compactError, isBotDm],
  )

  const virtualItems = useMemo(
    () => buildVirtualTranscriptItems({
      rows,
      foldedBotReplies,
      modelCatalog,
      activeVoiceSessionId,
      openBotRun,
      openBotVoice,
      isBotDm,
      displayMessages,
      dateSeparatorAt,
      anchoredPlacedAfter,
      activeBot,
      pendingMessageId,
      displayLastAssistantMessageId,
      sessionStatus,
      displayedSessionId,
      projectPath,
      isReadOnly,
      retryTargetMessageId,
      apiRetry,
      onRetry,
      footerNoticePlan,
      compactError,
      dismissCompactError,
    }),
    [
      rows,
      foldedBotReplies,
      modelCatalog,
      activeVoiceSessionId,
      openBotRun,
      openBotVoice,
      isBotDm,
      displayMessages,
      dateSeparatorAt,
      anchoredPlacedAfter,
      activeBot,
      pendingMessageId,
      displayLastAssistantMessageId,
      sessionStatus,
      displayedSessionId,
      projectPath,
      isReadOnly,
      retryTargetMessageId,
      apiRetry,
      onRetry,
      footerNoticePlan,
      compactError,
      dismissCompactError,
    ],
  )

  const predecessor = usePredecessorTranscript(projectPath, continuedFrom)
  const [draftViewportHeight, setDraftViewportHeight] = useState(0)
  const isEmptyHandoffDraft = displayMessages.length === 0 && Boolean(continuedFrom && projectPath)
  useEffect(() => {
    if (!isEmptyHandoffDraft) return
    const el = scrollViewportRef.current
    if (!el) return
    const sync = () => setDraftViewportHeight(el.clientHeight)
    sync()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(sync)
    ro.observe(el)
    return () => ro.disconnect()
  }, [isEmptyHandoffDraft, scrollViewportRef])
  const predecessorScope = useMemo<SessionScope | null>(
    () => (projectPath && continuedFrom ? { projectPath, sessionId: continuedFrom, plainSession: true, readOnly: true } : null),
    [continuedFrom, projectPath],
  )
  const [now] = useState(() => Date.now())
  const predecessorItems = useMemo(() => {
    if (!continuedFrom || !projectPath || !predecessorScope || predecessor.messages.length === 0) {
      return []
    }
    const predRows = transcriptView(predecessor.messages).rows
    const predDateSep = dateSeparators(predecessor.messages, now)
    const predNotices = partitionFooterNotices(predecessor.messages, { compactError: null, disabled: false })
    return buildVirtualTranscriptItems({
      rows: predRows,
      foldedBotReplies: new Set(),
      modelCatalog,
      activeVoiceSessionId,
      openBotRun,
      openBotVoice,
      isBotDm: false,
      displayMessages: predecessor.messages,
      dateSeparatorAt: predDateSep,
      anchoredPlacedAfter: new Map(),
      activeBot: null,
      sessionStatus: 'idle',
      displayedSessionId: continuedFrom,
      projectPath,
      isReadOnly: true,
      apiRetry: null,
      onRetry: () => undefined,
      footerNoticePlan: predNotices,
      compactError: null,
      dismissCompactError: () => undefined,
    }).map((item) => ({
      ...item,
      id: `handoff:${continuedFrom}:${item.id}`,
      sourceId: item.sourceId ? `handoff:${continuedFrom}:${item.sourceId}` : undefined,
      content: (
        <SessionScopeProvider value={predecessorScope}>
          <TurnDetailStateProvider scope={continuedFrom}>
            {item.content}
          </TurnDetailStateProvider>
        </SessionScopeProvider>
      ),
    }))
  }, [
    activeVoiceSessionId,
    continuedFrom,
    modelCatalog,
    now,
    openBotRun,
    openBotVoice,
    predecessor.messages,
    predecessorScope,
    projectPath,
  ])

  const handoffDividerElement = useMemo(() => (continuedFrom && projectPath ? (
    <SessionHandoffDividerView
      projectPath={projectPath}
      predecessorId={continuedFrom}
      predecessorTitle={predecessor.title}
      loading={predecessor.loading}
      error={predecessor.error}
      empty={predecessor.loaded && predecessor.messages.length === 0}
      onRetry={predecessor.retry}
    />
  ) : null), [continuedFrom, predecessor.error, predecessor.loaded, predecessor.loading, predecessor.messages.length, predecessor.retry, predecessor.title, projectPath])

  const transcriptItems = useMemo(() => {
    if (!continuedFrom || !projectPath || !handoffDividerElement) return virtualItems
    const dividerItem = { id: `handoff-divider:${continuedFrom}`, content: handoffDividerElement, estimate: 48 }
    return [...predecessorItems, dividerItem, ...virtualItems]
  }, [continuedFrom, handoffDividerElement, predecessorItems, projectPath, virtualItems])

  return (
    <BotPanelSessionLinkProvider enabled={isBotDm}>
      <TurnDetailStateProvider scope={displayedSessionId ?? 'default'}>
      <div className="chat-transcript-layout relative z-0 min-w-0 flex-1 overflow-hidden">
        {displayMessages.length === 0 && continuedFrom && projectPath ? (
          <ScrollArea key={displayedSessionId ?? 'default'} className="chat-scroll-area h-full min-w-0" viewportRef={scrollViewportRef}>
            <div className="mx-auto flex w-full max-w-3xl min-w-0 flex-col gap-1 p-3 @lg:p-3.5 @2xl:p-4">
              <VirtualTranscriptList
                key={`handoff-draft:${displayedSessionId ?? 'default'}`}
                viewportRef={scrollViewportRef}
                apiRef={transcriptRef}
                items={[
                  ...predecessorItems,
                  {
                    id: `handoff-empty:${displayedSessionId ?? 'default'}`,
                    estimate: draftViewportHeight || 520,
                    content: (
                      <div
                        className="flex flex-col"
                        style={{ height: draftViewportHeight > 32 ? draftViewportHeight - 32 : '100%' }}
                      >
                        <div className="shrink-0">
                          {continuedFrom && projectPath && (
                            <SessionHandoffDividerView
                              projectPath={projectPath}
                              predecessorId={continuedFrom}
                              predecessorTitle={predecessor.title}
                              loading={predecessor.loading}
                              error={predecessor.error}
                              empty={predecessor.loaded && predecessor.messages.length === 0}
                              onRetry={predecessor.retry}
                              className="mt-0 mb-0"
                            />
                          )}
                        </div>
                        <div className="flex min-h-0 flex-1 items-center justify-center">
                          <PluginSlotErrorBoundary resetKey={displayedSessionId ?? 'empty'} fallback={() => <ChatSuggestions draft={draftMode} />}>
                            <SlotChain
                              name="chat.emptyState"
                              props={{ draftMode, sessionId: displayedSessionId ?? null, projectPath: sessionScope?.projectPath ?? null }}
                              fallback={() => <ChatSuggestions draft={draftMode} />}
                            />
                          </PluginSlotErrorBoundary>
                        </div>
                      </div>
                    ),
                  },
                ]}
                highlightedId={highlightedMessageId}
                highlightPhase={highlightPhase}
              />
            </div>
          </ScrollArea>
        ) : displayMessages.length === 0 && !historyHydrated && !hasRealtimeTimeline ? (
          <p className="py-16 text-center text-sm text-muted-foreground">{t('common.loading')}</p>
        ) : displayMessages.length === 0 && historyHydrated && sessionStatus !== 'streaming' && sessionStatus !== 'background' && !awaitingAssistantReply && !apiRetry ? (
          sideChatParentId
            ? <SideChatEmptyState />
            : realtimeStarting
              ? <div data-testid="realtime-connecting-blank" className="flex-1" />
              : awaitingRealtimeTimeline
                ? <p className="py-16 text-center text-sm text-muted-foreground">{t('common.loading')}</p>
                : isReadOnly
                  ? <p role="status" className="py-16 text-center text-sm text-muted-foreground">{t('chat.botNotice.voice.emptyThread')}</p>
                  : isBotDm && activeBot
                    ? <BotEmptyState bot={activeBot} />
                    : (
                  <PluginSlotErrorBoundary resetKey={displayedSessionId ?? 'empty'} fallback={() => <ChatSuggestions draft={draftMode} />}>
                    <SlotChain
                      name="chat.emptyState"
                      props={{ draftMode, sessionId: displayedSessionId ?? null, projectPath: sessionScope?.projectPath ?? null }}
                      fallback={() => <ChatSuggestions draft={draftMode} />}
                    />
                  </PluginSlotErrorBoundary>
                )
        ) : (
          <ScrollArea key={displayedSessionId ?? 'default'} className="chat-scroll-area h-full min-w-0" viewportRef={scrollViewportRef}>
            <RemoteTranscriptEdges>
              <SelectionContextMenuZone className={`mx-auto flex w-full min-w-0 flex-col gap-1 p-3 @lg:gap-1.5 @lg:p-3.5 @2xl:gap-1.5 @2xl:p-4 ${isBotDm ? 'max-w-4xl [--chat-reading-column:var(--container-4xl,56rem)]' : 'max-w-3xl'}`}>
                <RemoteTranscriptChrome edge="top" />
                <VirtualTranscriptList
                  key={displayedSessionId ?? 'default'}
                  viewportRef={scrollViewportRef}
                  apiRef={transcriptRef}
                  items={transcriptItems}
                  highlightedId={highlightedMessageId}
                  highlightPhase={highlightPhase}
                />
                {!isBotDm && !isReadOnly && <SessionProviderState />}
                {isBotDm && activeBot && botWorkingActivities.length > 0 && (
                  <BotWorkingStatusLine
                    bot={activeBot}
                    activities={botWorkingActivities}
                    onOpenSession={handleOpenActivitySession}
                  />
                )}
                {!isReadOnly && queuedMessages.map((msg, index) => (
                  <div key={msg.id} className="group/queued chat-message-wrapper relative hover:z-30 focus-within:z-30">
                    <div className="opacity-50">
                      <ChatMessage message={msg} sessionStatus={sessionStatus} isLastAssistant={false} hideUserActions />
                    </div>
                    <div className="flex justify-end pr-1">
                      {canSteerQueue && steeringIds.has(msg.id) ? (
                        // Edit and delete would race the steer in flight, so the row only reports it.
                        <div role="status" className="-mt-0.5 flex h-5 items-center gap-1 text-xs text-muted-foreground">
                          <ShipWheel className="size-3 animate-spin" />
                          <span>{t('chat.queuedActions.steering')}</span>
                        </div>
                      ) : (
                        <div className="relative z-30 -mt-0.5 flex items-center gap-1 opacity-0 transition-opacity group-hover/queued:opacity-50 group-focus-within/queued:opacity-50">
                          {index === 0 && canStartCodexQueue && (
                            <IconButton size="xs" variant="nested" tooltip={t('chat.queuedActions.start')} onClick={() => void startQueuedMessages(queueTarget)}>
                              <Play className="size-3" />
                            </IconButton>
                          )}
                          {canSteerQueue && (
                            <IconButton size="xs" variant="nested" tooltip={t('chat.queuedActions.steer')} onClick={() => void steerQueuedMessage(msg.id, queueTarget)}>
                              <ShipWheel />
                            </IconButton>
                          )}
                          <IconButton size="xs" variant="nested" tooltip={t('chat.queuedActions.edit')} onClick={() => editQueuedMessage(msg.id, queueTarget)}>
                            <PenLine className="size-3" />
                          </IconButton>
                          <IconButton size="xs" variant="nested" tooltip={t('chat.queuedActions.delete')} onClick={() => deleteQueuedMessage(msg.id, queueTarget)}>
                            <Trash2 className="size-3" />
                          </IconButton>
                        </div>
                      )}
                    </div>
                  </div>
                ))}
                {isSleeping && <SleepingIndicator />}
                {isCompacting && <CompactingIndicator startedAt={compactingStartedAt} />}
                {!isBotDm && !isCompacting && compactError && footerNoticePlan.compactErrorTargetId === null && (
                  <OrphanFooterNoticeRow items={[buildCompactErrorFooterItem(compactError, t, dismissCompactError)]} onCopy={tryCopy} />
                )}
                {isRecapping && <RecappingIndicator />}
                <InlineModPlaced rows={[...placedStart, ...anchoredPlacedTail]} />
                <RemoteTranscriptChrome edge="bottom" />
              </SelectionContextMenuZone>
            </RemoteTranscriptEdges>
          </ScrollArea>
        )}
        {displayMessages.length > 0 && !isBotDm && (
          <ChatScrollIndicator entries={outline} viewportRef={scrollViewportRef} getMessageTop={messageTop} onJump={jumpToMessage} />
        )}
        {!liquidGlass && <div data-mod-edge-fade="" className="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-6 bg-linear-to-t from-card to-transparent" />}
        <AnimatePresence>
          {showScrollButton && scrollToBottom && displayMessages.length > 0 && (
            <motion.button
              onClick={scrollToBottom}
              style={{ bottom: 'calc(var(--composer-overhang, 0px) + var(--spacing) * 3)' }}
              className="absolute bottom-3 left-1/2 z-40 flex size-7 -translate-x-1/2 cursor-pointer items-center justify-center rounded-full border border-border bg-background text-muted-foreground shadow-sm transition-colors hover:text-foreground"
              initial={{ opacity: 0, scale: 0.8 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.8 }}
              transition={{ duration: 0.15 }}
            >
              <ArrowDown className="size-3.5" />
            </motion.button>
          )}
        </AnimatePresence>
      </div>
      </TurnDetailStateProvider>
    </BotPanelSessionLinkProvider>
  )
}
