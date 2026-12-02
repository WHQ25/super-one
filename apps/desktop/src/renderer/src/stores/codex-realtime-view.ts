import { create } from 'zustand'
import type {
  ChatMessage,
  RealtimeTimelineResult,
  RealtimeTimelineSegment,
  RealtimeTranscriptRole,
} from '@superone/shared/agent-types'
import { mergePendingRealtimeTimelineSegments } from '@superone/shared/realtime-timeline'
import { withCodexContents } from '@superone/shared/codex-content'
import { parseRemoteProjectKey } from '@superone/shared/remote-resource-key'

export type CodexConversationView = 'thread' | 'realtime'

/**
 * A cross-view navigation request keyed on the backing Codex turn: the thread view
 * scrolls to that turn's first row, the voice view to the spoken turn whose
 * delegation range contains it. `messageId` is the thread-side fallback for a live
 * turn Codex has not numbered yet.
 */
export interface CodexRealtimeJumpTarget {
  view: CodexConversationView
  turnId?: string
  messageId?: string
}

/**
 * One transcript item of the running call. Codex opens a separate item per speaker
 * the moment they start, so the two roles stream into two buffers and the array
 * order is the order speech began — not the order transcription happened to finish.
 */
export interface CodexRealtimeLiveItem {
  itemId: string
  realtimeSessionId: string
  role: RealtimeTranscriptRole
  text: string
  done: boolean
  /** Stable local event sequence used until Codex publishes a provider position. */
  localOrder?: number
  /** Epoch ms of when this speaker opened the item; absent if the view mounted mid-item. */
  startedAtMs?: number
}

export interface CodexRealtimeSessionViewState {
  view: CodexConversationView
  loadStatus: 'idle' | 'loading' | 'loaded' | 'error'
  segments: RealtimeTimelineSegment[]
  threadMessages: ChatMessage[]
  liveItems: CodexRealtimeLiveItem[]
  realtimeSessionId: string | null
  realtimeSessionSource: 'timeline' | 'event'
  hasTimeline: boolean
  /** Next fallback order for local events that arrive without a Session event seq. */
  nextLocalOrder: number
  /**
   * The user asked for a call and the SDP round trip has not answered yet. The view
   * must switch on the click, not on `realtime_started` — waiting means the empty-pane
   * chrome keeps rendering for the length of the negotiation, and its three mutually
   * exclusive branches remount the harness picker on the way through.
   */
  starting: boolean
  /** Set by `jumpTo`; the target view consumes and clears it once it has scrolled. */
  pendingJump: CodexRealtimeJumpTarget | null
}

export const EMPTY_CODEX_REALTIME_SESSION_VIEW: CodexRealtimeSessionViewState = {
  view: 'realtime',
  loadStatus: 'idle',
  segments: [],
  threadMessages: [],
  liveItems: [],
  realtimeSessionId: null,
  realtimeSessionSource: 'timeline',
  hasTimeline: false,
  nextLocalOrder: 1,
  starting: false,
  pendingJump: null,
}

export type CodexRealtimeTranscriptItem = Omit<CodexRealtimeLiveItem, 'done'>

interface CodexRealtimeViewStore {
  sessions: Record<string, CodexRealtimeSessionViewState>
  setView: (sessionId: string, view: CodexConversationView) => void
  jumpTo: (sessionId: string, target: CodexRealtimeJumpTarget) => void
  clearJump: (sessionId: string) => void
  setTimelineLoading: (sessionId: string) => void
  setTimelineError: (sessionId: string) => void
  setTimeline: (sessionId: string, timeline: RealtimeTimelineResult) => void
  setRealtimeSession: (sessionId: string, realtimeSessionId: string | null) => void
  setRealtimeStarting: (sessionId: string, starting: boolean) => void
  startTranscriptItem: (sessionId: string, item: CodexRealtimeTranscriptItem) => void
  appendTranscriptItemDelta: (sessionId: string, itemId: string, text: string) => void
  replaceTranscriptItemText: (sessionId: string, itemId: string, text: string) => void
  completeTranscriptItem: (sessionId: string, item: CodexRealtimeTranscriptItem) => void
}

function sessionState(
  sessions: Record<string, CodexRealtimeSessionViewState>,
  sessionId: string,
): CodexRealtimeSessionViewState {
  return sessions[sessionId] ?? EMPTY_CODEX_REALTIME_SESSION_VIEW
}

