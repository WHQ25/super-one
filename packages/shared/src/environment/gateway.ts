import type { EnvironmentLiveStatus, EnvironmentStatusRequest, ExecutionEnvironmentDescriptor } from './descriptor'
import type { EnvironmentUsageReport } from './subscription-usage'
import type {
  EnvironmentEventEnvelope,
  EnvironmentSnapshot,
  PendingInteractionSnapshot,
  ProjectSnapshot,
  SubscribeEventsInput,
} from './events'
import type { ControlLease, LeaseAcquireInput, LeaseReleaseInput, LeaseRenewInput, MutatingControlContext } from './lease'
import type { DraftListRequest, DraftOpenResult, DraftRecord, DraftUpsertRequest } from './draft-rpc'
import type { MiniAppsGateway } from './miniapp-rpc'
import type { ProjectRef, SessionRef, TerminalRef } from './refs'
import type { SessionLoadRequest, SessionLoadResult, SessionMessagesListRequest, SessionMessagesListResult } from './session-messages'
import type { TranscriptFoldRequest, TranscriptFoldResult, TranscriptWindowRequest, TranscriptWindowResult } from './transcript-window'

/** `ok` alone is a legacy receipt of delivery, not proof that execution stopped. */
export interface SessionInterruptReceipt {
  ok: true
  status?: 'stopped'
}

/**
 * Environment-scoped gateway — the only boundary desktop features should use
 * for project, Session, terminal, and workspace operations.
 *
 * Local is one ExecutionEnvironment (in-process LocalEnvironmentGateway).
 * RemoteEnvironmentGateway delegates to an authenticated node RPC session.
 *
 * Migration: new and refactored product code should call EnvironmentHost /
 * window.environment — not environment-specific raw app IPC. Session list is
 * the reference path; create/send/rename/delete/pin and friends follow.
 */

export interface EnvironmentGateway {
  getDescriptor(): Promise<ExecutionEnvironmentDescriptor>
  listProjects(): Promise<ProjectSnapshot[]>
  getProject(projectId: string): Promise<ProjectSnapshot | null>
  /**
   * Consistent snapshot for reconnect hydration. Remote gateways always
   * implement this; local may return a lightweight in-memory projection.
   */
  getSnapshot?(): Promise<EnvironmentSnapshot>
  /**
   * Free memory (`environment.status`); older nodes reject it as unsupported.
   * `sampleCpu` asks the node for one CPU sample and waits out that window;
   * `sampleGpu` asks for the GPU load.
   */
  getLiveStatus?(options?: EnvironmentStatusRequest): Promise<EnvironmentLiveStatus>
  /**
   * Subscription usage of the node's logins (`environment.usage`); older nodes reject it as unsupported.
   * `force` skips the node's short cache, for an explicit refresh.
   */
  getUsage?(force?: boolean): Promise<EnvironmentUsageReport>
  subscribeEvents(input: SubscribeEventsInput): AsyncIterable<EnvironmentEventEnvelope>
  readonly sessions: SessionGateway
  readonly interactions: InteractionGateway
  readonly terminals: TerminalGateway
  readonly workspace: WorkspaceGateway
  /** Present when the environment serves `draft.list`. */
  readonly drafts?: DraftGateway
  readonly miniapps?: MiniAppsGateway
}

export interface CreateSessionInput {
  project: ProjectRef
  /** Unnamed, the host picks the harness's base provider. */
  providerId?: string
  title?: string
  cwd?: string
  model?: string
  /** Appended to the session's system prompt (a collaboration child's instructions). */
  systemPromptAppend?: string
  /** The collaboration parent on the creating machine, for a child launched there. */
  externalParent?: { sessionId: string; grantId?: string }
  /** The bot of the creating desktop this session belongs to; its own sessions (not `work`) get `notify_user`. */
  bot?: {
    botId: string
    role: 'home' | 'run' | 'room' | 'work' | 'consultation' | 'review'
    parentRunId?: string
    returnDestination?: string
    runtimeConfigId?: string
    runtimeRevision?: string
  }
  /** Stable idempotency key for this logical create. Omitted from the RPC body. */
  commandKey?: string
  /** The session this one continues (see SessionCreateRequest.continuesFrom). */
  continuesFrom?: string
  /** Opaque harness-specific options. */
  options?: Record<string, unknown>
}

export interface SendMessageInput extends MutatingControlContext {
  session: SessionRef
  text: string
  /** Client-generated message id for idempotent display. */
  clientMessageId?: string
  attachments?: unknown[]
  options?: Record<string, unknown>
}

/**
 * Durable per-session turn defaults. Omitted keys are left unchanged; null clears.
 * Applied as session.send fallbacks when the turn omits the corresponding option.
 */
