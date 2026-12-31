import { invalidateSessionLinkMetadata } from './portable-session-links'
import { contiguousHistoryRange, needsHistoryPage, globalHistoryRange } from './history-navigation'
import { extendHistoryIndex, mergeIndexedHistory, type SessionHistoryIndex } from '@superone/shared/session-history-index'
import { EdgeLoader } from './EdgeLoader'
import { historyEdgeKey, olderEdgeIndex, useHistoryEdges } from './use-history-edges'
import { useLatestRef } from './presenters/use-latest-ref'
import type { PromptKeyword } from '@superone/shared/prompt-keywords'
import { deliverDetail, documentDetailClient } from './document-detail'
import { DetailScopeProvider, type DetailScope } from './detail-scope'
import { applyDocumentTheme, initialDocumentScheme } from './document-theme'
import { codexAsyncAnswerQuestions, codexAsyncQuestionQueue } from '@superone/shared/codex-async-question'
import { withoutPendingRecapTurn } from '@superone/shared/recap-row'
import {
  Fragment,
  Component,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ErrorInfo,
  type ReactNode,
} from 'react'
import { useTranslation } from 'react-i18next'
import type { AgentStatus, ChatMessage, Locale } from '@superone/shared/agent-types'
import { Loader2 } from 'lucide-react'
import {
  CompactIndicator,
  CompactingIndicator,
  SleepingIndicator,
  findLastAssistantMessageId,
  RecappingIndicator,
  TurnMetaIndicator,
} from './presenters/ChatMessageIndicators'
import { OrphanFooterNoticeRow } from './presenters/FooterNoticeBadge'
import { buildCompactErrorFooterItem, partitionFooterNotices } from './presenters/footer-notices'
import { transcriptRow } from './transcript-rows'
import { dateSeparators } from './presenters/message-time'
import { MessageDateSeparator } from './presenters/MessageTime'
import { pendingTurnMessage, sessionFooterTarget, ZERO_TURN_TOKENS } from './presenters/turn-footer-model'
import { CHAT_WINDOW, initialChatWindow, loadPreviousChatWindow, loadNextChatWindow, normalizeChatWindow, type ChatWindowRange } from './chat-window'
import { exitMcpAppFullscreen, forgetMcpAppArrivals, noteMcpAppArrivals } from './mcp-app-document'
import { installHostBridge, postHost, requestNative, requestNativeAsync } from './bridge'
import { MobileModBackdrop, MobileModPanes, MobileModUiProvider, useMobileModClient } from './mod-ui/MobileModUi'
import { ModPlacedRows, partitionPlacedRows, useModUiState } from './mod-ui'
import { BottomDock } from './BottomDock'
import { PortableQueuedMessages } from './PortableQueuedMessages'
import { SessionProviderState } from './SessionProviderState'
import { PortableScheduledResumeCard } from './PortableScheduledResumeCard'
import type { ScheduledSendView } from './protocol'
import { PortableCommandOutput, PortableQuestion } from './PortableDecisionCards'
import { applyDocumentViewport } from './document-viewport'
import { PortableMessage } from './PortableMessage'
import { PortablePredecessorHistory } from './PortableSessionHandoffDivider'
import { captureTranscriptSelection, useSelectionActions } from './selection-actions'
import { NO_TRANSCRIPT_COMMENTS, TranscriptCommentLayer, type TranscriptComments } from './TranscriptCommentLayer'
import { PortableRealtimeActivity } from './PortableRealtimeActivity'
import { TranscriptEmptyState } from './TranscriptEmptyState'
import { isRealtimeVoiceMessage } from '@superone/shared/realtime-transcript'
import { extractTurnOutline } from '@superone/shared/turn-outline'
import { useTurnOutline } from './use-turn-outline'
import { transcriptSegments, transcriptView } from '@superone/shared/transcript-segments'
import { TurnDetailStateProvider } from './TurnDetailSection'
import { ChatScrollIndicator } from './ChatScrollIndicator'
import { ChatScrollbar, type ChatScrollbarHandle } from './ChatScrollbar'
import { captureScrollAnchor, jumpChatWindow, visibleChatWindow, type ScrollAnchor } from './chat-navigation'
import type { HostInbound, ReductionProjection, SessionProjection, TranscriptWindowPage } from './protocol'

type PendingPermission = ReductionProjection['pendingPermission']

interface ViewState {
  emptyState: ReductionProjection['emptyState']
  realtimeActivities: NonNullable<ReductionProjection['realtimeActivities']>
  messages: ChatMessage[]
  hasMoreHistory: boolean
  historyNavigation: boolean
  navigation: SessionHistoryIndex | null
  labels: Record<string, string>
  mentionArtwork: Record<string, string>
  mcpIcons: Record<string, string>
  pendingPermission: PendingPermission
  session: SessionFacts
  range: ChatWindowRange
  transcriptEpoch: number
  scheme: 'light' | 'dark'
  hue: number
  locale: Locale
  connection: { state: string; epoch: number }
  scrollTarget?: { id: string; behavior: ScrollBehavior }
}

type SessionFacts = Required<Omit<SessionProjection, 'sessionStatus'>> & {
  sessionStatus: AgentStatus
}

const EMPTY_SESSION: SessionFacts = {
  sessionStatus: 'idle',
  streamingTokens: ZERO_TURN_TOKENS,
  isSleeping: false,
  isCompacting: false,
  compactingStartedAt: null,
  isRecapping: false,
  compactError: null,
  apiRetry: null,
  pendingTurn: null,
  projectPath: null,
  sourceEnvironmentId: null,
  sessionId: null,
  pendingQuestion: null,
  pendingAsyncQuestions: null,
  slashCommandOutput: null,
  queuedMessages: [],
  sessionInbox: [],
  harnessConnection: null,
  queuedSteer: false,
  steeringQueued: [],
  promptKeywords: [],
  transcriptWindow: false,
  hasNewerHistory: false,
  continuedFrom: null,
  predecessorTitle: null,
  predecessor: null,
}

