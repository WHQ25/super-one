/**
 * A room's log (docs/features/bots.md §Group chat): the user's messages on the
 * right, each bot's on the left under its chip, and who is replying now.
 * Host-agnostic so the desktop room view and the phone render one log; each
 * host brings its own markdown renderer.
 */

import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { AnimatePresence, motion } from 'motion/react'
import { Check, Forward, ListChecks } from 'lucide-react'
import type { RoomMember, RoomMessage } from '@superone/shared/bot-rooms'
import { cn } from '@superone/ui/lib/utils'
import {
  BotChatBotBubble,
  BotChatMessageBubble,
  BotChatUserBubble,
  BotWorkingStatusBubble,
  splitMarkdownProseSegments,
} from './BotChatTranscript'
import { BotMascotAvatar } from './BotMascotAvatar'

export function RoomMemberChip({ member, className }: { member: Pick<RoomMember, 'name' | 'avatar'>; className?: string }) {
  return (
    <span className={cn('inline-flex min-w-0 items-center gap-1.5 text-xs font-medium text-foreground', className)}>
      <BotMascotAvatar bot={member} size="xs" interactive={false} />
      <span className="min-w-0 truncate">{member.name}</span>
    </span>
  )
}

export interface RoomLogPresenterProps {
  messages: readonly RoomMessage[]
  members: readonly RoomMember[]
  replyingBotId?: string
  waitingForUser?: boolean
  renderBody?: (message: RoomMessage) => ReactNode
  renderMarkdown?: (text: string) => ReactNode
  renderReactions?: (message: RoomMessage) => ReactNode
  selectionMode?: boolean
  selectedIds?: ReadonlySet<string>
  onToggleSelect?: (messageId: string) => void
  onStartSelect?: (messageId: string) => void
  onSingleForward?: (messageId: string) => void
}

export function RoomLogPresenter({
  messages,
  members,
  replyingBotId,
  waitingForUser,
  renderBody,
  renderMarkdown,
  renderReactions,
  selectionMode = false,
  selectedIds,
  onToggleSelect,
  onStartSelect,
  onSingleForward,
}: RoomLogPresenterProps) {
  const { t } = useTranslation()
  const memberOf = (botId: string) => members.find((member) => member.botId === botId) ?? { botId, name: t('rooms.formerMember'), slug: '' }
  const replying = replyingBotId ? memberOf(replyingBotId) : null
  return (
    <div className="flex min-w-0 flex-col gap-1.5" data-room-log>
      {messages.length === 0 && <p className="py-12 text-center text-sm text-muted-foreground">{t('rooms.empty')}</p>}
      {messages.map((message) => {
        const renderText = (text: string) =>
          renderMarkdown ? renderMarkdown(text) : <p className="whitespace-pre-wrap break-words">{text}</p>
        const userBody = renderBody && !renderMarkdown ? renderBody(message) : renderText(message.content)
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
        const actionRow = !selectionMode && (onStartSelect || onSingleForward) ? (
          <div className="-mb-1.5 flex h-3.5 items-center gap-1.5 leading-none text-muted-foreground opacity-0 transition-opacity group-hover/room-msg:opacity-100">
            {onStartSelect && (
              <button
                type="button"
                aria-label={t('bots.forward.select')}
                onClick={() => onStartSelect(message.id)}
                className="cursor-pointer transition-colors hover:text-foreground"
              >
                <ListChecks className="size-3" />
              </button>
            )}
            {onSingleForward && (
              <button
                type="button"
                aria-label={t('bots.forward.forward')}
                onClick={() => onSingleForward(message.id)}
                className="cursor-pointer transition-colors hover:text-foreground"
              >
                <Forward className="size-3" />
              </button>
            )}
          </div>
        ) : null
        if (message.sender.kind === 'user') {
          return (
            <div
              key={message.id}
              data-room-message="user"
              onClick={selectionMode ? () => onToggleSelect?.(message.id) : undefined}
              className={cn(
                'group/room-msg flex items-center',
                selectionMode && '-mx-2 -my-1 cursor-pointer rounded-xl px-2 py-1 transition-colors hover:bg-muted/40',
              )}
            >
              {checkbox}
              <div className={cn('flex min-w-0 flex-1 flex-col items-end gap-0.5', selectionMode && 'pointer-events-none select-none')}>
                <div className="relative w-fit min-w-0 max-w-[90%] @xl:max-w-[92%] @2xl:max-w-[94%]">
                  <BotChatUserBubble className="max-w-full @xl:max-w-full @2xl:max-w-full">{userBody}</BotChatUserBubble>
                  {renderReactions?.(message)}
                </div>
                {actionRow}
              </div>
            </div>
          )
        }
        const segments = renderBody && !renderMarkdown ? null : splitMarkdownProseSegments(message.content)
        return (
          <div
            key={message.id}
            data-room-message="bot"
            onClick={selectionMode ? () => onToggleSelect?.(message.id) : undefined}
            className={cn(
              'group/room-msg flex items-center',
              selectionMode && '-mx-2 -my-1 cursor-pointer rounded-xl px-2 py-1 transition-colors hover:bg-muted/40',
            )}
          >
            {checkbox}
            <div className={cn('flex min-w-0 flex-1 flex-col items-start gap-0.5', selectionMode && 'pointer-events-none select-none')}>
              <div className="relative w-fit max-w-full">
                <BotChatMessageBubble bot={memberOf(message.sender.botId)}>
                  <div className="space-y-1 [&>*:first-child]:!mt-0">
                    {segments === null ? (
                      <BotChatBotBubble>{renderBody!(message)}</BotChatBotBubble>
                    ) : segments.length > 0 ? (
                      segments.map((segment, index) =>
                        segment.kind === 'prose' ? (
                          <BotChatBotBubble key={index}>{renderText(segment.text)}</BotChatBotBubble>
                        ) : (
                          <div key={index} data-bot-standalone-block="" className="min-w-0 max-w-full">
                            {renderText(segment.text)}
                          </div>
                        ),
                      )
                    ) : (
                      <BotChatBotBubble>{renderText(message.content)}</BotChatBotBubble>
                    )}
                  </div>
                </BotChatMessageBubble>
                {renderReactions?.(message)}
              </div>
              {actionRow && <div className="pl-9">{actionRow}</div>}
            </div>
          </div>
        )
      })}
      {replying && (
        <BotWorkingStatusBubble bot={replying} hideAvatar={false} statusText={t('rooms.replying', { name: replying.name })} />
      )}
      {!replying && waitingForUser && (
        <p className="rounded-md border border-border/60 bg-muted/30 px-2.5 py-1.5 text-xs text-muted-foreground" role="note">{t('rooms.waitingForUser')}</p>
      )}
    </div>
  )
}
