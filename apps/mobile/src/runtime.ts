import type { ChatRuntimeHooks, CreateSessionOptions, SessionWorktreeFacts, SystemInfo, SendMessageOptions, WindowPage } from './runtime-types'
export type { ChatRuntimeHooks, CreateSessionOptions, SessionTranscriptCache, SessionWorktreeFacts, SystemInfo, SendMessageOptions, WindowPage } from './runtime-types'
import { InputRequestSends } from './runtime-input-request-sends'
import { localUserMessage } from './runtime-user-message'
import { WidgetComposerClient } from './widget-composer-client'
import { parseInputRequestError } from '@superone/shared/input-request'
import { networkLedger } from './network-ledger'
import { requestHarnessResource } from './harness-resource-cache'
import { McpAppContextAttachments } from './mcp-app-context-attachments'
import { withCodexContents } from '@superone/shared/codex-content'
import { extendHistoryIndex, mergeIndexedHistory, type SessionHistoryIndex } from '@superone/shared/session-history-index'
import { isCompactSlashSend } from '@superone/shared/compact-boundary'
import { isRecapSlashSend } from '@superone/shared/recap-row'
import { codexAsyncAnswerContent, codexAsyncAnswerId, codexAsyncQuestionQueue } from '@superone/shared/codex-async-question'
import { requestMentionSearch, type MentionSearchOptions, type MentionSearchResult } from './mention-search'
import type {
  AgentEvent,
  ChatMessage,
  CodexGoalStatus,
  HarnessId,
  QuestionAnnotations,
  ImageAttachment,
  PermissionRequest,
  SandboxInfo,
  SaveWidgetTemplateRequest,
  SandboxMode,
} from '@superone/shared/agent-types'
import { applyEventToSession, createDefaultChatCoreSession, failedMessageResend, pendingSlashCommandFrom, todosAllCompleted, withoutSendFailure } from '@superone/chat-core'
import { AGENT_EVENT_BATCH_MS } from '@superone/shared/agent-event-batcher'
import { sandboxInfoFromMode } from '@superone/shared/harness/harness-sandbox'
import type { CachedTranscript, CachedWindow, RelayClient } from '@superone/relay-client'
import type { VoiceCapability } from '@superone/shared/realtime-voice'
import { PHONE_WINDOW_FLAGS, restoreSession, restoreWindowSession, TranscriptWindowUnsupportedError, type RestoredSession, type RestoredWindowSession, type WindowRestorePreview } from '@superone/relay-client'
import { TRANSCRIPT_FOLD_METHOD, TRANSCRIPT_WINDOW_METHOD, TRANSCRIPT_WINDOW_SCHEMA, type TranscriptFoldResult, type TranscriptWindowPatch, type TranscriptWindowResult } from '@superone/shared/environment/transcript-window'
import { cacheableWindow, TranscriptWindowSync, WINDOW_CACHE_BYTES } from '@superone/shared/transcript-window/window-sync'
import { utf8Length } from '@superone/shared/transcript-window/content-digest'
import { enqueueTranscriptWrite, flushTranscriptWrites, holdTranscriptCover } from './transcript-write-queue'
import { randomId } from './ids'
import { logDetail } from './relay-debug'
import { newMessageId } from '@superone/shared/message-id'
import { isBotHomeId, type BotHomeSuggestionRecord } from '@superone/shared/bot-home'
import {
  markLiveRevealingEntries,
  projectBotHomeEntryToChatMessage,
  projectBotHomeInteractions,
} from '@superone/shared/bot-home-projection'
import { isDuplicateSend } from '@superone/shared/send-failure'
import { MobileBotHomeClient } from './bot-home-client'
import { createSessionPayload } from './runtime-create-session'
import { runtimeSessionRef, readRuntimeSession } from './runtime-session-rpc'
import { environmentServes } from './environment-methods'
import type { SessionLoadResult } from '@superone/shared/environment/session-messages'
import type { SessionSendSelections } from '@superone/shared/environment/session-send'

// Share warm windows only among runtimes of the same authenticated client.
// Deferred writes replace the captured window with its 2 MiB disk form at idle.
const recentWindows = new WeakMap<RelayClient, Map<string, CachedWindow>>()
const MAX_RECENT_WINDOWS = 4

// Expanded fold pages are immutable at their revision. Keep a separate byte
// budget so a large fold cannot evict the cached first screens.
const foldPages = new WeakMap<RelayClient, { pages: Map<string, { page: TranscriptFoldResult; bytes: number }>; bytes: number }>()

type SessionState = ReturnType<typeof createDefaultChatCoreSession>

function readContinuationIds(state: unknown): { continuedFrom: string | null; continuedIn: string | null } {
  const raw = state as { continuedFrom?: unknown; continuedIn?: unknown; stored?: { continuedFrom?: unknown; continuedIn?: unknown } } | undefined
  const continuedFrom = typeof raw?.continuedFrom === 'string' && raw.continuedFrom
    ? raw.continuedFrom
    : typeof raw?.stored?.continuedFrom === 'string' && raw.stored.continuedFrom
      ? raw.stored.continuedFrom
      : null
  const continuedIn = typeof raw?.continuedIn === 'string' && raw.continuedIn
    ? raw.continuedIn
    : typeof raw?.stored?.continuedIn === 'string' && raw.stored.continuedIn
      ? raw.stored.continuedIn
      : null
  return { continuedFrom, continuedIn }
}

const NO_WORKTREE: SessionWorktreeFacts = { isWorktree: false, worktreePath: null, gitBranch: null }

type SendMessageCommand = SessionSendSelections & SendMessageOptions & { sessionId: string; environmentId: string; text: string }

/** A live window patch and the session version it came at. */
type PagePatch = { seq?: number; patch: TranscriptWindowPatch }

export class ChatRuntime {
  sourceEnvironmentId: string | null = null
  private interruptingSessionId: string | null = null
  private readonly appContexts = new McpAppContextAttachments()
  get contextAttachments() { return this.appContexts.items(this.session.messages) }
  removeContextAttachment(id: string): Promise<void> {
    return this.appContexts.remove(id, this.client, { projectPath: this.projectPath, sessionId: this.sessionId, environmentId: this.sourceEnvironmentId }, this.session.messages)
  }
  session: SessionState = createDefaultChatCoreSession()
  /**
   * A fact about the running process, not a setting — so it is only ever what the
   * host told us (restore snapshot, `init_ready`, `agent_setting_change`). `null`
   * means "not reported yet", which the chip renders as unknown rather than `off`.
   */
  sandboxInfo: SandboxInfo | null = null
  /**
   * Where the host says this session's process runs. Like `sandboxInfo` this is
   * a fact reported by the host, not something a phone can derive from the
   * project path — and restore re-reads it, so it survives a reconnect.
   */
  worktree: SessionWorktreeFacts = NO_WORKTREE
  continuedFrom: string | null = null
  continuedIn: string | null = null
  projectPath = ''
  sessionId = ''
  realtimeVoice?: VoiceCapability
  provider: HarnessId | string = 'claude'
  permissionModes: string[] = ['default', 'acceptEdits', 'plan', 'bypassPermissions']
  sessionTitle = ''
  models: { id?: string; name?: string }[] = []
  private timer: ReturnType<typeof setTimeout> | null = null
  private dirty = false
  /** Queued messages asked to steer; a success stays until the host drops the card. */
  private steering = new Set<string>()
  /** The open window differs from the snapshot last handed to the write queue. */
  private transcriptDirty = false
  /** `cacheReadMs` is the cached blob's read and parse before the host restore. */
  restoreMetrics: ((RestoredSession | RestoredWindowSession)['metrics'] & { cacheReadMs?: number }) | null = null
  hasMoreHistory = false
  navigationAvailable = false
  private navigationIndex: SessionHistoryIndex | null = null
  private navigationRequest: Promise<SessionHistoryIndex> | null = null
  private historyCursor: number | null = null
  private historyRequest: Promise<ChatMessage[]> | null = null
  private eventEpoch = 0
  private restoreGeneration = 0
  /**
   * The transcript window this session was opened as; null on a host that
   * serves whole messages. While set, transcript content comes only from it.
   */
  private window: TranscriptWindowSync | null = null
  private readonly foldRequests = new Map<string, Promise<void>>()
  /** Projects whose host answered that it serves no transcript windows. */
  private readonly windowUnsupported = new Set<string>()
  /** The page request in flight; a request for another placement runs after it. */
  private windowRequest: { key: string; promise: Promise<WindowPage> } | null = null
  /** Patches received while a page read is in flight, replayed onto its result past its cursor. */
  private pagePatches: PagePatch[] | null = null
  /** false: idle; true: a resync runs; 'again': a patch went stale while it ran. */
  private resyncing: boolean | 'again' = false
  /** Window rows after `hydrated`, per materialized window: a live batch must not re-create unchanged rows. */
  private windowRows: { source: ChatMessage[]; rows: ChatMessage[] } | null = null
  /**
   * Sends the host never took, kept to replay exactly as they went out. In
   * memory like the desktop's: a failed bubble is not cached, so it and its
   * replay disappear together.
   */
  readonly inputRequestSends = new InputRequestSends()
  private readonly failedSends = new Map<string, SendMessageCommand>()
  /** `create_session` is in flight: a staged turn reads "creating" rather than "sending". */
  private creating = false
  get isCreatingSession() { return this.creating }
  private restoreQueue: Promise<void> = Promise.resolve()
  /** Request ids the phone already answered, so a replayed `ask_user_question` cannot reopen the sheet. */
  private resolvedQuestionIds = new Set<string>()
  private resolvedPermissionIds = new Set<string>()
  private botHomeClients = new Map<string, MobileBotHomeClient>()
  private botHomePollTimer: ReturnType<typeof setInterval> | null = null
  private botHomeSyncInFlight = false
  private botHomeHydratedBots = new Set<string>()
  readonly widgetComposers: WidgetComposerClient