export interface PatchSessionSettingsInput extends Partial<MutatingControlContext> {
  session: SessionRef
  permissionMode?: string | null
  sandboxMode?: string | null
  model?: string | null
  effort?: string | null
  apiProviderId?: string | null
  /** Desktop harness selections; a CLI node refuses them. */
  mode?: string | null
  agentPreset?: string | null
  additionalDirectories?: string[] | null
  ultracode?: boolean | null
  claudeFastMode?: boolean | null
  contextWindow?: number | null
  serviceTier?: string | null
  permissionPreset?: string | null
  collaborationMode?: string | null
  agent?: string | null
}

export interface ListSessionsOptions {
  /** Max rows to return (newest first). Required — no unpaginated product list. */
  limit: number
  /** Rows to skip after sort. Required (use 0 for the first page). */
  offset: number
  /** Page root sessions only. Each root may carry `childCount` for its spawn children. */
  rootsOnly?: boolean
  /** Page the spawn children of this session instead of the project list. */
  parentSessionId?: string
  /** Cut the page after dropping hidden and settled rows, as an active list shows them. */
  listedOnly?: boolean
}

export interface SessionGateway {
  /**
   * The session's reduced state and newest messages (or those before
   * `before`), with the version they reflect (`session.load`). Optional:
   * hosts without a read model have none.
   */
  load?(input: { session: SessionRef } & Omit<SessionLoadRequest, 'sessionId'>): Promise<SessionLoadResult>
  /**
   * A bounded transcript window (`session.transcriptWindow`). Optional: hosts
   * older than the method, or without the read port, reject it as unserved.
   */
  transcriptWindow?(input: { session: SessionRef; holder: string } & Omit<TranscriptWindowRequest, 'sessionId'>): Promise<TranscriptWindowResult>
  toolChunk?(input: { session: SessionRef } & Omit<import('../transcript-window/tool-body').ToolChunkRequest, 'sessionId'>): Promise<string>
  /** The next page behind a window's fold (`session.transcriptFold`); served wherever folds are. */
  transcriptFold?(input: { session: SessionRef } & Omit<TranscriptFoldRequest, 'sessionId'>): Promise<TranscriptFoldResult>
  /**
   * Expand a summarized row (`remoteDetail`): its revision-0 text; later
   * packets for `subscriptionId` reach `onUpdate` (local only) until
   * unsubscribed or the connection drops. Optional: hosts that send full rows
   * have nothing to expand.
   */
  subscribeDetail?(input: {
    session: SessionRef
    detailRef: string
    chunkedSnapshot?: boolean
    subscriptionId: string
    onUpdate: (update: import('./detail').DetailUpdate) => void
  }): Promise<import('./detail').DetailUpdate>
  unsubscribeDetail?(input: { session: SessionRef; subscriptionId: string }): Promise<void>
  getMetadataBatch?(refs: SessionRef[]): Promise<import('../session-link').SessionLinkMetadataResult[]>
  archive?(request: import('../session-archive').SessionArchiveRequest): Promise<import('../session-archive').ArchiveToolResult>
  create(input: CreateSessionInput): Promise<{ sessionId: string }>
  /** Header-only consumers can avoid transferring the transcript. */
  get(ref: SessionRef, options?: { includeTranscript?: boolean }): Promise<unknown | null>
  /** Product session list is always paginated (limit + offset required). */
  list(project: ProjectRef, options: ListSessionsOptions): Promise<unknown[]>
  /**
   * Pinned sessions across every project in one environment — cross-project by
   * nature, so it takes no ProjectRef. Rows carry projectPath/projectName so
   * the caller can key them without a separate project lookup.
   *
   * Optional: older nodes have no such RPC and the caller renders nothing.
   */
  listPinned?(environmentId: string, options?: { limit?: number }): Promise<unknown[]>
  /**
   * Settled sessions across every project in one environment. New nodes return
   * `{ sessions, total }`, where `total` is the unpaged count. Older nodes
   * return a bare array. Optional: a node with no such RPC renders nothing.
   */
  listSettled?(
    environmentId: string,
    options?: { limit?: number; offset?: number; projectPath?: string },
  ): Promise<unknown[] | { sessions: unknown[]; total: number }>
  /**
   * Title search across every project in one environment. Empty `query` is the
   * recent list. `projectPaths` are host-local folder paths; omit them to span
   * the environment. `matchTags` also matches session tags; older nodes ignore
   * it. Optional: older nodes have no such RPC and the caller renders nothing.
   */
  searchTitle?(
    environmentId: string,
    query: string,
    options?: { limit?: number; projectPaths?: string[]; matchTags?: boolean },
  ): Promise<unknown[]>
  send(input: SendMessageInput): Promise<void>
  /**
   * Persist turn defaults so subsequent send() calls need not re-send full options.
   * Optional for older gateways; remote node implements session.patchSettings RPC.
   */
  patchSettings?(input: PatchSessionSettingsInput): Promise<unknown>
  /**
   * Paged denser message catalog for UI hydrate (tool summaries, metadata).
   * Optional for older gateways; remote node implements session.messages.list.
   * Live catch-up still uses session.events afterSequence.
   */
  listMessages?(input: SessionMessagesListRequest & { session: SessionRef }): Promise<SessionMessagesListResult>
  interrupt(ref: SessionRef, control: MutatingControlContext): Promise<SessionInterruptReceipt | void>
  /**
   * One op on a session's mod surface (`@superone/shared/mod-ui`). Mutating ops
   * carry the control lease. Optional: older nodes draw no mods.
   */
  modUi?(input: { session: SessionRef; op: string; request: unknown } & Partial<MutatingControlContext>): Promise<unknown>
  close(ref: SessionRef, control?: MutatingControlContext): Promise<void>
  acquireControl(input: LeaseAcquireInput & { resource: SessionRef }): Promise<ControlLease>
  renewControl(input: LeaseRenewInput): Promise<ControlLease>
  releaseControl(input: LeaseReleaseInput): Promise<void>
}