/** Marks a segment this view committed before the provider timeline published it. */
const LIVE_SEGMENT_ID_PREFIX = 'live-'

export function liveItemToSegment(item: CodexRealtimeLiveItem): RealtimeTimelineSegment {
  return {
    id: `${LIVE_SEGMENT_ID_PREFIX}${item.itemId}`,
    sourceItemId: item.itemId,
    realtimeSessionId: item.realtimeSessionId,
    role: item.role,
    text: item.text,
    provenance: item.role === 'assistant' ? 'realtime-assistant' : 'realtime-user',
    localOrder: item.localOrder,
    ...(item.startedAtMs === undefined ? {} : { startedAtMs: item.startedAtMs }),
  }
}

export const useCodexRealtimeViewStore = create<CodexRealtimeViewStore>((set) => ({
  sessions: {},

  setView: (sessionId, view) => set((state) => {
    const current = sessionState(state.sessions, sessionId)
    if (current.view === view) return state
    return { sessions: { ...state.sessions, [sessionId]: { ...current, view } } }
  }),

  jumpTo: (sessionId, target) => set((state) => {
    const current = sessionState(state.sessions, sessionId)
    return { sessions: { ...state.sessions, [sessionId]: { ...current, view: target.view, pendingJump: target } } }
  }),

  clearJump: (sessionId) => set((state) => {
    const current = sessionState(state.sessions, sessionId)
    if (current.pendingJump === null) return state
    return { sessions: { ...state.sessions, [sessionId]: { ...current, pendingJump: null } } }
  }),

  setTimelineLoading: (sessionId) => set((state) => {
    const current = sessionState(state.sessions, sessionId)
    if (current.loadStatus === 'loading') return state
    // A timeline already on screen must keep rendering while it revalidates. Flipping
    // a loaded session back to `loading` blanks the transcript for as long as the
    // refresh takes — visible as a flash every time the realtime view is mounted,
    // since mounting is itself what triggers the refresh.
    if (current.loadStatus === 'loaded') return state
    return { sessions: { ...state.sessions, [sessionId]: { ...current, loadStatus: 'loading' } } }
  }),

  setTimelineError: (sessionId) => set((state) => {
    const current = sessionState(state.sessions, sessionId)
    return { sessions: { ...state.sessions, [sessionId]: { ...current, loadStatus: 'error' } } }
  }),

  setTimeline: (sessionId, timeline) => set((state) => {
    const current = sessionState(state.sessions, sessionId)
    const completedLiveSegments = current.liveItems.filter((item) => item.done).map(liveItemToSegment)
    const liveSegmentIds = new Set(completedLiveSegments.map((segment) => segment.id))
    const segments = mergePendingRealtimeTimelineSegments(
      timeline.segments,
      [
        ...current.segments,
        ...completedLiveSegments,
      ],
      [LIVE_SEGMENT_ID_PREFIX],
    ).filter((segment) => !liveSegmentIds.has(segment.id))
    // A live item stays in the buffer until a snapshot carries the same transcript,
    // so a call whose refresh has not landed yet keeps rendering its own transcript
    // instead of blanking.
    const published = new Set(segments.map((segment) => segment.sourceItemId ?? segment.id))
    const maxLocalOrder = Math.max(
      current.nextLocalOrder - 1,
      ...segments.map((segment) => segment.localOrder ?? 0),
      ...timeline.threadMessages.map((message) => message.metadata?.codexTimeline?.localOrder ?? 0),
    )
    return {
      sessions: {
        ...state.sessions,
        [sessionId]: {
          ...current,
          loadStatus: 'loaded',
          segments,
          liveItems: current.liveItems.filter((item) => !published.has(item.itemId)),
          threadMessages: withCodexContents(timeline.threadMessages),
          // Once this renderer observes a realtime lifecycle event, that event is
          // authoritative. A timeline request may have started before the call
          // started or closed, so its active id can be stale in either direction.
          realtimeSessionId: current.realtimeSessionSource === 'event'
            ? current.realtimeSessionId
            : timeline.activeRealtimeSessionId,
          hasTimeline: timeline.hasTimeline || current.hasTimeline,
          nextLocalOrder: maxLocalOrder + 1,
        },
      },
    }
  }),

  setRealtimeSession: (sessionId, realtimeSessionId) => set((state) => {
    const current = sessionState(state.sessions, sessionId)
    return {
      sessions: {
        ...state.sessions,
        [sessionId]: {
          ...current,
          realtimeSessionId,
          realtimeSessionSource: 'event',
          starting: false,
          hasTimeline: current.hasTimeline || realtimeSessionId !== null,
        },
      },
    }
  }),

  setRealtimeStarting: (sessionId, starting) => set((state) => {
    const current = sessionState(state.sessions, sessionId)
    if (current.starting === starting) return state
    return {
      sessions: {
        ...state.sessions,
        [sessionId]: {
          ...current,
          starting,
          hasTimeline: current.hasTimeline || starting,
        },
      },
    }
  }),

  startTranscriptItem: (sessionId, item) => set((state) => {
    const current = sessionState(state.sessions, sessionId)
    if (current.liveItems.some((live) => live.itemId === item.itemId)) return state
    const localOrder = item.localOrder ?? current.nextLocalOrder
    return {
      sessions: {
        ...state.sessions,
        [sessionId]: {
          ...current,
          liveItems: [...current.liveItems, { ...item, localOrder, done: false }],
          hasTimeline: true,
          nextLocalOrder: Math.max(current.nextLocalOrder, localOrder + 1),
        },
      },
    }
  }),

  appendTranscriptItemDelta: (sessionId, itemId, text) => set((state) => {
    const current = sessionState(state.sessions, sessionId)
    if (!current.liveItems.some((live) => live.itemId === itemId)) return state
    return {
      sessions: {
        ...state.sessions,
        [sessionId]: {
          ...current,
          liveItems: current.liveItems.map((live) => (
            live.itemId === itemId ? { ...live, text: `${live.text}${text}` } : live
          )),
        },
      },
    }
  }),

  replaceTranscriptItemText: (sessionId, itemId, text) => set((state) => {
    const current = sessionState(state.sessions, sessionId)
    if (!current.liveItems.some((live) => live.itemId === itemId)) return state
    return {
      sessions: {
        ...state.sessions,
        [sessionId]: {
          ...current,
          liveItems: current.liveItems.map((live) => (
            live.itemId === itemId ? { ...live, text } : live
          )),
        },
      },
    }
  }),

  completeTranscriptItem: (sessionId, item) => set((state) => {
    const current = sessionState(state.sessions, sessionId)
    // Codex sends the canonical text on completion; it may differ from the
    // concatenated deltas, so replace rather than keep what streamed. An item the
    // view never saw start (mounted mid-call) is appended in completion order.
    const existing = current.liveItems.find((live) => live.itemId === item.itemId)
    const known = existing !== undefined
    const localOrder = existing?.localOrder ?? item.localOrder ?? current.nextLocalOrder
    const liveItems = known
      ? current.liveItems.map((live) => (
        // The completion may arrive without a stamp; the one taken when the item
        // opened is the earlier and more accurate of the two, so it wins.
        live.itemId === item.itemId
          ? {
              ...live,
              ...item,
              localOrder,
              startedAtMs: live.startedAtMs ?? item.startedAtMs,
              done: true,
            }
          : live
      ))
      : [...current.liveItems, { ...item, localOrder, done: true }]
    return {
      sessions: {
        ...state.sessions,
        [sessionId]: {
          ...current,
          liveItems,
          hasTimeline: true,
          nextLocalOrder: Math.max(current.nextLocalOrder, localOrder + 1),
        },
      },
    }
  }),
}))

