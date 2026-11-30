import { memo } from 'react'
import { useTranslation } from 'react-i18next'
import { Loader2, MessagesSquare, Pause, PowerOff, TriangleAlert } from 'lucide-react'
import { formatUnreadCount, type BotSummary } from '@superone/shared/bot'
import type { RoomMember } from '@superone/shared/bot-rooms'
import { BotMascotAvatar, type BotMascotAvatarProps } from '@superone/chat-view/presenters/BotMascotAvatar'
import { cn } from '@superone/ui/lib/utils'
import { sidebarHoverCardRowClass } from './multi-host/SessionHoverCard'

export function UnreadCountBadge({ count, label }: { count: number; label: string }) {
  return (
    <span
      aria-label={label}
      className="absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-red-500 px-1 text-[10px] font-semibold leading-none text-white ring-2 ring-sidebar"
    >
      {formatUnreadCount(count)}
    </span>
  )
}

export function WorkingCornerBadge({ label, iconClassName }: { label: string; iconClassName?: string }) {
  return (
    <span
      aria-label={label}
      className="absolute -right-0.5 -bottom-0.5 flex size-3.5 items-center justify-center rounded-full bg-sidebar ring-1 ring-sidebar-border/80"
    >
      <Loader2 className={cn('size-2.5 animate-spin text-sidebar-foreground/85', iconClassName)} />
    </span>
  )
}

function roomGroupAvatarSurfaceClass(isActive?: boolean) {
  return isActive
    ? 'bg-sidebar-accent-foreground/[0.12] ring-1 ring-inset ring-sidebar-accent-foreground/[0.12]'
    : 'bg-sidebar-foreground/[0.08] ring-1 ring-inset ring-sidebar-foreground/[0.08]'
}

export function RoomGroupAvatar({ members, isActive }: { members: RoomMember[]; isActive?: boolean }) {
  if (members.length === 0) {
    return (
      <span
        data-room-group-avatar="empty"
        className={cn(
          'flex size-8 items-center justify-center rounded-lg text-sidebar-foreground/70',
          roomGroupAvatarSurfaceClass(isActive),
        )}
      >
        <MessagesSquare className="size-4" />
      </span>
    )
  }
  if (members.length === 1) {
    return (
      <div data-room-group-avatar="single" className="flex size-8 items-center justify-center overflow-hidden rounded-lg">
        <BotMascotAvatar bot={members[0]!} size="md" interactive={false} className="rounded-lg" />
      </div>
    )
  }
  const isThreeGrid = members.length >= 5
  const visible = members.slice(0, isThreeGrid ? 9 : 4)
  return (
    <div
      data-room-group-avatar={isThreeGrid ? '3x3' : '2x2'}
      className={cn(
        'grid size-8 content-center overflow-hidden rounded-lg p-0.5',
        roomGroupAvatarSurfaceClass(isActive),
        isThreeGrid ? 'grid-cols-3 gap-px' : 'grid-cols-2 gap-0.5',
      )}
    >
      {visible.map((member) => (
        <BotMascotAvatar
          key={member.botId}
          bot={member}
          size="xs"
          interactive={false}
          className={cn('aspect-square h-auto w-full', isThreeGrid ? 'rounded-[2px]' : 'rounded-[3px]')}
        />
      ))}
    </div>
  )
}

export function BotAvatar({ bot, className, size = 'sm', state }: {
  bot: Pick<BotSummary, 'name' | 'avatar'> & { state?: BotSummary['state']; isMain?: boolean }
  className?: string
  size?: BotMascotAvatarProps['size']
  state?: BotSummary['state']
}) {
  return <BotMascotAvatar bot={bot} size={size} state={state} className={className} />
}

export interface BotRowProps {
  bot: BotSummary
  isActive: boolean
  opening?: boolean
  onOpen: (bot: BotSummary) => void
}

export const BotRow = memo(function BotRow({ bot, isActive, opening = false, onOpen }: BotRowProps) {
  const { t } = useTranslation()
  const hasUnread = bot.unread > 0
  const subtitle = bot.lastReplyPreview ?? bot.description
  return (
    <button
      type="button"
      data-bot-id={bot.id}
      onClick={() => onOpen(bot)}
      title={bot.description}
      aria-busy={opening || undefined}
      className={cn(
        'group/bot flex w-full min-w-0 cursor-pointer items-center gap-2.5 overflow-hidden rounded-lg py-1.5 pl-2 pr-2 text-left transition-colors',
        'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-sidebar-ring',
        isActive ? 'bg-sidebar-accent sidebar-selected' : sidebarHoverCardRowClass,
        (bot.state === 'paused' || bot.harnessDisabled) && 'opacity-60',
      )}
    >
      <div className="relative flex size-8 shrink-0 items-center justify-center" data-bot-avatar-slot>
        <BotMascotAvatar bot={bot} size="md" state={bot.state} className="rounded-lg" />
        {hasUnread && <UnreadCountBadge count={bot.unread} label={t('bots.row.unread', { count: bot.unread })} />}
        {bot.state === 'working' && <WorkingCornerBadge label={t('bots.state.working')} />}
        {bot.sandbox?.state === 'starting' && bot.state !== 'working' && (
          <WorkingCornerBadge label={t('bots.row.sandboxStarting')} iconClassName="text-sidebar-foreground/75" />
        )}
        {opening && bot.state !== 'working' && bot.sandbox?.state !== 'starting' && (
          <WorkingCornerBadge label={t('bots.row.opening')} iconClassName="text-sidebar-foreground/75" />
        )}
      </div>
      <div className="flex min-w-0 flex-1 flex-col justify-center">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className={cn('min-w-0 flex-1 truncate text-sm leading-tight', hasUnread ? 'font-semibold' : 'font-medium')}>
            {bot.name}
          </span>
          {bot.state === 'waiting' && (
            <span className="shrink-0 truncate rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium leading-none text-amber-700 dark:text-amber-300">
              {t('bots.state.waiting')}
            </span>
          )}
          {bot.state === 'paused' && (
            <Pause aria-label={t('bots.state.paused')} className="size-3 shrink-0 text-sidebar-foreground/50" />
          )}
          {bot.harnessDisabled && (
            <PowerOff aria-label={t('bots.state.harnessDisabled')} className="size-3 shrink-0 text-sidebar-foreground/50" data-testid="bot-harness-disabled">
              <title>{t('bots.state.harnessDisabled')}</title>
            </PowerOff>
          )}
          {(bot.sandbox?.state === 'error' || bot.sandbox?.state === 'backend-missing') && (
            <TriangleAlert aria-label={t('bots.row.sandboxProblem')} className="size-3 shrink-0 text-amber-600 dark:text-amber-400">
              <title>{bot.sandbox.error ?? t('bots.row.sandboxProblem')}</title>
            </TriangleAlert>
          )}
        </div>
        <p
          className={cn(
            'mt-0.5 truncate text-xs leading-tight',
            isActive ? 'text-sidebar-accent-foreground/60' : 'text-sidebar-foreground/50',
          )}
          data-bot-preview
        >
          {subtitle || '\u00A0'}
        </p>
      </div>
    </button>
  )
})
