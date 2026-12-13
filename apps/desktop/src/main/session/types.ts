import type { McpAppsBinding, McpAppOrigin, McpAppsProvider } from '@superone/shared/mcp-apps'
import type { ModUiOp, ModUiRequest, ModUiResult } from '@superone/shared/mod-ui'
import type {
  AgentEvent,
  AgentStatus,
  AgentInfo,
  ChatMessage,
  CodexGoal,
  SessionGoal,
  CodexGoalStatus,
  CodexReasoningEffort,
  ContextUsageInfo,
  McpServerInfo,
  ModelUsageInfo,
  PermissionMode,
  QuestionAnnotations,
  QueuedMessagesChangedEvent,
  RewindFilesResult,
  SandboxInfo,
  SandboxMode,
  SendMessageRequest,
  SlashCommandInfo,
  HarnessResourcesMap,
} from '@superone/shared/agent-types'
import type { HarnessId, LiveSessionSnapshot, SessionSnapshot, SessionStatus } from '@superone/shared/session-types'
import type { TaskNotificationOptions } from './task-notification-queue'

export type { HarnessId, LiveSessionSnapshot, SessionSnapshot, SessionStatus }

export interface ForkSource {
  sessionId?: string
  apiProviderId?: string | null
  acpAgentId?: string | null
  providerSessionId: string
  projectPath: string
  /** Effective cwd of the source session, including a source worktree. */
  cwd?: string
  /** Persisted harness provider config needed by cold fork operations. */
  providerConfig?: unknown
}

export interface ForkContext {
  /** Source transcript, oldest-first — `forkFromMessageId` is resolved against this order. */
  messages: ChatMessage[]
  forkFromMessageId?: string
}

export interface Harness {
  readonly id: HarnessId
  readonly name: string
  readonly configSchema: unknown
  createBackend(): SessionBackend
  forkTranscript?(source: ForkSource, targetCwd: string, ctx: ForkContext): Promise<string>
}

export interface SessionProvider {
  id: string
  harnessId: HarnessId
  name: string
  isBase: boolean
  config: unknown
  createdAt: number
  updatedAt: number
}

export interface SessionCreateOptions {
  /** Host-resolved Codex default that cannot be expressed as a shared permission mode. */
  codexPermissionPreset?: import('@superone/shared/agent-types').CodexPermissionPreset
  projectPath: string
  cwd?: string
  providerId: string
  id?: string
  permissionMode?: PermissionMode
  sandboxMode?: SandboxMode
  effort?: SendMessageRequest['effort']
  model?: string
  /** Codex service tier selected for this session (for example `priority`). */
  codexServiceTier?: string | null
  additionalDirectories?: string[]
  resumeFrom?: string
  title?: string
  gitBranch?: string | null
  apiProviderId?: string | null
  acpAgentId?: string | null
  /** Harness-specific system/developer instructions appended by SuperOne. */
  systemPromptAppend?: string
  /** The bot this session belongs to; resolved from the session row or its project when omitted. */
  botId?: string
  /**
   * Nobody will answer a permission prompt for this session (automation runs).
   * Claude: the harness's mode, rules and auto-mode classifier still decide;
   * whatever would have prompted is denied at once instead of hanging the run.
   * Runtime-only — a resumed session is attended by definition.
   */
  unattended?: boolean
  /**
   * Provider/agent session id to resume (e.g. Grok ACP session/load).
   * When omitted but `id` matches a DB row for the same provider, SessionManager
   * hydrates this from the stored `provider_session_id`.
   */
  providerSessionId?: string | null
  /**
   * Never write this session to the SuperOne database.
   *
   * SessionManager drops the persistence hooks, so `Session.notifyStateChange`
   * short-circuits on its existing `if (!this.onStateChange)` guard — no row in
   * `sessions`, none in `chat_messages`, nothing in the sidebar. The session also
   * stays out of `activeByProject`, so opening one never steals the project's
   * active session from the chat the user is actually in.
   *
   * The provider's own transcript is NOT covered: `Harness.forkTranscript` exists
   * precisely to make the agent write one. Callers clean that up on close.
   */
  ephemeral?: boolean
  /**
   * Instructions delivered alongside the FIRST turn of this session, once.
   *
   * Deliberately not `systemPromptAppend`. The system block is the head of every
   * request, so changing it changes the cached prefix — a forked session whose
   * system prompt differs from its parent's gets no prompt-cache hit at all and
   * re-reads the whole copied transcript at full price. Delivering the same text
   * inside the conversation leaves the prefix byte-identical, so everything up to
   * the fork point still hits and only these tokens are new.
   *
   * How it travels is the harness's business — see `SessionBackend.stageInstruction`.
   * Harnesses with no such channel fall back to riding the user's message, where
   * `userMessageContent` keeps the bubble showing only what the user typed.
   */
  firstTurnPreamble?: string
  pendingForkPreamble?: string | null
}