  constructor(
    private readonly client: RelayClient,
    private readonly onPaint: (session: SessionState, hydrate: boolean) => void,
    private readonly hooks: ChatRuntimeHooks = {},
  ) {
    this.widgetComposers = new WidgetComposerClient(client, () => ({ projectPath: this.projectPath, sessionId: this.sessionId, environmentId: this.sourceEnvironmentId }),
      result => this.hooks.onComposerResult?.(result))
  }

  private sessionRef() { return runtimeSessionRef(this.client, this.sessionId, this.sourceEnvironmentId) }
  /** Whether the host running this session serves `method`; a node serves a subset of the desktop's. */
  serves(method: string): Promise<boolean> { return environmentServes(this.client, this.sessionRef().environmentId, method) }
  private read<T>(method: string, payload: Record<string, unknown> = {}): Promise<T> {
    return readRuntimeSession<T>(this.client, this.sessionRef(), method, payload)
  }
  private control<T>(method: string, payload: Record<string, unknown> = {}): Promise<T> {
    return this.client.controlledRpc<T>(this.sessionRef(), method, payload)
  }
  private command(method: string, payload: Record<string, unknown> = {}): void {
    void this.control(method, payload).catch(error => this.hooks.onCommandError?.(error instanceof Error ? error.message : String(error)))
  }

  private botHomeClientFor(environmentId = this.sourceEnvironmentId ?? 'local'): MobileBotHomeClient {
    let client = this.botHomeClients.get(environmentId)
    if (!client) {
      client = new MobileBotHomeClient(this.client, environmentId)
      this.botHomeClients.set(environmentId, client)
    }
    return client
  }

  private stopBotHomePolling(): void {
    if (this.botHomePollTimer) {
      clearInterval(this.botHomePollTimer)
      this.botHomePollTimer = null
    }
  }

  private projectBotHomeState(botId: string, environmentId: string, isInitialHydration = false): void {
    const state = this.botHomeClientFor(environmentId).stateFor(botId)
    const prevIds = new Set(this.session.messages.map((m) => m.id))
    const liveRevealIds = markLiveRevealingEntries(
      prevIds,
      state.entries,
      isInitialHydration || !this.botHomeHydratedBots.has(botId),
    )
    this.botHomeHydratedBots.add(botId)
    const suggestionsById = new Map<string, BotHomeSuggestionRecord>(
      state.suggestions.map((s) => [s.suggestionId, s]),
    )
    const messages: ChatMessage[] = state.entries.map((entry) =>
      projectBotHomeEntryToChatMessage(entry, {
        providerId: String(this.provider),
        suggestionsById,
        liveReveal: liveRevealIds.has(entry.entryId),
      }),
    )
    const { pendingPermissions, pendingPlanApproval, pendingQuestion } = projectBotHomeInteractions(
      state.pendingInteractions,
      'Bot',
    )

    const hasStreaming = state.entries.some((e) => e.status === 'streaming')
    const hasActiveTask = state.tasks.some((t) => t.status === 'open' || t.status === 'running')
    this.session = {
      ...this.session,
      messages,
      pendingPermissions,
      pendingPlanApproval,
      pendingQuestion,
      status: hasStreaming ? 'streaming' : 'idle',
      awaitingAssistantReply: hasActiveTask && !hasStreaming,
    }
    this.dirty = true
    this.flush()
  }

  async launchBotHomeSuggestion(suggestionId: string, explicitBotId?: string): Promise<void> {
    const botId = explicitBotId || (isBotHomeId(this.sessionId) ? this.sessionId.slice('bot-home:'.length) : '')
    if (!botId) throw new Error('No active Bot Home session')
    const envId = this.sourceEnvironmentId ?? this.client.environmentId ?? 'local'
    const homeClient = this.botHomeClientFor(envId)
    await homeClient.launchSuggestion(botId, suggestionId)
    await homeClient.catchUp(botId).catch(() => {})
    if (this.sessionId === `bot-home:${botId}`) {
      this.projectBotHomeState(botId, envId, false)
    }
  }

  async syncBotHome(): Promise<void> {
    if (!isBotHomeId(this.sessionId) || this.botHomeSyncInFlight) return
    const botId = this.sessionId.slice('bot-home:'.length)
    const envId = this.sourceEnvironmentId ?? 'local'
    this.botHomeSyncInFlight = true
    try {
      const homeClient = this.botHomeClientFor(envId)
      const state = homeClient.stateFor(botId)
      if (state.lastChangeSeq === 0 && state.entries.length === 0) {
        await homeClient.openAndLoad(botId)
      } else {
        await homeClient.catchUp(botId)
      }
      if (this.sessionId !== `bot-home:${botId}`) return
      this.projectBotHomeState(botId, envId)
      const latestPos = homeClient.stateFor(botId).entries.at(-1)?.position ?? 0
      if (latestPos > homeClient.stateFor(botId).readPosition) {
        await homeClient.markRead(botId, latestPos).catch(() => {})
      }
    } finally {
      this.botHomeSyncInFlight = false
    }
  }

  private startBotHomePolling(): void {
    this.stopBotHomePolling()
    this.botHomePollTimer = setInterval(() => {
      void this.syncBotHome().catch(() => {})
    }, 1500)
  }

