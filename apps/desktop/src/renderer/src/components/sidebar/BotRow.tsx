import { memo } from 'react'
import { useTranslation } from 'react-i18next'
import { Loader2, Pause, TriangleAlert } from 'lucide-react'
import { formatUnreadCount, type BotSummary } from '@superone/shared/bot'
import { cn } from '@superone/ui/lib/utils'
import { sidebarHoverCardRowClass } from './multi-host/SessionHoverCard'

/** The bot's emoji on its color, or the first letter of its name. */
export function BotAvatar({ bot, className }: { bot: Pick<BotSummary, 'name' | 'avatar'>; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn('flex size-5 shrink-0 items-center justify-center rounded-md bg-sidebar-accent text-[13px] leading-none', className)}
      style={bot.avatar?.color ? { backgroundColor: bot.avatar.color } : undefined}
    >
      {bot.avatar?.emoji ?? bot.name.slice(0, 1).toUpperCase()}
    </span>
  )
}

export interface BotRowProps {
  bot: BotSummary
  isActive: boolean
  opening?: boolean
  onOpen: (bot: BotSummary) => void
}

/** One bot in the sidebar: avatar, name, what it is doing, and how many replies the user has not read. */
export const BotRow = memo(function BotRow({ bot, isActive, opening = false, onOpen }: BotRowProps) {
  const { t } = useTranslation()
  const unread = bot.unread > 0 ? formatUnreadCount(bot.unread) : null
  return (
    <button
      type="button"
      data-bot-id={bot.id}
      onClick={() => onOpen(bot)}
      title={bot.description}
      className={cn(
        'group/bot flex w-full min-w-0 cursor-pointer items-center gap-2 overflow-hidden rounded-md py-1.5 pl-2.5 pr-2 text-left transition-colors',
        'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-sidebar-ring',
        isActive ? 'bg-sidebar-accent sidebar-selected' : sidebarHoverCardRowClass,
        bot.state === 'paused' && 'opacity-60',
      )}
    >
      {opening
        ? <Loader2 aria-label={t('common.loading')} className="size-3.5 shrink-0 animate-spin text-sidebar-foreground/70" />
        : <BotAvatar bot={bot} />}
      <span className={cn('min-w-0 flex-1 truncate text-sm', unread && 'font-medium')}>{bot.name}</span>
      {bot.isMain && (
        <span className="shrink-0 text-[11px] text-sidebar-foreground/50">{t('bots.row.main')}</span>
      )}
      {bot.state === 'working' && (
        <Loader2 aria-label={t('bots.state.working')} className="size-3 shrink-0 animate-spin text-sidebar-foreground/60" />
      )}
      {bot.state === 'waiting' && (
        <span className="shrink-0 truncate rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300">
          {t('bots.state.waiting')}
        </span>
      )}
      {bot.state === 'paused' && (
        <Pause aria-label={t('bots.state.paused')} className="size-3 shrink-0 text-sidebar-foreground/50" />
      )}
      {bot.sandbox?.state === 'starting' && bot.state !== 'working' && (
        <Loader2 aria-label={t('bots.row.sandboxStarting')} className="size-3 shrink-0 animate-spin text-sidebar-foreground/60" />
      )}
      {(bot.sandbox?.state === 'error' || bot.sandbox?.state === 'backend-missing') && (
        <TriangleAlert aria-label={t('bots.row.sandboxProblem')} className="size-3 shrink-0 text-amber-600 dark:text-amber-400">
          <title>{bot.sandbox.error ?? t('bots.row.sandboxProblem')}</title>
        </TriangleAlert>
      )}
      {unread && (
        <span
          aria-label={t('bots.row.unread', { count: bot.unread })}
          className="min-w-4 shrink-0 rounded-full bg-primary px-1.5 py-px text-center text-[10px] font-semibold leading-4 text-primary-foreground"
        >
          {unread}
        </span>
      )}
    </button>
  )
})
