import { ARTIFACT_RPC_METHODS, harnessAdvertisementKey, servesMethod, TRANSCRIPT_FOLD_METHOD, type AdvertisedHarnessId } from '@superone/shared/environment'
import { AsyncCoalescer } from '@superone/runtime/async-coalescer'
import type { GitRemote, RemoteBranchTip } from '@superone/runtime/git'
import { randomUUID } from 'node:crypto'
import { TEMP_FILE_RPC_METHODS, type TempFileStatResult, type TempFileReadRequest, type TempFileReadResult } from '@superone/shared/environment'
import type {
  ArtifactDeleteResult,
  SessionStreamFrame,
  ArtifactGetRequest,
  ArtifactGetResult,
  ArtifactListRequest,
  ArtifactListResult,
  ArtifactPutRequest,
  ArtifactPutResult,
  ArtifactStatResult,
  ControlLease,
  ClonedProject,
  CreateSessionInput,
  CreateTerminalInput,
  DraftGateway,
  DraftListResult,
  DraftOpenResult,
  DraftUpsertResult,
  EnvironmentEventEnvelope,
  EnvironmentGateway,
  EnvironmentSnapshot,
  ExecutionEnvironmentDescriptor,
  InteractionGateway,
  LeaseAcquireInput,
  LeaseReleaseInput,
  LeaseRenewInput,
  MutatingControlContext,
  PermissionResponseInput,
  PlanResponseInput,
  ProjectRef,
  ProjectSnapshot,
  QuestionResponseInput,
  SendMessageInput,
  ListSessionsOptions,
  EnvironmentStatusRequest,
  SessionGateway,
  SessionLoadResult,
  TranscriptFoldResult,
  TranscriptWindowResult,
  SessionMessagesListResult,
  SessionRef,
  SubscribeEventsInput,
  TerminalGateway,
  TerminalRef,
  TerminalResizeInput,
  TerminalWriteInput,
  WorkspaceDeleteInput,
  WorkspaceEntry,
  WorkspaceGateway,
  WorkspaceListInput,
  WorkspaceMkdirInput,
  WorkspaceMoveInput,
  WorkspaceReadInput,
  WorkspaceReadResult,
  WorkspaceRenameInput,
  WorkspaceSearchInput,
  WorkspaceWatchInput,
  WorkspaceWriteInput,
  ResourceProvider,
} from '@superone/shared/environment'
import type { ProjectExtraDirsPatch } from '@superone/shared/project-extra-dirs'
import type { EnvironmentRpcClient, TopicStream } from './environment-rpc-client'
import { createRpcMiniAppsGateway } from './miniapps-gateway'
import type { MiniAppsGateway } from '@superone/shared/environment/miniapp-rpc'
import type { CodexMcpOauthLoginOptions, CodexMcpOauthLoginResult, CodexMcpOauthLoginStart, BranchImportResult, BranchRelation, BranchTip, GitBundleExportResult, ConfigConfirmPayload, HarnessId } from '@superone/shared/agent-types'
import type { BotToolKind, BotToolsView } from '@superone/shared/bot-management'
import type { GitMentionRefKind } from '@superone/shared/git-mention-query'

export interface ArtifactGateway {
  stat(input: { sessionId: string; relativePath: string }): Promise<ArtifactStatResult>
  list(input: ArtifactListRequest): Promise<ArtifactListResult>
  get(input: ArtifactGetRequest): Promise<ArtifactGetResult>
  /** `control` is the session lease of a controller; a provider that writes its own directory of the zone holds none. */
  put(input: ArtifactPutRequest, control?: MutatingControlContext): Promise<ArtifactPutResult>
  delete(input: { sessionId: string; relativePath?: string }, control: MutatingControlContext): Promise<ArtifactDeleteResult>
  /**
   * Tell the session's agent that deferred transfers landed (§5.3). No lease —
   * it reports work the controller already did — and idempotent by
   * `notificationId`, so a retry after a dropped reply wakes the agent once.
   */
  notifyCompleted(input: { sessionId: string; notificationId: string; relativePaths: string[] }): Promise<{ delivered: boolean }>
}

/**
 * Environment gateway that delegates to an authenticated node RPC session.
 * Sessions, interactions, terminals, and workspace (incl. watch) all go over RPC.
 */
const RESUBSCRIBE_DELAY_MS = 1_000

function isTransportFailure(err: unknown): boolean {
  return (err as { transport?: boolean } | null)?.transport === true
}

/** The member forwarding this environment has no link to it right now. Nothing was withdrawn. */
export function isRouteUnavailable(err: unknown): boolean {
  return (err as { code?: unknown } | null)?.code === 'unavailable'
}

/** A deadline leaves the socket up. Retry the topic; do not end the feed. */
function isSubscribeDeadline(err: unknown): boolean {
  const e = err as { code?: unknown; transport?: unknown; rpcError?: unknown } | null
  return e?.code === 'deadline_exceeded' && e.transport === false && e.rpcError !== true
}

function abortableDelay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    signal?.addEventListener('abort', () => { clearTimeout(timer); resolve() }, { once: true })
  })
}

export class RemoteEnvironmentGateway implements EnvironmentGateway {
  readonly sessions: SessionGateway
  readonly interactions: InteractionGateway
  readonly terminals: TerminalGateway
  readonly workspace: WorkspaceGateway
  private readonly draftGateway: DraftGateway
  readonly artifacts: ArtifactGateway
  readonly miniapps: MiniAppsGateway

  /**
   * Reuse one descriptor across a burst of session switches, then read it again.
   * Advertised harness ids are replaced in place when the node pushes
   * `harness_catalog_changed`. This TTL covers the rest of the descriptor.
   */
  private static readonly DESCRIPTOR_TTL_MS = 60_000
  private static readonly CLAUDE_ACCOUNTS_TTL_MS = 60_000
  private static readonly DESCRIPTOR_KEY = 'descriptor'
  private readonly descriptors = new AsyncCoalescer<ExecutionEnvironmentDescriptor>(RemoteEnvironmentGateway.DESCRIPTOR_TTL_MS)
  // Refresh freshness must not erase connection identity or capability gates.
  private connectionDescriptor: ExecutionEnvironmentDescriptor | null = null
  private descriptorGeneration = 0
  private fixedEnvironmentId: string | null = null
  /**
   * Host-level provider lists die with the connection, not with a session switch.
   * Claude accounts expire on the same window B uses: an out-of-band
   * `claude auth login` never publishes `claude-accounts-changed` from an older node.
   */
  private readonly hostCatalog = new AsyncCoalescer<unknown>((key) => (
    key === 'claude-accounts' ? RemoteEnvironmentGateway.CLAUDE_ACCOUNTS_TTL_MS : Number.POSITIVE_INFINITY
  ))

  constructor(private readonly client: EnvironmentRpcClient) {
    this.sessions = this.createSessionGateway()
    this.interactions = this.createInteractionGateway()
    this.terminals = this.createTerminalGateway()
    this.workspace = this.createWorkspaceGateway()
    this.draftGateway = this.createDraftGateway()
    this.artifacts = this.createArtifactGateway()
    this.miniapps = createRpcMiniAppsGateway(this.client, async () =>
      this.fixedEnvironmentId ?? (await this.getDescriptor()).environmentId,
    )
  }

  /**
   * The node's drafts, unless its descriptor (cached at connect) says it
   * serves none (no `draft.list`).
   */
  get drafts(): DraftGateway | undefined {
    const capabilities = this.cachedDescriptor?.capabilities
    return !capabilities || servesMethod(capabilities, 'draft.list') ? this.draftGateway : undefined
  }

  /**
   * The node's side of the session sync zone, or null when the node serves
   * none (no `artifact.put`). Read from the last validated descriptor; the
   * root is compared textually, never resolved here.
   */
  syncZone(): { syncRoot: string; os: ExecutionEnvironmentDescriptor['platform']['os'] } | null {
    const descriptor = this.cachedDescriptor
    if (!servesMethod(descriptor?.capabilities, ARTIFACT_RPC_METHODS.put) || !descriptor?.syncRoot) return null
    return { syncRoot: descriptor.syncRoot, os: descriptor.platform.os }
  }

  /**
   * Extend a Host Action claim this desktop holds (`session-sync-zone.md`
   * §4.1). The claim token proves the holder; the node caps the new expiry at
   * the action's own deadline. Not on `SessionGateway` for the same reason
   * claim/respond are not: the Host Action channel is the consumer's, not the
   * session list's.
   */
  async requestMcpAppsProvider(input: import('@superone/shared/environment/mcp-apps-rpc').McpAppsProviderRpcRequest & { leaseId: string; generation: string }, signal?: AbortSignal): Promise<import('@superone/shared/environment/mcp-apps-rpc').McpAppsRpcResult> {
    if (!signal) return this.client.rpc('mcpApps.provider', input)
    if (signal.aborted) return { ok: false, error: { code: 'cancelled', message: 'MCP App request cancelled' } }
    // The node keeps serving a request whose View is gone, with any form it raised, until told.
    const invocationId = randomUUID()
    const cancel = () => { void this.client.rpc('mcpApps.cancel', { invocationId } satisfies import('@superone/shared/environment/mcp-apps-rpc').McpAppsCancelRpcRequest).catch(() => {}) }
    signal.addEventListener('abort', cancel, { once: true })
    try {
      return await this.client.rpc('mcpApps.provider', { ...input, invocationId })
    } finally { signal.removeEventListener('abort', cancel) }
  }

  updateMcpAppState(input: import('@superone/shared/environment/mcp-apps-state-rpc').McpAppsStateRpcRequest & { leaseId: string; generation: string }): Promise<import('@superone/shared/environment/mcp-apps-rpc').McpAppsRpcResult> {
    return this.client.rpc('mcpApps.state', input)
  }

  resolveMcpAppAttachment(input: import('@superone/shared/environment/mcp-apps-state-rpc').McpAppsResolveAttachmentRequest): Promise<import('@superone/shared/environment/mcp-apps-rpc').McpAppsRpcResult<import('@superone/shared/environment/mcp-apps-state-rpc').McpAppsResolvedAttachment>> {
    return this.client.rpc('mcpApps.resolveAttachment', input)
  }

