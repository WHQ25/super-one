import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertTriangle, ArrowDown, ArrowUp, Check, Clock, Copy, Loader2 } from 'lucide-react'
import type { ChatMessage } from '@superone/shared/agent-types'
import { formatTokens } from '@superone/shared/format-tokens'
import { cn } from '@superone/ui/lib/utils'
import { MessageErrorBadge } from './presenters/MessageErrorBadge'
import { FooterNoticeBadge } from './presenters/FooterNoticeBadge'
import { collectTurnFooterNotices } from './presenters/footer-notices'
import {
  formatTerminalReason,
  turnFooterModel,
  ZERO_TURN_TOKENS,
  type TurnTokenCounts,
  type PendingTurnPhase,
  type TurnRetryInfo,
  mcpStartupProgress,
} from './presenters/turn-footer-model'
import { ApiRetryIndicator } from './presenters/ChatMessageIndicators'
import { requestNative } from './bridge'

function copyErrorText(text: string): boolean {
  requestNative('copyText', { text })
  return true
}

/**
 * One icon + label pair, centred inside the metadata row's 16px text line.
 */
function Meta({ children, className }: { children: ReactNode; className?: string }) {
  return <span className={cn('inline-flex h-4 shrink-0 items-center gap-1.5', className)}>{children}</span>
}

function Token({ value, direction }: { value: number; direction: 'up' | 'down' }) {
  if (value <= 0) return null
  return (
    <span className="inline-flex items-center gap-0.5 tabular-nums">
      {direction === 'up' ? <ArrowUp className="size-3" /> : <ArrowDown className="size-3" />}
      <span>{formatTokens(value)}</span>
    </span>
  )
}

/** Elapsed ms for a live turn, anchored on `createdAt` so a remount does not restart it. */
function useElapsedMs(message: ChatMessage, isStreaming: boolean): number {
  const startRef = useRef<number | null>(null)
  const [elapsed, setElapsed] = useState(0)
  useEffect(() => {
    if (!isStreaming) return
    if (startRef.current == null) {
      const created = message.createdAt ? new Date(message.createdAt).getTime() : 0
      startRef.current = created > 0 ? created : Date.now()
    }
    const tick = () => setElapsed(Date.now() - startRef.current!)
    tick()
    const id = setInterval(tick, 1000)
    return () => clearInterval(id)
  }, [isStreaming, message.createdAt])
  return elapsed
}

export interface PortableTurnFooterProps {
  message: ChatMessage
  sourceMessage?: ChatMessage
  attachedNotices?: readonly ChatMessage[]
  compactError?: string | null
  /** This turn is live AND the session is still producing it. */
  isStreaming: boolean
  pendingTurn?: PendingTurnPhase
  apiRetry?: TurnRetryInfo | null
  onRetry?: () => void
  streamingTokens: TurnTokenCounts
  /** Plain-text transcript of the turn; omitted while streaming, which hides copy. */
  /** The text, or a loader for a reply the transcript window holds in part. */
  copyText?: string | (() => Promise<string>)
}

/**
 * Remote-Control counterpart of the desktop `DurationFooter`. It renders the
 * slice a phone can support — duration, spend, failure, copy — off the same
 * `turnFooterModel` derivation, so the two never disagree about which number a
 * turn is worth showing. Desktop-only affordances (fork, stall
 * tinting, running slash command) are deliberately absent.
 */
