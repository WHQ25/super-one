import { Fragment, memo, useCallback, useMemo, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { RoomMember, RoomMessage, RoomNotice } from '@superone/shared/bot-rooms'
import { cn } from '@superone/ui/lib/utils'
import { BotWorkingStatusBubble } from './BotChatTranscript'
import { BotMascotAvatar } from './BotMascotAvatar'
import { dateSeparators } from './message-time'
import {
  RoomMessageRow,
  type RoomQuoteTarget,
  type RoomReactionTarget,
  type RoomSpeakTarget,
} from './RoomMessageRow'

export type { RoomQuoteTarget, RoomReactionTarget, RoomSpeakTarget }

export function RoomMemberChip({ member, className }: { member: Pick<RoomMember, 'name' | 'avatar'>; className?: string }) {
  return (
    <span className={cn('inline-flex min-w-0 items-center gap-1.5 text-xs font-medium text-foreground', className)}>
      <BotMascotAvatar bot={member} size="xs" interactive={false} />
      <span className="min-w-0 truncate">{member.name}</span>
    </span>
  )
}

export interface RoomLogVirtualItem {
  id: string
  content: ReactNode
}

export interface RoomLogPresenterProps {
  messages: readonly RoomMessage[]
  members: readonly RoomMember[]
  offlineBotIds?: ReadonlySet<string>
  replyingBotIds?: readonly string[]
  waitingForUser?: boolean
  notices?: readonly RoomNotice[]
  renderBody?: (message: RoomMessage) => ReactNode
  renderMarkdown?: (text: string) => ReactNode
  renderReactions?: (target: RoomReactionTarget) => ReactNode
  hasReactions?: (target: RoomReactionTarget) => boolean
  renderSpeakButton?: (target: RoomSpeakTarget) => ReactNode
  renderItems?: (items: readonly RoomLogVirtualItem[]) => ReactNode
  onCopy?: (text: string) => Promise<boolean> | boolean | void
  selectionMode?: boolean
  selectedIds?: ReadonlySet<string>
  onToggleSelect?: (messageId: string) => void
  onStartSelect?: (messageId: string) => void
  onSingleForward?: (messageId: string) => void
  onQuote?: (target: RoomQuoteTarget) => void
  highlightedMessageId?: string | null
  highlightPhase?: 'a' | 'b'
}

const EMPTY_NOTICES: readonly RoomNotice[] = []

export const RoomLogPresenter = memo(function RoomLogPresenter({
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
  renderItems,
  onCopy,
  selectionMode = false,
  selectedIds,
  onToggleSelect,
  onStartSelect,
  onSingleForward,
  onQuote,
  highlightedMessageId,
  highlightPhase,
}: RoomLogPresenterProps) {
  const { t } = useTranslation()
  const memberById = useMemo(() => new Map(members.map((member) => [member.botId, member])), [members])
  const memberOf = useCallback(
    (botId: string) => memberById.get(botId) ?? { botId, name: t('rooms.formerMember'), slug: '' },
    [memberById, t],
  )
  const replying = useMemo(() => (replyingBotIds ?? []).map(memberOf), [replyingBotIds, memberOf])
  const notice = (item: RoomNotice) => (
    <p key={item.id} className="rounded-md border border-border/60 bg-muted/30 px-2.5 py-1.5 text-xs text-muted-foreground" role="note" data-room-notice={item.reason}>
      {t(`rooms.notice.${item.reason}`, { name: memberOf(item.botId).name })}
    </p>
  )
  const last = messages.at(-1)
  const nobodyMentioned = last?.sender.kind === 'user' && last.mentions.length === 0
  // The session-start stamp appears once the room is an hour old, checked again whenever messages change.
  // eslint-disable-next-line react-hooks/purity -- the separators are meant to read the clock on each recompute
  const dateSeparatorAt = useMemo(() => dateSeparators(messages, Date.now()), [messages])
  const noticesByIndex = useMemo(() => {
    if (!notices?.length || messages.length === 0) return null
    const map = new Map<number, RoomNotice[]>()
    for (let index = 0; index < messages.length; index++) {
      const msg = messages[index]!
      const next = messages[index + 1]
      const matched = notices.filter((item) => item.afterSeq >= msg.seq && (!next || item.afterSeq < next.seq))
      if (matched.length > 0) map.set(index, matched)
    }
    return map
  }, [messages, notices])

  const items = useMemo<RoomLogVirtualItem[]>(() => messages.map((message, index) => {
    const prev = index > 0 ? messages[index - 1] : undefined
    const senderBotId = message.sender.kind === 'bot' ? message.sender.botId : null
    return {
      id: message.id,
      content: (
        <RoomMessageRow
          message={message}
          prevSenderKind={prev?.sender.kind}
          separatorAt={dateSeparatorAt.get(message.id)}
          members={members}
          senderMember={senderBotId ? memberOf(senderBotId) : undefined}
          offlineLabel={senderBotId && offlineBotIds?.has(senderBotId) ? t('rooms.offline') : undefined}
          followingNotices={noticesByIndex?.get(index) ?? EMPTY_NOTICES}
          memberOf={memberOf}
          renderBody={renderBody}
          renderMarkdown={renderMarkdown}
          renderReactions={renderReactions}
          hasReactions={hasReactions}
          renderSpeakButton={renderSpeakButton}
          onCopy={onCopy}
          selectionMode={selectionMode}
          selectedIds={selectedIds}
          onToggleSelect={onToggleSelect}
          onStartSelect={onStartSelect}
          onSingleForward={onSingleForward}
          onQuote={onQuote}
          highlightPhase={highlightedMessageId === message.id ? highlightPhase : undefined}
        />
      ),
    }
  }), [
    dateSeparatorAt,
    hasReactions,
    highlightPhase,
    highlightedMessageId,
    memberOf,
    members,
    messages,
    noticesByIndex,
    offlineBotIds,
    onCopy,
    onQuote,
    onSingleForward,
    onStartSelect,
    onToggleSelect,
    renderBody,
    renderMarkdown,
    renderReactions,
    renderSpeakButton,
    selectedIds,
    selectionMode,
    t,
  ])

  return (
    <div className="flex min-w-0 flex-col gap-1.5" data-room-log>
      {messages.length === 0
        ? <p className="py-12 text-center text-sm text-muted-foreground">{t('rooms.empty')}</p>
        : renderItems
          ? renderItems(items)
          : items.map((item) => <Fragment key={item.id}>{item.content}</Fragment>)}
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
})
