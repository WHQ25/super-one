import { createElement, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown, MessageSquare } from 'lucide-react'
import { formatBotActivityStatus } from '@superone/shared/bot-activity-status'
import type { BotActiveSessionActivity } from '@superone/shared/bot-home'
import { resolveSessionIcon } from '@superone/ui/components/harness/resolve-session-icon'
import { cn } from '@superone/ui/lib/utils'
import { BotMascotAvatar, type BotMascotAvatarBot } from './BotMascotAvatar'
import { formatCompactDuration } from './duration-format'
import { useWorkingDuration } from './use-working-duration'

const DEFAULT_ROTATE_INTERVAL_MS = 2800

export interface BotWorkingStatusLineProps {
  bot: BotMascotAvatarBot
  activities: readonly BotActiveSessionActivity[]
  defaultExpanded?: boolean
  rotateIntervalMs?: number
  onOpenSession?: (activity: BotActiveSessionActivity) => void
  className?: string
}

function ActivityHarnessGlyph({ activity }: { activity: BotActiveSessionActivity }) {
  const Icon = activity.harnessId ? resolveSessionIcon(activity.harnessId, activity.acpAgentId) : null
  if (!Icon) {
    return <MessageSquare className="size-3 shrink-0 text-muted-foreground" />
  }
  return createElement(Icon, { status: 'running', size: 12, renderLevel: 'compact' })
}

function ActivitySessionRow({
  activity,
  onOpenSession,
}: {
  activity: BotActiveSessionActivity
  onOpenSession?: (activity: BotActiveSessionActivity) => void
}) {
  const { t, i18n } = useTranslation()
  const elapsedMs = useWorkingDuration(activity.startedAt)
  const locale = i18n.resolvedLanguage ?? i18n.language ?? 'en'
  const duration = formatCompactDuration(elapsedMs, locale)
  const statusText = formatBotActivityStatus(
    activity.signal,
    (key, params) => t(key, params),
    { includeTodoSteps: true },
  )
  const sessionLabel = activity.title?.trim() || activity.goal?.trim() || activity.sessionId
  const canOpen = Boolean(onOpenSession && !activity.sessionId.startsWith('task:'))

  return (
    <div
      className="flex min-w-0 items-center gap-2 rounded-lg px-1.5 py-1 transition-colors hover:bg-muted/40"
      data-bot-activity-row={activity.sessionId}
    >
      <button
        type="button"
        disabled={!canOpen}
        title={sessionLabel}
        aria-label={t('bots.chat.activity.openSession', { title: sessionLabel })}
        onClick={() => {
          if (canOpen) onOpenSession?.(activity)
        }}
        data-bot-activity-chip=""
        className={cn(
          'hidden @sm:inline-flex h-5 max-w-44 shrink-0 items-center gap-1.5 rounded text-xs font-medium leading-none text-foreground/85 transition-colors',
          canOpen ? 'cursor-pointer hover:text-foreground' : 'cursor-default opacity-75',
        )}
      >
        <span aria-hidden="true" className="flex size-3.5 shrink-0 items-center justify-center contain-layout">
          <ActivityHarnessGlyph activity={activity} />
        </span>
        <span className="min-w-0 truncate leading-5">{sessionLabel}</span>
      </button>

      <button
        type="button"
        disabled={!canOpen}
        title={sessionLabel}
        aria-label={t('bots.chat.activity.openSession', { title: sessionLabel })}
        onClick={() => {
          if (canOpen) onOpenSession?.(activity)
        }}
        data-bot-activity-icon-chip=""
        className={cn(
          'inline-flex @sm:hidden size-5 shrink-0 items-center justify-center rounded text-foreground/85 transition-colors',
          canOpen ? 'cursor-pointer hover:text-foreground' : 'cursor-default opacity-75',
        )}
      >
        <ActivityHarnessGlyph activity={activity} />
      </button>

      <span className="min-w-0 flex-1 truncate text-xs leading-5 text-muted-foreground" data-bot-activity-text="">
        {statusText}
      </span>

      <span className="shrink-0 text-xs leading-none tabular-nums text-muted-foreground/75" data-bot-activity-duration="">
        {duration}
      </span>
    </div>
  )
}