  async open(projectPath: string, sessionId: string, prepared?: RestoredSession | RestoredWindowSession, signal?: AbortSignal): Promise<void> {
    if (isBotHomeId(sessionId)) {
      const botId = sessionId.slice('bot-home:'.length)
      const sameSession = this.projectPath === projectPath && this.sessionId === sessionId
      this.projectPath = projectPath
      this.sessionId = sessionId
      const envId = this.sourceEnvironmentId ?? this.client.environmentId ?? 'local'
      const homeClient = this.botHomeClientFor(envId)
      if (!sameSession || homeClient.stateFor(botId).lastChangeSeq === 0) {
        this.botHomeHydratedBots.delete(botId)
        const loaded = await homeClient.openAndLoad(botId)
        this.sourceEnvironmentId = loaded.open?.home.environmentId ?? envId
      } else {
        this.sourceEnvironmentId = envId
        await homeClient.catchUp(botId)
      }
      if (signal?.aborted) {
        const error = new Error('aborted')
        error.name = 'AbortError'
        throw error
      }
      this.projectBotHomeState(botId, envId, true)
      const latestPos = homeClient.stateFor(botId).entries.at(-1)?.position ?? 0
      if (latestPos > homeClient.stateFor(botId).readPosition) {
        await homeClient.markRead(botId, latestPos).catch(() => {})
      }
      this.startBotHomePolling()
      return
    }
    this.stopBotHomePolling()
    const releaseCover = holdTranscriptCover()
    try {
    this.enqueueTranscript()
    const sameSession = this.projectPath === projectPath && this.sessionId === sessionId
    const retained = sameSession && !prepared ? this.window : null
    if (!sameSession) this.widgetComposers.releaseAll()
    this.projectPath = projectPath
    this.sessionId = sessionId
    if (!retained) {
      this.realtimeVoice = undefined
      this.appContexts.restore(undefined)
      this.continuedFrom = null
      this.continuedIn = null
    }
    this.resolvedQuestionIds.clear()
    this.resolvedPermissionIds.clear()
    this.attachmentBytes.clear()
    this.historyRequest = null
    this.windowRequest = null
    this.window = retained
    this.navigationIndex = null
    this.navigationRequest = null
    const generation = ++this.restoreGeneration
    const restore = this.restoreQueue.then(async () => {
      if (generation !== this.restoreGeneration || signal?.aborted) return
      const windowed = !prepared && this.windowEnabled(projectPath)
      const readStarted = performance.now()
      const cachedWindow = retained ? { schema: TRANSCRIPT_WINDOW_SCHEMA, window: retained.current, provider: this.provider,
        navigationAvailable: this.navigationAvailable, mcpAppContexts: this.appContexts.snapshot() }
        : windowed ? this.readWindow(projectPath, sessionId) : null
      const cached = cachedWindow ? null : this.readTranscript(projectPath, sessionId)
      const cacheReadMs = performance.now() - readStarted
      networkLedger.mark('open-session')
      const cachedMessages = retained ? [] : cachedWindow ? new TranscriptWindowSync(cachedWindow.window).messages() : cached?.messages ?? []
      let painted = retained !== null
      if (cachedMessages.length) {
        const source = cachedWindow ?? cached!
        this.appContexts.restore(source.mcpAppContexts)
        this.session = { ...createDefaultChatCoreSession(), messages: this.hydrated(cachedMessages) }
        this.hasMoreHistory = cachedWindow ? cachedWindow.window.older !== null : cached!.hasMore
        this.historyCursor = cached?.cursor ?? null
        if (source.provider) this.provider = source.provider
        this.dirty = true
        this.flush(true)
        painted = true
        this.hooks.onCachedHydrate?.()
        networkLedger.checkpoint('cached-hydrate')
      }
      let restored: RestoredSession | RestoredWindowSession
      if (prepared) restored = prepared
      else if (windowed) {
        try {
          restored = await restoreWindowSession(this.client, projectPath, sessionId, cachedWindow, {
            viewport: this.hooks.transcriptWindow?.viewport(), signal,
            onWindow: (preview) => {
              if (generation !== this.restoreGeneration || signal?.aborted) return
              this.paintWindow(preview, !painted)
              painted = true
              releaseCover()
            },
          })
        } catch (error) {
          if (!(error instanceof TranscriptWindowUnsupportedError)) throw error
          this.windowUnsupported.add(projectPath)
          restored = await restoreSession(this.client, projectPath, sessionId, this.readTranscript(projectPath, sessionId), signal)
        }
      } else restored = await restoreSession(this.client, projectPath, sessionId, cached, signal)
      if (generation !== this.restoreGeneration || signal?.aborted) return
      // Keep fold pages, local sends, and row identities from the early paint.
      // A user can already have expanded a fold or sent while subscribe ran.
      if ('window' in restored) this.window ??= new TranscriptWindowSync(restored.window)
      else this.window = null
      this.sourceEnvironmentId = restored.snapshot.sourceEnvironmentId ?? null
      this.realtimeVoice = restored.snapshot.realtimeVoice
      this.restoreMetrics = { ...restored.metrics, cacheReadMs }
      this.appContexts.restore(restored.snapshot.mcpAppContexts)
      this.navigationAvailable = restored.navigationAvailable === true
      this.hasMoreHistory = 'window' in restored ? this.window!.hasOlder : restored.hasMore
      this.historyCursor = 'window' in restored ? null : restored.cursor
      let session = { ...createDefaultChatCoreSession(), ...restored.state } as SessionState
      session.messages = 'window' in restored ? this.reconcileWindow(painted ? this.session.messages : []) : [...restored.messages]
      if (restored.provider) session.sessionProvider = restored.provider as SessionState['sessionProvider']
      if (restored.snapshot.permissionMode) {
        session.permissionMode = restored.snapshot.permissionMode as SessionState['permissionMode']
      }
      session.ultracode = restored.snapshot.ultracode ?? false
      session.claudeFastMode = restored.snapshot.claudeFastMode
      // The harness reports the goal only when it changes; restore is the one
      // place a phone that missed that event learns it.
      session.sessionGoal = restored.snapshot.goal ?? null
      if (restored.snapshot.status === 'streaming' || restored.snapshot.status === 'idle') {
        session.status = restored.snapshot.status
      }
      // Usage only rides on the next turn's events, so a session opened cold would
      // paint an empty ring until the user sends something.
      session.contextTokens = restored.snapshot.contextTokens ?? 0
      session.totalCostUsd = restored.snapshot.totalCostUsd ?? 0
      this.sandboxInfo = restored.snapshot.sandboxInfo ?? null
      this.worktree = {
        isWorktree: restored.snapshot.isWorktree ?? false,
        worktreePath: restored.snapshot.worktreePath ?? null,
        gitBranch: restored.snapshot.gitBranch ?? null,
      }
      const continuation = readContinuationIds(restored.state)
      this.continuedFrom = continuation.continuedFrom
      this.continuedIn = continuation.continuedIn
      const liveMessages = restored.snapshot.inProgressMessages ?? []
      const liveIds = new Set(liveMessages.map((message) => message.id))
      session.messages = [...session.messages.filter((message) => !liveIds.has(message.id)), ...liveMessages]
      session.messages = this.hydrated(session.messages)
      // Usage events predating the snapshot are intentionally deduplicated.
      // Restore the denominator from persisted usage before releasing live data.
      for (let i = session.messages.length - 1; i >= 0; i--) {
        const metadata = session.messages[i]?.metadata
        const window = metadata?.codex?.usage?.contextWindow
          || Math.max(0, ...Object.values(metadata?.modelUsage ?? {}).map((usage) => usage.contextWindow ?? 0))
        if (window > 0) { if (!session.contextWindow) session.contextWindow = window; break }
      }
      // Seeded before the replay below: the host persists a voice utterance before it
      // broadcasts it, so a buffered event is a duplicate of something already here
      // and the reducer needs the baseline present to recognise it as one.
      this.restoreVoiceTimeline(session, restored.snapshot)
      const restoreEvents = [
        ...(restored.snapshot.pendingInteractions ?? []),
        ...restored.liveBatches.flat() as AgentEvent[],
      ]
      for (const event of restoreEvents) {
        if (event.environmentId && event.environmentId !== this.sourceEnvironmentId) continue
        if (event.sessionId && event.sessionId !== this.sessionId) continue
        if (this.handleSideEvent(event)) continue
        if (event.type === 'transcript_window') { this.applyWindowPatch(event); continue }
        this.captureRuntimeFacts(event, session.messages)
        if (!this.shouldApplyEvent(event)) continue
        session = this.reduce(session, event)
      }
      if (this.window) session.messages = this.reconcileWindow(session.messages)
      this.session = session
      this.eventEpoch = restored.epoch
      if (restored.provider) this.provider = restored.provider
      this.dirty = true
      this.flush(!painted)
      this.enqueueTranscript(true)
      networkLedger.checkpoint('restore-ready')
    })
    this.restoreQueue = restore.catch(() => {})
    await restore
    if (signal?.aborted) {
      const error = new Error('aborted')
      error.name = 'AbortError'
      throw error
    }
    } finally {
      releaseCover()
    }
  }

  /** The host window is on the document. The cover drops before the lease and the subscription. */
  private paintWindow(preview: WindowRestorePreview, hydrate: boolean): void {
    this.sourceEnvironmentId = preview.snapshot.sourceEnvironmentId ?? null
    this.realtimeVoice = preview.snapshot.realtimeVoice
    if (this.window) this.window.replace(preview.window)
    else this.window = new TranscriptWindowSync(preview.window)
    const session = { ...createDefaultChatCoreSession(), ...preview.state } as SessionState
    this.restoreVoiceTimeline(session, preview.snapshot)
    this.appContexts.restore(preview.snapshot.mcpAppContexts)
    session.messages = this.reconcileWindow(this.session.messages)
    if (preview.provider) {
      session.sessionProvider = preview.provider as SessionState['sessionProvider']
      this.provider = preview.provider
    }
    this.navigationAvailable = preview.navigationAvailable
    this.hasMoreHistory = this.window.hasOlder
    this.session = session
    this.dirty = true
    this.flush(hydrate)
    this.hooks.onCachedHydrate?.()
  }

  private restoreVoiceTimeline(session: SessionState, snapshot: RestoredSession['snapshot']): void {
    session.realtimeSegments = snapshot.realtimeSegments ?? []
    session.realtimeThreadMessages = withCodexContents(snapshot.realtimeThreadMessages ?? [])
    session.realtimeHasTimeline = snapshot.realtimeHasTimeline ?? session.realtimeSegments.length > 0
    session.realtimeSessionId = snapshot.activeRealtimeSessionId ?? null
  }

  /** Messages entering from the host or the cache: legacy Codex rows read as content, App context restored. */
  private hydrated(messages: ChatMessage[]): ChatMessage[] {
    return this.appContexts.reconcile(withCodexContents(messages))
  }

  /** Transcript content arrives as a fragment window: older content, partial replies and copies go through it. */
  get windowMode(): boolean {
    return this.window !== null
  }

  /** A history jump left the window short of the live tail. */
  get hasNewerHistory(): boolean {
    return this.window?.detached ?? false
  }

  /**
   * Page the transcript window: `older` / `newer` extend it from its edge,
   * `latest` returns to the live tail, `around` jumps to a message. Rows come
   * back with the window's order; a partial reply that grew is among them.
   */
  loadWindowPage(placement: 'older' | 'newer' | 'latest' | { around: string }): Promise<WindowPage> {
    const sync = this.window
    if (!sync) return Promise.reject(new Error('Transcript window unavailable'))
    const key = typeof placement === 'object' ? `around:${placement.around}` : placement
    const inFlight = this.windowRequest
    if (inFlight?.key === key) return inFlight.promise
    const generation = this.restoreGeneration
    const around = typeof placement === 'object' ? placement.around : null
    const request = (async (): Promise<WindowPage> => {
      await inFlight?.promise.catch(() => {})
      if (generation !== this.restoreGeneration || this.window !== sync) throw new Error('Session changed')
      // The edge is read once the earlier request joined its page.
      const edge = placement === 'older' ? sync.current.older : placement === 'newer' ? sync.current.newer : null
      if ((placement === 'older' || placement === 'newer') && !edge) return this.windowPage([], false)
      const viewport = this.hooks.transcriptWindow?.viewport()
      const patches: PagePatch[] = []
      this.pagePatches = patches
      const result = await this.read<TranscriptWindowResult>(TRANSCRIPT_WINDOW_METHOD, {
        ...(edge ? { anchor: edge, direction: placement === 'older' ? 'before' : 'after' } : {}),
        ...(around ? { anchor: { messageId: around }, direction: 'around' } : {}),
        ...(viewport ? { viewport } : {}),
        includeState: false,
        ...PHONE_WINDOW_FLAGS,
      }).finally(() => { if (this.pagePatches === patches) this.pagePatches = null })
      if (generation !== this.restoreGeneration || this.window !== sync) throw new Error('Session changed')
      if (result.schema !== TRANSCRIPT_WINDOW_SCHEMA) throw new Error('Transcript window format changed')
      const before = new Map(this.session.messages.map((message) => [message.id, message]))
      if (sync.applyResult(result, edge ? placement as 'older' | 'newer' : 'replace').length) throw new Error('History is unavailable')
      // The page reflects the session at its cursor; patches past it, applied before the page arrived, apply again on top.
      const later = patches.filter(({ seq }) => seq !== undefined && seq > result.cursor.version)
      if (later.some(({ patch }) => !sync.applyPatch(patch))) this.resync()
      this.session = { ...this.session, messages: this.reconcileWindow(this.session.messages) }
      this.hasMoreHistory = sync.hasOlder
      this.enqueueTranscript(true)
      const replace = !edge
      return this.windowPage(replace ? this.session.messages : this.session.messages.filter((message) => before.get(message.id) !== message), replace)
    })()
    const entry = { key, promise: request }
    this.windowRequest = entry
    void request.finally(() => { if (this.windowRequest === entry) this.windowRequest = null }).catch(() => {})
    return request
  }

