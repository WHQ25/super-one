import { memo, useCallback, useMemo, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Check, Copy, Forward, ListChecks, Quote } from 'lucide-react'
import { roomDisplayText, roomMessagePlainText, type RoomForwardedMessage, type RoomMember, type RoomMessage, type RoomNotice } from '@superone/shared/bot-rooms'
import { TranscriptStateScope } from '@superone/ui/lib/chat/transcript-state'
import { cn } from '@superone/ui/lib/utils'
import {
  BotBubbleWithReactions,
  BotChatBotBubble,
  BotChatMessageBubble,
  BotChatUserBubble,
  BotSelectionCheckbox,
} from './BotChatTranscript'
import { buildRoomBotSegments, type BotRoomSegmentItem } from './bot-segments'
import { MessageDateSeparator, MessageTimestamp } from './MessageTime'
import { UserTextPresenter } from './UserText'
import { UserQuoteChips } from './UserMessageContent'
import { parseMessageContextText } from '@superone/shared/message-context-text'
import { RoomMentionMembersProvider } from './RoomMentionMembers'

export interface RoomReactionTarget {
  message: RoomMessage
  targetId: string
  legacyMessageId?: string
  excerpt: string
}

export interface RoomSpeakTarget {
  message: RoomMessage
  targetId: string
  text: string
}

export interface RoomQuoteTarget {
  message: RoomMessage
  text: string
}

function RoomCopyButton({
  text,
  onCopy,
  label,
}: {
  text: string
  onCopy: (text: string) => Promise<boolean> | boolean | void
  label: string
}) {
  const [copied, setCopied] = useState(false)
  const handleCopy = useCallback(async () => {
    const result = await onCopy(text)
    if (result === false) return
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }, [onCopy, text])
  return (
    <button
      type="button"
      aria-label={label}
      onClick={() => void handleCopy()}
      className="cursor-pointer transition-colors hover:text-foreground"
    >
      {copied ? <Check className="size-3 text-success" /> : <Copy className="size-3" />}
    </button>
  )
}

function RoomForwardedBlock({ items, renderText }: { items: readonly RoomForwardedMessage[]; renderText: (text: string) => ReactNode }) {
  const { t } = useTranslation()
  const names = [...new Set(items.map((item) => item.senderName))].join(', ')
  return (
    <div className="my-1 min-w-0 rounded-lg border-l-2 border-foreground/25 bg-background/50 px-2.5 py-1.5" data-room-forwarded="">
      <p className="flex min-w-0 items-center gap-1 text-xs font-medium text-muted-foreground">
        <Forward className="size-3 shrink-0" />
        <span className="min-w-0 truncate">{t('rooms.forwardedFrom', { names })}</span>
      </p>
      {items.map((item, index) => (
        <div key={index} className="mt-1.5 min-w-0" data-room-forwarded-message="">
          {items.length > 1 && <p className="text-xs font-medium text-foreground/80">{item.senderName}</p>}
          <div className="min-w-0 text-sm">{renderText(item.content)}</div>
        </div>
      ))}
    </div>
  )
}

export interface RoomMessageRowProps {
  message: RoomMessage
  prevSenderKind?: 'user' | 'bot'
  separatorAt?: number
  members: readonly RoomMember[]
  senderMember?: Pick<RoomMember, 'botId' | 'name' | 'avatar' | 'slug'>
  offlineLabel?: string
  followingNotices: readonly RoomNotice[]
  memberOf: (botId: string) => Pick<RoomMember, 'botId' | 'name' | 'avatar' | 'slug'>
  renderBody?: (message: RoomMessage) => ReactNode
  renderMarkdown?: (text: string) => ReactNode
  renderReactions?: (target: RoomReactionTarget) => ReactNode
  hasReactions?: (target: RoomReactionTarget) => boolean
  renderSpeakButton?: (target: RoomSpeakTarget) => ReactNode
  onCopy?: (text: string) => Promise<boolean> | boolean | void
  selectionMode: boolean
  selectedIds?: ReadonlySet<string>
  onToggleSelect?: (messageId: string) => void
  onStartSelect?: (messageId: string) => void
  onSingleForward?: (messageId: string) => void
  onQuote?: (target: RoomQuoteTarget) => void
  highlightPhase?: 'a' | 'b'
}

