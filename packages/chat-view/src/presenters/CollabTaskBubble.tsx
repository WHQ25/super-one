import { useLayoutEffect, useRef, useState, type HTMLAttributes, type MouseEvent, type ReactNode } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { CalendarClock, ChevronDown, ClipboardList, Webhook } from 'lucide-react'
import type { AutomationTriggerMessageMeta, WebhookTriggerMessageMeta } from '@superone/shared/agent-types'
import type { BotAvatar } from '@superone/shared/bot'
import { cn } from '@superone/ui/lib/utils'
import { sessionLinkOn } from '@superone/shared/session-link'
import { BotMascotAvatar } from './BotMascotAvatar'
import { SessionChip } from './SessionChip'

/** Collapsed preview height, matching the `max-h-[50vh]` clamp below. */
const PREVIEW_RATIO = 0.5

function BotChip({ bot }: { bot: { id: string; name: string; emoji?: string; avatar?: BotAvatar } }) {
  return (
    <span data-bot-chip={bot.id} className="inline-flex min-w-0 items-center gap-1 rounded-md bg-muted px-1.5 py-px text-foreground">
      <BotMascotAvatar
        bot={{ name: bot.name, avatar: bot.avatar ?? (bot.emoji ? { emoji: bot.emoji } : undefined) }}
        size="xs"
        interactive={false}
        className="size-3.5 rounded-sm"
      />
      <span className="min-w-0 truncate">{bot.name}</span>
    </span>
  )
}

function SourceChip({
  id,
  name,
  kind,
  onClick,
}: {
  id: string
  name: string
  kind: 'schedule' | 'webhook'
  onClick?: () => void
}) {
  const Icon = kind === 'webhook' ? Webhook : CalendarClock
  const dataAttr = kind === 'webhook' ? { 'data-webhook-chip': id } : { 'data-automation-chip': id }
  const content = (
    <>
      <Icon className="size-3 shrink-0 text-muted-foreground" />
      <span className="min-w-0 truncate">{name}</span>
    </>
  )
  if (!onClick) {
    return (
      <span {...dataAttr} className="inline-flex min-w-0 items-center gap-1 rounded-md bg-muted px-1.5 py-px text-foreground">
        {content}
      </span>
    )
  }
  return (
    <button
      type="button"
      {...dataAttr}
      onClick={onClick}
      className="inline-flex min-w-0 cursor-pointer items-center gap-1 rounded-md bg-muted px-1.5 py-px text-foreground transition-colors hover:bg-muted/80"
    >
      {content}
    </button>
  )
}

export interface CollabTaskBubblePresenterProps {
  /** The rendered markdown body; each host brings its own renderer. */
  children: ReactNode
  /** Title of the launching session; omitted for tasks recorded before it was captured. */
  fromTitle?: string
  /** Launching session; the title becomes a session chip when present. */
  fromSessionId?: string
  /** Machine the launching session lives on, when not the message's own host. */
  fromEnvironmentId?: string
  /** A bot started this work session: its chip (avatar and name) stands where the session chip would. */
  fromBot?: { id: string; name: string; emoji?: string; avatar?: BotAvatar }
  fromAutomation?: { id: string; name: string; kind?: 'schedule' | 'webhook'; onClick?: () => void }
  chips?: ReactNode
  /** Action row under the bubble — the desktop's hover timestamp and copy, as on user bubbles. */
  actions?: ReactNode
  /** Gesture handlers spread onto the bubble itself (phone long-press menu). */
  bubbleProps?: HTMLAttributes<HTMLDivElement>
  /** Floating menu anchored to the bubble's wrapper; rendered when open. */
  menu?: ReactNode
}

export function automationSourceFromMeta(
  webhookTrigger?: WebhookTriggerMessageMeta,
  automationTrigger?: AutomationTriggerMessageMeta,
  onClick?: () => void,
): CollabTaskBubblePresenterProps['fromAutomation'] {
  if (webhookTrigger) {
    return {
      id: webhookTrigger.webhookId?.trim() || webhookTrigger.automationId?.trim() || '',
      name: webhookTrigger.webhookName?.trim() || webhookTrigger.automationName?.trim() || 'Webhook',
      kind: 'webhook',
      onClick,
    }
  }
  if (!automationTrigger) return undefined
  return {
    id: automationTrigger.automationId,
    name: automationTrigger.automationName,
    kind: 'schedule',
    onClick,
  }
}

/**
 * The launch task a parent agent handed to this session. Reads as an inbox
 * notification (muted label row) sitting above a user-style bubble whose body is
 * real markdown — clipped to half a screen until expanded. Host-agnostic: the
 * markdown renderer and the copy affordance are ports, the clamp is shared.
 */
