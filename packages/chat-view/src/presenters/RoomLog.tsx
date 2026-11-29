/**
 * A room's log (docs/features/bots.md §Group chat): the user's messages on the
 * right, each bot's on the left under its chip, and who is replying now.
 * Host-agnostic so the desktop room view and the phone render one log; each
 * host brings its own markdown renderer.
 */

import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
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
}

export function RoomLogPresenter({ messages, members, replyingBotId, waitingForUser, renderBody }: RoomLogPresenterProps) {
  const { t } = useTranslation()
  const memberOf = (botId: string) => members.find((member) => member.botId === botId) ?? { botId, name: t('rooms.formerMember'), slug: '' }
  const replying = replyingBotId ? memberOf(replyingBotId) : null
  return (
    <div className="flex min-w-0 flex-col gap-3.5" data-room-log>
      {messages.length === 0 && <p className="py-12 text-center text-sm text-muted-foreground">{t('rooms.empty')}</p>}
      {messages.map((message) => {
        const body = renderBody ? renderBody(message) : <p className="whitespace-pre-wrap break-words">{message.content}</p>
        if (message.sender.kind === 'user') {
          return (
            <div key={message.id} data-room-message="user">
              <BotChatUserBubble>{body}</BotChatUserBubble>
            </div>
          )
        }
        return (
          <div key={message.id} data-room-message="bot">
            <BotChatMessageBubble bot={memberOf(message.sender.botId)}>{body}</BotChatMessageBubble>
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