/** Take only the session keys the host actually sent; a patch omits what did not change. */
function mergeSessionFacts(previous: SessionFacts, projection: SessionProjection): SessionFacts {
  let next = previous
  for (const key of Object.keys(EMPTY_SESSION) as (keyof SessionFacts)[]) {
    const value = projection[key]
    if (value === undefined) continue
    if (next === previous) next = { ...previous }
    ;(next as Record<string, unknown>)[key] = value
  }
  return next
}

const EMPTY_STATE: ViewState = {
  emptyState: null,
  realtimeActivities: [],
  messages: [],
  hasMoreHistory: false,
  historyNavigation: false,
  navigation: null,
  labels: {},
  mentionArtwork: {},
  mcpIcons: {},
  pendingPermission: null,
  session: EMPTY_SESSION,
  range: { start: 0, end: 0 },
  transcriptEpoch: 0,
  scheme: 'dark',
  hue: 250,
  locale: 'en',
  connection: { state: 'connected', epoch: 0 },
}

const page = globalThis as unknown as Window

function normalizeMentionArtwork(value: ReductionProjection['mentionArtwork'], fallback: Record<string, string>): Record<string, string> {
  if (value === undefined) return fallback
  if (!value || typeof value !== 'object') return {}
  return Object.fromEntries(Object.entries(value).filter(([key, png]) =>
    (key.startsWith('miniapp:') || key.startsWith('desktop-app:'))
    && key.length <= 512
    && typeof png === 'string'
    && png.length <= 256_000
    && /^[A-Za-z0-9+/]+={0,2}$/.test(png)))
}