const timelineHydrations = new Map<string, Promise<void>>()

function applyTimeline(sessionId: string, timeline: RealtimeTimelineResult): void {
  useCodexRealtimeViewStore.getState().setTimeline(sessionId, timeline)
}

/** Voice facts `session.load` already returned. Null when this session has no call. */
export function timelineFromSessionLoad(loaded: {
  state?: Record<string, unknown> | null
  restore?: { realtimeHasTimeline?: boolean; realtimeThreadMessages?: ChatMessage[] } | null
} | null | undefined): RealtimeTimelineResult | null {
  if (!loaded) return null
  const state = loaded.state ?? {}
  const segments = Array.isArray(state.realtimeSegments) ? state.realtimeSegments as RealtimeTimelineSegment[] : []
  const threadMessages = loaded.restore?.realtimeThreadMessages ?? []
  const hasTimeline = loaded.restore?.realtimeHasTimeline === true || segments.length > 0 || threadMessages.length > 0
  if (!hasTimeline) return null
  const active = state.realtimeSessionId
  return {
    segments,
    threadMessages,
    activeRealtimeSessionId: typeof active === 'string' ? active : null,
    hasTimeline: true,
  }
}

/**
 * Put a remote `session.load` into the voice view. An empty result still
 * settles `loadStatus`, so a Codex thread with no call does not spin forever.
 */