/**
 * How chat_messages should be written on this state change.
 * - `full`: upsert every in-memory message (hydrate / repair).
 * - `incremental`: upsert only dirty ids (+ any ids missing from DB); always stale-delete.
 */
export type MessagePersistMode =
  | { kind: 'full' }
  | { kind: 'incremental'; dirtyMessageIds: readonly string[] }

export interface SessionStateChange {
  sid: string
  projectPath: string
  providerId: string
  messages: ChatMessage[]
  totalCostUsd: number
  contextTokens: number
  title: string | null
  isWorktree: boolean
  worktreePath: string | null
  gitBranch: string | null
  worktreeMissing: boolean
  apiProviderId: string | null
  acpAgentId: string | null
  selectedModel: string | null
  selectedEffort: SendMessageRequest['effort'] | null
  /** Codex Fast mode (service tier id); null means Fast is off for this session. */
  codexServiceTier: string | null
  /**
   * Provider/agent session id (e.g. Grok ACP). Persisted with the SuperOne
   * session row so cold resume can session/load after app restart.
   */
  providerSessionId: string | null
  messagePersistMode: MessagePersistMode
}

export type ActiveApiProviderIdGetter = (harnessId: HarnessId) => string | null

export interface BackendStartOptions {
  sessionId: string
  projectPath: string
  cwd: string
  config: unknown
  permissionMode: PermissionMode
  sandboxInfo?: SandboxInfo
  effort?: SendMessageRequest['effort']
  model?: string
  /** Codex service tier used when a turn does not provide an explicit override. */
  serviceTier?: string | null
  /** Claude Ultracode (SDK `settings.ultracode`). */
  ultracode?: boolean
  claudeFastMode?: boolean
  additionalDirectories?: string[]
  abortController: AbortController
  providerSessionId?: string
  apiProviderId?: string | null
  systemPromptAppend?: string
  /** See SessionCreateOptions.unattended. */
  unattended?: boolean
  /** Human-readable session title (Cursor agent name, etc.). */
  agentName?: string
  /** Persisted context occupancy from the last turn; seeds harnesses that solve occupancy across turns. */
  contextTokens?: number
  /**
   * Cumulative per-model usage the last persisted result carried. A resumed or
   * forked Claude session's first result continues from these totals (SDK
   * 0.3.277+), so the backend diffs against them instead of counting the
   * whole history as one step.
   */
  modelUsageBaseline?: Record<string, ModelUsageInfo>
}

export interface PrewarmHint {
  effort?: SendMessageRequest['effort']
  model?: string
  additionalDirs?: string[]
  /** ACP agent id override from renderer (avoids settings write race). */
  acpAgentId?: string
}