function normalizeMcpIcons(value: ReductionProjection['mcpIcons'], fallback: Record<string, string>): Record<string, string> {
  if (value === undefined) return fallback
  if (!value || typeof value !== 'object') return {}
  return Object.fromEntries(Object.entries(value).filter(([key, src]) =>
    key.length > 0
    && key.length <= 128
    && typeof src === 'string'
    && src.length <= 512_000
    && (/^https:\/\//.test(src) || /^data:image\//.test(src))))
}

/** A window page over the rows shown: changed rows replace theirs, the page's order wins. */
function mergeWindowPage(current: ChatMessage[], page: TranscriptWindowPage): { messages: ChatMessage[]; added: number } {
  if (page.replace) return { messages: page.messages, added: 0 }
  const rows = new Map(current.map((message) => [message.id, message]))
  for (const message of page.messages) rows.set(message.id, message)
  const messages = page.messageOrder.flatMap((id) => rows.has(id) ? [rows.get(id)!] : [])
  return { messages, added: Math.max(0, messages.findIndex((message) => message.id === current[0]?.id)) }
}

function mergeHistory(older: ChatMessage[], current: ChatMessage[]): { messages: ChatMessage[]; added: number } {
  const existing = new Set(current.map((message) => message.id))
  const uniqueOlder = older.filter((message) => !existing.has(message.id))
  return { messages: [...uniqueOlder, ...current], added: uniqueOlder.length }
}

function rangeAfterPatch(previous: ViewState, messages: ChatMessage[], atBottom: boolean): ChatWindowRange {
  const minimum = 0
  if (atBottom) return visibleChatWindow(initialChatWindow(messages.length), messages.length, minimum)
  const mounted = previous.range.end - previous.range.start
  const anchorId = previous.messages[previous.range.start]?.id
  const anchorIndex = anchorId ? messages.findIndex((message) => message.id === anchorId) : -1
  const start = anchorIndex >= 0 ? anchorIndex : previous.range.start
  return contiguousHistoryRange(messages, previous.navigation, visibleChatWindow({ start, end: start + mounted }, messages.length, minimum), start)
}

function applyProjection(
  previous: ViewState,
  projection: ReductionProjection,
  atBottom: boolean,
): ViewState {
  const mergedRows = projection.messagePatches?.length || projection.messageOrder
    ? new Map([...previous.messages, ...(projection.messagePatches ?? [])].map(message => [message.id, message])) : null
  const messages = projection.messages ?? (mergedRows
    ? (projection.messageOrder ?? previous.messages.map(message => message.id)).flatMap(id => mergedRows.has(id) ? [mergedRows.get(id)!] : []) : previous.messages)
  return {
    ...previous,
    emptyState: projection.emptyState === undefined ? previous.emptyState : projection.emptyState,
    realtimeActivities: projection.realtimeActivities ?? previous.realtimeActivities,
    messages,
    hasMoreHistory: projection.hasMoreHistory ?? previous.hasMoreHistory,
    historyNavigation: projection.historyNavigation ?? previous.historyNavigation,
    labels: projection.labels ?? previous.labels,
    mentionArtwork: normalizeMentionArtwork(projection.mentionArtwork, previous.mentionArtwork),
    mcpIcons: normalizeMcpIcons(projection.mcpIcons, previous.mcpIcons),
    pendingPermission: projection.pendingPermission === undefined
      ? previous.pendingPermission
      : projection.pendingPermission,
    session: mergeSessionFacts(previous.session, projection),
    range: messages !== previous.messages
      ? rangeAfterPatch(previous, messages, atBottom)
      : previous.range,
  }
}

/** Which end a jump target lies beyond: above the window paints at the top, below at the bottom. */
function jumpEdge(view: ViewState, anchorId: string): 'top' | 'bottom' {
  const ids = view.navigation?.messageIds ?? view.messages.map(message => message.id)
  const first = view.messages[view.range.start]?.id
  const anchor = ids.indexOf(anchorId)
  return first === undefined || anchor < 0 || anchor < ids.indexOf(first) ? 'top' : 'bottom'
}

/** Compaction never blocks paging into earlier history. */
function needsEarlierPage(view: ViewState): boolean {
  return !!view.navigation && needsHistoryPage(view.messages, view.navigation, view.range, 'before')

}

function copyNativeText(text: string): boolean {
  requestNative('copyText', { text })
  return true
}

export function ChatView() {
  const { t } = useTranslation()
  const [scheduledSend, setScheduledSend] = useState<ScheduledSendView | null>(null)
  const [state, setState] = useState<ViewState>(() => ({ ...EMPTY_STATE, scheme: initialDocumentScheme(document.documentElement) }))
  useEffect(invalidateSessionLinkMetadata, [state.session.sourceEnvironmentId])
  // Handlers, timers and host messages read the latest committed state.
  const stateRef = useLatestRef(state)
  const atBottomRef = useRef(true)
  const scrollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const prependSnapshotRef = useRef<ScrollAnchor | null>(null)
  const navigatingUntilRef = useRef(0)
  const loadingPreviousRef = useRef(false)
  const fetchingHistoryRef = useRef(false)
  const [historyLoading, setHistoryLoading] = useState(false)
  const [historyEdge, setHistoryEdge] = useState<'top' | 'bottom'>('top')
  const scrollToBottomRef = useRef(false)
  const scrollbarRef = useRef<ChatScrollbarHandle>(null)
  const shellRef = useRef<HTMLElement>(null)
  const [comments, setComments] = useState<TranscriptComments>(NO_TRANSCRIPT_COMMENTS)
  const runSelectionAction = useSelectionActions((selection) => shellRef.current ? captureTranscriptSelection(selection, shellRef.current) : null)
  const navigationRequest = useRef(0)
  const [navigationLoading, setNavigationLoading] = useState(false)
  /** The window request to ask again after it failed. */
  const [navigationRetry, setNavigationRetry] = useState<{ anchorId: string; direction: 'around' | 'before' | 'after'; targetId: string } | null>(null)
  // Which end of the transcript the in-flight (or failed) window request
  // belongs to. Every fetch paints on one of the two `EdgeLoader`s and nowhere
  // else, so nothing can stack a second indicator over the first.
  const [navigationEdge, setNavigationEdge] = useState<'top' | 'bottom'>('top')
  const [indexLoading, setIndexLoading] = useState(false)
  const indexFailedRef = useRef(false)
  const [indexAttempt, setIndexAttempt] = useState(0)
  // Each index request (a new transcript, or a retry) shows the index loading.
  const indexRequest = state.historyNavigation ? `${state.transcriptEpoch}:${indexAttempt}` : null
  const [requestedIndex, setRequestedIndex] = useState<string | null>(null)
  if (requestedIndex !== indexRequest) {
    setRequestedIndex(indexRequest)
    if (indexRequest) setIndexLoading(true)
  }

  const emitViewState = useCallback(() => {
    const current = stateRef.current
    const anchorId = current.messages[current.range.start]?.id
    postHost({
      type: 'viewState',
      range: current.range,
      atBottom: atBottomRef.current,
      anchorId,
    })
  }, [stateRef])

  const scheduleViewState = useCallback(() => {
    if (scrollTimerRef.current != null) return
    scrollTimerRef.current = setTimeout(() => {
      scrollTimerRef.current = null
      emitViewState()
    }, CHAT_WINDOW.envelopeMs)
  }, [emitViewState])

  useEffect(() => {
    if (!state.historyNavigation) return
    let cancelled = false
    indexFailedRef.current = false
    void requestNativeAsync('loadNavigationIndex').then((result) => {
      if (cancelled) return
      const index = result as SessionHistoryIndex
      if (!Array.isArray(index.messageIds) || !Array.isArray(index.entries) || !Array.isArray(index.compacts)) throw new Error('Invalid history index')
      setState(previous => ({ ...previous, navigation: index }))
    }).catch(() => {
      // No banner: paging falls back to `loadEarlier` meanwhile, and the next
      // reach for either edge asks for the index again.
      if (!cancelled) indexFailedRef.current = true
    }).finally(() => { if (!cancelled) setIndexLoading(false) })
    return () => { cancelled = true }
  }, [state.transcriptEpoch, state.historyNavigation, indexAttempt])
  const retryIndex = useCallback(() => {
    if (!indexFailedRef.current) return
    indexFailedRef.current = false
    setIndexAttempt(value => value + 1)
  }, [])

  const prepareHistoryPage = useCallback((edge: ScrollAnchor['edge'], followTail = false) => {
    const keepFollowing = followTail && atBottomRef.current
    atBottomRef.current = keepFollowing
    scrollToBottomRef.current = keepFollowing
    prependSnapshotRef.current = keepFollowing ? null : captureScrollAnchor(edge)
  }, [])

  const requestHistoryWindow = useCallback(async (anchorId: string, direction: 'around' | 'before' | 'after', targetId = anchorId, followTail = false) => {
    const epoch = stateRef.current.transcriptEpoch
    const request = ++navigationRequest.current
    if (!followTail) {
      atBottomRef.current = false
      scrollToBottomRef.current = false
    }
    setNavigationLoading(true)
    setNavigationRetry(null)
    setNavigationEdge(direction === 'after' ? 'bottom' : direction === 'before' ? 'top' : jumpEdge(stateRef.current, anchorId))
    try {
      const result = await requestNativeAsync('loadHistoryWindow', { anchorId, direction }) as { messages: ChatMessage[] } | TranscriptWindowPage
      if (epoch !== stateRef.current.transcriptEpoch || request !== navigationRequest.current) return
      if (direction !== 'around') prepareHistoryPage(direction === 'before' ? 'bottom' : 'top', followTail)
      else { prependSnapshotRef.current = null; navigatingUntilRef.current = performance.now() + 700 }
      const windowPage = 'messageOrder' in result ? result : null
      setState(previous => {
        if (!previous.navigation) return previous
        const messages = windowPage ? mergeWindowPage(previous.messages, windowPage).messages
          : mergeIndexedHistory(previous.navigation, result.messages, previous.messages)
        const anchor = messages.findIndex(message => message.id === anchorId)
        if (anchor < 0) return previous
        const oldStart = messages.findIndex(message => message.id === previous.messages[previous.range.start]?.id)
        const oldEnd = messages.findIndex(message => message.id === previous.messages[previous.range.end - 1]?.id) + 1
        const minimum = 0
        const range = direction === 'around' ? jumpChatWindow(anchor, messages.length, minimum)
          : visibleChatWindow(normalizeChatWindow(direction === 'before'
            ? { start: Math.max(0, anchor - CHAT_WINDOW.loadMoreTurns),
                end: Math.min(oldEnd, Math.max(0, anchor - CHAT_WINDOW.loadMoreTurns) + CHAT_WINDOW.maxMountedTurns) }
            : { start: Math.max(0, oldStart), end: Math.min(messages.length, anchor + 1 + CHAT_WINDOW.loadMoreTurns) }, messages.length), messages.length, minimum)
        return { ...previous, messages,
          ...(windowPage ? { hasMoreHistory: windowPage.hasMoreHistory, session: { ...previous.session, hasNewerHistory: windowPage.hasNewerHistory } } : {}),
          range: contiguousHistoryRange(messages, previous.navigation, range, anchor),
          scrollTarget: direction === 'around' ? {
            id: transcriptSegments(messages).find(segment => segment.id === targetId)?.id
              ?? transcriptSegments(messages).find(segment => segment.source.id === targetId)?.id ?? targetId,
            behavior: 'auto',
          } : undefined }
      })
    } catch {
      if (epoch === stateRef.current.transcriptEpoch && request === navigationRequest.current)
        setNavigationRetry({ anchorId, direction, targetId })
    } finally {
      if (epoch === stateRef.current.transcriptEpoch && request === navigationRequest.current) setNavigationLoading(false)
    }
  }, [prepareHistoryPage, stateRef])

  const changeWindow = useCallback((direction: 'previous' | 'next', followTail = false) => {
    if (loadingPreviousRef.current || performance.now() < navigatingUntilRef.current) return
    const current = stateRef.current
    const minimum = 0
    if (direction === 'previous' ? current.range.start <= minimum : current.range.end >= current.messages.length) return
    loadingPreviousRef.current = true
    prepareHistoryPage('top', followTail)
    setState((previous) => ({
      ...previous,
      range: contiguousHistoryRange(previous.messages, previous.navigation, visibleChatWindow(
        (direction === 'previous' ? loadPreviousChatWindow : loadNextChatWindow)(previous.range, previous.messages.length),
        previous.messages.length, minimum,
      ), direction === 'previous' ? previous.range.start : previous.range.end - 1),
    }))
  }, [prepareHistoryPage, stateRef])
  /** A transcript window pages through native: earlier fragments, possibly of the top row itself. */
  const loadWindowPage = useCallback(async (placement: 'older' | 'newer', followTail = false) => {
    const current = stateRef.current
    if (fetchingHistoryRef.current) return
    fetchingHistoryRef.current = true
    setHistoryEdge(placement === 'older' ? 'top' : 'bottom')
    setHistoryLoading(true)
    const epoch = current.transcriptEpoch
    const navigationGeneration = navigationRequest.current
    try {
      const page = await requestNativeAsync(placement === 'older' ? 'loadEarlier' : 'loadWindowPage', { placement }) as TranscriptWindowPage
      if (stateRef.current.transcriptEpoch !== epoch || navigationRequest.current !== navigationGeneration) return
      prepareHistoryPage(placement === 'older' ? 'bottom' : 'top', followTail)
      setState(previous => {
        if (previous.transcriptEpoch !== epoch) return previous
        const merged = mergeWindowPage(previous.messages, page)
        return {
          ...previous, messages: merged.messages, hasMoreHistory: page.hasMoreHistory,
          session: { ...previous.session, hasNewerHistory: page.hasNewerHistory },
          range: normalizeChatWindow(placement === 'older'
            ? { start: Math.max(0, previous.range.start + merged.added - CHAT_WINDOW.loadMoreTurns), end: previous.range.end + merged.added }
            : { start: previous.range.start, end: previous.range.end + CHAT_WINDOW.loadMoreTurns }, merged.messages.length),
        }
      })
    } catch {
      // Keep the current transcript; the next swipe retries without a notice.
    } finally {
      if (stateRef.current.transcriptEpoch === epoch) {
        fetchingHistoryRef.current = false
        setHistoryLoading(false)
      }
    }
  }, [prepareHistoryPage, stateRef])
  const loadPrevious = useCallback(async (followTail = false) => {
    retryIndex()
    if (navigationRetry && navigationEdge === 'top') {
      void requestHistoryWindow(navigationRetry.anchorId, navigationRetry.direction, navigationRetry.targetId)
      return
    }
    const current = stateRef.current
    if (current.session.transcriptWindow) {
      if (current.range.start > 0 || !current.hasMoreHistory) changeWindow('previous', followTail)
      else await loadWindowPage('older', followTail)
      return
    }
    if (needsEarlierPage(current)) {
      if (!navigationLoading) await requestHistoryWindow(current.messages[current.range.start]!.id, 'before', undefined, followTail)
      return
    }
    if (current.navigation || current.range.start > 0 || !current.hasMoreHistory) {
      changeWindow('previous', followTail)
      return
    }
    if (fetchingHistoryRef.current) return
    fetchingHistoryRef.current = true
    setHistoryEdge('top')
    setHistoryLoading(true)
    const epoch = current.transcriptEpoch
    const navigationGeneration = navigationRequest.current
    try {
      const result = await requestNativeAsync('loadEarlier') as ReductionProjection
      if (stateRef.current.transcriptEpoch !== epoch || navigationRequest.current !== navigationGeneration) return
      prepareHistoryPage('top', followTail)
      setState(previous => {
        if (previous.transcriptEpoch !== epoch) return previous
        const merged = mergeHistory(result.messages ?? [], previous.messages)
        return {
          ...previous, messages: merged.messages, hasMoreHistory: result.hasMoreHistory ?? false,
          range: normalizeChatWindow({
            start: Math.max(0, previous.range.start + merged.added - CHAT_WINDOW.loadMoreTurns),
            end: previous.range.end + merged.added,
          }, merged.messages.length),
        }
      })
    } catch {
      // Keep the current transcript; the next swipe retries without a notice.
    } finally {
      if (stateRef.current.transcriptEpoch === epoch) {
        fetchingHistoryRef.current = false
        setHistoryLoading(false)
      }
    }
  }, [changeWindow, loadWindowPage, navigationLoading, navigationRetry, navigationEdge, requestHistoryWindow, retryIndex, prepareHistoryPage, stateRef])
  const loadNext = useCallback(() => {
    retryIndex()
    if (navigationRetry && navigationEdge === 'bottom') {
      void requestHistoryWindow(navigationRetry.anchorId, navigationRetry.direction, navigationRetry.targetId)
      return
    }
    const current = stateRef.current
    if (current.session.transcriptWindow) {
      if (current.range.end < current.messages.length || !current.session.hasNewerHistory) changeWindow('next')
      else void loadWindowPage('newer')
      return
    }
    if (current.navigation && needsHistoryPage(current.messages, current.navigation, current.range, 'after')) {
      if (!navigationLoading) void requestHistoryWindow(current.messages[current.range.end - 1]!.id, 'after')
    } else changeWindow('next')
  }, [changeWindow, loadWindowPage, navigationLoading, navigationRetry, navigationEdge, requestHistoryWindow, retryIndex, stateRef])

  const prepareNavigation = useCallback(() => {
    navigationRequest.current++
    setNavigationLoading(false)
    setNavigationRetry(null)
    atBottomRef.current = false
    scrollToBottomRef.current = false
    prependSnapshotRef.current = null
    loadingPreviousRef.current = false
    navigatingUntilRef.current = performance.now() + 700
  }, [])

  const jumpToMessage = useCallback((id: string, behavior: ScrollBehavior = 'smooth') => {
    const current = stateRef.current
    const entry = current.navigation?.entries.find(entry => entry.id === id) ?? extractTurnOutline(current.messages).find(entry => entry.id === id)
    const messageId = entry?.messageId ?? id
    if (!current.messages.some((message) => message.id === messageId)) {
      if (current.navigation?.messageIds.includes(messageId)) void requestHistoryWindow(messageId, 'around', id)
      return
    }
    prepareNavigation()
    setState((previous) => {
      const index = previous.messages.findIndex((message) => message.id === messageId)
      if (index < 0) return previous
      const mounted = index >= previous.range.start && index < previous.range.end
      const segments = transcriptSegments(previous.messages)
      const targetId = segments.find(segment => segment.id === id)?.id
        ?? segments.find(segment => segment.source.id === messageId)?.id ?? id
      return {
        ...previous,
        range: mounted ? previous.range
          : contiguousHistoryRange(previous.messages, previous.navigation, jumpChatWindow(index, previous.messages.length), index),
        // Replacing the DOM window invalidates the old scroll coordinates.
        // Animate only when both positions belong to the same mounted window.
        scrollTarget: { id: targetId, behavior: mounted ? behavior : 'auto' },
      }
    })
  }, [prepareNavigation, requestHistoryWindow, stateRef])

  const mods = useMobileModClient()
  const modsRef = useLatestRef(mods)
  const handleInbound = useCallback((message: HostInbound) => {
    switch (message.type) {
      case 'setScheduledSend':
        setScheduledSend(message.state)
        return
      case 'detailUpdate':
        deliverDetail(message)
        return
      case 'initialize':
      case 'hydrate':
        noteMcpAppArrivals(message.messages, 'restored')
        navigationRequest.current++
        setNavigationLoading(false)
        setNavigationRetry(null)
        fetchingHistoryRef.current = false
        setHistoryLoading(false)
        prependSnapshotRef.current = null
        loadingPreviousRef.current = false
        navigatingUntilRef.current = 0
        scrollToBottomRef.current = true
        atBottomRef.current = true
        setState((previous) => {
          const next = applyProjection(previous, message, true)
          return {
            ...next, navigation: null, historyNavigation: message.historyNavigation ?? false,
            hasMoreHistory: message.hasMoreHistory ?? false, transcriptEpoch: previous.transcriptEpoch + 1, scrollTarget: undefined,
            range: initialChatWindow(next.messages.length),
          }
        })
        return
      case 'applyReductionPatch':
        noteMcpAppArrivals(message.messagePatches, 'live')
        noteMcpAppArrivals(message.messages, 'live')
        if (atBottomRef.current && (message.messages || message.messagePatches)) scrollToBottomRef.current = true
        setState((previous) => applyProjection(previous, message, atBottomRef.current))
        return
      case 'prependHistory':
        noteMcpAppArrivals(message.messages, 'restored')
        if (!message.messages?.length) return
        setState((previous) => {
          const merged = mergeHistory(message.messages ?? [], previous.messages)
          return {
            ...applyProjection(previous, { ...message, messages: undefined }, atBottomRef.current),
            messages: merged.messages,
            range: normalizeChatWindow({
              start: previous.range.start + merged.added,
              end: previous.range.end + merged.added,
            }, merged.messages.length),
          }
        })
        return
      case 'exitMcpAppFullscreen':
        exitMcpAppFullscreen()
        return
      case 'reset':
        setScheduledSend(null)
        invalidateSessionLinkMetadata()
        forgetMcpAppArrivals()
        navigationRequest.current++
        setNavigationLoading(false)
        setNavigationRetry(null)
        fetchingHistoryRef.current = false
        setHistoryLoading(false)
        atBottomRef.current = true
        prependSnapshotRef.current = null
        scrollToBottomRef.current = false
        loadingPreviousRef.current = false
        navigatingUntilRef.current = 0
        // Theme, locale and connection are host-owned and only re-sent when they
        // change, so a transcript reset must not roll them back to the defaults.
        setState((previous) => ({
          ...EMPTY_STATE,
          transcriptEpoch: previous.transcriptEpoch + 1,
          scheme: previous.scheme,
          hue: previous.hue,
          locale: previous.locale,
          connection: previous.connection,
        }))
        return
      case 'setConnection':
        invalidateSessionLinkMetadata()
        setState((previous) => ({ ...previous, connection: { state: message.state, epoch: message.epoch } }))
        return
      case 'setTheme':
        setState((previous) => ({
          ...previous,
          hue: typeof message.hue === 'number' ? message.hue : previous.hue,
          scheme: message.scheme ?? previous.scheme,
        }))
        return
      case 'setViewport':
        applyDocumentViewport(message)
        if (message.locale) setState((previous) => ({ ...previous, locale: message.locale! }))
        return
      case 'setWindow':
        prepareNavigation()
        setState((previous) => {
          const range = normalizeChatWindow(message.range, previous.messages.length)
          return {
            ...previous, range,
            scrollTarget: message.anchorId ? { id: message.anchorId, behavior: 'auto' } : undefined,
          }
        })
        return
      case 'scrollToTurn':
        jumpToMessage(message.turnId, message.behavior ?? 'smooth')
        return
      case 'setModSession':
        modsRef.current.setSession({ sessionId: message.sessionId, clientId: message.clientId })
        return
      case 'modEvent':
        modsRef.current.handleEvent(message.event)
        return
      case 'selectionAction':
        runSelectionAction(message.action)
        return
      case 'setComments':
        setComments({ comments: message.comments, draft: message.draft })
        return
      case 'nativeActionProgress':
      case 'nativeActionResult':
      case 'mcpAppToolRequest':
        return
    }
  }, [prepareNavigation, jumpToMessage, modsRef, runSelectionAction])

  useEffect(() => {
    const removeBridge = installHostBridge(handleInbound)
    document.documentElement.dataset.chatViewReady = 'true'
    postHost({ type: 'ready' })
    return () => {
      removeBridge()
      if (scrollTimerRef.current != null) clearTimeout(scrollTimerRef.current)
    }
  }, [handleInbound])

  useEffect(() => {
    applyDocumentTheme(document.documentElement, document.body, { hue: state.hue, scheme: state.scheme })
  }, [state.hue, state.scheme])

  // A pending jump wins over following the tail; it is not a reason to follow it again.
  const scrollTargetPending = useEffectEvent(() => !!state.scrollTarget)
  useLayoutEffect(() => {
    const snapshot = prependSnapshotRef.current
    if (snapshot) {
      const anchor = document.querySelector<HTMLElement>(`[data-turn-id="${CSS.escape(snapshot.id)}"]`)
      if (anchor) page.scrollBy({ top: anchor.getBoundingClientRect()[snapshot.edge] - snapshot.offset, behavior: 'auto' })
      prependSnapshotRef.current = null
      setTimeout(() => { loadingPreviousRef.current = false }, 60)
      scheduleViewState()
      return
    }
    if (loadingPreviousRef.current) setTimeout(() => { loadingPreviousRef.current = false }, 60)
    if (!scrollTargetPending() && (scrollToBottomRef.current || atBottomRef.current)) {
      scrollbarRef.current?.hide()
      page.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'auto' })
      scrollToBottomRef.current = false
    }
  }, [state.messages, state.range, scheduleViewState, scheduledSend])

  useLayoutEffect(() => {
    if (!state.scrollTarget) return
    const element = document.querySelector<HTMLElement>(`[data-turn-id="${CSS.escape(state.scrollTarget.id)}"]`)
    if (!element) return
    scrollbarRef.current?.hide()
    element.scrollIntoView({ behavior: state.scrollTarget.behavior, block: 'start' })
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the target is done only once the turn it names is in the DOM and scrolled to
    setState((previous) => ({ ...previous, scrollTarget: undefined }))
  }, [state.scrollTarget, state.range])

  useEffect(() => {
    let touchY: number | null = null
    const handleScroll = () => {
      const root = document.documentElement
      if (performance.now() < navigatingUntilRef.current) { scheduleViewState(); return }
      const nearBottom = root.scrollHeight - page.scrollY - page.innerHeight < 28
      atBottomRef.current = nearBottom && stateRef.current.range.end >= stateRef.current.messages.length
      if (page.scrollY < 72 && root.scrollHeight > page.innerHeight + 80) loadPrevious()
      else if (nearBottom && !atBottomRef.current) loadNext()
      scheduleViewState()
    }
    // Programmatic jump suppression must not swallow the user's next swipe.
    // At a window edge the wheel/touch may produce no further scroll event.
    const beginTouch = (event: TouchEvent) => { touchY = event.touches[0]?.clientY ?? null }
    const resumeUserScroll = (event: Event) => {
      if ((event.target as Element | null)?.closest?.('.chat-scroll-indicator')) return
      navigatingUntilRef.current = 0
      let delta = 0
      if (event instanceof WheelEvent) delta = event.deltaY
      else if (event instanceof TouchEvent) {
        const nextY = event.touches[0]?.clientY ?? null
        if (touchY !== null && nextY !== null) delta = touchY - nextY
        touchY = nextY
      }
      // Short transcripts cannot emit scroll events. A swipe still reaches
      // either history edge now that idle paging buttons are hidden.
      if (document.documentElement.scrollHeight <= page.innerHeight + 80 && delta !== 0) {
        if (delta < 0) void loadPrevious()
        else loadNext()
        scheduleViewState()
        return
      }
      handleScroll()
    }
    page.addEventListener('scroll', handleScroll, { passive: true })
    page.addEventListener('wheel', resumeUserScroll, { passive: true })
    page.addEventListener('touchstart', beginTouch, { passive: true })
    page.addEventListener('touchmove', resumeUserScroll, { passive: true })
    return () => {
      page.removeEventListener('scroll', handleScroll)
      page.removeEventListener('wheel', resumeUserScroll)
      page.removeEventListener('touchstart', beginTouch)
      page.removeEventListener('touchmove', resumeUserScroll)
    }
  }, [loadPrevious, loadNext, scheduleViewState, stateRef])

  useEffect(() => { scheduleViewState() }, [state.range, scheduleViewState])

  // Outline identity stays stable during text deltas, matching desktop's memo.
  const tailId = state.messages.at(-1)?.id
  const navigation = useMemo(() => state.navigation ? extendHistoryIndex(state.navigation, state.messages) : null,
    [state.navigation, state.messages])
  const tailCreatedAt = state.messages.at(-1)?.createdAt
  // The session-start stamp appears once the transcript is an hour old, checked again as messages arrive.
  // eslint-disable-next-line react-hooks/purity -- the separators are meant to read the clock on each recompute
  const dateSeparatorAt = useMemo(() => dateSeparators(state.messages, Date.now()),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the length, tail and epoch stand for the messages: a text delta opens no separator
    [state.messages.length, tailId, tailCreatedAt, state.transcriptEpoch])
  const { segments, rows } = useMemo(() => transcriptView(state.messages), [state.messages])
  const outline = useTurnOutline(state.messages, segments, navigation?.entries)
  const sourcePositions = new Map(state.messages.map((message, index) => [message.id, index]))
  // Hidden as a prefix cut so the window range keeps indexing `state.messages`.
  const shownEnd = Math.min(state.range.end, withoutPendingRecapTurn(state.messages, !!state.session.isRecapping).length)
  const visible = rows.filter(row => {
    const index = sourcePositions.get(row.source.id)!
    return index >= state.range.start && index < shownEnd
  })
  const mountedAssistantIds = useMemo(
    () => new Set(visible.filter(row => row.final).map(row => row.source.id)),
    [visible],
  )
  const footerNoticePlan = useMemo(
    () => partitionFooterNotices(state.messages, {
      compactError: !state.session.isCompacting ? state.session.compactError : null,
      mountedAssistantIds,
    }),
    [state.messages, state.session.isCompacting, state.session.compactError, mountedAssistantIds],
  )
  const asyncQuestion = useMemo(() => codexAsyncQuestionQueue({ messages: state.messages, pendingAsyncQuestions: state.session.pendingAsyncQuestions })[0], [state.messages, state.session.pendingAsyncQuestions])
  // Compact / turn-meta markers do not own the current turn's status.
  const lastAssistantId = findLastAssistantMessageId(state.messages)
  const retryTarget = useMemo(() => state.session.apiRetry
    ? sessionFooterTarget(state.messages, lastAssistantId) : null,
    [state.messages, state.session.apiRetry, lastAssistantId])
  const pendingMessage = useMemo(() => {
    if (retryTarget) return retryTarget.placeholder ? retryTarget.message : null
    if (!state.session.pendingTurn || state.session.isCompacting || state.session.isRecapping) return null
    const user = state.messages.findLast(message => message.role === 'user')
    return user ? pendingTurnMessage(user) : null
  }, [state.messages, state.session.pendingTurn, state.session.isCompacting, state.session.isRecapping, retryTarget])
  const sessionStreaming = state.session.sessionStatus === 'streaming'
    || state.session.sessionStatus === 'background'
  // Each patch carries a fresh array; key it by value so memoized bubbles keep their props.
  const promptKeywordKey = JSON.stringify(state.session.promptKeywords)
  const promptKeywords = useMemo(() => JSON.parse(promptKeywordKey) as PromptKeyword[], [promptKeywordKey])
  // A window request paints on the edge it concerns even when that edge has
  // nothing else to say (a jump to an unloaded turn, for instance).
  const detailScope = useMemo((): DetailScope => ({
    client: documentDetailClient,
    environmentId: state.session.sourceEnvironmentId ?? '',
    sessionId: state.session.sessionId ?? '',
  }), [state.session.sourceEnvironmentId, state.session.sessionId])
  const bottomBusy = ((navigationLoading || !!navigationRetry) && navigationEdge === 'bottom')
    || (historyLoading && historyEdge === 'bottom')
  const hasLater = state.range.end < state.messages.length
    || (state.session.transcriptWindow ? state.session.hasNewerHistory
      : !!state.navigation && needsHistoryPage(state.messages, state.navigation, state.range, 'after'))
  const moreAfter = bottomBusy || hasLater
  const olderEdge = olderEdgeIndex(state.messages, state.range.start)
  const edges = useHistoryEdges({
    epoch: state.transcriptEpoch,
    older: state.range.start > 0 || state.hasMoreHistory || needsEarlierPage(state)
      ? historyEdgeKey(state.messages[olderEdge], olderEdge, 'older') : null,
    newer: hasLater ? historyEdgeKey(state.messages[state.range.end - 1], state.range.end, 'newer') : null,
    busy: historyLoading || navigationLoading || visible.length === 0 || !!state.scrollTarget,
    notBefore: () => navigatingUntilRef.current,
    loadOlder: () => { void loadPrevious(atBottomRef.current && !hasLater) },
    loadNewer: loadNext,
  })
  return (
    <TurnDetailStateProvider scope={state.transcriptEpoch}>
    <DetailScopeProvider scope={detailScope}>
    <MobileModUiProvider client={mods.client} scheme={state.scheme}>
    <MobileModBackdrop scheme={state.scheme}>
    {(modThemeStyle) => (
    <main
      ref={shellRef}
      className="chat-view-shell"
      style={modThemeStyle}
      data-mounted-turns={visible.length}
      data-has-outline={outline.length > 1}
      data-window-start={state.range.start}
      data-window-end={state.range.end}
      data-connection={state.connection.state}
    >
      <div className="chat-view-edge-fade" data-edge="top" aria-hidden="true" />
      <div className="chat-view-edge-fade" data-edge="bottom" aria-hidden="true" />
      <ChatScrollbar key={state.transcriptEpoch} ref={scrollbarRef} />
      <ChatScrollIndicator entries={outline} range={navigation ? globalHistoryRange(state.messages, navigation, state.range) : state.range}
        onJump={jumpToMessage} />
      <div ref={edges.top} className="chat-view-top-sentinel" data-testid="top-sentinel">
        {visible.length > 0 && <EdgeLoader edge="top" loading={(historyLoading && historyEdge === 'top') || (navigationLoading && navigationEdge === 'top')} />}
      </div>
      {!state.hasMoreHistory && state.range.start === 0 && state.session.continuedFrom && (
        <PortablePredecessorHistory
          predecessorId={state.session.continuedFrom}
          predecessorTitle={state.session.predecessorTitle}
          predecessor={state.session.predecessor}
          sourceEnvironmentId={state.session.sourceEnvironmentId}
          projectPath={state.session.projectPath}
          scheme={state.scheme}
          mentionArtwork={state.mentionArtwork}
          mcpIcons={state.mcpIcons}
        />
      )}
      {visible.length === 0
        ? (historyLoading || navigationLoading || indexLoading
          ? <div className="flex justify-center py-12 text-muted-foreground" role="status" data-testid="initial-loading"><Loader2 className="size-5 animate-spin" aria-hidden /></div>
          : <TranscriptEmptyState state={state.emptyState} locale={state.locale} />)
        : visible.map((row) => {
          if (footerNoticePlan.foldedIds.has(row.source.id)) return null
          const message = row.message
          const display = transcriptRow(message, state.messages)
          if (display.kind === 'hidden') return null
          if (display.kind === 'compact') {
            return <div key={message.id} data-turn-id={message.id}>
              <CompactIndicator {...display.marker} />
            </div>
          }
          if (display.kind === 'turn-meta') {
            return (
              <div key={message.id} data-turn-id={message.id}>
                <TurnMetaIndicator meta={display.meta} />
              </div>
            )
          }
          const separatorAt = row.id === message.id ? dateSeparatorAt.get(message.id) : undefined
          const turn = (
            <PortableMessage
              key={message.id}
              message={message}
              segmentId={row.id} anchors={row.anchors} showFooter={row.final} sourceMessage={row.source} followingMessage={row.following}
              asyncQuestions={codexAsyncAnswerQuestions(message, state.messages)}
              scheme={state.scheme}
              pendingPermission={state.pendingPermission ?? null}
              mentionArtwork={state.mentionArtwork}
              mcpIcons={state.mcpIcons}
              isLastAssistant={row.final && message.id === lastAssistantId}
              sessionStreaming={sessionStreaming}
              streamingTokens={state.session.streamingTokens}
              apiRetry={row.source.id === retryTarget?.message.id && row.final ? state.session.apiRetry : undefined}
              attachedNotices={row.final ? footerNoticePlan.attachedByAssistantId.get(row.source.id) : undefined}
              compactError={row.final && footerNoticePlan.compactErrorTargetId === row.source.id ? state.session.compactError : null}
              projectPath={state.session.projectPath} sourceEnvironmentId={state.session.sourceEnvironmentId}
              hideCopyActions={isRealtimeVoiceMessage(message)}
              promptKeywords={promptKeywords}
            />
          )
          return <Fragment key={row.id}>
            {separatorAt !== undefined && <MessageDateSeparator at={separatorAt} />}
            {turn}
            {state.realtimeActivities.filter(activity => row.final && activity.afterMessageId === message.id)
              .map(activity => <PortableRealtimeActivity key={activity.turnId} row={activity} />)}
          </Fragment>
        })}
      {!moreAfter && state.realtimeActivities.filter(row => row.afterMessageId === null)
        .map(row => <PortableRealtimeActivity key={row.turnId} row={row} />)}
      {visible.length > 0 && moreAfter && (
        <div ref={edges.bottom} className="chat-view-bottom-sentinel" data-testid="bottom-sentinel">
          <EdgeLoader edge="bottom" loading={(navigationLoading && navigationEdge === 'bottom') || (historyLoading && historyEdge === 'bottom')} />
        </div>
      )}
      {!moreAfter && pendingMessage && <PortableMessage message={pendingMessage} scheme={state.scheme}
        pendingPermission={null} pendingTurn={state.session.pendingTurn ?? 'sending'} apiRetry={state.session.apiRetry} />}
      {/* The queue follows the latest turn, so it waits until the window reaches it. */}
      {!moreAfter && <SessionProviderState items={state.session.sessionInbox} connection={state.session.harnessConnection}
        onReconnect={() => requestNativeAsync('reconnectAgent', {})}
        onAction={(inboxId, action) => requestNativeAsync('sessionInboxAction', { inboxId, action })} />}
      {!moreAfter && state.session.queuedMessages.length > 0 && (
        <PortableQueuedMessages messages={state.session.queuedMessages} steer={state.session.queuedSteer} steering={state.session.steeringQueued}
          scheme={state.scheme} mentionArtwork={state.mentionArtwork} projectPath={state.session.projectPath} />
      )}
      {state.session.isSleeping && <SleepingIndicator />}
      {state.session.isCompacting && <CompactingIndicator startedAt={state.session.compactingStartedAt} />}
      {!state.session.isCompacting && state.session.compactError && footerNoticePlan.compactErrorTargetId === null && (
        <OrphanFooterNoticeRow items={[buildCompactErrorFooterItem(state.session.compactError, t)]} onCopy={copyNativeText} />
      )}
      {state.session.isRecapping && <RecappingIndicator />}
      {!moreAfter && <PortableScheduledResumeCard state={scheduledSend} locale={state.locale} />}
      <MobilePlacedTranscriptRows visibleIds={visible.map((r) => r.source.id)} />
      <TranscriptCommentLayer rootRef={shellRef} value={comments} scheme={state.scheme} />
      <BottomDock>
        <MobileModPanes />
        {state.session.slashCommandOutput && <PortableCommandOutput output={state.session.slashCommandOutput} />}
        {state.session.pendingQuestion
          ? <PortableQuestion key={state.session.pendingQuestion.requestId} request={state.session.pendingQuestion} scheme={state.scheme} />
          : asyncQuestion && !state.pendingPermission && <PortableQuestion key={asyncQuestion.request.requestId} request={asyncQuestion.request} asyncQuestion={asyncQuestion} scheme={state.scheme} />}
      </BottomDock>
    </main>
    )}
    </MobileModBackdrop>
    </MobileModUiProvider>
    </DetailScopeProvider>
    </TurnDetailStateProvider>
  )
}

function MobilePlacedTranscriptRows({ visibleIds }: { visibleIds: readonly string[] }) {
  const { placed } = useModUiState()
  const { start, after, tail } = useMemo(
    () => partitionPlacedRows(placed, new Set(visibleIds)),
    [placed, visibleIds],
  )
  const ordered = useMemo(() => {
    const out = [...start]
    for (const id of visibleIds) {
      const list = after.get(id)
      if (list) out.push(...list)
    }
    out.push(...tail)
    return out
  }, [start, after, tail, visibleIds])
  return <ModPlacedRows rows={ordered} />
}

export class ChatViewErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null }

  static getDerivedStateFromError(error: Error) {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    postHost({
      type: 'error',
      fatal: true,
      message: `${error.message}\n${info.componentStack ?? ''}`.trim(),
    })
  }

  render() {
    if (this.state.error) {
      return <pre className="chat-view-fatal">{this.state.error.message}</pre>
    }
    return this.props.children
  }
}
