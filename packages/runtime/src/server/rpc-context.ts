import type { RoutedTerminalSubject } from '../terminal/routed'
import type {
  ClaimHostActionResult,
  EnvironmentAggregateType,
  EnvironmentCapabilities,
  EnvironmentEventEnvelope,
  HostActionsPollResult,
  NodeAgentSettings,
  NodeHarnessId,
  ProjectSnapshot,
  RespondHostActionResult,
  RpcErrorCode,
  SessionLoadResult,
  SessionControlHolder,
  SessionMessagesListResult,
  WorkspaceEntry,
} from '@superone/shared/environment'
import type { TopicKind } from '@superone/shared/environment/topics'
import type { GitMentionRefKind } from '@superone/shared/git-mention-query'
import type { ModUiOp, ModUiRequest } from '@superone/shared/mod-ui'
import type { ProjectExtraDirsPatch } from '@superone/shared/project-extra-dirs'
import type { ConsumerBinding, ConsumerId, Platform } from '@superone/shared/platform-registry'
import type {
  EnableHarnessInput,
  HarnessManager,
  ProbeHarnessResult,
  RuntimeReadyResult,
} from '../harness/index'
import type { ControlLeaseService } from '../lease/index'
import type { SandboxPathReady } from '../sandbox/index'
import type {
  NodeSessionRecord,
  NodeSessionSettings,
  SessionProviderStore,
  SessionRuntime,
} from '../session/index'
import type { CleanupConfirmOutcome, SessionCleanupConfirmInput, SessionConfigConfirmInput } from '../session/types'
import type { HarnessInstallationStatus, SessionDetailMessage, SessionStreamMessage, TerminalStreamMessage, DraftStreamMessage, MiniAppHostsStreamMessage, MiniAppEventStreamMessage, ClientStreamMessage, TopicNoticeMessage, TopicNoticeFrame } from '@superone/shared/environment'
import type { TopicRef, TopicVersionCursor } from '@superone/shared/environment/topics'
import type { SessionHistoryIndex } from '@superone/shared/session-history-index'
import type { AgentEvent, ChatMessage, TerminalEvent, TerminalListItem, QuestionAnnotations, SessionForkRequest, SessionForkResult } from '@superone/shared/agent-types'
import type { TerminalToolHost } from '../terminal/agent-terminal'
import type { ConnectionDelivery } from '../stream/delivery/connection-delivery'
import type { DeliveryPolicy } from '../stream/delivery-policy'
import type { DraftsPort } from './rpc-drafts'
import type { ArtifactZoneService } from '../workspace/artifact-zone'
import type { McpAppsPort } from './rpc-mcp-apps'
import type { MiniAppsPort } from './rpc-miniapps-port'
import type { AuthenticatedClient } from './auth-service'
import type { EventStreamFlow, EventStreamHandle } from './event-stream'
import type { NodeIdentity } from './identity'
import type { AntigravityUsageLaunch, ClaudeUsageAccount, CodexUsageAccount, UsageLog } from '../usage/index'
import type { SessionCreateSelections } from '@superone/shared/environment/session-create'
import type { TranscriptAccess } from '../stream/delivery/transcript-access'

export type { TranscriptAccess } from '../stream/delivery/transcript-access'

/** One consistent transcript window: rows, derived state, and cursor from a single turn. */
export interface TranscriptWindowView {
  transcript: TranscriptAccess
  state: Record<string, unknown>
  restore?: SessionLoadResult['restore']
  cursor: SessionLoadResult['cursor']
}

/** Host-owned project catalog (CLI: ProjectRegistry). */
export interface ProjectsPort {
  list(): ProjectSnapshot[]
  get(projectId: string): ProjectSnapshot | null
  open(path: string, name?: string): ProjectSnapshot
  update(
    input: ProjectExtraDirsPatch & {
      projectId?: string
      path?: string
      name?: string
    },
  ): ProjectSnapshot | null
  remove(input: { projectId?: string; path?: string }): ProjectSnapshot | null
}

/** Host-owned PTY terminals (CLI: NodeTerminalManager). */
export interface TerminalsPort {
  /** Every terminal the host holds, for `terminal.list`. */
  list(): TerminalListItem[]
  create(opts: {
    cwd: string
    projectPath?: string
    bashScript?: string
    title?: string
    cols?: number
    rows?: number
  }): { terminalId: string; cwd: string; title: string; cols: number; rows: number }
  /** Snapshot plus the output sequence it covers. */
  attach(terminalId: string, clientSessionId?: string): unknown | Promise<unknown>
  readAfter(terminalId: string, afterSequence: string): unknown | Promise<unknown>
  write(terminalId: string, data: string): void
  resize(terminalId: string, cols: number, rows: number): void
  kill(terminalId: string): void
  /**
   * Every terminal event of the host, for streams that follow terminal topics.
   * Hosts without it serve terminals by `terminal.read` polling only.
   */
  onEvent?(listener: (event: TerminalEvent) => void): () => void
  /** Tailor control hints to the authenticated reader, without changing terminal output. */
  eventForClient?(event: TerminalEvent, clientSessionId: string): TerminalEvent
  /** The agent `terminal_*` tools over these PTYs, for `terminal.tool`; hosts without it do not serve that method. */
  toolHost?(): TerminalToolHost
}

