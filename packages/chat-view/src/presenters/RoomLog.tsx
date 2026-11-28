/**
 * A room's log (docs/features/bots.md §Group chat): the user's messages on the
 * right, each bot's on the left under its chip, and who is replying now.
 * Host-agnostic so the desktop room view and the phone render one log; each
 * host brings its own markdown renderer.
 */

import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Loader2 } from 'lucide-react'
import type { RoomMember, RoomMessage } from '@superone/shared/bot-rooms'
import { cn } from '@superone/ui/lib/utils'

export function RoomMemberChip({ member, className }: { member: Pick<RoomMember, 'name' | 'avatar'>; className?: string }) {
  return (
    <span className={cn('inline-flex min-w-0 items-center gap-1 text-xs font-medium text-foreground', className)}>
      <span
        aria-hidden
        className="flex size-4 shrink-0 items-center justify-center rounded bg-muted text-[11px] leading-none"
        style={member.avatar?.color ? { backgroundColor: member.avatar.color } : undefined}
      >
        {member.avatar?.emoji ?? member.name.slice(0, 1).toUpperCase()}
      </span>
      <span className="min-w-0 truncate">{member.name}</span>
    </span>
  )
}

export interface RoomLogPresenterProps {
  messages: readonly RoomMessage[]
  members: readonly RoomMember[]
  replyingBotId?: string
  waitingForUser?: boolean
  /** Renders a message body; defaults to plain text. */
  renderBody?: (message: RoomMessage) => ReactNode
}

export function RoomLogPresenter({ messages, members, replyingBotId, waitingForUser, renderBody }: RoomLogPresenterProps) {
  const { t } = useTranslation()
  const memberOf = (botId: string) => members.find((member) => member.botId === botId) ?? { botId, name: t('rooms.formerMember'), slug: '' }
  const replying = replyingBotId ? memberOf(replyingBotId) : null
  return (
    <div className="flex min-w-0 flex-col gap-3" data-room-log>
      {messages.length === 0 && <p className="py-12 text-center text-sm text-muted-foreground">{t('rooms.empty')}</p>}
      {messages.map((message) => {
        const body = renderBody ? renderBody(message) : <p className="whitespace-pre-wrap break-words">{message.content}</p>
        if (message.sender.kind === 'user') {
          return (
            <div key={message.id} className="flex justify-end" data-room-message="user">
              <div className="max-w-[85%] rounded-xl bg-muted/80 px-3 py-2 text-sm text-foreground">{body}</div>
            </div>
          )
        }
        return (
          <div key={message.id} className="flex min-w-0 flex-col gap-1" data-room-message="bot">
            <RoomMemberChip member={memberOf(message.sender.botId)} />
            <div className="min-w-0 max-w-full pl-5 text-sm text-foreground">{body}</div>
          </div>
        )
      })}
      {replying && (
        <div className="flex items-center gap-1.5 pl-0.5 text-xs text-muted-foreground" role="status">
          <Loader2 className="size-3 animate-spin" />
          {t('rooms.replying', { name: replying.name })}
        </div>
      )}
      {!replying && waitingForUser && (
        <p className="rounded-md border border-border/60 bg-muted/30 px-2.5 py-1.5 text-xs text-muted-foreground" role="note">{t('rooms.waitingForUser')}</p>
      )}
    </div>
  )
}
