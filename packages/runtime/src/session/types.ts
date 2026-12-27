import type { McpAppsBinding, McpAppOrigin, McpAppsProvider } from '@superone/shared/mcp-apps'
import type { SessionControlHolder, SessionTurnEvent } from '@superone/shared/environment'
import type { MessageDisplayFields } from '@superone/shared/message-display'
import type { AgentEvent, ChatMessageSource, ConfigConfirmPayload, PermissionRequest, SendFailure, SessionBotSource, SessionCleanupConfirmPayload } from '@superone/shared/agent-types'
import type { ModUiOp, ModUiRequest, ModUiResult } from '@superone/shared/mod-ui'

export type SessionStatus =
  | 'idle'
  | 'streaming'
  | 'interrupted'
  | 'error'
  | 'unknown'
  | 'ended'

/**
 * Durable per-session turn defaults. Written by `session.patchSettings` and
 * applied as `session.send` fallbacks when the turn payload omits a key.
 * All fields optional on the wire; null clears a stored default.
 */
export interface NodeSessionSettings {
  permissionMode?: string | null
  sandboxMode?: string | null
  claudeFastMode?: boolean | null
  model?: string | null
  effort?: string | null
  apiProviderId?: string | null
  /** Desktop harness selections; hosts without these features refuse an explicit patch. */
  mode?: string | null
  agentPreset?: string | null
  additionalDirectories?: string[] | null
  /** Claude Ultracode and the ACP context window; desktop-only like `mode`. */
  ultracode?: boolean | null
  contextWindow?: number | null
  serviceTier?: string | null
  /** Codex permission preset. Other harnesses refuse an explicit patch. */
  permissionPreset?: string | null
  collaborationMode?: string | null
  agent?: string | null
}

/** Collaboration parent on another machine. `grantId` names the launch that owns this child. */
export interface SessionExternalParent {
  sessionId: string
  grantId?: string
}

/** A session on another machine that linked this one. `grantId` names that machine's link grant. */
export interface SessionExternalLink {
  sessionId: string
  grantId: string
}

/**
 * The controlling desktop that keeps the part of a session's mailbox for its
 * collaborators on other machines, after the session launched agents there
 * through it. `clientSessionId` is that desktop's pairing client session here.
 */
export interface SessionMailboxHost {
  clientSessionId: string
  /** The launchIds that desktop approved for the session; they start there, not here. */
  forwardedLaunchIds?: string[]
}

/**
 * A session a bot owns, created by the desktop the bot lives on
 * (docs/features/bots.md §On a paired node). `notify_user` reaches that
 * desktop as a Host Action for the bot's own sessions (not `work`).
 * `promptAppend` is the bot's launch prompt, kept so a node restart restores
 * it; outward copies of the record leave it out.
 */
export interface SessionBotOwner {
  botId: string
  role: 'home' | 'run' | 'room' | 'work' | 'consultation' | 'review'
  promptAppend?: string
  parentRunId?: string
  returnDestination?: string
  runtimeConfigId?: string
  runtimeRevision?: string
}

export const SESSION_BOT_ROLES: readonly SessionBotOwner['role'][] = ['home', 'run', 'room', 'work', 'consultation', 'review']