export type BackendCommand =
  | {
      kind: 'codex.steer'
      input: string
      newAssistantMessageId?: string
      newUserMessageId?: string
      newUserText?: string
      /** Origin of an async answer that may start a new turn after completion. */
      providerOrigin?: SendProviderOrigin
    }
  | {
      kind: 'codex.steer_queued'
      clientMessageId: string
    }
  | {
      kind: 'claude.steer_queued'
      clientMessageId: string
    }
  | {
      kind: 'acp.steer_queued'
      clientMessageId: string
    }
  | {
      /** dsh consumes a steer at the next step boundary; nothing is cancelled. */
      kind: 'dsh.steer_queued'
      clientMessageId: string
    }
  | {
      /** OpenCode V2 admits a steer at its next execution boundary. */
      kind: 'opencode.steer_queued'
      clientMessageId: string
    }
  | {
      /** Cursor `run.steer`. `revert_to_followup` keeps the message queued. */
      kind: 'cursor.steer_queued'
      clientMessageId: string
    }
  | {
      kind: 'codex.plan_approval'
      messageId: string
      status: 'approved' | 'rejected'
      feedback?: string
    }
  | {
      kind: 'session.set_additional_dirs'
      dirs: string[]
    }
  | {
      kind: 'claude.stop_task'
      taskId: string
    }

export type BackendEvent = AgentEvent

export type SessionLockReason = 'remote-owned'

/**
 * Who initiated a Session.send:
 * - local: desktop UI / local IPC (fenced by the domain control lease)
 * - remote: mobile paired native RPC client
 * - host: trusted main-process background work (task notifications, mailbox wakes)
 */
export type SendProviderOrigin = 'local' | 'remote' | 'host'

/**
 * How a backend disposed of a host wake (collab mailbox, download settle, …).
 *
 * - `sent-inline`  — pushed straight into the live provider stream (Claude SDK
 *   push, Codex `turn/steer`). Session never sees a send.
 * - `deferred`     — queued (or dropped because the backend is gone). Any later
 *   flush goes through `bindTaskNotificationSend` → `Session.send`.
 * - `unhandled`    — backend is idle. Session.send owns the synthetic turn.
 */
export type TaskNotificationInjectResult = 'sent-inline' | 'deferred' | 'unhandled'

/**
 * `clientMessageId` lets a backend correlate the request it later receives from
 * the chain with the host action that queued it.
 */
export interface TaskNotificationSendOptions extends TaskNotificationOptions {
  clientMessageId?: string
}

export interface TaskNotificationAdmissionOptions {
  clientMessageId: string
  /** Persist the receipt synchronously when the backend takes the input. */
  onInputAccepted?: () => void
  /** May reject preparation before backend state changes; never an acceptance guard. */
  beforeInput?: () => void
}

export interface SessionSendOptions {
  providerOrigin?: SendProviderOrigin
  onAccepted?: (receipt?: import('@superone/shared/send-failure').DuplicateSend) => void
  onInputAccepted?: () => void
  beforeInput?: () => void
}

export class SessionLockedError extends Error {
  readonly sessionId: string
  readonly reason: SessionLockReason
  readonly ownerDeviceId?: string
  constructor(sessionId: string, reason: SessionLockReason, ownerDeviceId?: string) {
    super(reason === 'remote-owned'
      ? `Session ${sessionId} is controlled by remote device${ownerDeviceId ? ` ${ownerDeviceId}` : ''}`
      : `Session ${sessionId} is being viewed by a remote device`)
    this.name = 'SessionLockedError'
    this.sessionId = sessionId
    this.reason = reason
    this.ownerDeviceId = ownerDeviceId
  }
}

/** Worktree checkout is gone — session is read-only (composer withdrawn, no new turns). */
export class SessionWorktreeRemovedError extends Error {
  readonly sessionId: string
  readonly worktreePath: string
  constructor(sessionId: string, worktreePath: string) {
    super(`Session ${sessionId} is read-only because its worktree was removed: ${worktreePath}`)
    this.name = 'SessionWorktreeRemovedError'
    this.sessionId = sessionId
    this.worktreePath = worktreePath
  }
}

export type SessionLifecycleEvent =
  | { type: 'control_changed'; sessionId: string; lease: import('@superone/shared/environment').ControlLease | null }
  | { type: 'closed'; sessionId: string }