  /** The window's rows, then the phone's own unsent rows; the reducer's edits to window rows are dropped. */
  private reconcileWindow(current: ChatMessage[]): ChatMessage[] {
    const sync = this.window!
    const source = sync.messages()
    if (this.windowRows?.source !== source) this.windowRows = { source, rows: this.hydrated(source) }
    return sync.reconcile(current, this.windowRows.rows)
  }

  private windowPage(messages: ChatMessage[], replace: boolean): WindowPage {
    return {
      messages, messageOrder: this.session.messages.map((message) => message.id), replace,
      hasMoreHistory: this.hasMoreHistory, hasNewerHistory: this.hasNewerHistory,
    }
  }

  /**
   * The next page behind a fold the window holds, joined into its message.
   * The changed row reaches the chat view with the next paint. A fold that
   * changed on the host reads the window again.
   */
  loadFold(messageId: string, key: string): Promise<void> {
    const sync = this.window
    if (!sync) return Promise.reject(new Error('Transcript window unavailable'))
    const request = sync.foldRequest(messageId, key)
    if (!request) return Promise.reject(new Error('History changed'))
    const id = JSON.stringify([this.pairingId(), this.sourceEnvironmentId, this.sessionId, messageId, key, request.revision, request.after ?? null])
    const inFlight = this.foldRequests.get(id)
    if (inFlight) return inFlight
    const generation = this.restoreGeneration
    const viewport = this.hooks.transcriptWindow?.viewport()
    const read = (async () => {
      const cache = foldPages.get(this.client) ?? { pages: new Map<string, { page: TranscriptFoldResult; bytes: number }>(), bytes: 0 }
      foldPages.set(this.client, cache)
      const cached = cache.pages.get(id)
      const page = cached?.page ?? await this.read<TranscriptFoldResult>(TRANSCRIPT_FOLD_METHOD, {
        messageId, fold: key, revision: request.revision,
        ...(request.after ? { after: request.after } : {}),
        ...(viewport ? { viewport } : {}),
      }).catch((error: unknown) => {
        if ((error as { code?: string }).code === 'failed_precondition' || (error as { code?: string }).code === 'not_found') this.resync()
        throw error
      })
      if (generation !== this.restoreGeneration || this.window !== sync) throw new Error('Session changed')
      if (!sync.applyFoldPage(page, request.after)) { this.resync(); throw new Error('History changed') }
      if (cached) {
        cache.pages.delete(id)
        cache.pages.set(id, cached)
      } else {
        const bytes = utf8Length(JSON.stringify(page))
        if (bytes <= WINDOW_CACHE_BYTES && !cache.pages.has(id)) {
          cache.pages.set(id, { page, bytes })
          cache.bytes += bytes
          while (cache.bytes > WINDOW_CACHE_BYTES) {
            const [oldest, entry] = cache.pages.entries().next().value!
            cache.pages.delete(oldest)
            cache.bytes -= entry.bytes
          }
        }
      }
      this.session = { ...this.session, messages: this.reconcileWindow(this.session.messages) }
      this.dirty = true
      this.flush()
    })().finally(() => this.foldRequests.delete(id))
    this.foldRequests.set(id, read)
    return read
  }

  /** The whole stored message behind a partial row, for copy and export. */
  async loadFullMessage(messageId: string): Promise<ChatMessage> {
    const loaded = await this.read<SessionLoadResult>('session.load', { anchorId: messageId, direction: 'around', limit: 1, includeState: false })
    const message = loaded.messages.find((row) => row.id === messageId)
    if (!message) throw new Error('Message is no longer available')
    return withCodexContents([message])[0]
  }

  private applyWindowPatch({ patch, seq }: Extract<AgentEvent, { type: 'transcript_window' }>): void {
    const sync = this.window
    if (!sync) return
    this.pagePatches?.push({ seq, patch })
    const applied = sync.applyPatch(patch)
    this.hasMoreHistory = sync.hasOlder
    this.dirty = true
    this.transcriptDirty = true
    if (!applied) this.resync()
  }

  /** The window lost track of a patch's base: read it again, reusing the bodies it holds, once this batch is done. */
  private resync(): void {
    if (this.resyncing) { this.resyncing = 'again'; return }
    this.resyncing = true
    const run = () => {
      void this.reopen().catch(() => {}).finally(() => {
        // A patch that went stale during this read needs one more: bounded, since a read brings the window current.
        if (this.resyncing === 'again') { this.resyncing = true; run() } else this.resyncing = false
      })
    }
    queueMicrotask(run)
  }

  /** Fetch one page without replacing live messages received during the request. */
  loadEarlier(): Promise<ChatMessage[]> {
    if (this.window) return this.loadWindowPage('older').then((page) => page.messages)
    if (this.historyRequest) return this.historyRequest
    if (!this.hasMoreHistory || this.historyCursor == null) return Promise.resolve([])
    const generation = this.restoreGeneration
    const cursor = this.historyCursor
    const request = (async () => {
      const loaded = await this.read<SessionLoadResult>('session.load', { before: cursor, limit: 24, includeState: false })
      const page = { messages: loaded.messages, hasMore: loaded.before != null, cursor: loaded.before }
      if (generation !== this.restoreGeneration) return []
      const ids = new Set(this.session.messages.map(message => message.id))
      const older = (page.messages ?? []).filter(message => !ids.has(message.id))
      this.session = { ...this.session, messages: this.navigationIndex
        ? mergeIndexedHistory(this.navigationIndex, older, this.session.messages) : [...older, ...this.session.messages] }
      this.session = { ...this.session, messages: this.hydrated(this.session.messages) }
      this.historyCursor = page.cursor ?? null
      this.hasMoreHistory = Boolean(page.hasMore && this.historyCursor != null && this.historyCursor !== cursor)
      this.enqueueTranscript(true)
      return this.hydrated(older)
    })()
    this.historyRequest = request
    void request.finally(() => { if (this.historyRequest === request) this.historyRequest = null }).catch(() => {})
    return request
  }

  loadNavigationIndex(): Promise<SessionHistoryIndex> {
    if (this.navigationRequest) return this.navigationRequest
    if (this.navigationIndex) return Promise.resolve(extendHistoryIndex(this.navigationIndex, this.session.messages))
    const generation = this.restoreGeneration
    const request = (async () => {
      const result = await this.read<SessionHistoryIndex>('session.historyIndex')
      if (generation !== this.restoreGeneration) throw new Error('Session changed')
      if (!Array.isArray(result.messageIds) || !Array.isArray(result.entries) || !Array.isArray(result.compacts)) throw new Error('Navigation index unavailable')
      this.navigationIndex = extendHistoryIndex(result, this.session.messages)
      return this.navigationIndex
    })()
    this.navigationRequest = request
    void request.finally(() => { if (this.navigationRequest === request) this.navigationRequest = null }).catch(() => {})
    return request
  }

  async loadHistoryWindow(anchorId: string, direction: 'around' | 'before' | 'after'): Promise<{ messages: ChatMessage[] } | WindowPage> {
    if (this.window) return this.loadWindowPage(direction === 'around' ? { around: anchorId } : direction === 'before' ? 'older' : 'newer')
    const generation = this.restoreGeneration
    const index = await this.loadNavigationIndex()
    if (generation !== this.restoreGeneration) throw new Error('Session changed')
    const result = await this.read<SessionLoadResult>('session.load', { anchorId, direction, limit: 8, includeState: false })
    if (generation !== this.restoreGeneration) throw new Error('Session changed')
    if (!Array.isArray(result.messages)) throw new Error('History is unavailable')
    this.session = { ...this.session, messages: mergeIndexedHistory(index, result.messages, this.session.messages) }
    this.session = { ...this.session, messages: this.hydrated(this.session.messages) }
    return { messages: this.hydrated(result.messages) }
  }

  async subscribeDetail(detailRef: string, subscriptionId: string): Promise<Record<string, unknown>> {
    const session = this.sessionRef()
    const projectPath = this.projectPath
    const startedAt = Date.now()
    logDetail('subscribe', { ref: detailRef, subscriptionId })
    try {
      const update = await this.client.subscribeDetail({ sessionId: session.sessionId, detailRef, subscriptionId }, value => {
        this.hooks.onDetail?.({ type: 'remote_detail', ...value, ...session, projectPath })
      }, { environmentId: session.environmentId })
      logDetail('snapshot', { ref: detailRef, subscriptionId, ms: Date.now() - startedAt, revision: update.revision, chars: update.text.length, paged: Boolean(update.body), hasResult: update.text.includes('"result":') })
      return { ...update }
    } catch (error) {
      logDetail('failed', { ref: detailRef, subscriptionId, ms: Date.now() - startedAt, error: error instanceof Error ? error.message : String(error) })
      throw error
    }
  }

  async unsubscribeDetail(subscriptionId: string): Promise<void> {
    logDetail('unsubscribe', { subscriptionId })
    const session = this.sessionRef()
    await this.client.unsubscribeDetail({ sessionId: session.sessionId, subscriptionId }, { environmentId: session.environmentId })
  }

