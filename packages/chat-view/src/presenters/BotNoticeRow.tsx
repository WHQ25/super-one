/**
 * Rows the host writes into a bot's thread (`metadata.botNotice`): what a
 * self-learning review changed, a background run's result, and a routine turn
 * in the Home Thread (a quiet one folds its reply in). Visible to the user,
 * never part of the model's context.
 */

import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { BellRing, ChevronRight, CircleAlert, CircleCheck, HeartPulse, NotebookPen, Phone, PhoneCall, Wrench } from 'lucide-react'
import { formatVoiceCallDuration, type BotNoticeMeta } from '@superone/shared/bot'
import { cn } from '@superone/ui/lib/utils'
import { BotChatUserBubble } from './BotChatTranscript'

type Notice<K extends BotNoticeMeta['kind']> = Extract<BotNoticeMeta, { kind: K }>

function fileLabel(path: string): string {
  return path === 'USER.md' || path === 'MACHINE.md' ? path : path.split('/').pop()!.replace(/\.md$/, '')
}

export function BotLearnedRow({ meta }: { meta: Notice<'learned'> }) {
  const { t } = useTranslation()
  return (
    <div className="my-1 flex min-w-0 items-start gap-2 px-0.5 text-xs text-muted-foreground" role="note" data-bot-notice="learned">
      <NotebookPen className="mt-0.5 size-3 shrink-0" />
      <span className="min-w-0 break-words">
        <span className="font-medium text-foreground">{t('chat.botNotice.learned', { count: meta.notes.length })}</span>
        {' '}
        {meta.notes.map((note, index) => (
          <span key={note.path} title={note.path}>
            {index > 0 && ', '}
            <span className={cn(note.change === 'deprecated' || note.change === 'removed' ? 'line-through' : undefined, (note.path === 'USER.md' || note.path === 'MACHINE.md') && 'font-medium')}>
              {fileLabel(note.path)}
            </span>
            {note.change !== 'updated' && <span className="text-muted-foreground/80"> ({t(`chat.botNotice.changes.${note.change}`)})</span>}
          </span>
        ))}
      </span>
    </div>
  )
}

/** A background run's result: its name, how it ended, its last reply, and a way to open the run. */
export function BotResultCard({ meta, onOpenSession }: { meta: Notice<'result'>; onOpenSession?: (sessionId: string) => void }) {
  const { t } = useTranslation()
  const [expanded, setExpanded] = useState(false)
  const failed = meta.status === 'error'
  const Icon = failed ? CircleAlert : CircleCheck
  return (
    <div className="my-1.5 min-w-0 rounded-md border border-border/70 bg-muted/20 px-2.5 py-2 text-xs" role="note" data-bot-notice="result">
      <div className="flex min-w-0 items-center gap-1.5">
        <Icon className={cn('size-3.5 shrink-0', failed ? 'text-error' : 'text-success')} />
        <span className="min-w-0 flex-1 truncate font-medium text-foreground">{meta.name}</span>
        <span className="shrink-0 text-muted-foreground">{t(failed ? 'chat.botNotice.result.error' : 'chat.botNotice.result.completed')}</span>
        {onOpenSession && (
          <button type="button" onClick={() => onOpenSession(meta.runSessionId)} className="shrink-0 text-primary hover:underline">
            {t('chat.botNotice.result.open')}
          </button>
        )}
      </div>
      <button
        type="button"
        onClick={() => setExpanded((value) => !value)}
        aria-expanded={expanded}
        className={cn('mt-1 block w-full min-w-0 text-left text-muted-foreground', !expanded && 'line-clamp-2')}
      >
        {meta.summary}
      </button>
    </div>
  )
}

/** A routine turn in the Home Thread. A quiet one shows its folded reply on demand. */
export function BotHeartbeatRow({ meta }: { meta: Notice<'heartbeat'> }) {
  const { t } = useTranslation()
  const [expanded, setExpanded] = useState(false)
  const foldable = meta.quiet && !!meta.replyText
  return (
    <div className="my-1 min-w-0 px-0.5 text-xs text-muted-foreground" role="note" data-bot-notice="heartbeat">
      <button
        type="button"
        disabled={!foldable}
        aria-expanded={foldable ? expanded : undefined}
        onClick={() => setExpanded((value) => !value)}
        className="flex min-w-0 max-w-full items-center gap-1.5 text-left disabled:cursor-default"
      >
        {foldable
          ? <ChevronRight className={cn('size-3 shrink-0 transition-transform', expanded && 'rotate-90')} />
          : <HeartPulse className="size-3 shrink-0" />}
        <span className="min-w-0 truncate">
          <span className="font-medium">{meta.name}</span>
          {' · '}
          {t(meta.quiet ? 'chat.botNotice.heartbeat.quiet' : 'chat.botNotice.heartbeat.ran')}
        </span>
      </button>
      {foldable && expanded && <p className="mt-1 whitespace-pre-wrap break-words pl-4.5 text-foreground/80">{meta.replyText}</p>}
    </div>
  )
}

/** `notify_user`: the bot asked for the user. Marked so it stands out among replies. */
export function BotNotificationRow({ meta }: { meta: Notice<'notify'> }) {
  const { t } = useTranslation()
  return (
    <div className="my-1.5 flex min-w-0 items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-2.5 py-2 text-xs" role="note" data-bot-notice="notify">
      <BellRing className="mt-0.5 size-3.5 shrink-0 text-amber-600 dark:text-amber-300" />
      <div className="min-w-0 flex-1">
        <p className="font-medium text-foreground">{t('chat.botNotice.notify.title')}</p>
        <p className="mt-0.5 whitespace-pre-wrap break-words text-foreground/90">{meta.message}</p>
        {!meta.delivered && <p className="mt-0.5 text-muted-foreground">{t('chat.botNotice.notify.notSent')}</p>}
      </div>
    </div>
  )
}