export interface NodeSessionRecord {
  sessionId: string
  projectId: string
  harnessId: string
  providerId: string
  title: string | null
  status: SessionStatus
  transcript: TranscriptBlock[]
  pendingInteraction: PendingInteraction | null
  providerResume: string | null
  /**
   * Absolute host cwd for agent turns (project root or git worktree).
   * Null = use project registry path.
   */
  cwd: string | null
  /**
   * Durable turn defaults (permissionMode, sandboxMode, model, effort, apiProviderId).
   * Null / undefined means "no stored default" — send must supply the value or harness uses its own.
   * Always written by SessionRuntime.create / patchSettings / load path.
   */
  permissionMode?: string | null
  sandboxMode?: string | null
  /**
   * Codex permission preset. Absent means the turn uses the desktop default
   * (`auto-review`).
   */
  permissionPreset?: string | null
  claudeFastMode?: boolean | null
  model?: string | null
  effort?: string | null
  agent?: string | null
  serviceTier?: string | null
  apiProviderId?: string | null
  mode?: string | null
  agentPreset?: string | null
  additionalDirectories?: string[] | null
  createdAt: number
  updatedAt: number
  isPinned: boolean
  isHidden: boolean
  /** Finished. Omitted or false for an active session. */
  isSettled?: boolean
  /** Latest completion is unread. Omitted by hosts that do not store a receipt. */
  unread?: boolean
  /**
   * True after a user (sidebar) rename. Agent renames are rejected while set —
   * desktop parity with sessions.is_user_renamed / session_rename user_locked.
   */
  isUserRenamed: boolean
  /** Agent-set labels for archive list/search. Empty / omitted when unset. */
  tags?: string[]
  /** Once set, runTurn finalizers must not overwrite closed/ended state. */
  closed?: boolean
  /**
   * Pairing-level controller identity (clientSessionId) that may poll/claim/respond
   * host actions for this session. Bound at create; handoff is deliberately deferred
   * (fail closed — a different paired desktop is rejected).
   */
  controllerClientSessionId: string | null
  /**
   * The host took the session back from its controller (desktop nodes only).
   * The controller re-acquires its lease with `reclaim` to drive it again.
   */
  controlReleased?: boolean
  /** Who drives the session now when it is not the reader (desktop nodes: its window, a phone, another controller). */
  controlHolder?: SessionControlHolder
  /** Capability version for the Host Action channel (0 = unbound / unsupported). */
  hostActionCapabilityVersion: number
  /** Session-scoped tool groups the controller may execute (e.g. browser.read). */
  hostActionToolGroups: string[]
  /**
   * Tool names auto-allowed for the rest of this session after the user
   * chose allow_always (desktop permission-mode parity, session-scoped).
   */
  alwaysAllowedTools: string[]
  /**
   * True when this session was spawned by an automation (filterable in list metadata).
   */
  isAutomation?: boolean
  /** Owning automation id when isAutomation is true. */
  automationId?: string | null
  /**
   * Set for a collaboration child launched by a session on another machine.
   * Its mailbox belongs to that parent: `session_collab_send/retrieve` go to the
   * controller as Host Actions, and the child may not launch children itself.
   */
  externalParent?: SessionExternalParent | null
  /**
   * Sessions on the controlling machine that linked this one. As with
   * {@link externalParent}, its mailbox then lives there: the mailbox tools go
   * to the controller as Host Actions and it launches nothing here.
   */
  externalLinks?: SessionExternalLink[]
  /**
   * Set once this session launched agents on another machine through its
   * controlling desktop: its collaborators there are in that desktop's mailbox
   * from then on, and their tools go there as Host Actions.
   */
  mailboxHost?: SessionMailboxHost | null
  /** Set for a session of a bot that lives on the controlling desktop. */
  botOwner?: SessionBotOwner | null
  botSource?: SessionBotSource
  botControl?: 'bot' | 'user'
  worktreePath?: string
  isWorktree?: boolean
  gitBranch?: string
  /**
   * Spawn parent on this host (`session_collaboration_grants`). Absent for a
   * root session and for a mailbox row whose child lives on another machine.
   */
  parentSessionId?: string | null
  continuedIn?: string | null
  continuedFrom?: string | null
  /**
   * Non-settled spawn children omitted from a roots-only list page.
   * Set on the listed copy, not stored on the session.
   */
  childCount?: number
  /**
   * ACP agent this session runs (`grok-build`, a custom agent). Omitted by
   * hosts that do not record one. A null must not be treated as "generic ACP".
   */
  acpAgentId?: string | null
  forkMeta?: import('./mention-context').ForkContextMeta | null
}

/** Image/document attachment for a remote turn (base64 payload). */
export interface TurnImageAttachment {
  id?: string
  name?: string
  mimeType: string
  base64: string
  /** The node's copy of the full-size original when `base64` is downscaled. */
  originalPath?: string
  note?: string
}

export interface TranscriptBlock extends MessageDisplayFields {
  attachments?: TurnImageAttachment[]
  id: string
  role: 'user' | 'assistant' | 'system'
  text: string
  createdAt: number
  /**
   * The shared send-failure marker (`ChatMessage.metadata.sendFailure`): this
   * user message never reached the agent, so a send of its id runs it again.
   */
  metadata?: { sendFailure?: SendFailure }
  /** Waiting in the runtime's in-memory FIFO, so a restart can tell it never ran. */
  queued?: boolean
  /** A composer queue item, hidden from the transcript until consumed. */
  queuedInComposer?: boolean
}