/**
 * Per-send hook from `Session` to the backend. The backend calls
 * `onInputAccepted` immediately before the call that submits the user's input
 * to the harness (prompt RPC, SDK stream push), so a failure whose outcome is
 * uncertain still counts as delivered and a resend of the message is held. A
 * failure before it means the harness never saw the input: the row keeps a
 * retryable `sendFailure`. Lifecycle events the backend emits on its own
 * (`message_start`, status) are not delivery. The node runner contract is the
 * same (`TurnRunner` `onInputAccepted` in `@superone/runtime/session`).
 */
export interface SendDelivery {
  assertControl?: () => void
  onInputAccepted: () => void
  /**
   * For a send the backend parks in its own queue: the backend runs the
   * parked send through this when it leaves the queue, so `Session` ties that
   * run's events and failure to this message (the parking call returned long
   * before). Rejects with the run's error.
   */
  runDeferred?: (run: () => Promise<void>) => Promise<void>
}

export interface SessionBackend {
  /** close() cancels work and drains final provider notices before aborting. */
  readonly drainsOnClose?: boolean
  readonly kind: HarnessId
  hasActiveRuntime(): boolean
  releaseRuntime(reason: 'idle'): Promise<void>
  start(opts: BackendStartOptions): Promise<void>
  rebuild(opts: BackendStartOptions): Promise<void>
  prewarm(opts: BackendStartOptions): void
  send(request: SendMessageRequest, delivery?: SendDelivery): Promise<void>
  interrupt(): Promise<void>
  startRealtimeVoice?(request: import('@superone/shared/agent-types').RealtimeVoiceStartRequest): Promise<void>
  stopRealtimeVoice?(): Promise<void>
  getRealtimeTimeline?(): Promise<import('@superone/shared/agent-types').RealtimeTimelineResult>
  close(): Promise<void>
  setModel(model: string, opts?: { contextWindow?: number }): Promise<void>
  setCodexSelection?(selection: {
    model?: string | null
    reasoningEffort?: CodexReasoningEffort | null
    serviceTier?: string | null
  }): Promise<void>
  /** ACP session config option category=mode; no-op for other harnesses. */
  setSessionMode(modeId: string): Promise<void>
  /** Sync a live provider session title when the harness exposes one. */
  setTitle?(title: string): Promise<void>
  /** Resolves with the mode in effect when the harness settles on another one than asked for. */
  setPermissionMode(mode: PermissionMode): Promise<PermissionMode | void>
  /**
   * Grok ACP auto/manual session recap (`x.ai/recap`). Optional — only ACP/Grok.
   * Returns true when the RPC was sent (false = skipped: no runtime / busy / not advertised).
   */
  requestSessionRecap?(auto: boolean): Promise<boolean>
  setSandbox(sandboxInfo: SandboxInfo): Promise<void>
  setAdditionalDirectories?(dirs: string[]): Promise<boolean>
  /** Claude only: switch Ultracode on the live query; later starts read BackendStartOptions.ultracode. */
  setUltracode?(enabled: boolean): Promise<void>
  setClaudeFastMode?(enabled: boolean): Promise<void>
  hasActiveBackgroundTasks?(): boolean
  /** Kill the previous runtime process the next one waits on (`runtime_handoff`). False when none. */
  forceQuitPreviousRuntime?(): boolean
  /** Subscription account the live runtime signed in with; null without a runtime or when untracked. */
  runtimeAccountId?(): string | null
  /** Timers inside the runtime (Claude CronCreate / ScheduleWakeup / `/loop`) that a release would drop. */
  hasScheduledWakeups?(): boolean
  getCodexGoal?(threadId: string | null): Promise<CodexGoal | null>
  catchUpCodexPrompt?(): Promise<{ ok: boolean }>
  setCodexGoal?(threadId: string | null, objective: string, status?: CodexGoalStatus): Promise<CodexGoal | null>
  clearCodexGoal?(threadId: string | null): Promise<boolean>
  stopTask?(taskId: string): Promise<void>
  backgroundTasks?(toolUseId?: string): Promise<boolean>
  /**
   * Stop every background task the session started, keeping the session. Used
   * when a session is archived: it leaves the list but not the process, so its
   * background work would otherwise run on unseen.
   */
  stopBackgroundTasks?(): Promise<void>
  /**
   * Stage an out-of-band instruction to ride the NEXT turn, using whatever the
   * harness offers natively for conversation-level context.
   *
   * Present only on harnesses that have such a mechanism — its absence is the
   * signal to fall back, which is why there is no matching `HARNESS_CAPABILITIES`
   * flag: a boolean that has to stay in sync with a method's existence is one
   * fact in two places, and the copy nobody edits is the one that goes stale.
   *
   * Implementations must NOT put the text in the system prompt. The system block
   * heads every request, so changing it changes the cached prefix — for a forked
   * session that throws away the parent's prompt cache entirely. Staging is the
   * whole contract: the text belongs in the conversation, next to the turn it
   * qualifies.
   *
   * Called before `send`; the backend clears it once delivered.
   */
  stageInstruction?(text: string): void
  /**
   * Mid-turn host wake only. Never call backend.send() for a new turn from this
   * hook — that races the Session state machine. See
   * {@link TaskNotificationInjectResult} for what each outcome obliges Session
   * to do about the transcript.
   */
  injectTaskNotification?(content: string): Promise<TaskNotificationInjectResult>
  /**
   * Redirect idle flushes of queued task notifications through Session.send
   * (so they take `_sendChain` / status machine) instead of backend.send.
   */
  bindTaskNotificationSend?(send: (content: string, opts?: TaskNotificationSendOptions) => Promise<void>): void
  respondToPermission(
    requestId: string,
    allow: boolean,
    alwaysAllow?: boolean,
    reason?: string,
    selectedSuggestions?: number[],
    decision?: 'cancel',
    formAnswers?: Record<string, unknown>,
  ): boolean
  respondToQuestion(
    requestId: string,
    answers: Record<string, string>,
    annotations?: QuestionAnnotations,
  ): void
  dismissQuestion(requestId: string): void
  respondToPlanApproval(requestId: string, approved: boolean, feedback?: string): void
  getContextUsage(): Promise<ContextUsageInfo | null>
  getMcpAppsProvider?(binding: McpAppsBinding, origin: McpAppOrigin): Promise<McpAppsProvider>
  /** Bindings for host-initiated App calls (file entrypoints); empty until the harness has a live provider session. */
  getMcpAppsHostBindings?(): Promise<Array<{ binding: McpAppsBinding; origin: McpAppOrigin }>>
  getMcpServerStatus(): Promise<McpServerInfo[]>
  authenticateMcp?(serverName: string, assertControl?: () => void): Promise<void>
  refreshResources?(assertControl?: () => void): Promise<Partial<HarnessResourcesMap> | null>
  listInbox?(): Promise<import('@superone/shared/session-inbox').SessionInboxItem[]>
  reconnect?(): Promise<boolean>
  cancelInbox?(id: string, assertControl: () => void): Promise<void>
  updateInbox?(id: string, delivery: 'steer' | 'queue', assertControl: () => void): Promise<void>
  rewindFiles(userMessageId: string, opts?: { dryRun?: boolean; includeConversation?: boolean }): Promise<RewindFilesResult>
  rewindConversation?(beforeTurnId: string): Promise<RewindFilesResult>
  reconnectMcp(serverName: string): Promise<void>
  toggleMcpServer(serverName: string, enabled: boolean): Promise<void>
  reloadMcpServers(): Promise<void>
  reloadSkills?(): Promise<void>
  reloadPlugins(): Promise<boolean>
  /** One op on the session's mod surface (Claude Code mods). Absent: the harness draws no mods. */
  modUi?<O extends ModUiOp>(op: O, request: ModUiRequest<O>): Promise<ModUiResult<O>>
  /** Re-reads the "Draw mod interfaces" preference and re-announces `mod_ui_state`. */
  refreshModUi?(): void
  /** Resume Codex's durable queue after an interrupted turn. */
  startQueuedMessages?(): Promise<boolean>
  dequeueMessage(clientMessageId: string): boolean | Promise<boolean>
  getPendingInteractions(): AgentEvent[]
  handleCommand?(cmd: BackendCommand, assertControl?: () => void): Promise<void>
  onEvent(handler: (event: BackendEvent) => void): () => void
  onProviderSessionId(handler: (id: string) => void): () => void
  onPermissionModeApplied(handler: (mode: PermissionMode) => void): () => void
}