export function CollabTaskBubblePresenter({
  children,
  fromTitle,
  fromSessionId,
  fromEnvironmentId,
  fromBot,
  fromAutomation,
  chips,
  actions,
  bubbleProps,
  menu,
}: CollabTaskBubblePresenterProps) {
  const { t } = useTranslation()
  const [expanded, setExpanded] = useState(false)
  const [overflowing, setOverflowing] = useState(false)
  const bodyRef = useRef<HTMLDivElement>(null)

  // Markdown height settles asynchronously (code highlighting, images), so watch
  // the unclipped body instead of measuring once. Measuring the inner element
  // keeps `scrollHeight` honest while the outer wrapper is clamped. The viewport
  // is observed through the document root rather than `window` so the presenter
  // stays inside the chat-view package boundary (no browser singletons).
  useLayoutEffect(() => {
    const el = bodyRef.current
    if (!el) return
    const root = el.ownerDocument.documentElement
    const measure = (): void => setOverflowing(el.offsetHeight > root.clientHeight * PREVIEW_RATIO)
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    ro.observe(root)
    return () => ro.disconnect()
  }, [])

  const clipped = overflowing && !expanded

  const handleBodyClick = (e: MouseEvent): void => {
    if (!clipped) return
    // Links, code-copy buttons and text selection keep their own behaviour.
    if ((e.target as HTMLElement).closest('a,button,input,textarea,select')) return
    if ((e.target as HTMLElement).ownerDocument.getSelection()?.toString()) return
    setExpanded(true)
  }

  return (
    <div className="mb-0.5 flex w-0 min-w-full justify-end">
      <div className="group/copy relative flex min-w-0 max-w-[90%] flex-col items-end hover:z-30 focus-within:z-30">
        <div className="mb-1 flex max-w-full items-center gap-1.5 px-0.5 text-xs text-muted-foreground">
          <ClipboardList className="size-3 shrink-0 opacity-80" />
          {/* A flex row, not inline truncation: the chip shrinks and ellipsizes its own
              title instead of being clipped whole. `whitespace-pre` keeps the spaces
              around it that flex would otherwise collapse. */}
          <span className="flex min-w-0 items-center overflow-hidden whitespace-pre">
            {fromAutomation
              ? (
                <Trans
                  i18nKey={fromAutomation.kind === 'webhook' ? 'chat.collaboration.taskTriggeredBy' : 'chat.collaboration.taskFrom'}
                  values={{ title: fromAutomation.name }}
                  components={{
                    title: (
                      <SourceChip
                        id={fromAutomation.id}
                        name={fromAutomation.name}
                        kind={fromAutomation.kind ?? 'schedule'}
                        onClick={fromAutomation.onClick}
                      />
                    ),
                  }}
                />
              )
              : fromBot
              ? (
                <Trans
                  i18nKey="chat.collaboration.taskFrom"
                  values={{ title: fromBot.name }}
                  components={{
                    title: <BotChip bot={fromBot} />,
                  }}
                />
              )
              : fromTitle
              ? (
                <Trans
                  i18nKey="chat.collaboration.taskFrom"
                  values={{ title: fromTitle }}
                  components={{
                    title: fromSessionId
                      ? <SessionChip href={sessionLinkOn(fromSessionId, fromEnvironmentId)} label={fromTitle} className="min-w-0 translate-y-0" />
                      : <span className="min-w-0 truncate text-foreground" />,
                  }}
                />
              )
              : t('chat.collaboration.initialTask')}
          </span>
        </div>
        <div
          {...bubbleProps}
          className="portable-user-message min-w-0 max-w-full overflow-hidden rounded-xl bg-muted/80 text-sm text-foreground"
        >
          <div
            onClick={handleBodyClick}
            className={cn(
              'min-w-0',
              // Fade the clipped tail out of the bubble itself, so the cut never
              // depends on the chat background matching the bubble fill.
              clipped && 'max-h-[50vh] cursor-pointer overflow-hidden [mask-image:linear-gradient(to_bottom,black_calc(100%-3rem),transparent)]',
            )}
          >
            <div ref={bodyRef} className="px-3 py-2">
              {chips ? <div className="mb-1.5 flex flex-wrap gap-1">{chips}</div> : null}
              {children}
            </div>
          </div>
          {overflowing && (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              className="flex w-full cursor-pointer items-center justify-center gap-1 border-t border-border/40 px-3 py-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
            >
              <ChevronDown className={cn('size-3 shrink-0 transition-transform duration-200', expanded && 'rotate-180')} />
              <span>{expanded ? t('chat.collaboration.collapseTask') : t('chat.collaboration.expandTask')}</span>
            </button>
          )}
        </div>
        {actions}
        {menu}
      </div>
    </div>
  )
}