export interface PendingInteraction extends Pick<PermissionRequest, 'decisionReason' | 'defaultToNo' | 'blockedPath' | 'schemaForm' | 'elicitationForm' | 'subtitle' | 'riskLevel' | 'supportsAlwaysPersist' | 'inputRequest' | 'permissionDetails' | 'serverLabel' | 'elicitationUrl' | 'elicitationId' | 'elicitationAcceptOnOpen' | 'automationConfirm'> {
  interactionId: string
  kind: 'permission' | 'question' | 'plan' | 'session_agents_confirm' | 'session_cleanup_confirm' | 'config_confirm'
  toolName?: string
  toolUseId?: string
  input?: Record<string, unknown>
  createdAt: number
  /**
   * Multi-launch confirm payload when kind === 'session_agents_confirm'.
   * Desktop remote UI maps this onto PermissionRequest.sessionAgentsConfirm.
   */
  sessionAgentsConfirm?: {
    launches: unknown[]
    profiles: unknown[]
  }
  /** Permanent-delete confirm when kind === 'session_cleanup_confirm'. */
  sessionCleanupConfirm?: SessionCleanupConfirmPayload
  configConfirm?: ConfigConfirmPayload
  /** Rich permission requestKind for desktop UI (e.g. session_agents_confirm). */
  requestKind?: string
  message?: string
  serverName?: string
  requiresHumanApproval?: boolean
  allowAlwaysAllow?: boolean
}

/** Outcome of session_collab_request multi-launch user confirmation. */
export type AgentsConfirmOutcome = {
  action: 'accept' | 'decline' | 'cancel'
  content?: Record<string, unknown>
}

/** Outcome of a session_cleanup delete confirmation on the node. */
export type CleanupConfirmOutcome = {
  action: 'accept' | 'decline' | 'cancel'
  reason: 'responded' | 'timeout' | 'aborted'
}

export interface SessionCleanupConfirmInput {
  sessionId: string
  sessions: NonNullable<PendingInteraction['sessionCleanupConfirm']>['sessions']
  message: string
  finalIds: string[]
  signal?: AbortSignal
}

export interface SessionConfigConfirmInput {
  sessionId: string
  interactionId?: string
  toolName?: string
  input?: Record<string, unknown>
  message: string
  configConfirm: ConfigConfirmPayload
  signal?: AbortSignal
}

export type PermissionDecision = 'allow' | 'deny'
export type ProviderPermissionHandler = (interaction: PendingInteraction, signal: AbortSignal) => Promise<{ decision: 'allow' | 'deny' | 'allow_always'; cancel?: boolean }>

export interface ElicitationDecision {
  action: 'accept' | 'decline' | 'cancel'
  content: Record<string, unknown> | null
  _meta: Record<string, unknown> | null
}

/** Answers map for ask-user-question interactions. */
export type QuestionAnswers = unknown

export type PlanDecisionResult = {
  decision: 'approve' | 'reject'
  options?: Record<string, unknown>
}


/**
 * Injectable turn runner for harness adapters (Claude, Codex, ACP, OpenCode).
 *
 * Optional lifecycle hooks let long-lived harness processes (ClaudeLiveSession)
 * release SDK children and host-action MCP when a session ends or the runtime
 * shuts down. Simple FIFO runners may omit them.
 */
export interface ActiveHarnessRuntime {
  sessionId: string
  lastActivityAt: number
  /** Includes an in-flight turn, queued turn, pending interaction, background task or scheduled wakeup. */
  busy: boolean
}

