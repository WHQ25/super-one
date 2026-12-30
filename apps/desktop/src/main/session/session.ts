import { isAcpProtocolHarness } from '@superone/shared/acp-brand'
import { isAcpEffortConfigId } from '@superone/shared/effort-labels'
import { RealtimeVoiceInterest } from '../voice/realtime-voice-interest'
import { extractSpokenSummary, visibleAssistantText } from '@superone/shared/voice-delegation'
import { assertVoiceAccount } from '@superone/shared/realtime-voice'
import { McpAppsError, type McpAppsBinding, type McpAppOrigin, type McpAppsProvider } from '@superone/shared/mcp-apps'
import { MOD_UI_MUTATING_OPS, MOD_UI_UNAVAILABLE, type ModUiOp, type ModUiRequest, type ModUiResult } from '@superone/shared/mod-ui'
import { updateMcpAppAttachments } from '@superone/shared/mcp-apps-state'
import { applySuggestedTaskUpdate } from '@superone/shared/suggested-task'
import { stampCompletedAt } from '@superone/shared/message-completed-at'
import { withMcpAppContext } from './mcp-app-context'
import { readDesktopMentionedSession, withDesktopMentionContext } from './mention-context'
import type { MentionedSessionData } from '@superone/runtime/session/mention-context'
import { hostEntrypointAppsForSession } from '../mcp-apps/host-files'
import { admitTurnAttachments } from '@superone/runtime/session/attachment-turn'
import { assertCodexAccountSwitchAllowed } from '@superone/shared/codex-accounts'
import { assertAntigravityAccountSwitchAllowed } from '@superone/shared/antigravity-auth'
import { insertCodexTimelineRow, stampCodexTimelineOrder } from '@superone/shared/codex-timeline-rows'
import { buildCompactBoundaryMessage, compactBoundaryInsertIndex, isCompactSlashSend, withoutManualCompactTurn } from '@superone/shared/compact-boundary'
import { buildRecapMessage, withRecapRow } from '@superone/shared/recap-row'
import { anchorAsyncAnswer, captureTranscriptBoundary } from '@superone/shared/transcript-boundary'
import { newMessageId } from '@superone/shared/message-id'
import { isAgentOutputEvent, withSendFailure, withoutSendFailure, type DuplicateSend } from '@superone/shared/send-failure'
import { SessionShutdown } from './session-shutdown'
import { SessionLease, type SessionLeaseAuthority } from './session-lease'
import { hostOwned, runHostReaction } from './control-context'
import { untilAdmitted } from './admission'
import { deliverTaskNotification } from './task-notification-delivery'
import { CollaborationWakeDeferredError } from '@superone/runtime/collaboration'
import { SessionLiveness } from './session-liveness'
import { hostPendingInteractions, trackHostInteraction } from './host-pending-interactions'
import { dispatchBackendSteer, isBackendSteerCommand } from './dispatch-backend-steer'
import { broadcastSessionSettings } from './session-settings-broadcast'
import { changeSessionPermissionMode } from './session-permission-mode'
import { runSessionRecapRequest, supportsSessionRecapHarness } from './session-recap'
import { requestSettingsPatch, selectionFieldsOf, sessionRequestSelection, voiceThreadSettings, withoutSupersededRequestSelections, withoutSupersededSelections, withSessionSelections, type PendingSessionRequest, type SelectionField } from './session-request-selection'
import type {
  AgentEvent,
  AgentStatus,
  ChatMessage,
  CodexGoal,
  CodexGoalStatus,
  CodexRunResult,
  CodexUsageInfo,
  ContextUsageInfo,
  McpServerInfo,
  ModelChangeMeta,
  PermissionMode,
  QuestionAnnotations,
  QueuedMessagesChangedEvent,
  RemoteActiveProvider,
  RewindFilesResult,
  SandboxInfo,
  SandboxMode,
  SendMessageRequest,
  SessionGoal,
} from '@superone/shared/agent-types'
import { HARNESS_CAPABILITIES } from '@superone/shared/harness/harness-capabilities'
import { SESSION_TITLE_MAX_CHARS } from '@superone/shared/session-title'
import { lastCompletedMessageId } from '@superone/shared/session-activity'
import log from '../logger'
import { logWorktreeWrite } from '@superone/shared/session-worktree-log'
import { trace } from '../agent/event-trace'
import { getSandboxCapability } from '../sandbox-platform'
import {
  applyMessageEventToRuntime,
  buildUserMessage,
  extractFirstUserTitle,
  lastModelUsageSnapshot,
  type MessageSessionRuntime,
  type TaskProgressEntry,
} from '../agent/message-session-runtime'
import {
  applyCodexEventToRuntime,
  finalizeCodexAssistantMessage,
  type CodexSessionRuntime,
} from '../agent/codex-session-runtime'
import { renameSession as dbRenameSession } from '../db/db-sessions'
import { updateAcpAgentId as dbUpdateAcpAgentId } from './session-repo'
import { rejectSessionAgentsConfirm, resolveSessionAgentsConfirm } from './session-collaboration-confirm'
import { resolveMiniappCallConfirm, rejectMiniappCallConfirm } from '../mcp/miniapp-call-confirm'
import { resolveWebmcpTrustConfirm, rejectWebmcpTrustConfirm } from '../mcp/browser-webmcp-confirm'
import { forgetWebMcpSessionTrust } from '../mcp/webmcp-trust'
import { resolveConfigConfirm, rejectConfigConfirm } from '../mcp/config-tools'
import { resolveVideoConfirm, rejectVideoConfirm } from '../mcp/media-tools'
import { resolveSessionCleanupConfirm, rejectSessionCleanupConfirm } from '../mcp/session-archive-tools'
import { resolveAutomationConfirm, rejectAutomationConfirm } from '../mcp/automation-tools'
import { resolveWebhookConfirm, rejectWebhookConfirm } from '../mcp/webhook-confirm'
import { resolveBotConfirm, rejectBotConfirm } from '../mcp/bot-confirm'
import { resolveBotSecretConfirm, rejectBotSecretConfirm } from '../mcp/bot-secret-confirm'
import { resolveDeviceControlConfirm, rejectDeviceControlConfirm } from '../device-agent/control-confirm'
import { resolveComputerUseGrant, rejectComputerUseGrant } from '../computer-use/grant-request'
import { rejectMeshConfirmation, resolveMeshConfirmation } from './mesh-confirmation'
import { rejectTerminalCommandConfirm, resolveTerminalCommandConfirm } from '../mcp/terminal-command-confirm'
import { cancelInputRequestsForSession, claimInputRequestForSend, isInputRequestId, respondToInputRequest } from './input-requests'
import { forgetSessionTerminalCommandRules } from '@superone/runtime/terminal/session-rules'
import { nextEventSeq } from './event-seq'
import { notifySessionRecapForeground, notifySessionRecapSessionRemoved } from '../acp/acp-recap-focus'
import { asEffortLevel } from '@superone/acp/xai-config'
import { grokPromptIndexForUserMessage } from '@superone/acp/acp-xai-session-ops'
import { collectChangedMessageIds, shouldPersistSessionEvent } from './message-dirty'
import { messageDialectFor } from './message-dialect'
import {
  taskNotificationDisplayText,
  taskNotificationRequest,
} from './task-notification-queue'
import { isModelOnlyHostWake } from '@superone/shared/host-wake'
import { ensureShellPath, isShellPathReady } from '../shell-path'
import { checkoutRoot, isSameDirectory } from '../project-path'
import { buildModelFallbackMessage, modelFallbackSignature } from './model-fallback-notification'
import { buildPluginNoticeMessage, isPluginLogEvent } from './plugin-notice-message'
import { isSystemNoticeEvent } from '@superone/shared/system-notice'
import {
  SessionWorktreeRemovedError,
  type BackendCommand,
  type BackendStartOptions,
  type HarnessId,
  type PrewarmHint,
  type ProjectResources,
  type SendDelivery,
  type SendProviderOrigin,
  type Session as SessionContract,
  type SessionBackend,
  type SessionLifecycleEvent,
  type SessionSnapshot,
  type SessionStateChange,
  type SessionStatus,
  type SessionSendOptions,
  type TaskNotificationAdmissionOptions,
} from './types'

/** What `Session` learns about one send while the backend runs it. */
interface SendDeliveryState extends SendDelivery {
  delivered: boolean
  /** Assistant rows the backend opened for this send (`message_start`). */
  openedMessageIds: string[]
  /** The first `message_error` of this send, for backends that report failure by event. */
  error: string | null
}

export interface SessionConstructorOptions {
  leaseAuthority?: SessionLeaseAuthority
  id: string
  projectPath: string
  cwd: string
  providerId: string
  harnessId: HarnessId
  providerConfig: unknown
  backend: SessionBackend
  permissionMode?: PermissionMode
  sandboxInfo?: SandboxInfo
  effort?: SendMessageRequest['effort']
  model?: string
  codexServiceTier?: string | null
  codexPermissionPreset?: import('@superone/shared/agent-types').CodexPermissionPreset
  additionalDirectories?: string[]
  title?: string | null
  createdAt?: number
  gitBranch?: string | null
  missingWorktreePath?: string | null
  resumedProviderSessionId?: string
  initialMessages?: ChatMessage[]
  /** Receipt this process recorded before the session was disposed; restored history counts as read without one. */
  seenCompletedMessageId?: string | null
  initialTotalCostUsd?: number
  initialContextTokens?: number
  apiProviderId?: string | null
  acpAgentId?: string | null
  systemPromptAppend?: string
  unattended?: boolean
  homedir?: string
  getProjectResources?: (cwd: string) => ProjectResources
  /**
   * Project-level workspace folders. Keyed by projectPath, NOT cwd — a worktree
   * session has cwd !== projectPath, which is also why these stay out of the
   * cwd-keyed `ProjectResources`.
   */
  getProjectExtraDirs?: (projectPath: string) => string[]
  getBotAdditionalDirs?: () => string[]
  invalidateProjectResources?: (cwd: string) => void
  onStateChange?: (snapshot: SessionStateChange) => void
  onProviderSessionIdChange?: (sid: string, providerSessionId: string) => void
  /** Persist the read receipt. `''` is unread; a message id has been seen. */
  onSeenReceipt?: (sessionId: string, receipt: string | null) => void
  isBotControlled?: () => boolean
  getActiveProvider?: (harnessId: HarnessId, apiProviderId: string | null) => RemoteActiveProvider | null
  resolveProviderConfigForApiProvider?: (apiProviderId: string | null) => unknown
  getActiveDefaultApiProviderId?: (harnessId: HarnessId) => string | null
  awaitReviewBaseline?: (sessionId: string) => Promise<void> | undefined
  onBeforeInterrupt?: () => void
  /**
   * Side-chat marker. Persistence is already suppressed by SessionManager
   * withholding `onStateChange`; this flag exists so callers can tell an
   * ephemeral session apart without inspecting hooks (e.g. to avoid promoting
   * it to the project's active session on send).
   */
  ephemeral?: boolean
  /** See `SessionCreateOptions.firstTurnPreamble`. */
  firstTurnPreamble?: string
  /**
   * Context the host hands the next turn once, ahead of the message and hidden
   * from its bubble — a bot's pending run results. Called per send; returns
   * nothing when there is none.
   */
  takeTurnContext?: () => string | undefined
  pendingForkPreamble?: string | null
  onForkPreambleConsumed?: (sessionId: string) => void
  readMentionedSession?: (sessionId: string) => Promise<MentionedSessionData | null>
}

function agentIdFromConfig(config: unknown): string | null {
  if (!config || typeof config !== 'object') return null
  const id = (config as { agentId?: unknown }).agentId
  return typeof id === 'string' && id ? id : null
}

function withAgentId(config: unknown, agentId: string): unknown {
  const base = (config && typeof config === 'object') ? config as Record<string, unknown> : {}
  return { ...base, agentId }
}

function getDefaultSandbox(): SandboxInfo {
  const capability = getSandboxCapability()
  return { enabled: capability.defaultMode !== 'off', autoAllowBash: capability.defaultMode === 'auto' }
}

function coerceSandboxInfo(info: SandboxInfo): SandboxInfo {
  if (!info.enabled) return info
  if (getSandboxCapability().supportLevel === 'unsupported') return { enabled: false, autoAllowBash: false }
  return info
}

/**
 * Union the project's workspace folders into a caller-supplied directory set.
 *
 * Project folders lead so the result is stable regardless of what the caller
 * knew about; removal still propagates, because an emptied project contributes
 * nothing and the caller's own set is passed through untouched.
 */
function withProjectExtraDirs(
  projectExtraDirs: string[] | undefined,
  requested: readonly string[],
  botDirs?: readonly string[],
): string[] {
  if (!projectExtraDirs?.length && !botDirs?.length) return [...requested]
  return [...new Set([...(projectExtraDirs ?? []), ...(botDirs ?? []), ...requested])]
}

function sameStringArray(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false
  const as = [...a].sort()
  const bs = [...b].sort()
  for (let i = 0; i < as.length; i++) if (as[i] !== bs[i]) return false
  return true
}

export class Session implements SessionContract {
  readonly id: string
  readonly projectPath: string
  private _providerId: string
  readonly harnessId: HarnessId
  readonly createdAt: number
  /** Side chat: lives only in this process, never written to the SuperOne DB. */
  readonly ephemeral: boolean
  private readonly firstTurnPreamble: string | undefined
  private readonly takeTurnContext?: () => string | undefined
  /** Chosen by `prepareFirstTurnPreamble`, delivered by `flushFirstTurnPreamble`. */
  private pendingPreamble: string | null = null
  private pendingForkPreamble: string | null = null
  private activeForkPreamble: string | null = null
  private readonly onForkPreambleConsumed?: (sessionId: string) => void
  private readonly readMentionedSession?: (sessionId: string) => Promise<MentionedSessionData | null>

  private _cwd: string
  get cwd(): string { return this._cwd }

  private _gitBranch: string | null = null
  get gitBranch(): string | null { return this._gitBranch }

  private _missingWorktreePath: string | null = null
  get worktreeMissing(): boolean { return this._missingWorktreePath !== null }

  private backend: SessionBackend
  private providerConfig: unknown

  private _status: SessionStatus = 'idle'
  private _interruptPromise: Promise<boolean> | null = null
  /** Stream, settled status and voice call, from backend events — see `SessionLiveness`. */
  private readonly liveness = new SessionLiveness()
  private _sendChain: Promise<void> = Promise.resolve()
  private _currentMessageId: string | null = null
  private _computerUseTurnGeneration = 0
  private _computerUseTurnGenerations = new Map<string, number>()
  private _providerSessionId: string | null = null
  private _lastUserMessageAt: number | null = null
  private _lastEventAt = 0
  /** Mod clients attached through this session, so one whose device left can be detached. */
  private readonly modClients = new Set<string>()
  private _lastRuntimeActivityAt = Date.now()
  private _runtimeRelease: Promise<boolean> | null = null
  private _needsRebuild = false

  get lastEventAt(): number { return this._lastEventAt }
  /** Last agent event or user action; the stall and idle-release clock. */
  get lastRuntimeActivityAt(): number { return this._lastRuntimeActivityAt }

  private _messages: ChatMessage[] = []
  /** Message ids mutated since last successful persist. */
  private _dirtyMessageIds = new Set<string>()
  /** When true, next persist upserts all messages (still no DELETE-all). */
  private _forceFullPersist = false
  /**
   * Set when messages are removed (truncate/rewind). Allows empty-transcript
   * persist so session-repo can stale-delete orphans. Cleared only after a
   * successful save; retained on failure for retry.
   */
  private _needsStaleReconcile = false
  private _title: string | null = null
  /** Rename a new voice-only session from its first complete user utterance. */
  private _realtimeTitlePending = false
  private _totalCostUsd = 0
  private _contextTokens = 0
  private _taskProgress: Record<string, TaskProgressEntry> = {}
  /** Last announced model swap, so a retry loop cannot mint the same row twice. */
  private _lastModelFallbackSignature: string | null = null
  private _streamingTokensByMessageId: Record<string, { input: number; output: number }> = {}
  private _lastUsageByMessageId: Record<string, CodexUsageInfo | null> = {}

  private permissionMode: PermissionMode
  private sandboxInfo: SandboxInfo
  private effort: SendMessageRequest['effort']
  private model: string | undefined
  /** Effective set = project scope ∪ caller scope. Never assigned directly. */
  private additionalDirectories: string[]
  /**
   * The half of the directory set the caller owns (session `/add-dir`, harness
   * config scopes). Kept apart from the project's own folders so the effective
   * set can be recomputed every turn without a caller having to know about —
   * or resend — folders it never managed.
   */
  private callerScopedDirs: string[]
  private readonly getBotAdditionalDirs?: () => string[]
  private _apiProviderId: string | null = null
  private _acpAgentId: string | null = null
  private systemPromptAppend: string | undefined
  readonly unattended: boolean

  private homedir: string
  private getProjectResources?: (cwd: string) => ProjectResources
  private getProjectExtraDirs?: (projectPath: string) => string[]
  private invalidateProjectResources?: (cwd: string) => void
  private onStateChange?: (snapshot: SessionStateChange) => void
  private onProviderSessionIdChange?: (sid: string, providerSessionId: string) => void
  private getActiveProvider?: (harnessId: HarnessId, apiProviderId: string | null) => RemoteActiveProvider | null
  private resolveProviderConfigForApiProvider?: (apiProviderId: string | null) => unknown
  private getActiveDefaultApiProviderId?: (harnessId: HarnessId) => string | null
  private readonly awaitReviewBaseline?: SessionConstructorOptions['awaitReviewBaseline']
  private cancelReviewWait?: () => void
  private onBeforeInterrupt?: () => void

  private readonly shutdown = new SessionShutdown()
  private abortController: AbortController | null = null
  private backendStarted = false
  private realtimeSignalListeners = new Set<(event: AgentEvent) => void>()
  private voiceInterest = new RealtimeVoiceInterest(deviceId => this.lease.retainVoice(deviceId))

  hasRealtimeVoiceInterest(deviceId: string): boolean { return this.voiceInterest.active(deviceId) }

  retainRealtimeVoice(deviceId?: string): () => void {
    this.assertNotDisposed()
    return this.voiceInterest.retain(deviceId)
  }

  onRealtimeSignal(handler: (event: AgentEvent) => void): () => void {
    this.realtimeSignalListeners.add(handler)
    return () => { this.realtimeSignalListeners.delete(handler) }
  }

