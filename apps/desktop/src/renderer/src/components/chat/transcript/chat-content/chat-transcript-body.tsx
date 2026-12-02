import { botFoldedMessageIds } from '@superone/shared/bot'
import { BotNoticeRow } from '@superone/chat-view/presenters/BotNoticeRow'
import { BotWorkingStatusBubble } from '@superone/chat-view/presenters/BotChatTranscript'
import { BotDmMessageRow, botDmExecutionStatus, hasBotDmVisibleContent } from './BotDmMessageRow'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { SlotChain, SlotHoc } from '@superone/ui-slots/react'
import { PluginSlotErrorBoundary, type ChatMessageRowSlotProps } from '@/lib/ui-slots'
import { useChatStore, useSessionScope } from '@/stores/chat'
import { useTranslation } from 'react-i18next'
import { AnimatePresence, motion } from 'motion/react'
import { ArrowDown, PenLine, Play, ShipWheel, Trash2 } from 'lucide-react'
import { ModPlacedRows, partitionPlacedRows, useModUiState } from '@superone/chat-view/mod-ui'
import type { ModPlacedRow } from '@superone/shared/mod-ui'
import type { ChatMessage as ChatMessageModel, ModelOption } from '@superone/shared/agent-types'
import type { TranscriptRow } from '@superone/shared/transcript-segments'
import { SystemNoticeRow } from '@superone/chat-view/presenters/SystemNoticeRow'
import { MessageDateSeparator } from '@superone/chat-view/presenters/MessageTime'
import type { TurnOutlineEntry } from '@superone/shared/turn-outline'
import { TurnDetailStateProvider } from '@superone/chat-view/TurnDetailSection'
import { ScrollArea } from '@superone/ui/components/ui/scroll-area'
import { IconButton } from '@superone/ui/components/ui/icon-button'
import type { ChatStore, PerSessionState, SessionWriteTarget } from '@/stores/chat-store/types'
import { useCodexRealtimeViewStore } from '@/stores/codex-realtime-view'
import { useQueuedSteeringStore } from '@/stores/queued-steering'
import {
  ChatMessage,
  CompactingIndicator,
  CompactIndicator,
  CompactErrorIndicator,
  parseCompactMarker,
  parseTurnMetaMarker,
  isRedundantTurnSummaryMarker,
  TurnMetaIndicator,
  RecappingIndicator,
} from '../ChatMessage'
import { ModelFallbackRow } from '../ModelFallbackRow'
import { ModelChangeSeparator } from '../ModelChangeSeparator'
import { PluginNoticeRow } from '../PluginNotice'
import { ChatSuggestions } from '../../chat-suggestions/ChatSuggestions'
import { SideChatEmptyState } from '../SideChatEmptyState'
import { BotEmptyState } from '@/components/bots/BotEmptyState'
import { isBotDmSession, useBotForProject } from '@/components/bots/use-active-bot'
import { BotPanelSessionLinkProvider } from '@/lib/session-links'
import { SelectionContextMenuZone } from '../../SelectionContextMenu'
import { ChatScrollIndicator } from '../ChatScrollIndicator'
import { VirtualTranscriptList, type VirtualTranscriptHandle } from '../VirtualTranscriptList'
import { RemoteTranscriptChrome, RemoteTranscriptEdges } from '../RemoteTranscriptChrome'
import { SessionProviderState } from '../SessionProviderState'