export interface PermissionResponseInput extends MutatingControlContext {
  session: SessionRef
  interactionId: string
  decision: 'allow' | 'deny' | 'allow_always'
  options?: Record<string, unknown>
}

export interface QuestionResponseInput extends MutatingControlContext {
  session: SessionRef
  interactionId: string
  answers: unknown
  /** Close the question without answering it. */
  dismiss?: boolean
  annotations?: Record<string, unknown>
}

export interface PlanResponseInput extends MutatingControlContext {
  session: SessionRef
  interactionId: string
  decision: 'approve' | 'reject'
  options?: Record<string, unknown>
}

export interface InteractionGateway {
  listPending(session: SessionRef): Promise<PendingInteractionSnapshot[]>
  respondPermission(input: PermissionResponseInput): Promise<void>
  respondQuestion(input: QuestionResponseInput): Promise<void>
  respondPlan(input: PlanResponseInput): Promise<void>
}

export interface CreateTerminalInput {
  project?: ProjectRef
  cwd?: string
  cols?: number
  rows?: number
  title?: string
}

export interface TerminalWriteInput extends MutatingControlContext {
  terminal: TerminalRef
  data: string
}

export interface TerminalResizeInput extends MutatingControlContext {
  terminal: TerminalRef
  cols: number
  rows: number
}

export interface TerminalReadResult {
  data: string
  fromSequence: string
  sequence: string
  reset: boolean
  snapshot?: string
  status: 'running' | 'exited'
  exitCode: number | null
}

export interface TerminalGateway {
  create(input: CreateTerminalInput): Promise<{ terminalId: string }>
  attach(ref: TerminalRef): Promise<{ snapshot: string; sequence: string }>
  read(ref: TerminalRef, afterSequence: string): Promise<TerminalReadResult>
  write(input: TerminalWriteInput): Promise<void>
  resize(input: TerminalResizeInput): Promise<void>
  kill(ref: TerminalRef, control: MutatingControlContext): Promise<void>
  acquireControl(input: LeaseAcquireInput & { resource: TerminalRef }): Promise<ControlLease>
  renewControl(input: LeaseRenewInput): Promise<ControlLease>
  releaseControl(input: LeaseReleaseInput): Promise<void>
}

/** A project workspace may read a linked checkout without registering another project. */
export interface WorkspaceProjectRef extends ProjectRef {
  /** Host-absolute checkout root; the host validates ownership before file operations. */
  cwd?: string
}

export interface WorkspaceListInput {
  project: WorkspaceProjectRef
  relativePath: string
}

export interface WorkspaceReadInput {
  project: WorkspaceProjectRef
  relativePath: string
  /** Optional byte range for large files. */
  offset?: number
  limit?: number
  /**
   * Git blob ids the caller can already produce bytes for. Makes a whole-file
   * read conditional; a node that predates it ignores the field and answers
   * with the content and no `mtimeMs`.
   */
  ifNoneMatch?: string[]
}

export interface WorkspaceReadResult {
  content: string | Uint8Array
  hash?: string
  /** Size and mtime of the whole file. Absent from a node that predates conditional reads. */
  size?: number
  mtimeMs?: number
  /** Git blob id of the whole file, on conditional reads. */
  oid?: string
  /** The file's blob id was listed in `ifNoneMatch`; `content` is empty. */
  notModified?: boolean
  /** A conditional read of a file past the node's read cap; read it in windows. */
  tooLarge?: boolean
  readOnly?: boolean
}

