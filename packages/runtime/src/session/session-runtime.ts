import { SESSION_AGENTS_CONFIRM_TIMEOUT_MS } from '@superone/shared/collab-agent-catalog'
import { SessionInteractionQueue } from './interaction-queue'
import { MiniAppInterceptRegistry, type PendingMiniAppIntercept } from './miniapp-intercepts'
import type { MiniappToolConfirmDecision, MiniappToolInterceptOutcome } from '../miniapp/mcp-tools'
import { createMcpAppResourceGc } from '../mcp-apps/resource-gc'
import type { McpAppResourceStore, McpAppResourceSnapshot } from '@superone/shared/mcp-app-resource'
import { controllerLaunchTask, parseMessageDisplay, type MessageDisplayFields } from '@superone/shared/message-display'
import { isSystemNoticeEvent } from '@superone/shared/system-notice'
import { McpAppsError, type McpAppsBinding, type McpAppOrigin, type McpAppsProvider } from '@superone/shared/mcp-apps'
import type { McpAppAttachmentUpdate } from '@superone/shared/mcp-apps'
import { mcpAppResourceHashes, mcpAppModelContextInput, mcpAppModelInput } from '@superone/shared/mcp-apps-state'
import { McpAppAttachmentIndex } from './mcp-apps-index'
import { hydrateMcpAppResource, mcpAppStatePatch } from '../mcp-apps/attachment-state'
import { ArtifactWakes } from './artifact-wakes'
import { InputAdmission } from './input-admission'
import { answerNodeAsyncQuestion } from './codex-async-question'
import type { TranscriptAccess } from '../stream/delivery/transcript-access'
import type { McpAppsResolvedAttachment } from '@superone/shared/environment/mcp-apps-state-rpc'
import { assertCodexAccountSwitchAllowed } from '@superone/shared/codex-accounts'
import { randomUUID } from 'node:crypto'
import { SESSION_SEND_SELECTION_KEYS, type SessionSendSelections } from '@superone/shared/environment/session-send'
import { isCodexPermissionPreset, type AgentEvent, type ChatMessage, type ImageAttachment, type ChatMessageSource, type CodexTimelineMetadata, type HarnessId } from '@superone/shared/agent-types'
import { isAgentOutputEvent } from '@superone/shared/send-failure'
import { nodeWorkRequest } from '@superone/shared/bot-work-requests'
import { isVoiceSignalingEvent } from '@superone/shared/realtime-voice'
import { MOD_UI_MUTATING_OPS, MOD_UI_UNAVAILABLE, asNodeCallerModUiRequest, asNodeReaderModEvent, type ModUiOp, type ModUiRequest, type ModUiResult } from '@superone/shared/mod-ui'
import { acceptedElicitationContent } from '@superone/shared/schema-form'
import {
  DEFAULT_HOST_ACTION_TOOL_GROUPS,
  HOST_ACTION_CAPABILITY_VERSION,
  projectSessionTurnEvent,
  SESSION_DURABLE_EVENT,
  type ClaimHostActionResult,
  type HostActionChange,
  type HostActionPublicView,
  type HostActionsPollResult,
  type HostActionTerminalResult,
  type RespondHostActionResult,
  type SessionLoadResult,
  type SessionMessagesListResult,
  type ControlLease,
  type EnvironmentEventEnvelope,
  type SessionControlHolder,
  type SessionRef,
} from '@superone/shared/environment'
import {
  pageSessionMessageCatalog,
} from './message-catalog'
import { stripMiniAppMarkup } from '@superone/shared/miniapp-prompt-tags'
import { SESSION_CLEANUP_CONFIRM_TIMEOUT_MS } from '@superone/shared/session-cleanup'
import { runningChildSettleError } from './settle-running'
import { SESSION_TITLE_MAX_CHARS } from '@superone/shared/session-title'
import { isModelOnlyHostWake } from '@superone/shared/host-wake'
import { restartedTurnMessageIds, type RestartResumeSessions } from './restart-resume'
import type { LeaseGuard, SessionEventLog, SessionStore } from './ports'
import type { SessionReadModel } from './read-model'
import { chatMessageToSessionMessageBlock } from '@superone/shared/node-message-catalog'
import type { HostActionStore } from './host-action-store'
import { HostActionChannel, type HostActionChannelDeps } from './host-action-channel'
import { collaborationSystemPrompt } from '../collaboration/text'
import { ghRun } from '../git/gh-run'
import { missingWorktreeState } from './missing-worktree'
import {
  MENTION_CONTEXT_GH_TIMEOUT_MS,
  buildMentionForkPreamble,
  enrichMentionContext,
  hasMentionContextTargets,
  type MentionedSessionData,
} from './mention-context'
import {
  type ActiveHarnessRuntime,
  type AgentsConfirmOutcome,
  type CleanupConfirmOutcome,
  type ElicitationDecision,
  type NodeSessionRecord,
  type SessionExternalLink,
  type SessionExternalParent,
  type SessionMailboxHost,
  type SessionBotOwner,
  type NodeSessionSettings,
  type PendingInteraction,
  type PermissionDecision,
  type SessionCleanupConfirmInput,
  type SessionConfigConfirmInput,
  type PlanDecisionResult,
  type QuestionAnswers,
  type SessionTurnEvent,
  type TranscriptBlock,
  type TurnImageAttachment,
  type TurnRunner,
} from './types'
import {
  getRuntimeIdleTimeoutMs,
  SESSION_RUNTIME_REAPER_INTERVAL_MS,
} from './runtime-policy'

/** Default wall-clock wait for multi-launch agent confirm (ms). Desktop: 10 min. */
export const DEFAULT_AGENTS_CONFIRM_TIMEOUT_MS = SESSION_AGENTS_CONFIRM_TIMEOUT_MS

// TurnImageAttachment used by TurnOpts / send queue.

/** Match desktop extractFirstUserTitle: first user text, stripped, capped at SESSION_TITLE_MAX_CHARS. */
export function deriveSessionTitleFromUserText(text: string): string | null {
  const cleaned = stripMiniAppMarkup(text).trim().replace(/\s+/g, ' ')
  if (!cleaned) return null
  return cleaned.length > SESSION_TITLE_MAX_CHARS ? `${cleaned.slice(0, SESSION_TITLE_MAX_CHARS)}…` : cleaned
}

/** Match desktop session-fork title: append " (fork)" once. */
export function forkSessionTitle(title: string | null): string {
  const base = title?.trim() || 'Session'
  return base.endsWith('(fork)') ? base : `${base} (fork)`
}

export type {
  ActiveHarnessRuntime,
  AgentsConfirmOutcome,
  ElicitationDecision,
  NodeSessionRecord,
  NodeSessionSettings,
  PendingInteraction,
  PermissionDecision,
  PlanDecisionResult,
  QuestionAnswers,
  SessionStatus,
  SessionTurnEvent,
  TranscriptBlock,
  TurnRunner,
  CodexVoiceConnection,
} from './types'
export type { LeaseGuard, SessionEventLog, SessionStore } from './ports'

interface SessionAgentsConfirmInput {
  sessionId: string
  launches: unknown[]
  profiles: unknown[]
  signal?: AbortSignal
  requestId?: string
}

/** Host gate for a `terminal_tabs` call a harness permission layer asked about. */
export type TerminalTabsGate = (input: {
  sessionId: string
  args: Record<string, unknown>
  signal: AbortSignal
  defaultToNo?: boolean
  decisionReason?: string
}) => Promise<TerminalCommandAuthorization>

export type AutomationToolGate = (input: {
  sessionId: string
  toolName: string
  args: Record<string, unknown>
  signal: AbortSignal
  defaultToNo?: boolean
  decisionReason?: string
}) => Promise<NodeAutomationAuthorization>

interface PermissionResponse {
  decision: PermissionDecision
  reason: 'responded' | 'aborted'
  clientDecision?: 'allow' | 'deny' | 'allow_always'
  formAnswers?: Record<string, unknown>
  cancel?: boolean
}

interface PermissionWaiter {
  rememberLocally: boolean
  sessionId: string
  /**
   * Single-settlement path for respond / timeout / abort.
   * Always resolves the runner Promise exactly once.
   */
  settle: (result: PermissionResponse) => void
}

interface QuestionWaiter {
  sessionId: string
  settle: (result: {
    answers: QuestionAnswers
    reason: 'responded' | 'aborted'
  }) => void
}

interface PlanWaiter {
  sessionId: string
  settle: (result: {
    decision: 'approve' | 'reject'
    options?: Record<string, unknown>
    reason: 'responded' | 'aborted'
  }) => void
}

interface AgentsConfirmWaiter {
  sessionId: string
  settle: (result: {
    action: AgentsConfirmOutcome['action']
    content?: Record<string, unknown>
    reason: 'responded' | 'timeout' | 'aborted'
  }) => void
  timer: ReturnType<typeof setTimeout> | null
}

/** Options for one harness turn (active or queued). */
import type { TurnOpts } from './accepted-turn'
import { operateNodeQueue, steersThroughRunner } from './queued-controls'
import { nodeUserMessage } from '@superone/shared/node-session-event-map'
import {
  isTerminalTabsToolName,
  terminalCommandApprovalLayer,
  terminalCommandConfirmPayload,
  terminalCommandRememberScope,
  type TerminalCommandAuthorization,
  type TerminalCommandConfirmRequest,
  type TerminalCommandDecision,
} from '../terminal/command-gate'
import { forgetSessionTerminalCommandRules } from '../terminal/session-rules'
import type { RoutedTerminalGate, RoutedTerminalSubject } from '../terminal/routed'
import { isAutomationMutatingToolName } from '../automations/tool-parsers'
import type {
  NodeAutomationAuthorization,
  NodeAutomationConfirmDecision,
  NodeAutomationConfirmRequest,
} from '../automations/node-tools'
import type { AgentRunConfig } from '@superone/shared/agent-types'

/** A queued message whose turn never started because the node restarted. */
const QUEUED_SEND_LOST_ON_RESTART = 'The node restarted before this queued message ran'
/** A queued message dropped because the turn ahead of it stopped or failed. */
const QUEUED_SEND_DROPPED = 'The turn before this queued message stopped, so it did not run'