export function BotWorkingStatusLine({
  bot,
  activities,
  defaultExpanded = false,
  rotateIntervalMs = DEFAULT_ROTATE_INTERVAL_MS,
  onOpenSession,
  className,
}: BotWorkingStatusLineProps) {
  const { t } = useTranslation()
  const [expanded, setExpanded] = useState(defaultExpanded)
  const [activeIndex, setActiveIndex] = useState(0)
  const [paused, setPaused] = useState(false)

  const count = activities.length

  useEffect(() => {
    if (expanded || paused || count <= 1 || rotateIntervalMs <= 0) return
    const timer = setInterval(() => {
      setActiveIndex((current) => (current + 1) % count)
    }, rotateIntervalMs)
    return () => clearInterval(timer)
  }, [count, expanded, paused, rotateIntervalMs])

  if (count === 0) return null

  const safeIndex = activeIndex % count
  const active = activities[safeIndex]!
  const collapsedStatus = formatBotActivityStatus(
    active.signal,
    (key, params) => t(key, params),
    { includeTodoSteps: false },
  )
  const wideTickerText = count > 1 && active.title?.trim()
    ? `${active.title.trim()} · ${collapsedStatus}`
    : collapsedStatus

  const headerSummary = count > 1
    ? t('bots.chat.activity.parallelSummary', { count })
    : t('bots.chat.activity.singleSummary')

  return (
    <div
      className={cn('@container flex min-w-0 flex-col gap-0.5 py-0.5', className)}
      role="status"
      aria-live="polite"
      data-bot-working-status=""
      data-bot-working-expanded={expanded ? 'true' : 'false'}
    >
      <div className="flex min-w-0 items-center">
        <button
          type="button"
          aria-expanded={expanded}
          aria-label={expanded ? t('bots.chat.activity.collapseLabel') : t('bots.chat.activity.expandLabel')}
          onClick={() => setExpanded((current) => !current)}
          onMouseEnter={() => setPaused(true)}
          onMouseLeave={() => setPaused(false)}
          onFocus={() => setPaused(true)}
          onBlur={() => setPaused(false)}
          data-bot-working-toggle=""
          className="inline-flex min-w-0 max-w-full cursor-pointer items-center gap-2 rounded-lg py-1 pr-2 pl-0.5 text-left text-xs leading-5 transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          <BotMascotAvatar bot={bot} size="sm" state="working" interactive={false} />
          {expanded ? (
            <span className="bot-status-shimmer min-w-0 truncate leading-5" data-bot-working-headline="">
              {headerSummary}
            </span>
          ) : (
            <span className="min-w-0 flex-1 overflow-hidden">
              <span
                key={`${active.sessionId}:${safeIndex}`}
                className="bot-status-roll-in block min-w-0"
                data-bot-working-headline=""
              >
                <span className="bot-status-shimmer hidden @sm:block truncate leading-5">
                  {wideTickerText}
                </span>
                <span className="bot-status-shimmer block @sm:hidden truncate leading-5">
                  {collapsedStatus}
                </span>
              </span>
            </span>
          )}
          {!expanded && count > 1 && (
            <span className="shrink-0 text-xs leading-none tabular-nums text-muted-foreground/75" data-bot-working-count="">
              {safeIndex + 1}/{count}
            </span>
          )}
          <ChevronDown
            aria-hidden="true"
            className={cn(
              'size-3.5 shrink-0 text-muted-foreground/70 transition-transform duration-150',
              expanded && 'rotate-180',
            )}
          />
        </button>
      </div>

      {expanded && (
        <div
          className="ml-2.5 flex min-w-0 flex-col gap-0.5 border-l border-border/60 pl-3.5"
          data-bot-working-list=""
        >
          {activities.map((activity) => (
            <ActivitySessionRow
              key={activity.sessionId}
              activity={activity}
              onOpenSession={onOpenSession}
            />
          ))}
        </div>
      )}
    </div>
  )
}