export function applySessionLoadRealtimeTimeline(sessionId: string, loaded: {
  state?: Record<string, unknown> | null
  restore?: { realtimeHasTimeline?: boolean; realtimeThreadMessages?: ChatMessage[] } | null
} | null | undefined): void {
  applyTimeline(sessionId, timelineFromSessionLoad(loaded) ?? {
    segments: [],
    threadMessages: [],
    activeRealtimeSessionId: null,
    hasTimeline: false,
  })
}

function traceHydration(sessionId: string, step: string, data: Record<string, unknown> = {}): void {
  window.app?.trace?.('realtime.view', step, data, sessionId)
}

/** Sessions whose local snapshot this renderer already looked for. */
const localRestores = new Set<string>()

/**
 * Restore the local snapshot alone. It is a SQLite read keyed by our own session
 * id, so it needs neither the backing thread nor a running backend — which is why
 * it runs for every Codex session on screen, and why a session that once held a
 * call keeps its voice view (and the header toggle) after a restart even before
 * the provider copy is reachable.
 */
export async function restoreLocalCodexRealtimeTimeline(sessionId: string): Promise<boolean> {
  if (localRestores.has(sessionId)) return false
  localRestores.add(sessionId)
  try {
    const local = await window.agent.loadRealtimeTimeline(sessionId)
    traceHydration(sessionId, 'local', { found: local !== null, hasTimeline: local?.hasTimeline ?? null, segments: local?.segments.length ?? 0 })
    if (!local) return false
    applyTimeline(sessionId, local)
    return true
  } catch (error) {
    // A missing/corrupt local snapshot falls through to the provider copy.
    traceHydration(sessionId, 'local_error', { error: error instanceof Error ? error.message : String(error) })
    localRestores.delete(sessionId)
    return false
  }
}

/** Load the local snapshot first, then reconcile it with Codex in the background. */
export function hydrateCodexRealtimeTimeline(projectPath: string, sessionId: string): Promise<void> {
  // A remote key is not a directory on this machine. Local agent IPC would
  // read the wrong SQLite row and can mint a local Codex session.
  if (parseRemoteProjectKey(projectPath)) {
    const current = useCodexRealtimeViewStore.getState().sessions[sessionId]
    if (current?.hasTimeline || current?.loadStatus === 'loaded' || current?.loadStatus === 'error') {
      return Promise.resolve()
    }
    useCodexRealtimeViewStore.getState().setTimelineLoading(sessionId)
    return Promise.resolve()
  }

  const existing = timelineHydrations.get(sessionId)
  if (existing) return existing

  useCodexRealtimeViewStore.getState().setTimelineLoading(sessionId)
  const hydration = (async () => {
    const restoredLocal = await restoreLocalCodexRealtimeTimeline(sessionId)
      || useCodexRealtimeViewStore.getState().sessions[sessionId]?.hasTimeline === true
    try {
      const timeline = await window.agent.getRealtimeTimeline(projectPath, sessionId)
      traceHydration(sessionId, 'provider', { hasTimeline: timeline.hasTimeline, segments: timeline.segments.length })
      applyTimeline(sessionId, timeline)
    } catch (error) {
      traceHydration(sessionId, 'provider_error', { restoredLocal, error: error instanceof Error ? error.message : String(error) })
      if (!restoredLocal) useCodexRealtimeViewStore.getState().setTimelineError(sessionId)
    }
  })().finally(() => {
    timelineHydrations.delete(sessionId)
  })
  timelineHydrations.set(sessionId, hydration)
  return hydration
}

/** Test seam. */
export function resetCodexRealtimeHydrationForTests(): void {
  localRestores.clear()
  timelineHydrations.clear()
}

export async function refreshCodexRealtimeTimeline(projectPath: string, sessionId: string): Promise<void> {
  const remote = parseRemoteProjectKey(projectPath)
  if (remote) {
    const loaded = await window.environment.openRemoteSession(remote.connectionId, {
      sessionId,
      projectPath,
      providerId: 'codex',
      limit: 1,
    })
    applySessionLoadRealtimeTimeline(sessionId, loaded)
    return
  }
  applyTimeline(sessionId, await window.agent.getRealtimeTimeline(projectPath, sessionId))
}
