import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import type { WebView } from 'react-native-webview'
import type { HostInbound, HostOutbound } from '@superone/chat-view'
import type { ChatMessage } from '@superone/shared/agent-types'
import { isRealtimeVoiceMessage } from '@superone/shared/realtime-transcript'
import { projectRealtimeTranscript } from '@superone/shared/realtime-transcript-projection'
import { mergeCodexThreadMessages } from '@superone/shared/realtime-thread-messages'
import { codexAsyncQuestionQueue } from '@superone/shared/codex-async-question'
import type { ChatRuntime } from '../runtime'
import { injectHostMessage } from '../native-actions'
import { networkLedger } from '../network-ledger'
import { TranscriptDelivery, type TranscriptSnapshot } from '../transcript-delivery'
import type { MobileVoiceState } from '../voice/voice-service'
import { StreamingInputProjection } from '../streaming-input-projection'
import { useLatestRef } from '../use-latest-ref'

type ConversationView = 'realtime' | 'thread'
type Facts = Omit<TranscriptSnapshot, 'messages'>

function keepUnchangedSpeech(previous: ChatMessage[], next: ChatMessage[]): ChatMessage[] {
  const prior = new Map(previous.filter(isRealtimeVoiceMessage).map(row => [row.id, row]))
  return next.map(row => {
    const old = prior.get(row.id)
    // A growing caption must not resend every completed utterance over the bridge.
    return old && row.status === old.status && row.role === old.role
      && JSON.stringify(row.content) === JSON.stringify(old.content)
      && JSON.stringify(row.metadata) === JSON.stringify(old.metadata) ? old : row
  })
}

type Receipt = { channelId: string; sequence: number }