/** Host-owned workspace filesystem (CLI: WorkspaceFsService). */
export interface WorkspaceFsPort {
  /** Scope file operations to an already-validated checkout, without catalog writes. */
  atRoot?(projectId: string, root: string): WorkspaceFsPort
  listDir(projectId: string, relativePath: string): WorkspaceEntry[]
  readFile(
    projectId: string,
    relativePath: string,
    opts?: { offset?: number; limit?: number; ifNoneMatch?: string[] },
  ): unknown
  writeFile(
    projectId: string,
    relativePath: string,
    content: string | Buffer,
    expectedHash?: string,
  ): unknown
  listFiles(
    projectId: string,
    opts?: { relativePath?: string; maxDepth?: number; maxFiles?: number },
  ): unknown
  listSkillsAndCommands(projectId: string): unknown
  search(projectId: string, query: string, relativePath?: string): unknown
  rename(projectId: string, relativePath: string, newName: string): unknown
  move(projectId: string, fromRel: string, destDir: string): unknown
  mkdir(projectId: string, relativePath: string): unknown
  delete(projectId: string, relativePath: string): unknown
}

/** Host-owned git/worktree ops (CLI: WorkspaceGitService). */
export interface WorkspaceGitPort {
  /**
   * The `git.*` methods a partial port serves; the rest answer unsupported.
   * Absent: the whole family.
   */
  readonly servedMethods?: ReadonlySet<string>
  status(projectId: string): Promise<unknown>
  /** `divergence`: also the tracked ref and the unpushed commit count (`GitStatusOptions`). */
  statusAt(projectId: string, absolutePath?: string | null, opts?: { divergence?: boolean; stats?: boolean }): Promise<unknown>
  resolveHeadTarget?(projectId: string, absolutePath?: string | null): Promise<{ dir: string; file: string } | null>
  diff(projectId: string, opts?: { staged?: boolean; path?: string; cwd?: string }): Promise<unknown>
  branches(projectId: string, absolutePath?: string | null): Promise<unknown>
  switchBranch(
    projectId: string,
    branch: string,
    opts?: { create?: boolean; absolutePath?: string | null },
  ): Promise<unknown>
  /** `git init` at the project root. Already a repository: no-op. */
  init(projectId: string): Promise<unknown>
  worktrees(projectId: string): Promise<unknown>
  worktreeInfo(projectId: string): Promise<unknown>
  checkedOutBranches(projectId: string): Promise<string[]>
  activateWorktree(
    projectId: string,
    input: {
      baseBranch: string
      mode: 'attach' | 'detach' | 'branch'
      branchName?: string
      carryLocalChanges?: boolean
      ifExists?: 'fail' | 'recreate-clean'
      /** Called inside the repo lock. */
      isOccupied?: (path: string) => boolean
    },
  ): Promise<{ path: string }>
  /**
   * Remove a collaboration checkout and its branch. Absent on a partial git
   * port: the dispatcher answers `git.worktreeRollback` as unsupported.
   */
  rollbackWorktree?(
    projectId: string,
    input: { path: string; branchName?: string; isOccupied: (path: string) => boolean },
  ): Promise<void>
  removeWorktree(projectId: string, worktreePath: string): Promise<void>
  /** Update the project's remote-tracking refs of `remote` (and its `HEAD`). */
  fetch(projectId: string, remote: string): Promise<void>
  assignBranch(projectId: string, worktreePath: string, rawName: string): Promise<unknown>
  handoffToMain(projectId: string, worktreePath: string): Promise<unknown>
  handoffPreview(projectId: string, worktreePath: string): Promise<unknown>
  exportBundle(
    projectId: string,
    input: { absolutePath?: string | null; branch?: string; haves: string[]; includeWorkingTree: boolean },
  ): Promise<unknown>
  branchTips(projectId: string): Promise<unknown>
  remotes(projectId: string): Promise<unknown>
  remoteBranches(projectId: string, remote: string): Promise<unknown>
  bundleHaves(projectId: string): Promise<unknown>
  revList(projectId: string, branch: string, skip: number, maxCount: number): Promise<unknown>
  presentCommits(projectId: string, commits: string[]): Promise<unknown>
  branchRelations(projectId: string, items: Array<{ localName: string; head: string }>): Promise<unknown>
  uploadBundle(projectId: string, input: { uploadId: string; offset: number; chunk: string }): unknown
  applyIncomingBranch(projectId: string, input: {
    upload?: { uploadId: string; size: number } | null
    localName: string
    head: string
    snapshot: string | null
    onDiverged?: 'stop' | 'overwrite'
    createOnly?: boolean
    upstream?: { remote: string; ref: string }
  }): Promise<unknown>
  mentionRefs(
    projectId: string,
    kind: GitMentionRefKind,
    query: string,
    absolutePath?: string | null,
  ): Promise<unknown>
  mentionCapabilities(projectId: string, absolutePath?: string | null): Promise<unknown>
  refStates(
    projectId: string,
    repoIdentity: string | null | undefined,
    refs: ReadonlyArray<{ kind: 'issue' | 'pr'; number: string }>,
    absolutePath?: string | null,
  ): Promise<unknown>
  isAllowedSessionCwd(projectId: string, cwd: string | null | undefined): Promise<boolean>
}

