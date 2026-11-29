/**
 * A room's log (docs/features/bots.md §Group chat): the user's messages on the
 * right, each bot's on the left under its chip, and who is replying now.
 * Host-agnostic so the desktop room view and the phone render one log; each
 * host brings its own markdown renderer.
 */

import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Check, ListChecks } from 'lucide-react'
import type { RoomMember, RoomMessage } from '@superone/shared/bot-rooms'
import { cn } from '@superone/ui/lib/utils'
import { BotChatMessageBubble, BotChatUserBubble, BotWorkingStatusBubble } from './BotChatTranscript'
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
  renderReactions?: (message: RoomMessage) => ReactNode
  selectionMode?: boolean
  selectedIds?: ReadonlySet<string>
  onToggleSelect?: (messageId: string) => void
  onStartSelect?: (messageId: string) => void
}

export function RoomLogPresenter({
  messages,
  members,
  replyingBotId,
  waitingForUser,
  renderBody,
  renderReactions,
  selectionMode = false,
  selectedIds,
  onToggleSelect,
  onStartSelect,
}: RoomLogPresenterProps) {
  const { t } = useTranslation()
  const memberOf = (botId: string) => members.find((member) => member.botId === botId) ?? { botId, name: t('rooms.formerMember'), slug: '' }
  const replying = replyingBotId ? memberOf(replyingBotId) : null
  return (
    <div className="flex min-w-0 flex-col gap-3.5" data-room-log>
      {messages.length === 0 && <p className="py-12 text-center text-sm text-muted-foreground">{t('rooms.empty')}</p>}
      {messages.map((message) => {
        const body = renderBody ? renderBody(message) : <p className="whitespace-pre-wrap break-words">{message.content}</p>
        const isSelected = selectionMode && Boolean(selectedIds?.has(message.id))
        const checkbox = selectionMode ? (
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
              'mt-1.5 flex size-4 shrink-0 cursor-pointer items-center justify-center rounded border transition-colors',
              isSelected
                ? 'border-primary bg-primary text-primary-foreground'
                : 'border-border bg-background hover:border-primary/60',
            )}
          >
            {isSelected && <Check className="size-3" />}
          </button>
        ) : null
        const selectTrigger = !selectionMode && onStartSelect ? (
          <button
            type="button"
            aria-label={t('bots.forward.select')}
            onClick={() => onStartSelect(message.id)}
            className="cursor-pointer text-muted-foreground opacity-0 transition-opacity hover:text-foreground group-hover/room-msg:opacity-100"
          >
            <ListChecks className="size-3" />
          </button>
        ) : null
        if (message.sender.kind === 'user') {
          return (
            <div
              key={message.id}
              data-room-message="user"
              onClick={selectionMode ? () => onToggleSelect?.(message.id) : undefined}
              className={cn(
                'group/room-msg flex items-start gap-2.5 rounded-xl transition-colors',
                selectionMode && 'cursor-pointer px-1.5 py-0.5 hover:bg-muted/35',
                isSelected && 'bg-primary/5',
              )}
            >
              {checkbox}
              <div className="flex min-w-0 flex-1 flex-col items-end gap-1">
                <div className="relative w-fit max-w-[85%]">
                  <BotChatUserBubble className="max-w-full">{body}</BotChatUserBubble>
                  {renderReactions?.(message)}
                </div>
                {selectTrigger}
              </div>
            </div>
          )
        }
        return (
          <div
            key={message.id}
            data-room-message="bot"
            onClick={selectionMode ? () => onToggleSelect?.(message.id) : undefined}
            className={cn(
              'group/room-msg flex items-start gap-2.5 rounded-xl transition-colors',
              selectionMode && 'cursor-pointer px-1.5 py-0.5 hover:bg-muted/35',
              isSelected && 'bg-primary/5',
            )}
          >
            {checkbox}
            <div className="flex min-w-0 flex-1 flex-col items-start gap-1">
              <div className="relative w-fit max-w-full">
                <BotChatMessageBubble bot={memberOf(message.sender.botId)}>{body}</BotChatMessageBubble>
                {renderReactions?.(message)}
              </div>
              {selectTrigger && <div className="pl-9">{selectTrigger}</div>}
            </div>
          </div>
        )
      })}
      {replying && (
        <BotWorkingStatusBubble bot={replying} statusText={t('rooms.replying', { name: replying.name })} />
      )}
      {!replying && waitingForUser && (
        <p className="rounded-md border border-border/60 bg-muted/30 px-2.5 py-1.5 text-xs text-muted-foreground" role="note">{t('rooms.waitingForUser')}</p>
      )}
    </div>
  )
}
