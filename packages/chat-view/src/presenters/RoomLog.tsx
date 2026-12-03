/**
 * A room's log (docs/features/bots.md §Group chat): the user's messages on the
 * right, each bot's on the left under its chip, and who is replying now.
 * Host-agnostic so the desktop room view and the phone render one log; each
 * host brings its own markdown renderer.
 */

import { Fragment, useCallback, useMemo, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { AnimatePresence, motion } from 'motion/react'
import { Check, Copy, Forward, ListChecks, Quote } from 'lucide-react'
import { roomDisplayText, roomMessagePlainText, type RoomForwardedMessage, type RoomMember, type RoomMessage, type RoomNotice } from '@superone/shared/bot-rooms'
import { cn } from '@superone/ui/lib/utils'
import {
  BotBubbleWithReactions,
  BotChatBotBubble,
  BotChatMessageBubble,
  BotChatUserBubble,
  BotWorkingStatusBubble,
  splitMarkdownProseSegments,
} from './BotChatTranscript'
import { BotMascotAvatar } from './BotMascotAvatar'
import { dateSeparators } from './message-time'
import { MessageDateSeparator, MessageTimestamp } from './MessageTime'
import { UserTextPresenter } from './UserText'
import { RoomMentionMembersProvider } from './RoomMentionMembers'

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

export function RoomMemberChip({ member, className }: { member: Pick<RoomMember, 'name' | 'avatar'>; className?: string }) {
  return (
    <span className={cn('inline-flex min-w-0 items-center gap-1.5 text-xs font-medium text-foreground', className)}>
      <BotMascotAvatar bot={member} size="xs" interactive={false} />
      <span className="min-w-0 truncate">{member.name}</span>
    </span>
  )
}

/**
 * What the user forwarded with a message, set apart from the user's own note:
 * whose words they are, then the words. Never drawn as the user speaking.
 */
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

export interface RoomLogPresenterProps {
  messages: readonly RoomMessage[]
  members: readonly RoomMember[]
  /** Members that start no turn now (paused, or their harness is off): their messages are marked. */
  offlineBotIds?: ReadonlySet<string>
  /** Members taking a turn now; each replies on its own. */
  replyingBotIds?: readonly string[]
  waitingForUser?: boolean
  /** Mentioned members that did not reply; shown after the message they followed. */
  notices?: readonly RoomNotice[]
  renderBody?: (message: RoomMessage) => ReactNode
  renderMarkdown?: (text: string) => ReactNode
  renderReactions?: (message: RoomMessage) => ReactNode
  hasReactions?: (message: RoomMessage) => boolean
  renderSpeakButton?: (message: RoomMessage) => ReactNode
  onCopy?: (text: string) => Promise<boolean> | boolean | void
  selectionMode?: boolean
  selectedIds?: ReadonlySet<string>
  onToggleSelect?: (messageId: string) => void
  onStartSelect?: (messageId: string) => void
  onSingleForward?: (messageId: string) => void
  onQuote?: (message: RoomMessage) => void
}

export function RoomLogPresenter({
  messages,
  members,
  offlineBotIds,
  replyingBotIds,
  waitingForUser,
  notices,
  renderBody,
  renderMarkdown,
  renderReactions,
  hasReactions,
  renderSpeakButton,
  onCopy,
  selectionMode = false,
  selectedIds,
  onToggleSelect,
  onStartSelect,
  onSingleForward,
  onQuote,
}: RoomLogPresenterProps) {
  const { t } = useTranslation()
  const memberOf = (botId: string) => members.find((member) => member.botId === botId) ?? { botId, name: t('rooms.formerMember'), slug: '' }
  const replying = (replyingBotIds ?? []).map(memberOf)
  const notice = (item: RoomNotice) => (
    <p key={item.id} className="rounded-md border border-border/60 bg-muted/30 px-2.5 py-1.5 text-xs text-muted-foreground" role="note" data-room-notice={item.reason}>
      {t(`rooms.notice.${item.reason}`, { name: memberOf(item.botId).name })}
    </p>
  )
  // A notice follows the newest message there was when the turn was given up.
  const noticesAfter = (message: RoomMessage, next: RoomMessage | undefined) =>
    (notices ?? []).filter((item) => item.afterSeq >= message.seq && (!next || item.afterSeq < next.seq)).map(notice)
  const last = messages.at(-1)
  // A room is a forum: a message that mentions nobody starts no turn.
  const nobodyMentioned = last?.sender.kind === 'user' && last.mentions.length === 0
  const dateSeparatorAt = useMemo(() => dateSeparators(messages, Date.now()), [messages])
  return (
    <div className="flex min-w-0 flex-col gap-1.5" data-room-log>
      {messages.length === 0 && <p className="py-12 text-center text-sm text-muted-foreground">{t('rooms.empty')}</p>}
      {messages.map((message, index) => {
        const prev = index > 0 ? messages[index - 1] : undefined
        const separatorAt = dateSeparatorAt.get(message.id)
        const renderText = (text: string) =>
          renderMarkdown ? renderMarkdown(text) : <p className="whitespace-pre-wrap break-words">{text}</p>
        // A forward's note may be empty: then the forwarded messages are all there is to show.
        // Its @ chips are members of this room: each shows the member's avatar.
        const userNote = !message.content
          ? null
          : (
            <RoomMentionMembersProvider members={members}>
              {renderBody ? renderBody(message) : <UserTextPresenter text={message.content} promptKeywords={[]} />}
            </RoomMentionMembersProvider>
          )
        const userBody = message.forwarded?.length
          ? <>{userNote}<RoomForwardedBlock items={message.forwarded} renderText={renderText} /></>
          : userNote
        const plainText = roomMessagePlainText(message)
        const isSelected = selectionMode && Boolean(selectedIds?.has(message.id))
        const checkbox = (
          <AnimatePresence initial={false}>
            {selectionMode && (
              <motion.div
                initial={{ width: 0, opacity: 0, scale: 0.7 }}
                animate={{ width: 32, opacity: 1, scale: 1 }}
                exit={{ width: 0, opacity: 0, scale: 0.7 }}
                transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
                className="flex shrink-0 items-center justify-start overflow-hidden"
              >
                <button
                  type="button"
                  data-bot-select-checkbox=""
                  aria-pressed={isSelected}
                  aria-label={t('bots.forward.select')}
                  onClick={(e) => {
                    e.stopPropagation()
                    onToggleSelect?.(message.id)
                  }}
                  className={cn(
                    'flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-full border-[1.5px] transition-colors',
                    isSelected
                      ? 'border-primary bg-primary text-primary-foreground'
                      : 'border-muted-foreground/45 bg-transparent hover:border-primary/70',
                  )}
                >
                  {isSelected && <Check className="size-2.5 stroke-[2.5]" />}
                </button>
              </motion.div>
            )}
          </AnimatePresence>
        )
        const selectButton = onStartSelect ? (
          <button
            type="button"
            aria-label={t('bots.forward.select')}
            onClick={() => onStartSelect(message.id)}
            className="cursor-pointer transition-colors hover:text-foreground"
          >
            <ListChecks className="size-3" />
          </button>
        ) : null
        const forwardButton = onSingleForward && plainText ? (
          <button
            type="button"
            aria-label={t('bots.forward.forward')}
            onClick={() => onSingleForward(message.id)}
            className="cursor-pointer transition-colors hover:text-foreground"
          >
            <Forward className="size-3" />
          </button>
        ) : null
        const copyButton = onCopy && plainText ? (
          <RoomCopyButton text={plainText} onCopy={onCopy} label={t('chat.messageMenu.copy')} />
        ) : null
        const quoteButton = onQuote && plainText ? (
          <button
            type="button"
            aria-label={t('chat.selectionMenu.addToChat')}
            title={t('chat.selectionMenu.addToChat')}
            onClick={() => onQuote(message)}
            className="cursor-pointer transition-colors hover:text-foreground"
          >
            <Quote className="size-3" />
          </button>
        ) : null
        const timestamp = message.createdAt ? (
          <MessageTimestamp iso={message.createdAt} className="inline-flex h-4 items-center" />
        ) : null
        const reactions = renderReactions?.(message)
        const messageHasReactions = Boolean(hasReactions?.(message))
        if (message.sender.kind === 'user') {
          return (
            <Fragment key={message.id}>
              {separatorAt !== undefined && <MessageDateSeparator at={separatorAt} />}
              <motion.div
                data-room-message="user"
                data-message-id={message.id}
                initial={false}
                animate={{ paddingTop: messageHasReactions ? 14 : 0 }}
                transition={{ type: 'spring', stiffness: 420, damping: 28 }}
                data-bot-reaction-headroom={messageHasReactions ? 'true' : undefined}
                onClick={selectionMode ? () => onToggleSelect?.(message.id) : undefined}
                className={cn(
                  'group/room-msg flex items-center',
                  selectionMode && '-mx-2 -my-1 cursor-pointer rounded-xl px-2 py-1 transition-colors hover:bg-muted/40',
                )}
              >
                {checkbox}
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
                      {forwardButton}
                      {selectButton}
                      {copyButton}
                    </div>
                  )}
                </div>
              </motion.div>
              {noticesAfter(message, messages[index + 1])}
            </Fragment>
          )
        }
        // Bots address each other by handle; the user reads the member's name.
        const shown = roomDisplayText(message.content, members)
        const segments = renderBody && !renderMarkdown ? null : splitMarkdownProseSegments(shown)
        const lastProseIndex = segments ? segments.findLastIndex((segment) => segment.kind === 'prose') : 0
        const proseWithReactions = (content: ReactNode, key?: number) => (
          <BotBubbleWithReactions key={key} reactions={reactions}>
            <BotChatBotBubble className="max-w-full">{content}</BotChatBotBubble>
          </BotBubbleWithReactions>
        )
        return (
          <Fragment key={message.id}>
            {separatorAt !== undefined && <MessageDateSeparator at={separatorAt} />}
            <div
              data-room-message="bot"
              data-message-id={message.id}
              onClick={selectionMode ? () => onToggleSelect?.(message.id) : undefined}
              className={cn(
                'group/room-msg flex items-center',
                prev?.sender.kind === 'bot' && message.sender.kind === 'bot' && separatorAt === undefined && 'mt-2',
                selectionMode && '-mx-2 -my-1 cursor-pointer rounded-xl px-2 py-1 transition-colors hover:bg-muted/40',
              )}
            >
              {checkbox}
              <div className={cn('min-w-0 flex-1', selectionMode && 'pointer-events-none select-none')}>
                <BotChatMessageBubble bot={memberOf(message.sender.botId)} offlineLabel={offlineBotIds?.has(message.sender.botId) ? t('rooms.offline') : undefined}>
                  <div className="relative space-y-1 [&>*:first-child]:!mt-0">
                    {segments !== null && segments.length > 0 && lastProseIndex === -1 && reactions}
                    {segments === null ? (
                      proseWithReactions(renderBody!(message))
                    ) : segments.length > 0 ? (
                      segments.map((segment, index) => {
                        if (segment.kind !== 'prose') {
                          return (
                            <div key={index} data-bot-standalone-block="" className="min-w-0 max-w-full">
                              {renderText(segment.text)}
                            </div>
                          )
                        }
                        if (index === lastProseIndex) {
                          return proseWithReactions(renderText(segment.text), index)
                        }
                        return <BotChatBotBubble key={index}>{renderText(segment.text)}</BotChatBotBubble>
                      })
                    ) : (
                      proseWithReactions(renderText(shown))
                    )}
                    {!selectionMode && (
                      <div
                        data-room-message-actions="bot"
                        className="!mt-0.5 flex h-3.5 flex-nowrap items-center gap-1.5 text-xs leading-none text-muted-foreground opacity-0 transition-opacity group-hover/room-msg:opacity-100 group-focus-within/room-msg:opacity-100"
                      >
                        {copyButton}
                        {message.content ? renderSpeakButton?.(message) : null}
                        {quoteButton}
                        {selectButton}
                        {forwardButton}
                        {timestamp}
                      </div>
                    )}
                  </div>
                </BotChatMessageBubble>
              </div>
            </div>
            {noticesAfter(message, messages[index + 1])}
          </Fragment>
        )
      })}
      {messages.length === 0 && (notices ?? []).map(notice)}
      {replying.map((member) => (
        <BotWorkingStatusBubble key={member.botId} bot={member} hideAvatar={false} statusText={t('rooms.replying', { name: member.name })} />
      ))}
      {!replying.length && (waitingForUser || nobodyMentioned) && (
        <p className="rounded-md border border-border/60 bg-muted/30 px-2.5 py-1.5 text-xs text-muted-foreground" role="note" data-room-note={waitingForUser ? 'waiting' : 'no-mention'}>
          {t(waitingForUser ? 'rooms.waitingForUser' : 'rooms.noMention')}
        </p>
      )}
    </div>
  )
}