function toolLabel(entry: string): string {
  return entry.replace(/^(server|skill|app):/, '')
}

/** The bot's own tools changed and were reloaded: what came and what went. */
export function BotToolsReloadedRow({ meta }: { meta: Notice<'tools'> }) {
  const { t } = useTranslation()
  const modeKey = meta.reloadedMode === 'next-turn' ? 'nextTurn' : meta.reloadedMode
  return (
    <div className="my-1 flex min-w-0 items-start gap-2 px-0.5 text-xs text-muted-foreground" role="note" data-bot-notice="tools">
      <Wrench className="mt-0.5 size-3 shrink-0" />
      <span className="min-w-0 break-words">
        <span className="font-medium text-foreground">{t('chat.botNotice.tools.title')}</span>
        {modeKey && <> ({t(`chat.botNotice.tools.mode.${modeKey}`)})</>}
        {meta.added.length > 0 && <> · {t('chat.botNotice.tools.added', { names: meta.added.map(toolLabel).join(', ') })}</>}
        {meta.removed.length > 0 && <> · <span className="line-through">{meta.removed.map(toolLabel).join(', ')}</span></>}
        {meta.failed && meta.failed.length > 0 && (
          <> · <span className="text-error">{t('chat.botNotice.tools.failed', { items: meta.failed.map((f) => `${f.name}: ${f.error}`).join(', ') })}</span></>
        )}
      </span>
    </div>
  )
}

export function BotVoiceCard({
  meta,
  activeVoiceSessionId,
  onOpenSession,
}: {
  meta: Notice<'voice'>
  activeVoiceSessionId?: string | null
  onOpenSession?: (sessionId: string) => void
}) {
  const { t } = useTranslation()
  const isLive = meta.status === 'active'
    && (activeVoiceSessionId === undefined ? true : activeVoiceSessionId === meta.voiceSessionId)
  const [elapsedMs, setElapsedMs] = useState(() => {
    const start = Date.parse(meta.startedAt)
    return Number.isFinite(start) ? Math.max(0, Date.now() - start) : 0
  })

  useEffect(() => {
    if (!isLive) return
    const start = Date.parse(meta.startedAt)
    if (!Number.isFinite(start)) return
    const update = () => setElapsedMs(Math.max(0, Date.now() - start))
    update()
    const timer = window.setInterval(update, 1000)
    return () => window.clearInterval(timer)
  }, [isLive, meta.startedAt])

  const computedMs = meta.durationMs !== undefined
    ? meta.durationMs
    : meta.endedAt && Number.isFinite(Date.parse(meta.startedAt)) && Number.isFinite(Date.parse(meta.endedAt))
      ? Math.max(0, Date.parse(meta.endedAt) - Date.parse(meta.startedAt))
      : undefined
  const durationLabel = isLive
    ? formatVoiceCallDuration(elapsedMs)
    : computedMs !== undefined
      ? formatVoiceCallDuration(computedMs)
      : null

  if (isLive) {
    return (
      <div className="my-0.5" role="note" data-bot-notice="voice" data-voice-status="active">
        <BotChatUserBubble className="px-3.5 py-2">
          <span className="inline-flex items-center gap-2">
            <PhoneCall
              className="size-4 shrink-0 text-primary animate-pulse motion-reduce:animate-none"
              aria-hidden="true"
              data-voice-live-icon=""
            />
            <span className="font-medium">{t('chat.botNotice.voice.live')}</span>
            {durationLabel && <span className="tabular-nums text-muted-foreground">{durationLabel}</span>}
          </span>
        </BotChatUserBubble>
      </div>
    )
  }

  const content = (
    <span className="inline-flex items-center gap-2">
      <Phone className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <span>{durationLabel ? t('chat.botNotice.voice.durationLabel') : t('chat.botNotice.voice.title')}</span>
      {durationLabel && <span className="tabular-nums text-muted-foreground">{durationLabel}</span>}
    </span>
  )

  return (
    <div className="my-0.5" role="note" data-bot-notice="voice" data-voice-status="completed">
      {onOpenSession ? (
        <BotChatUserBubble className="p-0">
          <button
            type="button"
            onClick={() => onOpenSession(meta.voiceSessionId)}
            title={t('chat.botNotice.voice.open')}
            className="inline-flex cursor-pointer items-center rounded-2xl rounded-br-sm px-3.5 py-2 text-left transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {content}
          </button>
        </BotChatUserBubble>
      ) : (
        <BotChatUserBubble className="px-3.5 py-2">
          {content}
        </BotChatUserBubble>
      )}
    </div>
  )
}

export function BotNoticeRow({
  meta,
  activeVoiceSessionId,
  onOpenSession,
  onOpenVoiceSession,
}: {
  meta: BotNoticeMeta
  activeVoiceSessionId?: string | null
  onOpenSession?: (sessionId: string) => void
  onOpenVoiceSession?: (sessionId: string) => void
}) {
  switch (meta.kind) {
    case 'learned':
      return <BotLearnedRow meta={meta} />
    case 'result':
      return <BotResultCard meta={meta} onOpenSession={onOpenSession} />
    case 'heartbeat':
      return <BotHeartbeatRow meta={meta} />
    case 'notify':
      return <BotNotificationRow meta={meta} />
    case 'tools':
      return <BotToolsReloadedRow meta={meta} />
    case 'voice':
      return (
        <BotVoiceCard
          meta={meta}
          activeVoiceSessionId={activeVoiceSessionId}
          onOpenSession={onOpenVoiceSession ?? onOpenSession}
        />
      )
  }
}
