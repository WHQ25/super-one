import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Forward, Loader2, RotateCcw } from 'lucide-react'
import { Button } from '@superone/ui/components/ui/button'
import { cn } from '@superone/ui/lib/utils'
import type { ChatMessage } from '@superone/shared/agent-types'
import { environmentIdForProjectKey } from '@superone/shared/session-location'
import { sessionLinkOn } from '@superone/shared/session-link'
import { SessionChip } from '@superone/chat-view/presenters/SessionChip'
import { useChatStore } from '@/stores/chat-store'
import { hostTakesDesktopChoices, loadStoredSession } from '@/lib/session-client'
import { connectionIdForProjectKey } from '@/lib/session-list-ops'
import { selectSessionTitle } from '@/lib/session-title'
import { DesktopSessionLinkScope } from '@/lib/session-links'
import { OrnamentalWing } from './ModelChangeSeparator'

export function SessionHandoffBadge({
  compact = false,
  className,
}: {
  compact?: boolean
  className?: string
}) {
  const { t } = useTranslation()
  const label = t('chat.sessionContinuation.handoffBadge')
  return (
    <span
      data-testid="session-handoff-badge"
      title={label}
      aria-label={label}
      className={cn(
        'inline-flex shrink-0 items-center gap-1 rounded-md border border-primary/25 bg-primary/10 px-1.5 py-px text-[10px] font-medium text-primary',
        className,
      )}
    >
      <Forward className="size-2.5 shrink-0" aria-hidden />
      {!compact && <span>{label}</span>}
    </span>
  )
}

export interface SessionHandoffDividerViewProps {
  projectPath?: string | null
  predecessorId: string
  predecessorTitle?: string | null
  loading?: boolean
  error?: string | null
  empty?: boolean
  onRetry?: () => void
  className?: string
}

export function SessionHandoffDividerView({
  projectPath,
  predecessorId,
  predecessorTitle,
  loading = false,
  error = null,
  empty = false,
  onRetry,
  className,
}: SessionHandoffDividerViewProps) {
  const { t } = useTranslation()
  const rawEnvironmentId = projectPath ? environmentIdForProjectKey(projectPath) : null
  const href = sessionLinkOn(predecessorId, rawEnvironmentId === 'local' ? null : rawEnvironmentId)
  const chipLabel = predecessorTitle || t('chat.sessionContinuation.handoffDividerUnknown')

  return (
    <div
      role="separator"
      data-testid="session-handoff-divider"
      className={cn('@container mt-2 mb-5 w-full text-xs text-muted-foreground', className)}
    >
      {loading && (
        <div className="mb-3 flex items-center justify-center gap-2 py-4 text-xs text-muted-foreground" role="status">
          <Loader2 className="size-3.5 animate-spin" aria-hidden />
          <span>{t('chat.sessionContinuation.handoffLoading')}</span>
        </div>
      )}
      {!loading && error && (
        <div className="mb-3 flex flex-col items-center gap-2 py-4 text-center text-xs text-muted-foreground" role="alert">
          <span>{t('chat.sessionContinuation.handoffLoadError')}</span>
          {onRetry && (
            <Button type="button" size="xs" variant="secondary" onClick={onRetry}>
              <RotateCcw className="size-3" aria-hidden />
              {t('chat.sessionContinuation.handoffRetry')}
            </Button>
          )}
        </div>
      )}
      {!loading && !error && empty && (
        <p className="mb-3 py-4 text-center text-xs text-muted-foreground">
          {t('chat.sessionContinuation.handoffEmpty')}
        </p>
      )}
      <div className="flex items-center justify-center gap-2 px-1 @sm:gap-2.5">
        <OrnamentalWing />
        <div className="flex min-w-0 shrink items-center gap-1.5 leading-none">
          <span className="shrink-0 whitespace-nowrap leading-none text-muted-foreground">
            {t('chat.sessionContinuation.handoffDivider')}
          </span>
          <DesktopSessionLinkScope projectPath={projectPath}>
            <SessionChip
              href={href}
              label={chipLabel}
              className="max-w-44 translate-y-0 bg-transparent px-0 align-middle font-medium leading-none text-foreground/90 underline-offset-2 hover:bg-transparent hover:text-foreground hover:underline @sm:max-w-56"
            />
          </DesktopSessionLinkScope>
        </div>
        <OrnamentalWing mirror />
      </div>
    </div>
  )
}

