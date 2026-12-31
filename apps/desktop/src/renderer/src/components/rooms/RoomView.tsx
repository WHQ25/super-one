import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowDown, Loader2 } from 'lucide-react'
import { Button } from '@superone/ui/components/ui/button'
import { cn } from '@superone/ui/lib/utils'
import { botIsOffline, type BotSummary, type ForwardableMessage } from '@superone/shared/bot'
import type { BotManagementAPI } from '@superone/shared/bot-management'
import { ROOM_MEMBERS_MIN, roomDisplayText, roomMessagePlainText } from '@superone/shared/bot-rooms'
import { RoomLogPresenter, type RoomLogVirtualItem, type RoomQuoteTarget, type RoomReactionTarget, type RoomSpeakTarget } from '@superone/chat-view/presenters/RoomLog'
import { buildRoomBotSegments } from '@superone/chat-view/presenters/bot-segments'
import { tryCopy } from '@/lib/clipboard'
import { escapeCssAttrValue, useMessageHighlight } from '@/hooks/useMessageHighlight'
import type { ReplyComment } from '@/stores/chat'
import { useMessageJumpStore } from '@/stores/message-jump'
import { SelectionContextMenuZone } from '../chat/SelectionContextMenu'
import { BotForwardDialog, BotSelectionBar } from '../bots/BotForwardDialog'
import { ChatInput } from '../chat/composer/ChatInput'
import { DesktopUserBubblePorts } from '../chat/transcript/user-bubble-ports'
import { SpeakReplyButton } from '../chat/transcript/SpeakReplyButton'
import { VirtualTranscriptList, type VirtualTranscriptHandle } from '../chat/transcript/VirtualTranscriptList'
import { BotStickerReactions } from '../chat/transcript/chat-content/BotStickerReactions'
import { useBotReactionsStore } from '../chat/transcript/chat-content/bot-reactions-store'
import { useBotSelectionStore } from '../chat/transcript/chat-content/bot-selection-store'
import { useChatDensityScale } from '../chat/transcript/chat-content/use-chat-density-scale'
import { useBots } from '../sidebar/use-bots'
import { useRoomScroll } from './use-room-scroll'
import { useRoom } from './use-rooms'

export interface RoomViewProps {
  roomId: string
  api?: BotManagementAPI
  bots?: BotSummary[]
  renderMarkdown?: (text: string) => React.ReactNode
  markRead?: boolean
}