  private eventListeners = new Set<(e: AgentEvent, replay: boolean) => void>()
  /**
   * Interactions already announced as resolved. A response can be announced by
   * the backend, by a host confirm registry and by `announceResolved`; every
   * listener sees the first only.
   */
  private readonly resolvedInteractions = new Set<string>()
  private unsubs: Array<() => void> = []
  private _cachedInitReady: AgentEvent | null = null
  private _cachedWorktreeMissing: AgentEvent | null = null
  /** The open `runtime_handoff` wait, for readers that join during it. */
  private _cachedRuntimeHandoff: AgentEvent | null = null
  /** Last ACP catalog events — replayed for mini-window / late subscribers. */
  private _cachedAcpModels: AgentEvent | null = null
  private _cachedAcpModes: AgentEvent | null = null
  private _cachedAcpCommands: AgentEvent | null = null
  /** The Claude runtime's own command list; `init_ready` resets the menu to the catalog. */
  private _cachedSessionCommands: AgentEvent | null = null
  private _cachedSessionAgents: AgentEvent | null = null
  /**
   * Session-wide state the harness reports only when it changes. A subscriber
   * that arrives later (a reloaded window, a phone restoring after a gap) never
   * saw the event, so the last one is replayed.
   */
  private _cachedSessionGoal: Extract<AgentEvent, { type: 'session_goal' }> | null = null
  private _cachedSessionSchedules: AgentEvent | null = null
  private _cachedTodos: AgentEvent | null = null
  /**
   * Backend is compacting right now. Replayed as `status_indicator` so a
   * subscriber that arrives mid-compaction (mobile opening the session, a
   * mini-window) paints the indicator instead of waiting for the boundary.
   */
  private _compacting = false
  private _sleeping = false
  /**
   * The `/compact` bubble of a manual compaction in flight. The renderer drops
   * it together with the turn's (empty) assistant row once the boundary lands;
   * main mirrors that so a reload or a phone opening later sees the same
   * transcript instead of a stray "/compact" and a blank reply.
   */
  private _pendingCompactUserId = ''
  /**
   * Accumulated composer/status-bar settings. Replayed as agent_setting_change
   * and exposed on LiveSessionSnapshot.uiSettings so mini-window paints correctly.
   */
  private _uiSettings: import('@superone/shared/agent-types').SessionSettingsPatch = {}
  private _selectionRevision = 0
  /** Revision of the latest explicit pick per send-carried setting. */
  private _selectionPickedAt = new Map<SelectionField, number>()
  private _liveModelSwitch: Promise<void> | null = null
  private _pendingQueuedRequests = new Map<string, PendingSessionRequest>()
  /** User message ids of sends waiting in `_sendChain`, before their row is appended. */
  private _admittingSendIds = new Set<string>()
  /** The normal send the backend is running, until it settles (see `SendDelivery`). */
  private _delivery: SendDeliveryState | null = null
  /** Shared so concurrent ensureStarted callers await the same backend.start(). */
  private _startPromise: Promise<void> | null = null

  private _foregroundRefCount = 0
  /** Read receipt shared by every client; see `markSeen`. */
  private _seenCompletedMessageId: string | null = null
  private readonly onSeenReceipt?: (sessionId: string, receipt: string | null) => void
  private readonly isBotControlled?: () => boolean

  get seenCompletedMessageId(): string | null {
    return this._seenCompletedMessageId
  }

  /**
   * Record the latest completion as read. Desktop calls it through
   * `setForeground` (a displayed session is a read one, focused window or not,
   * matching the renderer's own unseen rule); the phone sends
   * `mark_session_seen` when the session is on screen in the foreground. Either
   * way the receipt goes out as `session_seen`, so the *other* client clears its
   * dot — and the receipt also rides on every `session_activity` summary.
   */
  markSeen(): void {
    if (this.recordSeen()) this.forwardEvent({ type: 'session_seen', messageId: this._seenCompletedMessageId })
  }

  markUnseen(): void {
    if (this.isBotControlled?.()) return
    const completed = lastCompletedMessageId(this._messages)
    if (!completed || this._seenCompletedMessageId !== completed) return
    this._seenCompletedMessageId = null
    this.persistSeenReceipt('')
    this.forwardEvent({ type: 'session_unseen' })
  }

  /** Silent half of `markSeen`; true when the receipt moved. */
  private recordSeen(): boolean {
    const next = lastCompletedMessageId(this._messages)
    if (next === this._seenCompletedMessageId) return false
    this._seenCompletedMessageId = next
    if (next) this.persistSeenReceipt(next)
    return true
  }

  /** `''` is unread. A missing callback (tests, ephemeral sessions) stores nothing. */
  private persistSeenReceipt(receipt: string): void {
    if (!this.onSeenReceipt) return
    try {
      this.onSeenReceipt(this.id, receipt)
    } catch (err) {
      log.warn('[Session] seen receipt persist failed:', err)
    }
  }

  /**
   * A session can be rendered in more than one place at once (e.g. a mosaic tile
   * and a mini window on the same session) — ref-count so unmounting one place
   * doesn't drop foreground status while another is still visible.
   *
   * Transitions 0↔>0 also drive ACP auto session-recap away/return tracking
   * (user switched chats), not whole-window OS focus.
   */
  setForeground(visible: boolean): void {
    const prev = this._foregroundRefCount
    this._foregroundRefCount = Math.max(0, this._foregroundRefCount + (visible ? 1 : -1))
    const next = this._foregroundRefCount
    if (prev === next) return
    if (next > 0) this.markSeen()
    if (!supportsSessionRecapHarness(this.harnessId)) return
    if (this._messages.length === 0) {
      if (prev > 0 && next === 0) {
        notifySessionRecapSessionRemoved(this.id)
      }
      return
    }
    if (prev > 0 && next === 0) {
      notifySessionRecapForeground(this.id, false)
    } else if (prev === 0 && next > 0) {
      notifySessionRecapForeground(this.id, true)
    }
  }

  hasActiveRuntime(): boolean {
    return this.backend.hasActiveRuntime()
  }

  runtimeAccountId(): string | null {
    return this.backend.runtimeAccountId?.() ?? null
  }

  isRuntimeIdle(now: number, timeoutMs: number, opts?: { includeForeground?: boolean }): boolean {
    return this.runtimeIdleBlocker(now, timeoutMs, opts) === null
  }

  runtimeIdleBlocker(now: number, timeoutMs: number, opts?: { includeForeground?: boolean }): string | null {
    if (!this.hasActiveRuntime()) return 'no runtime'
    if (this._foregroundRefCount > 0 && !opts?.includeForeground) return 'foreground'
    if (this.isStreaming()) return 'streaming'
    // A quiet voice call is still a call; releasing the runtime would hang it up.
    if (this.liveness.realtimeActive) return 'realtime voice'
    if (this.voiceInterest.active()) return 'voice'
    if (this._pendingQueuedRequests.size > 0) return 'queued requests'
    if (this.backend.hasActiveBackgroundTasks?.()) return 'background tasks'
    if (this.backend.hasScheduledWakeups?.()) return 'scheduled wakeups'
    if (this.backend.getPendingInteractions().length > 0) return 'pending interactions'
    return now - this._lastRuntimeActivityAt >= timeoutMs ? null : 'recent activity'
  }

  async releaseRuntime(reason: 'idle', afterRelease?: () => Promise<void>): Promise<boolean> {
    if (this._runtimeRelease) return this._runtimeRelease
    const release = (async () => {
      await this.backend.releaseRuntime(reason)
      // Whether the runtime survived is the authoritative answer, and it is only
      // knowable after the await. A backend can decline to release: Claude waits
      // on its old iterator, and a host wake (task notification / download
      // settle) reaches `backend.injectTaskNotification` without taking
      // `_runtimeRelease`, so a brand-new runtime with a live turn can exist by
      // the time this resolves. Clearing then would erase it.
      //
      // The mirror case needs no such care: no runtime means no stream, whatever
      // events the teardown flushed on the way out, and no terminal event will
      // ever arrive to correct a flag left set here.
      if (this.backend.hasActiveRuntime()) return false
      this.endRuntimeLiveness()
      await afterRelease?.()
      return true
    })()
    this._runtimeRelease = release
    try {
      return await release
    } finally {
      if (this._runtimeRelease === release) this._runtimeRelease = null
    }
  }

  private async waitForRuntimeRelease(): Promise<void> {
    await this._runtimeRelease
  }

  /**
   * The only place a backend runtime is replaced.
   *
   * Replacing the runtime destroys whatever stream was running on it, and no
   * backend reports that as a turn event — Claude's SDK iterator just reaches a
   * clean EOF (`claude-query.ts`, "loop ended normally"), which emits nothing.
   * Without clearing here the session would believe a killed stream is still
   * live and never release its runtime again.
   */
  private async rebuildBackend(): Promise<void> {
    this.endRuntimeLiveness()
    await ensureShellPath()
    await this.backend.rebuild(this.buildBackendStartOpts())
  }

  /** Tells every client what the dead runtime can no longer be doing. */
  private endRuntimeLiveness(): void {
    for (const event of this.liveness.endRuntime()) this.forwardEvent(event)
  }

  /** Sidebar liveness on every client; see `SessionLiveness`. */
  activityStatus(): AgentStatus {
    return this.liveness.status()
  }

  get realtimeActive(): boolean {
    return this.liveness.realtimeActive
  }

  private touchRuntimeActivity(): void {
    this._lastRuntimeActivityAt = Date.now()
  }

  readonly lease: SessionLease
  onLifecycle(handler: (event: SessionLifecycleEvent) => void): () => void { return this.lease.onLifecycle(handler) }

  /**
   * Composer withdraws when the worktree checkout is gone. Main process must
   * refuse new turns the same way — collab / mobile / automation otherwise
   * bypass the READ ONLY banner. Deletion of the directory is detected at
   * resume (`missingWorktreePath`), when a pane opens a live session
   * (`markWorktreeRemoved`), and by collaboration's DB-path check.
   */
  private rejectIfWorktreeRemoved(): SessionWorktreeRemovedError | null {
    if (!this._missingWorktreePath) return null
    return new SessionWorktreeRemovedError(this.id, this._missingWorktreePath)
  }

  private assertCanSend(providerOrigin: SendProviderOrigin): void {
    const worktreeErr = this.rejectIfWorktreeRemoved()
    if (worktreeErr) throw worktreeErr
    this.lease.assertSend(providerOrigin)
  }

  constructor(opts: SessionConstructorOptions) {
    this.id = opts.id
    this.lease = new SessionLease(opts.id, opts.leaseAuthority)
    this.projectPath = opts.projectPath
    this._cwd = opts.cwd
    this._providerId = opts.providerId
    this.harnessId = opts.harnessId
    this.ephemeral = opts.ephemeral ?? false
    this.firstTurnPreamble = opts.firstTurnPreamble
    this.takeTurnContext = opts.takeTurnContext
    this.pendingForkPreamble = opts.pendingForkPreamble?.trim() || null
    this.onForkPreambleConsumed = opts.onForkPreambleConsumed
    this.readMentionedSession = opts.readMentionedSession
    this.providerConfig = opts.providerConfig
    // Admission checks the caller's grant before each call; the runtime itself is host-owned.
    this.backend = hostOwned(opts.backend)
    // Idle task-notification flushes must take Session.send / _sendChain — never
    // backend.send alone (races status machine and concurrent user sends).
    this.backend.bindTaskNotificationSend?.(async (content, opts) => {
      await this.send(
        { ...taskNotificationRequest(content, opts), ...(opts?.clientMessageId ? { clientMessageId: opts.clientMessageId } : {}) },
        { providerOrigin: 'host' },
      )
    })
    this.permissionMode = opts.permissionMode ?? 'default'
    this.sandboxInfo = coerceSandboxInfo(opts.sandboxInfo ?? getDefaultSandbox())
    this.effort = opts.effort
    this.model = opts.model
    this.callerScopedDirs = [...(opts.additionalDirectories ?? [])]
    // Assigned before the seed below, which reads it.
    this.getProjectExtraDirs = opts.getProjectExtraDirs
    this.getBotAdditionalDirs = opts.getBotAdditionalDirs
    this.additionalDirectories = this.resolveEffectiveDirs()
    this.createdAt = opts.createdAt ?? Date.now()
    this._providerSessionId = opts.resumedProviderSessionId ?? null
    if (opts.initialMessages?.length) this._messages = [...opts.initialMessages]
    // No receipt means restored history is read, so a cold client does not treat
    // every old completion as new. Null is an explicit unread (a dispose in this
    // process, or `''` stored on the session). An id has been seen through it.
    this.onSeenReceipt = opts.onSeenReceipt
    this.isBotControlled = opts.isBotControlled
    this._seenCompletedMessageId = opts.seenCompletedMessageId !== undefined
      && !(opts.seenCompletedMessageId === null && opts.isBotControlled?.())
      ? opts.seenCompletedMessageId
      : lastCompletedMessageId(this._messages)
    if (opts.title) this._title = opts.title
    this._totalCostUsd = opts.initialTotalCostUsd ?? 0
    this._contextTokens = opts.initialContextTokens ?? 0
    this._gitBranch = opts.gitBranch ?? null
    this._missingWorktreePath = opts.missingWorktreePath ?? null
    this._apiProviderId = opts.apiProviderId ?? null
    this._acpAgentId = opts.acpAgentId ?? agentIdFromConfig(opts.providerConfig)
    this._uiSettings = {
      permissionMode: this.permissionMode,
      sandboxInfo: this.sandboxInfo,
      selectedModel: this.model ?? null,
      selectedEffort: this.effort ?? null,
      apiProviderId: this._apiProviderId,
      // Only seeded when a tier is actually known. Replays send `_uiSettings`
      // verbatim and the renderer reducer treats a present `null` as an explicit
      // "Fast off", so seeding null here would let a session main has never been
      // told about wipe the composer's Fast pick on every resume.
      ...(opts.codexServiceTier != null ? { selectedCodexServiceTier: opts.codexServiceTier } : {}),
      ...(opts.codexPermissionPreset ? { selectedCodexPermissionPreset: opts.codexPermissionPreset } : {}),
    }
    this.systemPromptAppend = opts.systemPromptAppend
    this.unattended = opts.unattended === true
    if (isAcpProtocolHarness(this.harnessId) && this._acpAgentId) {
      this.providerConfig = withAgentId(this.providerConfig, this._acpAgentId)
    }
    this.homedir = opts.homedir ?? ''
    this.getProjectResources = opts.getProjectResources
    this.invalidateProjectResources = opts.invalidateProjectResources
    this.onStateChange = opts.onStateChange
    this.onProviderSessionIdChange = opts.onProviderSessionIdChange
    this.getActiveProvider = opts.getActiveProvider
    this.resolveProviderConfigForApiProvider = opts.resolveProviderConfigForApiProvider
    this.getActiveDefaultApiProviderId = opts.getActiveDefaultApiProviderId
    this.awaitReviewBaseline = opts.awaitReviewBaseline
    this.onBeforeInterrupt = opts.onBeforeInterrupt

    this.unsubs.push(this.backend.onEvent((e) => {
      const forwarded = this.forwardEvent(e)
      if (e.type === 'runtime_handoff') this._cachedRuntimeHandoff = e.waiting ? forwarded : null
    }))
    this.unsubs.push(this.backend.onProviderSessionId((id) => {
      if (this._providerSessionId === id) return
      this._providerSessionId = id
      try { this.onProviderSessionIdChange?.(this.id, id) } catch (err) {
        log.warn('[Session] onProviderSessionIdChange hook error:', err)
      }
      // Draft sessions are not in DB until the first message; re-persist when we
      // already have transcript so a late-arriving provider id is not lost.
      if (this._messages.length > 0) this.notifyStateChange()
    }))
    this.unsubs.push(this.backend.onPermissionModeApplied((mode) => {
      if (this.permissionMode === mode) return
      trace('permission.flow', 'session_mode_synced_from_backend', { sid: this.id, prev: this.permissionMode, next: mode })
      this.permissionMode = mode
      this.mergeUiSettings({ permissionMode: mode })
      this.forwardEvent({ type: 'permission_mode_change', mode })
      this.forwardEvent({ type: 'agent_setting_change', patch: { permissionMode: mode } } as AgentEvent)
    }))
    this.emitInitReady()
    if (this._missingWorktreePath) this.emitWorktreeMissing(this._cwd)
  }

  private emitWorktreeMissing(fallbackCwd: string): void {
    this._cachedWorktreeMissing = this.forwardEvent({
      type: 'worktree_missing',
      worktreePath: this._missingWorktreePath!,
      fallbackCwd,
    } as AgentEvent)
  }

  /**
   * The worktree was deleted under a live session. Go read-only as a resume
   * would, and stop the turn: the withdrawn composer no longer shows a pending
   * permission or question, so one left open hangs in the sidebar forever, and
   * approving it would only run a tool in a deleted cwd. `_cwd` stays the
   * worktree path so the persisted row still records it.
   */
  async markWorktreeRemoved(): Promise<void> {
    if (this._status === 'disposed' || this._missingWorktreePath) return
    if (this._cwd === this.projectPath) return
    this._missingWorktreePath = this._cwd
    this.emitWorktreeMissing(this.projectPath)
    await runHostReaction(() => this.interrupt())
  }

  get providerId(): string {
    return this._providerId
  }

  get snapshot(): SessionSnapshot {
    const isWorktree = this._cwd !== this.projectPath
    return {
      id: this.id,
      projectPath: this.projectPath,
      cwd: this.cwd,
      providerId: this.providerId,
      harnessId: this.harnessId,
      status: this._status,
      providerSessionId: this._providerSessionId,
      currentMessageId: this._currentMessageId,
      createdAt: this.createdAt,
      lastUserMessageAt: this._lastUserMessageAt,
      lastEventAt: this._lastEventAt,
      messages: this._messages,
      totalCostUsd: this._totalCostUsd,
      contextTokens: this._contextTokens,
      title: this.computeTitle(),
      isWorktree,
      worktreePath: isWorktree ? this._cwd : null,
      gitBranch: this._gitBranch,
      worktreeMissing: this._missingWorktreePath !== null,
      apiProviderId: this._apiProviderId,
      acpAgentId: this._acpAgentId,
      selectedModel: this.model ?? null,
      selectedEffort: this.effort ?? null,
    }
  }

  getApiProviderId(resolveDefault = false): string | null {
    return this._apiProviderId ?? (resolveDefault ? this.getActiveDefaultApiProviderId?.(this.harnessId) ?? null : null)
  }

  setApiProviderId(apiProviderId: string | null): void {
    this.lease.assertMutation()
    this.assertNotDisposed()
    if (this._apiProviderId === apiProviderId) return
    if (this.harnessId === 'codex') assertCodexAccountSwitchAllowed(this._apiProviderId, apiProviderId, this._messages.length > 0 || this.isStreaming())
    if (this.harnessId === 'acp-antigravity') assertAntigravityAccountSwitchAllowed(this._apiProviderId, apiProviderId, this._messages.length > 0 || this.isStreaming())
    const nextConfig = this.resolveProviderConfigForApiProvider?.(apiProviderId)
    this._apiProviderId = apiProviderId
    if (this.resolveProviderConfigForApiProvider) {
      this.providerConfig = nextConfig
      this.applyAcpAgentToConfig()
    }
    this._needsRebuild = true
    this.notifyStateChange()
    const resolvedProvider = this.getActiveProvider?.(this.harnessId, apiProviderId) ?? null
    this.mergeUiSettings({ apiProviderId, apiProvider: resolvedProvider })
    this.forwardEvent({
      type: 'agent_setting_change',
      patch: { apiProviderId, apiProvider: resolvedProvider },
    } as AgentEvent)
  }