export interface Session {
  readonly lease: import('./session-lease').SessionLease
  /**
   * Record the dsh agent preset this session composes from. A no-op on every
   * other harness — the concept is dsh's own.
   */
  getAgentPreset(): string | null
  setAgentPreset(presetId: string | null): void

  readonly id: string
  readonly projectPath: string
  readonly cwd: string
  /** Side chat: process-local only, never persisted. See `SessionCreateOptions.ephemeral`. */
  readonly ephemeral: boolean
  readonly unattended: boolean
  readonly snapshot: SessionSnapshot
  setForeground(visible: boolean): void
  /** Host-recorded read receipt for the latest completion; null until something is read. */
  readonly seenCompletedMessageId: string | null
  /** Record the latest completion as read on behalf of whichever client is showing it. */
  markSeen(): void
  /** Clear that receipt so the latest completion is unread again. No-op when it already is. */
  markUnseen(): void
  hasActiveRuntime(): boolean
  runtimeAccountId(): string | null
  /** `includeForeground` also counts a runtime shown on screen as idle. */
  isRuntimeIdle(now: number, timeoutMs: number, opts?: { includeForeground?: boolean }): boolean
  /** Why `isRuntimeIdle` is false, for logs; null when it is true. */
  runtimeIdleBlocker(now: number, timeoutMs: number, opts?: { includeForeground?: boolean }): string | null
  releaseRuntime(reason: 'idle', afterRelease?: () => Promise<void>): Promise<boolean>
  onLifecycle(handler: (event: SessionLifecycleEvent) => void): () => void
  /** Resolves (and accepts with) `{ duplicate: true }` when the host already took this user message id; nothing runs again. */
  send(request: SendMessageRequest, opts?: SessionSendOptions): Promise<import('@superone/shared/send-failure').DuplicateSend | void>
  interrupt(): Promise<boolean>
  /** Worktree deleted under the live session: go read-only and stop the turn. */
  markWorktreeRemoved(): Promise<void>
  retainRealtimeVoice(deviceId?: string): () => void
  hasRealtimeVoiceInterest(deviceId: string): boolean
  onRealtimeSignal(handler: (event: AgentEvent) => void): () => void
  startRealtimeVoice(request: import('@superone/shared/agent-types').RealtimeVoiceStartRequest): Promise<void>
  stopRealtimeVoice(): Promise<void>
  getRealtimeTimeline(): Promise<import('@superone/shared/agent-types').RealtimeTimelineResult>
  setPermissionMode(mode: PermissionMode): Promise<void>
  /** Grok ACP return-from-away / `/recap` — no-op for other harnesses. Returns true if RPC sent. */
  requestSessionRecap?(auto: boolean): Promise<boolean>
  setSandboxMode(mode: SandboxMode): Promise<SandboxInfo>
  getCurrentPermissionMode(): PermissionMode
  getCurrentSandboxInfo(): SandboxInfo
  getUiSettings(): import('@superone/shared/agent-types').SessionSettingsPatch
  setModel(model: string, opts?: { contextWindow?: number }): Promise<void>
  setSessionMode(modeId: string): Promise<void>
  setSelectedSettings(opts: { model?: string | null; effort?: SendMessageRequest['effort'] | null; mode?: string | null; contextWindow?: number | null }): void | Promise<void>
  broadcastSettingsPatch(patch: import('@superone/shared/agent-types').SessionSettingsPatch): void
  getSelectedModel(): string | undefined
  getSelectedEffort(): SendMessageRequest['effort']
  setApiProviderId(apiProviderId: string | null): void
  getApiProviderId(resolveDefault?: boolean): string | null
  setAcpAgentId(agentId: string | null): void
  setTitle(title: string, source: 'user' | 'agent'): void
  emitHostEvent(event: import('@superone/shared/agent-types').AgentEvent): void
  /**
   * Append a transcript bubble without sending it to the model (e.g. collab mailbox
   * content for human observers). Dedupes by message id.
   */
  appendTranscriptMessage(message: import('@superone/shared/agent-types').ChatMessage): void
  upsertTranscriptMessage(message: import('@superone/shared/agent-types').ChatMessage): void
  injectTaskNotification(content: string): Promise<void>
  /** Resolves once the wake is admitted and rejects when it is not; does not wait for its turn. */
  admitTaskNotification(content: string, opts?: TaskNotificationAdmissionOptions): Promise<void>
  respondToPermission(
    requestId: string,
    allow: boolean,
    alwaysAllow?: boolean,
    reason?: string,
    selectedSuggestions?: number[],
    decision?: 'cancel',
    formAnswers?: Record<string, unknown>,
  ): boolean
  respondToQuestion(
    requestId: string,
    answers: Record<string, string>,
    annotations?: QuestionAnnotations,
  ): void
  dismissQuestion(requestId: string): void
  respondToPlanApproval(requestId: string, approved: boolean, feedback?: string): void
  getContextUsage(): Promise<ContextUsageInfo | null>
  getMcpAppsProvider?(binding: McpAppsBinding, origin: McpAppOrigin): Promise<McpAppsProvider>
  /** Bindings for host-initiated App calls (file entrypoints); empty until the harness has a live provider session. */
  /** `start: false` answers only from a harness that is already running. */
  getMcpAppsHostBindings?(options?: { start?: boolean }): Promise<Array<{ binding: McpAppsBinding; origin: McpAppOrigin }>>
  getMcpServerStatus(): Promise<McpServerInfo[]>
  authenticateMcp(serverName: string): Promise<void>
  refreshResources?(): Promise<Partial<HarnessResourcesMap> | null>
  listInbox?(): Promise<import('@superone/shared/session-inbox').SessionInboxItem[]>
  reconnect?(): Promise<boolean>
  cancelInbox?(id: string): Promise<void>
  updateInbox?(id: string, delivery: 'steer' | 'queue'): Promise<void>
  rewindFiles(userMessageId: string, opts?: { dryRun?: boolean; includeConversation?: boolean }): Promise<RewindFilesResult>
  rewindConversation(userMessageId: string): Promise<RewindFilesResult>
  reconnectMcp(serverName: string): Promise<void>
  toggleMcpServer(serverName: string, enabled: boolean): Promise<void>
  reloadMcpServers(): Promise<void>
  reloadSkills?(): Promise<void>
  reloadPlugins(): Promise<boolean>
  /** One op on the session's mod surface; rejects `mod-ui-unavailable` when it cannot draw mods. */
  modUi<O extends ModUiOp>(op: O, request: ModUiRequest<O>): Promise<ModUiResult<O>>
  /** Detaches a mod client whose view went away without saying so (its device disconnected). */
  detachModClient(clientId: string): void
  /** Re-reads the "Draw mod interfaces" preference; views follow `mod_ui_state`. */
  refreshModUi(): void
  /** Resume Codex's durable queue after an interrupted turn. */
  startQueuedMessages(): Promise<boolean>
  /** Cursor local: expire wedged run via LocalSendOptions.force. Optional on other harnesses. */
  forceRecoverRun?(message?: string): Promise<void>
  /** Kill the previous runtime process this session waits on. False when it waits on none. */
  forceQuitPreviousRuntime(): boolean
  prewarm(hint?: PrewarmHint): void
  dequeueMessage(clientMessageId: string): Promise<boolean>
  /** `queued_messages_changed` for the current host queue; null when it is empty. */
  getQueuedMessagesEvent(): QueuedMessagesChangedEvent | null
  getPendingInteractions(): AgentEvent[]
  /** The goal the harness last reported; null when it has none or has not said. */
  getSessionGoal(): SessionGoal | null
  getCodexGoal(threadId: string | null): Promise<CodexGoal | null>
  catchUpCodexPrompt(): Promise<{ ok: boolean }>
  setCodexGoal(threadId: string | null, objective: string, status?: CodexGoalStatus): Promise<CodexGoal | null>
  clearCodexGoal(threadId: string | null): Promise<boolean>
  backgroundTasks?(toolUseId?: string): Promise<boolean>
  dispatchBackendCommand(cmd: BackendCommand): Promise<void>
  /** Stop the backend's background tasks, if it runs any (see `SessionBackend.stopBackgroundTasks`). */
  stopBackgroundTasks(): Promise<void>
  updateProviderConfig(nextConfig: unknown): void
  markNeedsRebuild(): void
  rebuildNow?(): Promise<void>
  getAdditionalDirectoriesSnapshot(): string[]
  /** Caller-owned half only — see `Session.getCallerScopedDirsSnapshot`. */
  getCallerScopedDirsSnapshot(): string[]
  switchCwd(nextCwd: string, gitBranch?: string | null): Promise<void>
  /** A user's worktree pick; never relocates a session that has a transcript. See `Session.applyWorktreeSelection`. */
  applyWorktreeSelection(nextCwd: string, gitBranch?: string | null): Promise<void>
  isStreaming(): boolean
  /** Remove closed `<spoken>` tags from assistant text and return the spoken lines. */
  stripSpokenDisplay(): string[]
  /** Sidebar liveness from backend events; see `Session.activityStatus`. */
  activityStatus(): AgentStatus
  /** Epoch ms of the last agent event or user action. */
  readonly lastRuntimeActivityAt: number
  /** A realtime voice call is open on this session. */
  readonly realtimeActive: boolean
  truncateMessagesAt(checkpointId: string): void
  dispose(): Promise<void>
  on(handler: (event: AgentEvent, replay: boolean) => void): () => void
  getReplayEvents(): AgentEvent[]
}