/** Normalize optional string settings: empty → null; non-string → leave as-is (caller filters). */
function normalizeSettingValue(value: unknown): string | null | undefined {
  if (value === undefined) return undefined
  if (value === null) return null
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

type TurnQueueItem = TurnOpts

/** A host-sent message reaches a running turn of this harness on a node (Claude live inject, Codex steer). */
export function takesInputMidTurn(harnessId: string): boolean {
  return harnessId === 'claude' || harnessId === 'codex'
}

/** How long a client that just connected has to start asking for its Host Actions before it counts as running no consumer. */
const CONSUMER_START_GRACE_MS = 15_000

/**
 * Electron-free Session runtime (Phase 3+).
 * Persistence and leases are host ports — SQLite adapters live in apps/cli.
 *
 * Permission lifecycle (Stage 5-D):
 * 1. Runner calls `onPermission` → durable `session.permission_requested`
 * 2. Runtime parks the turn on a promise waiter
 * 3. Client with control lease calls `respondPermission`
 * 4. Waiter resolves allow|deny; timeout / abort / close resolve deny
 */
export class SessionRuntime {
  /** Host context changes invalidate this; ordinary sends do not rescan the event log. */
  private readonly mcpAppContexts = new Map<string, ReturnType<typeof mcpAppModelContextInput>>()
  private readonly mcpAppIndex = new McpAppAttachmentIndex()
  private readonly aborts = new Map<string, Set<AbortController>>()
  private readonly live = new Map<string, NodeSessionRecord>()
  /** In-flight turn promises (including runner cleanup / process kill). */
  private readonly inFlightTurns = new Set<Promise<void>>()
  private readonly sessionTurns = new Map<string, Set<Promise<void>>>()
  private readonly interrupts = new Map<string, Promise<void>>()
  /** Why the stop now in progress was asked for, when not by a client (`interruptWithoutLease`). */
  private readonly interruptReasons = new Map<string, string>()
  /** Set synchronously at the start of dispose(); rejects new send(). */
  private disposing = false
  private disposed = false
  /**
   * Active permission waiters keyed by interactionId.
   * respondPermission resolves these; abort/close deny them.
   */
  private readonly interactionQueue = new SessionInteractionQueue()
  private readonly permissionWaiters = new Map<string, PermissionWaiter>()
  private readonly questionWaiters = new Map<string, QuestionWaiter>()
  private readonly planWaiters = new Map<string, PlanWaiter>()
  private readonly agentsConfirmWaiters = new Map<string, AgentsConfirmWaiter>()
  private readonly miniAppIntercepts = new MiniAppInterceptRegistry({
    onOpen: (record) => {
      this.events.appendSession({
        sessionId: record.sessionId,
        eventType: SESSION_DURABLE_EVENT.miniappToolInterceptOpen,
        payload: record,
      })
    },
    onClear: (sessionId, callId, reason) => {
      this.events.appendSession({
        sessionId,
        eventType: SESSION_DURABLE_EVENT.miniappToolInterceptClear,
        payload: { callId, ...(reason ? { reason } : {}) },
      })
    },
  })
  private readonly defaultApiProviderId?: (harnessId: string) => string | null
  private readonly agentsConfirmTimeoutMs: number
  private readonly cleanupConfirmTimeoutMs: number
  private readonly mcpAppResources?: McpAppResourceStore
  private readonly mcpAppGc?: ReturnType<typeof createMcpAppResourceGc>
  /** Each session's MCP App blob hashes; any append to a session drops its entry, so a sweep re-reads only changed sessions. */
  private readonly mcpAppHashes = new Map<string, Set<string>>()
  private stopMcpAppHashInvalidation?: () => void
  private readonly hostActions: HostActionStore | null
  private readonly hostActionChannel: HostActionChannel | null
  private readonly readModel: SessionReadModel | null
  private runtimeReaperTimer: ReturnType<typeof setInterval> | null = null
  async getMcpAppsProvider(binding: McpAppsBinding, origin: McpAppOrigin): Promise<McpAppsProvider> {
    const session = this.get(binding.session)
    if (!session || binding.node !== this.environmentId || !this.turnRunner.getMcpAppsProvider) throw new McpAppsError('not_connected', 'MCP Apps provider is unavailable')
    return this.turnRunner.getMcpAppsProvider(session, binding, origin, {
      onPermissionResponse: (interaction, signal) => this.requestProviderPermission(session.sessionId, interaction, signal),
      onElicitation: (interaction, signal) => this.requestElicitation(session.sessionId, interaction, signal),
    })
  }

  /**
   * A view's op on the session's mod surface. Ops that change what a plugin
   * sees or does need the control lease; drawing does not.
   */
  async modUi<O extends ModUiOp>(input: {
    sessionId: string
    op: O
    request: ModUiRequest<O>
    client: { clientSessionId: string }
    leaseId?: string
    generation?: string
  }): Promise<ModUiResult<O>> {
    const session = this.live.get(input.sessionId)
    if (!session) throw Object.assign(new Error('session not found'), { code: 'not_found' })
    if (MOD_UI_MUTATING_OPS.has(input.op)) {
      this.leases.assertValid({
        resource: { environmentId: this.environmentId, sessionId: input.sessionId },
        leaseId: input.leaseId ?? '',
        generation: input.generation ?? '',
        holderClientId: input.client.clientSessionId,
      })
    }
    if (!this.turnRunner.modUi) throw Object.assign(new Error('This harness draws no mod interfaces'), { name: MOD_UI_UNAVAILABLE, code: 'unavailable' })
    return this.turnRunner.modUi(session, input.op, asNodeCallerModUiRequest(input.request, input.client.clientSessionId))
  }

  /** Live runtimes pick up a plugin change on disk; released ones load it at their next start. */
  async reloadPlugins(): Promise<void> {
    await this.turnRunner.reloadPlugins?.()
  }

  private readonly runtimeReleases = new Set<string>()
  /**
   * Per-session FIFO of turns accepted while status is streaming for harnesses
   * without a live inject channel (e.g. Codex). Claude uses concurrent
   * beginTurn + long-lived SDK session instead.
   */
  private readonly turnQueues = new Map<string, TurnQueueItem[]>()
  private readonly queueAdmissions = new Set<string>()
  private readonly notificationWakes: ArtifactWakes
  /** In-flight runTurn count per session (for multi-turn live inject). */
  private readonly activeTurnCounts = new Map<string, number>()
  private readonly ambientTurns = new Map<string, { messageId: string; text: string }>()
  /**
   * Sessions whose harness reported `background`: a background Bash, Monitor or
   * subagent outlives the turn. In memory only — those tasks die with the
   * harness process, so a restarted node has none.
   */
  private readonly backgroundSessions = new Set<string>()
  /**
   * Ephemeral system-prompt append (e.g. collaboration credential instructions).
   * Not durable in sessions table — reconstructed from grants on restart when needed.
   */
  private readonly systemPromptAppends = new Map<string, string>()
  private readonly controllerLabel?: (clientSessionId: string) => string | null
  /** The lease each session's last `session_control_holder` named. */
  private readonly publishedHolders = new Map<string, string>()
  private readonly terminalTabsGate?: TerminalTabsGate
  private readonly routedTerminalGate?: RoutedTerminalGate
  /** The permission mode each running turn was sent with. */
  private readonly turnPermissionModes = new WeakMap<AbortController, string | undefined>()
  private readonly automationGate?: AutomationToolGate
  private readonly projectPath?: (projectId: string) => string | null
  /** Sessions whose deleted worktree was already recorded in their log. */
  private readonly worktreeMissingReported = new Set<string>()

  constructor(
    private readonly store: SessionStore,
    private readonly events: SessionEventLog,
    private readonly leases: LeaseGuard,
    private readonly environmentId: string,
    private readonly turnRunner: TurnRunner,
    opts?: {
      defaultApiProviderId?: (harnessId: string) => string | null
      agentsConfirmTimeoutMs?: number
      cleanupConfirmTimeoutMs?: number
      hostActions?: HostActionStore | null
      mcpAppResources?: McpAppResourceStore
      /** Tests may disable or shorten the runtime sweep; production uses 30s. */
      runtimeReaperIntervalMs?: number
      /** Name of a controller, so its agent's launch tasks and control holder say which device it is. */
      controllerLabel?: (clientSessionId: string) => string | null
      /** Authorizes a `terminal_tabs` call a harness asked this host about (rules, then the terminal prompt). */
      terminalTabsGate?: TerminalTabsGate
      /** Decides a command a mesh member asks about for a routed `terminal_tabs` (member-scoped rules, then the terminal prompt). */
      routedTerminalGate?: RoutedTerminalGate
      automationGate?: AutomationToolGate
      /** Project root on this host, to tell a session's deleted worktree from its project. */
      projectPath?: (projectId: string) => string | null
      /** A project's repository identity (`git:<origin url>`), for the members that run its terminal calls. */
      projectRepoIdentity?: (projectId: string) => string | null
      /** Mesh members a targeted host action can run on. Absent outside a mesh. */
      meshTargets?: HostActionChannelDeps['meshTargets']
      peers?: HostActionChannelDeps['peers']
      /**
       * Builds the read model over this runtime's sessions, before restart
       * reconciliation appends anything; messages and snapshots come from it.
       */
      readModel?: (records: { get(sessionId: string): NodeSessionRecord | null }) => SessionReadModel
    },
  ) {
    this.controllerLabel = opts?.controllerLabel
    this.terminalTabsGate = opts?.terminalTabsGate
    this.routedTerminalGate = opts?.routedTerminalGate
    this.automationGate = opts?.automationGate
    this.projectPath = opts?.projectPath
    this.defaultApiProviderId = opts?.defaultApiProviderId
    this.agentsConfirmTimeoutMs =
      opts?.agentsConfirmTimeoutMs ?? DEFAULT_AGENTS_CONFIRM_TIMEOUT_MS
    this.cleanupConfirmTimeoutMs =
      opts?.cleanupConfirmTimeoutMs ?? SESSION_CLEANUP_CONFIRM_TIMEOUT_MS
    this.hostActions = opts?.hostActions ?? null
    this.notificationWakes = new ArtifactWakes(this.hostActions)
    this.hostActionChannel = this.hostActions
      ? new HostActionChannel({
          store: this.hostActions,
          session: (sessionId) => {
            const session = this.live.get(sessionId)
            if (!session) return null
            return {
              controllerClientSessionId: session.controllerClientSessionId,
              hostActionCapabilityVersion: session.hostActionCapabilityVersion,
              hostActionToolGroups: session.hostActionToolGroups,
              closed: !!session.closed || session.status === 'ended',
              streaming: session.status === 'streaming',
            }
          },
          turnSignal: (sessionId) => this.aborts.get(sessionId)?.values().next().value?.signal,
          // Observability only — never args.
          onRequested: (sessionId, actionId) => {
            this.events.appendSession({
              sessionId,
              eventType: SESSION_DURABLE_EVENT.hostActionRequested,
              payload: { actionId },
            })
          },
          isDisposing: () => this.disposing,
          consumerLive: (clientSessionId) => this.hostActionConsumerLive(clientSessionId),
          consumerMissing: (clientSessionId) => this.hostActionConsumerMissing(clientSessionId),
          meshTargets: opts?.meshTargets,
          peers: opts?.peers,
          raiseSessionInteraction: (input) => this.presentMeshConfirmation(input),
          sessionRepoIdentity: (sessionId) => {
            const projectId = this.live.get(sessionId)?.projectId
            return projectId ? opts?.projectRepoIdentity?.(projectId) ?? null : null
          },
        })
      : null
    this.mcpAppResources = opts?.mcpAppResources
    this.hydrateFromStore()
    this.readModel = opts?.readModel?.({ get: (sessionId) => this.live.get(sessionId) ?? null }) ?? null
    this.reconcileAfterRestart()
    if (this.mcpAppResources) {
      this.stopMcpAppHashInvalidation = this.events.onAppend((envelope) => {
        if (envelope.aggregateType === 'session') this.mcpAppHashes.delete(envelope.aggregateId)
      })
      this.mcpAppGc = createMcpAppResourceGc(this.mcpAppResources, () => this.mcpAppResourceReferences())
      this.mcpAppGc.schedule()
    }
    const runtimeReaperIntervalMs =
      opts?.runtimeReaperIntervalMs ?? SESSION_RUNTIME_REAPER_INTERVAL_MS
    if (
      runtimeReaperIntervalMs > 0
      && this.turnRunner.listActiveRuntimes
      && this.turnRunner.disposeSession
    ) {
      this.runtimeReaperTimer = setInterval(() => {
        void this.reapIdleRuntimes()
      }, runtimeReaperIntervalMs)
      this.runtimeReaperTimer.unref?.()
    }
  }

  /** True while dispose() is in progress or has completed. */
  isDisposing(): boolean {
    return this.disposing
  }

  /** Release idle long-lived harness processes without ending resumable sessions. */
  async reapIdleRuntimes(now = Date.now()): Promise<void> {
    if (this.disposing) return
    const listActiveRuntimes = this.turnRunner.listActiveRuntimes
    const disposeSession = this.turnRunner.disposeSession
    if (!listActiveRuntimes || !disposeSession) return

    const bySession = new Map<string, ActiveHarnessRuntime>()
    for (const entry of listActiveRuntimes()) {
      const previous = bySession.get(entry.sessionId)
      bySession.set(entry.sessionId, previous
        ? {
            sessionId: entry.sessionId,
            lastActivityAt: Math.max(previous.lastActivityAt, entry.lastActivityAt),
            busy: previous.busy || entry.busy,
          }
        : entry)
    }
    if (bySession.size === 0) return

    const timeoutMs = getRuntimeIdleTimeoutMs(bySession.size)
    const releases: Promise<void>[] = []
    for (const entry of bySession.values()) {
      if (entry.busy || now - entry.lastActivityAt < timeoutMs) continue
      if (this.runtimeReleases.has(entry.sessionId)) continue
      const session = this.live.get(entry.sessionId)
      if (
        session?.status === 'streaming'
        || session?.pendingInteraction != null
        || (this.activeTurnCounts.get(entry.sessionId) ?? 0) > 0
      ) continue

      this.runtimeReleases.add(entry.sessionId)
      releases.push(
        Promise.resolve()
          .then(() => disposeSession(entry.sessionId))
          .catch(() => undefined)
          .finally(() => this.runtimeReleases.delete(entry.sessionId)),
      )
    }
    await Promise.all(releases)
  }

  private hydrateFromStore(): void {
    for (const session of this.store.loadAll()) {
      this.live.set(session.sessionId, session)
      // The prompt append is in memory only; a child of another machine's
      // session has no local grant to rebuild it from.
      if (session.externalParent) {
        this.systemPromptAppends.set(session.sessionId, collaborationSystemPrompt(session.externalParent.sessionId))
      } else if (session.botOwner?.promptAppend) {
        this.systemPromptAppends.set(session.sessionId, session.botOwner.promptAppend)
      }
    }
  }

  /**
   * After node restart, any session still marked streaming cannot reattach
   * (turnReattach=false for Phase 3 default) — mark interrupted explicitly.
   */
  private reconcileAfterRestart(): void {
    for (const session of this.live.values()) {
      let changed = false
      // Only a real restart outcome moves the session in the recency list.
      // Schema backfill below must persist without stamping Date.now(): rows
      // loaded in one pass would otherwise reorder wherever a millisecond
      // boundary falls.
      let recencyChanged = false
      // Recorded as events so the read model shows the interruption, not a message streaming forever.
      if (session.status === 'streaming') {
        session.status = 'interrupted'
        changed = true
        recencyChanged = true
        this.events.appendSession({
          sessionId: session.sessionId,
          eventType: SESSION_DURABLE_EVENT.turnInterrupted,
          payload: { reason: 'node_restart', messageId: this.readModel?.streamingMessageId(session.sessionId) ?? undefined },
        })
      }
      // The FIFO is in memory only: what it held never ran, so each queued
      // message becomes a failed row the user can resend, rather than work the
      // node starts on its own after the turn ahead of it was interrupted.
      for (const block of session.transcript) {
        if (block.queued && this.markSendFailed(session, block.id, QUEUED_SEND_LOST_ON_RESTART)) {
          changed = true
          recencyChanged = true
        }
      }
      // No live permissionWaiters after restart — drop sticky pending UI or clients hang.
      if (session.pendingInteraction != null) {
        const { interactionId, kind } = session.pendingInteraction
        session.pendingInteraction = null
        changed = true
        recencyChanged = true
        this.events.appendSession({
          sessionId: session.sessionId,
          eventType: kind === 'question' ? SESSION_DURABLE_EVENT.questionAborted
            : kind === 'plan' ? SESSION_DURABLE_EVENT.planAborted
            : SESSION_DURABLE_EVENT.permissionAborted,
          payload: { interactionId, reason: 'node_restart' },
        })
      }
      // Backfill controller fields for rows loaded from older schema.
      if (session.controllerClientSessionId === undefined) {
        session.controllerClientSessionId = null
        changed = true
      }
      if (session.hostActionCapabilityVersion === undefined) {
        session.hostActionCapabilityVersion = 0
        changed = true
      }
      if (!Array.isArray(session.hostActionToolGroups)) {
        session.hostActionToolGroups = []
        changed = true
      }
      if (!Array.isArray(session.alwaysAllowedTools)) {
        session.alwaysAllowedTools = []
        changed = true
      }
      if (session.isUserRenamed !== true && session.isUserRenamed !== false) {
        session.isUserRenamed = false
        changed = true
      }
      if (!Array.isArray(session.tags)) {
        session.tags = []
        changed = true
      }
      if (session.isAutomation !== true && session.isAutomation !== false) {
        session.isAutomation = false
        changed = true
      }
      if (session.automationId === undefined) {
        session.automationId = null
        changed = true
      }
      // Backfill durable settings for rows loaded from older schema (pre-settings_json).
      if (session.permissionMode === undefined) {
        session.permissionMode = null
        changed = true
      }
      if (session.sandboxMode === undefined) {
        session.sandboxMode = null
        changed = true
      }
      if (session.model === undefined) {
        session.model = null
        changed = true
      }
      if (session.effort === undefined) {
        session.effort = null
        changed = true
      }
      if (session.apiProviderId === undefined) {
        session.apiProviderId = null
        changed = true
      }
      if (!changed) continue
      if (recencyChanged) session.updatedAt = Date.now()
      this.persist(session)
      this.events.appendSession({
        sessionId: session.sessionId,
        eventType: SESSION_DURABLE_EVENT.reconciled,
        payload: {
          status: session.status,
          reason: 'node_restart_non_reattachable',
          pendingInteraction: null,
        },
      })
    }

    // Cancel every non-terminal host action so crash-window waiters settle.
    this.hostActionChannel?.reconcileAfterRestart()
  }

  create(input: {
    projectId: string
    harnessId?: string
    providerId?: string
    title?: string
    /**
     * Pairing-level controller identity for Host Actions. Stamped at create;
     * re-pointed via {@link rebindHostActionController} when a new client
     * acquires control (re-pair / handoff).
     */
    controllerClientSessionId?: string | null
    /** Session-scoped host-action tool groups. Defaults to [browser.read] when controller is set. */
    hostActionToolGroups?: string[]
    hostActionCapabilityVersion?: number
    /** Absolute host cwd (project root or worktree). */
    cwd?: string | null
    /** Durable turn defaults applied when send omits a field. */
    permissionMode?: string | null
    sandboxMode?: string | null
    claudeFastMode?: boolean | null
    model?: string | null
    effort?: string | null
    agent?: string | null
    apiProviderId?: string | null
    /** Codex permission preset stored for later turns. */
    permissionPreset?: string | null
    /**
     * Spawn parent on this host. Kept in memory and restored from the spawn
     * grant; a handoff or link is not a parent.
     */
    parentSessionId?: string | null
    /**
     * Collaboration / host system-prompt append (credential instructions).
     * Ephemeral in-memory; durable grants reconstruct it after restart.
     */
    systemPromptAppend?: string | null
    /** Mark session as automation-owned (filterable in session.list metadata). */
    isAutomation?: boolean
    automationId?: string | null
    /** Collaboration parent on another machine (see {@link NodeSessionRecord.externalParent}). */
    externalParent?: SessionExternalParent | null
    /** The bot this session belongs to (see {@link NodeSessionRecord.botOwner}). */
    botOwner?: Pick<SessionBotOwner, 'botId' | 'role'> | null
  }): NodeSessionRecord {
    const now = Date.now()
    const controller =
      typeof input.controllerClientSessionId === 'string' && input.controllerClientSessionId.trim()
        ? input.controllerClientSessionId.trim()
        : null
    const automationId =
      typeof input.automationId === 'string' && input.automationId.trim()
        ? input.automationId.trim()
        : null
    const isAutomation = input.isAutomation === true || !!automationId
    const session: NodeSessionRecord = {
      sessionId: randomUUID(),
      projectId: input.projectId,
      harnessId: input.harnessId ?? 'claude',
      providerId: input.providerId ?? input.harnessId ?? 'claude',
      title: input.title ?? null,
      status: 'idle',
      transcript: [],
      pendingInteraction: null,
      providerResume: null,
      cwd: input.cwd && input.cwd.trim() ? input.cwd.trim() : null,
      permissionMode: input.permissionMode ?? null,
      sandboxMode: input.sandboxMode ?? null,
      claudeFastMode: input.claudeFastMode ?? null,
      model: input.model ?? null,
      effort: input.effort ?? null,
      ...(input.harnessId === 'opencode' ? { agent: input.agent ?? null } : {}),
      ...(input.harnessId === 'codex' && isCodexPermissionPreset(input.permissionPreset) ? { permissionPreset: input.permissionPreset } : {}),
      ...(input.parentSessionId?.trim() ? { parentSessionId: input.parentSessionId.trim() } : {}),
      apiProviderId: input.apiProviderId ?? this.defaultApiProviderId?.(input.harnessId ?? 'claude') ?? null,
      createdAt: now,
      updatedAt: now,
      isPinned: false,
      isHidden: false,
      isUserRenamed: false,
      tags: [],
      controllerClientSessionId: controller,
      hostActionCapabilityVersion: controller
        ? (input.hostActionCapabilityVersion ?? HOST_ACTION_CAPABILITY_VERSION)
        : 0,
      hostActionToolGroups: controller
        ? (input.hostActionToolGroups ?? [...DEFAULT_HOST_ACTION_TOOL_GROUPS])
        : [],
      alwaysAllowedTools: [],
      isAutomation,
      automationId,
      ...(input.externalParent?.sessionId
        ? {
            externalParent: {
              sessionId: input.externalParent.sessionId,
              ...(input.externalParent.grantId ? { grantId: input.externalParent.grantId } : {}),
            },
          }
        : {}),
      ...(input.botOwner?.botId
        ? {
            botOwner: {
              botId: input.botOwner.botId,
              role: input.botOwner.role,
              // Durable for a bot: nothing else rebuilds its prompt after a restart.
              ...(input.systemPromptAppend?.trim() ? { promptAppend: input.systemPromptAppend.trim() } : {}),
            },
          }
        : {}),
    }
    this.live.set(session.sessionId, session)
    if (input.systemPromptAppend && input.systemPromptAppend.trim()) {
      this.systemPromptAppends.set(session.sessionId, input.systemPromptAppend.trim())
    }
    this.persist(session)
    this.events.appendSession({
      sessionId: session.sessionId,
      eventType: SESSION_DURABLE_EVENT.created,
      payload: {
        projectId: session.projectId,
        harnessId: session.harnessId,
        providerId: session.providerId,
        controllerClientSessionId: session.controllerClientSessionId,
        hostActionCapabilityVersion: session.hostActionCapabilityVersion,
        hostActionToolGroups: session.hostActionToolGroups,
        ...(session.isAutomation
          ? { isAutomation: true, automationId: session.automationId ?? null }
          : {}),
      },
    })
    return this.clone(session)
  }

  /** Collaboration system-prompt append for a live session (if any). */
  getSystemPromptAppend(sessionId: string): string | undefined {
    return this.systemPromptAppends.get(sessionId)
  }

  /** Re-attach system-prompt append after restart (from durable grants). */
  setSystemPromptAppend(sessionId: string, prompt: string | null | undefined): void {
    if (!prompt || !prompt.trim()) {
      this.systemPromptAppends.delete(sessionId)
      return
    }
    this.systemPromptAppends.set(sessionId, prompt.trim())
  }

  /**
   * `to` continues `from`, a collaboration endpoint of sessions on another
   * machine: `to` takes over its parent (with the child prompt), its links and
   * the desktop holding its mailbox, and `from` becomes a plain session. No-op
   * when `from` has none of them.
   */
  moveExternalChannels(from: string, to: string): void {
    const source = this.live.get(from)
    const target = this.live.get(to)
    const parent = source?.externalParent
    const links = source?.externalLinks ?? []
    const mailboxHost = source?.mailboxHost
    if (!source || !target || (!parent && links.length === 0 && !mailboxHost)) return
    if (parent) {
      target.externalParent = { ...parent }
      source.externalParent = null
      this.systemPromptAppends.set(to, collaborationSystemPrompt(parent.sessionId))
      this.systemPromptAppends.delete(from)
    }
    if (links.length > 0) {
      target.externalLinks = links.map((link) => ({ ...link }))
      source.externalLinks = []
    }
    if (mailboxHost) {
      target.mailboxHost = copyMailboxHost(mailboxHost)
      source.mailboxHost = null
    }
    this.persist(target)
    this.persist(source)
  }

  recordContinuation(from: string, to: string): void {
    const source = this.live.get(from)
    const target = this.live.get(to)
    if (source) {
      source.continuedIn = to
      source.updatedAt = Date.now()
      this.persist(source)
    }
    if (target) {
      target.continuedFrom = from
      target.updatedAt = Date.now()
      this.persist(target)
      this.events.appendSession({
        sessionId: target.sessionId,
        eventType: SESSION_DURABLE_EVENT.uiFlags,
        payload: { isPinned: target.isPinned, isHidden: target.isHidden, isSettled: target.isSettled === true },
      })
    }
  }

  /**
   * A session on the controlling machine linked `sessionId`: its mailbox lives
   * there from now on. Idempotent per grant.
   */
  addExternalLink(sessionId: string, link: SessionExternalLink): void {
    const session = this.live.get(sessionId)
    if (!session) throw Object.assign(new Error('session not found'), { code: 'not_found' })
    const links = session.externalLinks ?? []
    if (links.some((item) => item.grantId === link.grantId)) return
    session.externalLinks = [...links, { sessionId: link.sessionId, grantId: link.grantId }]
    this.persist(session)
  }

  /** `sessionId` launched agents through its controlling desktop, which keeps those collaborators and the launchIds it approved. */
  setMailboxHost(sessionId: string, host: SessionMailboxHost): void {
    const session = this.live.get(sessionId)
    if (!session) throw Object.assign(new Error('session not found'), { code: 'not_found' })
    session.mailboxHost = copyMailboxHost(host)
    this.persist(session)
  }

  /** Set agent cwd (project root or worktree). Null clears to project default. */
  setCwd(sessionId: string, cwd: string | null): NodeSessionRecord {
    const session = this.live.get(sessionId)
    if (!session) throw Object.assign(new Error('session not found'), { code: 'not_found' })
    session.cwd = cwd && cwd.trim() ? cwd.trim() : null
    session.updatedAt = Date.now()
    this.persist(session)
    return this.clone(session)
  }

  /**
   * Move Host Action controller identity to the client that just acquired control.
   *
   * Session.create stamps controllerClientSessionId once. Normal refresh keeps the
   * same clientSessionId, but re-pair / revoke+pair issues a new id. Control lease
   * can follow the new desktop while host_actions stay addressed to the revoked
   * controller — every SuperOne MCP then times out with deadline_exceeded.
   *
   * Call this from session.acquireControl after a successful lease acquire.
   * Idempotent when the controller is already the new client.
   */
  rebindHostActionController(
    sessionId: string,
    controllerClientSessionId: string,
  ): NodeSessionRecord {
    const session = this.live.get(sessionId)
    if (!session) {
      throw Object.assign(new Error('session not found'), { code: 'not_found' })
    }
    if (session.closed || session.status === 'ended') {
      throw Object.assign(new Error('session is closed'), { code: 'failed_precondition' })
    }
    const next =
      typeof controllerClientSessionId === 'string' ? controllerClientSessionId.trim() : ''
    if (!next) {
      throw Object.assign(new Error('controllerClientSessionId required'), {
        code: 'invalid_argument',
      })
    }

    const prev = session.controllerClientSessionId
    if (prev === next) {
      return this.clone(session)
    }

    session.controllerClientSessionId = next
    // First bind (e.g. automation session later claimed by a desktop) grants HA.
    if (session.hostActionCapabilityVersion < 1) {
      session.hostActionCapabilityVersion = HOST_ACTION_CAPABILITY_VERSION
    }
    if (!session.hostActionToolGroups.length) {
      session.hostActionToolGroups = [...DEFAULT_HOST_ACTION_TOOL_GROUPS]
    }
    session.updatedAt = Date.now()
    this.persist(session)

    this.hostActionChannel?.rebind(session.sessionId, next)

    return this.clone(session)
  }

  /**
   * Patch durable per-session turn defaults.
   * Only keys present in `patch` are updated; null clears a stored default.
   * Applied as `send()` fallbacks when the turn payload omits the corresponding key.
   */
  patchSettings(sessionId: string, patch: NodeSessionSettings): NodeSessionRecord {
    const session = this.live.get(sessionId)
    if (!session) throw Object.assign(new Error('session not found'), { code: 'not_found' })
    if (session.closed || session.status === 'ended') {
      throw Object.assign(new Error('session is closed'), { code: 'failed_precondition' })
    }

    this.validateSettings(patch, session.harnessId)

    if (session.harnessId === 'codex' && 'apiProviderId' in patch) {
      assertCodexAccountSwitchAllowed(session.apiProviderId, patch.apiProviderId, session.transcript.length > 0 || session.status === 'streaming')
    }
    const apply = (key: 'permissionMode' | 'sandboxMode' | 'model' | 'effort' | 'apiProviderId' | 'agent' | 'serviceTier'): void => {
      if (!(key in patch)) return
      const next = normalizeSettingValue(patch[key])
      if (next === undefined) return
      session[key] = next
    }
    apply('permissionMode')
    apply('sandboxMode')
    apply('model')
    apply('effort')
    if (session.harnessId === 'opencode') apply('agent')
    if (session.harnessId === 'codex') apply('serviceTier')
    apply('apiProviderId')

    if (patch.claudeFastMode !== undefined && session.harnessId === 'claude') session.claudeFastMode = patch.claudeFastMode
    if (session.harnessId === 'codex' && patch.permissionPreset !== undefined) {
      session.permissionPreset = patch.permissionPreset
    }
    session.updatedAt = Date.now()
    this.persist(session)
    this.events.appendSession({
      sessionId: session.sessionId,
      eventType: SESSION_DURABLE_EVENT.settingsChanged,
      payload: {
        ...(session.claudeFastMode != null ? { claudeFastMode: session.claudeFastMode } : {}),
        permissionMode: session.permissionMode ?? null,
        sandboxMode: session.sandboxMode ?? null,
        model: session.model ?? null,
        effort: session.effort ?? null,
        ...(session.harnessId === 'opencode' ? { agent: session.agent ?? null } : {}),
        ...(session.harnessId === 'codex' ? { permissionPreset: session.permissionPreset ?? null } : {}),
        ...(session.serviceTier !== undefined ? { serviceTier: session.serviceTier } : {}),
        apiProviderId: session.apiProviderId ?? null,
      },
    })
    return this.clone(session)
  }

  validateSettings(patch: NodeSessionSettings, harnessId?: string): void {
    const codexPreset = patch.permissionPreset !== undefined && harnessId === 'codex'
      && (patch.permissionPreset === null || isCodexPermissionPreset(patch.permissionPreset))
    if (patch.mode !== undefined || patch.agentPreset !== undefined || patch.additionalDirectories !== undefined
      || patch.ultracode !== undefined || patch.contextWindow !== undefined
      || (patch.serviceTier !== undefined && harnessId !== 'codex')
      || (patch.permissionPreset !== undefined && !codexPreset) || patch.collaborationMode !== undefined || (patch.agent !== undefined && harnessId !== 'opencode')) {
      throw Object.assign(new Error('This node does not support desktop harness settings'), { code: 'unsupported' })
    }
  }

  /**
   * Fork a session into a new independent session on this node.
   *
   * Clones the durable transcript (optionally truncated at `forkFromMessageId`)
   * and title; source is left untouched. `cwd` is set on the fork (worktree path
   * or same-dir local).
   *
   * `providerResume` must be a **new** harness session/thread id from
   * `forkClaudeTranscript` / `forkCodexThread` — never the source id (that would
   * share live state). Omit / null when no SDK fork was performed (UI-only).
   */
  fork(input: {
    sourceSessionId: string
    /** Absolute host cwd for the forked session (worktree or shared local). */
    cwd?: string | null
    forkFromMessageId?: string
    /**
     * New provider resume token for the forked session
     * (e.g. `claude-session:<id>` / `thread:<id>`). Defaults to null.
     */
    providerResume?: string | null
  }): NodeSessionRecord {
    if (this.disposing) {
      throw Object.assign(new Error('runtime is shutting down'), { code: 'failed_precondition' })
    }
    const source = this.live.get(input.sourceSessionId)
    if (!source) throw Object.assign(new Error('session not found'), { code: 'not_found' })
    if (source.closed || source.status === 'ended') {
      throw Object.assign(new Error('session is closed'), { code: 'failed_precondition' })
    }
    if (source.transcript.length === 0 && !source.providerResume) {
      throw Object.assign(new Error('This session has no conversation to fork yet'), {
        code: 'failed_precondition',
      })
    }

    let transcript = source.transcript.map((t) => ({ ...t }))
    if (input.forkFromMessageId) {
      const idx = transcript.findIndex((b) => b.id === input.forkFromMessageId)
      if (idx >= 0) transcript = transcript.slice(0, idx + 1)
    }

    const now = Date.now()
    const cwd =
      input.cwd !== undefined
        ? input.cwd && input.cwd.trim()
          ? input.cwd.trim()
          : null
        : source.cwd
    const providerResume =
      input.providerResume !== undefined
        ? input.providerResume && input.providerResume.trim()
          ? input.providerResume.trim()
          : null
        : null
    const session: NodeSessionRecord = {
      sessionId: randomUUID(),
      projectId: source.projectId,
      harnessId: source.harnessId,
      providerId: source.providerId,
      title: forkSessionTitle(source.title),
      status: 'idle',
      transcript,
      pendingInteraction: null,
      providerResume,
      cwd,
      // Fork inherits durable turn defaults so the child keeps model/effort/etc.
      permissionMode: source.permissionMode ?? null,
      sandboxMode: source.sandboxMode ?? null,
      ...(source.permissionPreset ? { permissionPreset: source.permissionPreset } : {}),
      ...(source.serviceTier !== undefined ? { serviceTier: source.serviceTier } : {}),
      model: source.model ?? null,
      effort: source.effort ?? null,
      agent: source.agent ?? null,
      apiProviderId: source.apiProviderId ?? null,
      createdAt: now,
      updatedAt: now,
      isPinned: false,
      isHidden: false,
      // Fork title is derived; start unlocked so agent can rename the fork.
      isUserRenamed: false,
      tags: [],
      // Fork inherits controller binding (same paired desktop).
      controllerClientSessionId: source.controllerClientSessionId,
      hostActionCapabilityVersion: source.hostActionCapabilityVersion,
      hostActionToolGroups: [...(source.hostActionToolGroups ?? [])],
      alwaysAllowedTools: [...(source.alwaysAllowedTools ?? [])],
      // Forks of automation sessions are user sessions (not automation-owned).
      isAutomation: false,
      automationId: null,
      ...(!providerResume
        ? {
            forkMeta: {
              sourceSessionId: source.sessionId,
              ...(input.forkFromMessageId ? { forkFromMessageId: input.forkFromMessageId } : {}),
              pendingPreamble: buildMentionForkPreamble({
                sourceSessionId: source.sessionId,
                sourceTitle: source.title,
                forkFromMessageId: input.forkFromMessageId,
                mode: cwd && cwd !== source.cwd ? 'worktree' : 'local',
              }),
            },
          }
        : {}),
    }
    this.live.set(session.sessionId, session)
    this.persist(session)
    this.events.appendSession({
      sessionId: session.sessionId,
      eventType: SESSION_DURABLE_EVENT.created,
      payload: {
        projectId: session.projectId,
        harnessId: session.harnessId,
        providerId: session.providerId,
        forkedFromSessionId: source.sessionId,
        cwd: session.cwd,
        ...(session.serviceTier !== undefined ? { serviceTier: session.serviceTier } : {}),
      },
    })
    const sourceMessages = this.readModel?.messages(source.sessionId)
    if (sourceMessages) {
      const index = input.forkFromMessageId ? sourceMessages.findIndex(message => message.id === input.forkFromMessageId) : -1
      this.appendAgentEvent(session.sessionId, { type: 'transcript_replaced', messages: index >= 0 ? sourceMessages.slice(0, index + 1) : sourceMessages })
    }
    return this.clone(session)
  }

  /** Internal read-only archive projection; avoids cloning transcript bodies for header reads. */
  archiveEntries(): Iterable<Readonly<NodeSessionRecord>> {
    return this.live.values()
  }

  messageCount(sessionId: string): number {
    this.requireSessionId(sessionId)
    return this.readModel?.messageCount(sessionId) ?? this.live.get(sessionId)!.transcript.length
  }

  /**
   * Record who drives a session now on its stream, so a client watching it
   * names that device. A lease's change is recorded once.
   */
  publishControlHolder(sessionId: string, lease: ControlLease | null): void {
    if (!this.live.has(sessionId)) return
    const key = lease ? `${lease.leaseId}:${lease.generation}` : null
    if ((this.publishedHolders.get(sessionId) ?? null) === key) return
    if (key) this.publishedHolders.set(sessionId, key)
    else this.publishedHolders.delete(sessionId)
    const event: AgentEvent = { type: 'session_control_holder', holder: lease ? this.holderOf(lease) : null }
    this.events.appendSession({
      sessionId,
      eventType: SESSION_DURABLE_EVENT.agentEvent,
      payload: { event, ...(lease ? { holderClient: lease.holderClientId } : {}) },
    })
  }

  controlHolderFor(sessionId: string, readerClientSessionId: string): SessionControlHolder | null {
    const lease = this.leases.get?.({ environmentId: this.environmentId, sessionId }) ?? null
    return lease && lease.holderClientId !== readerClientSessionId ? this.holderOf(lease) : null
  }

  /** Clients hold a node's leases themselves; a phone a controller relays acts under that controller. */
  private holderOf(lease: ControlLease): SessionControlHolder {
    return { kind: 'controller', label: this.controllerLabel?.(lease.holderClientId) ?? null }
  }

  get(sessionId: string, options?: { includeTranscript?: boolean }): NodeSessionRecord | null {
    const s = this.live.get(sessionId)
    return s ? this.clone(s, options?.includeTranscript) : null
  }

  /** The harness still runs background work for this session after its turn. */
  isBackground(sessionId: string): boolean {
    return this.backgroundSessions.has(sessionId)
  }

  private noteBackgroundStatus(sessionId: string, event: AgentEvent): void {
    if (event.type !== 'status_change') return
    if (event.status === 'background') this.backgroundSessions.add(sessionId)
    else this.backgroundSessions.delete(sessionId)
  }

  /**
   * Before an announced upgrade stops the node: the sessions running a turn
   * now, and those between turns with background work the stop will kill.
   * The coming interruption is recorded as a restart, not a client's Stop, so
   * collaboration does not report it as one.
   */
  prepareRestart(): RestartResumeSessions {
    const sessionIds: string[] = []
    const backgroundSessionIds: string[] = []
    for (const session of this.live.values()) {
      if (session.closed) continue
      if (session.status === 'streaming') sessionIds.push(session.sessionId)
      else if (this.backgroundSessions.has(session.sessionId)) backgroundSessionIds.push(session.sessionId)
    }
    for (const sessionId of sessionIds) this.interruptReasons.set(sessionId, 'node_restart')
    return { sessionIds, backgroundSessionIds }
  }

  /**
   * After the restart: the turn it cut off reads as complete, because a
   * model-only turn is about to continue it (`restart-resume.ts`). Durable,
   * so every client replaying the log sees the same.
   */
  settleRestartedTurn(sessionId: string): void {
    if (!this.live.has(sessionId) || !this.readModel) return
    for (const messageId of restartedTurnMessageIds(this.readModel.messages(sessionId))) {
      this.events.appendSession({
        sessionId,
        eventType: SESSION_DURABLE_EVENT.agentEvent,
        payload: { event: { type: 'message_complete', messageId } },
      })
    }
  }

  list(
    projectId?: string,
    options?: { limit?: number; offset?: number; rootsOnly?: boolean; parentSessionId?: string },
  ): NodeSessionRecord[] {
    const inProject = [...this.live.values()].filter((s) => !projectId || s.projectId === projectId)
    const byRecency = (a: NodeSessionRecord, b: NodeSessionRecord) =>
      (b.updatedAt ?? 0) - (a.updatedAt ?? 0) || (b.createdAt ?? 0) - (a.createdAt ?? 0)
    const parentSessionId = options?.parentSessionId?.trim() || ''
    const childCounts = new Map<string, number>()
    let rows: NodeSessionRecord[]
    if (parentSessionId) {
      rows = inProject.filter((s) => (s.parentSessionId ?? s.externalParent?.sessionId) === parentSessionId && s.isHidden !== true && s.isSettled !== true)
      rows.sort(byRecency)
    } else if (options?.rootsOnly) {
      const familyUpdated = new Map<string, number>()
      for (const session of inProject) {
        if (session.parentSessionId && session.isHidden !== true && session.isSettled !== true) {
          childCounts.set(session.parentSessionId, (childCounts.get(session.parentSessionId) ?? 0) + 1)
          const ts = session.updatedAt ?? session.createdAt ?? 0
          familyUpdated.set(session.parentSessionId, Math.max(familyUpdated.get(session.parentSessionId) ?? 0, ts))
        }
        if (!session.parentSessionId) {
          const ts = session.updatedAt ?? session.createdAt ?? 0
          familyUpdated.set(session.sessionId, Math.max(familyUpdated.get(session.sessionId) ?? 0, ts))
        }
      }
      rows = inProject.filter((s) => !s.parentSessionId)
      rows.sort((a, b) => (familyUpdated.get(b.sessionId) ?? 0) - (familyUpdated.get(a.sessionId) ?? 0) || byRecency(a, b))
    } else {
      rows = inProject.sort(byRecency)
    }
    const offset = Math.max(0, options?.offset ?? 0)
    const limited =
      options?.limit != null && options.limit >= 0
        ? rows.slice(offset, offset + options.limit)
        : offset > 0
          ? rows.slice(offset)
          : rows
    return limited.map((s) => {
      const cloned = this.clone(s)
      const childCount = childCounts.get(s.sessionId) ?? 0
      if (childCount > 0) cloned.childCount = childCount
      return cloned
    })
  }

  snapshotSequence(): string {
    return this.events.headSequence()
  }

  onEventsAppended(listener: (envelope: EnvironmentEventEnvelope) => void): () => void {
    return this.events.onAppend(listener)
  }

  streamEpoch(): string {
    return this.events.epoch
  }

  streamingAfter(sessionId: string, version: number): EnvironmentEventEnvelope[] | null {
    return this.events.streamingAfter(sessionId, version)
  }

  streamingEvents(): EnvironmentEventEnvelope[] {
    return this.events.streaming()
  }

  listEventsAfter(afterSequence: string, reader?: { clientSessionId: string }): EnvironmentEventEnvelope[] {
    return this.events.listAfter(afterSequence).map((envelope) => this.viewEvent(envelope, reader))
  }

  /**
   * Mod events are addressed per reader; a host request no longer pending
   * reads as empty. The holder of a session reads itself as nobody, and no
   * reader learns the holder's client id.
   */
  viewEvent(envelope: EnvironmentEventEnvelope, reader?: { clientSessionId: string }): EnvironmentEventEnvelope {
    if (envelope.aggregateType !== 'session' || envelope.eventType !== SESSION_DURABLE_EVENT.agentEvent) return envelope
    const payload = envelope.payload as { event?: AgentEvent; holderClient?: string } | null
    const event = payload?.event
    if (event?.type === 'session_control_holder') {
      const self = !!payload?.holderClient && payload.holderClient === reader?.clientSessionId
      return { ...envelope, payload: { event: self ? { ...event, holder: null } : event } }
    }
    if (!event?.type.startsWith('mod_')) return envelope
    if (event.type === 'mod_host_request' && !this.turnRunner.isModHostRequestPending?.(envelope.aggregateId, event.requestId)) {
      return { ...envelope, payload: {} }
    }
    return reader ? { ...envelope, payload: { ...payload, event: asNodeReaderModEvent(event, reader.clientSessionId) } } : envelope
  }

  /** Paged messages for `session.messages.list`, from the read model. */
  listMessages(input: {
    sessionId: string
    cursor?: string | number | null
    limit?: number
  }): SessionMessagesListResult {
    const sessionId = String(input.sessionId ?? '').trim()
    this.requireReadModel()
    return pageSessionMessageCatalog(sessionId, this.mcpAppMessageCatalog(sessionId), {
      cursor: input.cursor,
      limit: input.limit,
    })
  }

  /** `session.load`: the session's reduced state and a page of its messages, at its current version. */
  load(input: import('@superone/shared/environment').SessionLoadRequest): SessionLoadResult {
    const sessionId = this.requireSessionId(input.sessionId)
    const read = this.requireReadModel().snapshot(sessionId, input)
    const snapshot = input.includeState === false ? read : { ...read, state: this.withSessionFacts(sessionId, read.state) }
    // The newest page ends with the session's last message.
    return snapshot.after == null ? { ...snapshot, messages: this.withProviderResume(sessionId, snapshot.messages) } : snapshot
  }

  /**
   * Facts the session record holds and the reduced events may not: its
   * permission mode, which a session can keep from creation without any event
   * naming it, and a deleted worktree, which reads as removed. The desktop
   * host lays its live settings over its reads the same way.
   */
  private withSessionFacts(sessionId: string, state: Record<string, unknown>): Record<string, unknown> {
    const session = this.live.get(sessionId)
    if (!session) return state
    const missing = this.missingWorktree(session)
    return {
      ...state,
      ...(session.permissionMode ? { permissionMode: session.permissionMode } : {}),
      ...(session.harnessId === 'codex' && session.permissionPreset ? { selectedCodexPermissionPreset: session.permissionPreset } : {}),
      ...(session.continuedIn ? { continuedIn: session.continuedIn } : {}),
      ...(session.continuedFrom ? { continuedFrom: session.continuedFrom } : {}),
      ...missing,
    }
  }

  /**
   * The mode the provider reports it is in becomes the session's mode, as a
   * client's patch would: a mode it fell back from, or one it left (plan
   * mode), is not the one the next turn or a reader should see.
   */
  private followReportedPermissionMode(session: NodeSessionRecord, event: AgentEvent): void {
    const mode = event.type === 'agent_setting_change' ? event.patch?.permissionMode : undefined
    if (!mode || mode === session.permissionMode) return
    session.permissionMode = mode
    this.persist(session)
  }

  private missingWorktree(session: Pick<NodeSessionRecord, 'cwd' | 'projectId'>) {
    return missingWorktreeState(session.cwd, this.projectPath?.(session.projectId) ?? null)
  }

  /** A session whose worktree was deleted is read-only: no client, peer or wake starts a turn in it. */
  private assertWorktreePresent(session: NodeSessionRecord): void {
    if (!this.missingWorktree(session)) return
    throw Object.assign(new Error(`Session ${session.sessionId} is read-only because its worktree was removed: ${session.cwd}`),
      { code: 'failed_precondition' })
  }

  /**
   * Bounded `session.transcriptWindow` read. `read` runs in this turn.
   * A cold checkpoint stays out of the read-model cache.
   */
  readTranscriptWindow<T>(input: {
    sessionId: string
    includeState: boolean
    read: (view: {
      transcript: TranscriptAccess
      state: Record<string, unknown>
      cursor: SessionLoadResult['cursor']
    }) => T
  }): Promise<T> {
    const sessionId = this.requireSessionId(input.sessionId)
    const opened = this.requireReadModel().openWindow(sessionId, input.includeState)
    const resume = this.live.get(sessionId)?.providerResume
    const last = opened.transcript.count - 1
    const transcript = !resume ? opened.transcript : {
      ...opened.transcript,
      messageAt: (index: number) => {
        const message = opened.transcript.messageAt(index)
        if (index !== last || message.role !== 'assistant' || message.resumePointId) return message
        return { ...message, resumePointId: resume }
      },
    }
    const state = input.includeState ? this.withSessionFacts(sessionId, opened.state) : opened.state
    return Promise.resolve(input.read({ transcript, state, cursor: opened.cursor }))
  }

  /** The session's reduced transcript now; a host without a read model keeps none. */
  messages(sessionId: string): ChatMessage[] {
    sessionId = this.requireSessionId(sessionId)
    return this.withProviderResume(sessionId, this.readModel?.messages(sessionId) ?? [])
  }

  private readMentionedSession(sessionId: string): MentionedSessionData | null {
    const entry = this.live.get(sessionId)
    if (!entry || entry.isHidden) return null
    const messages: ChatMessage[] = this.readModel
      ? this.messages(sessionId)
      : entry.transcript
          .filter((block): block is typeof block & { role: 'user' | 'assistant' } =>
            block.role === 'user' || block.role === 'assistant',
          )
          .map((block) => ({
            id: block.id,
            role: block.role,
            status: 'complete' as const,
            providerId: entry.providerId,
            content: [{ type: 'text' as const, text: block.text }],
            createdAt: new Date(block.createdAt).toISOString(),
          }))
    const lastUser = entry.transcript.findLast((b) => b.role === 'user')?.createdAt
    return {
      sessionId: entry.sessionId,
      title: entry.title,
      harness: entry.harnessId,
      model: entry.model,
      createdAt: entry.createdAt,
      lastActiveAt: lastUser ?? entry.updatedAt ?? entry.createdAt,
      messageCount: this.messageCount(sessionId),
      tags: entry.tags,
      messages,
    }
  }

  /** Details need only the original block, including when the window was a cold bounded read. */
  detailMessage(sessionId: string, messageId: string): ChatMessage | null {
    return this.readModel?.detailMessage(this.requireSessionId(sessionId), messageId) ?? null
  }

  /**
   * The stored attachment behind a transcript thumbnail: from the message, or
   * from a queued turn the transcript shows by its client message id.
   */
  attachment(sessionId: string, messageId: string, ref: { attachmentId?: string; name: string }): ImageAttachment | null {
    const matches = (item: { id?: string; name?: string }) => ref.attachmentId ? item.id === ref.attachmentId : item.name === ref.name
    const stored = this.detailMessage(sessionId, messageId)?.attachments?.find(matches)
    if (stored) return stored
    const queued = this.turnQueues.get(sessionId)?.find((turn) => turn.clientMessageId === messageId)?.images?.find(matches)
    return queued ? { ...queued, name: queued.name ?? ref.name } : null
  }

  /** The session's messages as catalog blocks; a host without a read model keeps none. */
  private mcpAppMessageCatalog(sessionId: string) {
    return this.messages(sessionId).map((message, i) => chatMessageToSessionMessageBlock(message, i))
  }

  /** Blob hashes every stored session references; reading a transcript costs, so unchanged sessions reuse their last result. */
  private mcpAppResourceReferences(): Set<string> {
    const references = new Set<string>()
    // `live` mirrors the store (hydrated at start); reading the store would parse every transcript.
    for (const sessionId of this.live.keys()) {
      let hashes = this.mcpAppHashes.get(sessionId)
      if (!hashes) {
        hashes = mcpAppResourceHashes(this.mcpAppMessageCatalog(sessionId))
        this.mcpAppHashes.set(sessionId, hashes)
      }
      for (const hash of hashes) references.add(hash)
    }
    return references
  }

  /** The last assistant message carries the harness resume id, which forks resume from. */
  private withProviderResume(sessionId: string, messages: ChatMessage[]): ChatMessage[] {
    const resume = this.live.get(sessionId)?.providerResume
    const last = messages.at(-1)
    if (!resume || last?.role !== 'assistant' || last.resumePointId) return messages
    return [...messages.slice(0, -1), { ...last, resumePointId: resume }]
  }

  private requireSessionId(sessionId: string): string {
    if (!sessionId) {
      throw Object.assign(new Error('sessionId required'), { code: 'invalid_argument' })
    }
    if (!this.live.has(sessionId)) {
      throw Object.assign(new Error('session not found'), { code: 'not_found' })
    }
    return sessionId
  }

  private requireReadModel(): SessionReadModel {
    if (!this.readModel) throw Object.assign(new Error('this host keeps no read model'), { code: 'unsupported' })
    return this.readModel
  }

  resolveMcpAppAttachment(sessionId: string, appInstanceId: string): McpAppsResolvedAttachment {
    const target = this.mcpAppIndex.resolve(sessionId, appInstanceId, this.events.headSequence(), () => this.mcpAppMessageCatalog(sessionId))
    if (target.app.binding.node !== this.environmentId || target.app.binding.session !== sessionId) throw new McpAppsError('denied', 'MCP App attachment does not belong to this session')
    return { ...target, projectId: this.live.get(sessionId)!.projectId }
  }

  loadMcpAppResource(sessionId: string, appInstanceId: string): McpAppResourceSnapshot {
    return hydrateMcpAppResource(this.resolveMcpAppAttachment(sessionId, appInstanceId).app, this.mcpAppResources)
  }

  updateMcpApp(sessionId: string, appInstanceId: string, update: McpAppAttachmentUpdate): void {
    const target = this.resolveMcpAppAttachment(sessionId, appInstanceId)
    const patch = mcpAppStatePatch(target.app, update, this.mcpAppResources)
    this.events.appendSession({ sessionId, eventType: SESSION_DURABLE_EVENT.agentEvent, payload: {
      event: { type: 'mcp_app_updated', messageId: target.messageId, appInstanceId, update: patch } satisfies AgentEvent,
    } })
    this.mcpAppContexts.delete(sessionId)
  }

  private mcpAppContextInput(sessionId: string): ReturnType<typeof mcpAppModelContextInput> {
    const cached = this.mcpAppContexts.get(sessionId)
    if (cached !== undefined) return cached
    const text = mcpAppModelContextInput(this.mcpAppMessageCatalog(sessionId))
    this.mcpAppContexts.set(sessionId, text)
    return text
  }

  async send(input: {
    sessionId: string
    text: string
    /** Stable user block id shared by optimistic UI, live echo and history. */
    clientMessageId?: string
    client: { clientSessionId: string }
    leaseId: string
    generation: string
    requestId?: string
    /** UI-selected model for this turn (optional; falls back to session.model). */
    model?: string | null
    /** Reasoning / thinking effort for this turn (falls back to session.effort). */
    effort?: string | null
    /** Inline image/document attachments for this turn. */
    images?: TurnImageAttachment[]
    userMessageContent?: MessageDisplayFields['userMessageContent']
    userSelections?: MessageDisplayFields['userSelections']
    replyComments?: MessageDisplayFields['replyComments']
    contexts?: MessageDisplayFields['contexts']
    /** A launch task from the controller's agent; see `controllerLaunchTask`. */
    collaboration?: MessageDisplayFields['collaboration']
    automationTrigger?: MessageDisplayFields['automationTrigger']
    webhookTrigger?: MessageDisplayFields['webhookTrigger']
    echoUserMessage?: boolean
    /** Who wrote the text. A host wake stays out of the human transcript. */
    source?: ChatMessageSource
    /** Voice delegation stamp copied onto the durable user row. */
    codexTimeline?: CodexTimelineMetadata
    /** Claude-style permission mode for this turn (falls back to session.permissionMode). */
    permissionMode?: string | null
    /** Sandbox policy for this turn (falls back to session.sandboxMode). */
    sandboxMode?: string | null
    claudeFastMode?: boolean | null
    /** Extra readable directories. */
    additionalDirectories?: string[]
    /** Caller scopes before the dispatcher adds project folders; desktop Session joins its own project set. */
    callerAdditionalDirectories?: string[]
    /** Claude SDK skills allow-list (desktop disabled-skills parity). */
    enabledSkills?: string[]
    /** Skills to exclude when enabledSkills is not provided. */
    disabledSkills?: string[]
    /** Node provider credential id for API keys this turn (falls back to session.apiProviderId). */
    apiProviderId?: string | null
    /** Codex turn kind (run|steer|review|compact). */
    turnKind?: 'run' | 'steer' | 'review' | 'compact' | null
    /** Explicit originating Codex provider identities for a new turn. */
    parentTurnId?: string
    rootTurnId?: string
    /** Codex collaboration mode. */
    collaborationMode?: string | Record<string, unknown> | null
    /** Codex review/start target. */
    reviewTarget?: unknown
    /** Claude Ultracode from this turn on; omitted keeps the live process's. */
    ultracode?: boolean
    /** Mentioned sessions on other machines, read by the sending desktop. */
    mentionedSessions?: MentionedSessionData[]
  } & SessionSendSelections): Promise<NodeSessionRecord> {
    if (this.disposing) {
      throw Object.assign(new Error('runtime is shutting down'), { code: 'failed_precondition' })
    }
    const session = this.live.get(input.sessionId)
    if (!session) throw Object.assign(new Error('session not found'), { code: 'not_found' })

    const ref: SessionRef = { environmentId: this.environmentId, sessionId: session.sessionId }
    this.leases.assertValid({
      resource: ref,
      leaseId: input.leaseId,
      generation: input.generation,
      holderClientId: input.client.clientSessionId,
    })

    if (this.interrupts.has(input.sessionId)) {
      throw Object.assign(new Error('Session is still stopping'), { code: 'failed_precondition' })
    }
    if (session.closed || session.status === 'ended') {
      throw Object.assign(new Error('session is closed'), { code: 'failed_precondition' })
    }
    this.assertWorktreePresent(session)
    const queuePriority = input.priority === 'next' || input.priority === 'later'
    if (SESSION_SEND_SELECTION_KEYS.some(key => input[key] !== undefined
      && !(key === 'priority' && queuePriority)
      && !(session.harnessId === 'opencode' && (key === 'agent' || key === 'priority' || key === 'steer'))
      && !(session.harnessId === 'claude' && (key === 'priority' || key === 'steer'))
      && !(session.harnessId === 'codex' && (key === 'permissionPreset' || key === 'serviceTier' || key === 'steer')))) {
      throw Object.assign(new Error('This node does not support desktop composer send selections'), { code: 'unsupported' })
    }
    if (session.harnessId === 'codex' && input.permissionPreset !== undefined) {
      if (input.permissionPreset !== null && !isCodexPermissionPreset(input.permissionPreset)) {
        throw Object.assign(new Error('This node does not support desktop harness settings'), { code: 'unsupported' })
      }
      session.permissionPreset = input.permissionPreset
    }
    const taken = this.userRow(session, input.clientMessageId)
    if (taken && !taken.metadata?.sendFailure) return this.clone(session)
    if (session.harnessId === 'opencode' && input.agent?.trim()) session.agent = input.agent.trim()

    // Turn payload wins; omitted/empty keys fall back to durable session settings
    // so remote clients need not re-send model/effort/etc. every turn.
    const pick = (
      provided: string | null | undefined,
      stored: string | null | undefined,
    ): string | null | undefined => {
      if (typeof provided === 'string' && provided.trim()) return provided.trim()
      if (provided === null) return null
      if (typeof stored === 'string' && stored.trim()) return stored.trim()
      return stored ?? undefined
    }

    const turnKind = input.turnKind ?? null

    const turnOpts: TurnOpts = {
      // Explicit queue priority must also be consumed if the live turn ended
      // while the request was in transit: the sender already staged its card.
      parkInComposer: input.source !== 'task-notification' && (queuePriority
        || (session.status === 'streaming' && session.harnessId !== 'cursor' && (!turnKind || turnKind === 'run'))),
      text: input.text,
      clientMessageId: input.clientMessageId,
      ...parseMessageDisplay(input),
      ...(input.collaboration
        ? { collaboration: controllerLaunchTask(input.collaboration, this.controllerLabel?.(input.client.clientSessionId)) }
        : {}),
      echoUserMessage: input.echoUserMessage,
      source: input.source,
      ...(input.codexTimeline?.provenance === 'realtime-delegated' ? { codexTimeline: {
        provenance: 'realtime-delegated' as const,
        ...(input.codexTimeline.turnId ? { turnId: input.codexTimeline.turnId } : {}),
      } } : {}),
      requestId: input.requestId,
      model: pick(input.model, session.model),
      effort: pick(input.effort, session.effort),
      serviceTier: input.serviceTier === undefined ? session.serviceTier : normalizeSettingValue(input.serviceTier),
      ...(session.harnessId === 'opencode' ? { agent: session.agent } : {}),
      images: input.images,
      permissionMode: pick(input.permissionMode, session.permissionMode),
      sandboxMode: pick(input.sandboxMode, session.sandboxMode),
      additionalDirectories: input.additionalDirectories,
      enabledSkills: input.enabledSkills,
      disabledSkills: input.disabledSkills,
      apiProviderId: session.harnessId === 'codex' ? input.apiProviderId ?? session.apiProviderId : pick(input.apiProviderId, session.apiProviderId),
      turnKind,
      parentTurnId: input.parentTurnId,
      rootTurnId: input.rootTurnId,
      collaborationMode: input.collaborationMode,
      reviewTarget: input.reviewTarget,
      ultracode: input.ultracode,
      claudeFastMode: input.claudeFastMode ?? session.claudeFastMode ?? undefined,
      ...(input.mentionedSessions ? { mentionedSessions: input.mentionedSessions } : {}),
    }

    const submit = async () => {
      // Always accept the user message into the durable transcript (queue or run).
      if (session.harnessId === 'codex') {
        assertCodexAccountSwitchAllowed(session.apiProviderId, turnOpts.apiProviderId, session.transcript.length > 0)
        session.apiProviderId = turnOpts.apiProviderId ?? session.apiProviderId
      }
      this.appendUserMessage(session, turnOpts)

      if (session.status === 'streaming') {
        // Composer messages stay host-queued; only an explicit steer joins a live turn.
        const harnessId = session.harnessId || 'claude'
        const liveInject = (harnessId === 'claude' && input.source === 'task-notification') ||
          (harnessId === 'codex' && turnOpts.turnKind === 'steer')
        if (liveInject) {
          this.beginTurn(session, turnOpts)
          return this.clone(session)
        }
        this.enqueueTurn(session, turnOpts)
        const shouldSteer = Boolean(input.steer || (harnessId === 'claude' && input.priority === 'now'))
        if (shouldSteer && turnOpts.parkInComposer) {
          const assertControl = () => this.leases.assertValid({ resource: ref, leaseId: input.leaseId,
            generation: input.generation, holderClientId: input.client.clientSessionId })
          await this.callOperation(session.sessionId, 'session.steer', { clientMessageId: turnOpts.clientMessageId }, assertControl).catch(() => {})
        }
        return this.clone(session)
      }

      this.beginTurn(session, turnOpts)
      return this.clone(session)
    }
    // Hidden wakes have no user row to serve as the retry receipt. Keep their
    // notification IDs in the same durable receipt store as artifact wakes.
    if (input.source === 'task-notification' && input.clientMessageId) {
      await this.notificationWakes.deliverOnce(session.sessionId, input.clientMessageId, submit)
      return this.clone(session)
    }
    return submit()
  }

  /**
   * Host-initiated turn without a control lease (collaboration initial task).
   * Still rejects closed/disposing sessions. Falls back to durable session settings.
   */
  async sendWithoutLease(input: {
    sessionId: string
    text: string
    clientMessageId?: string
    images?: TurnImageAttachment[]
    echoUserMessage?: boolean
    requestId?: string
    model?: string | null
    effort?: string | null
    permissionMode?: string | null
    sandboxMode?: string | null
    claudeFastMode?: boolean | null
    apiProviderId?: string | null
    /** A peer's task or a host wake; absent for the user's own text. */
    source?: ChatMessageSource
    /** A launch task from an agent on this node, named after its session. */
    collaboration?: MessageDisplayFields['collaboration']
    userMessageContent?: MessageDisplayFields['userMessageContent']
    automationTrigger?: MessageDisplayFields['automationTrigger']
    webhookTrigger?: MessageDisplayFields['webhookTrigger']
  }, delivery?: { onInputAccepted: () => void; beforeInput?: () => void }): Promise<NodeSessionRecord> {
    if (this.disposing) {
      throw Object.assign(new Error('runtime is shutting down'), { code: 'failed_precondition' })
    }
    const session = this.live.get(input.sessionId)
    if (!session) throw Object.assign(new Error('session not found'), { code: 'not_found' })
    if (this.interrupts.has(input.sessionId)) {
      throw Object.assign(new Error('Session is still stopping'), { code: 'failed_precondition' })
    }
    if (session.closed || session.status === 'ended') {
      throw Object.assign(new Error('session is closed'), { code: 'failed_precondition' })
    }
    this.assertWorktreePresent(session)

    const taken = this.userRow(session, input.clientMessageId)
    if (taken && !taken.metadata?.sendFailure) return this.clone(session)

    const pick = (
      provided: string | null | undefined,
      stored: string | null | undefined,
    ): string | null | undefined => {
      if (typeof provided === 'string' && provided.trim()) return provided.trim()
      if (provided === null) return null
      if (typeof stored === 'string' && stored.trim()) return stored.trim()
      return stored ?? undefined
    }

    const admission = delivery ? new InputAdmission(delivery) : undefined
    const turnOpts: TurnOpts = {
      inputAdmission: admission,
      text: input.text,
      clientMessageId: input.clientMessageId,
      images: input.images,
      echoUserMessage: input.echoUserMessage,
      requestId: input.requestId,
      model: pick(input.model, session.model),
      effort: pick(input.effort, session.effort),
      serviceTier: session.serviceTier,
      permissionMode: pick(input.permissionMode, session.permissionMode),
      sandboxMode: pick(input.sandboxMode, session.sandboxMode),
      apiProviderId: session.harnessId === 'codex' ? input.apiProviderId ?? session.apiProviderId : pick(input.apiProviderId, session.apiProviderId),
      source: input.source,
      claudeFastMode: input.claudeFastMode ?? session.claudeFastMode ?? undefined,
      ...(input.collaboration ? { collaboration: input.collaboration } : {}),
      ...(input.userMessageContent ? { userMessageContent: input.userMessageContent } : {}),
      ...(input.automationTrigger ? { automationTrigger: input.automationTrigger } : {}),
      ...(input.webhookTrigger ? { webhookTrigger: input.webhookTrigger } : {}),
    }

    if (session.harnessId === 'codex') {
      assertCodexAccountSwitchAllowed(session.apiProviderId, turnOpts.apiProviderId, session.transcript.length > 0)
      session.apiProviderId = turnOpts.apiProviderId ?? session.apiProviderId
    }
    this.appendUserMessage(session, turnOpts)

    if (session.status === 'streaming') {
      // Match send(): Claude live inject + Codex mid-stream steer/run concurrent;
      // other harnesses FIFO-queue.
      let turnKind = turnOpts.turnKind ?? null
      const harnessId = session.harnessId || 'claude'
      if (!turnKind && harnessId === 'codex') {
        turnKind = 'steer'
        turnOpts.turnKind = 'steer'
      }
      const liveInject = takesInputMidTurn(harnessId) &&
        (harnessId !== 'codex' || turnKind === 'steer' || turnKind === 'run')
      if (liveInject) {
        if (harnessId === 'codex' && turnOpts.turnKind === 'run') {
          turnOpts.turnKind = 'steer'
        }
        this.beginTurn(session, turnOpts)
        if (admission) await admission.promise
        return this.clone(session)
      }
      this.enqueueTurn(session, turnOpts)
      if (admission) await admission.promise
      return this.clone(session)
    }

    this.beginTurn(session, turnOpts)
    if (admission) await admission.promise
    return this.clone(session)
  }

  /**
   * Deliver a host-built completion notification for finished artifact
   * transfers (`docs/architecture/session-sync-zone.md` §5.3). Controller-bound like
   * the Host Action channel, and idempotent by `notificationId` so a desktop
   * retry after a dropped ACK injects the turn once. The text is built on the
   * node from files it has confirmed — the desktop cannot inject arbitrary
   * text as a user turn through this path.
   */
  async notifyArtifactsCompleted(input: {
    sessionId: string
    controllerClientSessionId: string
    notificationId: string
    text: string
    peerAdmitted?: boolean
  }): Promise<{ delivered: boolean }> {
    const session = this.live.get(input.sessionId)
    if (!session) throw Object.assign(new Error('session not found'), { code: 'not_found' })
    if (!input.peerAdmitted && (!session.controllerClientSessionId || session.controllerClientSessionId !== input.controllerClientSessionId)) {
      throw Object.assign(new Error('not the session controller'), { code: 'forbidden' })
    }
    return this.notificationWakes.deliverOnce(input.sessionId, input.notificationId, () =>
      this.sendWithoutLease({ sessionId: input.sessionId, text: input.text, source: 'task-notification' }))
  }

  private appendUserMessage(session: NodeSessionRecord, opts: TurnOpts): void {
    // The turn still runs; the transcript just keeps no bubble for a model-only wake.
    if (isModelOnlyHostWake(opts)) return
    const failed = this.userRow(session, opts.clientMessageId)
    if (failed?.metadata?.sendFailure) {
      // Sent again under the same id: the row runs now and is no longer failed.
      const { sendFailure: _, ...metadata } = failed.metadata
      if (Object.keys(metadata).length > 0) failed.metadata = metadata
      else delete failed.metadata
      opts.userBlockId = failed.id
      session.updatedAt = Date.now()
      this.persist(session)
      this.appendAgentEvent(session.sessionId, { type: 'user_message_send_retried', clientMessageId: failed.id }, opts.requestId)
      return
    }
    const userBlock: TranscriptBlock = {
      // Keep the same canonical id in both durable history and the event log.
      // Peers still receive the message; only the sender already has this id.
      id: opts.clientMessageId || randomUUID(),
      role: 'user',
      text: opts.text,
      ...(opts.userMessageContent ? { userMessageContent: opts.userMessageContent } : {}),
      ...(opts.contexts?.length ? { contexts: opts.contexts } : {}),
      ...(opts.userSelections?.length ? { userSelections: opts.userSelections } : {}),
      ...(opts.replyComments?.length ? { replyComments: opts.replyComments } : {}),
      ...(opts.collaboration ? { collaboration: opts.collaboration } : {}),
      ...(opts.automationTrigger ? { automationTrigger: opts.automationTrigger } : {}),
      ...(opts.webhookTrigger ? { webhookTrigger: opts.webhookTrigger } : {}),
      ...(opts.images?.length ? { attachments: opts.images } : {}),
      createdAt: Date.now(),
      ...(opts.parkInComposer ? { queued: true, queuedInComposer: true } : {}),
    }
    session.transcript.push(userBlock)
    opts.userBlockId = userBlock.id
    session.updatedAt = Date.now()

    let autoTitle: string | null = null
    if (!session.title || !session.title.trim()) {
      autoTitle = deriveSessionTitleFromUserText(opts.text)
      if (autoTitle) session.title = autoTitle
    }

    this.persist(session)
    this.events.appendSession({
      sessionId: session.sessionId,
      eventType: SESSION_DURABLE_EVENT.userMessage,
      payload: {
        blockId: userBlock.id,
        text: opts.text,
        ...(opts.parkInComposer ? { queued: true } : {}),
        ...(userBlock.userMessageContent ? { userMessageContent: userBlock.userMessageContent } : {}),
        ...(userBlock.contexts ? { contexts: userBlock.contexts } : {}),
        ...(userBlock.userSelections ? { userSelections: userBlock.userSelections } : {}),
        ...(userBlock.replyComments ? { replyComments: userBlock.replyComments } : {}),
        ...(userBlock.collaboration ? { collaboration: userBlock.collaboration } : {}),
        ...(userBlock.automationTrigger ? { automationTrigger: userBlock.automationTrigger } : {}),
        ...(userBlock.webhookTrigger ? { webhookTrigger: userBlock.webhookTrigger } : {}),
        ...(userBlock.attachments ? { attachments: userBlock.attachments } : {}),
        ...(opts.echoUserMessage ? { echoUserMessage: true } : {}),
        ...(opts.source ? { source: opts.source } : {}),
        ...(opts.codexTimeline ? { codexTimeline: opts.codexTimeline } : {}),
      },
      causationRequestId: opts.requestId,
    })
    if (autoTitle) {
      this.events.appendSession({
        sessionId: session.sessionId,
        eventType: SESSION_DURABLE_EVENT.renamed,
        payload: { title: autoTitle, source: 'agent' },
        causationRequestId: opts.requestId,
      })
    }
  }

  private userRow(session: NodeSessionRecord, id: string | undefined): TranscriptBlock | undefined {
    return id ? session.transcript.find((block) => block.role === 'user' && block.id === id) : undefined
  }

  private appendAgentEvent(sessionId: string, event: AgentEvent, causationRequestId?: string): void {
    this.events.appendSession({ sessionId, eventType: SESSION_DURABLE_EVENT.agentEvent, payload: { event }, causationRequestId })
  }

  async callOperation(sessionId: string, method: string, input: Record<string, unknown>, assertControl: () => void = () => {}) {
    const session = this.live.get(sessionId)
    if (!session || session.closed) throw Object.assign(new Error('session not found'), { code: 'not_found' })
    if (method === 'session.answerAsyncQuestion') {
      assertControl()
      if (this.disposing || session.status === 'ended') throw Object.assign(new Error('session is closed'), { code: 'failed_precondition' })
      this.assertWorktreePresent(session)
      return answerNodeAsyncQuestion(session, this.messages(sessionId), input, async (message, text) => {
        const admission = new InputAdmission({
          beforeInput: assertControl,
          onInputAccepted: () => {
            session.transcript.push({ id: message.id, role: 'user', text, createdAt: Date.parse(message.createdAt),
              userMessageContent: message.content, ...(message.metadata ? { metadata: message.metadata } : {}) })
            session.updatedAt = Date.now()
            this.persist(session)
            this.events.appendSession({ sessionId, eventType: SESSION_DURABLE_EVENT.userMessage,
              payload: { blockId: message.id, text, message, echoUserMessage: true } })
          },
        })
        this.beginTurn(session, { text, userBlockId: message.id, inputAdmission: admission,
          // The Codex runner steers a live turn and starts normally when it has ended.
          turnKind: 'run', model: session.model, effort: session.effort, serviceTier: session.serviceTier, apiProviderId: session.apiProviderId,
          permissionMode: session.permissionMode, sandboxMode: session.sandboxMode })
        await admission.promise
      })
    }
    if (method === 'session.steer' || method === 'session.dequeue') return operateNodeQueue(method, input, {
      session, queue: this.turnQueues.get(sessionId) ?? [], admitting: this.queueAdmissions,
      runner: this.turnRunner, assertControl,
      promoteTurn: async (turn, priority) => {
        const admission = new InputAdmission({ beforeInput: assertControl,
          onInputAccepted: () => this.consumeComposerQueued(session, turn) })
        this.beginTurn(session, { ...turn, steerPriority: priority, inputAdmission: admission,
          ...(session.harnessId === 'codex' ? { turnKind: 'steer' } : {}) })
        await admission.promise
      },
      restored: queue => {
        this.turnQueues.set(sessionId, queue)
        this.publishComposerQueue(session)
      },
      settled: () => {
        if (!session.closed && (session.status === 'idle' || session.status === 'streaming') &&
            (this.activeTurnCounts.get(sessionId) ?? 0) === 0 && !this.ambientTurns.has(sessionId)) {
          const next = this.turnQueues.get(sessionId)?.shift()
          if (next) this.beginTurn(session, next)
        }
      },
      consumed: turn => this.consumeComposerQueued(session, turn),
      dequeued: turn => {
        session.transcript = session.transcript.filter(row => row.id !== turn.userBlockId)
        this.persist(session); this.publishComposerQueue(session)
      },
      abandoned: turn => {
        this.markSendFailed(session, turn.userBlockId, QUEUED_SEND_DROPPED)
        this.persist(session); this.publishComposerQueue(session)
      },
    })
    if (method === 'session.reportWorktreeRemoved') {
      assertControl()
      await this.markWorktreeRemoved(session)
      return null
    }
    if (!this.turnRunner.callOperation) throw Object.assign(new Error(`Unsupported session operation: ${method}`), { code: 'unsupported' })
    return this.turnRunner.callOperation(this.clone(session), method, input, {
      messages: this.messages(sessionId),
      assertControl,
      onEvent: event => this.handleAmbientEvent(sessionId, event),
      onProviderResume: (resume) => { session.providerResume = resume; this.persist(session) },
      onQuestion: (interaction, signal) => this.waitForQuestionDecision(session, interaction, signal),
      onPermission: (interaction, signal) => this.waitForPermissionDecision(session, interaction, signal),
    })
  }
  get servedOperations(): ReadonlySet<string> { return new Set(['session.answerAsyncQuestion', 'session.dequeue', 'session.steer', 'session.reportWorktreeRemoved', 'session.workflowAgents', 'session.workflowScript', ...(this.turnRunner.servedOperations ?? [])]) }

  /**
   * A client saw the worktree is gone. Record it for every reader and stop the
   * turn: the withdrawn composer no longer shows its pending prompts, which
   * would otherwise wait forever. Desktop host parity (`markWorktreeRemoved`).
   */
  private async markWorktreeRemoved(session: NodeSessionRecord): Promise<void> {
    const missing = this.missingWorktree(session)
    if (!missing) return
    if (!this.worktreeMissingReported.has(session.sessionId)) {
      this.worktreeMissingReported.add(session.sessionId)
      this.events.appendSession({ sessionId: session.sessionId, eventType: SESSION_DURABLE_EVENT.agentEvent, payload: {
        event: { type: 'worktree_missing', worktreePath: session.cwd!, fallbackCwd: missing.cwd } satisfies AgentEvent,
      } })
    }
    if (session.status === 'streaming' || this.sessionTurns.get(session.sessionId)?.size) await this.stopTurns(session)
  }

  /** Live Codex app-server for a voice call on this node. */
  codexVoice(): TurnRunner['codexVoice'] {
    const voice = this.turnRunner.codexVoice
    return voice ? { open: session => voice.open(session, {
      onPermissionResponse: (interaction, signal) => this.requestProviderPermission(session.sessionId, interaction, signal),
    }) } : undefined
  }

  /**
   * Ambient harness output during a voice call. SDP and call signals stay off
   * the durable log; the voice host pushes those on the initiating connection.
   */
  publishHarnessEvent(sessionId: string, event: AgentEvent): void {
    if (isVoiceSignalingEvent(event)) return
    this.handleAmbientEvent(sessionId, event)
  }

  /** Remember a Codex thread voice opened, so a later turn resumes it. */
  noteProviderResume(sessionId: string, threadId: string): void {
    const session = this.live.get(sessionId)
    if (!session || session.closed || session.providerResume || !threadId) return
    session.providerResume = threadId.startsWith('thread:') ? threadId : `thread:${threadId}`
    this.persist(session)
  }

  private publishComposerQueue(session: NodeSessionRecord) {
    const messages = session.transcript.filter(row => row.queuedInComposer).map(row => nodeUserMessage(
      { sessionId: session.sessionId, providerId: session.harnessId }, row.id, row.text, new Date(row.createdAt).toISOString(), { ...row }))
    this.appendAgentEvent(session.sessionId, { type: 'queued_messages_changed', messages })
  }

  private consumeComposerQueued(session: NodeSessionRecord, turn: TurnOpts) {
    const row = this.userRow(session, turn.userBlockId)
    if (!row?.queuedInComposer) return
    delete row.queuedInComposer; delete row.queued
    this.persist(session)
    this.events.appendSession({ sessionId: session.sessionId, eventType: SESSION_DURABLE_EVENT.userMessage,
      payload: {
        blockId: row.id,
        text: row.text,
        ...parseMessageDisplay(row),
        attachments: row.attachments,
        ...(turn.source ? { source: turn.source } : {}),
        ...(turn.codexTimeline ? { codexTimeline: turn.codexTimeline } : {}),
      },
      causationRequestId: turn.requestId })
    this.appendAgentEvent(session.sessionId, { type: 'queued_message_consumed', clientMessageId: row.id })
    this.publishComposerQueue(session)
  }

  /**
   * Record that user row `id` never reached the agent, with the shared
   * `metadata.sendFailure` marker every client renders as a failed row with
   * Resend; a send of the same id then runs it again (see `send`). The caller
   * persists. False when the row is gone (a model-only wake has none).
   */
  private markSendFailed(session: NodeSessionRecord, id: string | undefined, error: string): boolean {
    const row = this.userRow(session, id)
    if (!row) return false
    delete row.queued
    delete row.queuedInComposer
    row.metadata = { ...row.metadata, sendFailure: { error } }
    session.updatedAt = Date.now()
    this.appendAgentEvent(session.sessionId, { type: 'user_message_send_failed', clientMessageId: row.id, error })
    return true
  }

  /** Queue a turn behind the running one; its row is marked so a restart can tell it never ran. */
  private enqueueTurn(session: NodeSessionRecord, opts: TurnOpts): void {
    const row = this.userRow(session, opts.userBlockId)
    if (row) {
      row.queued = true
      this.persist(session)
    }
    const q = this.turnQueues.get(session.sessionId) ?? []
    q.push(opts)
    this.turnQueues.set(session.sessionId, q)
    if (opts.parkInComposer) this.publishComposerQueue(session)
    this.events.appendSession({
      sessionId: session.sessionId,
      eventType: SESSION_DURABLE_EVENT.statusChanged,
      payload: { status: 'streaming', queued: true },
      causationRequestId: opts.requestId,
    })
  }

  private beginTurn(session: NodeSessionRecord, opts: TurnOpts): void {
    const sid = session.sessionId
    const prev = this.activeTurnCounts.get(sid) ?? 0
    this.activeTurnCounts.set(sid, prev + 1)

    const row = this.userRow(session, opts.userBlockId)
    if (!opts.steerPriority) this.consumeComposerQueued(session, opts)
    if (row?.queued && !opts.steerPriority) delete row.queued
    session.status = 'streaming'
    session.updatedAt = Date.now()
    this.persist(session)
    // Only emit turnStarted for the first concurrent turn (avoid spam on inject).
    if (prev === 0) {
      // Host-owned controls are independent of provider-native catalog support.
      // OpenCode reports its negotiated V1/V2 controls in session_agents.
      if (session.harnessId !== 'opencode') this.appendAgentEvent(sid, {
        type: 'session_capabilities',
        capabilities: {
          harnessId: session.harnessId as HarnessId,
          supportsQueuedSteer: takesInputMidTurn(session.harnessId)
            || (steersThroughRunner(session.harnessId) && Boolean(this.turnRunner.steer)),
          // One-shot Cursor turns cannot compact, steer, or take extra roots.
          ...(session.harnessId === 'cursor'
            ? { supportsCompact: false, supportsAdditionalDirs: false }
            : {}),
        },
      })
      this.events.appendSession({
        sessionId: sid,
        eventType: SESSION_DURABLE_EVENT.turnStarted,
        payload: { status: 'streaming' },
        causationRequestId: opts.requestId,
      })
    }

    // Per-turn abort; keep session-level aborts map for interrupt of "current".
    const abort = new AbortController()
    const aborts = this.aborts.get(sid) ?? new Set<AbortController>()
    aborts.add(abort)
    this.aborts.set(sid, aborts)
    const turnPromise = this.runTurn(session, opts, abort)
    this.inFlightTurns.add(turnPromise)
    const turns = this.sessionTurns.get(sid) ?? new Set<Promise<void>>()
    turns.add(turnPromise)
    this.sessionTurns.set(sid, turns)
    void turnPromise.finally(() => {
      this.inFlightTurns.delete(turnPromise)
      turns.delete(turnPromise)
      if (turns.size === 0) this.sessionTurns.delete(sid)
      // activeTurnCounts is decremented inside runTurn.finally *before* idle/FIFO
      // decisions so concurrent completions never both observe a stale count.
    })
  }

  private handleAmbientEvent(sessionId: string, event: AgentEvent): void {
    const session = this.live.get(sessionId)
    if (!session || this.disposed) return
    // A closing provider can report unsaved transcript/config writes. Keep the
    // durable sink alive through shutdown, without reopening a turn or recency.
    if (isSystemNoticeEvent(event)) {
      this.events.appendSession({ sessionId, eventType: SESSION_DURABLE_EVENT.agentEvent, payload: { event } })
      return
    }
    if (session.closed || this.disposing) return
    if (session.harnessId === 'opencode' && event.type === 'agent_setting_change' && event.patch?.openCodeAgentId !== undefined)
      session.agent = event.patch.openCodeAgentId
    this.followReportedPermissionMode(session, event)
    if (event.type === 'transcript_replaced') {
      session.transcript = event.messages.map(message => ({ id: message.id, role: message.role,
        text: message.content.filter(block => block.type === 'text').map(block => block.text).join(''),
        createdAt: Date.parse(message.createdAt) || Date.now(), ...parseMessageDisplay(message) }))
    }
    if (event.type === 'user_message_appended' && event.message.role === 'user' && !this.userRow(session, event.message.id)) {
      session.transcript.push({ id: event.message.id, role: 'user',
        text: event.message.content.filter(block => block.type === 'text').map(block => block.text).join(''),
        createdAt: Date.parse(event.message.createdAt) || Date.now(), ...parseMessageDisplay(event.message) })
    }
    if (session.harnessId === 'opencode' && event.type === 'interaction_resolved'
      && session.pendingInteraction?.interactionId === event.requestId) this.rejectPendingPermission(session, false)
    // A mod redrawing is not session activity: deliver it without touching the
    // session's turn state or `updatedAt` (which orders the session list).
    if (event.type.startsWith('mod_')) {
      this.events.appendSession({ sessionId, eventType: SESSION_DURABLE_EVENT.agentEvent, payload: { event } })
      return
    }
    this.noteBackgroundStatus(sessionId, event)
    const activeUsers = this.activeTurnCounts.get(sessionId) ?? 0
    if (event.type === 'status_change' && event.status === 'idle' && activeUsers > 0) return

    if (event.type === 'message_start') {
      this.ambientTurns.set(sessionId, { messageId: event.message.id, text: '' })
      session.status = 'streaming'
      if (activeUsers === 0) {
        this.events.appendSession({ sessionId, eventType: SESSION_DURABLE_EVENT.turnStarted, payload: { status: 'streaming' } })
      }
    }

    const ambient = this.ambientTurns.get(sessionId)
    if (ambient && event.type === 'content_delta' && event.messageId === ambient.messageId && event.delta.type === 'text' && !event.delta.parentToolUseId) {
      ambient.text += event.delta.text
    }
    this.events.appendSession({ sessionId, eventType: SESSION_DURABLE_EVENT.agentEvent, payload: { event } })

    if (ambient && event.type === 'message_complete' && event.messageId === ambient.messageId) {
      const text = ambient.text || event.metadata?.resultText || ''
      session.transcript.push({ id: ambient.messageId, role: 'assistant', text, createdAt: Date.now() })
      this.events.appendSession({ sessionId, eventType: SESSION_DURABLE_EVENT.assistantMessage, payload: { blockId: ambient.messageId, text } })
      this.ambientTurns.delete(sessionId)
      if (activeUsers === 0) {
        session.status = 'idle'
        this.events.appendSession({ sessionId, eventType: SESSION_DURABLE_EVENT.turnCompleted, payload: { status: 'idle' } })
        this.cancelHostActionsForSession(sessionId, 'turn_ended')
      }
    } else if (ambient && (event.type === 'message_error' || event.type === 'message_interrupted') && event.messageId === ambient.messageId) {
      this.ambientTurns.delete(sessionId)
      if (activeUsers === 0) {
        session.status = event.type === 'message_error' ? 'error' : 'interrupted'
        this.events.appendSession({
          sessionId,
          eventType: event.type === 'message_error' ? SESSION_DURABLE_EVENT.turnError : SESSION_DURABLE_EVENT.turnInterrupted,
          payload: event.type === 'message_error' ? { message: event.error } : { reason: 'ambient_interrupted' },
        })
        this.cancelHostActionsForSession(sessionId, 'turn_ended')
      }
    }
    session.updatedAt = Date.now()
    this.persist(session)
  }

  private async runTurn(
    session: NodeSessionRecord,
    opts: TurnOpts,
    abort: AbortController,
  ): Promise<void> {
    const assistantId = randomUUID()
    let assistantText = ''
    const requestId = opts.requestId
    // Whether the harness may have acted on this message: the runner's
    // `onInputAccepted`, or — as a safety net — real output or an interaction
    // from the agent. A runner that throws before either never delivered the
    // message, so the failure is the message's, not a reply's.
    let started = false
    const markStarted = () => { opts.inputAdmission?.accept(); started = true }
    let inputFailure: unknown = new Error('Harness did not accept notification input')
    const permissionMode =
      typeof opts.permissionMode === 'string' && opts.permissionMode.trim()
        ? opts.permissionMode.trim()
        : undefined
    this.turnPermissionModes.set(abort, permissionMode)
    const sandboxMode =
      typeof opts.sandboxMode === 'string' && opts.sandboxMode.trim()
        ? opts.sandboxMode.trim()
        : undefined
    try {
      const modelInput = mcpAppModelInput({ text: opts.text, images: opts.images?.map(image => ({ ...image, name: image.name ?? 'Attachment' })) }, this.mcpAppContextInput(session.sessionId))
      const pendingForkPreamble = session.forkMeta?.pendingPreamble?.trim() || null
      const textWithFork = pendingForkPreamble
        ? `${pendingForkPreamble}\n\n${modelInput.text}`
        : modelInput.text
      const enrichedText = hasMentionContextTargets(textWithFork)
        ? await enrichMentionContext(textWithFork, {
            ...(session.cwd ? { gh: (args) => ghRun(session.cwd!, args, MENTION_CONTEXT_GH_TIMEOUT_MS) } : {}),
            readSession: (targetId) => this.readMentionedSession(targetId),
            prefetchedSessions: opts.mentionedSessions,
            skipSessionId: session.sessionId,
          })
        : textWithFork
      // Reject preparation before the backend owns a turn; its acceptance
      // callback only records the receipt, even if readiness changes later.
      opts.inputAdmission?.beforeInput()
      const result = await this.turnRunner({
        session: this.clone(session),
        messageId: assistantId,
        clientMessageId: opts.userBlockId,
        agent: opts.agent ?? undefined,
        text: enrichedText,
        model: opts.model && opts.model.trim() ? opts.model.trim() : undefined,
        effort: opts.effort && opts.effort.trim() ? opts.effort.trim() : undefined,
        serviceTier: opts.serviceTier,
        images: modelInput.images?.length ? modelInput.images : undefined,
        permissionMode,
        sandboxMode,
        additionalDirectories: opts.additionalDirectories?.filter(Boolean),
        systemPromptAppend: this.systemPromptAppends.get(session.sessionId),
        enabledSkills: opts.enabledSkills?.filter((s) => typeof s === 'string' && s.trim()),
        disabledSkills: opts.disabledSkills?.filter((s) => typeof s === 'string' && s.trim()),
        apiProviderId:
          opts.apiProviderId && opts.apiProviderId.trim() ? opts.apiProviderId.trim() : undefined,
        turnKind: opts.turnKind ?? undefined,
        parentTurnId: opts.parentTurnId,
        rootTurnId: opts.rootTurnId,
        collaborationMode: opts.collaborationMode ?? undefined,
        reviewTarget: opts.reviewTarget,
        source: opts.source,
        ultracode: opts.ultracode,
        claudeFastMode: opts.claudeFastMode ?? session.claudeFastMode ?? undefined,
        signal: abort.signal,
        beforeInput: () => opts.inputAdmission?.beforeInput(),
        steerPriority: opts.steerPriority,
        onInputAccepted: markStarted,
        onProviderResume: (resume) => { session.providerResume = resume; this.persist(session) },
        onDelta: (delta) => {
          if (delta) markStarted()
          if (abort.signal.aborted) return
          assistantText += delta
          this.events.appendSession({
            sessionId: session.sessionId,
            eventType: SESSION_DURABLE_EVENT.assistantDelta,
            payload: { blockId: assistantId, delta },
            causationRequestId: requestId,
          })
        },
        onEvent: (event) => {
          if (event.kind !== 'status') markStarted()
          this.projectOnEvent(session, event, abort.signal, requestId, (delta) => {
            assistantText += delta
          })
        },
        onAgentEvent: (event) => {
          if (isAgentOutputEvent(event)) markStarted()
          this.noteBackgroundStatus(session.sessionId, event)
          if (abort.signal.aborted) return
          this.followReportedPermissionMode(session, event)
          this.appendAgentEvent(session.sessionId, event, requestId)
          if (session.harnessId === 'opencode' && event.type === 'message_interrupted' && event.messageId === assistantId) abort.abort()
        },
        onAmbientEvent: (event) => this.handleAmbientEvent(session.sessionId, event),
        onPermission: (interaction) =>
          (markStarted(), this.decidePermission(session, permissionMode, interaction, abort.signal, requestId)),
        onPermissionResponse: (interaction, signal) => this.requestProviderPermission(session.sessionId, interaction, signal, requestId),
        onElicitation: (interaction, signal) => (markStarted(), this.requestElicitation(session.sessionId, interaction,
          signal ? AbortSignal.any([abort.signal, signal]) : abort.signal, requestId)),
        onQuestion: (interaction) =>
          (markStarted(), this.waitForQuestionDecision(session, interaction, abort.signal, requestId)),
        onPlan: (interaction) =>
          (markStarted(), this.waitForPlanDecision(session, interaction, abort.signal, requestId)),
        // Not bound to this turn's abort: interrupt and close settle them through the waiters.
        ambientInteractions: {
          onPermission: (interaction, signal) => this.decidePermission(session, permissionMode, interaction, signal),
          onQuestion: (interaction, signal) => this.waitForQuestionDecision(session, interaction, signal),
          onPlan: (interaction, signal) => this.waitForPlanDecision(session, interaction, signal),
          onElicitation: (interaction, signal) => this.requestElicitation(session.sessionId, interaction, signal),
        },
      })

      if (result.finalText) markStarted()
      if (opts.inputAdmission && !started) throw inputFailure
      if (started && session.forkMeta?.pendingPreamble) {
        session.forkMeta = {
          sourceSessionId: session.forkMeta.sourceSessionId,
          ...(session.forkMeta.forkFromMessageId ? { forkFromMessageId: session.forkMeta.forkFromMessageId } : {}),
        }
        this.persist(session)
      }
      if (session.closed) {
        // close() already tombstoned the session; do not overwrite status.
      } else if (abort.signal.aborted) {
        if ((this.activeTurnCounts.get(session.sessionId) ?? 1) <= 1) {
          session.status = 'interrupted'
          this.events.appendSession({
            sessionId: session.sessionId,
            eventType: SESSION_DURABLE_EVENT.turnInterrupted,
            payload: { reason: this.interruptionReason(session.sessionId) },
            causationRequestId: requestId,
          })
        }
      } else {
        assistantText = result.finalText || assistantText
        session.providerResume = result.providerResume ?? session.providerResume
        if (result.assistantSegments?.length) {
          // Content stays on the ids the live deltas used. An assistantMessage
          // for the sealed id would make the catalog fold the continuation into it.
          const createdAt = Date.now()
          for (const segment of result.assistantSegments) {
            const row: TranscriptBlock = { id: segment.id, role: 'assistant', text: segment.text, createdAt }
            const index = segment.beforeUserId
              ? session.transcript.findIndex(block => block.id === segment.beforeUserId)
              : -1
            if (index >= 0) session.transcript.splice(index, 0, row)
            else session.transcript.push(row)
          }
        } else if (!result.skipAssistantTranscript) {
          session.transcript.push({
            id: assistantId,
            role: 'assistant',
            text: assistantText,
            createdAt: Date.now(),
          })
          this.events.appendSession({
            sessionId: session.sessionId,
            eventType: SESSION_DURABLE_EVENT.assistantMessage,
            payload: { blockId: assistantId, text: assistantText },
            causationRequestId: requestId,
          })
        }
        // Stay streaming if more concurrent turns or FIFO items remain.
        // Count is decremented in finally; peek peers as (count - 1).
        const remainingPeers = Math.max(0, (this.activeTurnCounts.get(session.sessionId) ?? 1) - 1)
        const fifo = this.turnQueues.get(session.sessionId)?.length ?? 0
        if (remainingPeers > 0 || fifo > 0 || this.ambientTurns.has(session.sessionId)) {
          session.status = 'streaming'
        } else {
          session.status = 'idle'
          this.events.appendSession({
            sessionId: session.sessionId,
            eventType: SESSION_DURABLE_EVENT.turnCompleted,
            payload: { status: 'idle' },
            causationRequestId: requestId,
          })
        }
      }
    } catch (err) {
      inputFailure = err
      if (session.closed) {
        /* keep ended */
      } else if (abort.signal.aborted) {
        if ((this.activeTurnCounts.get(session.sessionId) ?? 1) <= 1) {
          session.status = 'interrupted'
          this.events.appendSession({
            sessionId: session.sessionId,
            eventType: SESSION_DURABLE_EVENT.turnInterrupted,
            payload: { reason: this.interruptionReason(session.sessionId) },
          })
        }
      } else {
        // Only mark error if this is the last active turn.
        const remainingPeers = Math.max(0, (this.activeTurnCounts.get(session.sessionId) ?? 1) - 1)
        if (!started && (opts.steerPriority || this.markSendFailed(session, opts.userBlockId, (err as Error).message))) {
          // Nothing ran: the failure sits on the row, and work queued behind it may still run.
          const fifo = this.turnQueues.get(session.sessionId)?.length ?? 0
          if (remainingPeers <= 0 && fifo === 0) {
            session.status = 'idle'
            this.events.appendSession({
              sessionId: session.sessionId,
              eventType: SESSION_DURABLE_EVENT.statusChanged,
              payload: { status: 'idle' },
              causationRequestId: requestId,
            })
          } else if (remainingPeers <= 0) {
            session.status = 'streaming'
          }
        } else if (remainingPeers <= 0) {
          session.status = 'error'
          this.events.appendSession({
            sessionId: session.sessionId,
            eventType: SESSION_DURABLE_EVENT.turnError,
            payload: { message: (err as Error).message },
          })
        }
      }
    } finally {
      if (!started) opts.inputAdmission?.reject(inputFailure)
      const sid = session.sessionId
      // Decrement first so concurrent completions and FIFO drain see accurate counts.
      const remainingAfter = Math.max(0, (this.activeTurnCounts.get(sid) ?? 1) - 1)
      if (remainingAfter <= 0) this.activeTurnCounts.delete(sid)
      else this.activeTurnCounts.set(sid, remainingAfter)

      // Native completion or observation failure can settle while a controller
      // waiter is still open. No waiter may outlive the node's OpenCode turn.
      if (session.harnessId === 'opencode' && remainingAfter <= 0) this.rejectPendingPermission(session)

      // Claude may have multiple injected turns in flight. Cancelling all
      // session actions when the first one settles would abort tools owned by
      // the remaining turn. Keep the historical eager cancellation for a
      // single-turn/FIFO session, but defer shared cleanup until the final
      // concurrent turn has finished.
      if (!session.closed && remainingAfter <= 0 && !this.ambientTurns.has(sid)) {
        this.cancelHostActionsForSession(sid, 'turn_ended')
      }
      if (!session.closed) {
        session.updatedAt = Date.now()
        this.persist(session)
      }

      // Drain ordinary sends after all active turns settle. A Claude promotion
      // owns FIFO draining until it accepts the input or restores the card.
      if (
        !session.closed &&
        remainingAfter <= 0 &&
        !this.queueAdmissions.has(sid) &&
        (session.status === 'idle' || session.status === 'streaming')
      ) {
        const q = this.turnQueues.get(sid)
        const next = q?.shift()
        if (next) {
          if (q && q.length === 0) this.turnQueues.delete(sid)
          // beginTurn will set streaming again
          this.beginTurn(session, next)
        } else {
          this.turnQueues.delete(sid)
          if (session.status === 'streaming') {
            // No more work — settle idle if we stayed streaming for injects.
            session.status = 'idle'
            this.events.appendSession({
              sessionId: sid,
              eventType: SESSION_DURABLE_EVENT.turnCompleted,
              payload: { status: 'idle' },
            })
            this.persist(session)
          }
        }
      } else if (session.closed || session.status === 'interrupted' || session.status === 'error') {
        const dropped = this.turnQueues.get(sid) ?? []
        this.turnQueues.delete(sid)
        for (const item of dropped) item.inputAdmission?.reject(new Error(QUEUED_SEND_DROPPED))
        // Queued messages never ran: keep each as a failed row to resend.
        if (!session.closed) {
          const marked = dropped.filter((item) => this.markSendFailed(session, item.userBlockId, QUEUED_SEND_DROPPED))
          if (marked.length > 0) this.persist(session)
        }
      }

      const activeAborts = this.aborts.get(sid)
      if (activeAborts) {
        activeAborts.delete(abort)
        if (activeAborts.size === 0) this.aborts.delete(sid)
      }
    }
  }

  close(sessionId: string): void {
    const session = this.live.get(sessionId)
    if (!session) throw Object.assign(new Error('session not found'), { code: 'not_found' })
    if (session.closed) return
    this.ambientTurns.delete(sessionId)
    this.backgroundSessions.delete(sessionId)
    const aborts = this.aborts.get(sessionId)
    for (const abort of aborts ?? []) abort.abort()
    if (!aborts?.size) void Promise.resolve(this.turnRunner.interruptSession?.(sessionId)).catch(() => {})
    this.aborts.delete(sessionId)
    session.closed = true
    session.status = 'ended'
    this.rejectPendingPermission(session)
    forgetSessionTerminalCommandRules(sessionId)
    this.cancelHostActionsForSession(sessionId, 'session_closed')
    session.updatedAt = Date.now()
    this.persist(session)
    this.events.appendSession({
      sessionId: session.sessionId,
      eventType: SESSION_DURABLE_EVENT.closed,
      payload: { status: 'ended' },
    })
    // Long-lived harnesses (ClaudeLiveSession) must drop their SDK process /
    // host-action MCP when the SuperOne session ends.
    void Promise.resolve(this.turnRunner.disposeSession?.(sessionId)).catch(() => undefined)
  }

  /** Soft-delete: close + remove from registry (disk files untouched). */
  remove(sessionId: string): NodeSessionRecord | null {
    const session = this.live.get(sessionId)
    if (!session) return null
    if (!session.closed) this.close(sessionId)
    // close() already requested disposeSession; call again so remove after a
    // previously-closed session still cleans long-lived harness state.
    void Promise.resolve(this.turnRunner.disposeSession?.(sessionId)).catch(() => undefined)
    this.live.delete(sessionId)
    this.mcpAppContexts.delete(sessionId)
    this.mcpAppIndex.delete(sessionId)
    this.store.delete(sessionId)
    this.mcpAppGc?.schedule()
    this.events.appendSession({
      sessionId,
      eventType: SESSION_DURABLE_EVENT.removed,
      payload: {},
    })
    return this.clone(session)
  }

  /**
   * Rename a session title.
   * @param source `'user'` (sidebar) locks out further agent renames;
   *   `'agent'` (session_rename tool) is rejected when locked.
   */
  rename(
    sessionId: string,
    title: string,
    source: 'user' | 'agent' = 'user',
  ): NodeSessionRecord {
    const session = this.live.get(sessionId)
    if (!session) throw Object.assign(new Error('session not found'), { code: 'not_found' })
    if (session.closed) {
      throw Object.assign(new Error('session is closed'), { code: 'failed_precondition' })
    }
    if (source === 'agent' && session.isUserRenamed) {
      throw Object.assign(new Error('user_locked'), { code: 'user_locked' })
    }
    session.title = title.trim() || null
    if (source === 'user') {
      session.isUserRenamed = true
    }
    session.updatedAt = Date.now()
    this.persist(session)
    this.events.appendSession({
      sessionId: session.sessionId,
      eventType: SESSION_DURABLE_EVENT.renamed,
      payload: { title: session.title, source },
    })
    return this.clone(session)
  }

  setTags(sessionId: string, tags: string[]): NodeSessionRecord {
    const session = this.live.get(sessionId)
    if (!session) throw Object.assign(new Error('session not found'), { code: 'not_found' })
    if (session.closed) {
      throw Object.assign(new Error('session is closed'), { code: 'failed_precondition' })
    }
    session.tags = [...tags]
    session.updatedAt = Date.now()
    this.persist(session)
    this.events.appendSession({
      sessionId: session.sessionId,
      eventType: SESSION_DURABLE_EVENT.tagsChanged,
      payload: { tags: session.tags },
    })
    return this.clone(session)
  }

  setUiFlags(
    sessionId: string,
    flags: { isPinned?: boolean; isHidden?: boolean; isSettled?: boolean },
  ): NodeSessionRecord {
    // Refuse before any flag write. A settled parent takes its spawn children
    // with it, so an open child turn blocks the parent entirely. The cascade
    // below writes children without this check: one level, and those children
    // were just found idle.
    if (flags.isSettled === true) {
      const running = this.runningSpawnChildIds(sessionId)
      if (running.length > 0) throw runningChildSettleError(sessionId, running)
    }
    return this.writeUiFlags(sessionId, flags)
  }

  /** Direct spawn children whose turn is still streaming on this host. */
  private runningSpawnChildIds(sessionId: string): string[] {
    return (this.store.spawnChildSessionIds?.(sessionId) ?? []).filter((childId) => {
      if (childId === sessionId) return false
      const child = this.live.get(childId)
      return child?.status === 'streaming' && child.isSettled !== true
    })
  }

  private writeUiFlags(
    sessionId: string,
    flags: { isPinned?: boolean; isHidden?: boolean; isSettled?: boolean },
  ): NodeSessionRecord {
    const session = this.live.get(sessionId)
    if (!session) throw Object.assign(new Error('session not found'), { code: 'not_found' })
    if (typeof flags.isPinned === 'boolean') session.isPinned = flags.isPinned
    if (typeof flags.isHidden === 'boolean') session.isHidden = flags.isHidden
    if (typeof flags.isSettled === 'boolean') session.isSettled = flags.isSettled
    session.updatedAt = Date.now()
    this.persist(session)
    this.events.appendSession({
      sessionId: session.sessionId,
      eventType: SESSION_DURABLE_EVENT.uiFlags,
      payload: { isPinned: session.isPinned, isHidden: session.isHidden, isSettled: session.isSettled === true },
    })
    // Finished: abort the turn and drop the long-lived harness. The row stays
    // openable; this is not session.close. Spawn children follow the parent.
    // The migration does not come through here, and one level matches the
    // product rule that a spawn child does not launch its own children.
    if (flags.isSettled === true) {
      this.stopSettledCompute(sessionId)
      for (const childId of this.store.spawnChildSessionIds?.(sessionId) ?? []) {
        if (childId === sessionId || !this.live.has(childId)) continue
        const child = this.live.get(childId)
        if (!child || child.isSettled === true) continue
        this.writeUiFlags(childId, { isSettled: true })
      }
    }
    return this.clone(session)
  }

  /** Stop a settled session's in-flight turn and harness process without closing it. */
  private stopSettledCompute(sessionId: string): void {
    const session = this.live.get(sessionId)
    if (!session || session.closed) return
    const aborts = this.aborts.get(sessionId)
    for (const abort of aborts ?? []) abort.abort()
    if (!aborts?.size) void Promise.resolve(this.turnRunner.interruptSession?.(sessionId)).catch(() => {})
    this.rejectPendingPermission(session)
    this.cancelHostActionsForSession(sessionId, 'settled')
    if (session.status === 'streaming') {
      session.status = 'interrupted'
      session.updatedAt = Date.now()
      this.persist(session)
    }
    void Promise.resolve(this.turnRunner.disposeSession?.(sessionId)).catch(() => {})
  }

  interrupt(sessionId: string, client: { clientSessionId: string }, leaseId: string, generation: string): Promise<void> {
    const session = this.live.get(sessionId)
    if (!session) throw Object.assign(new Error('session not found'), { code: 'not_found' })
    this.leases.assertValid({
      resource: { environmentId: this.environmentId, sessionId },
      leaseId,
      generation,
      holderClientId: client.clientSessionId,
    })
    return this.stopTurns(session)
  }

  /**
   * Stop the session's running turn for this node's own host code, which holds
   * no control lease and has checked that it may (a bot the user paused,
   * docs/features/bots.md §Pausing a bot). `reason` is recorded with the
   * interruption instead of a client's. False, touching nothing, when no turn
   * runs: a session that only waits is left as it is.
   */
  async interruptWithoutLease(sessionId: string, reason: string): Promise<boolean> {
    const session = this.live.get(sessionId)
    if (!session || session.closed || !(session.status === 'streaming' || this.sessionTurns.get(sessionId)?.size)) return false
    this.interruptReasons.set(sessionId, reason)
    try {
      await this.stopTurns(session)
    } finally {
      this.interruptReasons.delete(sessionId)
    }
    return true
  }

  private interruptionReason(sessionId: string): string {
    return this.interruptReasons.get(sessionId) ?? 'client_interrupt'
  }

  private stopTurns(session: NodeSessionRecord): Promise<void> {
    const { sessionId } = session
    const pending = this.interrupts.get(sessionId)
    if (pending) return pending
    // A repeated Stop joins the captured work; no later send may sneak into
    // the cancelled turn's FIFO or be mistaken for that turn's completion.
    const turns = [...(this.sessionTurns.get(sessionId) ?? [])]
    const aborts = this.aborts.get(sessionId)
    for (const abort of aborts ?? []) abort.abort()
    this.rejectPendingPermission(session)
    this.cancelHostActionsForSession(sessionId, 'interrupt')
    const stop = (async () => {
      if (!aborts?.size) await this.turnRunner.interruptSession?.(sessionId)
      await Promise.all(turns)
      if (!session.closed && session.status === 'streaming') {
        session.status = 'interrupted'
        session.updatedAt = Date.now()
        this.events.appendSession({ sessionId, eventType: SESSION_DURABLE_EVENT.turnInterrupted,
          payload: { reason: this.interruptionReason(sessionId) } })
        this.persist(session)
      }
    })().finally(() => { this.interrupts.delete(sessionId) })
    this.interrupts.set(sessionId, stop)
    return stop
  }

  // ---------------------------------------------------------------------------
  // Host Action channel (controller-scoped durable poll / claim / respond)
  // ---------------------------------------------------------------------------

  private requireHostActions(): HostActionChannel {
    if (!this.hostActionChannel) {
      throw Object.assign(new Error('host action store not configured'), { code: 'failed_precondition' })
    }
    return this.hostActionChannel
  }

  /**
   * A mesh client that does or does not run a Host Action consumer now. A
   * client never noted (a legacy controller) counts as live, so its desktop
   * tools wait for a reconnect until their deadline.
   */
  noteHostActionConsumer(clientSessionId: string, live: boolean): void {
    this.notedConsumers ??= new Map()
    this.notedConsumers.set(clientSessionId, live ? Date.now() : null)
    if (!live) this.hostActionChannel?.forgetConsumer(clientSessionId)
  }

  /** When each noted client last connected; null while it is away. */
  private notedConsumers: Map<string, number | null> | null = null

  /**
   * Whether a member's Host Action consumer is connected now: the member is
   * connected and something on its connections asks for its actions. A
   * member also connects to tell this host what it offers, and runs no
   * consumer on that.
   */
  hostActionConsumerConnected(clientSessionId: string): boolean {
    return this.notedConsumers?.get(clientSessionId) != null && this.hostActionChannel?.consumerPolling(clientSessionId) === true
  }

  private hostActionConsumerLive(clientSessionId: string): boolean {
    return this.notedConsumers?.get(clientSessionId) !== null
  }

  /** Whether a noted client is connected and had time to start a consumer, and nothing asks for its actions. */
  private hostActionConsumerMissing(clientSessionId: string): boolean {
    const connectedAt = this.notedConsumers?.get(clientSessionId)
    return connectedAt != null
      && Date.now() - connectedAt >= CONSUMER_START_GRACE_MS
      && this.hostActionChannel?.consumerPolling(clientSessionId) !== true
  }

  /**
   * A targeted provider asks the session controller to confirm. The interaction
   * is the same permission prompt the controller already answers.
   */
  raiseHostActionConfirmation(input: {
    actionId: string
    callerClientSessionId: string
    question: string
    terminal?: RoutedTerminalSubject
  }): Promise<{ approved: boolean }> {
    if (!this.hostActionChannel) {
      return Promise.reject(Object.assign(new Error('host action store not configured'), { code: 'failed_precondition' }))
    }
    return this.hostActionChannel.raiseConfirmation(input)
  }

  /** Session interaction for a provider confirmation. The controller answers it. */
  private presentMeshConfirmation(input: {
    actionId: string
    sessionId: string
    member: string
    question: string
    terminal?: RoutedTerminalSubject
    signal: AbortSignal
  }): Promise<{ approved: boolean }> {
    const session = this.live.get(input.sessionId)
    if (!session || session.closed) return Promise.resolve({ approved: false })
    if (input.terminal && this.routedTerminalGate) return this.decideRoutedTerminal(session, { ...input, terminal: input.terminal })
    const interaction: PendingInteraction = {
      interactionId: `meshconfirm_${input.actionId}`,
      kind: 'permission',
      toolName: 'invocation.raiseInteraction',
      createdAt: Date.now(),
      message: input.question,
      requestKind: 'mesh_confirmation',
      input: { member: input.member, actionId: input.actionId },
      allowAlwaysAllow: false,
      requiresHumanApproval: true,
    }
    const turn = this.aborts.get(input.sessionId)?.values().next().value?.signal
    const signal = turn ? AbortSignal.any([turn, input.signal]) : input.signal
    return this.waitForPermissionResponse(session, interaction, signal, undefined, false).then((result) => {
      const choice = result.clientDecision ?? result.decision
      return { approved: result.reason === 'responded' && result.cancel !== true && choice !== 'deny' }
    })
  }

  /**
   * A member's routed terminal command, decided as this host decides its own
   * (docs/features/terminal-agent-tools.md §5): the turn's permission mode
   * skips the prompt where it skips this host's, else the routed gate answers
   * (a `run` the harness already decided passes there).
   */
  private async decideRoutedTerminal(
    session: NodeSessionRecord,
    input: { sessionId: string; member: string; question: string; terminal: RoutedTerminalSubject; signal: AbortSignal },
  ): Promise<{ approved: boolean }> {
    const turn = this.aborts.get(input.sessionId)?.values().next().value
    const harnessLayer = terminalCommandApprovalLayer(session.harnessId as HarnessId) === 'harness'
    if (harnessLayer && turn && this.modeSkipsPrompt(session, this.turnPermissionModes.get(turn))) return { approved: true }
    const auth = await this.routedTerminalGate!({
      sessionId: input.sessionId,
      member: input.member,
      subject: input.terminal,
      message: input.question,
      signal: turn ? AbortSignal.any([turn.signal, input.signal]) : input.signal,
    })
    return { approved: auth.status === 'allowed' }
  }

  /** See {@link HostActionChannel.request}. */
  requestHostAction(input: Parameters<HostActionChannel['request']>[0]): Promise<HostActionTerminalResult> {
    if (!this.hostActionChannel) {
      return Promise.reject(
        Object.assign(new Error('host action store not configured'), { code: 'failed_precondition' }),
      )
    }
    return this.hostActionChannel.request(input)
  }

  pollHostActions(input: Parameters<HostActionChannel['poll']>[0]): Promise<HostActionsPollResult> {
    return this.requireHostActions().poll(input)
  }

  claimHostAction(input: Parameters<HostActionChannel['claim']>[0]): ClaimHostActionResult {
    return this.requireHostActions().claim(input)
  }

  renewHostActionClaim(
    input: Parameters<HostActionChannel['renew']>[0],
  ): { actionId: string; version: number; claimExpiresAt: number } {
    return this.requireHostActions().renew(input)
  }

  respondHostAction(input: Parameters<HostActionChannel['respond']>[0]): RespondHostActionResult {
    return this.requireHostActions().respond(input)
  }

  /** Test/helper: list outstanding public views for a controller. */
  listOutstandingHostActions(controllerClientSessionId: string): HostActionPublicView[] {
    return this.hostActionChannel?.listOutstanding(controllerClientSessionId) ?? []
  }

  /** Test/helper: peek a change log after sequence. */
  listHostActionChanges(
    controllerClientSessionId: string,
    afterSequence: string,
    limit = 100,
  ): HostActionChange[] {
    return this.hostActionChannel?.listChanges(controllerClientSessionId, afterSequence, limit) ?? []
  }

  private cancelHostActionsForSession(sessionId: string, reason: string): void {
    this.hostActionChannel?.cancelForSession(sessionId, reason)
  }

  respondPermission(input: {
    sessionId: string
    interactionId: string
    decision: 'allow' | 'deny' | 'allow_always'
    client: { clientSessionId: string }
    leaseId: string
    generation: string
    /** Answers for declarative forms or multi-launch confirmation. */
    formAnswers?: Record<string, unknown>
    /** True when the UI cancelled the dialog. */
    cancel?: boolean
  }): void {
    const session = this.live.get(input.sessionId)
    if (!session) throw Object.assign(new Error('session not found'), { code: 'not_found' })
    this.leases.assertValid({
      resource: { environmentId: this.environmentId, sessionId: input.sessionId },
      leaseId: input.leaseId,
      generation: input.generation,
      holderClientId: input.client.clientSessionId,
    })
    const pending = session.pendingInteraction
    if (!pending || pending.interactionId !== input.interactionId) {
      throw Object.assign(new Error('no matching pending permission'), { code: 'failed_precondition' })
    }

    // Multi-launch collab and session_cleanup delete share one confirm waiter.
    if (pending.kind === 'session_agents_confirm' || pending.kind === 'session_cleanup_confirm' || pending.kind === 'config_confirm') {
      const waiter = this.agentsConfirmWaiters.get(input.interactionId)
      if (!waiter || waiter.sessionId !== input.sessionId) {
        throw Object.assign(new Error('no matching pending agents confirm'), {
          code: 'failed_precondition',
        })
      }
      let action: AgentsConfirmOutcome['action']
      if (input.cancel === true) action = 'cancel'
      else if (input.decision === 'deny') action = 'decline'
      else action = 'accept'
      const hasSecretField =
        pending.kind === 'config_confirm' &&
        pending.configConfirm?.fields?.some((f) => f.secret === true) === true
      waiter.settle({
        action,
        content: hasSecretField ? undefined : input.formAnswers,
        reason: 'responded',
      })
      return
    }

    if (pending.kind && pending.kind !== 'permission') {
      throw Object.assign(new Error('no matching pending permission'), { code: 'failed_precondition' })
    }
    const waiter = this.permissionWaiters.get(input.interactionId)
    if (!waiter || waiter.sessionId !== input.sessionId) {
      throw Object.assign(new Error('no matching pending permission'), { code: 'failed_precondition' })
    }
    // allow_always: allow this turn and remember the tool for the session
    // (desktop "always allow" parity — session-scoped, not global).
    const decision: PermissionDecision = input.decision === 'deny' || input.cancel ? 'deny' : 'allow'
    if (input.decision === 'allow_always' && (pending.requiresHumanApproval || pending.permissionDetails && pending.allowAlwaysAllow === false) && !input.cancel) {
      throw Object.assign(new Error('This native permission request supports allow once or deny'), { code: 'failed_precondition' })
    }
    if (pending.requestKind === 'mcp_elicitation' && decision === 'allow') {
      const accepted = acceptedElicitationContent(pending.schemaForm, input.formAnswers)
      if (!accepted.ok) throw Object.assign(new Error(accepted.reason), { code: 'failed_precondition' })
    }
    if (input.decision === 'allow_always' && waiter.rememberLocally && pending.requestKind !== 'mcp_elicitation' && !input.cancel) {
      const tool = session.pendingInteraction?.toolName?.trim()
      if (tool) {
        const list = session.alwaysAllowedTools ?? []
        if (!list.includes(tool)) {
          session.alwaysAllowedTools = [...list, tool]
          session.updatedAt = Date.now()
          this.persist(session)
        }
      }
    }
    waiter.settle({
      decision,
      reason: 'responded',
      clientDecision: input.decision,
      formAnswers: input.formAnswers,
      cancel: input.cancel,
    })
  }

  /** A provider already requested human review; do not apply host auto-approval or store a second grant. */
  private async requestProviderPermission(sessionId: string, interaction: PendingInteraction, signal: AbortSignal, requestId?: string) {
    const current = this.live.get(sessionId)
    if (!current || current.closed || signal.aborted || this.disposing) return { decision: 'deny' as const, cancel: true }
    // Not awaited when this is another tool: an extra tick would reorder the interaction queue.
    const terminal = this.gateTerminalTabs(sessionId, interaction, signal)
    if (terminal) {
      const auth = await terminal
      return auth.status === 'allowed' ? { decision: 'allow' as const } : { decision: 'deny' as const, cancel: auth.status === 'cancelled' }
    }
    const automation = this.gateAutomation(sessionId, interaction, signal)
    if (automation) {
      const auth = await automation
      return auth.status === 'allowed' ? { decision: 'allow' as const } : { decision: 'deny' as const, cancel: auth.status === 'cancelled' }
    }
    const response = await this.waitForPermissionResponse(current, interaction, signal, requestId, false)
    return { decision: response.clientDecision ?? response.decision, cancel: response.cancel || response.reason === 'aborted' }
  }

  /** Elicitation uses the existing durable permission channel and control lease. */
  async requestElicitation(sessionId: string, interaction: PendingInteraction, signal: AbortSignal, requestId?: string): Promise<ElicitationDecision> {
    const session = this.live.get(sessionId)
    if (!session || session.closed || signal.aborted) return { action: 'cancel', content: null, _meta: null }
    const result = await this.waitForPermissionResponse(session, interaction, signal, requestId)
    if (result.reason === 'aborted' || result.cancel) return { action: 'cancel', content: null, _meta: null }
    if (result.decision === 'deny') return { action: 'decline', content: null, _meta: null }
    const accepted = acceptedElicitationContent(interaction.schemaForm, result.formAnswers)
    if (!accepted.ok) return { action: 'cancel', content: null, _meta: null }
    return { action: 'accept', content: interaction.schemaForm ? accepted.content : null,
      _meta: !interaction.schemaForm && interaction.supportsAlwaysPersist && result.clientDecision === 'allow_always' ? { persist: 'always' } : null }
  }

  /**
   * A `terminal_tabs` call a harness asked about goes to the terminal gate
   * (docs/features/terminal-agent-tools.md §5). Null when this is another tool,
   * no terminal host is wired, or the harness did not pass the call's arguments
   * (the generic prompt then answers).
   */
  private gateTerminalTabs(sessionId: string, interaction: PendingInteraction, signal: AbortSignal): Promise<TerminalCommandAuthorization> | null {
    if (!this.terminalTabsGate || !isTerminalTabsToolName(interaction.toolName)) return null
    const args = interaction.input
    if (!args || Object.keys(args).length === 0) return null
    return this.terminalTabsGate({
      sessionId,
      args,
      signal,
      ...(interaction.defaultToNo ? { defaultToNo: true } : {}),
      ...(interaction.decisionReason ? { decisionReason: interaction.decisionReason } : {}),
    })
  }

  /**
   * The terminal prompt (`terminal_command_confirm`) on this session's permission
   * path: queued, durable and settled once like any permission. A remembered grant
   * is the command rule the caller stores, so the tool name is never remembered here.
   * Rejects when the prompt is withdrawn before an answer.
   */
  async requestTerminalCommandConfirm(sessionId: string, request: TerminalCommandConfirmRequest): Promise<TerminalCommandDecision> {
    const cancelled = () => new Error('Terminal command approval cancelled')
    const session = this.live.get(sessionId)
    const signal = request.signal ?? new AbortController().signal
    if (!session || session.closed || signal.aborted || this.disposing) throw cancelled()
    const interaction: PendingInteraction = {
      ...terminalCommandConfirmPayload(request),
      interactionId: `terminalcmd_${Date.now()}_${randomUUID().slice(0, 8)}`,
      kind: 'permission',
      createdAt: Date.now(),
    }
    const response = await this.waitForPermissionResponse(session, interaction, signal, undefined, false)
    if (response.reason === 'aborted' || response.cancel) throw cancelled()
    if (response.decision === 'deny') return { action: 'decline' }
    return {
      action: 'accept',
      remember: request.allowAlwaysAllow ? terminalCommandRememberScope(response.clientDecision === 'allow_always', response.formAnswers) : null,
    }
  }

  private gateAutomation(sessionId: string, interaction: PendingInteraction, signal: AbortSignal): Promise<NodeAutomationAuthorization> | null {
    if (!this.automationGate || !isAutomationMutatingToolName(interaction.toolName)) return null
    const args = interaction.input
    if (!args || Object.keys(args).length === 0) return null
    return this.automationGate({
      sessionId,
      toolName: interaction.toolName!,
      args,
      signal,
      ...(interaction.defaultToNo ? { defaultToNo: true } : {}),
      ...(interaction.decisionReason ? { decisionReason: interaction.decisionReason } : {}),
    })
  }

  async requestAutomationConfirm(sessionId: string, request: NodeAutomationConfirmRequest): Promise<NodeAutomationConfirmDecision> {
    const cancelled = () => new Error('Automation confirmation cancelled')
    const session = this.live.get(sessionId)
    const signal = request.signal ?? new AbortController().signal
    if (!session || session.closed || signal.aborted || this.disposing) throw cancelled()
    const interactionId = `automationconfirm_${Date.now()}_${randomUUID().slice(0, 8)}`
    const interaction: PendingInteraction = {
      interactionId,
      kind: 'permission',
      toolName: request.toolName,
      toolUseId: interactionId,
      input: request.input,
      allowAlwaysAllow: false,
      serverName: 'superone',
      requestKind: 'automation_confirm',
      automationConfirm: request.payload,
      message: request.message,
      ...(request.subtitle ? { subtitle: request.subtitle } : {}),
      riskLevel: request.riskLevel,
      ...(request.defaultToNo !== undefined ? { defaultToNo: request.defaultToNo } : {}),
      ...(request.decisionReason ? { decisionReason: request.decisionReason } : {}),
      createdAt: Date.now(),
    }
    const response = await this.waitForPermissionResponse(session, interaction, signal, undefined, false)
    if (response.reason === 'aborted' || response.cancel) throw cancelled()
    if (response.decision === 'deny') return { action: 'decline' }
    const agentConfig = response.formAnswers?.agentConfig as AgentRunConfig | undefined
    const enabled = typeof response.formAnswers?.enabled === 'boolean' ? response.formAnswers.enabled : undefined
    return {
      action: 'accept',
      ...(agentConfig ? { agentConfig } : {}),
      ...(enabled !== undefined ? { enabled } : {}),
    }
  }

  async requestMiniAppToolConfirm(sessionId: string, request: {
    appId: string
    appName: string
    toolName: string
    description: string
    args: Record<string, unknown>
    signal?: AbortSignal
  }): Promise<MiniappToolConfirmDecision> {
    const session = this.live.get(sessionId)
    const signal = request.signal ?? new AbortController().signal
    if (!session || session.closed || signal.aborted || this.disposing) return { action: 'cancel' }
    const interactionId = `miniappconfirm_${Date.now()}_${randomUUID().slice(0, 8)}`
    const interaction: PendingInteraction = {
      interactionId,
      kind: 'permission',
      toolName: `miniapp:${request.appId}.${request.toolName}`,
      toolUseId: interactionId,
      input: request.args,
      allowAlwaysAllow: true,
      serverName: 'superone',
      requestKind: 'miniapp_tool_confirm',
      message: `${request.appName} wants to run ${request.toolName}: ${request.description}`,
      createdAt: Date.now(),
    }
    const response = await this.waitForPermissionResponse(session, interaction, signal, undefined, false)
    if (response.reason === 'aborted' || response.cancel) return { action: 'cancel' }
    if (response.decision === 'deny') return { action: 'decline' }
    return { action: 'accept', alwaysAllow: response.clientDecision === 'allow_always' }
  }

  awaitMiniAppToolIntercept(
    request: Omit<PendingMiniAppIntercept, 'createdAt'> & { timeoutMs?: number; signal?: AbortSignal },
  ): Promise<MiniappToolInterceptOutcome> {
    const session = this.live.get(request.sessionId)
    if (!session || session.closed || this.disposing) {
      return Promise.resolve({ status: 'cancelled', reason: 'session_closed' })
    }
    return this.miniAppIntercepts.await(request)
  }

  submitMiniAppToolIntercept(sessionId: string, callId: string, userInput: Record<string, unknown>): void {
    if (!this.miniAppIntercepts.submit(sessionId, callId, userInput)) {
      throw Object.assign(new Error(`No pending mini-app intercept for callId=${callId}`), { code: 'not_found' })
    }
  }

  cancelMiniAppToolIntercept(sessionId: string, callId: string, reason?: string): void {
    if (!this.miniAppIntercepts.cancel(sessionId, callId, reason)) {
      throw Object.assign(new Error(`No pending mini-app intercept for callId=${callId}`), { code: 'not_found' })
    }
  }

  listPendingMiniAppToolIntercepts(sessionId: string): PendingMiniAppIntercept[] {
    return this.miniAppIntercepts.list(sessionId)
  }

  /**
   * Block until the control-lease holder accepts/declines multi-launch collab.
   * Used by node-local session_collab_request (not Host Action).
   */
  requestAgentsConfirm(input: SessionAgentsConfirmInput): Promise<AgentsConfirmOutcome> {
    const session = this.live.get(input.sessionId)
    if (!session) return Promise.reject(Object.assign(new Error('session not found'), { code: 'not_found' }))
    return this.queueInteraction<AgentsConfirmOutcome>(session, input.signal, { action: 'cancel' }, signal => this.presentAgentsConfirm({ ...input, signal }))
  }

  /**
   * The controller opens the confirm card of a `session_collab_request` this
   * session forwarded to it (`actionId`). The card is withdrawn when that
   * action ends, its deadline included, so a late answer approves nothing.
   */
  async requestHostActionAgentsConfirm(input: {
    sessionId: string
    actionId: string
    callerClientSessionId: string
    launches: unknown[]
    profiles: unknown[]
  }): Promise<AgentsConfirmOutcome> {
    const store = this.hostActions
    const row = store?.get(input.actionId)
    if (
      !store || !row || row.sessionId !== input.sessionId || row.toolName !== 'session_collab_request'
      || row.controllerClientSessionId !== input.callerClientSessionId
    ) {
      throw Object.assign(new Error('not a session_collab_request of this session from this controller'), { code: 'forbidden' })
    }
    if (row.state !== 'pending' && row.state !== 'claimed') {
      throw Object.assign(new Error(`host action is ${row.state}`), { code: 'failed_precondition' })
    }
    const ended = new AbortController()
    const unsubscribe = store.subscribe((change) => {
      if (change.actionId === input.actionId && change.state !== 'pending' && change.state !== 'claimed') ended.abort()
    })
    const timer = setTimeout(() => ended.abort(), Math.max(0, row.deadline - Date.now()))
    try {
      return await this.requestAgentsConfirm({
        sessionId: input.sessionId,
        launches: input.launches,
        profiles: input.profiles,
        signal: ended.signal,
      })
    } finally {
      clearTimeout(timer)
      unsubscribe()
    }
  }

  private presentAgentsConfirm(input: SessionAgentsConfirmInput): Promise<AgentsConfirmOutcome> {
    const session = this.live.get(input.sessionId)
    if (!session) {
      return Promise.reject(
        Object.assign(new Error('session not found'), { code: 'not_found' }),
      )
    }

    const interaction: PendingInteraction = {
      interactionId: `sessionagents_${Date.now()}_${randomUUID().slice(0, 8)}`,
      kind: 'session_agents_confirm',
      toolName: 'session_collab_request',
      toolUseId: undefined,
      input: {},
      createdAt: Date.now(),
      requestKind: 'session_agents_confirm',
      serverName: 'superone',
      message: 'Allow this agent to start the following sessions?',
      allowAlwaysAllow: false,
      sessionAgentsConfirm: {
        launches: input.launches,
        profiles: input.profiles,
      },
    }

    return new Promise<AgentsConfirmOutcome>((resolve) => {
      let settled = false
      session.pendingInteraction = interaction
      session.updatedAt = Date.now()
      this.persist(session)
      this.events.appendSession({
        sessionId: session.sessionId,
        eventType: SESSION_DURABLE_EVENT.permissionRequested,
        payload: interaction,
        causationRequestId: input.requestId,
      })

      const settle = (result: {
        action: AgentsConfirmOutcome['action']
        content?: Record<string, unknown>
        reason: 'responded' | 'timeout' | 'aborted'
      }): void => {
        if (settled) return
        settled = true
        const waiter = this.agentsConfirmWaiters.get(interaction.interactionId)
        if (waiter) {
          if (waiter.timer) clearTimeout(waiter.timer)
          this.agentsConfirmWaiters.delete(interaction.interactionId)
        }
        if (session.pendingInteraction?.interactionId === interaction.interactionId) {
          session.pendingInteraction = null
          session.updatedAt = Date.now()
          this.persist(session)
        }
        if (result.reason === 'responded') {
          this.events.appendSession({
            sessionId: session.sessionId,
            eventType: SESSION_DURABLE_EVENT.permissionResponded,
            payload: {
              interactionId: interaction.interactionId,
              decision:
                result.action === 'accept'
                  ? 'allow'
                  : result.action === 'cancel'
                    ? 'cancel'
                    : 'deny',
              action: result.action,
            },
          })
          resolve({ action: result.action, content: result.content })
        } else {
          this.events.appendSession({
            sessionId: session.sessionId,
            eventType:
              result.reason === 'timeout'
                ? SESSION_DURABLE_EVENT.permissionTimeout
                : SESSION_DURABLE_EVENT.permissionAborted,
            payload: { interactionId: interaction.interactionId, decision: 'deny' },
          })
          // Timeout/abort look like cancel to the tool (status: cancelled).
          resolve({ action: 'cancel' })
        }
      }

      const timer = setTimeout(() => {
        settle({ action: 'cancel', reason: 'timeout' })
      }, this.agentsConfirmTimeoutMs)

      this.agentsConfirmWaiters.set(interaction.interactionId, {
        sessionId: session.sessionId,
        settle,
        timer,
      })

      const signal = input.signal
      if (signal?.aborted) {
        settle({ action: 'cancel', reason: 'aborted' })
        return
      }
      signal?.addEventListener(
        'abort',
        () => {
          settle({ action: 'cancel', reason: 'aborted' })
        },
        { once: true },
      )
    })
  }

  /**
   * Block until the control-lease holder accepts permanent session deletion.
   * The card is a permission_request on this session; the desktop follow feed
   * already renders sessionCleanupConfirm. No desktop session row is created.
   */
  requestCleanupConfirm(input: SessionCleanupConfirmInput): Promise<CleanupConfirmOutcome> {
    const session = this.live.get(input.sessionId)
    if (!session) return Promise.reject(Object.assign(new Error('session not found'), { code: 'not_found' }))
    return this.queueInteraction<CleanupConfirmOutcome>(session, input.signal, { action: 'cancel', reason: 'aborted' }, signal => this.presentCleanupConfirm({ ...input, signal }))
  }

  private presentCleanupConfirm(input: SessionCleanupConfirmInput): Promise<CleanupConfirmOutcome> {
    const session = this.live.get(input.sessionId)
    if (!session) {
      return Promise.reject(Object.assign(new Error('session not found'), { code: 'not_found' }))
    }

    const interaction: PendingInteraction = {
      interactionId: `sessioncleanup_${Date.now()}_${randomUUID().slice(0, 8)}`,
      kind: 'session_cleanup_confirm',
      toolName: 'mcp__superone__session_cleanup',
      toolUseId: undefined,
      input: { action: 'delete', sessionIds: input.finalIds },
      createdAt: Date.now(),
      requestKind: 'session_cleanup_confirm',
      serverName: 'superone',
      message: input.message,
      allowAlwaysAllow: false,
      sessionCleanupConfirm: { sessions: input.sessions },
    }

    return new Promise<CleanupConfirmOutcome>((resolve) => {
      let settled = false
      session.pendingInteraction = interaction
      session.updatedAt = Date.now()
      this.persist(session)
      this.events.appendSession({
        sessionId: session.sessionId,
        eventType: SESSION_DURABLE_EVENT.permissionRequested,
        payload: interaction,
      })

      const finish = (result: {
        action: CleanupConfirmOutcome['action']
        reason: CleanupConfirmOutcome['reason']
      }): void => {
        if (settled) return
        settled = true
        const waiter = this.agentsConfirmWaiters.get(interaction.interactionId)
        if (waiter) {
          if (waiter.timer) clearTimeout(waiter.timer)
          this.agentsConfirmWaiters.delete(interaction.interactionId)
        }
        if (session.pendingInteraction?.interactionId === interaction.interactionId) {
          session.pendingInteraction = null
          session.updatedAt = Date.now()
          this.persist(session)
        }
        if (result.reason === 'responded') {
          this.events.appendSession({
            sessionId: session.sessionId,
            eventType: SESSION_DURABLE_EVENT.permissionResponded,
            payload: {
              interactionId: interaction.interactionId,
              decision: result.action === 'accept' ? 'allow' : result.action === 'cancel' ? 'cancel' : 'deny',
              action: result.action,
            },
          })
        } else {
          this.events.appendSession({
            sessionId: session.sessionId,
            eventType: result.reason === 'timeout'
              ? SESSION_DURABLE_EVENT.permissionTimeout
              : SESSION_DURABLE_EVENT.permissionAborted,
            payload: { interactionId: interaction.interactionId, decision: 'deny' },
          })
        }
        resolve(result)
      }

      const timer = setTimeout(() => {
        finish({ action: 'cancel', reason: 'timeout' })
      }, this.cleanupConfirmTimeoutMs)

      this.agentsConfirmWaiters.set(interaction.interactionId, {
        sessionId: session.sessionId,
        settle: (result) => {
          const action = result.action === 'accept' || result.action === 'decline' || result.action === 'cancel'
            ? result.action
            : 'cancel'
          finish({
            action,
            reason: result.reason === 'timeout' || result.reason === 'aborted' ? result.reason : 'responded',
          })
        },
        timer,
      })

      const signal = input.signal
      if (signal?.aborted) {
        finish({ action: 'cancel', reason: 'aborted' })
        return
      }
      signal?.addEventListener('abort', () => finish({ action: 'cancel', reason: 'aborted' }), { once: true })
    })
  }

  requestConfigConfirm(input: SessionConfigConfirmInput): Promise<CleanupConfirmOutcome> {
    const session = this.live.get(input.sessionId)
    if (!session) return Promise.reject(Object.assign(new Error('session not found'), { code: 'not_found' }))
    return this.queueInteraction<CleanupConfirmOutcome>(
      session,
      input.signal,
      { action: 'cancel', reason: 'aborted' },
      signal => this.presentConfigConfirm({ ...input, signal }),
    )
  }

  private presentConfigConfirm(input: SessionConfigConfirmInput): Promise<CleanupConfirmOutcome> {
    const session = this.live.get(input.sessionId)
    if (!session) {
      return Promise.reject(Object.assign(new Error('session not found'), { code: 'not_found' }))
    }

    const interactionId = input.interactionId?.trim() || `configconfirm_${Date.now()}_${randomUUID().slice(0, 8)}`
    const interaction: PendingInteraction = {
      interactionId,
      kind: 'config_confirm',
      toolName: input.toolName || 'mcp__superone__config_apply',
      toolUseId: interactionId,
      input: input.input ?? {},
      createdAt: Date.now(),
      requestKind: 'config_confirm',
      serverName: 'superone',
      message: input.message,
      allowAlwaysAllow: false,
      requiresHumanApproval: true,
      configConfirm: input.configConfirm,
    }

    return new Promise<CleanupConfirmOutcome>((resolve) => {
      let settled = false
      session.pendingInteraction = interaction
      session.updatedAt = Date.now()
      this.persist(session)
      this.events.appendSession({
        sessionId: session.sessionId,
        eventType: SESSION_DURABLE_EVENT.permissionRequested,
        payload: interaction,
      })

      const finish = (result: CleanupConfirmOutcome): void => {
        if (settled) return
        settled = true
        const waiter = this.agentsConfirmWaiters.get(interaction.interactionId)
        if (waiter) {
          if (waiter.timer) clearTimeout(waiter.timer)
          this.agentsConfirmWaiters.delete(interaction.interactionId)
        }
        if (session.pendingInteraction?.interactionId === interaction.interactionId) {
          session.pendingInteraction = null
          session.updatedAt = Date.now()
          this.persist(session)
        }
        if (result.reason === 'responded') {
          this.events.appendSession({
            sessionId: session.sessionId,
            eventType: SESSION_DURABLE_EVENT.permissionResponded,
            payload: {
              interactionId: interaction.interactionId,
              decision: result.action === 'accept' ? 'allow' : result.action === 'cancel' ? 'cancel' : 'deny',
              action: result.action,
            },
          })
        } else {
          this.events.appendSession({
            sessionId: session.sessionId,
            eventType: result.reason === 'timeout'
              ? SESSION_DURABLE_EVENT.permissionTimeout
              : SESSION_DURABLE_EVENT.permissionAborted,
            payload: { interactionId: interaction.interactionId, decision: 'deny' },
          })
        }
        resolve(result)
      }

      const timer = session.botOwner
        ? null
        : setTimeout(() => finish({ action: 'cancel', reason: 'timeout' }), this.cleanupConfirmTimeoutMs)

      this.agentsConfirmWaiters.set(interaction.interactionId, {
        sessionId: session.sessionId,
        settle: (result) => {
          const action = result.action === 'accept' || result.action === 'decline' || result.action === 'cancel'
            ? result.action
            : 'cancel'
          finish({
            action,
            reason: result.reason === 'timeout' || result.reason === 'aborted' ? result.reason : 'responded',
          })
        },
        timer,
      })

      const signal = input.signal
      if (signal?.aborted) {
        finish({ action: 'cancel', reason: 'aborted' })
        return
      }
      signal?.addEventListener('abort', () => finish({ action: 'cancel', reason: 'aborted' }), { once: true })
    })
  }

  respondQuestion(input: {
    sessionId: string
    interactionId: string
    answers: QuestionAnswers
    dismiss?: boolean
    client: { clientSessionId: string }
    leaseId: string
    generation: string
  }): void {
    const session = this.live.get(input.sessionId)
    if (!session) throw Object.assign(new Error('session not found'), { code: 'not_found' })
    this.leases.assertValid({
      resource: { environmentId: this.environmentId, sessionId: input.sessionId },
      leaseId: input.leaseId,
      generation: input.generation,
      holderClientId: input.client.clientSessionId,
    })
    if (
      !session.pendingInteraction ||
      session.pendingInteraction.interactionId !== input.interactionId ||
      session.pendingInteraction.kind !== 'question'
    ) {
      throw Object.assign(new Error('no matching pending question'), { code: 'failed_precondition' })
    }
    const waiter = this.questionWaiters.get(input.interactionId)
    if (!waiter || waiter.sessionId !== input.sessionId) {
      throw Object.assign(new Error('no matching pending question'), { code: 'failed_precondition' })
    }
    waiter.settle({ answers: input.dismiss ? {} : input.answers, reason: input.dismiss ? 'aborted' : 'responded' })
  }

  respondPlan(input: {
    sessionId: string
    interactionId: string
    decision: 'approve' | 'reject'
    options?: Record<string, unknown>
    client: { clientSessionId: string }
    leaseId: string
    generation: string
  }): void {
    const session = this.live.get(input.sessionId)
    if (!session) throw Object.assign(new Error('session not found'), { code: 'not_found' })
    this.leases.assertValid({
      resource: { environmentId: this.environmentId, sessionId: input.sessionId },
      leaseId: input.leaseId,
      generation: input.generation,
      holderClientId: input.client.clientSessionId,
    })
    if (
      !session.pendingInteraction ||
      session.pendingInteraction.interactionId !== input.interactionId ||
      session.pendingInteraction.kind !== 'plan'
    ) {
      throw Object.assign(new Error('no matching pending plan'), { code: 'failed_precondition' })
    }
    const waiter = this.planWaiters.get(input.interactionId)
    if (!waiter || waiter.sessionId !== input.sessionId) {
      throw Object.assign(new Error('no matching pending plan'), { code: 'failed_precondition' })
    }
    waiter.settle({
      decision: input.decision,
      options: input.options,
      reason: 'responded',
    })
  }

  /**
   * A bot decides what its work session waits for (docs/features/bots.md §On
   * a paired node). The answer settles the waiter a client's answer settles,
   * so every client sees the prompt resolved. It asks for no control lease:
   * the caller is this node's own host code, which has checked who decides.
   *
   * Only what the harness itself asked is answered, judged on the pending
   * record as it stands now (`nodeWorkRequest`); a host or server prompt
   * throws. Nothing is remembered: an allow is for this one request. False
   * when no such request waits any more.
   */
  answerWorkRequest(input: { sessionId: string; interactionId: string; allow?: boolean; answers?: QuestionAnswers }): boolean {
    const session = this.live.get(input.sessionId)
    const pending = session?.pendingInteraction
    if (!session || !pending || pending.interactionId !== input.interactionId) return false
    if (!nodeWorkRequest(pending)) throw Object.assign(new Error('This request needs the user'), { code: 'failed_precondition' })
    if (pending.kind === 'question') {
      const waiter = this.questionWaiters.get(input.interactionId)
      if (waiter?.sessionId !== input.sessionId) return false
      waiter.settle({ answers: input.answers ?? {}, reason: 'responded' })
      return true
    }
    if (pending.kind === 'plan') {
      const waiter = this.planWaiters.get(input.interactionId)
      if (waiter?.sessionId !== input.sessionId) return false
      waiter.settle({ decision: input.allow ? 'approve' : 'reject', reason: 'responded' })
      return true
    }
    const waiter = this.permissionWaiters.get(input.interactionId)
    if (waiter?.sessionId !== input.sessionId) return false
    const decision = input.allow ? 'allow' : 'deny'
    waiter.settle({ decision, reason: 'responded', clientDecision: decision })
    return true
  }

  /**
   * Block the turn until the control-lease holder responds, or until
   * abort / session close. Always emits a durable permission event.
   */
  private waitForPermissionDecision(
    session: NodeSessionRecord,
    interaction: PendingInteraction,
    signal: AbortSignal,
    requestId?: string,
  ): Promise<PermissionDecision> {
    return this.waitForPermissionResponse(session, interaction, signal, requestId).then(result => result.decision)
  }

  private queueInteraction<T>(session: NodeSessionRecord, signal: AbortSignal | undefined, cancelled: T, present: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (session.closed || this.disposing) return Promise.resolve(cancelled)
    return this.interactionQueue.run(session.sessionId, signal, cancelled, scoped => session.closed || this.disposing ? Promise.resolve(cancelled) : present(scoped))
  }

  private waitForPermissionResponse(session: NodeSessionRecord, interaction: PendingInteraction, signal: AbortSignal, requestId?: string, rememberLocally = true): Promise<PermissionResponse> {
    return this.queueInteraction<PermissionResponse>(session, signal, { decision: 'deny', reason: 'aborted' }, scoped => this.presentPermissionResponse(session, interaction, scoped, requestId, rememberLocally))
  }

  private presentPermissionResponse(
    session: NodeSessionRecord,
    interaction: PendingInteraction,
    signal: AbortSignal,
    requestId?: string,
    rememberLocally = true,
  ): Promise<PermissionResponse> {
    return new Promise<PermissionResponse>((resolve) => {
      let settled = false
      const onAbort = () => settle({ decision: 'deny', reason: 'aborted' })
      session.pendingInteraction = interaction
      session.updatedAt = Date.now()
      this.persist(session)
      this.events.appendSession({
        sessionId: session.sessionId,
        eventType: SESSION_DURABLE_EVENT.permissionRequested,
        payload: interaction,
        causationRequestId: requestId,
      })

      const settle = (result: PermissionResponse): void => {
        if (settled) return
        settled = true
        signal.removeEventListener('abort', onAbort)
        this.permissionWaiters.delete(interaction.interactionId)
        if (session.pendingInteraction?.interactionId === interaction.interactionId) {
          session.pendingInteraction = null
          session.updatedAt = Date.now()
          this.persist(session)
        }
        if (result.reason === 'responded') {
          this.events.appendSession({
            sessionId: session.sessionId,
            eventType: SESSION_DURABLE_EVENT.permissionResponded,
            payload: {
              interactionId: interaction.interactionId,
              decision: result.cancel ? 'deny' : result.clientDecision ?? result.decision,
              ...(result.cancel ? { cancel: true } : {}),
            },
          })
        } else {
          this.events.appendSession({
            sessionId: session.sessionId,
            eventType: SESSION_DURABLE_EVENT.permissionAborted,
            payload: { interactionId: interaction.interactionId, decision: 'deny' },
          })
        }
        resolve(result)
      }

      // No deadline: like the desktop, a prompt waits until answered or the turn is aborted.
      this.permissionWaiters.set(interaction.interactionId, {
        rememberLocally,
        sessionId: session.sessionId,
        settle,
      })

      if (signal.aborted) {
        settle({ decision: 'deny', reason: 'aborted' })
        return
      }
      signal.addEventListener('abort', onAbort, { once: true })
    })
  }

  /** Deny and clear any active permission waiter for this session. */
  private rejectPendingPermission(session: NodeSessionRecord, cancelQueued = true): void {
    if (cancelQueued) {
      this.interactionQueue.cancel(session.sessionId)
      this.miniAppIntercepts.cancelSession(session.sessionId, 'interrupted')
    }
    const pending = session.pendingInteraction
    if (!pending) return
    if (pending.kind === 'question') {
      const qw = this.questionWaiters.get(pending.interactionId)
      if (qw) qw.settle({ answers: {}, reason: 'aborted' })
      else session.pendingInteraction = null
      return
    }
    if (pending.kind === 'plan') {
      const pw = this.planWaiters.get(pending.interactionId)
      if (pw) pw.settle({ decision: 'reject', reason: 'aborted' })
      else session.pendingInteraction = null
      return
    }
    if (pending.kind === 'session_agents_confirm' || pending.kind === 'session_cleanup_confirm' || pending.kind === 'config_confirm') {
      const aw = this.agentsConfirmWaiters.get(pending.interactionId)
      if (aw) aw.settle({ action: 'cancel', reason: 'aborted' })
      else session.pendingInteraction = null
      return
    }
    const waiter = this.permissionWaiters.get(pending.interactionId)
    if (waiter) {
      waiter.settle({ decision: 'deny', reason: 'aborted' })
    } else {
      session.pendingInteraction = null
    }
  }

  /** The modes that answer a permission without a prompt on this host (desktop parity). */
  private modeSkipsPrompt(session: NodeSessionRecord, permissionMode: string | undefined): boolean {
    return session.harnessId !== 'opencode'
      && (permissionMode === 'bypassPermissions' || permissionMode === 'dontAsk' || permissionMode === 'acceptEdits')
  }

  /** Permission prompt unless the mode or an always-allow skips it (desktop parity). */
  private decidePermission(session: NodeSessionRecord, permissionMode: string | undefined, interaction: PendingInteraction, signal: AbortSignal, requestId?: string): Promise<PermissionDecision> {
    if (!interaction.requiresHumanApproval && this.modeSkipsPrompt(session, permissionMode)) {
      return Promise.resolve('allow')
    }
    // Before the name-level "always allow": a terminal command is granted by its rule, never by tool name.
    const terminal = this.gateTerminalTabs(session.sessionId, interaction, signal)
    if (terminal) return terminal.then((auth): PermissionDecision => (auth.status === 'allowed' ? 'allow' : 'deny'))
    const automation = this.gateAutomation(session.sessionId, interaction, signal)
    if (automation) return automation.then((auth): PermissionDecision => (auth.status === 'allowed' ? 'allow' : 'deny'))
    const tool = interaction.toolName?.trim()
    if (!interaction.requiresHumanApproval && !interaction.permissionDetails && tool && session.alwaysAllowedTools?.includes(tool)) {
      return Promise.resolve('allow')
    }
    return this.waitForPermissionDecision(session, interaction, signal, requestId)
  }

  private waitForQuestionDecision(session: NodeSessionRecord, interaction: PendingInteraction, signal: AbortSignal, requestId?: string): Promise<QuestionAnswers> {
    return this.queueInteraction<QuestionAnswers>(session, signal, {}, scoped => this.presentQuestionDecision(session, interaction, scoped, requestId))
  }

  private presentQuestionDecision(
    session: NodeSessionRecord,
    interaction: PendingInteraction,
    signal: AbortSignal,
    requestId?: string,
  ): Promise<QuestionAnswers> {
    const pending: PendingInteraction = { ...interaction, kind: 'question' }
    return new Promise<QuestionAnswers>((resolve) => {
      let settled = false
      session.pendingInteraction = pending
      session.updatedAt = Date.now()
      this.persist(session)
      this.events.appendSession({
        sessionId: session.sessionId,
        eventType: SESSION_DURABLE_EVENT.questionRequested,
        payload: pending,
        causationRequestId: requestId,
      })

      const settle = (result: {
        answers: QuestionAnswers
        reason: 'responded' | 'aborted'
      }): void => {
        if (settled) return
        settled = true
        this.questionWaiters.delete(pending.interactionId)
        if (session.pendingInteraction?.interactionId === pending.interactionId) {
          session.pendingInteraction = null
          session.updatedAt = Date.now()
          this.persist(session)
        }
        if (result.reason === 'responded') {
          this.events.appendSession({
            sessionId: session.sessionId,
            eventType: SESSION_DURABLE_EVENT.questionResponded,
            payload: { interactionId: pending.interactionId, answers: result.answers },
          })
        } else {
          this.events.appendSession({
            sessionId: session.sessionId,
            eventType: SESSION_DURABLE_EVENT.questionAborted,
            payload: { interactionId: pending.interactionId },
          })
        }
        resolve(result.answers)
      }

      this.questionWaiters.set(pending.interactionId, {
        sessionId: session.sessionId,
        settle,
      })

      if (signal.aborted) {
        settle({ answers: {}, reason: 'aborted' })
        return
      }
      signal.addEventListener(
        'abort',
        () => {
          settle({ answers: {}, reason: 'aborted' })
        },
        { once: true },
      )
    })
  }

  private waitForPlanDecision(session: NodeSessionRecord, interaction: PendingInteraction, signal: AbortSignal, requestId?: string): Promise<PlanDecisionResult> {
    return this.queueInteraction<PlanDecisionResult>(session, signal, { decision: 'reject' }, scoped => this.presentPlanDecision(session, interaction, scoped, requestId))
  }

  private presentPlanDecision(
    session: NodeSessionRecord,
    interaction: PendingInteraction,
    signal: AbortSignal,
    requestId?: string,
  ): Promise<PlanDecisionResult> {
    const pending: PendingInteraction = { ...interaction, kind: 'plan' }
    return new Promise<PlanDecisionResult>((resolve) => {
      let settled = false
      session.pendingInteraction = pending
      session.updatedAt = Date.now()
      this.persist(session)
      this.events.appendSession({
        sessionId: session.sessionId,
        eventType: SESSION_DURABLE_EVENT.planRequested,
        payload: pending,
        causationRequestId: requestId,
      })

      const settle = (result: {
        decision: 'approve' | 'reject'
        options?: Record<string, unknown>
        reason: 'responded' | 'aborted'
      }): void => {
        if (settled) return
        settled = true
        this.planWaiters.delete(pending.interactionId)
        if (session.pendingInteraction?.interactionId === pending.interactionId) {
          session.pendingInteraction = null
          session.updatedAt = Date.now()
          this.persist(session)
        }
        if (result.reason === 'responded') {
          this.events.appendSession({
            sessionId: session.sessionId,
            eventType: SESSION_DURABLE_EVENT.planResponded,
            payload: {
              interactionId: pending.interactionId,
              decision: result.decision,
              options: result.options,
            },
          })
        } else {
          this.events.appendSession({
            sessionId: session.sessionId,
            eventType: SESSION_DURABLE_EVENT.planAborted,
            payload: { interactionId: pending.interactionId, decision: 'reject' },
          })
        }
        resolve({ decision: result.decision, options: result.options })
      }

      this.planWaiters.set(pending.interactionId, {
        sessionId: session.sessionId,
        settle,
      })

      if (signal.aborted) {
        settle({ decision: 'reject', reason: 'aborted' })
        return
      }
      signal.addEventListener(
        'abort',
        () => {
          settle({ decision: 'reject', reason: 'aborted' })
        },
        { once: true },
      )
    })
  }

  /**
   * Project a structured turn stream event into durable environment_events.
   * Text deltas also accumulate into the turn's assistant buffer when the
   * runner uses onEvent instead of (or in addition to) onDelta.
   */
  private projectOnEvent(
    session: NodeSessionRecord,
    event: SessionTurnEvent,
    signal: AbortSignal,
    requestId: string | undefined,
    onTextDelta: (delta: string) => void,
  ): void {
    if (signal.aborted) return
    // Avoid double-append when onPermission already logged this interaction.
    if (
      event.kind === 'permission' &&
      session.pendingInteraction?.interactionId === event.interactionId
    ) {
      return
    }
    if (event.kind === 'text' && event.delta) {
      onTextDelta(event.delta)
    }
    for (const proj of projectSessionTurnEvent(event)) {
      this.events.appendSession({
        sessionId: session.sessionId,
        eventType: proj.eventType,
        payload: proj.payload,
        causationRequestId: requestId,
      })
    }
  }

  /**
   * Abort all in-flight turns and wait for their cleanup (runner finally blocks,
   * child process kill escalation). Call before closing the database.
   *
   * Sets `disposing` synchronously so concurrent `send()` cannot register new
   * turns after the drain snapshot.
   *
   * @param timeoutMs Maximum wait for turns to settle after abort (default 5s,
   *   covers client killTimeout 2s + SIGKILL window with headroom).
   */
  async dispose(timeoutMs = 5_000): Promise<void> {
    this.miniAppIntercepts.dispose()
    this.mcpAppGc?.dispose()
    this.stopMcpAppHashInvalidation?.()
    this.disposing = true
    if (this.runtimeReaperTimer) {
      clearInterval(this.runtimeReaperTimer)
      this.runtimeReaperTimer = null
    }
    // Cancel outstanding host actions so requestHostAction waiters settle.
    for (const session of this.live.values()) {
      this.cancelHostActionsForSession(session.sessionId, 'runtime_dispose')
    }
    this.hostActionChannel?.dispose()

    const deadline = Date.now() + timeoutMs
    // Abort currently tracked controllers; re-abort if any late map entries appear.
    for (const aborts of this.aborts.values()) {
      for (const abort of aborts) abort.abort()
    }

    while (this.inFlightTurns.size > 0 && Date.now() < deadline) {
      for (const aborts of this.aborts.values()) {
        for (const abort of aborts) abort.abort()
      }
      const batch = [...this.inFlightTurns]
      const remaining = Math.max(0, deadline - Date.now())
      let settled = false
      await Promise.race([
        Promise.allSettled(batch).then(() => {
          settled = true
        }),
        new Promise<void>((resolve) => setTimeout(resolve, remaining)),
      ])
      if (!settled && Date.now() >= deadline) break
      // If all current batch settled, loop checks for any newly registered turns
      // (should not happen once disposing=true; belt-and-suspenders).
    }
    this.aborts.clear()
    // Release long-lived Claude SDK processes after turns have been aborted.
    await Promise.resolve(this.turnRunner.disposeAll?.()).catch(() => undefined)
    this.disposed = true
  }

  private persist(session: NodeSessionRecord): void {
    try {
      this.store.save(session)
    } catch (err) {
      // Ignore writes after dispose/db.close during shutdown races.
      if ((err as Error).message?.includes('not open')) return
      throw err
    }
  }

  private clone(s: NodeSessionRecord, includeTranscript = true): NodeSessionRecord {
    return {
      ...s,
      transcript: includeTranscript ? s.transcript.map((t) => ({ ...t })) : [],
      pendingInteraction: s.pendingInteraction ? { ...s.pendingInteraction } : null,
      isUserRenamed: s.isUserRenamed === true,
      tags: [...(s.tags ?? [])],
      controllerClientSessionId: s.controllerClientSessionId ?? null,
      hostActionCapabilityVersion: s.hostActionCapabilityVersion ?? 0,
      hostActionToolGroups: [...(s.hostActionToolGroups ?? [])],
      alwaysAllowedTools: [...(s.alwaysAllowedTools ?? [])],
      permissionMode: s.permissionMode ?? null,
      sandboxMode: s.sandboxMode ?? null,
      model: s.model ?? null,
      effort: s.effort ?? null,
      apiProviderId: s.apiProviderId ?? null,
      isAutomation: s.isAutomation === true,
      automationId: s.automationId ?? null,
      // The bot's prompt stays on this node.
      ...(s.botOwner ? { botOwner: { botId: s.botOwner.botId, role: s.botOwner.role } } : {}),
    }
  }
}

/** Default test/sim harness: streams chunks, optionally requests permission / tools. */
export function createSimulatedTurnRunner(opts?: {
  chunks?: string[]
  delayMs?: number
  requestPermission?: boolean
  /** When true, parks on onQuestion before streaming. */
  requestQuestion?: boolean
  /** When true, parks on onPlan before streaming. */
  requestPlan?: boolean
  /**
   * When true, emit Stage 5-A structured onEvent tool/status events in addition
   * to onDelta text (for contract tests). Codex production path does not use this.
   */
  emitStructuredEvents?: boolean
}): TurnRunner {
  const chunks = opts?.chunks ?? ['Hello', ' from', ' remote', ' Codex']
  const delayMs = opts?.delayMs ?? 30
  return async ({ onInputAccepted, onDelta, onEvent, onPermission, onQuestion, onPlan, signal }) => {
    // Nothing to submit to: the simulated agent has the input as soon as it runs.
    onInputAccepted?.()
    onEvent?.({ kind: 'status', status: 'streaming' })
    if (opts?.requestPermission && onPermission) {
      const decision = await onPermission({
        interactionId: randomUUID(),
        kind: 'permission',
        toolName: 'shell',
        createdAt: Date.now(),
      })
      if (decision === 'deny') {
        onEvent?.({ kind: 'status', status: 'idle', message: 'permission_denied' })
        return { finalText: 'Permission denied.', providerResume: null }
      }
    }
    if (opts?.requestQuestion && onQuestion) {
      await onQuestion({
        interactionId: randomUUID(),
        kind: 'question',
        toolName: 'AskUserQuestion',
        input: {
          questions: [{ question: 'Continue?', header: 'Confirm', options: [{ label: 'Yes' }] }],
        },
        createdAt: Date.now(),
      })
    }
    if (opts?.requestPlan && onPlan) {
      const plan = await onPlan({
        interactionId: randomUUID(),
        kind: 'plan',
        toolName: 'ExitPlanMode',
        input: { plan: 'Do the work' },
        createdAt: Date.now(),
      })
      if (plan.decision === 'reject') {
        onEvent?.({ kind: 'status', status: 'idle', message: 'plan_rejected' })
        return { finalText: 'Plan rejected.', providerResume: null }
      }
    }
    if (opts?.emitStructuredEvents && onEvent) {
      const toolUseId = randomUUID()
      onEvent({
        kind: 'tool',
        phase: 'started',
        toolUseId,
        toolName: 'Read',
        input: '{"path":"README.md"}',
      })
      onEvent({
        kind: 'tool',
        phase: 'completed',
        toolUseId,
        toolName: 'Read',
        output: 'ok',
      })
    }
    let finalText = ''
    const blockId = randomUUID()
    for (const chunk of chunks) {
      if (signal.aborted) throw new Error('aborted')
      await new Promise((r) => setTimeout(r, delayMs))
      if (signal.aborted) throw new Error('aborted')
      // Prefer one text path: onEvent when structured, else Codex onDelta.
      // Runners must not emit the same delta on both (would double-append).
      if (opts?.emitStructuredEvents) {
        onEvent?.({ kind: 'text', blockId, delta: chunk })
      } else {
        onDelta(chunk)
      }
      finalText += chunk
    }
    if (opts?.emitStructuredEvents) {
      onEvent?.({ kind: 'text', blockId, final: true, text: finalText })
    }
    onEvent?.({ kind: 'status', status: 'idle' })
    return { finalText, providerResume: `resume-${randomUUID()}` }
  }
}

/** @deprecated Prefer createSimulatedTurnRunner */
export const createSimulatedCodexRunner = createSimulatedTurnRunner

function copyMailboxHost(host: SessionMailboxHost): SessionMailboxHost {
  return {
    clientSessionId: host.clientSessionId,
    ...(host.forwardedLaunchIds?.length ? { forwardedLaunchIds: [...host.forwardedLaunchIds] } : {}),
  }
}