  loadMcpAppResource(input: import('@superone/shared/environment/mcp-apps-state-rpc').McpAppsResolveAttachmentRequest): Promise<import('@superone/shared/environment/mcp-apps-rpc').McpAppsRpcResult<import('@superone/shared/mcp-app-resource').McpAppResourceSnapshot>> {
    return this.client.rpc('mcpApps.resource', input)
  }

  /** A session operation outside the shared family; the host checks the grant in the payload. */
  callSession<M extends import('@superone/shared/environment/session-requests').SessionCallMethod>(
    method: M,
    payload: Record<string, unknown>,
  ): Promise<import('@superone/shared/environment/session-requests').SessionCallMethods[M]['result']> {
    return this.client.rpc(method, payload)
  }

  callSessionList<M extends import('@superone/shared/environment/session-operations').SessionListOperationMethod>(method: M, payload: Record<string, unknown>): Promise<import('@superone/shared/environment/session-operations').SessionListOperationMethods[M]['result']> {
    return this.client.rpc(method, payload)
  }

  callComposer<M extends import('@superone/shared/environment/composer-requests').ComposerCallMethod>(method: M, payload: Record<string, unknown>): Promise<import('@superone/shared/environment/composer-requests').ComposerCallMethods[M]['result']> {
    return this.client.rpc(method, payload)
  }

  renewHostActionClaim(input: { actionId: string; claimToken: string; ttlMs?: number }): Promise<{ claimExpiresAt: number; version: number }> {
    return this.client.rpc<{ claimExpiresAt: number; version: number }>('session.renewHostActionClaim', input)
  }

  /** `artifact.*` — scoped by the node to `<syncRoot>/<sessionId>`; `put`/`delete` carry the lease. */
  private createArtifactGateway(): ArtifactGateway {
    const client = this.client
    return {
      stat: (input) => client.rpc<ArtifactStatResult>('artifact.stat', input),
      list: (input) => client.rpc<ArtifactListResult>('artifact.list', input),
      get: (input) => client.rpc<ArtifactGetResult>('artifact.get', input),
      put: (input, control) => client.rpc<ArtifactPutResult>('artifact.put', { ...input, ...control }),
      delete: (input, control) => client.rpc<ArtifactDeleteResult>('artifact.delete', { ...input, ...control }),
      notifyCompleted: (input) => client.rpc<{ delivered: boolean }>('session.notifyArtifactCompleted', input),
    }
  }

  /**
   * Drafts for a remote project live on that node — never mirrored here, so a
   * disconnected node simply has no drafts to show rather than a stale copy.
   */
  private createDraftGateway(): DraftGateway {
    const client = this.client
    return {
      async list(input) {
        const res = await client.rpc<DraftListResult>('draft.list', input ?? {})
        return res.drafts ?? []
      },
      async upsert(input) {
        const { leaseId, ...draft } = input
        const res = await client.rpc<DraftUpsertResult>('draft.upsert', leaseId ? { ...draft, leaseId } : draft)
        return res.draft
      },
      async delete(draftId, leaseId) {
        await client.rpc('draft.delete', { draftId, ...(leaseId ? { leaseId } : {}) })
      },
      async open(draftId) {
        return client.rpc<DraftOpenResult>('draft.open', { draftId })
      },
      async close(draftId, leaseId) {
        await client.rpc('draft.close', { draftId, leaseId })
      },
    }
  }

  private assertEnv(environmentId: string): void {
    if (this.fixedEnvironmentId && environmentId !== this.fixedEnvironmentId) {
      throw Object.assign(
        new Error(
          `environment mismatch: gateway bound to ${this.fixedEnvironmentId}, got ${environmentId}`,
        ),
        { code: 'environment_mismatch' },
      )
    }
  }

  /** Last validated descriptor for this connection, retained until the socket drops. */
  get cachedDescriptor(): ExecutionEnvironmentDescriptor | null {
    return this.connectionDescriptor
  }

  /** Seed the cache from a descriptor `client.getDescriptor()` already identity-checked. */
  rememberDescriptor(descriptor: ExecutionEnvironmentDescriptor): void {
    this.descriptorGeneration++
    this.connectionDescriptor = descriptor
    this.fixedEnvironmentId = descriptor.environmentId
    this.descriptors.remember(RemoteEnvironmentGateway.DESCRIPTOR_KEY, descriptor)
  }

  /**
   * Patch advertised harness ids from a `harness_catalog_changed` event.
   * No descriptor is dialed. A missing connection snapshot waits for the next `getDescriptor`.
   */
  replaceAdvertisedHarnesses(harnessIds: readonly AdvertisedHarnessId[]): void {
    const current = this.cachedDescriptor
    if (!current) return
    const next = [...harnessIds]
    if (harnessAdvertisementKey(current.capabilities.harnessIds) === harnessAdvertisementKey(next)) return
    this.rememberDescriptor({
      ...current,
      capabilities: { ...current.capabilities, harnessIds: next },
    })
  }

  /** Drop the cached descriptor. The environment binding stays so a late call still fails closed. */
  clearDescriptor(): void {
    this.descriptorGeneration++
    this.connectionDescriptor = null
    this.descriptors.invalidate(RemoteEnvironmentGateway.DESCRIPTOR_KEY)
  }

  /**
   * The descriptor from connect, or one shared fetch when it is missing or stale.
   * Identity checks stay inside `client.getDescriptor()`; this does not dial again
   * while the cache is warm.
   */
  getDescriptor(): Promise<ExecutionEnvironmentDescriptor> {
    return this.descriptors.get(RemoteEnvironmentGateway.DESCRIPTOR_KEY, () => this.loadDescriptor())
  }

  /**
   * Dial `environment.descriptor` (explicit connect / refresh). A fetch already
   * in flight is shared; otherwise the warm cache is dropped first.
   */
  refreshDescriptor(): Promise<ExecutionEnvironmentDescriptor> {
    const key = RemoteEnvironmentGateway.DESCRIPTOR_KEY
    if (!this.descriptors.isInFlight(key)) this.descriptors.invalidate(key)
    return this.getDescriptor()
  }

  private loadDescriptor(): Promise<ExecutionEnvironmentDescriptor> {
    const generation = this.descriptorGeneration
    return this.client.getDescriptor().then((descriptor) => {
      // A disconnected socket or a newer remembered descriptor fences late replies.
      if (generation === this.descriptorGeneration) {
        this.connectionDescriptor = descriptor
        this.fixedEnvironmentId = descriptor.environmentId
      }
      return descriptor
    })
  }

  /** Drop cached credential, binding, platform, and Claude account lists. */
  invalidateHostCatalog(): void {
    this.hostCatalog.clear()
  }

  async listProjects(): Promise<ProjectSnapshot[]> {
    return this.client.rpc<ProjectSnapshot[]>('project.list')
  }

  async getProject(projectId: string): Promise<ProjectSnapshot | null> {
    return this.client.rpc<ProjectSnapshot | null>('project.get', { projectId })
  }

  async getSnapshot(): Promise<EnvironmentSnapshot> {
    const snap = await this.client.rpc<{
      environmentId: string
      snapshotSequence: string
      sessions: unknown[]
      capturedAt: number
    }>('session.snapshot')
    const projects = await this.listProjects()
    return {
      environmentId: snap.environmentId,
      snapshotSequence: snap.snapshotSequence,
      capturedAt: snap.capturedAt,
      projects,
      sessions: (snap.sessions as EnvironmentSnapshot['sessions']) ?? [],
      terminals: [],
      pendingInteractions: [],
    }
  }

  /**
   * One-shot poll of the durable environment event log after `afterSequence`
   * (exclusive). Prefer this over `subscribeEvents` when the caller owns the
   * poll loop (e.g. remote chat turn drain → AgentEvent mapping).
   */
  async listEvents(afterSequence = '0'): Promise<EnvironmentEventEnvelope[]> {
    const res = await this.client.rpc<{ events: EnvironmentEventEnvelope[] }>('session.events', {
      afterSequence,
    })
    return Array.isArray(res?.events) ? res.events : []
  }

  /**
   * Head sequence of the durable environment event log (inclusive).
   * Use as the exclusive `afterSequence` for {@link listEvents} so a turn drain
   * starts at the true tail — not the end of the first page (limit 1000).
   */
  async eventHeadSequence(): Promise<string> {
    const snap = await this.client.rpc<{ snapshotSequence?: string }>('session.snapshot', { omitSessions: true })
    const seq = snap?.snapshotSequence
    return typeof seq === 'string' && seq.length > 0 ? seq : '0'
  }

  /** This desktop read the session's latest completion: the node records it for every client, as a phone's read. */
  async markSeen(sessionId: string): Promise<void> {
    await this.client.rpc('client.markSeen', { sessionId })
  }

  /** This desktop marked the latest completion unread: the node clears the receipt for every client. */
  async markUnseen(sessionId: string): Promise<void> {
    await this.client.rpc('client.markUnseen', { sessionId })
  }