export function useTranscriptJump({
  displayedSessionId,
  displayMessages,
  pendingJump,
  stopAutoScroll,
}: {
  displayedSessionId: string | null | undefined
  displayMessages: readonly ChatMessageModel[]
  pendingJump: { view: string; turnId?: string; messageId?: string } | null | undefined
  stopAutoScroll?: () => void
}) {
  const transcriptRef = useRef<VirtualTranscriptHandle>(null)
  const messageTop = useCallback((id: string) => transcriptRef.current?.topOf(id) ?? null, [])
  const [jumpNonce, setJumpNonce] = useState(0)
  const pendingScrollIdRef = useRef<string | null>(null)
  const jumpToMessage = useCallback(
    (id: string) => {
      stopAutoScroll?.()
      pendingScrollIdRef.current = id
      setJumpNonce((n) => n + 1)
    },
    [stopAutoScroll],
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
    jumpToMessage(target.id)
    clearJump(displayedSessionId)
  }, [clearJump, displayMessages, displayedSessionId, jumpToMessage, pendingJump])

  useEffect(() => {
    const id = pendingScrollIdRef.current
    if (!id) return
    transcriptRef.current?.jumpTo(id)
    pendingScrollIdRef.current = null
  }, [jumpNonce])

  return { transcriptRef, messageTop, jumpToMessage }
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
  historyHydrated: boolean
  hasRealtimeTimeline: boolean
  sessionStatus: PerSessionState['status']
  awaitingAssistantReply: boolean
  apiRetry: PerSessionState['apiRetry']
  sideChatParentId: string | null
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
  isCompacting: boolean
  compactingStartedAt: number | null
  compactError: string | null
  dismissCompactError: () => void
  isRecapping: boolean
}

function InlineModPlaced({ rows }: { rows: readonly ModPlacedRow[] }) {
  if (rows.length === 0) return null
  return (
    <div data-mod-placed-inline="">
      <ModPlacedRows rows={rows} />
    </div>
  )
}