  reopen(): Promise<void> {
    if (!this.projectPath || !this.sessionId) return Promise.resolve()
    void this.widgetComposers.recover()
    return this.open(this.projectPath, this.sessionId)
  }

  async create(projectPath: string, opts: CreateSessionOptions = {}, signal?: AbortSignal): Promise<string> {
    const sessionId = opts.sessionId ?? randomId()
    if (opts.provider) this.provider = opts.provider
    this.projectPath = projectPath
    this.sessionId = sessionId
    this.sourceEnvironmentId = null
    this.realtimeVoice = undefined
    this.creating = true
    try {
      const id = await this.createOnHost(projectPath, sessionId, opts, signal)
      this.creating = false
      // A staged turn moves from "creating" to "sending" here.
      this.dirty = true
      this.flush()
      return id
    } catch (error) {
      this.creating = false
      // The staged bubble belongs to a session that never came to be; a blank id
      // keeps `dispose()` from caching it as that session's transcript.
      this.sessionId = ''
      throw error
    }
  }

  private async createOnHost(projectPath: string, sessionId: string, opts: CreateSessionOptions, signal?: AbortSignal): Promise<string> {
    if (signal?.aborted) {
      const error = new Error('aborted')
      error.name = 'AbortError'
      throw error
    }
    const project = await this.client.resolveProject(projectPath)
    const res = await this.client.rpc<{ sessionId: string }>('session.create', createSessionPayload(project, sessionId, opts), { environmentId: project.environmentId, signal })
    const id = res.sessionId
    this.sessionId = id
    this.sourceEnvironmentId = project.environmentId
    const restored = await restoreSession(this.client, projectPath, id)
    this.sourceEnvironmentId = restored.snapshot.sourceEnvironmentId ?? project.environmentId
    this.worktree = { isWorktree: restored.snapshot.isWorktree ?? false, worktreePath: restored.snapshot.worktreePath ?? null, gitBranch: restored.snapshot.gitBranch ?? null }
    const continuation = readContinuationIds(restored.state)
    this.continuedFrom = continuation.continuedFrom ?? opts.continuesFrom ?? null
    this.continuedIn = continuation.continuedIn
    this.sandboxInfo = restored.snapshot.sandboxInfo ?? null
    this.realtimeVoice = restored.snapshot.realtimeVoice
    // The host reports a mode only when it changes, so the snapshot is the one place
    // a fresh runtime (still on the reducer's 'default') learns the mode it created with.
    if (restored.snapshot.permissionMode) {
      this.session = { ...this.session, permissionMode: restored.snapshot.permissionMode as SessionState['permissionMode'] }
    }
    this.eventEpoch = restored.epoch
    for (const batch of restored.liveBatches) this.ingest(batch as AgentEvent[], restored.epoch)
    return id
  }

  /**
   * The original bytes behind a `preview` thumbnail in the transcript, as a
   * data URI for the viewer. Ordinary sessions reuse the first transfer.
   */
  async loadAttachment(messageId: string, ref: { attachmentId?: string; name: string }): Promise<string> {
    const attachment = await this.originalAttachment(messageId, ref)
    return `data:${attachment.mimeType};base64,${attachment.base64}`
  }

  /**
   * A queued message's attachments with full bytes, for putting it back in the
   * composer. Another client's queued message arrives with thumbnails only, and
   * resending those would send the thumbnail as the picture.
   */
  originalAttachments(message: ChatMessage): Promise<ImageAttachment[]> {
    return Promise.all((message.attachments ?? []).map((attachment) => attachment.preview
      ? this.originalAttachment(message.id, { name: attachment.name, ...(attachment.id ? { attachmentId: attachment.id } : {}) })
      : attachment))
  }

  /** Recheck Home grants on each open, even for previously fetched attachments. */
  async originalAttachment(messageId: string, ref: { attachmentId?: string; name: string }): Promise<ImageAttachment> {
    const home = isBotHomeId(this.sessionId)
    const key = JSON.stringify([this.sourceEnvironmentId, this.sessionId, messageId, ref.attachmentId ?? ref.name])
    const cached = !home && this.attachmentBytes.get(key)
    if (cached) return cached
    const result = home
      ? await this.client.rpc('bot.home.attachment', {
          botId: this.sessionId.slice('bot-home:'.length), messageId, attachmentId: ref.attachmentId,
        }, { environmentId: this.sourceEnvironmentId ?? this.client.environmentId ?? 'local' }) as { attachment?: ImageAttachment }
      : await this.read<{ attachment?: ImageAttachment }>('session.attachment', { messageId, ...ref })
    if (!result.attachment?.base64) throw new Error('attachment unavailable')
    if (!home) this.attachmentBytes.set(key, result.attachment)
    return result.attachment
  }
  private readonly attachmentBytes = new Map<string, ImageAttachment>()

  async loadSystemInfo(provider: string = String(this.provider), acpAgentId: string | null = this.session.acpAgentId ?? null): Promise<SystemInfo> {
    if (!this.projectPath) return {}
    const info = await requestHarnessResource(this.client, 'get_system_info', this.projectPath, provider, false, acpAgentId) as SystemInfo

    this.provider = provider
    this.permissionModes = info.permissionModes ?? info.permissionPresets ?? []
    this.models = info.models ?? []
    if (info.defaults?.permissionMode && !this.session.permissionMode) {
      this.session.permissionMode = info.defaults.permissionMode as SessionState['permissionMode']
    }
    return info
  }

  ingest(events: unknown[], epoch: number = this.eventEpoch): void {
    if (epoch !== this.eventEpoch) return
    const streaming = this.session.status === 'streaming'
    for (const ev of events) this.apply(ev as AgentEvent)
    if (this.window && this.dirty) this.session = { ...this.session, messages: this.reconcileWindow(this.session.messages) }
    this.schedule()
    if (streaming && this.session.status !== 'streaming') this.enqueueTranscript()
  }

  get epoch(): number {
    return this.eventEpoch
  }

  /** The app is leaving the foreground. Idle may never run. */
  background(): void {
    this.enqueueTranscript()
    flushTranscriptWrites()
  }

  dispose(): void {
    this.stopBotHomePolling()
    this.widgetComposers.dispose()
    this.inputRequestSends.clear()
    this.enqueueTranscript()
    this.restoreGeneration += 1
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.dirty = false
  }

  private pairingId(): string | null {
    return this.hooks.pairingId?.() ?? null
  }

  private readTranscript(projectPath: string, sessionId: string): CachedTranscript | null {
    const pairingId = this.pairingId()
    if (!pairingId || !this.hooks.transcripts) return null
    return this.hooks.transcripts.get(pairingId, projectPath, sessionId)
  }

  private readWindow(projectPath: string, sessionId: string) {
    const pairingId = this.pairingId()
    if (!pairingId || !this.hooks.transcripts?.getWindow) return null
    const key = JSON.stringify([pairingId, this.hooks.cacheEnvironmentId, projectPath, sessionId])
    const recent = recentWindows.get(this.client)
    const hit = recent?.get(key)
    if (hit) {
      recent!.delete(key)
      recent!.set(key, hit)
      return hit
    }
    return this.hooks.transcripts.getWindow(pairingId, projectPath, sessionId)
  }

  private windowEnabled(projectPath: string): boolean {
    return this.hooks.transcriptWindow !== undefined && !this.windowUnsupported.has(projectPath)
  }

  /** Capture the open window and replace any write already queued for this session. */
  private enqueueTranscript(force = false): void {
    if (force) this.transcriptDirty = true
    if (!this.transcriptDirty) return
    const pairingId = this.pairingId()
    if (!pairingId || !this.hooks.transcripts || !this.projectPath || !this.sessionId) return
    const projectPath = this.projectPath
    const sessionId = this.sessionId
    const key = JSON.stringify([pairingId, this.hooks.cacheEnvironmentId, projectPath, sessionId])
    if (this.window) {
      if (!this.window.current.messages.length || !this.hooks.transcripts.putWindow) return
      // The state is immutable; trimming measures bodies, so it runs in the deferred write.
      const state = this.window.current
      const facts = {
        provider: String(this.provider),
        navigationAvailable: this.navigationAvailable,
        ...(this.appContexts.snapshot() ? { mcpAppContexts: this.appContexts.snapshot() } : {}),
      }
      this.transcriptDirty = false
      const snapshot = { schema: TRANSCRIPT_WINDOW_SCHEMA, window: state, ...facts }
      let recent = recentWindows.get(this.client)
      if (!recent) recentWindows.set(this.client, recent = new Map())
      recent.delete(key)
      recent.set(key, snapshot)
      if (recent.size > MAX_RECENT_WINDOWS) recent.delete(recent.keys().next().value!)
      enqueueTranscriptWrite(`${key}\0window`, () => {
        const trimmed = { ...snapshot, window: cacheableWindow(state) }
        if (recent.get(key) === snapshot) recent.set(key, trimmed)
        this.hooks.transcripts?.putWindow?.(pairingId, projectPath, sessionId, trimmed)
      })
      return
    }
    if (this.session.messages.length === 0) return
    const transcript = {
      messages: this.session.messages.filter((message) =>
        (!message.status || message.status === 'complete') && !message.metadata?.sendFailure),
      provider: String(this.provider),
      hasMore: this.hasMoreHistory,
      cursor: this.historyCursor,
      navigationAvailable: this.navigationAvailable,
      ...(this.appContexts.snapshot() ? { mcpAppContexts: this.appContexts.snapshot() } : {}),
    }
    this.transcriptDirty = false
    enqueueTranscriptWrite(`${key}\0messages`, () => { this.hooks.transcripts?.put?.(pairingId, projectPath, sessionId, transcript) })
  }