  /**
   * Events after `afterSequence`, pushed by the node as they commit
   * (`topic.subscribe`). A stream ends with its socket; this resubscribes
   * from the last frame's cursor once the connection is back — its durable
   * sequence, and the version reached in each session for streaming events —
   * so the caller sees one gapless sequence, or hears through `onResnapshot`
   * which sessions to read again. A stream that opens again is on another
   * socket, whose node holds none of the old one's windows: `onRealign` asks
   * for every followed session to be read again. Transport failures, a
   * forwarding member without its link, and a missed subscribe deadline retry until `shouldStop` says the connection
   * will not come back; any other error ends the iteration.
   */
  async *subscribeEvents(input: SubscribeEventsInput): AsyncIterable<EnvironmentEventEnvelope> {
    const { signal } = input
    let after = input.afterSequence ?? '0'
    let epoch = input.epoch
    const versions: Record<string, number> = { ...input.versions }
    let opened = false
    const topicsNow = () => input.interest?.current() ?? input.topics
    while (!signal?.aborted) {
      const frames: SessionStreamFrame[] = []
      let ended: Error | null = null
      let wake: (() => void) | null = null
      const notify = () => { const w = wake; wake = null; w?.() }
      let stream: TopicStream | null = null
      let stopWatch: (() => void) | undefined
      try {
        const opening = this.client.subscribeEvents(
          {
            afterSequence: after,
            ...(epoch ? { epoch, versions } : {}),
            topics: topicsNow(),
          },
          { onFrame: (frame) => { frames.push(frame); notify() }, onEnd: (err) => { ended = err; notify() },
            onTerminal: input.onTerminal, onDraft: input.onDraft, onTopic: input.onTopic },
        )
        // Watching from before the subscribe: a change made while it is in
        // flight is applied once it opens. If it never opens, the next
        // subscribe reads the set again and catches up from the cursor.
        stopWatch = input.interest?.watch(async (next) => {
          // A failed open belongs to this loop (retry or end). The next open
          // reads the topic set again, so the update has nothing to send.
          let opened: TopicStream
          try {
            opened = await opening
          } catch {
            return
          }
          // `update` sends before it awaits the ack, so the snapshot read can
          // share that round trip. The ack is still awaited before this resolves.
          const pending = opened.update(next)
          input.onUpdateQueued?.(next)
          // A stream that ended meanwhile has nothing to update; the next open carries this set.
          await pending.catch((err: unknown) => { if (!ended) throw err })
        })
        stream = await opening
        if (opened) input.onRealign?.()
        opened = true
      } catch (err) {
        stopWatch?.()
        stream?.close()
        if ((!isTransportFailure(err) && !isRouteUnavailable(err) && !isSubscribeDeadline(err)) || input.shouldStop?.(err as Error)) throw err
        await abortableDelay(RESUBSCRIBE_DELAY_MS, signal)
        continue
      }
      try {
        while (!signal?.aborted) {
          const frame = frames.shift()
          if (frame) {
            input.onFrame?.(frame)
            if (frame.epoch !== epoch) {
              epoch = frame.epoch
              for (const id of Object.keys(versions)) delete versions[id]
            }
            if (frame.resnapshot?.length) input.onResnapshot?.(frame.resnapshot)
            for (const event of frame.events) {
              if (signal?.aborted) return
              if (event.sessionVersion !== undefined) versions[event.aggregateId] = event.sessionVersion
              yield event
            }
            after = frame.sequence
            continue
          }
          if (ended) break
          await new Promise<void>((resolve) => {
            wake = resolve
            signal?.addEventListener('abort', () => resolve(), { once: true })
          })
        }
      } finally {
        stopWatch?.()
        stream?.close()
      }
      if (ended && input.shouldStop?.(ended)) throw ended
    }
  }

  async health() {
    return this.client.health()
  }

  async systemInfo() {
    return this.client.systemInfo()
  }

  async getLiveStatus(options?: EnvironmentStatusRequest) {
    return this.client.liveStatus(options)
  }

  async getUsage(force?: boolean) {
    return this.client.usage(force)
  }

  async getUsageStats(range: import('@superone/shared/usage-stats').UsageCountsQueryRange) {
    return this.client.usageStats(range)
  }

  async openProject(
    path: string,
    name?: string,
    createIfMissing?: boolean,
  ): Promise<ProjectSnapshot> {
    return this.client.rpc('project.open', { path, name, createIfMissing })
  }

  /** Unregister a project on the remote node (does not delete disk files). */
  async removeProject(input: {
    projectId?: string
    path?: string
  }): Promise<ProjectSnapshot> {
    return this.client.rpc('project.remove', input)
  }

  /** Edit Project: rename and/or set workspace folders on the remote node. */
  async updateProject(input: ProjectExtraDirsPatch & {
    projectId?: string
    path?: string
    name?: string
  }): Promise<ProjectSnapshot> {
    return this.client.rpc('project.update', input)
  }

  /** List child directories at an absolute host path (add-project browser). */
  async listHostDir(
    absolutePath: string,
  ): Promise<{ path: string; entries: Array<{ name: string; path: string; type: 'directory' }> }> {
    return this.client.rpc('fs.listDir', { path: absolutePath })
  }

  statTempFile(path: string): Promise<TempFileStatResult> {
    return this.client.rpc(TEMP_FILE_RPC_METHODS.stat, { path })
  }

  readTempFile(input: TempFileReadRequest): Promise<TempFileReadResult> {
    return this.client.rpc(TEMP_FILE_RPC_METHODS.read, input)
  }

  /** Clone a repository on the remote host and register it as a project there. */
  async cloneRepository(input: {
    remoteUrl: string
    parentPath: string
    directoryName?: string
    shallow?: boolean
    /** Reuse an unregistered checkout of the same origin (`reused`), else clone under a free name. */
    ifExists?: 'reuse-or-rename' | 'reuse'
  }): Promise<ClonedProject> {
    return this.client.rpc('git.clone', input)
  }

  /** Update a project's remote-tracking refs (and `<remote>/HEAD`) on the node. */
  async gitFetch(projectId: string, remote = 'origin'): Promise<unknown> {
    return this.client.rpc('git.fetch', { projectId, remote })
  }

  /** `divergence`: also the tracked ref and how many commits are not pushed. */
  async gitStatus(projectId: string, opts?: { cwd?: string; divergence?: boolean; stats?: boolean }): Promise<unknown> {
    return this.client.rpc('git.status', {
      projectId,
      ...(opts?.cwd ? { cwd: opts.cwd } : {}),
      ...(opts?.divergence ? { divergence: true } : {}),
      ...(opts?.stats === false ? { stats: false } : {}),
    })
  }

  async gitHeadWatchStart(projectId: string, opts?: { cwd?: string }): Promise<{ watchId: string } | null> {
    return this.client.rpc<{ watchId: string } | null>('git.headWatchStart', {
      projectId,
      ...(opts?.cwd ? { cwd: opts.cwd } : {}),
    })
  }

  async gitHeadWatchWait(watchId: string, waitMs = 10_000): Promise<{ changed: boolean; closed?: boolean }> {
    return this.client.rpc<{ changed: boolean; closed?: boolean }>('git.headWatchWait', {
      watchId,
      waitMs,
    })
  }

  async gitHeadWatchStop(watchId: string): Promise<void> {
    await this.client.rpc('git.headWatchStop', { watchId }).catch(() => {})
  }

  /** Validate a linked checkout and negotiate checkout-aware file operations. */
  async resolveWorkspaceCwd(projectId: string, cwd: string): Promise<{ cwd: string }> {
    return this.client.rpc('workspace.resolveCwd', { projectId, cwd })
  }

  /** Path inventory for @-mention / file search (not content grep). */
  async workspaceListFiles(
    projectId: string,
    opts?: { relativePath?: string; maxDepth?: number; maxFiles?: number; cwd?: string },
  ): Promise<{ files?: Array<{ path: string; isDirectory: boolean }> }> {
    return this.client.rpc('workspace.listFiles', {
      projectId,
      ...(opts?.cwd ? { cwd: opts.cwd } : {}),
      ...(opts?.relativePath ? { relativePath: opts.relativePath } : {}),
      ...(opts?.maxDepth != null ? { maxDepth: opts.maxDepth } : {}),
      ...(opts?.maxFiles != null ? { maxFiles: opts.maxFiles } : {}),
    })
  }

  /** Node-local Claude skills + slash commands (user + project). */
  async workspaceListSkills(projectId: string, cwd?: string): Promise<{
    skills?: Array<{
      name: string
      description: string
      argumentHint: string
      isSkill: boolean
      scope?: string
    }>
    commands?: Array<{
      name: string
      description: string
      argumentHint: string
      isSkill: boolean
      scope?: string
    }>
  }> {
    return this.client.rpc('workspace.listSkills', { projectId, ...(cwd ? { cwd } : {}) })
  }

  /** Node-local installed Claude plugins for a project. */
  async pluginsList(projectId: string): Promise<{
    plugins?: Array<Record<string, unknown>>
    provider?: string
  }> {
    return this.client.rpc('plugins.list', { projectId, provider: 'claude' })
  }

  async pluginsGet(
    projectId: string,
    key: string,
  ): Promise<{ plugin?: unknown; provider?: string }> {
    return this.client.rpc('plugins.get', { projectId, provider: 'claude', key })
  }

  async pluginsReadFile(
    projectId: string,
    key: string,
    relativePath: string,
  ): Promise<{ content?: string; provider?: string }> {
    return this.client.rpc('plugins.readFile', {
      projectId,
      provider: 'claude',
      key,
      relativePath,
    })
  }

  async pluginsDelete(
    projectId: string,
    key: string,
    scope: 'user' | 'project',
  ): Promise<{ ok?: boolean; provider?: string }> {
    return this.client.rpc('plugins.delete', {
      projectId,
      provider: 'claude',
      key,
      scope,
    })
  }

  async pluginsSetEnabled(
    projectId: string,
    key: string,
    scope: 'user' | 'project',
    enabled: boolean,
  ): Promise<{ ok?: boolean; provider?: string }> {
    return this.client.rpc('plugins.setEnabled', { projectId, provider: 'claude', key, scope, enabled })
  }

  async pluginsInstall(
    projectId: string,
    key: string,
    scope: 'user' | 'project',
  ): Promise<{ ok?: boolean; provider?: string }> {
    return this.client.rpc('plugins.install', {
      projectId,
      provider: 'claude',
      key,
      scope,
    })
  }

  async pluginsUpdate(
    projectId: string,
    key: string,
    scope: 'user' | 'project',
  ): Promise<{ ok?: boolean; provider?: string }> {
    return this.client.rpc('plugins.update', {
      projectId,
      provider: 'claude',
      key,
      scope,
    })
  }

  async pluginsListMarketplace(projectId: string): Promise<{
    plugins?: Array<Record<string, unknown>>
    provider?: string
  }> {
    return this.client.rpc('plugins.listMarketplace', { projectId, provider: 'claude' })
  }