export function PortableTurnFooter({
  message,
  sourceMessage,
  attachedNotices,
  compactError,
  isStreaming: turnStreaming,
  pendingTurn,
  apiRetry,
  onRetry,
  streamingTokens,
  copyText,
}: PortableTurnFooterProps) {
  const { t, i18n } = useTranslation()
  const terminalRetry = !!apiRetry && apiRetry.phase !== undefined && apiRetry.phase !== 'retrying'
  // A failed turn must show its error badge. An in-progress retry left on the
  // session would replace that badge with a spinner that never finishes.
  const failedInProgressRetry = message.status === 'error' && !!apiRetry && !terminalRetry
  const isStreaming = turnStreaming && !terminalRetry
  const showActivity = isStreaming || (!!apiRetry && !terminalRetry && !failedInProgressRetry)
  const startup = mcpStartupProgress(message, isStreaming)
  const elapsedMs = useElapsedMs(message, isStreaming)
  // The last live token counts stay on the footer after streaming stops.
  const [frozenTokens, setFrozenTokens] = useState(ZERO_TURN_TOKENS)
  const liveTokens = !pendingTurn && isStreaming && (streamingTokens.input > 0 || streamingTokens.output > 0)
  if (liveTokens && (frozenTokens.input !== streamingTokens.input || frozenTokens.output !== streamingTokens.output)) {
    setFrozenTokens(streamingTokens)
  }
  const footer = turnFooterModel({
    message,
    isStreaming,
    streamingTokens: pendingTurn ? ZERO_TURN_TOKENS : streamingTokens,
    frozenTokens: liveTokens ? streamingTokens : frozenTokens,
    elapsedMs: pendingTurn ? 0 : elapsedMs,
  })
  const footerNotices = collectTurnFooterNotices({
    message,
    sourceMessage,
    isStreaming,
    attachedMessages: attachedNotices,
    compactError,
    t,
    language: i18n.language,
  })
  const [copied, setCopied] = useState<'copied' | 'copying' | 'failed' | false>(false)
  const showCopy = !isStreaming && Boolean(copyText)
  if (footer.isEmpty && footerNotices.length === 0 && !showCopy && !showActivity && !apiRetry) return null

  if (apiRetry && !failedInProgressRetry) {
    return (
      <div className={cn('mt-2 flex flex-wrap items-start gap-1.5 text-xs text-muted-foreground', message.metadata?.turnSummary && 'mt-1')}>
        <Meta className="min-w-0 max-w-full shrink">
          {showActivity && <Loader2 className="size-3 animate-spin" />}
          <ApiRetryIndicator info={apiRetry} onRetry={onRetry} />
        </Meta>
      </div>
    )
  }

  const separator = <span aria-hidden>·</span>
  const hasPrecedingMeta = showActivity || footer.showDuration || footer.hasTokens || footer.showError || footer.showTerminalReason

  return (
    <div data-pending-turn={pendingTurn} role={pendingTurn ? 'status' : undefined} aria-live={pendingTurn ? 'polite' : undefined} className={cn('mt-2 flex flex-wrap items-start gap-1.5 text-xs text-muted-foreground', message.metadata?.turnSummary && 'mt-1')}>
      {showCopy && (
        <button
          type="button"
          disabled={copied === 'copying'}
          onClick={() => {
            const settle = (state: 'copied' | 'failed') => { setCopied(state); setTimeout(() => setCopied(false), 1500) }
            if (typeof copyText !== 'function') { requestNative('copyText', { text: copyText }); settle('copied'); return }
            setCopied('copying')
            copyText().then((text) => { requestNative('copyText', { text }); settle('copied') }, () => settle('failed'))
          }}
          aria-label={copied === 'failed' ? t('chat.messageMenu.copyFailed') : t('chat.messageMenu.copy')}
          className="flex h-4 shrink-0 items-center"
        >
          {copied === 'copied' ? <Check className="size-3 text-success" />
            : copied === 'copying' ? <Loader2 className="size-3 animate-spin" />
              : copied === 'failed' ? <AlertTriangle className="size-3 text-error" />
                : <Copy className="size-3" />}
        </button>
      )}
      {(showActivity || footer.showDuration) && (
        <Meta className="min-w-0 max-w-full shrink">
          {showActivity ? <Loader2 className="size-3 animate-spin" /> : <Clock className="size-3" />}
          {pendingTurn
            ? <span>{t(pendingTurn === 'creating' ? 'chat.creatingSession' : 'chat.sending')}</span>
            : <>
              {startup && <span>{t('chat.codex.startingMcpServers', startup)}</span>}
              {footer.showDuration && <span>{footer.durationLabel}</span>}
            </>}
        </Meta>
      )}
      {footer.hasTokens && (
        <>
          {(footer.showDuration || showActivity) && separator}
          <Token value={footer.tokenInput} direction="up" />
          <Token value={footer.tokenOutput} direction="down" />
        </>
      )}
      {footer.showError && (!apiRetry || failedInProgressRetry) && (
        <>
          {(footer.showDuration || footer.hasTokens) && separator}
          <MessageErrorBadge info={footer.errorInfo!} onCopy={copyErrorText} />
        </>
      )}
      {footer.showTerminalReason && (!apiRetry || failedInProgressRetry) && (
        <>
          {(footer.showDuration || footer.hasTokens) && separator}
          <Meta>
            <AlertTriangle className="size-3 text-warning" />
            <span>{formatTerminalReason(footer.terminalReason!)}</span>
          </Meta>
        </>
      )}
      {footerNotices.map((item, index) => (
        <Fragment key={item.id}>
          {(hasPrecedingMeta || index > 0) && separator}
          <FooterNoticeBadge item={item} onCopy={copyErrorText} />
        </Fragment>
      ))}
    </div>
  )
}