function PassthroughMessageRow({ children }: ChatMessageRowSlotProps): ReactNode {
  return children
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
  historyHydrated,
  hasRealtimeTimeline,
  sessionStatus,
  awaitingAssistantReply,
  apiRetry,
  sideChatParentId,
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
  const openBotRun = useCallback((sessionId: string) => {
    if (!projectPath) return
    void import('@/stores/chat-store/helpers/switch-to-session').then(async ({ switchToProjectSession }) => {
      const { useChatStore } = await import('@/stores/chat')
      await switchToProjectSession(() => useChatStore.getState(), projectPath, sessionId)
    })
  }, [projectPath])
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

  return (
    <BotPanelSessionLinkProvider enabled={isBotDm}>
      <TurnDetailStateProvider scope={displayedSessionId ?? 'default'}>
      <div className="chat-transcript-layout relative z-0 min-w-0 flex-1 overflow-hidden">
        {displayMessages.length === 0 && !historyHydrated && !hasRealtimeTimeline ? (
          <p className="py-16 text-center text-sm text-muted-foreground">{t('common.loading')}</p>
        ) : displayMessages.length === 0 && historyHydrated && sessionStatus !== 'streaming' && sessionStatus !== 'background' && !awaitingAssistantReply && !apiRetry ? (
          sideChatParentId
            ? <SideChatEmptyState />
            : activeBot && !sessionScope?.plainSession
              ? <BotEmptyState bot={activeBot} />
              : realtimeStarting
              ? <div data-testid="realtime-connecting-blank" className="flex-1" />
              : awaitingRealtimeTimeline
                ? <p className="py-16 text-center text-sm text-muted-foreground">{t('common.loading')}</p>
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
                  items={rows.filter((row) => !foldedBotReplies.has(row.source.id)).map((row) => {
                    const msg = row.message
                    if (msg.metadata?.systemNotice) {
                      return (
                        <div key={msg.id} data-message-id={row.id} className="chat-message-wrapper">
                          <SystemNoticeRow meta={msg.metadata.systemNotice} text={msg.content[0]?.type === 'text' ? msg.content[0].text : ''} />
                        </div>
                      )
                    }
                    const fallbackMeta = msg.metadata?.modelFallback
                    if (fallbackMeta) {
                      return (
                        <div key={msg.id} data-message-id={row.id} className="chat-message-wrapper">
                          <ModelFallbackRow meta={fallbackMeta} models={modelCatalog} />
                        </div>
                      )
                    }
                    const botNotice = msg.metadata?.botNotice
                    if (botNotice) {
                      return (
                        <div key={msg.id} data-message-id={row.id} className="chat-message-wrapper">
                          <BotNoticeRow meta={botNotice} onOpenSession={openBotRun} />
                        </div>
                      )
                    }
                    const pluginNotice = msg.metadata?.pluginNotice
                    if (pluginNotice) {
                      const text = msg.content[0]?.type === 'text' ? msg.content[0].text : ''
                      return (
                        <div key={msg.id} data-message-id={row.id} className="chat-message-wrapper">
                          <PluginNoticeRow meta={pluginNotice} text={text} />
                        </div>
                      )
                    }
                    const compactInfo = parseCompactMarker(msg)
                    if (compactInfo) {
                      if (isBotDm) return null
                      return (
                        <div key={row.id} data-message-id={row.id}>
                          <CompactIndicator
                            trigger={compactInfo.trigger}
                            preTokens={compactInfo.preTokens}
                            postTokens={compactInfo.postTokens}
                            durationMs={compactInfo.durationMs}
                          />
                        </div>
                      )
                    }
                    const turnMeta = parseTurnMetaMarker(msg)
                    if (turnMeta) {
                      if (isBotDm || isRedundantTurnSummaryMarker(turnMeta, displayMessages)) return null
                      return (
                        <div key={msg.id} data-message-id={row.id} className="chat-message-wrapper">
                          <TurnMetaIndicator meta={turnMeta} />
                        </div>
                      )
                    }
                    const separatorAt = row.id === msg.id ? dateSeparatorAt.get(msg.id) : undefined
                    const modelChange = row.id === msg.id ? msg.metadata?.modelChange : undefined
                    const placedAfterRow = row.final
                      ? (anchoredPlacedAfter.get(row.source.id) ?? anchoredPlacedAfter.get(msg.id))
                      : undefined
                    if (isBotDm && activeBot) {
                      const isRowStreaming = row.final && (msg.id === pendingMessageId || msg.id === displayLastAssistantMessageId) && sessionStatus === 'streaming'
                      if (!hasBotDmVisibleContent(msg)) return null
                      return (
                        <div key={msg.id} data-message-id={row.id} className="chat-message-wrapper">
                          {separatorAt !== undefined && <MessageDateSeparator at={separatorAt} />}
                          <BotDmMessageRow
                            bot={activeBot}
                            message={msg}
                            sessionId={displayedSessionId}
                            projectPath={projectPath}
                            isStreaming={isRowStreaming}
                          />
                        </div>
                      )
                    }
                    return (
                      <div key={msg.id} data-message-id={row.id} className="chat-message-wrapper">
                        {separatorAt !== undefined && <MessageDateSeparator at={separatorAt} />}
                        {modelChange && <ModelChangeSeparator meta={modelChange} models={modelCatalog} />}
                        <SlotHoc
                          name="chat.message.row"
                          component={PassthroughMessageRow}
                          props={{
                            messageId: msg.id,
                            role: msg.role,
                            isStreaming: row.final && (msg.id === pendingMessageId || msg.id === displayLastAssistantMessageId) && sessionStatus === 'streaming',
                            sessionId: displayedSessionId ?? null,
                            projectPath: projectPath ?? null,
                          }}
                        >
                          <ChatMessage
                            message={msg}
                            sessionStatus={sessionStatus}
                            isLastAssistant={row.final && (msg.id === pendingMessageId || msg.id === displayLastAssistantMessageId)}
                            pendingTurn={msg.id === pendingMessageId ? 'sending' : undefined}
                            apiRetry={row.final && row.source.id === retryTargetMessageId ? apiRetry : undefined}
                            onRetry={row.source.id === retryTargetMessageId ? onRetry : undefined}
                            showFooter={row.final}
                            sourceMessage={row.source}
                            followingMessage={row.following}
                            segmentId={row.id}
                            anchors={row.anchors}
                          />
                        </SlotHoc>
                        {placedAfterRow && <InlineModPlaced rows={placedAfterRow} />}
                      </div>
                    )
                  }).map((content, index) => ({
                    id: rows[index].id,
                    sourceId: rows[index].source.id,
                    anchors: rows[index].anchors,
                    content,
                  })).filter((item) => item.content !== null)}
                />
                {!isBotDm && <SessionProviderState />}
                {isBotDm && activeBot && botStatusText && (
                  <BotWorkingStatusBubble hideAvatar statusText={botStatusText} />
                )}
                {queuedMessages.map((msg, index) => (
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
                {isCompacting && <CompactingIndicator startedAt={compactingStartedAt} />}
                {!isCompacting && compactError && <CompactErrorIndicator error={compactError} onDismiss={dismissCompactError} />}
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