/** Recursive directory watch (CLI: WorkspaceWatchService). */
export interface WorkspaceWatchPort {
  subscribe(
    projectId: string,
    relativePath: string,
    onEvent: (ev: { path: string; type: string }) => void,
    ownerClientId?: string,
  ): { watchId: string; cancel: () => void }
  cancelForClient?(clientSessionId: string): void
}

/** File tail watch (CLI: WorkspaceTailWatchService). */
export interface WorkspaceTailWatchPort {
  start(
    projectId: string,
    relativePath: string,
    opts?: { offset?: number; ownerClientId?: string; absolutePath?: string },
  ): unknown
  poll(watchId: string, ownerClientId?: string): unknown
  stop(watchId: string, ownerClientId?: string): unknown
  isLive(watchId: string, ownerClientId?: string): boolean
  cancelForClient?(clientSessionId: string): void
}

/** Collaboration mailbox (CLI: CollaborationService). */
export interface CollaborationPort {
  /**
   * The `collaboration.*` methods a partial port serves; the rest answer
   * unsupported. Absent: the whole family.
   */
  readonly servedMethods?: ReadonlySet<string>
  /** `force` skips the node's short collaboration record and its catalog cache. */
  discoverProfiles?(force?: boolean): Promise<unknown>
  listProfiles(): unknown
  request(input: {
    parentSessionId: string
    launches: Array<{
      launchId?: string
      agentId: string
      name: string
      role: string
      config?: Record<string, unknown>
    }>
    requireUserConfirm?: boolean
  }): Promise<unknown>
  start(input: {
    callerSessionId: string
    launchId: string
    task?: string
    formAnswers?: Record<string, unknown>
    controllerClientSessionId?: string | null
  }): Promise<unknown>
  send(input: { sessionId: string; to?: string; content: string; clientMessageId?: string; urgent?: boolean }): unknown
  retrieve(input: { sessionId: string; from?: string[]; max?: number }): unknown
  /**
   * `collaboration.linkExternalPeer`: `peerSessionId` on the calling controller
   * linked `sessionId`, whose mailbox tools then run there as Host Actions.
   */
  linkExternalPeer?(input: { sessionId: string; peerSessionId: string; grantId: string }): unknown
  /** Throws when the session cannot be continued in a new one now (session.create `continuesFrom`). */
  assertContinuable?(from: string): void
  /** Hand `from`'s collaboration channels to `to`, created to continue it. */
  continueSession?(from: string, to: string): void
  /** The person took a continued session back, so its successor's first reply must not settle it. */
  releasePredecessorSettle?(sessionId: string): void
  /**
   * `bot.setPaused`: the desktop a bot lives on paused or resumed it. Served
   * by a node that runs bots' sessions (capability `botPause`).
   */
  setBotPaused?(input: { botId: string; paused: boolean }): Promise<{ stoppedWorkSessions: number }>
}

/** Durable + in-process idempotency (CLI: IdempotencyService). */
export interface IdempotencyPort {
  payloadHash(payload: unknown): string
  runExclusive<T>(
    clientIdentity: string,
    operation: string,
    idempotencyKey: string,
    payloadHash: string,
    execute: () => Promise<T>,
    options?: {
      durable?: boolean
      isReceiptLive?: (receipt: T) => boolean
    },
  ): Promise<T>
  /** Drop a receipt so the next call with this key runs again. */
  delete?(clientIdentity: string, operation: string, idempotencyKey: string): void
}