export interface WorkspaceWriteInput {
  project: WorkspaceProjectRef
  relativePath: string
  content: string | Uint8Array
  /** Expected content hash for optimistic concurrency; optional. */
  expectedHash?: string
}

export interface WorkspaceSearchInput {
  project: WorkspaceProjectRef
  query: string
  relativePath?: string
}

export interface WorkspaceWatchInput {
  project: ProjectRef
  relativePath?: string
}

/**
 * Byte-offset tail of:
 * - tool-output files under project `temp/` (`relativePath`), or
 * - host agent transcripts under ~/.grok/sessions or ~/.claude/projects (`absolutePath`).
 * Provide exactly one of relativePath (temp/) or absolutePath (agent roots).
 */
export interface WorkspaceTailWatchStartInput {
  project: ProjectRef
  /** Project-relative path under `temp/` (omit when absolutePath is set). */
  relativePath: string
  /** Allowlisted host absolute path for Grok/Claude agent transcripts. */
  absolutePath?: string
  /** Starting byte offset (default 0). Clamped to file size when larger. */
  offset?: number
}

export interface WorkspaceTailWatchPollResult {
  content: string
  encoding: 'base64'
  offset: number
  size: number
  missing?: boolean
}

export interface WorkspaceEntry {
  name: string
  path: string
  type: 'file' | 'directory' | 'symlink' | 'other'
  size?: number
  mtimeMs?: number
}

export interface WorkspaceRenameInput {
  project: WorkspaceProjectRef
  relativePath: string
  /** Single path segment (no separators). */
  newName: string
}

export interface WorkspaceMoveInput {
  project: WorkspaceProjectRef
  /** Source path relative to project root. */
  fromPath: string
  /** Destination directory relative to project root (`.` = root). */
  destDirPath: string
}

export interface WorkspaceDeleteInput {
  project: WorkspaceProjectRef
  relativePath: string
}

export interface WorkspaceMkdirInput {
  project: WorkspaceProjectRef
  relativePath: string
}

/**
 * Unsent composer drafts stored inside this environment. Optional: a host
 * that does not serve `draft.*` (a desktop node) has none, and the UI hides
 * the drafts group for it.
 */
export interface DraftGateway {
  list(input?: DraftListRequest): Promise<DraftRecord[]>
  /** `leaseId` writes under the composer's `draft.open` grant. A plain upsert stays the controller outbox. */
  upsert(input: DraftUpsertRequest & { leaseId?: string }): Promise<DraftRecord>
  delete(draftId: string, leaseId?: string): Promise<void>
  /** Take the draft's lease and return the host's flushed copy. */
  open?(draftId: string): Promise<DraftOpenResult>
  /** Release a lease this client holds. */
  close?(draftId: string, leaseId: string): Promise<void>
}

export interface WorkspaceGateway {
  listDir(input: WorkspaceListInput): Promise<WorkspaceEntry[]>
  readFile(input: WorkspaceReadInput): Promise<WorkspaceReadResult>
  writeFile(input: WorkspaceWriteInput): Promise<{ hash?: string }>
  search(input: WorkspaceSearchInput): Promise<Array<{ path: string; line?: number; preview?: string }>>
  /** Rename within the same directory. */
  rename(input: WorkspaceRenameInput): Promise<{ from: string; to: string }>
  /** Move into a destination directory (keeps basename). */
  move(input: WorkspaceMoveInput): Promise<{ from: string; to: string }>
  /** Hard-delete a file or directory tree. */
  delete(input: WorkspaceDeleteInput): Promise<{ path: string }>
  /** Create a directory (and parents). */
  mkdir(input: WorkspaceMkdirInput): Promise<{ path: string }>
  /** Cancel by returning / aborting the async iterable consumer. */
  watch(input: WorkspaceWatchInput): AsyncIterable<{ path: string; type: string }>
  /**
   * Byte-offset tail watch for project `temp/` outputs or host agent transcripts.
   * Poll returns only appended bytes (base64); stop releases the watch id.
   */
  tailWatchStart(
    input: WorkspaceTailWatchStartInput,
  ): Promise<{ watchId: string; offset: number; relativePath: string; absolutePath?: string }>
  tailWatchPoll(input: { watchId: string }): Promise<WorkspaceTailWatchPollResult>
  tailWatchStop(input: { watchId: string }): Promise<{ ok: boolean }>
}

/**
 * Registry of environment gateways available to Electron Main.
 * Renderer never holds sockets or credentials — only scoped refs and IPC.
 */
export interface EnvironmentRegistry {
  getLocal(): EnvironmentGateway
  get(environmentId: string): EnvironmentGateway | null
  list(): Promise<ExecutionEnvironmentDescriptor[]>
}