export interface ProjectResources {
  readonly cwd: string
  readonly skills: SlashCommandInfo[]
  readonly projectCommands: SlashCommandInfo[]
  readonly projectAgents: AgentInfo[]
}

export interface SessionManager {
  openProject(projectPath: string): void
  closeProject(projectPath: string): Promise<void>
  listProjectSessions(projectPath: string): SessionSnapshot[]
  listLiveSnapshots(): LiveSessionSnapshot[]
  getProjectResources(cwd: string): ProjectResources
  invalidateProjectResources(cwd: string): void

  createSession(opts: SessionCreateOptions): Session
  resumeSession(sessionId: string, opts?: { permissionMode?: PermissionMode; sandboxMode?: SandboxMode; passive?: boolean }): Session
  getSession(sessionId: string): Session | null
  /** Read or unread the latest completion. A session that is not live keeps the receipt for its next resume. */
  setSessionRead(sessionId: string, read: boolean): void
  getActiveSession(projectPath: string): Session | null
  setActiveSession(projectPath: string, sessionId: string): void
  clearActiveSession(projectPath: string): void
  disposeSession(sessionId: string): Promise<void>
  disposeAllSessions(): Promise<void>
  forEachSession(fn: (session: Session) => void): void

  on(sessionId: string, handler: (event: AgentEvent) => void): () => void
  onAny(handler: (sessionId: string, event: AgentEvent, replay: boolean) => void): () => void
}