  async pluginsAddMarketplace(
    projectId: string,
    source: string,
    scope: 'user' | 'project',
  ): Promise<unknown> {
    return this.client.rpc('plugins.addMarketplace', {
      projectId,
      provider: 'claude',
      source,
      scope,
    })
  }

  async pluginsRemoveMarketplace(
    projectId: string,
    name: string,
    scope: 'user' | 'project' | 'local' | 'official',
  ): Promise<unknown> {
    return this.client.rpc('plugins.removeMarketplace', {
      projectId,
      provider: 'claude',
      name,
      scope,
    })
  }

  /** Refresh the node's own clone of a marketplace. */
  async pluginsUpdateMarketplace(projectId: string, name: string): Promise<unknown> {
    return this.client.rpc('plugins.updateMarketplace', { projectId, provider: 'claude', name })
  }

  async pluginsReadMarketplace(projectId: string, marketplace: string, name: string): Promise<{ plugin?: unknown }> {
    return this.client.rpc('plugins.readMarketplace', { projectId, provider: 'claude', marketplace, name })
  }

  async pluginsReadMarketplaceFile(
    projectId: string,
    marketplace: string,
    name: string,
    relativePath: string,
  ): Promise<{ content?: string }> {
    return this.client.rpc('plugins.readMarketplaceFile', { projectId, provider: 'claude', marketplace, name, relativePath })
  }

  /** Node-local Claude agent catalog (user + project + plugins). */
  async agentsList(projectId: string): Promise<{
    agents?: Array<{
      name: string
      description: string
      model?: string
      source: string
      scope: 'user' | 'project'
    }>
  }> {
    return this.client.rpc('agents.list', { projectId })
  }

  async agentsReadFile(projectId: string, name: string): Promise<{ content?: string | null }> {
    return this.client.rpc('agents.readFile', { projectId, name })
  }

  /** Node-local hooks from user/project/local settings.json. */
  async hooksList(projectId: string): Promise<{ hooks?: Array<Record<string, unknown>> }> {
    return this.client.rpc('hooks.list', { projectId })
  }

  async hooksSave(
    projectId: string,
    payload: unknown,
    replaceId?: string,
  ): Promise<{ ok?: boolean }> {
    return this.client.rpc('hooks.save', {
      projectId,
      payload,
      ...(replaceId ? { replaceId } : {}),
    })
  }

  async hooksDelete(projectId: string, id: string): Promise<{ ok?: boolean }> {
    return this.client.rpc('hooks.delete', { projectId, id })
  }

  async gitDiff(projectId: string, opts?: { staged?: boolean; path?: string; cwd?: string }): Promise<unknown> {
    return this.client.rpc('git.diff', { projectId, ...opts })
  }

  async gitBranches(projectId: string, opts?: { cwd?: string }): Promise<unknown> {
    return this.client.rpc('git.branches', {
      projectId,
      ...(opts?.cwd ? { cwd: opts.cwd } : {}),
    })
  }

  async gitInit(projectId: string): Promise<unknown> {
    return this.client.rpc('git.init', { projectId })
  }

  async gitWorktrees(projectId: string): Promise<unknown> {
    return this.client.rpc('git.worktrees', { projectId })
  }

  async gitMentionRefs(
    projectId: string,
    kind: GitMentionRefKind,
    query: string,
    opts?: { cwd?: string },
  ): Promise<unknown> {
    return this.client.rpc('git.mentionRefs', {
      projectId,
      kind,
      query,
      ...(opts?.cwd ? { cwd: opts.cwd } : {}),
    })
  }

  async gitMentionCapabilities(projectId: string, opts?: { cwd?: string }): Promise<unknown> {
    return this.client.rpc('git.mentionCapabilities', {
      projectId,
      ...(opts?.cwd ? { cwd: opts.cwd } : {}),
    })
  }

  async gitRefStates(
    projectId: string,
    repoIdentity: string | null | undefined,
    refs: ReadonlyArray<{ kind: 'issue' | 'pr'; number: string }>,
    opts?: { cwd?: string },
  ): Promise<unknown> {
    return this.client.rpc('git.refStates', {
      projectId,
      repoIdentity: repoIdentity ?? null,
      refs,
      ...(opts?.cwd ? { cwd: opts.cwd } : {}),
    })
  }

  async gitSwitchBranch(
    projectId: string,
    branch: string,
    opts?: { create?: boolean; cwd?: string },
  ): Promise<unknown> {
    const method = opts?.create ? 'git.createBranch' : 'git.switchBranch'
    return this.client.rpc(method, {
      projectId,
      branch,
      ...(opts?.cwd ? { cwd: opts.cwd } : {}),
    })
  }

  async gitWorktreeActivate(
    projectId: string,
    input: {
      baseBranch: string
      mode: 'branch' | 'attach' | 'detach'
      branchName?: string
      carryLocalChanges?: boolean
      ifExists?: 'fail' | 'recreate-clean'
    },
    commandKey?: string,
  ): Promise<unknown> {
    return this.client.rpc('git.worktreeActivate', { projectId, ...input }, undefined, commandKey)
  }

  /**
   * Remove a collaboration checkout after session creation was rejected.
   * `commandKey` is the rollback's own idempotency key; `grantId` names the
   * activate receipt (`collab-wt:<grantId>`) the node deletes with the tree.
   */
  async gitWorktreeRollback(
    projectId: string,
    input: { path: string; branchName?: string; grantId: string },
    commandKey?: string,
  ): Promise<unknown> {
    return this.client.rpc('git.worktreeRollback', { projectId, ...input }, undefined, commandKey)
  }

  async gitWorktreeCheckedOutBranches(projectId: string): Promise<unknown> {
    return this.client.rpc('git.worktreeCheckedOutBranches', { projectId })
  }

  async gitWorktreeAssignBranch(
    projectId: string,
    worktreePath: string,
    name: string,
  ): Promise<unknown> {
    return this.client.rpc('git.worktreeAssignBranch', { projectId, worktreePath, name })
  }

  async gitWorktreeHandoff(projectId: string, worktreePath: string): Promise<unknown> {
    return this.client.rpc('git.worktreeHandoff', { projectId, worktreePath })
  }

  async gitWorktreeHandoffPreview(projectId: string, worktreePath: string): Promise<unknown> {
    return this.client.rpc('git.worktreeHandoffPreview', { projectId, worktreePath })
  }

  gitBranchTips(projectId: string): Promise<{ branches: BranchTip[] }> {
    return this.client.rpc('git.branchTips', { projectId })
  }

  gitRemotes(projectId: string): Promise<{ remotes: GitRemote[] }> {
    return this.client.rpc('git.remotes', { projectId })
  }

  gitRemoteBranches(projectId: string, remote: string): Promise<{ branches: RemoteBranchTip[]; fetchedAt?: number }> {
    return this.client.rpc('git.remoteBranches', { projectId, remote })
  }

  gitBundleHaves(projectId: string): Promise<{ haves: string[] }> {
    return this.client.rpc('git.bundleHaves', { projectId })
  }

  gitRevList(projectId: string, branch: string, skip: number, maxCount: number): Promise<{ commits: string[] }> {
    return this.client.rpc('git.revList', { projectId, branch, skip, maxCount })
  }

  gitPresentCommits(projectId: string, commits: string[]): Promise<{ present: string[] }> {
    return this.client.rpc('git.presentCommits', { projectId, commits })
  }

  gitBranchRelations(
    projectId: string,
    items: Array<{ localName: string; head: string }>,
  ): Promise<{ relations: Array<{ relation: BranchRelation; behind?: number; ahead?: number }> }> {
    return this.client.rpc('git.branchRelations', { projectId, items })
  }

  gitUploadBundle(input: { projectId: string; uploadId: string; offset: number; chunk: string }): Promise<{ size: number }> {
    return this.client.rpc('git.uploadBundle', input)
  }

  gitApplyIncomingBranch(input: {
    projectId: string
    upload: { uploadId: string; size: number } | null
    localName: string
    head: string
    snapshot: string | null
    onDiverged?: 'stop' | 'overwrite'
    createOnly?: boolean
    upstream?: { remote: string; ref: string }
  }): Promise<BranchImportResult> {
    return this.client.rpc('git.applyIncomingBranch', input)
  }

  gitExportBundle(input: {
    projectId: string
    path?: string
    branch?: string
    haves: string[]
    includeWorkingTree: boolean
  }): Promise<GitBundleExportResult> {
    return this.client.rpc('git.exportBundle', input)
  }

  async sessionSetCwd(input: {
    sessionId: string
    cwd: string | null
    leaseId: string
    generation: string
  }): Promise<unknown> {
    return this.client.rpc('session.setCwd', input)
  }

  /**
   * Persist durable per-session turn defaults on the node (model/effort/…).
   * Subsequent session.send without those options uses the stored values.
   */
  async sessionPatchSettings(input: {
    sessionId: string
    permissionMode?: string | null
    sandboxMode?: string | null
    model?: string | null
    effort?: string | null
    apiProviderId?: string | null
    leaseId?: string
    generation?: string
  }): Promise<unknown> {
    const { sessionId, leaseId, generation, ...settings } = input
    if (!leaseId) {
      throw new Error('session.patchSettings requires a control lease on remote nodes')
    }
    return this.client.rpc('session.patchSettings', {
      sessionId,
      leaseId,
      generation,
      settings,
    })
  }

  // --- Provider credentials (node-local store) ---

  async providerListCredentials(): Promise<unknown> {
    return this.hostCatalog.get('credentials', () => this.client.rpc('provider.listCredentials', {}))
  }

  /** Claude subscription accounts on this node. They are not the controller's logins. */
  async claudeListAccounts(force = false): Promise<unknown> {
    return this.hostCatalog.get(
      'claude-accounts',
      () => this.client.rpc('claude.listAccounts', force ? { force: true } : {}),
      force ? { force: true } : undefined,
    )
  }

  async claudeSetDefaultAccount(credentialDir: string | null): Promise<void> {
    await this.client.rpc('claude.setDefaultAccount', { credentialDir })
    this.invalidateHostCatalog()
  }

  async providerGetCredentialDecrypted(id: string): Promise<unknown> {
    return this.client.rpc('provider.getCredentialDecrypted', { id })
  }