/** Native owns view selection and reduction; the document only paints the chosen history. */
export function useTranscriptSync(web: RefObject<WebView | null>, voice?: MobileVoiceState) {
  const voiceRef = useRef(voice)
  useLayoutEffect(() => { voiceRef.current = voice })
  const lastReceipt = useRef<Receipt | null>(null)
  // A channel outlives renders; it sends through the committed callback.
  const live = useLatestRef({
    deliver: (target: RefObject<WebView | null>, channel: TranscriptDelivery, message: HostInbound) => {
      if ('delivery' in message && message.delivery) lastReceipt.current = message.delivery
      if (!target.current) { channel.dispose(); return }
      injectHostMessage(target, message)
    },
  })
  const createDelivery = (target: RefObject<WebView | null>) => {
    const channel: TranscriptDelivery = new TranscriptDelivery(message => live.current.deliver(target, channel, message))
    return channel
  }
  // One delivery channel per WebView ref; a new ref gets a new channel.
  const [owned, setOwned] = useState(() => ({ web, delivery: createDelivery(web) }))
  let delivery = owned.delivery
  if (owned.web !== web) {
    delivery = createDelivery(web)
    setOwned({ web, delivery })
  }
  const activeRuntime = useRef<ChatRuntime | null>(null)
  const lastFacts = useRef<Facts>({})
  const lastView = useRef<ConversationView>('thread')
  const previousSpeech = useRef<ChatMessage[]>([])
  const streamingInputs = useMemo(() => new StreamingInputProjection(), [])
  const threadCache = useRef<{ messages: ChatMessage[]; canonical: ChatMessage[]; merged: ChatMessage[] } | null>(null)
  const entryViewSelected = useRef(false)
  const viewRef = useRef<ConversationView>('thread')
  const [view, updateView] = useState<ConversationView>('thread')
  const [hasTimeline, updateHasTimeline] = useState(false)
  const pendingJump = useRef<string | null>(null)
  const jumpReceipt = useRef<Receipt | null>(null)
  useEffect(() => () => delivery.dispose(), [delivery])

  const paint = (runtime: ChatRuntime, facts: Facts, hydrate = false) => {
    const changed = activeRuntime.current !== runtime
    if (changed) {
      previousSpeech.current = []
      threadCache.current = null
      pendingJump.current = null
      jumpReceipt.current = null
      lastFacts.current = {}
      entryViewSelected.current = false
      viewRef.current = 'thread'
    }
    activeRuntime.current = runtime
    lastFacts.current = { ...lastFacts.current, ...facts }
    const session = runtime.session
    const timeline = session.realtimeHasTimeline || session.realtimeSegments.length > 0 || session.realtimeLiveSegments.length > 0 || session.realtimeSessionId !== null
    updateHasTimeline(timeline)
    const call = voiceRef.current
    const ownsCall = !!call?.target && call.target.sessionId === runtime.sessionId && call.target.projectPath === runtime.projectPath
      && (call.phase === 'starting' || call.phase === 'active' || call.phase === 'stopping')
    // Cached chat can paint before the authoritative voice snapshot. Wait for
    // that history or an owned call, then select once and preserve manual jumps.
    if (!entryViewSelected.current && (timeline || ownsCall)) {
      entryViewSelected.current = true
      viewRef.current = ownsCall || session.realtimeSessionId !== null ? 'realtime' : 'thread'
    }
    updateView(viewRef.current)
    const showingVoice = (timeline || ownsCall) && viewRef.current === 'realtime'
    const emptyState = showingVoice ? ownsCall && call.phase === 'starting' ? 'voice-starting'
      : ownsCall && call.phase === 'active' ? 'voice-ready'
      : ownsCall && call.phase === 'stopping' ? 'voice-stopping' : 'voice-empty'
      : timeline || ownsCall ? 'codex' : null
    if (threadCache.current?.messages !== session.messages || threadCache.current.canonical !== session.realtimeThreadMessages) {
      threadCache.current = { messages: session.messages, canonical: session.realtimeThreadMessages,
        merged: mergeCodexThreadMessages(session.messages, { threadMessages: session.realtimeThreadMessages }, { keepDelegationPrompts: true }) }
    }
    const threadMessages = timeline ? threadCache.current.merged : session.messages
    const projected = showingVoice ? projectRealtimeTranscript({
      messages: threadMessages, segments: session.realtimeSegments, liveSegments: session.realtimeLiveSegments,
      sessionStatus: session.status,
      needsDecision: !!(session.pendingPermissions.length || session.pendingQuestion || session.pendingPlanApproval || codexAsyncQuestionQueue(session).length),
    }) : null
    const messages = projected ? keepUnchangedSpeech(previousSpeech.current, projected.messages) : threadMessages
    if (projected) previousSpeech.current = messages
    const conversationView = showingVoice ? 'realtime' : 'thread'
    const viewChanged = lastView.current !== conversationView
    lastView.current = conversationView
    delivery.publish({ ...lastFacts.current, messages: streamingInputs.project(messages, session._streamingToolInputPreviews),
      pendingAsyncQuestions: session.pendingAsyncQuestions ?? null,
      emptyState, conversationView, realtimeActivities: projected?.activities ?? [],
      ...(showingVoice ? { hasMoreHistory: false, historyNavigation: false, transcriptWindow: false, hasNewerHistory: false, queuedMessages: [], pendingTurn: null,
        isSleeping: false, isCompacting: false, compactError: null, isRecapping: false, apiRetry: null } : {}),
    }, hydrate || changed || viewChanged)
  }
  const setView = (next: ConversationView, jump?: string) => {
    const runtime = activeRuntime.current
    viewRef.current = next
    updateView(next)
    if (!runtime) return
    entryViewSelected.current = true
    pendingJump.current = jump ?? null
    jumpReceipt.current = null
    paint(runtime, lastFacts.current, true)
    if (pendingJump.current) jumpReceipt.current = lastReceipt.current
  }
  // Media readiness is independent of transcript events: repaint its empty hint directly.
  const repaint = useEffectEvent(() => {
    const runtime = activeRuntime.current
    if (runtime) paint(runtime, lastFacts.current)
  })
  useEffect(() => { repaint() }, [voice?.phase, voice?.target?.sessionId, voice?.target?.projectPath])
  return {
    view, hasTimeline, setView,
    activate() {
      const runtime = activeRuntime.current
      if (!runtime) return
      entryViewSelected.current = false
      viewRef.current = 'thread'
      pendingJump.current = null
      jumpReceipt.current = null
      paint(runtime, lastFacts.current)
    },
    publish: paint,
    receive(message: HostOutbound): boolean {
      if (message.type === 'requestNative' && message.action === 'openRealtimeThread') {
        const runtime = activeRuntime.current
        const id = (message.payload as { messageId?: unknown } | null)?.messageId
        // Only navigate within this authenticated session's delegated work.
        const valid = runtime && typeof id === 'string' && [...runtime.session.messages, ...runtime.session.realtimeThreadMessages].some(row => row.id === id
          && row.metadata?.codexTimeline?.provenance === 'realtime-delegated')
        if (valid) setView('thread', id)
        injectHostMessage(web, { type: 'nativeActionResult', requestId: message.requestId,
          ...(valid ? { result: true } : { error: 'This task is no longer loaded.' }) })
        return true
      }
      if (message.type !== 'transcriptApplied') return false
      // Receipts arrive after React paints. Jump only after the selected history is mounted.
      // The document painted a whole transcript: the first visible paint of an open, cached or restored.
      if (delivery.acknowledge(message.channelId, message.sequence) === 'hydrate') networkLedger.checkpoint('hydrate-painted')
      if (pendingJump.current && jumpReceipt.current?.channelId === message.channelId
        && jumpReceipt.current.sequence === message.sequence) {
        injectHostMessage(web, { type: 'scrollToTurn', turnId: pendingJump.current, behavior: 'auto' })
        pendingJump.current = null
        jumpReceipt.current = null
      }
      return true
    },
    reset() {
      activeRuntime.current = null
      lastFacts.current = {}
      previousSpeech.current = []
      threadCache.current = null
      pendingJump.current = null
      updateHasTimeline(false)
      entryViewSelected.current = false
      viewRef.current = 'thread'
      updateView('thread')
      delivery.publish({ messages: [], sessionStatus: 'idle', pendingPermission: null, realtimeActivities: [], conversationView: 'thread', emptyState: null }, true)
    },
  }
}