export type TurnRunner = ((input: {
  session: NodeSessionRecord
  /** Stable assistant message id allocated by SessionRuntime for this turn. */
  messageId?: string
  clientMessageId?: string
  /** Persist a native session before input delivery, even if the turn later fails. */
  onProviderResume?: (resume: string) => void
  text: string
  model?: string | null
  /** Reasoning / thinking effort (Claude effort or Codex reasoningEffort). */
  effort?: string | null
  /** Effective Codex speed for this turn. Null explicitly selects Standard. */
  serviceTier?: string | null
  /** OpenCode agent captured when this turn was accepted, including queued turns. */
  agent?: string | null
  /** Inline images/docs for this turn (host already validated size). */
  images?: TurnImageAttachment[]
  /**
   * Permission mode for this turn (Claude SDK permissionMode / desktop parity).
   * e.g. default | acceptEdits | bypassPermissions | plan | dontAsk | auto
   */
  permissionMode?: string | null
  /**
   * Sandbox / filesystem policy for this turn (Codex sandboxMode / Claude
   * Agent SDK `sandbox`: `off` | `on` | `auto`).
   */
  sandboxMode?: string | null
  /** Extra readable directories (Claude additionalDirectories). */
  additionalDirectories?: string[]
  /**
   * Host text appended to the harness's system prompt for this session (a
   * collaboration child's parent, `session.create` systemPromptAppend). Fixed
   * for a session; a runner that holds a live process restarts it on a change.
   */
  systemPromptAppend?: string
  /**
   * The session's sync zone directory (`<syncRoot>/<sessionId>`), exposed to
   * the harness process as `SUPERONE_SESSION_DIR`. Its `agent/` subdirectory
   * is the one place a remote agent can write deliverables the desktop and the
   * phone will open; the write grant is carried in `additionalDirectories`.
   */
  sessionDir?: string
  /**
   * Explicit skill allow-list for Claude SDK `skills` option (desktop parity when
   * the user has disabled skills). When omitted, SDK discovers via settingSources.
   */
  enabledSkills?: string[]
  /**
   * Skills to exclude. Node may compute enabledSkills from discovery − disabled
   * when enabledSkills is not provided.
   */
  disabledSkills?: string[]
  /** Node provider credential id for this turn (API key source). */
  apiProviderId?: string | null
  /**
   * Codex turn kind (run|steer|review|compact). Omitted = run.
   * steer injects into an in-flight app-server turn on a long-lived connection.
   */
  turnKind?: 'run' | 'steer' | 'review' | 'compact' | null
  /**
   * Who wrote the text: absent or `user` for the user's own (composer, phone,
   * automation); `collaboration` for a peer's task, `task-notification` for a
   * host wake. Claude stamps only the user's own as human-typed.
   */
  source?: ChatMessageSource
  /**
   * Claude Ultracode (SDK `settings.ultracode`) from this turn on; omitted keeps
   * what the live harness process already runs with.
   */
  ultracode?: boolean
  claudeFastMode?: boolean
  /** Genuine Codex provider identities for new delegated turns; never local message IDs. */
  parentTurnId?: string
  rootTurnId?: string
  /** Codex collaboration mode (string mode name or app-server object). */
  collaborationMode?: string | Record<string, unknown> | null
  /** Codex review/start target payload. */
  reviewTarget?: unknown
  /**
   * The input was handed to the harness: call it immediately before the call
   * that submits the input (prompt RPC, SDK stream push), so a failure whose
   * outcome is uncertain — a lost response, a throw after the request may
   * have gone out — counts as delivered. A throw before this call means the
   * harness never saw the input, and the message stays retryable under its
   * id; after it, a resend is held as a duplicate. Lifecycle events a runner
   * emits on its own (`message_start`, status, provider ids) are not delivery.
   */
  onInputAccepted?: () => void
  /** Recheck admission immediately before handing input to the SDK. */
  beforeInput?: () => void
  /** Explicit queue promotion; Claude accepts both priorities, Codex only now. */
  steerPriority?: 'now' | 'next'
  onDelta: (text: string) => void
  onEvent?: (event: SessionTurnEvent) => void
  /** Lossless harness-native AgentEvent stream. */
  onAgentEvent?: (event: AgentEvent) => void
  /** Harness output produced after this user turn has settled. */
  onAmbientEvent?: (event: AgentEvent) => void
  onPermission?: (interaction: PendingInteraction) => Promise<PermissionDecision>
  /** Provider-requested decisions always reach the controller; persistence is owned by the provider. */
  onPermissionResponse?: ProviderPermissionHandler
  /** Form input always waits for the controller, including full-access sessions. */
  onElicitation?: (interaction: PendingInteraction, signal?: AbortSignal) => Promise<ElicitationDecision>
  /** Optional user-question waiter (lease-gated via SessionRuntime.respondQuestion). */
  onQuestion?: (interaction: PendingInteraction) => Promise<QuestionAnswers>
  /** Optional plan-approval waiter (lease-gated via SessionRuntime.respondPlan). */
  onPlan?: (interaction: PendingInteraction) => Promise<PlanDecisionResult>
  /**
   * Prompts raised after this user turn has settled (a harness that wakes
   * itself, e.g. on a background task notification). Same waiters and mode
   * policy as this turn's; interrupt and close settle them.
   */
  ambientInteractions?: AmbientInteractionHost
  signal: AbortSignal
}) => Promise<{
  finalText: string
  providerResume?: string | null
  /** Steer / mid-turn inject: do not append an assistant transcript block. */
  skipAssistantTranscript?: boolean
  /**
   * A steer cut the live reply in two. Place these rows and do not also write
   * one `assistantMessage`: the catalog folds a later assistant into that id.
   */
  assistantSegments?: Array<{ id: string; text: string; beforeUserId?: string }>
}>) & {
  /** Native controls on an existing runtime; reads never cold-start a harness. */
  callOperation?: (session: NodeSessionRecord, method: string, input: Record<string, unknown>, host: HarnessOperationHost) => Promise<unknown>
  servedOperations?: ReadonlySet<string>
  steer?: (session: NodeSessionRecord, input: HarnessSteerInput, delivery: HarnessSteerDelivery) => Promise<void>
  interruptSession?: (sessionId: string) => void | Promise<void>
  /** Tear down long-lived harness state for one SuperOne session id. */
  getMcpAppsProvider?: (session: NodeSessionRecord, binding: McpAppsBinding, origin: McpAppOrigin,
    host?: { onPermissionResponse?: ProviderPermissionHandler; onElicitation: (interaction: PendingInteraction, signal: AbortSignal) => Promise<ElicitationDecision> }) => Promise<McpAppsProvider>
  disposeSession?: (sessionId: string) => void | Promise<void>
  /**
   * One op on the live runtime's mod surface (Claude Code mods). Never starts a
   * runtime; rejects `mod-ui-unavailable` when none draws mods.
   */
  modUi?: <O extends ModUiOp>(session: NodeSessionRecord, op: O, request: ModUiRequest<O>) => Promise<ModUiResult<O>>
  /** Whether a `mod_host_request` the session raised still waits for its client. */
  isModHostRequestPending?: (sessionId: string, requestId: string) => boolean
  /** Reloads plugins in every live process after a plugin change on disk. */
  reloadPlugins?: () => Promise<void>
  /** Tear down all long-lived harness state (runtime stop). */
  disposeAll?: () => void | Promise<void>
  /** Snapshot long-lived harness state for the host's idle runtime reaper. */
  listActiveRuntimes?: () => ActiveHarnessRuntime[]
  /**
   * The session's live Codex app-server, for a voice call placed on this node.
   * Absent when the runner has no Codex process.
   */
  codexVoice?: {
    open(session: NodeSessionRecord, host?: { onPermissionResponse?: ProviderPermissionHandler }): Promise<CodexVoiceConnection>
  }
}