/** Node-local AI provider credentials (CLI: ProviderStore). */
export interface ProvidersPort {
  /** The `provider.*` methods a partial port serves; the rest answer unsupported. Absent: the whole family. */
  readonly servedMethods?: ReadonlySet<string>
  listCredentials(): unknown
  getCredentialDecrypted(id: string): unknown
  createCredential(input: unknown): unknown
  updateCredential(id: string, patch: unknown): unknown
  deleteCredential(id: string): boolean
  listBindings(): ConsumerBinding[]
  setBinding(binding: ConsumerBinding): void
  clearBinding(consumer: ConsumerId): void
  listCustomPlatforms(): Platform[]
  upsertCustomPlatform(def: Platform): Platform
  deleteCustomPlatform(id: string): boolean
  exportBundle(): unknown
  importBundle(bundle: unknown, opts?: { replaceAll?: boolean }): unknown
}

/** Control leases on sessions and terminals (runtime ControlLeaseService). */
export type ControlLeasePort = Pick<ControlLeaseService, 'acquire' | 'renew' | 'release' | 'revoke' | 'assertValid'>

/**
 * Session sync zone (`docs/architecture/session-sync-zone.md`), served as
 * `artifact.*`: `syncRoot` is reported as `descriptor.syncRoot`, `resolve`
 * throws for a path that escapes the session's zone, `delete` without a path
 * drops the whole session directory.
 */
export type ArtifactZonePort = Pick<ArtifactZoneService, 'syncRoot' | 'resolve' | 'stat' | 'list' | 'get' | 'put' | 'delete'>

type SessionRuntimeInput<K extends keyof SessionRuntime> = SessionRuntime[K] extends (
  input: infer I,
  ...rest: never[]
) => unknown
  ? I
  : never

export interface SessionSidebarQuery {
  kind: 'pinned' | 'settled'
  projectPath?: string
  limit: number
  offset: number
}

/**
 * The `session.*` RPC family as a host port. The node runtime satisfies it with
 * {@link SessionRuntime}; a desktop host adapts its own session manager. Every
 * call that drives or answers a session checks the caller's control lease
 * itself (`leaseId`/`generation` + `client`) and throws `{ code }` errors that
 * the dispatcher maps to RPC errors.
 */
export interface SessionHostPort {
  /** Unrestricted sidebar pages. Narrow grants must filter before the page cut. */
  listSidebarPage?(input: SessionSidebarQuery): { rows: NodeSessionRecord[]; total: number }
  /** Optional session operations, omitted by hosts that cannot implement them. */
  readonly servedOperations?: ReadonlySet<string>
  callListOperation?(method: string, input: Record<string, unknown>, clientSessionId: string): unknown | Promise<unknown>
  callOperation?(sessionId: string, method: string, input: Record<string, unknown>, assertControl?: () => void): unknown | Promise<unknown>
  create(input: SessionRuntimeInput<'create'>): NodeSessionRecord
  /** Desktop-native creation, including worktree and promoted-draft choices. */
  /**
   * `continuesFrom`: the new session continues that one and takes over its
   * collaboration channels (docs/features/session-continuation.md).
   */
  createOnHost?(input: SessionRuntimeInput<'create'> & SessionCreateSelections & { continuesFrom?: string }, options: { settings: NodeSessionSettings; assertCreate(): void }): Promise<NodeSessionRecord>
  get(sessionId: string, options?: { includeTranscript?: boolean }): NodeSessionRecord | null
  /**
   * Newest first; `limit`/`offset` paginate after sorting. No projectId spans
   * every project. `rootsOnly` pages parents and reports `childCount`.
   * `parentSessionId` pages that parent's spawn children.
   */
  list(projectId?: string, options?: { limit?: number; offset?: number; rootsOnly?: boolean; parentSessionId?: string }): NodeSessionRecord[]
  setCwd(sessionId: string, cwd: string | null): NodeSessionRecord | Promise<NodeSessionRecord>
  patchSettings(sessionId: string, patch: NodeSessionSettings): NodeSessionRecord | Promise<NodeSessionRecord>
  /** Reject unsupported selections before create writes a session or starts a harness. */
  validateSettings?(patch: NodeSessionSettings, harnessId?: string): void
  fork(input: SessionRuntimeInput<'fork'>): NodeSessionRecord
  /** A host's native transcript/worktree fork, when its own harness owns that operation. */
  forkOnHost?(input: SessionForkRequest & { client: { clientSessionId: string }; leaseId: string; generation: string }): Promise<SessionForkResult & { session?: NodeSessionRecord }>
  rename(sessionId: string, title: string, source?: 'user' | 'agent'): NodeSessionRecord
  setTags(sessionId: string, tags: string[]): NodeSessionRecord
  setUiFlags(sessionId: string, flags: { isPinned?: boolean; isHidden?: boolean; isSettled?: boolean }): NodeSessionRecord | Promise<NodeSessionRecord>
  /** Publish a harness-shaped event on the session (a durable system row via `user_message_appended`). */
  publishHarnessEvent?(sessionId: string, event: AgentEvent): void
  /** Live rows including hidden and settled sessions. Omitted by hosts that page through list(). */
  archiveEntries?(): Iterable<Readonly<NodeSessionRecord>>
  /** Projected transcript count; avoids materializing cold messages for metadata. */
  messageCount?(sessionId: string): number
  /** Opens the session_cleanup delete card. Omitted by the desktop session host. */
  requestCleanupConfirm?(input: SessionCleanupConfirmInput): Promise<CleanupConfirmOutcome>
  requestConfigConfirm?(input: SessionConfigConfirmInput): Promise<CleanupConfirmOutcome>
  /** Opens the confirm card of a `session_collab_request` the session forwarded to its controller. */
  requestHostActionAgentsConfirm?(input: {
    sessionId: string
    actionId: string
    callerClientSessionId: string
    launches: unknown[]
    profiles: unknown[]
  }): Promise<{ action: 'accept' | 'decline' | 'cancel'; content?: Record<string, unknown> }>
  close(sessionId: string): void | Promise<void>
  remove(sessionId: string): NodeSessionRecord | null | Promise<NodeSessionRecord | null>