  async providerCreateCredential(input: Record<string, unknown>): Promise<unknown> {
    const result = await this.client.rpc('provider.createCredential', input)
    this.invalidateHostCatalog()
    return result
  }

  async providerUpdateCredential(input: Record<string, unknown>): Promise<unknown> {
    const result = await this.client.rpc('provider.updateCredential', input)
    this.invalidateHostCatalog()
    return result
  }

  async providerDeleteCredential(id: string): Promise<unknown> {
    const result = await this.client.rpc('provider.deleteCredential', { id })
    this.invalidateHostCatalog()
    return result
  }

  // --- Skills / MCP resource management (node disk via skills.* / mcp.*) ---

  async skillsList(projectId: string, provider: ResourceProvider = 'claude'): Promise<unknown> {
    return this.client.rpc('skills.list', { projectId, provider })
  }

  async skillsGet(
    projectId: string,
    name: string,
    opts?: { sourcePath?: string; provider?: ResourceProvider },
  ): Promise<unknown> {
    return this.client.rpc('skills.get', {
      projectId,
      name,
      provider: opts?.provider ?? 'claude',
      ...(opts?.sourcePath ? { sourcePath: opts.sourcePath } : {}),
    })
  }

  async skillsReadFile(
    projectId: string,
    skillName: string,
    relativePath: string,
    opts?: { sourcePath?: string; provider?: ResourceProvider },
  ): Promise<unknown> {
    return this.client.rpc('skills.readFile', {
      projectId,
      skillName,
      relativePath,
      provider: opts?.provider ?? 'claude',
      ...(opts?.sourcePath ? { sourcePath: opts.sourcePath } : {}),
    })
  }

  async skillsDelete(
    projectId: string,
    sourcePath: string,
    provider: ResourceProvider = 'claude',
  ): Promise<unknown> {
    return this.client.rpc('skills.delete', { projectId, sourcePath, provider })
  }

  async skillsInstall(
    projectId: string,
    input: {
      scope: 'user' | 'project'
      name: string
      files: Record<string, string>
      provider?: ResourceProvider
    },
  ): Promise<unknown> {
    return this.client.rpc('skills.install', {
      projectId,
      scope: input.scope,
      name: input.name,
      files: input.files,
      provider: input.provider ?? 'claude',
    })
  }

  async mcpList(projectId: string, provider: ResourceProvider): Promise<unknown> {
    return this.client.rpc('mcp.list', { projectId, provider })
  }

  async mcpSave(
    projectId: string,
    input: {
      provider: ResourceProvider
      name: string
      scope: 'user' | 'project'
      config: Record<string, unknown>
    },
  ): Promise<unknown> {
    return this.client.rpc('mcp.save', {
      projectId,
      provider: input.provider,
      name: input.name,
      scope: input.scope,
      config: input.config,
    })
  }

  async mcpToggle(
    projectId: string,
    input: {
      provider: ResourceProvider
      name: string
      scope: 'user' | 'project'
      disabled: boolean
    },
  ): Promise<unknown> {
    return this.client.rpc('mcp.toggle', {
      projectId,
      provider: input.provider,
      name: input.name,
      scope: input.scope,
      disabled: input.disabled,
    })
  }

  async mcpDelete(
    projectId: string,
    input: {
      provider: ResourceProvider
      name: string
      scope: 'user' | 'project'
    },
  ): Promise<unknown> {
    return this.client.rpc('mcp.delete', {
      projectId,
      provider: input.provider,
      name: input.name,
      scope: input.scope,
    })
  }

  async providerListBindings(): Promise<unknown> {
    return this.hostCatalog.get('bindings', () => this.client.rpc('provider.listBindings', {}))
  }

  async providerSetBinding(binding: Record<string, unknown>): Promise<unknown> {
    const result = await this.client.rpc('provider.setBinding', binding)
    this.invalidateHostCatalog()
    return result
  }

  async providerClearBinding(consumer: string): Promise<unknown> {
    const result = await this.client.rpc('provider.clearBinding', { consumer })
    this.invalidateHostCatalog()
    return result
  }

  async providerListCustomPlatforms(): Promise<unknown> {
    return this.hostCatalog.get('platforms', () => this.client.rpc('provider.listCustomPlatforms', {}))
  }

  async providerUpsertCustomPlatform(def: Record<string, unknown>): Promise<unknown> {
    const result = await this.client.rpc('provider.upsertCustomPlatform', def)
    this.invalidateHostCatalog()
    return result
  }

  async providerDeleteCustomPlatform(id: string): Promise<unknown> {
    const result = await this.client.rpc('provider.deleteCustomPlatform', { id })
    this.invalidateHostCatalog()
    return result
  }

  /** A desktop node keeps its keys: its descriptor leaves `provider.exportBundle` out. */
  async providerExportBundle(): Promise<unknown> {
    const capabilities = this.cachedDescriptor?.capabilities
    if (capabilities && !servesMethod(capabilities, 'provider.exportBundle')) {
      throw Object.assign(new Error('This host does not share its provider keys; pull is unavailable'), { code: 'failed_precondition' })
    }
    return this.client.rpc('provider.exportBundle', {})
  }

  async providerImportBundle(
    bundle: unknown,
    opts?: { replaceAll?: boolean },
  ): Promise<unknown> {
    const result = await this.client.rpc('provider.importBundle', { bundle, replaceAll: opts?.replaceAll === true })
    this.invalidateHostCatalog()
    return result
  }

  async providerListModels(input: {
    harness: string
    apiProviderId?: string | null
    force?: boolean
  }): Promise<unknown> {
    return this.client.rpc('provider.listModels', {
      harness: input.harness,
      apiProviderId: input.apiProviderId ?? null,
      ...(input.force ? { force: true } : {}),
    })
  }

  /**
   * Node-side CONNECT_* replacement: models + skills/commands/agents/prompts.
   * Does not use desktop harness_resource_cache.
   */
  async harnessResources(input: {
    projectId: string
    harnessId?: string
    apiProviderId?: string | null
    force?: boolean
  }): Promise<unknown> {
    return this.client.rpc('harness.resources', {
      projectId: input.projectId,
      harnessId: input.harnessId,
      apiProviderId: input.apiProviderId ?? null,
      ...(input.force ? { force: true } : {}),
    })
  }

  /** Alias for {@link harnessResources}. */
  async harnessConnect(input: {
    projectId: string
    harnessId?: string
    apiProviderId?: string | null
  }): Promise<unknown> {
    return this.client.rpc('harness.connect', {
      projectId: input.projectId,
      harnessId: input.harnessId,
      apiProviderId: input.apiProviderId ?? null,
    })
  }

  // --- Session-layer provider profiles (session_providers) ---

  /** Agents this node can actually launch — the ids its session_collab_request validates against. */
  mentionCatalog(projectId: string): Promise<import('@superone/shared/mention-catalog').MentionCatalog> {
    return this.client.rpc('workspace.mentionCatalog', { projectId })
  }

  async collaborationListProfiles(force = false): Promise<unknown> {
    return this.client.rpc('collaboration.listProfiles', force ? { force: true } : {})
  }

  async collaborationLinkExternalPeer(input: {
    sessionId: string
    peerSessionId: string
    grantId: string
    leaseId: string
    generation: string
  }): Promise<unknown> {
    return this.client.rpc('collaboration.linkExternalPeer', input)
  }

  async sessionProvidersList(harnessId?: string): Promise<unknown> {
    return this.client.rpc('sessionProviders.list', harnessId ? { harnessId } : {})
  }

  async sessionProvidersGet(id: string): Promise<unknown> {
    return this.client.rpc('sessionProviders.get', { id })
  }

  async sessionProvidersGetBase(harnessId: string): Promise<unknown> {
    return this.client.rpc('sessionProviders.getBase', { harnessId })
  }

  async sessionProvidersCreate(input: {
    harnessId: string
    name: string
    config?: unknown
    id?: string
  }): Promise<unknown> {
    return this.client.rpc('sessionProviders.create', input)
  }

  async sessionProvidersUpdate(
    id: string,
    patch: { name?: string; config?: unknown },
  ): Promise<unknown> {
    return this.client.rpc('sessionProviders.update', { id, ...patch })
  }

  async sessionProvidersDelete(id: string): Promise<unknown> {
    return this.client.rpc('sessionProviders.delete', { id })
  }

  // --- Node agent settings (SUPERONE_NODE_HOME config.json) ---

  async settingsGet(): Promise<unknown> {
    return this.client.rpc('settings.get', {})
  }

  async settingsPatch(patch: Record<string, unknown>): Promise<unknown> {
    return this.client.rpc('settings.patch', { patch })
  }

  /** Linux bwrap/socat probe + capability booleans. */
  async sandboxProbe(): Promise<unknown> {
    return this.client.rpc('sandbox.probe', {})
  }

  // --- Automations (node-owned scheduler; local desktop keeps in-process service) ---

  async automationList(projectId: string): Promise<unknown> {
    return this.client.rpc('automation.list', { projectId })
  }

  callAutomation<M extends import('@superone/shared/environment/automation-rpc').AutomationCallMethod>(method: M, input: import('@superone/shared/environment/automation-rpc').AutomationCallMethods[M]['input']): Promise<import('@superone/shared/environment/automation-rpc').AutomationCallMethods[M]['result']> {
    return this.client.rpc(method, input)
  }

  callWebhook<M extends import('@superone/shared/environment/webhook-rpc').WebhookCallMethod>(method: M, input: import('@superone/shared/environment/webhook-rpc').WebhookCallMethods[M]['input']): Promise<import('@superone/shared/environment/webhook-rpc').WebhookCallMethods[M]['result']> {
    return this.client.rpc(method, input)
  }

  async automationCreate(input: {
    projectId: string
    name: string
    prompt: string
    agentConfig: unknown
    schedule: unknown
  }): Promise<unknown> {
    return this.client.rpc('automation.create', input)
  }

  async automationUpdate(input: {
    automationId: string
    projectId?: string
    name?: string
    prompt?: string
    agentConfig?: unknown
    schedule?: unknown
    enabled?: boolean
  }): Promise<unknown> {
    return this.client.rpc('automation.update', input)
  }