/** A live Codex app-server the node voice host can drive without owning the process. */
export interface CodexVoiceConnection {
  threadId: string
  request(method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>>
  subscribe(listener: (notification: { method: string; params: Record<string, unknown> }) => void): () => void
  setVoiceActive(active: boolean): void
}

/** Interaction waiters outside a user turn; `signal` withdraws the prompt. */
export interface AmbientInteractionHost {
  onPermission(interaction: PendingInteraction, signal: AbortSignal): Promise<PermissionDecision>
  onQuestion(interaction: PendingInteraction, signal: AbortSignal): Promise<QuestionAnswers>
  onPlan(interaction: PendingInteraction, signal: AbortSignal): Promise<PlanDecisionResult>
  onElicitation(interaction: PendingInteraction, signal: AbortSignal): Promise<ElicitationDecision>
}

export interface HarnessOperationHost {
  messages?: import('@superone/shared/agent-types').ChatMessage[]
  assertControl(): void
  onEvent(event: AgentEvent): void
  /** Persist a replacement provider session id (Codex thread/fork fallback). */
  onProviderResume?: (resume: string) => void
  onQuestion(interaction: PendingInteraction, signal: AbortSignal): Promise<QuestionAnswers>
  onPermission(interaction: PendingInteraction, signal: AbortSignal): Promise<PermissionDecision>
}
export interface HarnessSteerInput {
  text: string
  clientMessageId: string
  model?: string | null
  effort?: string | null
  agent?: string | null
  images?: TurnImageAttachment[]
}
export interface HarnessSteerDelivery {
  assertControl(): void
  onInputAccepted(): void
  onConsumed(): void
}

export type { SessionTurnEvent }