  send(content: string, extra: SendMessageOptions = {}): void {
    const clientMessageId = extra.clientMessageId ?? newMessageId('user')
    const quotes = {
      ...(extra.userSelections?.length ? { userSelections: extra.userSelections } : {}),
      ...(extra.replyToEntryId ? { replyToEntryId: extra.replyToEntryId } : {}),
      ...(extra.quoteText ? { quoteText: extra.quoteText } : {}),
      ...(extra.replyComments?.length ? { replyComments: extra.replyComments } : {}),
    }
    const message = localUserMessage(clientMessageId, content, extra.images, extra.userMessageContent, quotes)
    if (extra.replyToEntryId) message.replyToEntryId = extra.replyToEntryId
    if (extra.quoteText) message.quoteText = extra.quoteText
    const inputRequest = extra.inputRequest && this.session.pendingPermissions.find(request => request.requestId === extra.inputRequest!.requestId)
    if (inputRequest) this.inputRequestSends.capture(clientMessageId, inputRequest)
    const cmd: SendMessageCommand = {
      ...this.sessionRef(),
      text: content,
      userMessageContent: message.content,
      ...quotes,
      ...(extra.attachments?.length ? { attachments: extra.attachments } : {}),
      ...(extra.model ? { model: extra.model } : {}),
      ...(extra.effort ? { effort: extra.effort } : {}),
      ...(extra.collaborationMode ? { collaborationMode: extra.collaborationMode } : {}),
      ...(extra.images?.length ? { images: extra.images } : {}),
      ...(extra.agent ? { agent: extra.agent } : {}),
      ...(extra.serviceTier !== undefined ? { serviceTier: extra.serviceTier } : {}),
      ...(extra.modelParams && Object.keys(extra.modelParams).length
        ? { modelParams: extra.modelParams }
        : {}),
      ...(extra.claudeFastMode !== undefined ? { claudeFastMode: extra.claudeFastMode } : {}),
      ...(extra.ultracode !== undefined ? { ultracode: extra.ultracode } : {}),
      clientMessageId,
      ...(extra.inputRequest ? { inputRequest: extra.inputRequest } : {}),
      ...(extra.priority ? { priority: extra.priority } : {}),
      ...(extra.steer ? { steer: extra.steer } : {}),
    }
    // The wire messages that report this command's output carry no name, so the
    // only chance to learn it is here, from what the user actually sent.
    const queued = extra.priority === 'next'
      ? message
      : null
    this.session = {
      ...this.session,
      ...(inputRequest ? { pendingPermissions: this.session.pendingPermissions.filter(request => request.requestId !== inputRequest.requestId) } : {}),
      _pendingSlashCommand: pendingSlashCommandFrom(content),
      // Same rule as the desktop composer: the boundary reducer drops this bubble
      // and the turn's blank reply instead of leaving "/compact" in the transcript.
      ...(!queued && isCompactSlashSend(this.provider as HarnessId, content) ? { _pendingCompactUserId: clientMessageId } : {}),
      ...(!queued && isRecapSlashSend(this.provider as HarnessId, content) ? { isRecapping: true } : {}),
      ...(queued ? { queuedMessages: [...this.session.queuedMessages, queued] } : {}),
    }
    // A live send paints its own bubble, as the desktop does: the host echoes
    // it back under the same id, which the reducer then ignores as a duplicate.
    if (!queued) this.appendLocalTurn(message)
    this.dirty = true
    this.flush()
    void this.deliver(cmd)
  }

  /**
   * Wait for the host's receipt. Without one a text send that the host refused,
   * or never saw, leaves "Sending…" spinning with nothing to act on.
   */
  private async deliver(cmd: SendMessageCommand): Promise<void> {
    const generation = this.restoreGeneration
    try {
      const { environmentId, sessionId, ultracode, claudeFastMode, ...payload } = cmd
      let result: unknown
      if (isBotHomeId(sessionId)) {
        const botId = sessionId.slice('bot-home:'.length)
        const homeClient = this.botHomeClientFor(environmentId)
        const stagedAttachments: Array<import('@superone/shared/bot-home').BotHomeAttachmentRef> = [
          ...(payload.attachments ?? []),
        ]
        if (payload.images?.length && stagedAttachments.length < payload.images.length) {
          for (let index = stagedAttachments.length; index < payload.images.length; index += 1) {
            const img = payload.images[index]!
            const staged = await homeClient.stageAttachment(botId, {
              ...(img.id ? { id: img.id } : {}),
              stagingKey: `${payload.clientMessageId}:att:${index}`,
              ...(img.name ? { name: img.name } : {}),
              mimeType: img.mimeType,
              base64: img.base64,
            })
            stagedAttachments.push(staged)
            cmd.attachments = [...stagedAttachments]
          }
        }
        const quoteText = payload.quoteText ?? (payload.replyToEntryId ? payload.userSelections?.[0] : undefined)
        const sent = await homeClient.send(botId, payload.text, {
          clientMessageId: payload.clientMessageId,
          ...(stagedAttachments.length ? { attachments: stagedAttachments } : {}),
          ...(payload.replyToEntryId ? { replyToEntryId: payload.replyToEntryId } : {}),
          ...(quoteText ? { quoteText } : {}),
          newContext: payload.text.trim() === '/new',
        })
        this.projectBotHomeState(botId, environmentId)
        void this.syncBotHome().catch(() => {})
        result = sent.deduplicated ? { duplicate: true } : sent
      } else {
        result = await this.client.controlledRpc({ environmentId, sessionId }, 'session.send', { ...payload, ...((ultracode !== undefined || claudeFastMode !== undefined) ? { options: { ultracode, claudeFastMode } } : {}) })
      }
      if (generation === this.restoreGeneration && cmd.clientMessageId) {
        this.inputRequestSends.complete(cmd.clientMessageId)
        // The host already has this id (a stale Resend): nothing new will answer it.
        const duplicate = isDuplicateSend(result)
        if (duplicate) this.session = { ...this.session, awaitingAssistantReply: false }
        if (cmd.inputRequest || duplicate) { this.dirty = true; this.flush() }
      }
    } catch (error) {
      if (generation !== this.restoreGeneration || !cmd.clientMessageId) return
      const errorText = error instanceof Error ? error.message : String(error)
      const restored = this.inputRequestSends.reject(this.session, cmd.clientMessageId, errorText, cmd.priority === 'next')
      if (restored) { this.session = { ...this.session, ...restored }; this.dirty = true; this.flush(); return }
      if (!parseInputRequestError(errorText)) this.failedSends.set(cmd.clientMessageId, cmd)
      else this.inputRequestSends.complete(cmd.clientMessageId)
      this.ingest([{
        type: 'user_message_send_failed',
        clientMessageId: cmd.clientMessageId,
        error: error instanceof Error ? error.message : String(error),
      }])
    }
  }

  /**
   * Resend a failed message exactly as it originally went out. A failure the
   * host recorded after taking the message (or one from before a restore) left
   * no command behind; the transcript row is resent under its own id instead.
   */
  async resendFailedMessage(clientMessageId: string): Promise<void> {
    const cmd = this.failedSends.get(clientMessageId) ?? await this.resendCommandFromTranscript(clientMessageId)
    if (!cmd || !this.session.messages.some((message) => message.id === clientMessageId && message.metadata?.sendFailure)) return
    this.failedSends.delete(clientMessageId)
    this.session = {
      ...this.session,
      messages: this.session.messages.map((message) =>
        message.id === clientMessageId ? withoutSendFailure(message) : message),
      ...(cmd.priority === 'next' ? {} : { awaitingAssistantReply: true }),
    }
    this.dirty = true
    this.flush()
    void this.deliver(cmd)
  }

  private async resendCommandFromTranscript(clientMessageId: string): Promise<SendMessageCommand | null> {
    const message = this.session.messages.find((item) => item.id === clientMessageId)
    const fromRow = message ? failedMessageResend(message) : null
    if (!message || !fromRow) return null
    const { images: _, content, ...resend } = fromRow
    // The transcript may hold thumbnails only; the turn needs the originals.
    const images = await this.originalAttachments(message)
    return {
      ...this.sessionRef(), ...resend, text: content, ...(images.length ? { images } : {}),
    }
  }

  /** Drop a failed message from the transcript; the caller puts it back into the composer. */
  takeFailedMessage(clientMessageId: string): ChatMessage | null {
    const message = this.session.messages.find((item) => item.id === clientMessageId)
    if (!message?.metadata?.sendFailure) return null
    this.failedSends.delete(clientMessageId)
    this.session = { ...this.session, messages: this.session.messages.filter((item) => item !== message) }
    this.dirty = true
    this.flush()
    return message
  }

  /**
   * Paint the first bubble before the host has a session to send it to. The
   * `send()` that follows `create()` reuses the id, so nothing is drawn twice.
   */
  stageTurn(
    clientMessageId: string,
    content: string,
    images?: ImageAttachment[],
    userMessageContent?: SendMessageOptions['userMessageContent'],
    quotes?: Pick<ChatMessage, 'userSelections' | 'replyComments'>,
  ): void {
    this.appendLocalTurn(localUserMessage(clientMessageId, content, images, userMessageContent, quotes))
    this.dirty = true
    this.flush()
  }