export function usePredecessorTranscript(projectPath: string | null, predecessorId: string | null) {
  const [loaded, setLoaded] = useState<{
    forId: string
    messages: ChatMessage[]
    title: string | null
    error: string | null
  } | null>(null)
  const [loadingForId, setLoadingForId] = useState<string | null>(null)

  const cachedTitle = useChatStore((s) => {
    if (!projectPath || !predecessorId) return null
    const proj = s.projectSessions[projectPath]
    if (!proj?._sessions[predecessorId] && !proj?.sessions?.some((entry) => entry.sessionId === predecessorId)) {
      return null
    }
    return selectSessionTitle(s, projectPath, predecessorId)
  })

  const memorySession = useChatStore((s) => {
    if (!projectPath || !predecessorId) return null
    const existing = s.projectSessions[projectPath]?._sessions[predecessorId]
    return existing && existing._historyHydrated && existing.messages.length > 0 ? existing : null
  })

  const loadMessages = useCallback(async (force = false) => {
    if (!projectPath || !predecessorId) return
    const existing = useChatStore.getState().projectSessions[projectPath]?._sessions[predecessorId]
    if (!force && existing && existing._historyHydrated && existing.messages.length > 0) {
      setLoaded({ forId: predecessorId, messages: existing.messages, title: existing._title ?? null, error: null })
      return
    }
    setLoadingForId(predecessorId)
    try {
      const result = hostTakesDesktopChoices(projectPath)
        ? await loadStoredSession(projectPath, predecessorId)
        : await (async () => {
            const connectionId = connectionIdForProjectKey(projectPath)
            const snap = await window.environment.getSession(connectionId, predecessorId, { includeTranscript: false }) as { title?: string | null } | null
            if (!snap) return null
            const loaded = await window.environment.openRemoteSession(connectionId, { sessionId: predecessorId, projectPath, full: true })
            const stored = (loaded.state as { stored?: { title?: string | null } }).stored
            return { messages: loaded.messages, title: stored?.title ?? snap.title ?? null }
          })()
      setLoaded({
        forId: predecessorId,
        messages: result?.messages ?? [],
        title: result?.title ?? null,
        error: null,
      })
    } catch (err) {
      setLoaded({
        forId: predecessorId,
        messages: [],
        title: null,
        error: err instanceof Error ? err.message : String(err),
      })
    } finally {
      setLoadingForId((current) => (current === predecessorId ? null : current))
    }
  }, [predecessorId, projectPath])

  const currentLoaded = predecessorId && loaded?.forId === predecessorId ? loaded : null
  const loading = Boolean(predecessorId && !memorySession && loadingForId === predecessorId)

  useEffect(() => {
    if (!projectPath || !predecessorId || memorySession || currentLoaded || loadingForId === predecessorId) return
    // eslint-disable-next-line react-hooks/set-state-in-effect -- preload predecessor transcript once when opening a handoff session
    void loadMessages()
  }, [currentLoaded, loadMessages, loadingForId, memorySession, predecessorId, projectPath])

  return {
    loading,
    error: memorySession ? null : (currentLoaded?.error ?? null),
    messages: memorySession ? memorySession.messages : (currentLoaded?.messages ?? []),
    loaded: Boolean(memorySession || currentLoaded),
    title: cachedTitle ?? memorySession?._title ?? currentLoaded?.title ?? null,
    retry: () => { void loadMessages(true) },
  }
}