export const RoomMessageRow = memo(function RoomMessageRow({
  message,
  prevSenderKind,
  separatorAt,
  members,
  senderMember,
  offlineLabel,
  followingNotices,
  memberOf,
  renderBody,
  renderMarkdown,
  renderReactions,
  hasReactions,
  renderSpeakButton,
  onCopy,
  selectionMode,
  selectedIds,
  onToggleSelect,
  onStartSelect,
  onSingleForward,
  onQuote,
  highlightPhase,
}: RoomMessageRowProps) {
  const { t } = useTranslation()
  const renderText = useCallback(
    (text: string) => (renderMarkdown ? renderMarkdown(text) : <p className="whitespace-pre-wrap break-words">{text}</p>),
    [renderMarkdown],
  )
  const plainText = useMemo(() => roomMessagePlainText(message), [message])
  const shown = useMemo(
    () => (message.sender.kind === 'bot' ? roomDisplayText(message.content, members) : ''),
    [message.sender.kind, message.content, members],
  )
  // A user message keeps its quotes and comments as the text the bots read; its bubble shows them as chips.
  const userChips = useMemo(
    () => (message.sender.kind === 'user' ? parseMessageContextText(message.content) : null),
    [message.sender.kind, message.content],
  )
  const userWords = userChips ? userChips.text : message.content
  const useSegments = !(renderBody && !renderMarkdown)
  const builtSegments = useMemo(
    () => (message.sender.kind === 'bot' && useSegments ? buildRoomBotSegments(message.id, shown, message.content) : []),
    [message.sender.kind, useSegments, message.id, shown, message.content],
  )

  const noticesNodes = followingNotices.map((item) => (
    <p key={item.id} className="rounded-md border border-border/60 bg-muted/30 px-2.5 py-1.5 text-xs text-muted-foreground" role="note" data-room-notice={item.reason}>
      {t(`rooms.notice.${item.reason}`, { name: memberOf(item.botId).name })}
    </p>
  ))

  const renderSelectButton = (targetId: string) => onStartSelect ? (
    <button
      type="button"
      aria-label={t('bots.forward.select')}
      onClick={() => onStartSelect(targetId)}
      className="cursor-pointer transition-colors hover:text-foreground"
    >
      <ListChecks className="size-3" />
    </button>
  ) : null
  const renderForwardButton = (targetId: string, text: string) => onSingleForward && text ? (
    <button
      type="button"
      aria-label={t('bots.forward.forward')}
      onClick={() => onSingleForward(targetId)}
      className="cursor-pointer transition-colors hover:text-foreground"
    >
      <Forward className="size-3" />
    </button>
  ) : null
  const renderCopyButton = (text: string) => onCopy && text ? (
    <RoomCopyButton text={text} onCopy={onCopy} label={t('chat.messageMenu.copy')} />
  ) : null
  const renderQuoteButton = (text: string) => onQuote && text ? (
    <button
      type="button"
      aria-label={t('chat.selectionMenu.addToChat')}
      title={t('chat.selectionMenu.addToChat')}
      onClick={() => onQuote({ message, text })}
      className="cursor-pointer transition-colors hover:text-foreground"
    >
      <Quote className="size-3" />
    </button>
  ) : null
  const timestamp = message.createdAt ? (
    <MessageTimestamp iso={message.createdAt} className="inline-flex h-4 items-center" />
  ) : null

  if (message.sender.kind === 'user') {
    const userNote = !message.content
      ? null
      : (
        <RoomMentionMembersProvider members={members}>
          {renderBody
            ? renderBody(message)
            : <>
              <UserQuoteChips userSelections={userChips?.userSelections} replyComments={userChips?.replyComments} />
              {userWords && <UserTextPresenter text={userWords} promptKeywords={[]} />}
            </>}
        </RoomMentionMembersProvider>
      )
    const userBody = message.forwarded?.length
      ? <>{userNote}<RoomForwardedBlock items={message.forwarded} renderText={renderText} /></>
      : userNote
    const isSelected = selectionMode && Boolean(selectedIds?.has(message.id))
    const userReactionTarget: RoomReactionTarget = {
      message,
      targetId: message.id,
      excerpt: message.content,
    }
    const reactions = renderReactions?.(userReactionTarget)
    const messageHasReactions = Boolean(hasReactions?.(userReactionTarget))
    return (
      <>
        {separatorAt !== undefined && <MessageDateSeparator at={separatorAt} />}
        <div
          data-room-message="user"
          data-message-id={message.id}
          data-message-highlighted={highlightPhase}
          style={{ paddingTop: messageHasReactions ? 14 : 0 }}
          data-bot-reaction-headroom={messageHasReactions ? 'true' : undefined}
          onClick={selectionMode ? () => onToggleSelect?.(message.id) : undefined}
          className={cn(
            'group/room-msg flex items-center transition-[padding] duration-200 ease-out',
            selectionMode && '-mx-2 -my-1 cursor-pointer rounded-xl px-2 py-1 transition-colors hover:bg-muted/40',
          )}
        >
          <BotSelectionCheckbox
            visible={selectionMode}
            selected={isSelected}
            label={t('bots.forward.select')}
            onToggle={() => onToggleSelect?.(message.id)}
          />
          <div className={cn('flex min-w-0 flex-1 flex-col items-end gap-0.5', selectionMode && 'pointer-events-none select-none')}>
            <BotBubbleWithReactions reactions={reactions}>
              <BotChatUserBubble className="max-w-full">{userBody}</BotChatUserBubble>
            </BotBubbleWithReactions>
            {!selectionMode && (
              <div
                data-room-message-actions="user"
                className="flex h-3.5 flex-nowrap items-center gap-1.5 text-xs leading-none text-muted-foreground opacity-0 transition-opacity group-hover/room-msg:opacity-100 group-focus-within/room-msg:opacity-100"
              >
                {timestamp}
                {renderForwardButton(message.id, plainText)}
                {renderSelectButton(message.id)}
                {renderCopyButton(plainText)}
              </div>
            )}
          </div>
        </div>
        {noticesNodes}
      </>
    )
  }

  const segmentEntries: Array<{ seg: BotRoomSegmentItem; content: ReactNode }> =
    builtSegments.length > 0
      ? builtSegments.map((seg) => ({ seg, content: renderText(seg.text) }))
      : [{
          seg: {
            segmentId: message.id,
            kind: 'prose',
            text: shown,
            copyText: plainText,
            quoteText: plainText,
            forwardContent: plainText,
            speakText: message.content || undefined,
            excerpt: message.content,
          },
          content: useSegments ? renderText(shown) : renderBody!(message),
        }]
  const replyCopyText = segmentEntries.map((entry) => entry.seg.copyText.trim()).filter(Boolean).join('\n\n')
  const replySpeakText = segmentEntries.map((entry) => entry.seg.speakText?.trim()).filter(Boolean).join('\n\n')
  const replyQuoteText = segmentEntries.map((entry) => entry.seg.quoteText.trim()).filter(Boolean).join('\n\n')
  const replyForwardText = segmentEntries.map((entry) => entry.seg.forwardContent.trim()).filter(Boolean).join('\n\n')
  const reactionTarget: RoomReactionTarget = {
    message,
    targetId: message.id,
    excerpt: replyCopyText || plainText,
  }
  const messageReactions = renderReactions?.(reactionTarget)
  const messageHasReactions = Boolean(hasReactions?.(reactionTarget))
  const messageSelected = selectionMode && Boolean(selectedIds?.has(message.id))

  return (
    <>
      {separatorAt !== undefined && <MessageDateSeparator at={separatorAt} />}
      <div
        data-room-message="bot"
        data-message-id={message.id}
        data-message-highlighted={highlightPhase}
        className={cn(
          'flex items-center',
          prevSenderKind === 'bot' && separatorAt === undefined && 'mt-2',
        )}
      >
        <div className="min-w-0 flex-1">
          <BotChatMessageBubble bot={senderMember ?? memberOf(message.sender.botId)} offlineLabel={offlineLabel}>
            <div
              style={{ paddingTop: messageHasReactions ? 14 : 0 }}
              data-bot-reaction-headroom={messageHasReactions ? 'true' : undefined}
              onClick={selectionMode ? () => onToggleSelect?.(message.id) : undefined}
              className={cn(
                'group/room-msg flex items-center transition-[padding] duration-200 ease-out',
                selectionMode && '-mx-2 -my-1 cursor-pointer rounded-xl px-2 py-1 transition-colors hover:bg-muted/40',
              )}
            >
              <BotSelectionCheckbox
                visible={selectionMode}
                selected={messageSelected}
                label={t('bots.forward.select')}
                onToggle={() => onToggleSelect?.(message.id)}
              />
              <div className={cn('flex min-w-0 flex-1 flex-col items-start gap-0.5', selectionMode && 'pointer-events-none select-none')}>
                <div
                  data-bot-reply-anchor=""
                  className={cn(
                  'relative min-w-0',
                  segmentEntries.some((entry) => entry.seg.kind !== 'prose')
                    ? 'w-full max-w-full'
                    : 'w-fit max-w-[90%]',
                )}>
                <div className="space-y-1 [&>*:first-child]:!mt-0">
                  {segmentEntries.map(({ seg, content }) => (
                    <TranscriptStateScope key={seg.segmentId} id={seg.segmentId}>
                      <div data-bot-segment-id={seg.segmentId} className="min-w-0 max-w-full">
                        {seg.kind === 'prose' ? (
                          <BotChatBotBubble className="max-w-full">{content}</BotChatBotBubble>
                        ) : (
                          <div data-bot-standalone-block="" className="min-w-0 max-w-full">
                            {content}
                          </div>
                        )}
                      </div>
                    </TranscriptStateScope>
                  ))}
                </div>
                {messageReactions}
                </div>
                {!selectionMode && (
                  <div
                    data-room-message-actions="bot"
                    className="!mt-0.5 flex h-3.5 flex-nowrap items-center gap-1.5 text-xs leading-none text-muted-foreground opacity-0 transition-opacity group-hover/room-msg:opacity-100 group-focus-within/room-msg:opacity-100"
                  >
                    {renderCopyButton(replyCopyText)}
                    {replySpeakText ? renderSpeakButton?.({ message, targetId: message.id, text: replySpeakText }) : null}
                    {renderQuoteButton(replyQuoteText)}
                    {renderSelectButton(message.id)}
                    {renderForwardButton(message.id, replyForwardText)}
                    {timestamp}
                  </div>
                )}
              </div>
            </div>
          </BotChatMessageBubble>
        </div>
      </div>
      {noticesNodes}
    </>
  )
})