  async automationDelete(input: { automationId: string; projectId?: string }): Promise<unknown> {
    return this.client.rpc('automation.delete', input)
  }

  async automationRunNow(input: { automationId: string; projectId?: string }): Promise<unknown> {
    return this.client.rpc('automation.runNow', input)
  }

  // --- Codex admin (node codex.* RPC; never touches local project FS) ---

  async codexGetAuthStatus(projectId: string): Promise<unknown> {
    return this.client.rpc('codex.getAuthStatus', { projectId })
  }

  async codexSetAuth(
    projectId: string,
    request: { mode: string; apiKey?: string },
  ): Promise<unknown> {
    return this.client.rpc('codex.setAuth', { projectId, ...request })
  }

  async codexListAccounts(projectId: string): Promise<unknown> {
    return this.client.rpc('codex.listAccounts', { projectId })
  }

  async codexRemoveAccount(projectId: string, apiProviderId: string): Promise<unknown> {
    return this.client.rpc('codex.removeAccount', { projectId, apiProviderId })
  }

  async codexSetDefaultAccount(projectId: string, accountId: string): Promise<unknown> {
    return this.client.rpc('codex.setDefaultAccount', { projectId, accountId })
  }

  async codexGetAccountStatus(projectId: string, apiProviderId?: string | null): Promise<unknown> {
    return this.client.rpc('codex.getAccountStatus', { projectId, apiProviderId })
  }

  async codexAccountLoginStart(projectId: string, accountId?: string): Promise<unknown> {
    return this.client.rpc('codex.accountLoginStart', { projectId, accountId })
  }

  async codexAccountLoginCancel(loginId: string): Promise<unknown> {
    return this.client.rpc('codex.accountLoginCancel', { loginId })
  }

  async codexAccountLogout(projectId: string, apiProviderId?: string | null): Promise<unknown> {
    return this.client.rpc('codex.accountLogout', { projectId, apiProviderId })
  }

  async codexGetRateLimits(
    projectId: string,
    apiProviderId?: string | null,
    force = false,
    preferCached = false,
  ): Promise<unknown> {
    return this.client.rpc('codex.getRateLimits', {
      projectId,
      apiProviderId: apiProviderId ?? null,
      ...(force ? { force: true } : {}),
      ...(preferCached ? { preferCached: true } : {}),
    })
  }

  async codexGetAccountUsage(
    projectId: string,
    apiProviderId?: string | null,
    threadId?: string | null,
    force = false,
    preferCached = false,
  ): Promise<unknown> {
    return this.client.rpc('codex.getAccountUsage', {
      projectId,
      apiProviderId: apiProviderId ?? null,
      threadId: threadId ?? null,
      ...(force ? { force: true } : {}),
      ...(preferCached ? { preferCached: true } : {}),
    })
  }

  async codexGetServerDiagnostics(
    projectId: string,
    apiProviderId?: string | null,
  ): Promise<unknown> {
    return this.client.rpc('codex.getServerDiagnostics', {
      projectId,
      apiProviderId: apiProviderId ?? null,
    })
  }

  async codexGetConfigRequirements(
    projectId: string,
    apiProviderId?: string | null,
  ): Promise<unknown> {
    return this.client.rpc('codex.getConfigRequirements', {
      projectId,
      apiProviderId: apiProviderId ?? null,
    })
  }

  async codexConsumeRateLimitReset(
    projectId: string,
    apiProviderId?: string | null,
    creditId?: string | null,
  ): Promise<unknown> {
    return this.client.rpc('codex.consumeRateLimitReset', {
      projectId,
      apiProviderId: apiProviderId ?? null,
      creditId: creditId ?? null,
    })
  }

  async codexLoginMcpOauth(
    projectId: string,
    serverName: string,
    apiProviderId?: string | null,
    options?: CodexMcpOauthLoginOptions,
  ): Promise<CodexMcpOauthLoginStart | CodexMcpOauthLoginResult> {
    return this.client.rpc('codex.loginMcpOauth', {
      projectId,
      serverName,
      apiProviderId: apiProviderId ?? null,
      options,
    })
  }

  /** Hands the browser's loopback callback (null: none was caught) to the node's waiting MCP sign-in. */
  async codexCompleteMcpOauth(loginId: string, callbackUrl: string | null): Promise<CodexMcpOauthLoginResult> {
    return this.client.rpc('codex.completeMcpOauth', { loginId, callbackUrl })
  }

  async codexDetectExternalAgent(
    projectId: string,
    apiProviderId?: string | null,
  ): Promise<unknown> {
    return this.client.rpc('codex.detectExternalAgent', {
      projectId,
      apiProviderId: apiProviderId ?? null,
    })
  }

  async codexImportExternalAgent(
    projectId: string,
    items: unknown[],
    apiProviderId?: string | null,
  ): Promise<unknown> {
    return this.client.rpc('codex.importExternalAgent', {
      projectId,
      items,
      apiProviderId: apiProviderId ?? null,
    })
  }

  async codexPluginsList(
    projectId: string,
    opts?: { marketplace?: boolean; apiProviderId?: string | null },
  ): Promise<unknown> {
    return this.client.rpc('codex.plugins.list', {
      projectId,
      marketplace: opts?.marketplace === true,
      apiProviderId: opts?.apiProviderId ?? null,
    })
  }

  async codexPluginsInstall(
    projectId: string,
    key: string,
    apiProviderId?: string | null,
  ): Promise<unknown> {
    return this.client.rpc('codex.plugins.install', {
      projectId,
      key,
      apiProviderId: apiProviderId ?? null,
    })
  }

  async codexPluginsUninstall(
    projectId: string,
    key: string,
    apiProviderId?: string | null,
  ): Promise<unknown> {
    return this.client.rpc('codex.plugins.uninstall', {
      projectId,
      key,
      apiProviderId: apiProviderId ?? null,
    })
  }

  async codexMarketplaceAdd(
    projectId: string,
    request: { source: string; refName?: string; sparsePaths?: string[] },
    apiProviderId?: string | null,
  ): Promise<unknown> {
    return this.client.rpc('codex.marketplace.add', {
      projectId,
      ...request,
      apiProviderId: apiProviderId ?? null,
    })
  }

  async codexMarketplaceRemove(
    projectId: string,
    marketplaceName: string,
    apiProviderId?: string | null,
  ): Promise<unknown> {
    return this.client.rpc('codex.marketplace.remove', {
      projectId,
      marketplaceName,
      apiProviderId: apiProviderId ?? null,
    })
  }

  async codexMarketplaceUpgrade(
    projectId: string,
    marketplaceName?: string,
    apiProviderId?: string | null,
  ): Promise<unknown> {
    return this.client.rpc('codex.marketplace.upgrade', {
      projectId,
      ...(marketplaceName ? { marketplaceName } : {}),
      apiProviderId: apiProviderId ?? null,
    })
  }

