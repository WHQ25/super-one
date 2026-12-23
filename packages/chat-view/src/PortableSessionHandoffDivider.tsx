import { Fragment, useId, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { Loader2, RotateCcw } from 'lucide-react'
import { sessionLinkOn } from '@superone/shared/session-link'
import { transcriptView } from '@superone/shared/transcript-segments'
import { cn } from '@superone/ui/lib/utils'
import { CompactIndicator, TurnMetaIndicator } from './presenters/ChatMessageIndicators'
import { SessionChip } from './presenters/SessionChip'
import { ZERO_TURN_TOKENS } from './presenters/turn-footer-model'
import { DetailScopeProvider, type DetailScope } from './detail-scope'
import { documentDetailClient } from './document-detail'
import { PortableMessage } from './PortableMessage'
import { PortableSessionLinkScope } from './portable-session-links'
import { requestNative } from './bridge'
import { dateSeparators } from './presenters/message-time'
import { MessageDateSeparator } from './presenters/MessageTime'
import { transcriptRow } from './transcript-rows'
import { TurnDetailStateProvider } from './TurnDetailSection'
import type { PredecessorTranscriptState } from './protocol'

function OrnamentalWing({ mirror = false }: { mirror?: boolean }) {
  const gradId = useId()
  return (
    <div className={cn('flex min-w-0 flex-1 max-w-14 overflow-hidden', mirror ? 'justify-start' : 'justify-end')} aria-hidden="true">
      <svg
        viewBox="0 0 160 28"
        fill="none"
        className={cn('h-3 w-14 shrink-0 text-muted-foreground/55', mirror && '-scale-x-100')}
      >
        <defs>
          <linearGradient id={gradId} x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="currentColor" stopOpacity="0" />
            <stop offset="35%" stopColor="currentColor" stopOpacity="0.45" />
            <stop offset="100%" stopColor="currentColor" stopOpacity="0.9" />
          </linearGradient>
        </defs>
        <path
          d="M6 14 C32 14, 52 14, 76 14 C82 14, 86 9, 93 9 C98 9, 101 13, 97 16 C94 18, 90 15.5, 92.5 13"
          stroke={`url(#${gradId})`}
          strokeWidth="1.05"
          strokeLinecap="round"
        />
        <path
          d="M101 11 C106 5, 118 4, 124 10 C128 14, 125 21, 116 21 C109 21, 107 15.5, 112 14 C115.5 12.8, 118.5 15.5, 116 17.5"
          stroke="currentColor"
          strokeWidth="1.1"
          strokeLinecap="round"
          opacity="0.85"
        />
      </svg>
    </div>
  )
}

export function PortableSessionHandoffDivider({
  predecessorId,
  predecessorTitle,
  sourceEnvironmentId,
  loading = false,
  error = null,
  empty = false,
  onRetry,
}: {
  predecessorId: string
  predecessorTitle?: string | null
  sourceEnvironmentId?: string | null
  loading?: boolean
  error?: string | null
  empty?: boolean
  onRetry?: () => void
}) {
  const { t } = useTranslation()
  const href = sessionLinkOn(predecessorId, sourceEnvironmentId ?? null)
  const label = predecessorTitle?.trim() || t('chat.sessionContinuation.handoffDividerUnknown')
  return (
    <div
      role="separator"
      data-testid="session-handoff-divider"
      className="mt-2 mb-5 w-full text-xs text-muted-foreground"
    >
      {loading && (
        <div className="mb-3 flex items-center justify-center gap-2 py-4 text-xs text-muted-foreground" role="status">
          <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
          <span>{t('chat.sessionContinuation.handoffLoading')}</span>
        </div>
      )}
      {!loading && error && (
        <div className="mb-3 flex flex-col items-center gap-2 py-4 text-center text-xs text-muted-foreground" role="alert">
          <span>{t('chat.sessionContinuation.handoffLoadError')}</span>
          {onRetry && (
            <button
              type="button"
              onClick={onRetry}
              className="inline-flex items-center gap-1 rounded-md border border-border bg-secondary px-2 py-1 text-xs font-medium text-secondary-foreground"
            >
              <RotateCcw className="size-3" aria-hidden="true" />
              {t('chat.sessionContinuation.handoffRetry')}
            </button>
          )}
        </div>
      )}
      {!loading && !error && empty && (
        <p className="mb-3 py-4 text-center text-xs text-muted-foreground">
          {t('chat.sessionContinuation.handoffEmpty')}
        </p>
      )}
      <div className="flex items-center justify-center gap-2 px-1">
        <OrnamentalWing />
        <div className="flex min-w-0 shrink items-center gap-1.5 leading-none">
          <span className="shrink-0 whitespace-nowrap leading-none text-muted-foreground">
            {t('chat.sessionContinuation.handoffDivider')}
          </span>
          <PortableSessionLinkScope sourceEnvironmentId={sourceEnvironmentId}>
            <SessionChip
              href={href}
              label={label}
              className="max-w-44 translate-y-0 bg-transparent px-0 align-middle font-medium leading-none text-foreground/90 underline-offset-2 hover:bg-transparent hover:text-foreground hover:underline"
            />
          </PortableSessionLinkScope>
        </div>
        <OrnamentalWing mirror />
      </div>
    </div>
  )
}

export function PortablePredecessorHistory({
  predecessorId,
  predecessorTitle,
  predecessor,
  sourceEnvironmentId,
  projectPath,
  scheme,
  mentionArtwork,
  mcpIcons,
}: {
  predecessorId: string
  predecessorTitle?: string | null
  predecessor?: PredecessorTranscriptState | null
  sourceEnvironmentId?: string | null
  projectPath?: string | null
  scheme: 'light' | 'dark'
  mentionArtwork: Record<string, string>
  mcpIcons: Record<string, string>
}) {
  const current = predecessor?.sessionId === predecessorId ? predecessor : null
  const messages = useMemo(() => current?.messages ?? [], [current?.messages])
  const { rows } = useMemo(() => transcriptView(messages), [messages])
  const tailId = messages.at(-1)?.id
  const tailCreatedAt = messages.at(-1)?.createdAt
  const dateSeparatorAt = useMemo(
    () => dateSeparators(messages, Date.now()),
    [messages, tailId, tailCreatedAt],
  )
  const detailScope = useMemo((): DetailScope => ({
    client: documentDetailClient,
    environmentId: sourceEnvironmentId ?? '',
    sessionId: predecessorId,
  }), [predecessorId, sourceEnvironmentId])
  const title = predecessorTitle ?? current?.title ?? null

  return (
    <div data-testid="predecessor-history">
      {rows.length > 0 && (
        <TurnDetailStateProvider scope={`handoff:${predecessorId}`}>
          <DetailScopeProvider scope={detailScope}>
            {rows.map((row) => {
              const message = row.message
              const display = transcriptRow(message, messages)
              if (display.kind === 'hidden') return null
              if (display.kind === 'compact') {
                return (
                  <div key={`handoff:${predecessorId}:${message.id}`}>
                    <CompactIndicator {...display.marker} />
                  </div>
                )
              }
              if (display.kind === 'turn-meta') {
                return (
                  <div key={`handoff:${predecessorId}:${message.id}`}>
                    <TurnMetaIndicator meta={display.meta} />
                  </div>
                )
              }
              const separatorAt = row.id === message.id ? dateSeparatorAt.get(message.id) : undefined
              return (
                <Fragment key={`handoff:${predecessorId}:${row.id}`}>
                  {separatorAt !== undefined && <MessageDateSeparator at={separatorAt} />}
                  <PortableMessage
                    message={message}
                    segmentId={`handoff:${predecessorId}:${row.id}`}
                    anchors={row.anchors}
                    showFooter={row.final}
                    sourceMessage={row.source}
                    followingMessage={row.following}
                    asyncQuestions={[]}
                    scheme={scheme}
                    pendingPermission={null}
                    mentionArtwork={mentionArtwork}
                    mcpIcons={mcpIcons}
                    isLastAssistant={false}
                    sessionStreaming={false}
                    streamingTokens={ZERO_TURN_TOKENS}
                    projectPath={projectPath}
                    sourceEnvironmentId={sourceEnvironmentId}
                    promptKeywords={[]}
                  />
                </Fragment>
              )
            })}
          </DetailScopeProvider>
        </TurnDetailStateProvider>
      )}
      <PortableSessionHandoffDivider
        predecessorId={predecessorId}
        predecessorTitle={title}
        sourceEnvironmentId={sourceEnvironmentId}
        loading={Boolean(current?.loading)}
        error={current?.error ?? null}
        empty={Boolean(current?.loaded && !current.error && messages.length === 0)}
        onRetry={() => {
          requestNative('retryPredecessor', { sessionId: predecessorId })
        }}
      />
    </div>
  )
}