  send(input: SessionRuntimeInput<'send'>): Promise<unknown>
  /** Resolves after the captured execution and cancellation cleanup have settled. */
  interrupt(sessionId: string, client: { clientSessionId: string }, leaseId: string, generation: string): void | Promise<void>
  respondPermission(input: SessionRuntimeInput<'respondPermission'> & { reason?: string; selectedSuggestions?: number[] }): void
  respondQuestion(input: SessionRuntimeInput<'respondQuestion'> & { dismiss?: boolean; annotations?: QuestionAnnotations }): void
  respondPlan(input: SessionRuntimeInput<'respondPlan'>): void | Promise<void>
  modUi(input: {
    sessionId: string
    op: ModUiOp
    request: ModUiRequest
    client: { clientSessionId: string }
    leaseId?: string
    generation?: string
  }): Promise<unknown>

  /** Durable event cursor (decimal string) for `session.snapshot`. */
  snapshotSequence(): string
  /** Durable events strictly after `afterSequence`, as `reader` sees them. */
  listEventsAfter(afterSequence: string, reader?: { clientSessionId: string }): EnvironmentEventEnvelope[]
  /** The session log's process epoch; streaming events and their versions do not outlive it. */
  streamEpoch(): string
  /** A session's streaming events above `version`, or null when some are gone. */
  streamingAfter(sessionId: string, version: number): EnvironmentEventEnvelope[] | null
  /** Every streaming event held now, oldest first. */
  streamingEvents(): EnvironmentEventEnvelope[]
  /** Each committed event, durable or streaming, for `session.subscribe` streams. */
  onEventsAppended(listener: (envelope: EnvironmentEventEnvelope) => void): () => void
  /** A live event as `reader` sees it (mod events are per reader). */
  viewEvent(envelope: EnvironmentEventEnvelope, reader: { clientSessionId: string }): EnvironmentEventEnvelope
  listMessages(input: SessionRuntimeInput<'listMessages'>): SessionMessagesListResult
  /** `session.load`: reduced state and a page of messages at the session's current version. */
  load(input: SessionRuntimeInput<'load'>): SessionLoadResult | Promise<SessionLoadResult>
  /**
   * Bounded `session.transcriptWindow` read. `read` runs synchronously after
   * preparation, in the same turn as the row, state, and cursor reads, and must not await.
   */
  readTranscriptWindow?<T>(input: {
    sessionId: string
    includeState: boolean
    read: (view: TranscriptWindowView) => T
  }): Promise<T>
  /** The session's whole reduced transcript now, for summaries and expanded detail. */
  messages(sessionId: string): readonly ChatMessage[]
  /** Canonical voice backing rows may lie outside the persisted chat spine. */
  detailMessages?(sessionId: string): readonly ChatMessage[]
  /** One row to expand, read by id when the host can do so without the whole transcript. */
  detailMessage?(sessionId: string, messageId: string): ChatMessage | null
  /** A cheaper navigation index than the shared one built from `messages` (the desktop reads SQLite outlines). */
  historyIndex?(sessionId: string): SessionHistoryIndex | Promise<SessionHistoryIndex>