export function RoomView({ roomId, api = window.app.bots, bots: providedBots, renderMarkdown, markRead = true }: RoomViewProps) {
  const { t } = useTranslation()
  const { messages, summary, error, reload } = useRoom(roomId, api)
  const loadedBots = useBots(providedBots === undefined, api)
  const bots = providedBots ?? loadedBots
  const [forwardOpen, setForwardOpen] = useState(false)
  const [quotes, setQuotes] = useState<string[]>([])
  const [replyComments, setReplyComments] = useState<ReplyComment[]>([])
  // Another room starts without this one's quotes and comments, reset while rendering.
  const [draftsFor, setDraftsFor] = useState(roomId)
  if (draftsFor !== roomId) {
    setDraftsFor(roomId)
    setQuotes([])
    setReplyComments([])
  }
  const replyCommentStore = useMemo(() => ({
    comments: replyComments,
    add: (comment: ReplyComment) => setReplyComments((prev) => [...prev, comment]),
    update: (id: string, text: string) =>
      setReplyComments((prev) => prev.map((c) => (c.id === id ? { ...c, text } : c))),
    remove: (id: string) => setReplyComments((prev) => prev.filter((c) => c.id !== id)),
  }), [replyComments])
  const selectionScope = `room:${roomId}`
  const activeScopeId = useBotSelectionStore((s) => s.activeScopeId)
  const selectedIds = useBotSelectionStore((s) => s.selectedIds)
  const singleForward = useBotSelectionStore((s) => s.singleForward)
  const startSelection = useBotSelectionStore((s) => s.startSelection)
  const toggleSelection = useBotSelectionStore((s) => s.toggleSelection)
  const clearSelection = useBotSelectionStore((s) => s.clearSelection)
  const openSingleForward = useBotSelectionStore((s) => s.openSingleForward)
  const closeSingleForward = useBotSelectionStore((s) => s.closeSingleForward)
  const selectionMode = activeScopeId === selectionScope
  const roomReactions = useBotReactionsStore((s) => s.bySession[selectionScope])
  const reactionMessageIds = useMemo(
    () => new Set((roomReactions ?? []).map((r) => r.messageId)),
    [roomReactions],
  )
  const isSingleForwardOpen = singleForward?.scopeId === selectionScope
  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds])
  const containerRef = useRef<HTMLDivElement>(null)
  const densityStyle = useChatDensityScale(containerRef)
  const pendingSearchJump = useMessageJumpStore((s) => s.pending)
  const clearSearchJump = useMessageJumpStore((s) => s.clearJump)
  const hasPendingRoomJump = pendingSearchJump?.kind === 'room'
    && pendingSearchJump.roomId === roomId
    && (messages === null || messages.some((message) => message.id === pendingSearchJump.messageId))
  const { viewportRef, contentRef, atBottom, reading, newCount, scrollToBottom, pauseAutoScroll, isFollowingEnd } = useRoomScroll(messages, {
    suppressInitialScroll: hasPendingRoomJump,
  })
  const transcriptRef = useRef<VirtualTranscriptHandle>(null)
  const { highlightedMessageId, highlightPhase, highlightMessage } = useMessageHighlight(roomId)

  useEffect(() => {
    if (!pendingSearchJump || pendingSearchJump.kind !== 'room' || pendingSearchJump.roomId !== roomId) return
    if (messages === null) return
    if (!messages.some((message) => message.id === pendingSearchJump.messageId)) {
      clearSearchJump(pendingSearchJump.nonce)
      return
    }
    pauseAutoScroll()
    if (transcriptRef.current) {
      transcriptRef.current.jumpTo(pendingSearchJump.messageId, { align: 'center' })
    } else {
      const target = contentRef.current?.querySelector<HTMLElement>(
        `[data-message-id="${escapeCssAttrValue(pendingSearchJump.messageId)}"]`,
      )
      target?.scrollIntoView({ block: 'center' })
    }
    highlightMessage(pendingSearchJump.messageId)
    clearSearchJump(pendingSearchJump.nonce)
  }, [clearSearchJump, contentRef, highlightMessage, messages, pauseAutoScroll, pendingSearchJump, roomId])
  const members = useMemo(() => summary?.members ?? [], [summary])
  const firstMemberBotId = members[0]?.botId ?? roomId
  const handleToggleSelect = useCallback((id: string) => toggleSelection(selectionScope, id), [selectionScope, toggleSelection])
  const handleStartSelect = useCallback((id: string) => startSelection(selectionScope, id), [selectionScope, startSelection])
  const handleSingleForward = useCallback((id: string) => openSingleForward(selectionScope, id), [openSingleForward, selectionScope])
  const handleQuote = useCallback(({ text }: RoomQuoteTarget) => {
    const trimmed = text.trim()
    if (trimmed) setQuotes((prev) => [...prev, trimmed])
  }, [])
  const handleAddToChat = useCallback((text: string) => setQuotes((prev) => [...prev, text]), [])
  const renderRoomReactions = useCallback(({ message, targetId, legacyMessageId, excerpt }: RoomReactionTarget) => (
    <BotStickerReactions
      botId={message.sender.kind === 'bot' ? message.sender.botId : firstMemberBotId}
      sessionId={selectionScope}
      messageId={targetId}
      legacyMessageId={legacyMessageId}
      messageExcerpt={excerpt}
      canUserReact={message.sender.kind !== 'user'}
      disabled={selectionMode}
      placement="top-right"
    />
  ), [firstMemberBotId, selectionMode, selectionScope])
  const hasRoomReactions = useCallback(({ targetId, legacyMessageId }: RoomReactionTarget) => (
    !selectionMode &&
    (reactionMessageIds.has(targetId) ||
      (legacyMessageId !== undefined && reactionMessageIds.has(legacyMessageId)))
  ), [reactionMessageIds, selectionMode])
  const renderRoomSpeakButton = useCallback(({ targetId, text }: RoomSpeakTarget) => (
    <SpeakReplyButton messageId={targetId} text={text} />
  ), [])
  const renderRoomItems = useCallback((items: readonly RoomLogVirtualItem[]) => (
    <VirtualTranscriptList
      key={roomId}
      viewportRef={viewportRef}
      apiRef={transcriptRef}
      items={items}
      highlightedId={highlightedMessageId}
      highlightPhase={highlightPhase}
      isFollowingEnd={isFollowingEnd}
    />
  ), [highlightPhase, highlightedMessageId, isFollowingEnd, roomId, viewportRef])
  // From the live bot list, so a member paused while the room is open is marked at once.
  const offlineBotIds = useMemo(() => new Set(bots.filter(botIsOffline).map((bot) => bot.id)), [bots])
  const forwardableMessages = useMemo<ForwardableMessage[]>(() => {
    if (!messages) return []
    const activeIds = isSingleForwardOpen && singleForward
      ? new Set([singleForward.messageId])
      : forwardOpen && selectionMode
        ? selectedSet
        : null
    if (!activeIds) return []
    const result: ForwardableMessage[] = []
    for (const message of messages) {
      const sender = message.sender
      if (sender.kind === 'user') {
        if (!activeIds.has(message.id)) continue
        result.push({
          id: message.id,
          senderName: t('bots.forward.you'),
          content: roomMessagePlainText(message),
          createdAt: message.createdAt,
        })
        continue
      }
      const senderName = members.find((m) => m.botId === sender.botId)?.name ?? t('rooms.formerMember')
      const shown = roomDisplayText(message.content, members)
      const segments = buildRoomBotSegments(message.id, shown, message.content)
      if (segments.length === 0) {
        if (!activeIds.has(message.id)) continue
        result.push({
          id: message.id,
          senderName,
          content: roomMessagePlainText(message),
          createdAt: message.createdAt,
        })
        continue
      }
      const wholeMessage = activeIds.has(message.id)
      const picked = segments.filter((seg) => wholeMessage || activeIds.has(seg.segmentId))
      const content = picked.map((seg) => seg.forwardContent.trim()).filter(Boolean).join('\n\n')
      if (!content) continue
      result.push({
        id: message.id,
        senderName,
        content,
        createdAt: message.createdAt,
      })
    }
    return result
  }, [forwardOpen, selectionMode, isSingleForwardOpen, singleForward, messages, selectedSet, members, t])

  // Read means seen: the user is at the end of the log, in a window that has focus.
  useEffect(() => {
    if (markRead && reading && messages && summary?.unread) void api.markRoomRead(roomId)
  }, [markRead, reading, messages, summary?.unread, api, roomId])

  return (
    <div ref={containerRef} className="chat-transcript-layout flex h-full min-h-0 min-w-0 flex-1 flex-col" style={densityStyle} data-room-view={roomId}>
      <div ref={viewportRef} className="min-h-0 flex-1 overflow-y-auto" data-room-viewport="">
        <div ref={contentRef} className="mx-auto w-full max-w-4xl px-4 py-4 [--chat-reading-column:var(--container-4xl,56rem)]">
          {messages === null && error
            ? (
              <div className="flex flex-col items-center gap-2 py-12 text-sm text-muted-foreground" role="alert" data-room-load-error>
                <p>{t('rooms.loadFailed')}</p>
                <p className="max-w-full break-words text-xs">{error}</p>
                <Button size="sm" variant="outline" onClick={() => void reload()}>{t('common.retry')}</Button>
              </div>
            )
            : messages === null
            ? <div className="flex justify-center py-12 text-muted-foreground"><Loader2 className="size-5 animate-spin" /></div>
            : (
              <DesktopUserBubblePorts>
                <SelectionContextMenuZone
                  disabled={selectionMode}
                  allowSideChat={false}
                  onAddToChat={handleAddToChat}
                  replyCommentStore={replyCommentStore}
                >
                  <RoomLogPresenter
                    messages={messages}
                    members={members}
                    offlineBotIds={offlineBotIds}
                    replyingBotIds={summary?.replyingBotIds}
                    waitingForUser={summary?.waitingForUser}
                    notices={summary?.notices}
                    renderMarkdown={renderMarkdown}
                    renderReactions={renderRoomReactions}
                    hasReactions={hasRoomReactions}
                    renderSpeakButton={renderRoomSpeakButton}
                    renderItems={renderRoomItems}
                    onCopy={tryCopy}
                    selectionMode={selectionMode}
                    selectedIds={selectedSet}
                    onToggleSelect={handleToggleSelect}
                    onStartSelect={handleStartSelect}
                    onSingleForward={handleSingleForward}
                    onQuote={handleQuote}
                    highlightedMessageId={highlightedMessageId}
                    highlightPhase={highlightPhase}
                  />
                </SelectionContextMenuZone>
              </DesktopUserBubblePorts>
            )}
        </div>
      </div>
      {!atBottom && messages !== null && (
        // No height of its own: the button floats over the end of the log, above the composer.
        <div className="relative h-0 shrink-0">
          <button
            type="button"
            onClick={scrollToBottom}
            aria-label={newCount ? undefined : t('rooms.jumpToLatest')}
            data-room-jump={newCount}
            className={cn(
              'absolute bottom-3 left-1/2 z-10 flex h-7 -translate-x-1/2 cursor-pointer items-center justify-center gap-1 rounded-full border border-border bg-background text-xs font-medium whitespace-nowrap shadow-sm transition-colors',
              newCount ? 'px-3 text-foreground hover:bg-muted' : 'w-7 text-muted-foreground hover:text-foreground',
            )}
          >
            <ArrowDown className="size-3.5 shrink-0" />
            {newCount > 0 && t('rooms.newMessages', { count: newCount })}
          </button>
        </div>
      )}
      <div className="shrink-0">
        {selectionMode ? (
          <div className="mx-auto w-full min-w-0 max-w-3xl px-3 py-2">
            <BotSelectionBar
              count={selectedIds.length}
              onForward={() => setForwardOpen(true)}
              onCancel={clearSelection}
            />
          </div>
        ) : summary?.needsMembers ? (
          // Nothing can be posted to it: the composer would only fail.
          <p className="mx-auto w-full max-w-3xl px-4 py-3 text-sm text-muted-foreground" role="note" data-room-needs-members>
            {t('rooms.needsMembers', { min: ROOM_MEMBERS_MIN })}
          </p>
        ) : (
          <ChatInput
            autoFocusOnMount={false}
            room={{
              members,
              bots,
              replying: Boolean(summary?.replyingBotIds?.length),
              quotes,
              onRemoveQuoteAt: (index) => setQuotes((prev) => prev.filter((_, i) => i !== index)),
              onClearQuotes: () => setQuotes([]),
              replyComments,
              onRemoveReplyComment: (id) => setReplyComments((prev) => prev.filter((c) => c.id !== id)),
              onClearReplyComments: () => setReplyComments([]),
              onSend: async (text, options) => {
                await api.postRoomMessage(roomId, text, options)
              },
              onStop: () => api.stopRoom(roomId),
            }}
          />
        )}
      </div>
      <BotForwardDialog
        open={forwardOpen || isSingleForwardOpen}
        messages={forwardableMessages}
        api={api}
        bots={bots}
        excludeRoomId={roomId}
        onOpenChange={(open) => {
          if (!open) {
            setForwardOpen(false)
            closeSingleForward()
          }
        }}
        onForwarded={() => {
          clearSelection()
          closeSingleForward()
        }}
      />
    </div>
  )
}