  private appendLocalTurn(message: ChatMessage): void {
    this.window?.markLocal(message.id)
    this.session = {
      ...this.session,
      ...(this.session.messages.some((item) => item.id === message.id)
        ? {}
        : { messages: [...this.session.messages, message] }),
      awaitingAssistantReply: true,
    }
  }

  /** What the transcript shows under a turn the host has not started answering. */
  get pendingTurn(): 'creating' | 'sending' | null {
    // A sent `/recap` shows the recapping line instead, as Grok's does.
    if (!this.session.awaitingAssistantReply || this.session.isRecapping) return null
    return this.creating || !this.sessionId ? 'creating' : 'sending'
  }

  async dequeueMessage(clientMessageId: string): Promise<boolean> {
    const generation = this.restoreGeneration
    const result = await this.control<{ removed: boolean }>('session.dequeue', { clientMessageId })
    if (!result.removed || generation !== this.restoreGeneration) return false
    this.session = {
      ...this.session,
      queuedMessages: this.session.queuedMessages.filter((message) => message.id !== clientMessageId),
    }
    this.dirty = true
    this.flush()
    return true
  }

  /** Queued cards whose steer is in flight: a node round-trip is long enough to show it. */
  get steeringQueued(): string[] {
    return this.session.queuedMessages.filter((message) => this.steering.has(message.id)).map((message) => message.id)
  }

  async steerQueuedMessage(clientMessageId: string): Promise<boolean> {
    if (!this.sessionId || !this.projectPath || this.steering.has(clientMessageId)) return false
    const queued = new Set(this.session.queuedMessages.map((message) => message.id))
    for (const id of this.steering) if (!queued.has(id)) this.steering.delete(id)
    this.setSteering(clientMessageId, true)
    let ok = false
    try {
      ok = (await this.control<{ ok: boolean }>('session.steer', { clientMessageId })).ok
      return ok
    } finally {
      if (!ok) this.setSteering(clientMessageId, false)
    }
  }

  private setSteering(clientMessageId: string, steering: boolean): void {
    if (steering) this.steering.add(clientMessageId)
    else this.steering.delete(clientMessageId)
    this.dirty = true
    this.flush()
  }

  async refreshResources(): Promise<void> {
    const ref = this.sessionRef()
    const descriptor = await this.client.rpc<import('@superone/shared/environment').ExecutionEnvironmentDescriptor>('environment.descriptor', {}, { environmentId: ref.environmentId })
    if (descriptor.capabilities.methods.includes('session.refreshResources')) await this.client.controlledRpc(ref, 'session.refreshResources', {})
  }

  async sessionInboxAction(inboxId: string, action: 'cancel' | 'steer' | 'queue') {
    const ref = this.sessionRef()
    if (action === 'cancel') await this.client.controlledRpc(ref, 'session.inbox.cancel', { inboxId })
    else await this.client.controlledRpc(ref, 'session.inbox.update', { inboxId, delivery: action })
  }
  /** Kill the previous runtime process this session waits on (`runtime_handoff`). */
  async forceQuitPreviousRuntime(): Promise<void> {
    await this.control('session.forceQuitPreviousRuntime')
  }
  async reconnectAgent() {
    const result = await readRuntimeSession<{ ok: boolean }>(this.client, this.sessionRef(), 'session.connection.reconnect')
    if (!result.ok) throw new Error('This session is not connected to an agent')
  }

  /**
   * Grok manual `/recap` — host RPC, never a user message. Optimistic
   * `isRecapping` paints the generating line until `session_recap` arrives
   * (or the host says it did not send the RPC).
   */
  async requestRecap(): Promise<boolean> {
    if (!this.sessionId || !this.projectPath) return false
    this.session = { ...this.session, isRecapping: true }
    this.dirty = true
    this.flush()
    try {
      const result = await this.control<{ ok: boolean }>('session.recap')
      const ok = result.ok === true
      if (!ok) {
        this.session = { ...this.session, isRecapping: false }
        this.dirty = true
        this.flush()
      }
      return ok
    } catch {
      this.session = { ...this.session, isRecapping: false }
      this.dirty = true
      this.flush()
      return false
    }
  }

  /**
   * Session goal for an `rpc`-transport harness (Codex). Harnesses whose goal is
   * a `slash` command need none of this: their lifecycle is an ordinary turn, so
   * the composer sends `/goal …` through {@link send}.
   *
   * Nothing is painted optimistically — the host answers every transition with a
   * `session_goal` event, and inventing a chip here would mean guessing at a
   * status the app server owns.
   */
  async setSessionGoal(objective: string, status?: CodexGoalStatus): Promise<void> {
    await this.control('session.setGoal', { objective, ...(status ? { status } : {}) })
  }

  async clearSessionGoal(): Promise<void> {
    await this.control('session.setGoal', { objective: null })
  }

  /**
   * Take an achieved goal off the composer.
   *
   * Local only, and correct for every harness: a goal reaches `complete` because
   * the harness met it and cleared its own copy, so there is nothing left to
   * send and no later event that would bring this one back.
   */
  dismissGoal(): void {
    if (!this.session.sessionGoal) return
    this.session = { ...this.session, sessionGoal: null }
    this.dirty = true
    this.flush()
  }

  /**
   * Live model / effort / mode change on a running session — the same write the
   * desktop selector performs. A draft session carries its picks in `create`.
   */
  setSessionSettings(settings: { model?: string; effort?: string; mode?: string; agentPreset?: string }): void {
    if (!this.sessionId || !this.projectPath) return
    this.command('session.patchSettings', { settings })
  }

  setSessionApiProviderId(apiProviderId: string | null): void {
    if (!this.sessionId || !this.projectPath) return
    this.command('session.patchSettings', { settings: { apiProviderId } })
  }

  async answerCodexAsyncQuestion(messageId: string, itemId: string, answers: string[]): Promise<void> {
    const { projectPath, sessionId } = this
    if (!projectPath || !sessionId) throw new Error('No active session')
    const question = codexAsyncQuestionQueue(this.session).find(q => q.messageId === messageId && q.item.id === itemId)
    if (!question && !this.session.messages.some(message => message.id === messageId)) throw new Error('Question session is no longer active')
    const result = await this.control<{ reply: string }>('session.answerAsyncQuestion', { messageId, itemId, answers })
    if (typeof result.reply !== 'string') throw new Error('Answer was not accepted')
    if (this.sessionId !== sessionId || this.projectPath !== projectPath) return
    this.window?.markLocal(codexAsyncAnswerId(itemId))
    this.ingest([{ type: 'user_message_appended', message: {
      id: codexAsyncAnswerId(itemId), role: 'user', status: 'complete', providerId: 'codex',
      createdAt: new Date().toISOString(), content: question ? [{ type: 'text', text: result.reply, codexAsyncQuestions: question.item.questions }] : codexAsyncAnswerContent(codexAsyncAnswerId(itemId), result.reply, this.session.messages),
    } }])
    this.flush()
  }

  /**
   * Stop is in flight for the running turn. The host answers only after the turn
   * has stopped, so the button spins for the whole stop, as on desktop.
   */
  get interrupting(): boolean {
    return this.interruptingSessionId === this.sessionId && this.session.status === 'streaming'
  }

  async interrupt(): Promise<void> {
    const { sessionId } = this
    if (this.interrupting) return
    this.interruptingSessionId = sessionId
    // Stop before the reply started: nothing will come back to clear the
    // pending line, so drop it here — the desktop store does the same.
    if (this.session.awaitingAssistantReply) this.session = { ...this.session, awaitingAssistantReply: false }
    this.dirty = true
    this.flush()
    try {
      if (isBotHomeId(this.sessionId)) {
        const botId = this.sessionId.slice('bot-home:'.length)
        await this.botHomeClientFor().cancel(botId)
        await this.syncBotHome().catch(() => {})
      } else {
        await this.control('session.interrupt')
      }
    } finally {
      if (this.interruptingSessionId === sessionId) {
        this.interruptingSessionId = null
        this.dirty = true
        this.flush()
      }
    }
  }

  setPermissionMode(mode: string): void {
    this.session.permissionMode = mode as SessionState['permissionMode']
    this.command('session.patchSettings', { settings: { permissionMode: mode } })
  }

  /**
   * Optimistic so the chip answers the tap, then reconciled against what the host
   * actually applied — a host that cannot sandbox (no bubblewrap on Linux) rejects
   * the change, and the guess would otherwise claim a confinement that is not there.
   */
  async setSandboxMode(mode: SandboxMode): Promise<void> {
    if (!this.sessionId || !this.projectPath) return
    const previous = this.sandboxInfo
    this.sandboxInfo = sandboxInfoFromMode(mode)
    this.dirty = true
    this.flush()
    const session = this.sessionRef(), generation = this.restoreGeneration
    let failure: unknown
    try { await this.client.controlledRpc(session, 'session.patchSettings', { settings: { sandboxMode: mode } }) }
    catch (error) { failure = error }
    try {
      const loaded = await readRuntimeSession<SessionLoadResult>(this.client, session, 'session.load', { limit: 1 })
      if (generation === this.restoreGeneration) {
        this.sandboxInfo = loaded.restore?.sandboxInfo ?? null
        this.dirty = true
        this.flush()
      }
    } catch (error) {
      if (generation === this.restoreGeneration) {
        this.sandboxInfo = previous
        this.dirty = true
        this.flush()
      }
      if (!failure) failure = error
    }
    if (failure) throw failure
  }

  /** Save the widget the phone is looking at into the host's template store. */
  async saveWidgetTemplate(input: SaveWidgetTemplateRequest): Promise<void> {
    const project = await this.client.resolveProject(this.projectPath)
    await this.client.rpc('widget.saveTemplate', { projectId: project.projectId, input }, { environmentId: project.environmentId })
  }