  /**
   * Gate a lease about to be acquired on a session: refuse it while the host has
   * taken the session back, unless the client explicitly `reclaim`s it. Runs
   * before the grant, so a refused client takes no lease over; returns what to
   * commit once the lease is granted. `delegate` is the phone a controller
   * acquires for, if any. Hosts without takeback omit it.
   */
  admitControl?(sessionId: string, controllerClientSessionId: string, opts: { reclaim: boolean; delegate?: string }): (() => void) | void
  /**
   * Who drives a session now, as `readerClientSessionId` sees it: null when
   * nobody does or the reader does. Hosts whose records already carry
   * `controlHolder` omit it.
   */
  controlHolderFor?(sessionId: string, readerClientSessionId: string): SessionControlHolder | null
  /** Re-point Host Action ownership after a new client acquires the session's lease. */
  rebindHostActionController(sessionId: string, controllerClientSessionId: string): unknown
  pollHostActions(input: SessionRuntimeInput<'pollHostActions'>): Promise<HostActionsPollResult>
  claimHostAction(input: SessionRuntimeInput<'claimHostAction'>): ClaimHostActionResult
  renewHostActionClaim(input: SessionRuntimeInput<'renewHostActionClaim'>): unknown
  respondHostAction(input: SessionRuntimeInput<'respondHostAction'>): RespondHostActionResult
  notifyArtifactsCompleted(input: SessionRuntimeInput<'notifyArtifactsCompleted'>): Promise<unknown>
  /** Provider confirmation: a session interaction the controller answers. */
  raiseHostActionConfirmation?(input: {
    actionId: string
    callerClientSessionId: string
    question: string
    /** The member's routed terminal command, decided like this host's own. */
    terminal?: RoutedTerminalSubject
  }): Promise<{ approved: boolean }>
}

/**
 * Host-specific harness / catalog hooks: binary-override probes,
 * enable/disable, provider-side fork (CLI) and the host's PATH readiness.
 */
export interface RpcHostHooks {
  isCodexBinaryOverrideRunnable(): boolean
  isClaudeBinaryOverrideRunnable(): boolean
  resolveReleaseVersion(): string
  /** Display, Xcode, adb, and configured speech models. Omitted probes claim none of those. */
  hostProbes?(): import('@superone/shared/environment/capability-registry').HostProbes
  /** Capability ids this provider has switched off for everyone. */
  disabledCapabilities?(): readonly string[]
  /** Experimental device mesh. Off unless the host opts in. */
  experimentalMeshEnabled?(): boolean
  /** Transcribe audio for `speech.transcribe`. Absent means no speech model. */
  transcribe?(audio: Uint8Array): Promise<string> | string
  /**
   * Take an `invocation.wake` for a session host. Called only after the
   * caller's grant for that capability is checked. `connect`: open a
   * connection to the host and run the consumer there; false when the host
   * says one is connected. `named`: the caller is another member (`via`)
   * that sent the call on, and asks for one action of that host.
   */
  connectInvocation?(input: {
    capability: string
    host: string
    connect: boolean
    named?: { actionId: string; via: string; reported: readonly string[] }
  }): Promise<void> | void
  /**
   * A member (`via`) takes back what it asked for with `invocation.wake`
   * and no run has claimed: for the session host or a member on the way
   * named by `through`, or everything when it names itself. Returns how
   * many requests went.
   */
  cancelInvocations?(input: { via: string; through: string; route: readonly string[] }): Promise<number> | number
  listHarnessModels(
    store: ProvidersPort,
    harness: string,
    apiProviderId?: string | null,
    options?: { experimentalClaudeOpenAiChatEnabled?: boolean },
  ): unknown
  /**
   * Live catalog when the provider store has no models of its own.
   * A non-empty array replaces {@link listHarnessModels}. An empty array means
   * the probe failed and the caller keeps the stale fallback. `null` means
   * this harness is not probed here. Hosts that serve their own catalog omit it.
   */
  listLiveHarnessModels?(input: {
    store: ProvidersPort
    harness: string
    apiProviderId: string | null
    harnesses?: HarnessManager
    options?: { experimentalClaudeOpenAiChatEnabled?: boolean }
    /** Skip the node's catalog cache and probe again. */
    force?: boolean
  }): Promise<unknown[] | null>
  probeHarnessReadiness(
    harnesses: HarnessManager,
    id: NodeHarnessId,
    providers?: ProvidersPort | null,
  ): ProbeHarnessResult
  assertSessionHarnessRuntimeReady(
    sessionHarnessId: string,
    harnesses: HarnessManager,
  ): RuntimeReadyResult
  enableHarness(
    harnesses: HarnessManager,
    input: EnableHarnessInput,
    providers?: ProvidersPort | null,
  ): Promise<HarnessInstallationStatus>
  disableHarness(harnesses: HarnessManager, id: NodeHarnessId): HarnessInstallationStatus
  /** The host's PATH is final; `sandbox.probe` / `environment.systemInfo` wait for it before caching a lookup. */
  pathReady?: SandboxPathReady
  /**
   * Fork the provider-side conversation (Claude transcript / Codex thread) for
   * the dispatcher's `session.fork`. Returns the new resume token, or null when
   * there is none. A host whose session port serves `edits.fork` omits it.
   */
  forkHarnessResume?(input: {
    source: NodeSessionRecord
    targetCwd: string
    forkFromMessageId?: string
    nativeForkAnchor?: string
    assertControl?: () => void
    resolveProjectPath: (projectId: string) => string | null
    harnesses?: HarnessManager
    providers?: ProvidersPort
    nodeHome: string
  }): Promise<string | null>
}