  private snapEffectiveApiProviderId(): void {
    if (this._apiProviderId !== null) return
    if (!this.getActiveDefaultApiProviderId) return
    const id = this.getActiveDefaultApiProviderId(this.harnessId)
    if (!id) return
    const nextConfig = this.resolveProviderConfigForApiProvider?.(id)
    this._apiProviderId = id
    if (this.resolveProviderConfigForApiProvider) {
      const effectiveNextConfig =
        isAcpProtocolHarness(this.harnessId) && this._acpAgentId
          ? withAgentId(nextConfig, this._acpAgentId)
          : nextConfig
      let changed = false
      try {
        changed = JSON.stringify(this.providerConfig) !== JSON.stringify(effectiveNextConfig)
      } catch {
        changed = true
      }
      if (changed) {
        this.providerConfig = effectiveNextConfig
        this._needsRebuild = true
      }
    }
    this.notifyStateChange()
    const resolvedProvider = this.getActiveProvider?.(this.harnessId, id) ?? null
    this.forwardEvent({
      type: 'agent_setting_change',
      patch: { apiProviderId: id, apiProvider: resolvedProvider },
    } as AgentEvent)
  }

  async send(request: SendMessageRequest, opts?: SessionSendOptions): Promise<DuplicateSend | void> {
    const providerOrigin = opts?.providerOrigin ?? 'local'
    this.assertNotDisposed()
    this.assertCanSend(providerOrigin)
    if (this._interruptPromise) throw Object.assign(new Error('Session is still stopping'), { code: 'failed_precondition' })
    const clientMessageId = request.clientMessageId
    if (clientMessageId && this.sendAlreadyTaken(clientMessageId)) {
      // A Resend from a client that missed the retry: the host already has this
      // message, so it is held, not run again.
      log.info('[Session] duplicate send ignored sid=%s clientMessageId=%s', this.id, clientMessageId)
      opts?.onAccepted?.({ duplicate: true })
      return { duplicate: true }
    }
    // A submitted agent-output form claims its request before the message is admitted.
    request = claimInputRequestForSend(this.id, request)
    admitTurnAttachments(request.content, request.images)
    this.touchRuntimeActivity()
    request = this.prepareFirstTurnPreamble(request)
    request = this.prependTurnContext(request)
    const isQueued = (request.priority === 'next' || request.priority === 'later') && this.isStreaming()
    // Admission revision of a queued send. Promoted to the normal path, it runs
    // only after the current turn and may meet newer picks by then.
    let queuedAt: number | undefined
    if (isQueued) {
      this.assertNotDisposed()
      queuedAt = this._selectionRevision
      // Stage the caller half first so the check below — and the normal path,
      // if we fall through to it — both see what this request actually asks for.
      if (request.additionalDirs !== undefined) {
        this.callerScopedDirs = [...request.additionalDirs]
      }
      // A queued send rides the in-flight backend, whose roots are fixed for the
      // turn, and the backend flushes its own queue at turn end without coming
      // back through here. Flagging a rebuild would therefore land one turn too
      // late, so a changed root set takes the existing promote-to-normal path.
      const queuedDirsChanged = this.dirsReachBackend() && !sameStringArray(this.resolveEffectiveDirs(), this.additionalDirectories)
      // Claude restarts the runtime to apply an effort change, so that send cannot
      // ride the in-flight process. Codex applies effort in place. ACP reasoning
      // effort is a live session mode; the Claude-shaped `effort` on a Grok send
      // is filled from `selectedEffort` and is not a change of that mode.
      const queuedEffort = sessionRequestSelection(this.harnessId, request).effort
      const queuedEffortChanged = this.effortChangeRestartsRuntime() && queuedEffort !== undefined && queuedEffort !== this.effort
      if (!this.backendStarted) {
        log.warn('[Session] queued send before backend start sid=%s — promoting to normal send', this.id)
      } else if (this._needsRebuild) {
        log.info('[Session] queued send promoted to normal send sid=%s (pending rebuild)', this.id)
      } else if (queuedDirsChanged) {
        log.info('[Session] queued send promoted to normal send sid=%s (workspace roots changed)', this.id)
      } else if (queuedEffortChanged) {
        log.info('[Session] queued send promoted to normal send sid=%s (effort changed)', this.id)
      } else {
        if (request.clientMessageId) {
          this._pendingQueuedRequests.set(request.clientMessageId, { request, providerOrigin, selectionRevision: queuedAt })
          this.emitQueuedMessages()
        }
        const delivery = this.createSendDelivery(request, opts?.onInputAccepted)
        try {
          this.flushFirstTurnPreamble()
          opts?.onAccepted?.()
          await this._liveModelSwitch
          const outbound = await this.outboundRequest(request)
          await this.backend.send(outbound, delivery)
        } catch (error) {
          if (!delivery.delivered) this.recordSendFailure(request, error)
          throw error
        }
        return
      }
    }
    const prev = this._sendChain
    let release!: () => void
    this._sendChain = new Promise<void>((r) => { release = r })
    if (clientMessageId) this._admittingSendIds.add(clientMessageId)
    try {
      // The validated request now has a place in this session's send queue.
      opts?.onAccepted?.()
      await prev.catch(() => {})
      await this.waitForRuntimeRelease()
      this.assertNotDisposed()
      this.assertCanSend(providerOrigin)
      // A settings change already accepted reaches the runtime before this turn.
      await this._liveModelSwitch
      this.assertNotDisposed()
      if (queuedAt !== undefined) {
        const admittedAt = queuedAt
        request = withoutSupersededRequestSelections(request, (field) => (this._selectionPickedAt.get(field) ?? 0) > admittedAt)
      }
      const effortChanged = this.applyRequestSelection(request)
      // The project's workspace folders are re-applied here rather than trusted
      // from the caller. A renderer that has not hydrated them — a detached
      // session window, a promoted draft, a mini-app-opened project — would
      // otherwise send a set without them, which reads as a removal and both
      // revokes the agent's access and rebuilds the backend for nothing.
      if (request.additionalDirs !== undefined) this.callerScopedDirs = [...request.additionalDirs]
      const nextDirs = this.resolveEffectiveDirs()
      const dirsChanged = this.dirsReachBackend() && !sameStringArray(nextDirs, this.additionalDirectories)
      if (request.ultracode !== undefined) this.setUltracode(request.ultracode)
      if (request.claudeFastMode !== undefined) this.setClaudeFastMode(request.claudeFastMode)
      this.additionalDirectories = nextDirs
      this.appendUserMessage(request, providerOrigin)
      if (queuedAt !== undefined && request.clientMessageId) {
        this.forwardEvent({ type: 'queued_message_consumed', clientMessageId: request.clientMessageId })
      }
      const delivery = this.createSendDelivery(request, opts?.onInputAccepted)
      // Stable notifications must not attribute a backend continuation's
      // output during preparation to input that has not been submitted yet.
      if (!opts?.beforeInput) this._delivery = delivery
      try {
        this.liveness.beginSend()
        this.snapEffectiveApiProviderId()
        const needsRebuild = this._needsRebuild
        let dirsNeedRebuild = dirsChanged
        if (dirsChanged && this.backendStarted && !effortChanged && !needsRebuild) {
          const applied = (await this.backend.setAdditionalDirectories?.(this.additionalDirectories)) ?? false
          dirsNeedRebuild = !applied
        }
        if (this.backendStarted && (effortChanged || dirsNeedRebuild || needsRebuild)) {
          log.info('[Session] rebuilding backend sid=%s effortChanged=%s dirsChanged=%s needsRebuild=%s', this.id, effortChanged, dirsChanged, needsRebuild)
          await this.rebuildBackend()
          this._needsRebuild = false
        } else {
          await this.ensureStarted()
          // Codex snapshots its MCP tool set when the thread starts — including at prewarm,
          // before a first-turn @-mention can register app tools. The just-adopted prewarmed
          // thread is then stale, so rebuild to re-establish the connection on a fresh snapshot.
          // Claude's in-process MCP server reflects the live tool set, so it needs no rebuild.
          if (needsRebuild && this.harnessId === 'codex') {
            log.info('[Session] rebuilding codex backend post-start to pick up tools registered before first send sid=%s', this.id)
            await this.rebuildBackend()
          }
          this._needsRebuild = false
        }
        this.assertNotDisposed()
        this.assertCanSend(providerOrigin)
        const outbound = await this.outboundRequest(request)
        // The before-image starts on user_message_appended, in parallel with startup.
        // Do not let the backend write until that image has been sealed.
        const baseline = !isModelOnlyHostWake(request) && this.awaitReviewBaseline?.(this.id)
        if (baseline) {
          const stopped = new Promise<never>((_, reject) => {
            this.cancelReviewWait = () => reject(new Error('Send interrupted during review preparation'))
          })
          try {
            await Promise.race([baseline, stopped])
          } finally {
            this.cancelReviewWait = undefined
          }
        }
        this.assertNotDisposed()
        this.assertCanSend(providerOrigin)
        opts?.beforeInput?.()
        this._delivery = delivery
        this._status = 'streaming'
        try {
          this.flushFirstTurnPreamble()
          await this.backend.send(outbound, delivery)
          if (this.activeForkPreamble) {
            this.activeForkPreamble = null
            try { this.onForkPreambleConsumed?.(this.id) } catch (err) {
              log.warn('[Session] onForkPreambleConsumed hook error:', err)
            }
          }
        } finally {
          if ((this._status as SessionStatus) !== 'disposed') this._status = 'ended'
        }
        // A backend that reports a failed start by event rather than by throwing.
        if (!delivery.delivered && delivery.error !== null) {
          this.recordSendFailure(request, delivery.error, delivery.openedMessageIds)
        }
        if (opts?.onInputAccepted && !delivery.delivered) {
          throw new Error(delivery.error ?? `Session ${this.id} did not accept the notification input`)
        }
      } catch (error) {
        // Delivered input is held: a resend could run the task twice.
        if (!delivery.delivered) {
          if (this.activeForkPreamble) {
            this.pendingForkPreamble ??= this.activeForkPreamble
            this.activeForkPreamble = null
          }
          this.recordSendFailure(request, error, delivery.openedMessageIds)
        } else {
          this.activeForkPreamble = null
        }
        throw error
      } finally {
        if (this._delivery === delivery) this._delivery = null
      }
    } finally {
      if (clientMessageId) this._admittingSendIds.delete(clientMessageId)
      this.liveness.endSend()
      release()
    }
  }

  /**
   * Agent output proves the running send was delivered even if its backend
   * never said so; lifecycle rows and errors are remembered for a send that
   * was not.
   */
  private observeDelivery(event: AgentEvent): void {
    const delivery = this._delivery
    if (!delivery || delivery.delivered) return
    if (event.type === 'message_start') {
      if (event.message.role === 'assistant') delivery.openedMessageIds.push(event.message.id)
      return
    }
    // A late event of the turn before belongs to that turn, not to this send.
    const messageId = 'messageId' in event && typeof event.messageId === 'string' ? event.messageId : null
    if (messageId !== null && !delivery.openedMessageIds.includes(messageId)) return
    if (isAgentOutputEvent(event)) delivery.onInputAccepted()
    else if (event.type === 'message_error') delivery.error ??= event.error
  }

  /**
   * Delivery state of one send. `runDeferred` serves a send the backend
   * parked in its own queue: when the backend runs it, its events are
   * attributed to it, and a failure before its input was handed over is
   * recorded on its row, as for a send that runs at once.
   */
  private createSendDelivery(request: SendMessageRequest, onInputAccepted?: () => void): SendDeliveryState {
    const state: SendDeliveryState = {
      delivered: false,
      openedMessageIds: [],
      error: null,
      onInputAccepted: () => {
        if (state.delivered) return
        state.delivered = true
        onInputAccepted?.()
      },
      ...(request.priority === 'next' || request.priority === 'later' ? {} : { assertControl: this.lease.captureMutation() }),
      runDeferred: async (run) => {
        this._delivery = state
        let failed = false
        let failure: unknown
        try {
          await run()
        } catch (error) {
          failed = true
          failure = error
        } finally {
          if (this._delivery === state) this._delivery = null
        }
        if (!state.delivered && (failed || state.error !== null)) {
          this.recordSendFailure(request, failed ? failure : state.error, state.openedMessageIds)
        }
        if (failed) throw failure
      },
    }
    return state
  }

  /** Whether the user message `id` was already admitted, queued, answered or is running. */
  private sendAlreadyTaken(id: string): boolean {
    return this._admittingSendIds.has(id)
      || this._pendingQueuedRequests.has(id)
      || this._messages.some((m) => m.id === id && !m.metadata?.sendFailure)
  }

  async interrupt(): Promise<boolean> {
    this.lease.assertMutation()
    if (this._status === 'disposed') return false
    if (this.cancelReviewWait) {
      this.cancelReviewWait()
      return true
    }
    if (this._interruptPromise) return this._interruptPromise
    // Not `_status`-only: a continuation turn runs with `_status === 'ended'`,
    // and refusing here is what let the agent keep streaming past Stop.
    // Child/voice/View approvals can also wait while their root is idle.
    const wasStreaming = this.isStreaming()
    if (!wasStreaming && this.backend.getPendingInteractions().length === 0) return false
    this.touchRuntimeActivity()
    const prev = this._status
    const generation = this.liveness.streamGeneration
    this._status = 'interrupting'
    // Codex 149 persists queued submissions and pauses them after interruption.
    // Keep the host-side transcript entries so the user can resume or delete them.
    if (this.harnessId !== 'codex') this._pendingQueuedRequests.clear()
    try {
      this.onBeforeInterrupt?.()
    } catch (err) {
      log.warn('[Session] onBeforeInterrupt hook error:', err)
    }
    const stop = this.finishInterrupt(wasStreaming, prev, generation, this._sendChain)
    this._interruptPromise = stop
    try {
      return await stop
    } finally {
      this._interruptPromise = null
    }
  }

  private async finishInterrupt(wasStreaming: boolean, prev: SessionStatus, generation: number, sending: Promise<void>): Promise<boolean> {
    try {
      await this.backend.interrupt()
      if (wasStreaming) await this.waitForInterruptedRun(generation, sending)
    } catch (err) {
      // A failed cancellation is not proof that the run ended. Keep liveness
      // and propagate the failure so the controller can offer Stop again.
      if ((this._status as SessionStatus) !== 'disposed') this._status = prev
      throw err
    }
    if ((this._status as SessionStatus) !== 'disposed') {
      this._status = wasStreaming ? (prev === 'starting' ? 'idle' : 'ended') : prev
    }
    this.liveness.endRunIfCurrent(generation)
    void this.clearComputerUseVisuals('interrupt')
    return true
  }