  searchMentions(query: string, options?: MentionSearchOptions): Promise<MentionSearchResult> {
    return requestMentionSearch(this.client, this.projectPath, query, { ...options, ...(this.sessionId ? { sessionId: this.sessionId } : {}) })
  }

  /** Root the composer browses: a worktree session is not the project folder. */
  get mentionRoot(): string {
    return this.worktree.worktreePath || this.projectPath
  }

  private readonly answering = new Set<string>()

  async respondPermission(
    requestId: string,
    decision: boolean,
    formAnswers?: Record<string, unknown>,
    alwaysAllow?: boolean,
    reason?: string,
    selectedSuggestions?: number[],
  ): Promise<void> {
    if (this.resolvedPermissionIds.has(requestId) || this.answering.has(requestId)) return
    const pending = this.session.pendingPermissions.find(request => request.requestId === requestId)
    // The prompt stays, showing the answer as sending, until the host accepts it;
    // a refused answer leaves it in place to retry.
    this.answering.add(requestId)
    try {
      if (isBotHomeId(this.sessionId)) {
        const botId = this.sessionId.slice('bot-home:'.length)
        await this.botHomeClientFor().reply(botId, {
          questionId: requestId,
          answer: decision ? (alwaysAllow ? 'allow_always' : 'allow') : 'deny',
        })
        this.projectBotHomeState(botId, this.sourceEnvironmentId ?? 'local')
      } else {
        await this.control('session.respondPermission', {
          interactionId: requestId, decision: decision ? (alwaysAllow ? 'allow_always' : 'allow') : 'deny',
          ...(reason ? { reason } : {}), ...(selectedSuggestions?.length ? { selectedSuggestions } : {}),
          ...(formAnswers ? { formAnswers } : {}),
        })
      }
    } finally { this.answering.delete(requestId) }
    if (pending?.requestKind !== 'input_request') {
      this.ingest([{ type: 'interaction_resolved', interactionType: 'permission', requestId }])
      this.flush()
    }
  }

  async respondPlan(requestId: string, approved: boolean, feedback?: string): Promise<void> {
    if (isBotHomeId(this.sessionId)) {
      const botId = this.sessionId.slice('bot-home:'.length)
      await this.botHomeClientFor().reply(botId, {
        questionId: requestId,
        answer: feedback ? { approved, feedback } : (approved ? 'approve' : 'reject'),
      })
      this.projectBotHomeState(botId, this.sourceEnvironmentId ?? 'local')
      return
    }
    await this.control('session.respondPlan', { interactionId: requestId, decision: approved ? 'approve' : 'reject', options: { ...(feedback ? { feedback } : {}) } })
  }

  async respondCodexPlan(messageId: string, status: 'approved' | 'rejected', feedback?: string): Promise<void> {
    await this.control('session.respondPlan', { interactionId: messageId, decision: status === 'approved' ? 'approve' : 'reject', options: { messageId, ...(feedback ? { feedback } : {}) } })
  }

  async answerQuestion(requestId: string, answers: Record<string, string>, annotations?: QuestionAnnotations): Promise<void> {
    await this.questionResponse(requestId, { answers, ...(annotations ? { annotations } : {}) })
  }

  async dismissQuestion(requestId: string): Promise<void> {
    await this.questionResponse(requestId, { dismiss: true })
  }

  private async questionResponse(requestId: string, response: Record<string, unknown>): Promise<void> {
    if (this.resolvedQuestionIds.has(requestId) || this.answering.has(requestId)) return
    // The question stays, showing the answer as sending, until the host accepts it.
    this.answering.add(requestId)
    try {
      if (isBotHomeId(this.sessionId)) {
        const botId = this.sessionId.slice('bot-home:'.length)
        const answerValue = 'dismiss' in response ? null : (response.answers ?? response)
        await this.botHomeClientFor().reply(botId, { questionId: requestId, answer: answerValue })
        this.projectBotHomeState(botId, this.sourceEnvironmentId ?? 'local')
      } else {
        await this.control('session.respondQuestion', { interactionId: requestId, ...response })
      }
    }
    finally { this.answering.delete(requestId) }
    this.ingest([{ type: 'interaction_resolved', interactionType: 'question', requestId }])
    this.flush()
  }

  get pendingPermission(): PermissionRequest | undefined {
    return this.session.pendingPermissions[0]
  }

  get messages(): ChatMessage[] {
    return this.session.messages
  }

  get streaming(): boolean {
    return this.session.status === 'streaming' || this.session.awaitingAssistantReply
  }

  get permissionMode(): string {
    return String(this.session.permissionMode ?? 'default')
  }

  get contextTokens(): number {
    return this.session.contextTokens
  }

  get contextWindow(): number | null {
    return this.session.contextWindow
  }

  get totalCostUsd(): number {
    return this.session.totalCostUsd
  }

  get todos(): SessionState['todos'] {
    return this.session.todos
  }

  /** Stdout from a command that renders nowhere in the transcript. */
  get slashCommandOutput(): SessionState['slashCommandOutput'] {
    return this.session.slashCommandOutput
  }

  clearSlashCommandOutput(): void {
    if (!this.session.slashCommandOutput) return
    this.session = { ...this.session, slashCommandOutput: null }
    this.dirty = true
    this.flush()
  }

  /**
   * Drop a list only after every row is done. A newer plan that arrived during
   * the pause must stay; an empty list is already gone.
   */
  clearCompletedTodos(): void {
    if (!todosAllCompleted(Object.values(this.session.todos))) return
    this.session = { ...this.session, todos: {}, _nextTodoId: 1, showTodos: false, _todosUserDismissed: false }
    this.dirty = true
    this.flush()
  }

  private apply(event: AgentEvent): void {
    if (event.environmentId && event.environmentId !== this.sourceEnvironmentId) return
    if (event.sessionId && event.sessionId !== this.sessionId) return
    if (event.type === 'remote_command_error') { this.hooks.onCommandError?.(event.message); return }
    if (event.type === 'user_message_send_failed') {
      const queued = this.session.queuedMessages.some(message => message.id === event.clientMessageId)
      const restored = this.inputRequestSends.reject(this.session, event.clientMessageId, event.error, queued)
      if (restored) {
        this.failedSends.delete(event.clientMessageId)
        this.session = { ...this.session, ...restored }; this.dirty = true; this.transcriptDirty = true
        return
      }
    }
    // Another client's Resend went through; the one held here is stale.
    if (event.type === 'user_message_send_retried') this.failedSends.delete(event.clientMessageId)
    if (event.type === 'session_title_changed' && event.sessionId === this.sessionId) {
      this.sessionTitle = event.title
    }
    if (event.type === 'transcript_window') { this.applyWindowPatch(event); return }
    this.captureRuntimeFacts(event)
    if (this.handleSideEvent(event)) return
    if (!this.shouldApplyEvent(event)) return
    this.session = this.reduce(this.session, event)
    this.dirty = true
    this.transcriptDirty = true
    if (event.type === 'session_recap') this.hooks.onSessionRecap?.(this.sessionId)
  }

  private shouldApplyEvent(event: AgentEvent): boolean {
    if (event.type === 'interaction_resolved' && event.interactionType === 'question') {
      this.resolvedQuestionIds.add(event.requestId)
    }
    if (event.type === 'interaction_resolved' && event.interactionType === 'permission') {
      this.resolvedPermissionIds.add(event.requestId)
    }
    if (event.type === 'permission_request' && this.resolvedPermissionIds.has(event.request.requestId)) return false
    return !(event.type === 'ask_user_question' && this.resolvedQuestionIds.has(event.request.requestId))
  }

  /**
   * Session state the chat reducer does not carry. Runs on the restore replay too,
   * which bypasses `apply()` — miss that and a resumed session shows the sandbox
   * the snapshot reported instead of the one a later event corrected it to.
   */
  private captureRuntimeFacts(event: AgentEvent, messages = this.session.messages): void {
    this.appContexts.capture(event, messages)
    if (event.type === 'init_ready') this.sandboxInfo = event.sandboxInfo
    if (event.type === 'working_directory_changed' && event.worktreePath !== undefined) {
      this.worktree = { isWorktree: event.worktreePath !== null, worktreePath: event.worktreePath, gitBranch: event.gitBranch ?? null }
    }
    if (event.type === 'agent_setting_change' && event.patch?.sandboxInfo) {
      this.sandboxInfo = event.patch.sandboxInfo
    }
  }

  private handleSideEvent(event: AgentEvent): boolean {
    if (this.widgetComposers.consume(event)) return true
    if ((event as unknown as { type?: string })?.type === 'mcp_app_tool_request') {
      const req = event as unknown as import('@superone/shared/mcp-app-tools').McpAppToolClientEvent
      if (req.sessionId === this.sessionId) this.hooks.onMcpAppToolRequest?.(req)
      return true
    }
    if (event.type === 'remote_detail') {
      if (event.sessionId === this.sessionId) this.hooks.onDetail?.(event)
      return true
    }
    return false
  }

  private reduce(session: SessionState, event: AgentEvent): SessionState {
    const patch = applyEventToSession(session, event)
    return { ...session, ...patch }
  }

  private schedule(): void {
    if (this.timer) return
    this.timer = setTimeout(() => {
      this.timer = null
      this.flush()
    }, AGENT_EVENT_BATCH_MS)
  }

  flush(hydrate = false): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    if (!this.dirty) return
    this.dirty = false
    this.onPaint(this.session, hydrate)
  }
}