  private createSessionGateway(): SessionGateway {
    return {
      load: (input) => {
        this.assertEnv(input.session.environmentId)
        return this.client.rpc<SessionLoadResult>('session.load', {
          sessionId: input.session.sessionId,
          ...(input.before != null ? { before: input.before } : {}),
          ...(input.limit !== undefined ? { limit: input.limit } : {}),
          ...(input.full ? { full: true } : {}),
          ...(input.anchorId !== undefined ? { anchorId: input.anchorId } : {}),
          ...(input.direction !== undefined ? { direction: input.direction } : {}),
        })
      },
      transcriptWindow: (input) => {
        this.assertEnv(input.session.environmentId)
        const { session, ...request } = input
        return this.client.rpc<TranscriptWindowResult>('session.transcriptWindow', { sessionId: session.sessionId, ...request })
      },
      toolChunk: ({ session, ...input }) => {
        this.assertEnv(session.environmentId)
        return this.client.rpc<string>('session.toolChunk', { sessionId: session.sessionId, ...input })
      },
      transcriptFold: (input) => {
        this.assertEnv(input.session.environmentId)
        const { session, ...request } = input
        return this.client.rpc<TranscriptFoldResult>(TRANSCRIPT_FOLD_METHOD, { sessionId: session.sessionId, ...request })
      },
      subscribeDetail: (input) => {
        this.assertEnv(input.session.environmentId)
        return this.client.subscribeDetail({ sessionId: input.session.sessionId, detailRef: input.detailRef, subscriptionId: input.subscriptionId, chunkedSnapshot: input.chunkedSnapshot }, input.onUpdate)
      },
      unsubscribeDetail: async (input) => {
        this.assertEnv(input.session.environmentId)
        await this.client.unsubscribeDetail({ sessionId: input.session.sessionId, subscriptionId: input.subscriptionId })
      },
      getMetadataBatch: async refs => {
        for (const ref of refs) this.assertEnv(ref.environmentId)
        return this.client.rpc('session.linkMetadata', { sessionIds: refs.map(ref => ref.sessionId) })
      },
      archive: request => this.client.rpc('session.archive', request),
      create: async (input: CreateSessionInput) => {
        this.assertEnv(input.project.environmentId)
        const result = await this.client.rpc<{ sessionId: string }>('session.create', {
          projectId: input.project.projectId,
          harnessId: (input.options?.harnessId as string) ?? undefined,
          providerId: input.providerId,
          title: input.title,
          ...(input.cwd ? { cwd: input.cwd } : {}),
          ...(input.systemPromptAppend ? { systemPromptAppend: input.systemPromptAppend } : {}),
          ...(input.externalParent ? { externalParent: input.externalParent } : {}),
          ...(input.bot ? { bot: input.bot } : {}),
          ...(input.continuesFrom ? { continuesFrom: input.continuesFrom } : {}),
          ...(input.options ? { options: input.options } : {}),
        }, undefined, input.commandKey)
        return { sessionId: result.sessionId }
      },
      get: async (ref: SessionRef, options?: { includeTranscript?: boolean }) => {
        this.assertEnv(ref.environmentId)
        return this.client.rpc('session.get', { sessionId: ref.sessionId, ...options })
      },
      list: async (project: ProjectRef, options: ListSessionsOptions) => {
        this.assertEnv(project.environmentId)
        const parentSessionId = options.parentSessionId?.trim() || ''
        return this.client.rpc('session.list', {
          projectId: project.projectId,
          limit: options.limit,
          offset: options.offset,
          ...(options.rootsOnly ? { rootsOnly: true } : {}),
          ...(parentSessionId ? { parentSessionId } : {}),
          ...(options.listedOnly ? { listedOnly: true } : {}),
        })
      },
      listPinned: async (environmentId: string, options) => {
        this.assertEnv(environmentId)
        const rows = await this.client.rpc<unknown[]>('session.listPinned', {
          ...(options?.limit != null ? { limit: options.limit } : {}),
        })
        return Array.isArray(rows) ? rows : []
      },
      listSettled: async (environmentId: string, options) => {
        this.assertEnv(environmentId)
        // Pass the payload through. A current node returns `{ sessions, total }`;
        // an older one returns the row array. Dropping a non-array would hide the total.
        return this.client.rpc<unknown[] | { sessions: unknown[]; total: number }>('session.listSettled', {
          ...(options?.limit != null ? { limit: options.limit } : {}),
          ...(options?.offset != null ? { offset: options.offset } : {}),
          ...(options?.projectPath ? { projectPath: options.projectPath } : {}),
        })
      },
      searchTitle: async (environmentId, query, options) => {
        this.assertEnv(environmentId)
        const rows = await this.client.rpc<unknown[]>('session.searchTitle', {
          query,
          ...(options?.limit != null ? { limit: options.limit } : {}),
          ...(options?.projectPaths && options.projectPaths.length > 0
            ? { projectPaths: options.projectPaths }
            : {}),
          ...(options?.matchTags ? { matchTags: true } : {}),
        })
        return Array.isArray(rows) ? rows : []
      },
      listMessages: async (input) => {
        this.assertEnv(input.session.environmentId)
        return this.client.rpc<SessionMessagesListResult>('session.messages.list', {
          sessionId: input.sessionId || input.session.sessionId,
          ...(input.cursor !== undefined ? { cursor: input.cursor } : {}),
          ...(input.limit !== undefined ? { limit: input.limit } : {}),
        })
      },
      send: async (input: SendMessageInput) => {
        this.assertEnv(input.session.environmentId)
        // Unique once per logical send — never derive from text length/content.
        const clientMessageId = input.clientMessageId || randomUUID()
        // The host dedupes by message id, so the RPC's idempotency key is the
        // client's per-call attempt key: its transport retries reuse it, while
        // a Resend of a row that failed after acceptance reaches the host's
        // send again and its guard holds a taken message.
        await this.client.rpc(
          'session.send',
          {
            sessionId: input.session.sessionId,
            text: input.text,
            leaseId: input.leaseId,
            generation: input.generation,
            clientMessageId,
            ...(input.options && Object.keys(input.options).length > 0
              ? { options: input.options }
              : {}),
          },
        )
      },
      patchSettings: async (input) => {
        this.assertEnv(input.session.environmentId)
        const { session, leaseId, generation, ...patch } = input
        if (!leaseId) {
          throw new Error('session.patchSettings requires a control lease on remote nodes')
        }
        return this.client.rpc('session.patchSettings', {
          sessionId: session.sessionId,
          leaseId,
          generation,
          settings: Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined)),
        })
      },
      modUi: async ({ session, op, request, leaseId, generation }) => {
        this.assertEnv(session.environmentId)
        return this.client.rpc('session.modUi', {
          sessionId: session.sessionId,
          op,
          request,
          ...(leaseId ? { leaseId, generation } : {}),
        })
      },
      interrupt: async (ref: SessionRef, control: MutatingControlContext) => {
        this.assertEnv(ref.environmentId)
        return this.client.rpc<import('@superone/shared/environment').SessionInterruptReceipt>('session.interrupt', {
          sessionId: ref.sessionId,
          leaseId: control.leaseId,
          generation: control.generation,
        })
      },
      close: async (ref: SessionRef, control?: MutatingControlContext) => {
        this.assertEnv(ref.environmentId)
        if (!control?.leaseId) {
          throw Object.assign(new Error('lease required to close session'), { code: 'lease_required' })
        }
        await this.client.rpc('session.close', {
          sessionId: ref.sessionId,
          leaseId: control.leaseId,
          generation: control.generation,
        })
      },
      acquireControl: async (input: LeaseAcquireInput & { resource: SessionRef }) => {
        this.assertEnv(input.resource.environmentId)
        return this.client.rpc<ControlLease>('session.acquireControl', {
          sessionId: input.resource.sessionId,
          ttlMs: input.ttlMs,
          ...(input.reclaim ? { reclaim: true } : {}),
          ...(input.delegate ? { delegate: input.delegate } : {}),
          ...(input.yields ? { yields: true } : {}),
        })
      },
      renewControl: async (input: LeaseRenewInput) => {
        return this.client.rpc<ControlLease>('session.renewControl', {
          leaseId: input.leaseId,
          generation: input.generation,
          ttlMs: input.ttlMs,
        })
      },
      releaseControl: async (input: LeaseReleaseInput) => {
        await this.client.rpc('session.releaseControl', {
          leaseId: input.leaseId,
          generation: input.generation,
        })
      },
    }
  }

  /**
   * Rename a session title on the node (no lease required).
   * @param source `'user'` locks out agent renames; `'agent'` is rejected when locked.
   */
  async renameSession(
    sessionId: string,
    title: string,
    source: 'user' | 'agent' = 'user',
  ): Promise<unknown> {
    return this.client.rpc('session.rename', { sessionId, title, source })
  }

  async setSessionTags(
    sessionId: string,
    op: { add?: unknown; remove?: unknown; set?: unknown },
  ): Promise<unknown> {
    return this.client.rpc('session.setTags', { sessionId, ...op })
  }

  /** Remove a session from the node registry (sidebar delete). */
  async removeSession(
    sessionId: string,
    control?: { leaseId?: string; generation?: string },
  ): Promise<unknown> {
    return this.client.rpc('session.remove', {
      sessionId,
      leaseId: control?.leaseId,
      generation: control?.generation,
    })
  }

  async setSessionUiFlags(
    sessionId: string,
    flags: { isPinned?: boolean; isHidden?: boolean; isSettled?: boolean },
  ): Promise<unknown> {
    return this.client.rpc('session.setUiFlags', { sessionId, ...flags })
  }

  /** A desktop bot's self-learning row in its Home Thread on this node. */
  async appendBotNotice(sessionId: string, notes: Array<{ path: string; change: string }>): Promise<void> {
    await this.client.rpc('session.appendBotNotice', { sessionId, notes })
  }

  /** A desktop bot was paused or resumed: this node holds or releases its sessions' own turns, and says how many work sessions it stopped. */
  async setBotPaused(botId: string, paused: boolean): Promise<{ stoppedWorkSessions: number }> {
    const result = await this.client.rpc('bot.setPaused', { botId, paused }) as { stoppedWorkSessions?: unknown } | null
    return { stoppedWorkSessions: typeof result?.stoppedWorkSessions === 'number' ? result.stoppedWorkSessions : 0 }
  }

  async requestConfigConfirm(input: {
    sessionId: string
    interactionId?: string
    toolName?: string
    input?: Record<string, unknown>
    message: string
    configConfirm: ConfigConfirmPayload
  }): Promise<{ action: string; reason?: string }> {
    return (await this.client.rpc('session.requestConfigConfirm', input)) as { action: string; reason?: string }
  }

  /** The confirm card of a `session_collab_request` a session here forwarded as Host Action `actionId`. */
  async requestAgentsConfirm(input: {
    sessionId: string
    actionId: string
    launches: unknown[]
    profiles: unknown[]
  }): Promise<{ action: string; content?: Record<string, unknown> }> {
    return (await this.client.rpc('session.requestAgentsConfirm', input)) as { action: string; content?: Record<string, unknown> }
  }

  async syncBotSecrets(botId: string, secrets: Record<string, string>): Promise<void> {
    await this.client.rpc('bot.syncSecrets', { botId, secrets })
  }

  async botTools(botId: string, harnessId: HarnessId): Promise<BotToolsView> {
    return (await this.client.rpc('bot.tools', { botId, harnessId })) as BotToolsView
  }

  async reloadBotTools(botId: string, harnessId: HarnessId): Promise<BotToolsView> {
    return (await this.client.rpc('bot.reloadTools', { botId, harnessId })) as BotToolsView
  }

  async toggleBotMcpServer(botId: string, harnessId: HarnessId, name: string, disabled: boolean): Promise<BotToolsView> {
    return (await this.client.rpc('bot.toggleMcpServer', { botId, harnessId, name, disabled })) as BotToolsView
  }

  async removeBotTool(botId: string, harnessId: HarnessId, kind: BotToolKind, name: string): Promise<BotToolsView> {
    return (await this.client.rpc('bot.removeTool', { botId, harnessId, kind, name })) as BotToolsView
  }

  /**
   * Settle, unsettle, or delete sessions on this node. Delete blocks until the
   * user answers the confirm card, so the RPC itself has no client deadline.
   */
  async cleanupSession(input: {
    action: unknown
    sessionIds: unknown
    sourceSessionId: string
    includePinned?: boolean
    maxDelete?: unknown
  }): Promise<unknown> {
    return this.client.rpc('session.cleanup', input)
  }

  /**
   * Fork a remote session on the node (worktree = new detached wt + cwd;
   * local = same cwd). Returns SessionForkResult shape.
   */
  async forkSession(input: {
    sessionId: string
    mode?: 'local' | 'worktree'
    forkFromMessageId?: string
    carryLocalChanges?: boolean
    leaseId?: string
    generation?: string
  }): Promise<{ ok: true; sessionId: string; worktreePath?: string } | { ok: false; error: string }> {
    const result = await this.client.rpc<{
      ok?: boolean
      sessionId?: string
      worktreePath?: string
      error?: string
    }>('session.fork', {
      sessionId: input.sessionId,
      mode: input.mode ?? 'worktree',
      ...(input.forkFromMessageId ? { forkFromMessageId: input.forkFromMessageId } : {}),
      ...(input.carryLocalChanges === false ? { carryLocalChanges: false } : {}),
      ...(input.leaseId ? { leaseId: input.leaseId, generation: input.generation } : {}),
    })
    if (result && result.ok === true && result.sessionId) {
      return {
        ok: true,
        sessionId: result.sessionId,
        worktreePath: result.worktreePath,
      }
    }
    if (result && result.ok === false && result.error) {
      return { ok: false, error: result.error }
    }
    return { ok: false, error: 'Fork failed on remote node' }
  }

  private createInteractionGateway(): InteractionGateway {
    return {
      listPending: async (session: SessionRef) => {
        this.assertEnv(session.environmentId)
        const s = (await this.client.rpc('session.get', {
          sessionId: session.sessionId,
        })) as { pendingInteraction?: unknown | null }
        if (!s?.pendingInteraction) return []
        const p = s.pendingInteraction as {
          interactionId: string
          kind: 'permission' | 'question' | 'plan' | 'session_agents_confirm'
          createdAt: number
        }
        return [
          {
            interactionId: p.interactionId,
            sessionId: session.sessionId,
            kind: p.kind,
            createdAt: p.createdAt,
            payload: p,
          },
        ]
      },
      respondPermission: async (input: PermissionResponseInput) => {
        this.assertEnv(input.session.environmentId)
        const { formAnswers, cancel, reason, selectedSuggestions } = (input.options ?? {}) as {
          formAnswers?: Record<string, unknown>; cancel?: boolean; reason?: string; selectedSuggestions?: number[]
        }
        await this.client.rpc('session.respondPermission', {
          sessionId: input.session.sessionId,
          interactionId: input.interactionId,
          decision: input.decision,
          leaseId: input.leaseId,
          generation: input.generation,
          ...(formAnswers ? { formAnswers } : {}),
          ...(cancel === true ? { cancel: true } : {}),
          ...(reason !== undefined ? { reason } : {}),
          ...(selectedSuggestions ? { selectedSuggestions } : {}),
        })
      },
      respondQuestion: async (input: QuestionResponseInput) => {
        this.assertEnv(input.session.environmentId)
        await this.client.rpc('session.respondQuestion', {
          sessionId: input.session.sessionId,
          interactionId: input.interactionId,
          answers: input.answers,
          ...(input.dismiss ? { dismiss: true } : {}),
          ...(input.annotations ? { annotations: input.annotations } : {}),
          leaseId: input.leaseId,
          generation: input.generation,
        })
      },
      respondPlan: async (input: PlanResponseInput) => {
        this.assertEnv(input.session.environmentId)
        await this.client.rpc('session.respondPlan', {
          sessionId: input.session.sessionId,
          interactionId: input.interactionId,
          decision: input.decision,
          options: input.options,
          leaseId: input.leaseId,
          generation: input.generation,
        })
      },
    }
  }

  private createTerminalGateway(): TerminalGateway {
    return {
      create: async (input: CreateTerminalInput) => {
        if (input.project) this.assertEnv(input.project.environmentId)
        const cwd = input.cwd || process.cwd()
        return this.client.terminalCreate({
          cwd,
          title: input.title,
          cols: input.cols,
          rows: input.rows,
        })
      },
      attach: async (ref: TerminalRef) => {
        this.assertEnv(ref.environmentId)
        return this.client.terminalAttach(ref.terminalId)
      },
      read: async (ref: TerminalRef, afterSequence: string) => {
        this.assertEnv(ref.environmentId)
        return this.client.terminalRead(ref.terminalId, afterSequence)
      },
      write: async (input: TerminalWriteInput) => {
        this.assertEnv(input.terminal.environmentId)
        await this.client.terminalWrite(
          input.terminal.terminalId,
          input.data,
          input.leaseId,
          input.generation,
        )
      },
      resize: async (input: TerminalResizeInput) => {
        this.assertEnv(input.terminal.environmentId)
        await this.client.terminalResize(
          input.terminal.terminalId,
          input.cols,
          input.rows,
          input.leaseId,
          input.generation,
        )
      },
      kill: async (ref: TerminalRef, control: MutatingControlContext) => {
        this.assertEnv(ref.environmentId)
        await this.client.terminalKill(ref.terminalId, control.leaseId, control.generation)
      },
      acquireControl: async (input: LeaseAcquireInput & { resource: TerminalRef }) => {
        this.assertEnv(input.resource.environmentId)
        return this.client.terminalAcquireControl(input.resource.terminalId, input.ttlMs, {
          ...(input.delegate ? { delegate: input.delegate } : {}),
          ...(input.yields !== undefined ? { yields: input.yields } : {}),
        })
      },
      renewControl: async (input: LeaseRenewInput) => {
        return this.client.rpc<ControlLease>('terminal.renewControl', {
          leaseId: input.leaseId,
          generation: input.generation,
          ttlMs: input.ttlMs,
        })
      },
      releaseControl: async (input: LeaseReleaseInput) => {
        await this.client.rpc('terminal.releaseControl', {
          leaseId: input.leaseId,
          generation: input.generation,
        })
      },
    }
  }

  private createWorkspaceGateway(): WorkspaceGateway {
    return {
      listDir: async (input: WorkspaceListInput): Promise<WorkspaceEntry[]> => {
        this.assertEnv(input.project.environmentId)
        return this.client.rpc('workspace.listDir', {
          projectId: input.project.projectId,
          ...(input.project.cwd ? { cwd: input.project.cwd } : {}),
          relativePath: input.relativePath,
        })
      },
      readFile: async (input: WorkspaceReadInput) => {
        this.assertEnv(input.project.environmentId)
        const { encoding, content, ...meta } = await this.client.rpc<
          Omit<WorkspaceReadResult, 'content'> & { content: string; encoding?: string }
        >('workspace.readFile', {
          projectId: input.project.projectId,
          ...(input.project.cwd ? { cwd: input.project.cwd } : {}),
          relativePath: input.relativePath,
          offset: input.offset,
          limit: input.limit,
          ...(input.ifNoneMatch ? { ifNoneMatch: input.ifNoneMatch } : {}),
        })
        return { ...meta, content: encoding === 'base64' ? Buffer.from(content, 'base64') : content }
      },
      writeFile: async (input: WorkspaceWriteInput) => {
        this.assertEnv(input.project.environmentId)
        const content =
          typeof input.content === 'string'
            ? input.content
            : Buffer.from(input.content).toString('base64')
        return this.client.rpc('workspace.writeFile', {
          projectId: input.project.projectId,
          ...(input.project.cwd ? { cwd: input.project.cwd } : {}),
          relativePath: input.relativePath,
          content,
          encoding: typeof input.content === 'string' ? 'utf8' : 'base64',
          expectedHash: input.expectedHash,
        })
      },
      rename: async (input: WorkspaceRenameInput) => {
        this.assertEnv(input.project.environmentId)
        return this.client.rpc('workspace.rename', {
          projectId: input.project.projectId,
          ...(input.project.cwd ? { cwd: input.project.cwd } : {}),
          relativePath: input.relativePath,
          newName: input.newName,
        })
      },
      move: async (input: WorkspaceMoveInput) => {
        this.assertEnv(input.project.environmentId)
        return this.client.rpc('workspace.move', {
          projectId: input.project.projectId,
          ...(input.project.cwd ? { cwd: input.project.cwd } : {}),
          fromPath: input.fromPath,
          destDirPath: input.destDirPath,
        })
      },
      delete: async (input: WorkspaceDeleteInput) => {
        this.assertEnv(input.project.environmentId)
        return this.client.rpc('workspace.delete', {
          projectId: input.project.projectId,
          ...(input.project.cwd ? { cwd: input.project.cwd } : {}),
          relativePath: input.relativePath,
        })
      },
      mkdir: async (input: WorkspaceMkdirInput) => {
        this.assertEnv(input.project.environmentId)
        return this.client.rpc('workspace.mkdir', {
          projectId: input.project.projectId,
          ...(input.project.cwd ? { cwd: input.project.cwd } : {}),
          relativePath: input.relativePath,
        })
      },
      search: async (input: WorkspaceSearchInput) => {
        this.assertEnv(input.project.environmentId)
        return this.client.rpc('workspace.search', {
          projectId: input.project.projectId,
          ...(input.project.cwd ? { cwd: input.project.cwd } : {}),
          query: input.query,
          relativePath: input.relativePath,
        })
      },
      watch: (input: WorkspaceWatchInput): AsyncIterable<{ path: string; type: string }> => {
        this.assertEnv(input.project.environmentId)
        const client = this.client
        const projectId = input.project.projectId
        const relativePath = input.relativePath ?? '.'
        return {
          async *[Symbol.asyncIterator]() {
            const started = await client.rpc<{ watchId: string }>('workspace.watchStart', {
              projectId,
              relativePath,
            })
            try {
              for (;;) {
                const polled = await client.rpc<{
                  events: Array<{ path: string; type: string }>
                }>('workspace.watchPoll', { watchId: started.watchId })
                for (const ev of polled.events) yield ev
                await new Promise((r) => setTimeout(r, 100))
              }
            } finally {
              await client.rpc('workspace.watchStop', { watchId: started.watchId }).catch(() => {})
            }
          },
        }
      },
      tailWatchStart: async (input) => {
        this.assertEnv(input.project.environmentId)
        return this.client.rpc<{ watchId: string; offset: number; relativePath: string; absolutePath?: string }>(
          'workspace.tailWatchStart',
          {
            projectId: input.project.projectId,
            relativePath: input.relativePath,
            offset: input.offset,
            ...(input.absolutePath ? { absolutePath: input.absolutePath } : {}),
          },
        )
      },
      tailWatchPoll: async (input) => {
        return this.client.rpc('workspace.tailWatchPoll', { watchId: input.watchId })
      },
      tailWatchStop: async (input) => {
        return this.client.rpc('workspace.tailWatchStop', { watchId: input.watchId })
      },
    }
  }
}