  private waitForInterruptedRun(generation: number, sending: Promise<void>): Promise<void> {
    // Harness cancellation may acknowledge delivery before its terminal event.
    // Startup can instead end with no output; the admitted send settling covers
    // that case. A newer provider run belongs to a different stop decision.
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        unsubscribe()
        reject(new Error('The agent has not confirmed the stop. Try again.'))
      }, 12_000)
      const check = () => {
        if (this.liveness.streamGeneration === generation && this.activityStatus() === 'streaming') return
        clearTimeout(timer)
        unsubscribe()
        resolve()
      }
      const unsubscribe = () => { this.eventListeners.delete(check) }
      this.eventListeners.add(check)
      void sending.then(check, check)
      check()
    })
  }

  async startRealtimeVoice(request: import('@superone/shared/agent-types').RealtimeVoiceStartRequest): Promise<void> {
    this.lease.assertMutation()
    this.assertNotDisposed()
    if (this.harnessId !== 'codex' || !this.backend.startRealtimeVoice) {
      throw new Error('Realtime voice is not supported by this agent.')
    }
    // A cold session starts its backend while the optional realtime timeline is
    // loading. Share that startup instead of mistaking it for an active turn.
    if (this._status === 'starting') await this.ensureStarted()
    if (this.isStreaming()) throw new Error('Wait for the current turn to finish before starting voice.')
    await this.waitForRuntimeRelease()
    this.lease.assertMutation()
    assertVoiceAccount(this.getApiProviderId(true), request.selection?.apiProviderId)
    this.snapEffectiveApiProviderId()
    this.broadcastSettingsPatch(voiceThreadSettings(request))
    if (request.additionalDirs !== undefined) this.callerScopedDirs = [...request.additionalDirs]
    const nextDirs = this.resolveEffectiveDirs()
    const dirsChanged = this.dirsReachBackend() && !sameStringArray(nextDirs, this.additionalDirectories)
    this.additionalDirectories = nextDirs
    if ((dirsChanged || this._needsRebuild) && this.backendStarted) {
      const applied = !this._needsRebuild && ((await this.backend.setAdditionalDirectories?.(this.additionalDirectories)) ?? false)
      if (!applied) await this.rebuildBackend()
    }
    const shouldTitleFromFirstUtterance = this._title === null && this._messages.length === 0
    await this.ensureStarted()
    this._needsRebuild = false
    this.assertNotDisposed()
    this.lease.assertMutation()
    await this.backend.startRealtimeVoice(request)
    if (shouldTitleFromFirstUtterance && this._title === null && this._messages.length === 0) {
      this._realtimeTitlePending = true
    }
    // A voice-only conversation has no SuperOne messages yet, but it is still a
    // durable product session because Codex has now created/attached its thread.
    this.notifyStateChange(true)
  }

  async stopRealtimeVoice(): Promise<void> {
    this.lease.assertMutation()
    if (this._status === 'disposed') return
    await this.backend.stopRealtimeVoice?.()
  }

  async getRealtimeTimeline(): Promise<import('@superone/shared/agent-types').RealtimeTimelineResult> {
    this.assertNotDisposed()
    if (this.harnessId !== 'codex' || !this.backend.getRealtimeTimeline) {
      return { segments: [], threadMessages: [], activeRealtimeSessionId: null, hasTimeline: false }
    }
    await this.waitForRuntimeRelease()
    await this.ensureStarted()
    return this.backend.getRealtimeTimeline()
  }

  async requestSessionRecap(auto: boolean): Promise<boolean> {
    return runSessionRecapRequest(auto, {
      id: this.id,
      harnessId: this.harnessId,
      status: this._status,
      messageCount: this._messages.length,
      lease: this.lease,
      backend: this.backend,
    })
  }

  async setPermissionMode(mode: PermissionMode): Promise<void> {
    this.lease.assertMutation()
    this.assertNotDisposed()
    this.touchRuntimeActivity()
    const patch = await changeSessionPermissionMode(mode, {
      id: this.id, harnessId: this.harnessId, permissionMode: this.permissionMode,
      sandboxInfo: this.sandboxInfo, status: this._status,
      backendStarted: this.backendStarted, backend: this.backend,
    })
    if (!patch) return
    this.permissionMode = patch.permissionMode ?? mode
    this.markSelectionPicked(selectionFieldsOf(patch))
    this.mergeUiSettings(patch)
    this.forwardEvent({ type: 'permission_mode_change', mode: this.permissionMode })
    this.forwardEvent({ type: 'agent_setting_change', patch } as AgentEvent)
  }

  async setSandboxMode(mode: SandboxMode): Promise<SandboxInfo> {
    this.lease.assertMutation()
    this.assertNotDisposed()
    this.touchRuntimeActivity()
    if (mode !== 'off') {
      const capability = getSandboxCapability()
      if (capability.supportLevel === 'unsupported') {
        throw new Error(capability.unsupportedReason ?? '当前平台不支持沙盒')
      }
    }
    const next: SandboxInfo = {
      enabled: mode !== 'off',
      autoAllowBash: mode === 'auto',
    }
    if (
      this.sandboxInfo.enabled === next.enabled &&
      this.sandboxInfo.autoAllowBash === next.autoAllowBash
    ) {
      return this.sandboxInfo
    }
    const prev = this.sandboxInfo
    this.sandboxInfo = next
    this.mergeUiSettings({ sandboxInfo: next })
    if (this.backendStarted) {
      try {
        await this.backend.setSandbox(next)
      } catch (err) {
        this.sandboxInfo = prev
        this.mergeUiSettings({ sandboxInfo: prev })
        log.warn('[Session] backend.setSandbox failed:', err)
        throw err
      }
    }
    this.forwardEvent({ type: 'agent_setting_change', patch: { sandboxInfo: next } } as AgentEvent)
    return this.sandboxInfo
  }

  async setModel(model: string, opts?: { contextWindow?: number }): Promise<void> {
    this.lease.assertMutation()
    this.assertNotDisposed()
    this.touchRuntimeActivity()
    this.model = model
    // Always push: ACP may already have a prewarmed runtime before backendStarted flips.
    try {
      await this.backend.setModel(model, opts)
    } catch (err) {
      log.warn('[Session] backend.setModel failed:', err)
      if (opts?.contextWindow != null) throw err
    }
  }

  /**
   * Switches a warm runtime to the host's model. Switches run in order, and
   * `send` waits for them, so a turn never starts on the previous model. A
   * runtime that refused keeps its old model; it restarts on the host's choice.
   */
  private switchLiveModel(model: string): Promise<void> {
    const push = (this._liveModelSwitch ?? Promise.resolve())
      .then(() => this.backend.setModel(model))
      .catch((err) => {
        log.warn('[Session] backend.setModel failed sid=%s, rebuilding on next send:', this.id, err)
        if (this.backendStarted) this._needsRebuild = true
      })
      .finally(() => { if (this._liveModelSwitch === push) this._liveModelSwitch = null })
    this._liveModelSwitch = push
    return push
  }

  async setSessionMode(modeId: string): Promise<void> {
    this.lease.assertMutation()
    this.assertNotDisposed()
    this.touchRuntimeActivity()
    // Always push: Grok effort (session/set_model + reasoningEffort) must apply on
    // prewarmed runtimes even when ensureStarted has not flipped backendStarted yet.
    try {
      await this.backend.setSessionMode(modeId)
    } catch (err) {
      log.warn('[Session] backend.setSessionMode failed mode=%s:', modeId, err)
    }
  }

  /**
   * Broadcast a generic settings patch to all listeners (multi-window sync).
   *
   * Codex model picks also update the durable selection before the next send.
   * Other harness-specific settings are forwarded through the UI snapshot.
   */
  broadcastSettingsPatch(patch: import('@superone/shared/agent-types').SessionSettingsPatch): void {
    this.lease.assertMutation()
    // An explicit pick is newer than any turn already queued with its own.
    this.markSelectionPicked(selectionFieldsOf(patch))
    broadcastSessionSettings(patch, {
      harnessId: this.harnessId,
      setSelectedSettings: (settings) => this.setSelectedSettings(settings),
      setCodexSelection: (selection) => { void this.backend.setCodexSelection?.(selection) },
      mergeUiSettings: (settings) => this.mergeUiSettings(settings),
      forwardEvent: (event) => { this.forwardEvent(event) },
    })
    // Fast is a durable field that `setSelectedSettings` does not cover.
    if (patch.selectedCodexServiceTier !== undefined) this.notifyStateChange()
    // Clearing the OpenCode agent follows the provider's own default again. A
    // running runtime keeps the last agent it was given, so only a fresh one
    // (taken by the next send, never the running turn) lets it go.
    if (patch.openCodeAgentId === null && this.backendStarted) this._needsRebuild = true
  }

  setSelectedSettings(opts: { model?: string | null; effort?: SendMessageRequest['effort'] | null; ultracode?: boolean; claudeFastMode?: boolean; mode?: string | null; contextWindow?: number | null }): void | Promise<void> {
    this.lease.assertMutation()
    this.assertNotDisposed()
    this.markSelectionPicked([
      ...(opts.model !== undefined ? ['model' as const] : []),
      ...(opts.effort !== undefined ? ['effort' as const] : []),
    ])
    if (opts.ultracode !== undefined) this.setUltracode(opts.ultracode)
    if (opts.claudeFastMode !== undefined) this.setClaudeFastMode(opts.claudeFastMode)
    const applyWindow = opts.contextWindow != null && Number.isFinite(opts.contextWindow)
    let changed = false
    let modelSwitch: Promise<void> | undefined
    if (opts.model !== undefined) {
      const next = opts.model ?? undefined
      if (this.model !== next) {
        this.model = next
        changed = true
        // A warm backend keeps its own model; a send that omits one runs on it.
        // Codex receives picks through `setCodexSelection` instead. A cleared
        // model has no live equivalent, so the runtime restarts on its default.
        if (this.harnessId !== 'codex') {
          if (next && !applyWindow) modelSwitch = this.switchLiveModel(next)
          else if (!next && this.backendStarted) this._needsRebuild = true
        }
      }
    }
    if (opts.effort !== undefined) {
      const next = (opts.effort ?? undefined) as SendMessageRequest['effort']
      if (this.effort !== next) {
        this.effort = next
        changed = true
        if (this.backendStarted) this._needsRebuild = true
      }
    }
    if (opts.mode !== undefined && opts.mode) {
      this.mergeUiSettings({ selectedAcpModeId: opts.mode })
      void this.setSessionMode(opts.mode)
    }
    if (!changed && opts.mode === undefined && !applyWindow) return
    if (changed || opts.mode !== undefined) {
      const patch: import('@superone/shared/agent-types').SessionSettingsPatch = {
        selectedModel: this.model ?? null,
        selectedEffort: this.effort ?? null,
        ...(opts.mode ? { selectedAcpModeId: opts.mode } : {}),
      }
      this.mergeUiSettings(patch)
      this.forwardEvent({
        type: 'agent_setting_change',
        selectedModel: this.model ?? null,
        selectedEffort: this.effort ?? null,
        patch,
      })
      if (changed) this.notifyStateChange()
    }
    if (applyWindow) {
      if (!this.model) throw new Error('ACP model is not selected')
      return this.setModel(this.model, { contextWindow: opts.contextWindow as number })
    }
    return modelSwitch
  }

  /** Session choice; the SDK separately reports availability and applied Fast state. */
  private setClaudeFastMode(enabled: boolean): void {
    if (this._uiSettings.claudeFastMode === enabled) return
    const patch = { claudeFastMode: enabled }
    this.mergeUiSettings(patch)
    this.forwardEvent({ type: 'agent_setting_change', patch })
    if (this.backendStarted) void this.backend.setClaudeFastMode?.(enabled)?.catch(error => log.warn('[Session] setClaudeFastMode failed sid=%s:', this.id, error))
  }

  /**
   * Claude Ultracode lives in `_uiSettings` alone: start options read it from
   * there, and a running query takes the change live (no rebuild). Session-only,
   * like Claude Code's `/effort` toggle, so it is not written to the database.
   */
  private setUltracode(enabled: boolean): void {
    if ((this._uiSettings.ultracode ?? false) === enabled) return
    const patch: import('@superone/shared/agent-types').SessionSettingsPatch = { ultracode: enabled }
    this.mergeUiSettings(patch)
    this.forwardEvent({ type: 'agent_setting_change', patch })
    if (this.backendStarted) {
      this.backend.setUltracode?.(enabled)?.catch((err) => log.warn('[Session] setUltracode failed sid=%s:', this.id, err))
    }
  }

  getSelectedModel(): string | undefined { return this.model }
  getSelectedEffort(): SendMessageRequest['effort'] { return this.effort }

  /**
   * Answers a permission prompt. Every caller (renderer, phone, desktop-node
   * RPC) gets the same `interaction_resolved` when something handled it.
   */
  respondToPermission(requestId: string, allow: boolean, alwaysAllow?: boolean, reason?: string, selectedSuggestions?: number[], decision?: 'cancel', formAnswers?: Record<string, unknown>): boolean {
    this.lease.assertMutation()
    const handled = this.dispatchPermissionResponse(requestId, allow, alwaysAllow, reason, selectedSuggestions, decision, formAnswers)
    if (handled) this.announceResolved({ interactionType: 'permission', requestId })
    return handled
  }

  private dispatchPermissionResponse(requestId: string, allow: boolean, alwaysAllow?: boolean, reason?: string, selectedSuggestions?: number[], decision?: 'cancel', formAnswers?: Record<string, unknown>): boolean {
    this.assertNotDisposed()
    this.touchRuntimeActivity()
    // Host-owned confirms (config / video / miniapp / WebMCP / collab) must resolve here
    // *before* backends so every harness unblocks the waiting tool executor.
    // Claude/Codex backends also call these for history; second resolve is a no-op.
    if (isInputRequestId(requestId)) return respondToInputRequest(this.id, requestId, { allow, decision, formAnswers })
    if (decision === 'cancel') {
      if (rejectMeshConfirmation(requestId)) return true
      if (rejectSessionAgentsConfirm(requestId, 'User cancelled')) return true
      if (rejectMiniappCallConfirm(requestId, reason ?? 'User cancelled')) return true
      if (rejectWebmcpTrustConfirm(requestId, reason ?? 'User cancelled')) return true
      if (rejectConfigConfirm(requestId, 'User cancelled')) return true
      if (rejectVideoConfirm(requestId, 'User cancelled')) return true
      if (rejectSessionCleanupConfirm(requestId, reason ?? 'User cancelled')) return true
      if (rejectAutomationConfirm(requestId, reason ?? 'User cancelled')) return true
      if (rejectBotConfirm(requestId, reason ?? 'User cancelled')) return true
      if (rejectWebhookConfirm(requestId, reason ?? 'User cancelled')) return true
      if (rejectBotSecretConfirm(requestId, reason ?? 'User cancelled')) return true
      if (rejectDeviceControlConfirm(requestId, reason ?? 'User cancelled')) return true
      if (rejectTerminalCommandConfirm(requestId, reason ?? 'User cancelled')) return true
      if (rejectComputerUseGrant(requestId, reason ?? 'User cancelled')) return true
    } else if (resolveMeshConfirmation(requestId, allow)) {
      return true
    } else if (resolveComputerUseGrant(requestId, allow, alwaysAllow)) {
      return true
    } else if (resolveSessionAgentsConfirm(requestId, allow ? 'accept' : 'decline', formAnswers)) {
      return true
    } else if (resolveMiniappCallConfirm(
      requestId,
      allow ? 'accept' : 'decline',
      alwaysAllow === true,
      reason,
    )) {
      return true
    } else if (resolveWebmcpTrustConfirm(
      requestId,
      allow ? 'accept' : 'decline',
      alwaysAllow === true,
      reason,
      formAnswers,
    )) {
      return true
    } else if (resolveConfigConfirm(requestId, allow ? 'accept' : 'decline', formAnswers)) {
      return true
    } else if (resolveVideoConfirm(requestId, allow ? 'accept' : 'decline', formAnswers)) {
      return true
    } else if (resolveSessionCleanupConfirm(requestId, allow ? 'accept' : 'decline')) {
      return true
    } else if (resolveAutomationConfirm(requestId, allow ? 'accept' : 'decline', formAnswers)) {
      return true
    } else if (resolveBotConfirm(requestId, allow ? 'accept' : 'decline', formAnswers)) {
      return true
    } else if (resolveWebhookConfirm(requestId, allow ? 'accept' : 'decline', formAnswers)) {
      return true
    } else if (resolveBotSecretConfirm(requestId, allow ? 'accept' : 'decline', formAnswers)) {
      return true
    } else if (resolveDeviceControlConfirm(
      requestId,
      allow ? 'accept' : 'decline',
      alwaysAllow === true,
      reason,
    )) {
      return true
    } else if (resolveTerminalCommandConfirm(
      requestId,
      allow ? 'accept' : 'decline',
      alwaysAllow === true,
      reason,
      formAnswers,
    )) {
      return true
    }
    return this.backend.respondToPermission(requestId, allow, alwaysAllow, reason, selectedSuggestions, decision, formAnswers)
  }

  respondToQuestion(requestId: string, answers: Record<string, string>, annotations?: QuestionAnnotations): void {
    this.lease.assertMutation()
    this.assertNotDisposed()
    this.touchRuntimeActivity()
    this.backend.respondToQuestion(requestId, answers, annotations)
    this.announceResolved({ interactionType: 'question', requestId })
  }

  dismissQuestion(requestId: string): void {
    this.lease.assertMutation()
    this.assertNotDisposed()
    this.touchRuntimeActivity()
    this.backend.dismissQuestion(requestId)
    this.announceResolved({ interactionType: 'question', requestId })
  }

  respondToPlanApproval(requestId: string, approved: boolean, feedback?: string): void {
    this.lease.assertMutation()
    this.assertNotDisposed()
    this.touchRuntimeActivity()
    this.backend.respondToPlanApproval(requestId, approved, feedback)
    this.announceResolved({ interactionType: 'plan_approval', requestId, approved, feedback })
  }

  /** Withdraws an answered prompt on every client unless its handler already did. */
  private announceResolved(resolution: Omit<Extract<AgentEvent, { type: 'interaction_resolved' }>, 'type'>): void {
    this.forwardEvent({ type: 'interaction_resolved', ...resolution })
  }

  async getContextUsage(): Promise<ContextUsageInfo | null> {
    if (!this.backendStarted) return null
    this.touchRuntimeActivity()
    return this.backend.getContextUsage()
  }

  async getMcpAppsProvider(binding: McpAppsBinding, origin: McpAppOrigin): Promise<McpAppsProvider> {
    await this.ensureStarted()
    this.touchRuntimeActivity()
    if (!this.backend.getMcpAppsProvider) throw new McpAppsError('not_connected', 'This harness does not support MCP Apps actions')
    return this.backend.getMcpAppsProvider(binding, origin)
  }

  async getMcpAppsHostBindings(options: { start?: boolean } = {}): Promise<Array<{ binding: McpAppsBinding; origin: McpAppOrigin }>> {
    if (!this.backend.getMcpAppsHostBindings || (options.start === false && !this.backendStarted)) return []
    await this.ensureStarted()
    this.touchRuntimeActivity()
    return this.backend.getMcpAppsHostBindings()
  }

  async getMcpServerStatus(): Promise<McpServerInfo[]> {
    if (!this.backendStarted) return []
    this.touchRuntimeActivity()
    return this.backend.getMcpServerStatus()
  }

  async authenticateMcp(serverName: string): Promise<void> {
    this.lease.assertMutation()
    this.assertStarted()
    this.touchRuntimeActivity()
    if (!this.backend.authenticateMcp) throw new Error(`MCP authentication is not supported by ${this.harnessId}`)
    return this.backend.authenticateMcp(serverName, this.lease.captureMutation())
  }

  async refreshResources() {
    this.lease.assertMutation()
    this.assertNotDisposed()
    await this.ensureStarted()
    this.lease.assertMutation()
    this.touchRuntimeActivity()
    return this.backend.refreshResources?.(this.lease.captureMutation()) ?? null
  }

  listInbox() { return this.backendStarted ? this.backend.listInbox?.() ?? Promise.resolve([]) : Promise.resolve([]) }
  reconnect() { return this.backendStarted ? this.backend.reconnect?.() ?? Promise.resolve(false) : Promise.resolve(false) }

  async cancelInbox(id: string) {
    this.lease.assertMutation()
    this.assertNotDisposed()
    await this.ensureStarted()
    this.lease.assertMutation()
    if (!this.backend.cancelInbox) throw new Error('This session does not support native pending input')
    await this.backend.cancelInbox(id, this.lease.captureMutation())
  }

  async updateInbox(id: string, delivery: 'steer' | 'queue') {
    this.lease.assertMutation()
    this.assertNotDisposed()
    if (!['steer', 'queue'].includes(delivery)) throw new Error('Invalid pending input delivery')
    await this.ensureStarted()
    this.lease.assertMutation()
    if (!this.backend.updateInbox) throw new Error('This session does not support native pending input')
    await this.backend.updateInbox(id, delivery, this.lease.captureMutation())
  }

  async rewindFiles(userMessageId: string, opts?: { dryRun?: boolean; includeConversation?: boolean }): Promise<RewindFilesResult> {
    if (!opts?.dryRun) this.lease.assertMutation()
    if (isAcpProtocolHarness(this.harnessId)) {
      const index = grokPromptIndexForUserMessage(this._messages, userMessageId)
      if (index == null) return { canRewind: false, error: 'Grok prompt boundary not found' }
      await this.ensureStarted()
      this.touchRuntimeActivity()
      if (!opts?.dryRun) this.lease.assertMutation()
      return this.backend.rewindFiles(String(index), opts)
    }
    if (!this.backendStarted) return { canRewind: false, error: 'No active session' }
    this.touchRuntimeActivity()
    return this.backend.rewindFiles(userMessageId, opts)
  }

  async rewindConversation(userMessageId: string): Promise<RewindFilesResult> {
    this.lease.assertMutation()
    this.assertNotDisposed()
    if (isAcpProtocolHarness(this.harnessId)) {
      const index = grokPromptIndexForUserMessage(this._messages, userMessageId)
      if (index == null) return { canRewind: false, error: 'Grok prompt boundary not found' }
      await this.ensureStarted()
      if (!this.backend.rewindConversation) {
        return { canRewind: false, error: 'Conversation rewind is not supported by ACP' }
      }
      this.lease.assertMutation()
      return this.backend.rewindConversation(String(index))
    }
    if (this.harnessId !== 'codex') return { canRewind: true }
    const userIndex = this._messages.findIndex((message) => message.id === userMessageId)
    const turnId = userIndex >= 0
      ? this._messages.slice(userIndex + 1).find((message) => message.role === 'assistant')?.metadata?.codex?.turnId
      : undefined
    if (!turnId) return { canRewind: false, error: 'Codex turn boundary not found' }
    await this.ensureStarted()
    if (!this.backend.rewindConversation) {
      return { canRewind: false, error: 'Conversation rewind is not supported by Codex' }
    }
    this.lease.assertMutation()
    return this.backend.rewindConversation(turnId)
  }

  async reconnectMcp(serverName: string): Promise<void> {
    this.lease.assertMutation()
    this.assertStarted()
    this.touchRuntimeActivity()
    return this.backend.reconnectMcp(serverName)
  }

  async reloadMcpServers(): Promise<void> {
    this.lease.assertMutation()
    if (!this.backendStarted) return
    this.touchRuntimeActivity()
    // A pending rebuild already discards the connection and re-snapshots tools on the
    // next send, so an explicit reload now is redundant — and for codex it is a heavy
    // process-wide MCP reconnect. Let the rebuild carry the tool change instead.
    if (this._needsRebuild) return
    return this.backend.reloadMcpServers()
  }

  async reloadSkills(): Promise<void> {
    this.lease.assertMutation()
    this.invalidateProjectResources?.(this.projectPath)
    if (this.cwd && this.cwd !== this.projectPath) this.invalidateProjectResources?.(this.cwd)
    if (!this.backendStarted) return
    this.touchRuntimeActivity()
    await this.backend.reloadSkills?.()
  }

  async toggleMcpServer(serverName: string, enabled: boolean): Promise<void> {
    this.lease.assertMutation()
    this.assertStarted()
    this.touchRuntimeActivity()
    return this.backend.toggleMcpServer(serverName, enabled)
  }

  async modUi<O extends ModUiOp>(op: O, request: ModUiRequest<O>): Promise<ModUiResult<O>> {
    if (MOD_UI_MUTATING_OPS.has(op)) this.lease.assertMutation()
    if (!this.backendStarted || !this.backend.modUi) {
      throw Object.assign(new Error('This session draws no mod interfaces'), { name: MOD_UI_UNAVAILABLE })
    }
    // A person acting on a mod counts as activity; drawing alone must not keep an idle runtime alive.
    if (MOD_UI_MUTATING_OPS.has(op)) this.touchRuntimeActivity()
    const result = await this.backend.modUi(op, request)
    if (op === 'attach') this.modClients.add((request as ModUiRequest<'attach'>).clientId)
    else if (op === 'detach') this.modClients.delete((request as ModUiRequest<'detach'>).clientId)
    return result
  }

  detachModClient(clientId: string): void {
    if (!this.modClients.delete(clientId)) return
    void this.modUi('detach', { clientId }).catch((err: unknown) => log.debug('[Session] mod client %s detach skipped: %s', clientId, (err as Error).message))
  }

  refreshModUi(): void {
    if (this.backendStarted) this.backend.refreshModUi?.()
  }

  async reloadPlugins(): Promise<boolean> {
    this.lease.assertMutation()
    if (!this.backendStarted) return false
    this.touchRuntimeActivity()
    return this.backend.reloadPlugins()
  }

  async stopBackgroundTasks(): Promise<void> {
    this.lease.assertMutation()
    await this.backend.stopBackgroundTasks?.()
  }

  async startQueuedMessages(): Promise<boolean> {
    this.lease.assertMutation()
    this.assertNotDisposed()
    if (this.harnessId !== 'codex' || this.isStreaming()) return false
    await this.ensureStarted()
    if (!this.backend.startQueuedMessages) return false
    this.touchRuntimeActivity()
    this._status = 'streaming'
    try {
      return await this.backend.startQueuedMessages()
    } finally {
      if ((this._status as SessionStatus) !== 'disposed') this._status = 'ended'
    }
  }

  /** Kill the previous runtime process this session waits on. False when it waits on none. */
  forceQuitPreviousRuntime(): boolean {
    this.lease.assertMutation()
    return this.backend.forceQuitPreviousRuntime?.() ?? false
  }

  /** Cursor local: expire wedged run via LocalSendOptions.force. */
  async forceRecoverRun(message?: string): Promise<void> {
    this.lease.assertMutation()
    this.assertStarted()
    const backend = this.backend as SessionBackend & {
      forceRecover?: (msg?: string) => Promise<void>
    }
    if (typeof backend.forceRecover !== 'function') {
      throw new Error(`forceRecover is not supported by ${this.harnessId}`)
    }
    await backend.forceRecover(message)
  }

  prewarm(hint?: PrewarmHint): void {
    this.touchRuntimeActivity()
    if (isAcpProtocolHarness(this.harnessId) && this.resolveProviderConfigForApiProvider) {
      try {
        this.providerConfig = this.resolveProviderConfigForApiProvider(this._apiProviderId)
      } catch { /* keep previous config */ }
    }
    if (isAcpProtocolHarness(this.harnessId)) {
      if (hint?.acpAgentId) this.setAcpAgentId(hint.acpAgentId)
      else this.applyAcpAgentToConfig()
    }
    // Same authority as `send`: a hint carries the caller half only, so the
    // project's folders are unioned here too. Otherwise a renderer that has
    // not hydrated warms a slot whose key can never match the real turn.
    const dirs = hint?.additionalDirs === undefined
      ? this.additionalDirectories
      : withProjectExtraDirs(this.getProjectExtraDirs?.(this.projectPath), hint.additionalDirs, this.getBotAdditionalDirs?.())
    // Record the composer model before the runtime can advertise its own default.
    if (hint?.model) {
      this.model = hint.model
      this.mergeUiSettings({ selectedModel: hint.model })
    }
    if (isAcpProtocolHarness(this.harnessId) && hint?.effort) {
      this.mergeUiSettings({ selectedAcpModeId: hint.effort })
    }
    const opts: BackendStartOptions = {
      sessionId: this.id,
      projectPath: this.projectPath,
      cwd: this.cwd,
      config: this.providerConfig,
      permissionMode: this.permissionMode,
      sandboxInfo: this.sandboxInfo,
      effort: hint?.effort ?? asEffortLevel(this._uiSettings.selectedAcpModeId) ?? this.effort,
      model: hint?.model ?? this.model,
      serviceTier: this._uiSettings.selectedCodexServiceTier,
      ultracode: this._uiSettings.ultracode ?? false,
      claudeFastMode: this._uiSettings.claudeFastMode,
      additionalDirectories: this.backendDirs(dirs),
      abortController: new AbortController(),
      providerSessionId: this._providerSessionId ?? undefined,
      apiProviderId: this._apiProviderId,
      systemPromptAppend: this.systemPromptAppend,
      ...(this.unattended ? { unattended: true } : {}),
      agentName: this.computeTitle()?.trim() || undefined,
    }
    const run = (): void => {
      if (this._status !== 'disposed') this.backend.prewarm(opts)
    }
    // A warm runtime keeps the env it spawned with, so it must not start
    // before the login-shell PATH is in place.
    if (this._runtimeRelease) {
      void Promise.all([ensureShellPath(), this.waitForRuntimeRelease()])
        .then(run)
        .catch((err) => log.debug('[Session] prewarm after runtime release failed:', err))
      return
    }
    if (isShellPathReady()) return run()
    // Queued on the same promise ensureStarted awaits, so a following send still starts after it.
    void ensureShellPath()
      .then(run)
      .catch((err) => log.debug('[Session] prewarm after shell PATH failed:', err))
  }

  setAcpAgentId(agentId: string | null): void {
    this.lease.assertMutation()
    if (!isAcpProtocolHarness(this.harnessId)) return
    if (this._acpAgentId === agentId) {
      this.applyAcpAgentToConfig()
      return
    }
    const leavingEmptyDraft = this._messages.length === 0
    this._acpAgentId = agentId
    if (leavingEmptyDraft) {
      // Same sid, next agent. Drop Grok's initialization occupancy and its
      // provider thread so prewarm does not session/load that thread here.
      this._contextTokens = 0
      this._totalCostUsd = 0
      this._providerSessionId = null
    }
    this.applyAcpAgentToConfig()
    try {
      dbUpdateAcpAgentId(this.id, agentId)
    } catch (err) {
      log.debug('[Session] updateAcpAgentId skipped:', err instanceof Error ? err.message : String(err))
    }
  }

  /**
   * Record the dsh agent preset this session composes from.
   *
   * It lands in `providerConfig` rather than on a field of its own because that
   * is what the backend reads at creation — and creation is the only moment it
   * matters: a resumed session recomposes from its own durable log, and a live
   * one switches through the roster.
   * @param presetId - the preset to compose from, or `null` to take the default.
   */
  /**
   * The dsh preset this session composes its agent from, or null for the default.
   *
   * Lives in `providerConfig` rather than a field of its own, so a caller that
   * wants to copy it (a side-chat fork) cannot read it without this accessor.
   */
  getAgentPreset(): string | null {
    if (this.harnessId !== 'dsh') return null
    return (this.providerConfig as { agentPreset?: string } | null)?.agentPreset ?? null
  }

  setAgentPreset(presetId: string | null): void {
    this.lease.assertMutation()
    this.assertNotDisposed()
    if (this.harnessId !== 'dsh') return
    const current = (this.providerConfig as { agentPreset?: string } | null)?.agentPreset ?? null
    if (current === presetId) return
    this.providerConfig = { ...(this.providerConfig ?? {}), agentPreset: presetId ?? undefined }
    this._needsRebuild = true
    if (this.backendStarted && this._messages.length === 0 && !this.isStreaming()) {
      void this.backend.releaseRuntime?.('idle').catch(() => {})
    }
    this.notifyStateChange()
  }

  private applyAcpAgentToConfig(): void {
    if (!isAcpProtocolHarness(this.harnessId) || !this._acpAgentId) return
    this.providerConfig = withAgentId(this.providerConfig, this._acpAgentId)
  }

  async dequeueMessage(clientMessageId: string): Promise<boolean> {
    this.lease.assertMutation()
    if (!this.backendStarted) return false
    const removed = await this.backend.dequeueMessage(clientMessageId)
    if (removed && this._pendingQueuedRequests.delete(clientMessageId)) this.emitQueuedMessages()
    return removed
  }

  /**
   * The queue as every client should show it. Membership changes are broadcast;
   * consumption is not — each client moves the bubble on `queued_message_consumed`.
   */
  getQueuedMessagesEvent(): QueuedMessagesChangedEvent | null {
    // A model-only host wake (an urgent mail notice on its way into the turn) is not the user's to see.
    const shown = [...this._pendingQueuedRequests.values()].filter(({ request }) => !isModelOnlyHostWake(request))
    if (shown.length === 0) return null
    return {
      type: 'queued_messages_changed',
      messages: shown.map(({ request, providerOrigin }) => this.userMessageFor(request, providerOrigin)),
      sessionId: this.id,
      projectPath: this.projectPath,
    }
  }

  private emitQueuedMessages(): AgentEvent {
    return this.forwardEvent(this.getQueuedMessagesEvent() ?? { type: 'queued_messages_changed', messages: [] })
  }

  getPendingInteractions(): AgentEvent[] {
    if (this._status === 'disposed') return []
    const events = [...(this.backendStarted ? this.backend.getPendingInteractions() : []), ...hostPendingInteractions(this)]
    return events.map((event) => {
      const existingProjectPath = (event as { projectPath?: string }).projectPath
      return { ...event, sessionId: this.id, projectPath: existingProjectPath ?? this.projectPath } as AgentEvent
    })
  }

  getSessionGoal(): SessionGoal | null {
    return this._cachedSessionGoal?.goal ?? null
  }

  async getCodexGoal(threadId: string | null): Promise<CodexGoal | null> {
    this.assertNotDisposed()
    this.touchRuntimeActivity()
    if (this.harnessId !== 'codex') throw new Error(`Session ${this.id} is not a Codex session`)
    await this.ensureStarted()
    if (!this.backend.getCodexGoal) throw new Error('Codex goal operations are unavailable')
    return this.backend.getCodexGoal(threadId)
  }

  async catchUpCodexPrompt(): Promise<{ ok: boolean }> {
    this.assertNotDisposed()
    this.touchRuntimeActivity()
    if (this.harnessId !== 'codex') return { ok: false }
    await this.ensureStarted()
    if (!this.backend.catchUpCodexPrompt) return { ok: false }
    return this.backend.catchUpCodexPrompt()
  }

  async setCodexGoal(threadId: string | null, objective: string, status?: CodexGoalStatus): Promise<CodexGoal | null> {
    this.lease.assertMutation()
    this.assertNotDisposed()
    this.touchRuntimeActivity()
    if (this.harnessId !== 'codex') throw new Error(`Session ${this.id} is not a Codex session`)
    await this.ensureStarted()
    if (!this.backend.setCodexGoal) throw new Error('Codex goal operations are unavailable')
    return this.backend.setCodexGoal(threadId, objective, status)
  }

  async clearCodexGoal(threadId: string | null): Promise<boolean> {
    this.lease.assertMutation()
    this.assertNotDisposed()
    this.touchRuntimeActivity()
    if (this.harnessId !== 'codex') throw new Error(`Session ${this.id} is not a Codex session`)
    await this.ensureStarted()
    if (!this.backend.clearCodexGoal) throw new Error('Codex goal operations are unavailable')
    return this.backend.clearCodexGoal(threadId)
  }

  async backgroundTasks(toolUseId?: string): Promise<boolean> {
    this.lease.assertMutation()
    this.assertNotDisposed()
    this.touchRuntimeActivity()
    if (!HARNESS_CAPABILITIES[this.harnessId]?.supportsTaskBackground || !this.backend.backgroundTasks) return false
    return this.backend.backgroundTasks(toolUseId)
  }

  async dispatchBackendCommand(cmd: BackendCommand): Promise<void> {
    this.lease.assertMutation()
    this.assertNotDisposed()
    this.touchRuntimeActivity()
    if (isBackendSteerCommand(cmd)) {
      return dispatchBackendSteer(cmd, {
        assertControl: this.lease.captureMutation(),
        session: this,
        id: this.id,
        harnessId: this.harnessId,
        streaming: this.isStreaming(),
        backend: this.backend,
        appendUserMessage: (message) => {
          if (this._messages.some((m) => m.id === message.id)) return
          message = anchorAsyncAnswer(message, this._messages)
          this.replaceMessages([...this._messages, message])
          this._lastUserMessageAt = Date.now()
          this.notifyStateChange()
          this.forwardEvent({ type: 'user_message_appended', message })
        },
      })
    }
    switch (cmd.kind) {
      case 'codex.plan_approval': {
        this.applyCodexPlanApprovalToMessage(cmd.messageId, { status: cmd.status, ...(cmd.feedback ? { feedback: cmd.feedback } : {}) })
        this.forwardEvent({
          type: 'codex_plan_approval',
          messageId: cmd.messageId,
          status: cmd.status,
          ...(cmd.feedback ? { feedback: cmd.feedback } : {}),
          projectPath: this.projectPath,
          sessionId: this.id,
        } as AgentEvent)
        return
      }
      case 'session.set_additional_dirs': {
        // `cmd.dirs` is the SESSION scope only — mobile sends it when the user
        // edits session dirs. Writing it raw would drop the project's folders
        // from a live backend, and the next mobile turn sends no directory set
        // at all, so nothing would put them back.
        this.callerScopedDirs = [...cmd.dirs]
        const nextDirs = this.resolveEffectiveDirs()
        if (sameStringArray(nextDirs, this.additionalDirectories)) return
        this.additionalDirectories = nextDirs
        if (!this.backendStarted || !this.dirsReachBackend()) return
        const applied = (await this.backend.setAdditionalDirectories?.(nextDirs)) ?? false
        if (applied) return
        if (!this.isStreaming() && !this.backend.hasActiveBackgroundTasks?.()) {
          await this.rebuildBackend()
          this._needsRebuild = false
        } else {
          this._needsRebuild = true
        }
        return
      }
      case 'claude.stop_task': {
        // Named for the harness it was introduced for; any backend that
        // implements `stopTask` answers the background list's Stop button.
        if (!this.backend.stopTask) return
        await this.backend.stopTask(cmd.taskId)
        return
      }
    }
  }

  private applyCodexPlanApprovalToMessage(
    messageId: string,
    approval: { status: 'approved' | 'rejected'; feedback?: string },
  ): void {
    const msgIdx = this._messages.findIndex((m) => m.id === messageId)
    if (msgIdx < 0) return
    const msg = this._messages[msgIdx]
    const existingCodexMeta = msg.metadata?.codex
    if (!existingCodexMeta) return
    const updated: ChatMessage = {
      ...msg,
      metadata: {
        ...(msg.metadata ?? {}),
        codex: { ...existingCodexMeta, planApproval: approval },
      },
    }
    this.replaceMessages(this._messages.map((m, i) => (i === msgIdx ? updated : m)))
    this.notifyStateChange()
  }

  isStreaming(): boolean {
    return !!this.cancelReviewWait || this._status === 'streaming'
      || this._status === 'starting'
      || this._status === 'interrupting'
      || this.liveness.backendStreaming
  }

  stripSpokenDisplay(): string[] {
    const spoken: string[] = []
    let changed = false
    const next = this._messages.map(message => {
      if (message.role !== 'assistant') return message
      let touched = false
      const content = message.content.map(block => {
        if (block.type !== 'text' || !block.text.includes('<spoken')) return block
        const extracted = extractSpokenSummary(block.text)
        if (extracted.spoken) spoken.push(extracted.spoken)
        const text = visibleAssistantText(block.text)
        if (text === block.text) return block
        touched = true
        changed = true
        return { ...block, text }
      })
      return touched ? { ...message, content } : message
    })
    if (changed) {
      this.replaceMessages(next)
      this.notifyStateChange()
    }
    return spoken
  }

  truncateMessagesAt(checkpointId: string): void {
    this.lease.assertMutation()
    const idx = this._messages.findIndex((m) => m.checkpointId === checkpointId)
    if (idx < 0) return
    // Prefix slice: remaining message objects keep identity; stale-id delete removes the rest.
    this._messages = this._messages.slice(0, idx)
    this._totalCostUsd = 0
    this._contextTokens = 0
    this._taskProgress = {}
    this._lastModelFallbackSignature = null
    this._streamingTokensByMessageId = {}
    this._lastUsageByMessageId = {}
    // Allow empty-transcript persist (e.g. rewind to first checkpoint at index 0).
    this._needsStaleReconcile = true
    this.notifyStateChange()
  }

  async dispose(): Promise<void> {
    return this.shutdown.run(() => this.disposeRuntime())
  }

  private async disposeRuntime(): Promise<void> {
    if (isAcpProtocolHarness(this.harnessId)) {
      notifySessionRecapSessionRemoved(this.id)
    }
    trace('session.lifecycle', 'dispose', { sid: this.id, control: this.lease.current })
    // Before the status flips: clients still hear each form's resolution.
    cancelInputRequestsForSession(this.id)
    this._status = 'disposed'
    this.cancelReviewWait?.()
    this.liveness.reset()
    this._pendingQueuedRequests.clear()
    forgetWebMcpSessionTrust(this.id)
    forgetSessionTerminalCommandRules(this.id)
    void this.clearComputerUseVisuals('dispose')
    // Cancel active work before awaiting shutdown: backend.close may wait for it.
    const abortController = this.abortController
    // Providers with bounded close/drain own cancellation once startup finished.
    // Aborting the spawn first would discard their shutdown diagnostics.
    if (!this.backend.drainsOnClose || this._startPromise) abortController?.abort()
    this.abortController = null
    try { await this.waitForRuntimeRelease() } catch { /* backend close still needs to run */ }
    // A start already in flight must settle before its newly created runtime is closed.
    try { await this._startPromise } catch { /* cancellation during startup is expected */ }
    try { await this.backend.close() } finally { abortController?.abort() }
    this.lease.dispose()
    for (const unsub of this.unsubs) {
      try { unsub() } catch { /* ignore */ }
    }
    this.unsubs = []
    this.eventListeners.clear()
    this.realtimeSignalListeners.clear()
  }

  on(handler: (event: AgentEvent, replay: boolean) => void): () => void {
    this.eventListeners.add(handler)
    for (const e of this.getReplayEvents()) {
      try { handler(e, true) } catch (err) { log.warn('[Session] replay error:', err) }
    }
    return () => { this.eventListeners.delete(handler) }
  }

  getReplayEvents(): AgentEvent[] {
    const out: AgentEvent[] = []
    if (this._cachedInitReady) out.push(this._cachedInitReady)
    if (this._cachedSessionCommands) out.push(this._cachedSessionCommands)
    if (this._cachedWorktreeMissing) out.push(this._cachedWorktreeMissing)
    if (this._cachedRuntimeHandoff) out.push(this._cachedRuntimeHandoff)
    // Full composer UI state when it diverges from defaults. Live snapshots also
    // carry uiSettings for mini-window cold paint; this covers Session.on() late
    // subscribers without flooding every listener with empty defaults.
    if (this.hasMeaningfulUiSettings()) {
      // A replay paints what this session KNOWS. A session created by the first send
      // (or by setPermissionMode on a draft) has no model/effort yet — replaying those
      // as null would be read as "clear", wiping the composer's model label.
      const { selectedModel, selectedEffort, ...rest } = this.getUiSettings()
      const known = {
        ...rest,
        ...(selectedModel != null ? { selectedModel } : {}),
        ...(selectedEffort != null ? { selectedEffort } : {}),
      }
      out.push({
        type: 'agent_setting_change',
        ...(selectedModel != null ? { selectedModel } : {}),
        ...(selectedEffort != null ? { selectedEffort } : {}),
        patch: known,
        sessionId: this.id,
        projectPath: this.projectPath,
      } as AgentEvent)
    }
    // Runtime catalogs (ACP models/modes/commands, native agents) are one-shot at
    // runtime start — cache them so late subscribers see them without a re-probe.
    if (this._cachedAcpModels) out.push(this._cachedAcpModels)
    if (this._cachedAcpModes) out.push(this._cachedAcpModes)
    if (this._cachedAcpCommands) out.push(this._cachedAcpCommands)
    if (this._cachedSessionAgents) out.push(this._cachedSessionAgents)
    if (this._cachedSessionGoal) out.push(this._cachedSessionGoal)
    if (this._cachedSessionSchedules) out.push(this._cachedSessionSchedules)
    if (this._cachedTodos) out.push(this._cachedTodos)
    if (this._sleeping) out.push({ type: 'agent_sleep', sleeping: true, sessionId: this.id, projectPath: this.projectPath })
    if (this._compacting) {
      out.push({ type: 'status_indicator', indicator: 'compacting', sessionId: this.id, projectPath: this.projectPath })
    }
    const queued = this.getQueuedMessagesEvent()
    if (queued) out.push(queued)
    return out
  }

  private emitInitReady(): void {
    if (this.harnessId !== 'claude') return
    if (!this.getProjectResources) return
    const resources = this.getProjectResources(this._cwd)
    const activeProvider = this.getActiveProvider?.(this.harnessId, this._apiProviderId) ?? null
    const event: AgentEvent = {
      type: 'init_ready',
      skills: resources.skills,
      projectCommands: resources.projectCommands,
      projectAgents: resources.projectAgents,
      additionalDirectories: this.additionalDirectories,
      cwd: this._cwd,
      homedir: this.homedir,
      sandboxInfo: this.sandboxInfo,
      permissionMode: this.permissionMode,
      selectedModel: this.model ?? null,
      selectedEffort: this.effort ?? null,
      activeProvider,
    }
    this._cachedInitReady = this.forwardEvent(event)
    if (this._cachedSessionCommands) this.forwardEvent(this._cachedSessionCommands)
  }

  getStatus(): SessionStatus {
    return this._status
  }

  getProviderSessionId(): string | null {
    return this._providerSessionId
  }

  getCurrentPermissionMode(): PermissionMode {
    return this.permissionMode
  }

  getCurrentSandboxInfo(): SandboxInfo {
    return this.sandboxInfo
  }

  /** Accumulated composer/status-bar settings for live snapshot + multi-window paint. */
  getUiSettings(): import('@superone/shared/agent-types').SessionSettingsPatch {
    return {
      ...this._uiSettings,
      permissionMode: this.permissionMode,
      sandboxInfo: this.sandboxInfo,
      selectedModel: this.model ?? this._uiSettings.selectedModel ?? null,
      selectedEffort: this.effort ?? this._uiSettings.selectedEffort ?? null,
      apiProviderId: this._apiProviderId,
    }
  }

  private mergeUiSettings(patch: import('@superone/shared/agent-types').SessionSettingsPatch): void {
    this._uiSettings = { ...this._uiSettings, ...patch }
  }

  /** Whether UI settings differ enough from fresh-session defaults to warrant event replay. */
  private hasMeaningfulUiSettings(): boolean {
    const ui = this.getUiSettings()
    if (ui.permissionMode && ui.permissionMode !== 'default') return true
    if (ui.selectedModel) return true
    if (ui.selectedEffort) return true
    if (ui.ultracode) return true
    if (ui.selectedAcpModeId) return true
    if (ui.selectedCodexModel) return true
    if (ui.selectedCodexReasoningEffort) return true
    if (ui.selectedCodexServiceTier) return true
    if (ui.selectedCodexPermissionPreset && ui.selectedCodexPermissionPreset !== 'default') return true
    if (ui.selectedCodexCollaborationMode && ui.selectedCodexCollaborationMode !== 'default') return true
    if (ui.openCodeAgentId) return true
    if (ui.apiProviderId) return true
    if (ui.sandboxInfo) {
      try {
        const def = coerceSandboxInfo(getDefaultSandbox())
        if (
          ui.sandboxInfo.enabled !== def.enabled
          || ui.sandboxInfo.autoAllowBash !== def.autoAllowBash
        ) return true
      } catch {
        return true
      }
    }
    return false
  }

  updateProviderConfig(nextConfig: unknown): void {
    this.assertNotDisposed()
    if (this.providerConfig === nextConfig) return
    try {
      if (JSON.stringify(this.providerConfig) === JSON.stringify(nextConfig)) return
    } catch { /* fall through to rebuild */ }
    this.providerConfig = nextConfig
    this._needsRebuild = true
  }

  markNeedsRebuild(): void {
    this.assertNotDisposed()
    this._needsRebuild = true
  }

  async rebuildNow(): Promise<void> {
    this.lease.assertMutation()
    this.assertNotDisposed()
    if (!this.backendStarted) return
    await this.waitForRuntimeRelease()
    this.assertNotDisposed()
    this.lease.assertMutation()
    await this.rebuildBackend()
    this._needsRebuild = false
  }

  /**
   * Effective directory set for the next turn.
   *
   * Recomputed rather than stored so a project's folders can change under a
   * live session without every caller having to resend them — scheduled sends,
   * automations, mobile turns and collaboration turns all send no directory
   * set at all.
   */
  private resolveEffectiveDirs(): string[] {
    return withProjectExtraDirs(this.getProjectExtraDirs?.(this.projectPath), this.callerScopedDirs, this.getBotAdditionalDirs?.())
  }

  /**
   * Does a change to the working-directory set have to reach the backend?
   *
   * The set itself is tracked for every harness — SuperOne derives its own
   * file-read allowlists from it, and a project's folders belong to the project
   * rather than to whichever harness is selected. But `setAdditionalDirectories`
   * is optional on `SessionBackend`, so for a harness that reads only its cwd
   * the optional call resolves `false` and every edit would tear down and
   * rebuild a backend over a folder it will never look at. Hiding the UI cannot
   * prevent that: project folders are shared, and a Claude session can have
   * added them already.
   */
  private dirsReachBackend(): boolean {
    return HARNESS_CAPABILITIES[this.harnessId]?.supportsAdditionalDirs ?? false
  }

  /** The directory set as the backend should see it — nothing, if it cannot use one. */
  private backendDirs(dirs: readonly string[] = this.additionalDirectories): string[] | undefined {
    if (!this.dirsReachBackend() || dirs.length === 0) return undefined
    return [...dirs]
  }

  /**
   * The caller-owned half only.
   *
   * `additional_dirs_changed` reports this as `sessionAdditionalDirs`, and the
   * renderer writes it straight back into its session scope — so reporting the
   * effective set here would echo the project's folders into caller scope and
   * defeat the split.
   */
  getCallerScopedDirsSnapshot(): string[] {
    return [...this.callerScopedDirs]
  }

  getAdditionalDirectoriesSnapshot(): string[] {
    return [...this.additionalDirectories]
  }

  /**
   * Apply a worktree the user picked (desktop picker, phone, send / prewarm /
   * resume hints). A picked worktree is a setting of a session that has not run
   * yet; once there is a transcript the directory belongs to the conversation —
   * every client forks a new session to work elsewhere. A request to move one
   * comes from a view that does not know where it runs (a fallback to the
   * project root, a picker aimed at whichever session main has active) and
   * would strand its history, so only the branch label of its own directory may
   * still change (assigning a branch to a detached worktree).
   */
  async applyWorktreeSelection(nextCwd: string, gitBranch?: string | null): Promise<void> {
    this.lease.assertMutation()
    if (nextCwd !== this._cwd && this._messages.length > 0) {
      log.warn('[Session] kept sid=%s in %s; ignored worktree selection %s', this.id, this._cwd, nextCwd)
      return
    }
    await this.switchCwd(nextCwd, gitBranch)
  }

  async switchCwd(nextCwd: string, gitBranch?: string | null): Promise<void> {
    this.lease.assertMutation()
    this.assertNotDisposed()
    this.touchRuntimeActivity()
    const cwdChanged = this._cwd !== nextCwd
    const branchChanged = gitBranch !== undefined && gitBranch !== this._gitBranch
    if (!cwdChanged && !branchChanged) return
    if (this._pendingQueuedRequests.size > 0) {
      throw new Error('Cannot switch worktree while Codex queued messages are pending')
    }
    this._cwd = nextCwd
    if (gitBranch !== undefined) this._gitBranch = gitBranch
    if (cwdChanged && this._messages.length === 0) {
      this._providerSessionId = null
    }
    this.emitInitReady()
    this.notifyStateChange()
    if (!this.backendStarted) {
      if (cwdChanged && this._messages.length === 0 && this.backend.hasActiveRuntime?.()) {
        await this.backend.releaseRuntime?.('idle')
      }
      return
    }
    // isStreaming(), not an inline copy of it: a continuation turn runs with
    // `_status === 'ended'`, and rebuilding under it kills the live stream.
    if (this.isStreaming() || this.backend.hasActiveBackgroundTasks?.()) {
      this._needsRebuild = true
      return
    }
    await this.waitForRuntimeRelease()
    this.assertNotDisposed()
    this.lease.assertMutation()
    await this.rebuildBackend()
  }

  /**
   * Follow a working directory the agent moved to by itself (Claude
   * `EnterWorktree` / `ExitWorktree`, or a resume the CLI restored into its
   * worktree). Unlike `switchCwd` the runtime is already there, so nothing is
   * rebuilt; the next start passes the new cwd. Returns the event clients apply,
   * or null when the directory did not change.
   */
  private adoptAgentCwd(reportedCwd: string, gitBranch?: string | null): AgentEvent | null {
    if (this._missingWorktreePath) return null
    // The CLI's cwd also follows a plain Bash `cd`; only moving to another checkout moves the session.
    const checkout = checkoutRoot(reportedCwd, this.projectPath)
    if (!checkout || isSameDirectory(checkout, this._cwd)) return null
    const atRoot = checkout === this.projectPath
    const cwd = checkout
    const previousWorktree = this._cwd === this.projectPath ? null : this._cwd
    log.info('[Session] sid=%s agent moved cwd %s -> %s', this.id, this._cwd, cwd)
    logWorktreeWrite('Session.adoptAgentCwd', {
      projectPath: this.projectPath,
      sessionId: this.id,
      before: previousWorktree,
      after: atRoot ? null : cwd,
      unsent: this._messages.length === 0,
    })
    this._cwd = cwd
    this._gitBranch = atRoot ? null : gitBranch ?? null
    this.emitInitReady()
    this.notifyStateChange()
    return { type: 'working_directory_changed', cwd, gitBranch: this._gitBranch, worktreePath: atRoot ? null : cwd }
  }

  private buildBackendStartOpts(): BackendStartOptions {
    this.abortController = new AbortController()
    this.applyAcpAgentToConfig()
    return {
      sessionId: this.id,
      projectPath: this.projectPath,
      cwd: this.cwd,
      config: this.providerConfig,
      permissionMode: this.permissionMode,
      sandboxInfo: this.sandboxInfo,
      effort: asEffortLevel(this._uiSettings.selectedAcpModeId) ?? this.effort,
      model: this.model,
      serviceTier: this._uiSettings.selectedCodexServiceTier,
      ultracode: this._uiSettings.ultracode ?? false,
      claudeFastMode: this._uiSettings.claudeFastMode,
      additionalDirectories: this.backendDirs(),
      abortController: this.abortController,
      providerSessionId: this._providerSessionId ?? undefined,
      apiProviderId: this._apiProviderId,
      systemPromptAppend: this.systemPromptAppend,
      ...(this.unattended ? { unattended: true } : {}),
      agentName: this.computeTitle()?.trim() || undefined,
      contextTokens: this._contextTokens,
      modelUsageBaseline: this._providerSessionId ? lastModelUsageSnapshot(this._messages) : undefined,
    }
  }

  private async ensureStarted(): Promise<void> {
    if (this.backendStarted) return
    if (this._startPromise) return this._startPromise
    this._status = 'starting'
    const startOpts = this.buildBackendStartOpts()
    this._startPromise = (async () => {
      try {
        await ensureShellPath()
        await this.backend.start(startOpts)
        this.backendStarted = true
        if ((this._status as SessionStatus) === 'starting') this._status = 'ended'
      } catch (err) {
        if ((this._status as SessionStatus) === 'starting') this._status = 'idle'
        this.backendStarted = false
        throw err
      } finally {
        this._startPromise = null
      }
    })()
    return this._startPromise
  }

  private forwardEvent(event: AgentEvent): AgentEvent {
    // A backend reports only the directory; clients get it resolved against the project.
    if (event.type === 'working_directory_changed' && event.worktreePath === undefined) {
      const adopted = this.adoptAgentCwd(event.cwd, event.gitBranch)
      return adopted ? this.forwardEvent(adopted) : event
    }
    if (event.type.startsWith('realtime_')) {
      for (const listener of this.realtimeSignalListeners) {
        try { listener(event) } catch { log.warn('[Session] realtime signal listener failed') }
      }
      // Negotiation is transient and endpoint-directed, never transcript/event-log data.
      if (event.type === 'realtime_sdp' || event.type === 'realtime_call_signal') return event
    }
    if (event.type === 'interaction_resolved') {
      trackHostInteraction(this, event)
      if (this.resolvedInteractions.has(event.requestId)) return event
      this.resolvedInteractions.add(event.requestId)
    } else if (event.type === 'permission_request' || event.type === 'ask_user_question' || event.type === 'plan_approval') {
      this.resolvedInteractions.delete(event.request.requestId)
    }
    this.observeDelivery(event)
    // A read receipt is about the user, not the agent, and neither a mod
    // redrawing nor the runtime announcing its commands is agent work: none may
    // bump the session's recency nor postpone its idle runtime release.
    if (event.type !== 'session_seen' && event.type !== 'session_unseen' && event.type !== 'session_commands' && !event.type.startsWith('mod_') && !isSystemNoticeEvent(event)) {
      this._lastEventAt = Date.now()
      this.touchRuntimeActivity()
    }
    // Codex publishes two transcript streams and a call may only produce the
    // item-scoped one, so titling has to accept either. Reading just the flat stream
    // left voice-only sessions untitled — they showed up in the sidebar as
    // "New Session" and were indistinguishable from an empty draft.
    if (this._realtimeTitlePending) {
      const spoken = event.type === 'realtime_transcript' && event.final && event.role === 'user'
        ? event.text
        : event.type === 'realtime_transcript_item' && event.phase === 'completed' && event.role === 'user'
          ? event.text
          : null
      const title = spoken?.trim().replace(/\s+/g, ' ').slice(0, SESSION_TITLE_MAX_CHARS)
      if (title) {
        this._realtimeTitlePending = false
        this.setTitle(title, 'agent')
      }
    }
    // Liveness follows the backend, not the send call — see `SessionLiveness`.
    this.liveness.apply(event)
    if (event.type === 'status_change') {
      if (event.status !== 'streaming' && this._status === 'streaming') {
        this._status = 'ended'
      } else if (event.status === 'streaming' && this._delivery && this._status === 'ended') {
        this._status = 'streaming'
      }
    }
    if (event.type === 'permission_request') {
      log.info('[Session.forwardEvent] permission_request sessionId=%s listeners=%d requestId=%s', this.id, this.eventListeners.size, event.request.requestId)
    }
    if (event.type === 'queued_message_consumed') {
      const pending = this._pendingQueuedRequests.get(event.clientMessageId)
      if (pending) {
        // Commit before the turn runs; a newer pick of the same setting wins.
        this.applyRequestSelection(pending.request, pending.selectionRevision ?? 0)
        this.appendUserMessage(pending.request, pending.providerOrigin)
        this._pendingQueuedRequests.delete(event.clientMessageId)
      }
    } else if (event.type === 'queued_messages_restored') {
      const nextPending = new Map<string, PendingSessionRequest>()
      for (const message of event.messages) {
        const existing = this._pendingQueuedRequests.get(message.clientMessageId)
        nextPending.set(message.clientMessageId, existing ?? {
          request: {
            content: message.content,
            clientMessageId: message.clientMessageId,
            assistantMessageId: `codex_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
            priority: 'next',
          },
          providerOrigin: 'local',
        })
      }
      this._pendingQueuedRequests = nextPending
      // Clients follow the host queue, which carries attachments the text-only restore lacks.
      return this.emitQueuedMessages()
    } else if (event.type === 'message_start') {
      this._currentMessageId = event.message.id
      // Scope the swap dedup to one turn: the same fallback recurring in a later
      // turn is news again, only a retry loop re-announcing it is not.
      this._lastModelFallbackSignature = null
      this._computerUseTurnGeneration += 1
      this._computerUseTurnGenerations.set(
        event.message.id,
        this._computerUseTurnGeneration,
      )
    } else if (
      event.type === 'message_complete' ||
      event.type === 'message_interrupted' ||
      event.type === 'message_error'
    ) {
      this._currentMessageId = null
    }
    if (event.type === 'agent_sleep') this._sleeping = event.sleeping
    if (event.type === 'status_change' && event.status !== 'streaming') this._sleeping = false
    if (event.type === 'status_indicator') {
      this._compacting = event.indicator === 'compacting'
      // An automatic summary can fail while `/compact` is still parked.
      if (event.compactResult === 'failed' && event.compactTrigger !== 'auto') this._pendingCompactUserId = ''
    } else if (event.type === 'compact_boundary') {
      this._compacting = false
    }
    // The divider row's id travels on the event so every reducer mints the same row,
    // and so does a turn's completion time. A manual command drops its own bubble,
    // so that boundary is not anchored on the live reply.
    if (
      event.type === 'compact_boundary' &&
      !event.boundary &&
      !(event.trigger === 'manual' && this._pendingCompactUserId)
    ) {
      const source = this._messages[compactBoundaryInsertIndex(this._messages)]
      if (source) event = { ...event, boundary: captureTranscriptBoundary(source, this._messages) }
    }
    const stamped = event.type === 'compact_boundary' && !event.id
      ? ({ ...event, id: newMessageId('compact') } as AgentEvent)
      : stampCompletedAt(event)
    const sequenced = stamped.seq === undefined
      ? ({ ...stamped, ...nextEventSeq() } as AgentEvent)
      : stamped
    // The swap outlives its turn, so it lands in the transcript instead of in
    // transient session state that `status: idle` would wipe.
    let modelFallbackRow: ChatMessage | null = null
    if (sequenced.type === 'model_fallback') {
      const signature = modelFallbackSignature(sequenced)
      if (signature !== this._lastModelFallbackSignature) {
        this._lastModelFallbackSignature = signature
        modelFallbackRow = buildModelFallbackMessage(sequenced)
      }
    }
    const pluginNoticeRow = isPluginLogEvent(sequenced) ? buildPluginNoticeMessage(sequenced) : null
    const insertedUserMessage = sequenced.type === 'user_message_appended'
      && !this._messages.some((message) => message.id === sequenced.message.id)
    this.applyReducer(sequenced)
    // A run that finishes while the session is on a desktop screen is read as
    // it lands. Recorded before fan-out so the idle-triggered activity summary
    // already carries the receipt; the `session_seen` itself follows the idle.
    const idle = sequenced.type === 'status_change' && sequenced.status === 'idle'
    const botControlled = idle && this.isBotControlled?.() === true
    const seenOnIdle = idle && (this._foregroundRefCount > 0 || botControlled) && this.recordSeen()
    // A completion that finishes off screen stays unread. An older stored id
    // would otherwise keep the sidebar treating that row as read.
    if (idle && this._foregroundRefCount === 0 && !botControlled) {
      const completed = lastCompletedMessageId(this._messages)
      if (completed && completed !== this._seenCompletedMessageId) this.persistSeenReceipt('')
    }
    const outbound = this.enrichOutboundEvent(sequenced)
    const existingProjectPath = (sequenced as { projectPath?: string }).projectPath
    const tagged = { ...outbound, sessionId: this.id, projectPath: existingProjectPath ?? this.projectPath } as AgentEvent
    const traceMessageId = (event as Record<string, unknown>).messageId as string | undefined
      ?? this._currentMessageId
      ?? ''
    trace('agent.emit', event.type, tagged, traceMessageId)
    if (event.type === 'permission_request') {
      trace('permission.flow', 'forward', { sessionId: this.id, projectPath: this.projectPath, toolName: event.request.toolName }, event.request.requestId)
    }
    // A runtime that reports its own selection (OpenCode's sticky agent) keeps
    // the session's copy, which later omitting sends are filled from. Updated
    // before listeners run, so they read the state the event announces.
    if (tagged.type === 'agent_setting_change' && tagged.patch?.openCodeAgentId !== undefined) {
      this.mergeUiSettings({ openCodeAgentId: tagged.patch.openCodeAgentId })
    }
    for (const cb of this.eventListeners) {
      try { cb(tagged, false) } catch (err) { log.warn('[Session] event listener error:', err) }
    }
    if (seenOnIdle) this.forwardEvent({ type: 'session_seen', messageId: this._seenCompletedMessageId })
    // Append after the notification itself is out, so the row lands before the
    // assistant turn the wake triggers. appendTranscriptMessage persists it and
    // re-emits it as user_message_appended — renderer and mobile both pick it up
    // without either having to reduce task_notification a second time.
    if (modelFallbackRow) this.appendTranscriptMessage(modelFallbackRow)
    if (pluginNoticeRow) this.appendTranscriptMessage(pluginNoticeRow)
    if (tagged.type === 'acp_models') {
      this._cachedAcpModels = tagged
      // The agent's current model fills a session that has none. A model the
      // host already chose (harness preference, picker) stays; Grok announces
      // its own config default as soon as the runtime starts.
      if (tagged.selectedModelId && !this.model) {
        this.model = tagged.selectedModelId
        this.mergeUiSettings({ selectedModel: tagged.selectedModelId })
      }
    } else if (tagged.type === 'acp_modes') {
      this._cachedAcpModes = tagged
      if (tagged.selectedModeId) {
        const currentMode = this._uiSettings.selectedAcpModeId
        const keepCurrentEffort =
          Boolean(currentMode)
          && isAcpEffortConfigId(tagged.configId)
          && (tagged.modes.length === 0 || tagged.modes.some((m) => m.id === currentMode))
        if (!keepCurrentEffort) {
          this.mergeUiSettings({ selectedAcpModeId: tagged.selectedModeId })
        }
      }
    } else if (tagged.type === 'acp_commands') {
      this._cachedAcpCommands = tagged
    } else if (tagged.type === 'session_commands') {
      this._cachedSessionCommands = tagged
    } else if (tagged.type === 'session_agents') {
      this._cachedSessionAgents = tagged
    } else if (tagged.type === 'session_goal') {
      this._cachedSessionGoal = tagged
    } else if (tagged.type === 'session_schedules') {
      this._cachedSessionSchedules = tagged
    } else if (tagged.type === 'todos_updated') {
      this._cachedTodos = tagged
    } else if (tagged.type === 'permission_mode_change') {
      this.mergeUiSettings({ permissionMode: tagged.mode })
    }
    if (shouldPersistSessionEvent(event, insertedUserMessage)) {
      this.notifyStateChange()
    }
    // Turn finished / aborted / errored → agent is idle; hide CU control chrome.
    if (
      event.type === 'message_complete'
      || event.type === 'message_interrupted'
      || event.type === 'message_error'
    ) {
      const generation = this._computerUseTurnGenerations.get(event.messageId)
      this._computerUseTurnGenerations.delete(event.messageId)
      void this.clearComputerUseVisuals(event.type, generation)
    }
    // Every turn's init names the CLI's real cwd: the safety net for a move the
    // tool result did not report (a resume the CLI restored into its worktree).
    if (event.type === 'session_init' && event.session.cwd) {
      const adopted = this.adoptAgentCwd(event.session.cwd)
      if (adopted) this.forwardEvent(adopted)
    }
    return tagged
  }

  /**
   * Best-effort: hide Computer Use software cursor + menu-bar chip when this
   * session is no longer actively controlling the desktop.
   */
  private async clearComputerUseVisuals(
    reason: string,
    expectedTurnGeneration?: number,
  ): Promise<void> {
    try {
      const { hideComputerUseVisuals, disposeComputerUseService } = await import(
        '../computer-use/tools'
      )
      if (
        expectedTurnGeneration !== undefined
        && expectedTurnGeneration !== this._computerUseTurnGeneration
      ) {
        return
      }
      await hideComputerUseVisuals(this.id)
      if (reason === 'dispose') {
        disposeComputerUseService(this.id)
      }
      log.debug('[Session] cleared computer-use visuals reason=%s sid=%s', reason, this.id)
    } catch (err) {
      log.debug('[Session] clear computer-use visuals failed: %s', err)
    }
  }

  private enrichOutboundEvent(event: AgentEvent): AgentEvent {
    if (event.type === 'status_change' && event.status === 'idle' && this.isBotControlled?.()) {
      return { ...event, botControlled: true }
    }
    if (this.harnessId !== 'codex' || event.type !== 'message_complete') return event
    const completedMessage = this._messages.find((message) => message.id === event.messageId)
    const consumedTokens = completedMessage?.metadata?.consumedTokens
    if (!consumedTokens) return event
    return {
      ...event,
      metadata: {
        ...event.metadata,
        consumedTokens: event.metadata?.consumedTokens ?? consumedTokens,
      },
    }
  }

  private noteMessageDiff(prev: readonly ChatMessage[], next: readonly ChatMessage[]): void {
    for (const id of collectChangedMessageIds(prev, next)) {
      this._dirtyMessageIds.add(id)
    }
  }

  private replaceMessages(next: ChatMessage[], opts?: { fullPersist?: boolean }): void {
    const prev = this._messages
    this.noteMessageDiff(prev, next)
    this._messages = next
    if (opts?.fullPersist) this._forceFullPersist = true
  }

  /**
   * Materialize the event into `_messages` through the reducer that speaks this
   * harness's dialect. Dispatch is table-driven (`message-dialect.ts`) so an
   * unregistered harness is a compile error, never a silent default.
   */
  private applyReducer(event: AgentEvent): void {
    if (event.type === 'mcp_app_updated') {
      this.replaceMessages(updateMcpAppAttachments(this._messages, event.appInstanceId, event.update))
      this.notifyStateChange()
      return
    }
    if (event.type === 'suggested_task_updated') {
      this.replaceMessages(applySuggestedTaskUpdate(this._messages, event.taskId, event.state))
      this.notifyStateChange()
      return
    }
    // The divider outlives the turn and the process: without it in `_messages`
    // a session opened after compaction (mobile, desktop reload) has no boundary.
    if (event.type === 'compact_boundary') {
      const compactUserId = this._pendingCompactUserId
      // Auto summaries share the live assistant id. Only a manual `/compact`
      // boundary replaces that command's bubble and blank reply.
      const manual = event.trigger === 'manual' && Boolean(compactUserId)
      if (manual) this._pendingCompactUserId = ''
      if (event.id && !this._messages.some((m) => m.id === event.id)) {
        const { messages: next, index: insertIdx } = manual
          ? withoutManualCompactTurn(this._messages, compactUserId, event.messageId ?? this._currentMessageId)
          : { messages: [...this._messages], index: compactBoundaryInsertIndex(this._messages) }
        next.splice(insertIdx, 0, buildCompactBoundaryMessage(event, event.id, new Date().toISOString(), manual ? undefined : next[insertIdx], next))
        // Incremental persistence only rewrites dirty rows; removing rows or
        // inserting mid-transcript shifts every sort_order after the change.
        this.replaceMessages(next, { fullPersist: next.length !== this._messages.length + 1 || insertIdx < this._messages.length })
        this.notifyStateChange()
      }
      return
    }
    // A local-command `/recap` answers through stdout; persist it as the recap
    // row that replaces the "/recap" bubble and blank reply, so a reload or the
    // phone shows what the live reducers show.
    if (event.type === 'slash_command_output' && event.command === 'recap') {
      const summary = event.content.trim()
      const row = summary ? buildRecapMessage(`session_recap_${Date.now().toString(36)}`, new Date().toISOString(), summary, false) : null
      const next = row ? withRecapRow(this._messages, row, event.messageId) : null
      if (next) {
        this.replaceMessages(next, { fullPersist: true })
        this.notifyStateChange()
      }
      return
    }
    if (event.type === 'slash_command_output' && event.inline && event.content.trim()) {
      const filtered = this._messages.filter((m) => m.id !== event.messageId)
      const reportMsg: ChatMessage = {
        id: event.messageId || `slash-report-${Date.now().toString(36)}`,
        role: 'assistant',
        content: [{ type: 'text', text: event.content }],
        status: 'complete',
        createdAt: new Date().toISOString(),
        providerId: 'claude',
      }
      this.replaceMessages([...filtered, reportMsg], { fullPersist: true })
      this.notifyStateChange()
      return
    }
    const dialect = messageDialectFor(this.harnessId)
    switch (dialect) {
      case 'message-lifecycle':
        this.applyMessageLifecycleEvent(event)
        return
      case 'codex':
        this.applyCodexDialectEvent(event)
        return
      default: {
        const unhandled: never = dialect
        throw new Error(`Unhandled message dialect: ${String(unhandled)}`)
      }
    }
  }

  private applyMessageLifecycleEvent(event: AgentEvent): void {
    const runtime: MessageSessionRuntime = {
      projectPath: this.projectPath,
      sessionId: this.id,
      messages: this._messages,
      totalCostUsd: this._totalCostUsd,
      contextTokens: this._contextTokens,
      session: null,
      gitBranch: null,
      worktreePath: null,
      taskProgress: this._taskProgress,
    }
    const next = applyMessageEventToRuntime(runtime, event)
    this.replaceMessages(next.messages)
    this._totalCostUsd = next.totalCostUsd
    this._contextTokens = next.contextTokens
    this._taskProgress = next.taskProgress
  }

  private applyCodexDialectEvent(event: AgentEvent): void {
    const runtime: CodexSessionRuntime = {
      projectPath: this.projectPath,
      sessionId: this.id,
      messages: this._messages,
      totalCostUsd: this._totalCostUsd,
      contextTokens: this._contextTokens,
      gitBranch: null,
      worktreePath: null,
      streamingTokensByMessageId: this._streamingTokensByMessageId,
      lastUsageByMessageId: this._lastUsageByMessageId,
    }
    // A backend-originated user row (the voice agent's delegation prompt) is
    // persisted here like an assistant start: same seq stamp, same dedupe, but
    // placed ahead of the assistant row of the turn it belongs to.
    if (event.type === 'message_start' || event.type === 'user_message_appended') {
      const existing = this._messages.find((m) => m.id === event.message.id)
      if (!existing) {
        const next = insertCodexTimelineRow(this._messages, stampCodexTimelineOrder(event.message, event))
        // Inserting mid-transcript shifts every sort_order after the row.
        this.replaceMessages(next, { fullPersist: next[next.length - 1]?.id !== event.message.id })
      }
      return
    }
    if (
      event.type === 'message_complete' ||
      event.type === 'message_interrupted' ||
      event.type === 'message_error'
    ) {
      const codexMeta = event.type === 'message_complete'
        ? (event.metadata as Record<string, unknown> | undefined)?.codex as Record<string, unknown> | undefined
        : undefined
      // A failed turn's detail now travels in metadata (the footer error badge
      // reads it); only fall back to inline text when the harness sent none.
      const errorInfo = event.type === 'message_error'
        ? event.errorInfo ?? { raw: event.error }
        : undefined
      const finalText = (codexMeta?.finalResponse as string | undefined)
        ?? (event.type === 'message_interrupted' ? 'Codex run interrupted.' : '')
      const result = codexMeta ? {
        threadId: (codexMeta.threadId as string | null) ?? null,
        ...(typeof codexMeta.turnId === 'string' ? { turnId: codexMeta.turnId } : {}),
        finalResponse: (codexMeta.finalResponse as string | undefined) ?? '',
        usage: (codexMeta.usage as CodexSessionRuntime['lastUsageByMessageId'][string] | null) ?? null,
        turnUsage: codexMeta.turnUsage as CodexRunResult['turnUsage'],
        items: (codexMeta.items as never) ?? [],
      } : undefined
      const status: 'complete' | 'interrupted' | 'error' = event.type === 'message_complete'
        ? 'complete'
        : event.type === 'message_interrupted' ? 'interrupted' : 'error'
      const next = finalizeCodexAssistantMessage(runtime, {
        messageId: event.messageId,
        status,
        text: finalText,
        result,
        durationMs: codexMeta?.durationMs as number | undefined,
        model: codexMeta?.model as string | undefined,
        completedAt: event.metadata?.completedAt,
      })
      const endStampedMessages = next.messages.map((message) => {
        if (message.id !== event.messageId || event.seq === undefined) return message
        const timeline = message.metadata?.codexTimeline
        if (timeline?.provenance !== 'realtime-delegated') return message
        return {
          ...message,
          _lastAppliedSeq: event.seq,
          ...(event.epoch === undefined ? {} : { _lastAppliedEpoch: event.epoch }),
          metadata: {
            ...message.metadata,
            codexTimeline: {
              ...timeline,
              localOrder: event.seq,
            },
          },
        }
      })
      this.replaceMessages(errorInfo
        ? endStampedMessages.map((m) => (m.id === event.messageId
            ? { ...m, metadata: { ...m.metadata, errorInfo } }
            : m))
        : endStampedMessages)
      this._totalCostUsd = next.totalCostUsd
      this._contextTokens = next.contextTokens
      this._streamingTokensByMessageId = next.streamingTokensByMessageId
      this._lastUsageByMessageId = next.lastUsageByMessageId
      return
    }
    const next = applyCodexEventToRuntime(runtime, event)
    this.replaceMessages(next.messages)
    this._totalCostUsd = next.totalCostUsd
    this._contextTokens = next.contextTokens
    this._streamingTokensByMessageId = next.streamingTokensByMessageId
    this._lastUsageByMessageId = next.lastUsageByMessageId
  }

  /**
   * Choose how this session's one-time instructions will travel.
   *
   * Prefers the harness's own conversation-level channel (`stageInstruction`):
   * Claude appends a non-querying transcript entry, Codex hands the turn a
   * developer-role context fragment. Only a harness with neither falls back to
   * riding the user's message — visible to the model, invisible in the bubble.
   *
   * Runs at the top of `send` because the fallback rewrites `content`, and
   * `appendUserMessage` needs `userMessageContent` already set to keep the bubble
   * showing only what the user typed. The native channel is merely *chosen* here
   * and delivered later by `flushFirstTurnPreamble`.
   *
   * Gated on an empty transcript rather than a consume-once flag: that is the
   * same fact, derived, so a send that throws before appending its user message
   * does not silently drop the instructions on the retry.
   */
  private prepareFirstTurnPreamble(request: SendMessageRequest): SendMessageRequest {
    let preamble: string | undefined
    if (this.firstTurnPreamble && this._messages.length === 0) {
      preamble = this.firstTurnPreamble
    } else if (this.pendingForkPreamble && !this.activeForkPreamble) {
      preamble = this.pendingForkPreamble
      this.activeForkPreamble = preamble
      this.pendingForkPreamble = null
    }
    if (!preamble) return request
    if (this.backend.stageInstruction) {
      this.pendingPreamble = preamble
      return request
    }
    return withHiddenPrefix(request, preamble)
  }

  private prependTurnContext(request: SendMessageRequest): SendMessageRequest {
    let context: string | undefined
    try {
      context = this.takeTurnContext?.()
    } catch (err) {
      log.warn('[Session] turn context failed sid=%s: %s', this.id, err instanceof Error ? err.message : String(err))
    }
    return context ? withHiddenPrefix(request, context) : request
  }

  /**
   * Hand the chosen instruction to the backend that will actually run this turn.
   *
   * Deliberately not done alongside the choice: a side chat is never the
   * project's active session, so it is never prewarmed, and its backend is still
   * cold on the one turn the preamble has to reach. `CodexBackend` parks the text
   * on a harness session object that does not exist until `start()`, so staging
   * before `ensureStarted` / `rebuildBackend` writes into a backend about to be
   * replaced and the instruction is dropped without a trace.
   */
  private flushFirstTurnPreamble(): void {
    if (!this.pendingPreamble) return
    this.backend.stageInstruction?.(this.pendingPreamble)
    this.pendingPreamble = null
  }

  private sessionCurrentModel(): string | undefined {
    const ui = this.getUiSettings()
    const cfg = (this.providerConfig && typeof this.providerConfig === 'object'
      ? this.providerConfig as { model?: string; defaultModel?: string }
      : undefined)
    return (this.harnessId === 'codex'
      ? (ui.selectedCodexModel ?? this.model)
      : (this.model ?? ui.selectedModel ?? cfg?.model ?? cfg?.defaultModel)) ?? undefined
  }

  private userMessageFor(request: SendMessageRequest, providerOrigin: SendProviderOrigin): ChatMessage {
    // Transcript providerId is local|remote only; host wakes are local-origin bubbles.
    const messageOrigin = providerOrigin === 'remote' ? 'remote' : 'local'
    // Provider still receives the full request.content; the bubble drops host framing.
    const displayRequest = request.source === 'task-notification' && !request.userMessageContent
      ? {
          ...request,
          userMessageContent: [{ type: 'text' as const, text: taskNotificationDisplayText(request.content) }],
        }
      : request
    const msg = buildUserMessage(displayRequest, messageOrigin)
    const requestedModel = sessionRequestSelection(this.harnessId, request).model ?? this.sessionCurrentModel()
    const modelMeta = resolveSendModelMetadata(this._messages, requestedModel)
    if (!modelMeta.model && !modelMeta.modelChange) return msg
    return {
      ...msg,
      metadata: {
        ...msg.metadata,
        ...modelMeta,
      },
    }
  }

  /**
   * Commits the settings a send carries before its turn runs. The caller's
   * `appendUserMessage` persists the durable fields; subscribers learn of the
   * change from the published patch.
   */
  private applyRequestSelection(request: SendMessageRequest, queuedAt?: number): boolean {
    const codex = this.harnessId === 'codex'
    const carried = requestSettingsPatch(this.harnessId, request)
    // A queued turn keeps only the fields nobody picked again after it was queued.
    const patch = queuedAt === undefined
      ? carried
      : withoutSupersededSelections(carried, (field) => (this._selectionPickedAt.get(field) ?? 0) > queuedAt)
    if (queuedAt === undefined) this.markSelectionPicked(selectionFieldsOf(patch))
    const model = (codex ? patch.selectedCodexModel : patch.selectedModel) ?? undefined
    const effort = ((codex ? patch.selectedCodexReasoningEffort : patch.selectedEffort) ?? undefined) as SendMessageRequest['effort']
    const current = this.getUiSettings()
    // ACP applies reasoning effort live. A differing `request.effort` still
    // updates the stored column below, but it must not restart the process:
    // Grok's slider writes the session mode, and `selectedEffort` is filled
    // later from the agent's own model notification. Codex keeps its own
    // restart decision; only the queue gate above skips Codex.
    const effortChanged = !isAcpProtocolHarness(this.harnessId) && effort !== undefined && effort !== this.effort
    if (effort !== undefined) this.effort = effort
    if (model !== undefined) this.model = model
    const changed = Object.fromEntries(Object.entries(patch)
      .filter(([key, value]) => current[key as keyof typeof current] !== value)) as typeof patch
    this.mergeUiSettings(patch)
    if (codex) {
      const serviceTier = patch.selectedCodexServiceTier
      // Queued turns bypass Session.send's rebuild path. Keep the backend's
      // defaults aligned so a later host send with no selection uses these too.
      if (model !== undefined || effort !== undefined || serviceTier !== undefined) {
        void this.backend.setCodexSelection?.({
          ...(model !== undefined ? { model } : {}),
          ...(effort !== undefined ? { reasoningEffort: effort } : {}),
          ...(serviceTier !== undefined ? { serviceTier } : {}),
        })
      }
    } else if (queuedAt !== undefined && this.backendStarted) {
      // The backend runs a queued turn itself, with what the turn carried. A
      // changed effort, or a carried value a newer pick replaced, reaches the
      // runtime by a restart, taken by the next host send rather than this turn.
      const sent = sessionRequestSelection(this.harnessId, request)
      if (effortChanged
        || (sent.model !== undefined && sent.model !== this.model)
        || (sent.effort !== undefined && sent.effort !== this.effort)) this._needsRebuild = true
    }
    if (Object.keys(changed).length > 0) this.forwardEvent({ type: 'agent_setting_change', patch: changed })
    return effortChanged
  }

  /**
   * Claude applies a new effort by restarting the runtime. Codex updates the
   * thread in place. ACP reasoning effort is a live session mode.
   */
  private effortChangeRestartsRuntime(): boolean {
    return this.harnessId !== 'codex' && !isAcpProtocolHarness(this.harnessId)
  }

  /** What crosses the runtime boundary: the turn plus session-owned defaults it omitted. */
  private async outboundRequest(request: SendMessageRequest): Promise<SendMessageRequest> {
    const withApp = withMcpAppContext(
      withSessionSelections(this.harnessId, request, this._uiSettings),
      this._messages,
      hostEntrypointAppsForSession({ environmentId: 'local', sessionId: this.id }),
    )
    return withDesktopMentionContext(withApp, {
      cwd: this.cwd,
      sessionId: this.id,
      ...(this.readMentionedSession
        ? {
            readSession: async (targetId: string) =>
              (await this.readMentionedSession!(targetId)) ?? readDesktopMentionedSession(targetId),
          }
        : {}),
    })
  }

  /** Records explicit picks, which a turn queued before them must not replace. */
  private markSelectionPicked(fields: readonly SelectionField[]): void {
    if (fields.length === 0) return
    this._selectionRevision += 1
    for (const field of fields) this._selectionPickedAt.set(field, this._selectionRevision)
  }

  private appendUserMessage(request: SendMessageRequest, providerOrigin: SendProviderOrigin): void {
    if (isModelOnlyHostWake(request)) return
    const userMsg = this.userMessageFor(request, providerOrigin)
    if (isCompactSlashSend(this.harnessId, request.content)) {
      this._pendingCompactUserId = userMsg.id
    }
    const existing = this._messages.find((m) => m.id === userMsg.id)
    const wasNew = !existing
    if (wasNew) {
      this.replaceMessages([...this._messages, userMsg])
    } else if (existing.metadata?.sendFailure) {
      // Sent again under the same id: the row is no longer a failed send.
      this.replaceMessages(this._messages.map((m) => (m === existing ? withoutSendFailure(m) : m)))
    }
    this._lastUserMessageAt = Date.now()
    this.notifyStateChange()
    if (wasNew) {
      this.forwardEvent({ type: 'user_message_appended', message: userMsg } as AgentEvent)
    } else if (existing.metadata?.sendFailure) {
      // Every other client still shows Resend on its copy of the row.
      this.forwardEvent({ type: 'user_message_send_retried', clientMessageId: userMsg.id })
    }
  }

  /**
   * A send admitted into the transcript or the queue that never reached the
   * agent (the runtime would not start, the backend failed before handing the
   * input over). The caller's rejection reaches only the caller, and only if it
   * is still connected, so the failure is kept on the user row: every client
   * restoring this session sees it. Assistant rows the backend opened for the
   * send hold no reply and are dropped. A queued send moves into the
   * transcript as that row; the queue only holds work still due to run.
   */
  private recordSendFailure(request: SendMessageRequest, error: unknown, openedMessageIds: string[] = []): void {
    const id = request.clientMessageId
    if (!id || this._status === 'disposed') return
    const message = error instanceof Error ? error.message : String(error)
    const queued = this._pendingQueuedRequests.get(id)
    const discarded = openedMessageIds.filter((openedId) => this._messages.some((m) => m.id === openedId))
    const kept = discarded.length > 0 ? this._messages.filter((m) => !discarded.includes(m.id)) : this._messages
    const messages = kept.some((m) => m.id === id)
      ? kept.map((m) => (m.id === id ? withSendFailure(m, message) : m))
      : queued ? [...kept, withSendFailure(this.userMessageFor(queued.request, queued.providerOrigin), message)] : null
    if (messages) {
      this.replaceMessages(messages, { fullPersist: discarded.length > 0 })
      this.notifyStateChange()
      // Before the queue change, so a client still holding the queued bubble moves it.
      this.forwardEvent({
        type: 'user_message_send_failed',
        clientMessageId: id,
        error: message,
        ...(discarded.length > 0 ? { discardedMessageIds: discarded } : {}),
      })
    }
    if (queued) {
      this._pendingQueuedRequests.delete(id)
      this.emitQueuedMessages()
    }
  }

  private notifyStateChange(allowEmpty = false): void {
    if (!this.onStateChange) return
    // Empty transcript is only persisted after an explicit removal (truncate).
    // Avoid creating DB rows / sessions_started for never-messaged sessions
    // (api provider switch, ghost message_complete, etc.).
    if (this._messages.length === 0 && !this._needsStaleReconcile && !allowEmpty) return
    const isWorktree = this._cwd !== this.projectPath
    if (isAcpProtocolHarness(this.harnessId) && !this._acpAgentId) {
      this._acpAgentId = agentIdFromConfig(this.providerConfig)
    }
    const submittedDirty = [...this._dirtyMessageIds]
    const forceFull = this._forceFullPersist
    const submittedStaleReconcile = this._needsStaleReconcile
    const messagePersistMode = forceFull
      ? ({ kind: 'full' } as const)
      : ({ kind: 'incremental', dirtyMessageIds: submittedDirty } as const)
    try {
      this.onStateChange({
        sid: this.id,
        projectPath: this.projectPath,
        providerId: this.providerId,
        messages: this._messages,
        totalCostUsd: this._totalCostUsd,
        contextTokens: this._contextTokens,
        title: this.computeTitle(),
        isWorktree,
        worktreePath: isWorktree ? this._cwd : null,
        gitBranch: this._gitBranch,
        worktreeMissing: this._missingWorktreePath !== null,
        apiProviderId: this._apiProviderId,
        acpAgentId: this._acpAgentId,
        selectedModel: this.model ?? null,
        selectedEffort: this.effort ?? null,
        codexServiceTier: this._uiSettings.selectedCodexServiceTier ?? null,
        providerSessionId: this._providerSessionId,
        messagePersistMode,
      })
      if (forceFull) {
        this._dirtyMessageIds.clear()
        this._forceFullPersist = false
      } else {
        for (const id of submittedDirty) this._dirtyMessageIds.delete(id)
      }
      if (submittedStaleReconcile) this._needsStaleReconcile = false
    } catch (err) {
      // Retain dirty ids / full / stale-reconcile flags for retry on the next notify.
      log.warn('[Session] onStateChange hook error:', err)
    }
  }

  setTitle(title: string, source: 'user' | 'agent'): void {
    if (source === 'user') this.lease.assertMutation()
    if (this._status === 'disposed') return
    const trimmed = title.trim()
    if (!trimmed) return
    this._realtimeTitlePending = false
    if (this._title === trimmed) return
    this._title = trimmed
    try {
      dbRenameSession(this.id, trimmed, source)
    } catch (err) {
      log.warn('[Session] dbRenameSession error:', err)
    }
    if (this.backendStarted && this.backend.setTitle) {
      void this.backend.setTitle(trimmed).catch((err) => log.debug('[Session] provider title sync failed:', err))
    }
    this.forwardEvent({ type: 'session_title_changed', sessionId: this.id, title: trimmed, source } as AgentEvent)
  }

  emitHostEvent(event: AgentEvent): void {
    if (this._status === 'disposed') return
    if (event.type === 'mcp_app_updated' || event.type === 'suggested_task_updated') this.applyReducer(event)
    trackHostInteraction(this, event)
    this.forwardEvent(event)
  }

  /**
   * Append a user-role bubble to the transcript without forwarding it to the model.
   * Used for multi-agent mailbox traffic so humans can see peer messages.
   */
  appendTranscriptMessage(message: ChatMessage): void {
    if (this._status === 'disposed') return
    if (this._messages.some((m) => m.id === message.id)) return
    this._messages = [...this._messages, message]
    this.notifyStateChange()
    this.forwardEvent({ type: 'user_message_appended', message } as AgentEvent)
  }

  upsertTranscriptMessage(message: ChatMessage): void {
    if (this._status === 'disposed') return
    const index = this._messages.findIndex((m) => m.id === message.id)
    this._messages = index >= 0
      ? this._messages.map((m, i) => (i === index ? message : m))
      : [...this._messages, message]
    this._dirtyMessageIds.add(message.id)
    this.notifyStateChange()
    this.forwardEvent({ type: 'user_message_appended', message } as AgentEvent)
  }

  /**
   * Wake the agent after a host background task settles.
   * Mid-turn: backend hook (Claude SDK push, Codex steer, or queue).
   * Idle: always Session.send so synthetic turns take `_sendChain` / status machine.
   * These wakes are model-only (`isModelOnlyHostWake`), so a backend that
   * delivers one itself (`sent-inline`) leaves no transcript entry to mirror.
   */
  async injectTaskNotification(content: string): Promise<void> {
    if (this._status === 'disposed' || this.rejectIfWorktreeRemoved()) return
    try {
      await this.deliverTaskNotification(content)
    } catch (err) {
      log.warn('[Session] injectTaskNotification failed sid=%s: %s', this.id, err instanceof Error ? err.message : String(err))
    }
  }

  /**
   * The same wake for a caller that must know it landed. Stable inbox work
   * resolves when the backend takes its input; legacy callers may accept a
   * backend queue slot. Neither waits for the turn to complete.
   */
  admitTaskNotification(content: string, opts?: TaskNotificationAdmissionOptions): Promise<void> {
    return untilAdmitted(
      (onAccepted) => this.deliverTaskNotification(content, onAccepted, opts),
      () => new Error(`Session ${this.id} did not admit the task notification`),
    )
  }

  private deliverTaskNotification(content: string, onAccepted?: () => void, opts?: TaskNotificationAdmissionOptions): Promise<void> {
    return deliverTaskNotification(content, {
      assertAvailable: () => {
        this.assertNotDisposed()
        const error = this.rejectIfWorktreeRemoved()
        if (error) throw error
      },
      start: async () => { this.touchRuntimeActivity(); await this.ensureStarted() },
      inject: (text) => this.backend.injectTaskNotification?.(text) ?? Promise.resolve('unhandled'),
      send: (request, accepted) => this.send(request, {
        providerOrigin: 'host',
        ...(opts ? {
          beforeInput: () => {
            opts.beforeInput?.()
            if (this.isStreaming()) throw new CollaborationWakeDeferredError('Notification recipient became busy')
          },
          onInputAccepted: () => { opts.onInputAccepted?.(); accepted?.() },
        } : { onAccepted: accepted }),
      }),
      isStreaming: () => this.isStreaming(),
      warn: (error) => log.warn('[Session] injectTaskNotification harness path failed, falling back sid=%s: %s', this.id, error instanceof Error ? error.message : String(error)),
    }, onAccepted, opts)
  }

  private computeTitle(): string | null {
    if (this._title) return this._title
    if (this._messages.length === 0) return null
    return extractFirstUserTitle(this._messages) ?? null
  }

  private assertStarted(): void {
    if (!this.backendStarted) throw new Error(`Session ${this.id} is not started`)
    if (this._status === 'disposed') throw new Error(`Session ${this.id} is disposed`)
  }

  private assertNotDisposed(): void {
    if (this._status === 'disposed') throw new Error(`Session ${this.id} is disposed`)
  }
}

/** Text the model reads ahead of the message; the bubble keeps showing only what was sent. */
function withHiddenPrefix(request: SendMessageRequest, prefix: string): SendMessageRequest {
  return {
    ...request,
    content: `${prefix}\n\n${request.content}`,
    userMessageContent: request.userMessageContent ?? [
      ...(request.images ?? []).map((attachment) =>
        attachment.mimeType === 'application/pdf'
          ? ({ type: 'document', name: attachment.name } as const)
          : ({ type: 'image', name: attachment.name } as const),
      ),
      { type: 'text', text: request.content },
    ],
  }
}

export function resolveSendModelMetadata(
  messages: readonly ChatMessage[],
  currentModel: string | undefined,
): { model?: string; modelChange?: ModelChangeMeta } {
  if (!currentModel) return {}
  let previousUserModel: string | undefined
  let previousAnyModel: string | undefined
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i]
    if (!m || m.providerId === 'system') continue
    const mModel = m.metadata?.model
    if (!mModel) continue
    if (!previousAnyModel) previousAnyModel = mModel
    if (m.role === 'user') {
      previousUserModel = mModel
      break
    }
  }
  const previousModel = previousUserModel ?? previousAnyModel
  if (previousModel && previousModel !== currentModel) {
    return {
      model: currentModel,
      modelChange: { fromModel: previousModel, toModel: currentModel },
    }
  }
  return { model: currentModel }
}