export interface SubscriptionUsagePort {
  /** SuperOne-managed Claude accounts, read instead of the CLI's default login. */
  claudeAccounts?: () => Promise<readonly ClaudeUsageAccount[]>
  /** SuperOne-managed Codex accounts, read instead of the CLI's default login. */
  codexAccounts?: () => Promise<readonly CodexUsageAccount[]>
  /** How to run this machine's Antigravity CLI; a host without it lists no Antigravity row. */
  antigravity?: () => Promise<AntigravityUsageLaunch | null>
  log?: UsageLog
}

export interface RpcResult {
  result?: unknown
  error?: { code: RpcErrorCode; message: string; details?: Record<string, unknown> }
}

/**
 * Methods a host serves beyond the shared families (CLI: archive, MCP Apps,
 * resources, automations, drafts, artifacts, Codex admin, …). Runs before the
 * shared families; returns null for a method it does not own.
 */
export type RpcExtensionDispatch = (
  method: string,
  payload: unknown,
  ctx: RpcContext,
) => RpcResult | null | Promise<RpcResult | null>

/**
 * Capability flags that are host policy. What the host serves is its
 * `methods`, derived from its ports and extensions, so the descriptor never
 * advertises a method the host cannot serve.
 */
export type HostCapabilityFlags = Pick<EnvironmentCapabilities, 'coldSessionResume' | 'turnReattach' | 'hostActionV1' | 'loopbackTunnelV1' | 'loopbackH2ProxyV1' | 'passedOnGrantsV1' | 'botRoomTools' | 'botPause' | 'botExplicitHome'>

/**
 * Context of one node RPC. Each port family is optional: a host serves the
 * families whose ports it provides, and the dispatcher answers the rest with
 * an explicit unsupported-method error.
 */
export interface RpcContext {
  client: AuthenticatedClient
  /**
   * The caller shares this host's filesystem (the desktop's own window), so a
   * path it names is already here: an attachment original need not come through
   * the sync zone.
   */
  sameHost?: boolean
  identity: NodeIdentity
  idempotency: IdempotencyPort
  leases: ControlLeasePort
  /**
   * Absolute path to the host's agent settings config.json.
   * Required for settings.get/patch and session default fallbacks.
   */
  settingsConfigPath: string
  /**
   * The agent settings of a host that keeps them outside `settingsConfigPath`
   * (the desktop's own app settings), as `settings.get` and `git.clone` read
   * them. Such a host applies its defaults to sessions itself.
   */
  agentSettings?: () => NodeAgentSettings
  hooks: RpcHostHooks
  capabilities: HostCapabilityFlags
  startedAt: number

  projects?: ProjectsPort
  terminals?: TerminalsPort
  /**
   * Workspace notices whose host already owns a snapshot and versioned change log.
   * Absent `covers` means the publisher replaces the draft stream too (the desktop).
   * A host that lists only `sessionList` keeps composer drafts on the draft stream.
   */
  topicNotices?: {
    covers?: readonly TopicKind[]
    open(input: {
      topics: TopicRef[]
      policy?: DeliveryPolicy
      cursors: Record<string, TopicVersionCursor>
      snapshot(topic: TopicRef): unknown
      push(frame: TopicNoticeFrame): void
    }): EventStreamHandle
  }
  workspaceFs?: WorkspaceFsPort
  workspaceGit?: WorkspaceGitPort
  workspaceWatch?: WorkspaceWatchPort
  workspaceTailWatch?: WorkspaceTailWatchPort
  sessions?: SessionHostPort
  harnesses?: HarnessManager
  collaboration?: CollaborationPort
  providers?: ProvidersPort
  /** Session-layer provider profiles (claude-base, custom multi-profile, …). */
  sessionProviders?: Pick<SessionProviderStore, 'get'>
  artifacts?: ArtifactZonePort
  /** MCP App state, resources and provider calls of this host's sessions (`mcpApps.*`). */
  mcpApps?: McpAppsPort
  miniApps?: MiniAppsPort
  /** Composer drafts and their leases (`draft.*`). */
  drafts?: DraftsPort
  /**
   * Device-mesh roster for this node. Present on desktop and CLI hosts.
   * `mesh.*` stays unserved until `hooks.experimentalMeshEnabled()` is true.
   */
  mesh?: {
    readonly servedMethods?: ReadonlySet<string>
    roster(): unknown
    sync(records: unknown): unknown
    deliverRemoval(records: unknown): unknown
    /** A signed instruction moving this device between meshes. */
    move?(input: unknown): unknown
    listGrants(): unknown
    setGrants(input: unknown, writerFingerprint?: string): unknown
    /** Everything that admits the member's calls here: its own grants, and what a member connected here passes on to it. */
    grantsFor?(fingerprint: string): Array<{ capability: string; scope?: Record<string, unknown> | null }>
    /** Only what this host grants the member itself. */
    ownGrantsFor?(fingerprint: string): Array<{ capability: string; scope?: Record<string, unknown> | null }>
    /** Steps this host passes on to the member from other members, after this host's local limits. */
    passedOnTo?(fingerprint: string): Array<{ capability: string; originMember: string; scope?: Record<string, unknown> | null }>
    /** Checks a `mesh.bind` proof for this client session; returns the member key it proves. */
    bind?(clientSessionId: string, proof: unknown): string
    /** Keeps what a bound member reports it offers and grants this host (`mesh.offers`). */
    recordPeerReport?(memberKey: string, report: unknown): import('../mesh/peer-links').MeshPeerReport
    /** Keeps the steps a paired member says it passes on of this host's own capabilities; they end with its connection. */
    recordPassedOnSteps?(memberKey: string, steps: unknown): void
    /** Members whose capabilities this host passes on to this one and cannot reach now: nothing was withdrawn. */
    awayOrigins?(memberKey: string): string[]
    /** Members whose capabilities this host passes on to this one and can carry a connection of its own to. */
    carriedOrigins?(memberKey: string): string[]
    /** What another member offers as this host sees it: its report and the chains held from it. */
    memberOffers?(memberKey: string): string[]
    /** The signed chains this host offers a member: its own capabilities and those it passes on. */
    offerChains?(memberKey: string): import('@superone/shared/mesh/roster').MeshDelegation[][]
    /** Takes the signed route hints a member hands over and returns the ones this host hands it. */
    exchangeRouteHints?(memberKey: string, hints: unknown): import('../mesh/route-hints').MeshRouteHints[]
    /** A client session closed; what its member passed to this host is dropped. */
    unbind?(clientSessionId: string): void
    recordActivity?(entry: {
      capability: string
      directCaller: string
      reported?: readonly string[]
      originMember?: string
      outcome: string
    }): void
    peers?: import('../mesh/peer-artifact').PeerArtifactPort
    nodeHome?: string
    /** Home of the mesh this port reads (`mesh/homes.ts`); the node home for the managed one. */
    meshHome?: string
    /** The port of one mesh this host is in, for a client that came in by it. */
    forMesh?(meshId: string): RpcContext['mesh']
  }
  /** Host editor handover barrier, completed before draft.open acquires its lease. */
  beforeDraftOpen?(draftId: string): Promise<void>
  extensions?: RpcExtensionDispatch
  /**
   * Shared methods of families this host serves that it still refuses (its
   * port has no meaning for them); answered unsupported and left out of `methods`.
   */
  unservedMethods?: ReadonlySet<string>
  /** Every method `extensions` serves, for the descriptor's `methods`. */
  extensionMethods?: ReadonlySet<string>
  /** Host knowledge for `environment.usage`; without it the node reads each CLI's default login. */
  subscriptionUsage?: SubscriptionUsagePort

  /**
   * Durable environment log. A node with it publishes `harness_catalog_changed`
   * when an RPC enable, disable, or probe changes the advertised set. A host
   * without it still serves the mutation; the caller applies the result locally.
   */
  events?: {
    append(input: {
      aggregateType: EnvironmentAggregateType
      aggregateId: string
      eventType: string
      payload: unknown
      causationRequestId?: string
    }): unknown
  }

  /** The connection's push streams; absent outside a socket (tests, in-process calls). */
  streams?: RpcStreams

  simulatedHarness?: boolean
  requestId?: string
  idempotencyKey?: string
  /** Members the caller says this call came through before it. Logged, never an authorization. */
  reportedChain?: readonly string[]
  /** The mesh this call is made in; `mesh` is the port of it. */
  meshId?: string
}

export type HostRpcContext = RpcContext

/** Push streams bound to one client connection; all close with the socket. */
export interface RpcStreams {
  /** Registers a stream, replacing (and closing) one with the same id. */
  open(subscriptionId: string, stream: EventStreamHandle): void
  close(subscriptionId: string): void
  /** The open stream with this id, if any. */
  get(subscriptionId: string): EventStreamHandle | undefined
  push(message: SessionStreamMessage | SessionDetailMessage | TerminalStreamMessage | DraftStreamMessage | MiniAppHostsStreamMessage | MiniAppEventStreamMessage | ClientStreamMessage | TopicNoticeMessage): void
  /** The connection's pace, for flow-controlled streams. */
  flow?: EventStreamFlow
  /** End every open stream on this connection with an explicit reason. */
  fail?(reason: string): void
  /** What this connection receives of a session under its delivery policy. */
  delivery?: ConnectionDelivery
}
