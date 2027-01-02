import { randomUUID } from 'node:crypto'
import type {
  ClaimHostActionResult,
  HostActionChange,
  HostActionPublicView,
  HostActionReplayPolicy,
  HostActionsPollResult,
  HostActionTerminalResult,
  RespondHostActionResult,
} from '@superone/shared/environment'
import { builtinToolClass, capabilityOfTool } from '@superone/shared/environment/capability-registry'
import {
  capabilityForTargetedTool,
  isMemberSelectedTool,
  NAMED_RENEW_MS,
  refuseAgentOutputDir,
  routeWorkspaceTool,
  targetAccepts,
  zonePathsInArgs,
} from '../mesh/target'
import type { PeerArtifactPort } from '../mesh/peer-artifact'
import type { RoutedTerminalSubject } from '../terminal/routed'
import {
  DEFAULT_HOST_ACTION_CLAIM_TTL_MS,
  DEFAULT_HOST_ACTION_DEADLINE_MS,
  type HostActionRow,
  type HostActionStore,
} from './host-action-store'

/** What the channel needs to know about a session to admit, claim or cancel its actions. */
export interface HostActionSessionView {
  controllerClientSessionId: string | null
  hostActionCapabilityVersion: number
  hostActionToolGroups: readonly string[]
  /** Closed or ended: no new actions, no claims. */
  closed: boolean
  /** A turn is running; host tools only make sense mid-turn. */
  streaming: boolean
}

export interface HostActionChannelDeps {
  store: HostActionStore
  session(sessionId: string): HostActionSessionView | null
  /** The session's in-flight turn signal; an action dies with its turn. */
  turnSignal?(sessionId: string): AbortSignal | undefined
  /** Observability hook after an action is created (never sees args). */
  onRequested?(sessionId: string, actionId: string): void
  /** True while the host shuts down: new actions are refused. */
  isDisposing?(): boolean
  /** The client session an action is addressed to. Defaults to the controller. */
  executorOf?(sessionId: string): string | null
  /**
   * Whether that executor has a live Host Action consumer. When this is set
   * and it returns false, a desktop tool fails before its deadline.
   */
  consumerLive?(clientSessionId: string): boolean
  /**
   * Whether that executor is connected but nothing on its connections asks
   * for its actions. Unlike one that is away, waiting does not bring it
   * back, so every tool sent to it fails before its deadline.
   */
  consumerMissing?(clientSessionId: string): boolean
  /**
   * Mesh members that can run a targeted tool. Absent on a host that is not
   * in a mesh: `environmentId` then stays an ordinary argument.
   */
  meshTargets?: {
    sessionHostId: string
    enabled?: () => boolean
    /**
     * The member's client session on this host. `wake` is set when the member
     * must be asked before the action is queued: to connect, when it runs no
     * consumer here now, and to run this one action, when this host holds
     * the capability only through other members. It is told the id the
     * action will get, and rejects when the member cannot be asked or does
     * not take the call. It resolves `renew: true` when the member keeps
     * the action only a while: it is then asked again, as `renewMs` says,
     * while the action waits here and nothing has claimed it.
     */
    resolve(member: string): {
      clientSessionId: string
      providerDirectory: string
      tag: string
      fingerprint?: string
      wake?: (capability: string, actionId: string) => Promise<{ renew: boolean } | void>
    } | null
    renewMs?: number
    members(): { id: string; offers: readonly string[]; grantsCaller: readonly string[] }[]
  }
  /** Records the first targeted action for a provider as an artifact peer. */
  peers?: PeerArtifactPort
  /** The session's project identity, told to a member that claims its `terminal_tabs`. */
  sessionRepoIdentity?(sessionId: string): string | null
  /**
   * Session interaction the controller answers. Absent means a provider
   * confirmation fails the tool closed.
   */
  raiseSessionInteraction?(input: {
    actionId: string
    sessionId: string
    member: string
    question: string
    /** A routed `terminal_tabs` command, for the session host to decide like its own. */
    terminal?: RoutedTerminalSubject
    /** Aborted when the action ends or the member that asked disconnects: the prompt is withdrawn. */
    signal: AbortSignal
  }): Promise<{ approved: boolean }>
}

interface HostActionWaiter {
  settle: (result: HostActionTerminalResult) => void
  timer: ReturnType<typeof setTimeout> | null
}

/** How long after a poll was answered the next one may take to arrive before the consumer counts as gone. */
const POLL_GAP_MS = 5_000
/** How many consumers are remembered before the ones that stopped asking are dropped. */
const MAX_POLLED = 64

function coded(message: string, code: string): Error {
  return Object.assign(new Error(message), { code })
}

/**
 * Controller-scoped Host Action channel: a session asks its controller (the
 * paired desktop) to run a tool and waits for the terminal result; the
 * controller long-polls, claims and responds. Durable state lives in the
 * {@link HostActionStore}; this class owns live waiters, long-poll wakeups and
 * claim/deadline reconciliation. Any host that serves `session.*` (the node
 * runtime, a desktop) plugs in its sessions through {@link HostActionSessionView}.
 */
export class HostActionChannel {
  private readonly store: HostActionStore
  private readonly waiters = new Map<string, HostActionWaiter>()
  private readonly pollWaiters = new Set<() => void>()
  /** When each client session's consumer last asked for its actions, and how long that poll may wait. */
  private readonly polled = new Map<string, { at: number; waitMs: number }>()
  /** Confirmations waiting on the user, by action, with the client session that asked. */
  private readonly confirmingActions = new Map<string, { caller: string; abort: AbortController }>()
  private expiryTimer: ReturnType<typeof setInterval> | null = null
  private shutDown = false
  private readonly unsubscribe: () => void

  constructor(private readonly deps: HostActionChannelDeps) {
    this.store = deps.store
    this.unsubscribe = this.store.subscribe(() => this.wakePollers())
    // Periodic claim/deadline reconciliation (claim TTL requeue / cancel).
    this.expiryTimer = setInterval(() => this.reconcileExpiry(), 2_000)
    // Don't keep the process alive solely for this timer (tests + node).
    this.expiryTimer.unref?.()
  }

  /** Cancel every non-terminal action left by a previous process so crash-window waiters settle. */
  reconcileAfterRestart(): void {
    for (const row of this.store.reconcileAfterRestart()) this.settle(this.store.toTerminal(row))
  }

  /**
   * Create a host action and await its terminal state.
   * Cancelled by interrupt / turn end / session close / deadline / restart.
   * Late responses after cancellation are rejected by the store.
   */
  request(input: {
    sessionId: string
    turnId?: string | null
    toolName: string
    toolGroup: string
    args: unknown
    replayPolicy?: HostActionReplayPolicy
    deadlineMs?: number
    /**
     * When aborted, cancel this action (MCP tool handler should pass the turn signal).
     * Also auto-bound to the session's in-flight turn AbortSignal when present.
     */
    signal?: AbortSignal
    /** Member that runs the tool. `args.environmentId` is the same when mesh targeting is on. */
    targetMember?: string
  }): Promise<HostActionTerminalResult> {
    if (this.shutDown || this.deps.isDisposing?.()) {
      return Promise.reject(coded('runtime is shutting down', 'failed_precondition'))
    }
    const session = this.deps.session(input.sessionId)
    if (!session) return Promise.reject(coded('session not found', 'not_found'))
    if (session.closed) return Promise.reject(coded('session is closed', 'failed_precondition'))

    const argsRecord = input.args && typeof input.args === 'object' && !Array.isArray(input.args)
      ? input.args as Record<string, unknown>
      : {}
    const selected = isMemberSelectedTool(input.toolName) && typeof argsRecord.environmentId === 'string' && argsRecord.environmentId !== 'localhost'
      ? argsRecord.environmentId
      : undefined
    const namedMember = input.targetMember ?? selected
    const mesh = this.deps.meshTargets
    const meshOn = mesh?.enabled?.() !== false
    let executingClientSessionId = session.controllerClientSessionId
    let target: { member: string; fingerprint: string; clientSessionId: string; zonePaths: string[]; tag: string } | undefined
    let wake: (() => Promise<{ renew: boolean } | void>) | undefined
    let renew: (() => Promise<boolean>) | undefined
    /** Chosen before the action exists, so a member asked to run it is told which one. */
    const actionId = randomUUID()
    if (namedMember && mesh && meshOn && namedMember !== mesh.sessionHostId) {
      const routed = routeWorkspaceTool({
        tool: input.toolName,
        environmentId: namedMember,
        sessionHostId: mesh.sessionHostId,
        members: mesh.members(),
      })
      const capability = routed.ok ? routed.capability : capabilityForTargetedTool(input.toolName) ?? capabilityOfTool(input.toolName)
      if (!routed.ok && (input.toolName.startsWith('terminal_') || input.toolName === 'files_read' || input.toolName === 'files_write')) {
        return Promise.reject(coded(routed.message, 'forbidden'))
      }
      if (capability) {
        const accepted = targetAccepts({ capability, target: namedMember, members: mesh.members() })
        if (!accepted.ok) return Promise.reject(coded(accepted.message, 'forbidden'))
      }
      const resolved = mesh.resolve(namedMember)
      if (!resolved) return Promise.reject(coded(`member not found: ${namedMember}`, 'not_found'))
      const output = refuseAgentOutputDir(argsRecord, resolved.providerDirectory)
      if (!output.ok) return Promise.reject(coded(output.message, 'invalid_argument'))
      if (resolved.wake) {
        // A member that is not connected is asked to connect for a capability it grants; a tool with none cannot be asked for.
        if (!capability) return Promise.reject(coded(`${namedMember} is not connected to this session's host`, 'unavailable'))
        const ask = resolved.wake
        wake = () => ask(capability, actionId)
        // Asked again as the member is then: connected or not, and still held through others or not.
        renew = async () => (await mesh.resolve(namedMember)?.wake?.(capability, actionId))?.renew === true
      }
      executingClientSessionId = resolved.clientSessionId
      target = {
        member: namedMember,
        fingerprint: resolved.fingerprint ?? namedMember,
        clientSessionId: resolved.clientSessionId,
        zonePaths: zonePathsInArgs(argsRecord),
        tag: resolved.tag,
      }
    }

    if (!target) {
      if (!session.controllerClientSessionId) {
        return Promise.reject(coded('session has no controller binding', 'failed_precondition'))
      }
      if (session.hostActionCapabilityVersion < 1) {
        return Promise.reject(coded('hostActionV1 not granted on this session', 'failed_precondition'))
      }
      if (!session.hostActionToolGroups.includes(input.toolGroup)) {
        return Promise.reject(coded(`tool group not granted: ${input.toolGroup}`, 'forbidden'))
      }
    }

    const executor = target?.clientSessionId ?? this.deps.executorOf?.(input.sessionId) ?? session.controllerClientSessionId
    const toolClass = builtinToolClass(input.toolName)
    const needsExecutor = toolClass === 'desktop-resource' || toolClass === 'desktop-specific' || toolClass === null
    if (!target && needsExecutor && this.deps.consumerLive && !this.deps.consumerLive(executor ?? '')) {
      return Promise.reject(coded('no live executor', 'unavailable'))
    }

    if (!target && this.deps.consumerMissing?.(executor ?? '')) {
      return Promise.reject(coded("the desktop controlling this session is connected but does not run its tools; it may need an update or a reconnect", 'unavailable'))
    }

    if (wake) {
      // Asked before the action exists: a member that does not answer fails the call now, not at its deadline,
      // and a consumer that is connected already never sees an action its member was not asked for yet.
      const member = target?.member ?? ''
      return wake().then(
        (asked) => this.enqueue(input, executingClientSessionId, target, actionId, asked?.renew ? renew : undefined),
        (error: unknown) => {
          const reason = error instanceof Error ? error.message : String(error)
          // A member, or one that passes its capability on, said no: that is not a member that could not be reached.
          return Promise.reject((error as { code?: unknown } | null)?.code === 'forbidden'
            ? coded(`${member} does not run this for this host: ${reason}`, 'forbidden')
            : coded(`${member} did not connect: ${reason}`, 'unavailable'))
        },
      )
    }
    return this.enqueue(input, executingClientSessionId, target)
  }

  /** Store an admitted action and wait for its terminal state. */
  private enqueue(
    input: Parameters<HostActionChannel['request']>[0],
    executingClientSessionId: string | null | undefined,
    target: { member: string; fingerprint: string; clientSessionId: string; zonePaths: string[]; tag: string } | undefined,
    actionId?: string,
    /** Asks the member for this action again; false when it no longer needs asking. Rejects `forbidden` when it is refused. */
    renew?: () => Promise<boolean>,
  ): Promise<HostActionTerminalResult> {
    if (this.shutDown || this.deps.isDisposing?.()) {
      return Promise.reject(coded('runtime is shutting down', 'failed_precondition'))
    }
    if (this.deps.session(input.sessionId)?.closed !== false) {
      return Promise.reject(coded('session is closed', 'failed_precondition'))
    }
    const deadlineMs = input.deadlineMs ?? DEFAULT_HOST_ACTION_DEADLINE_MS
    const row = this.store.create({
      sessionId: input.sessionId,
      turnId: input.turnId ?? null,
      controllerClientSessionId: executingClientSessionId ?? '',
      toolName: input.toolName,
      toolGroup: input.toolGroup,
      args: input.args,
      replayPolicy: input.replayPolicy ?? 'safe',
      deadlineMs,
      ...(target ? { target: { member: target.member, clientSessionId: target.clientSessionId, zonePaths: target.zonePaths } } : {}),
      ...(actionId ? { actionId } : {}),
    })
    if (target) {
      this.deps.peers?.notePair({
        sessionId: input.sessionId,
        clientSessionId: target.clientSessionId,
        fingerprint: target.fingerprint,
        tag: target.tag,
      })
    }
    this.deps.onRequested?.(input.sessionId, row.actionId)

    return new Promise<HostActionTerminalResult>((resolve) => {
      const remaining = Math.max(0, row.deadline - Date.now())
      const onDeadline = () => {
        if (target) {
          const failed = this.store.failUnanswered(row.actionId)
          if (failed) this.settle(this.store.toTerminal(failed))
          return
        }
        this.cancelAction(row.actionId, 'deadline_exceeded')
      }
      const timer = setTimeout(onDeadline, remaining + 50)

      const cleanups: Array<() => void> = []
      const onAbort = (reason: string) => {
        this.cancelAction(row.actionId, reason)
      }

      const signals: AbortSignal[] = []
      if (input.signal) signals.push(input.signal)
      const turnAbort = this.deps.turnSignal?.(input.sessionId)
      if (turnAbort && turnAbort !== input.signal) signals.push(turnAbort)

      for (const sig of signals) {
        if (sig.aborted) {
          queueMicrotask(() => onAbort('aborted'))
          break
        }
        const handler = () => onAbort('aborted')
        sig.addEventListener('abort', handler, { once: true })
        cleanups.push(() => sig.removeEventListener('abort', handler))
      }

      if (renew) {
        // The member keeps what it was asked for only a while: asked again while the action waits here unclaimed,
        // the way it was asked, so a member in between that no longer passes its step on ends the wait.
        let asking = false
        const again = setInterval(() => {
          if (asking) return
          let now: HostActionRow | null = null
          try {
            now = this.store.get(row.actionId)
          } catch {
            // The store closed under a host that is stopping.
          }
          // Once claimed it is the run's: what was asked for is not asked for again.
          if (now?.state !== 'pending' || now.version !== row.version) return clearInterval(again)
          asking = true
          renew().then((needed) => needed, (error: unknown) => (error as { code?: unknown } | null)?.code !== 'forbidden')
            .then((goOn) => {
              asking = false
              if (!goOn) clearInterval(again)
            })
        }, this.deps.meshTargets?.renewMs ?? NAMED_RENEW_MS)
        again.unref?.()
        cleanups.push(() => clearInterval(again))
      }

      const waiter: HostActionWaiter = {
        settle: (result) => {
          if (waiter.timer) clearTimeout(waiter.timer)
          for (const c of cleanups) c()
          this.waiters.delete(row.actionId)
          resolve(result)
        },
        timer,
      }
      this.waiters.set(row.actionId, waiter)
    })
  }

  /**
   * Whether a consumer of that client session is asking for its actions now.
   * A consumer polls again as soon as a poll is answered, so one is live
   * while a poll of its waits or was answered a moment ago. A connection
   * that never polls runs no consumer, whatever else it carries.
   */
  consumerPolling(clientSessionId: string, now = Date.now()): boolean {
    const last = this.polled.get(clientSessionId)
    return last !== undefined && now < last.at + last.waitMs + POLL_GAP_MS
  }

  /** A client session ended: what was kept of its consumer goes with it. */
  forgetConsumer(clientSessionId: string): void {
    this.polled.delete(clientSessionId)
    // Nobody is left to hear the answer: the prompt has no deadline of its own, so it is withdrawn.
    for (const confirming of this.confirmingActions.values()) {
      if (confirming.caller === clientSessionId) confirming.abort.abort()
    }
  }

  /**
   * Controller-scoped long-poll. Without afterSequence: outstanding snapshot + cursor.
   * With afterSequence: durable state changes after the cursor (waits up to waitMs).
   * Exposes IDs, state, version, replayPolicy — never args.
   */
  async poll(input: {
    controllerClientSessionId: string
    afterSequence?: string | null
    waitMs?: number
    limit?: number
  }): Promise<HostActionsPollResult> {
    // Opportunistic expiry pass before answering.
    this.reconcileExpiry()

    const limit = Math.min(Math.max(input.limit ?? 100, 1), 500)
    const waitMs = Math.min(Math.max(input.waitMs ?? 0, 0), 30_000)
    const hasCursor = input.afterSequence != null && input.afterSequence !== ''
    const asked = Date.now()
    // A consumer that stopped asking without its session ending is forgotten once others have taken its place.
    if (this.polled.size >= MAX_POLLED) {
      for (const id of [...this.polled.keys()]) if (!this.consumerPolling(id, asked)) this.polled.delete(id)
    }
    this.polled.set(input.controllerClientSessionId, { at: asked, waitMs: hasCursor ? waitMs : 0 })

    if (!hasCursor) {
      const outstanding = this.store.listOutstanding(input.controllerClientSessionId)
      return { outstanding, changes: [], cursor: this.store.headSequence() }
    }

    const after = String(input.afterSequence)
    const existing = this.store.listChangesAfter(input.controllerClientSessionId, after, limit)
    if (existing.length > 0 || waitMs === 0) {
      return {
        changes: existing,
        cursor: existing.length ? existing[existing.length - 1]!.sequence : this.store.headSequence(),
      }
    }

    // Long-poll: wait for a change or timeout.
    await new Promise<void>((resolve) => {
      let settled = false
      const done = () => {
        if (settled) return
        settled = true
        this.pollWaiters.delete(done)
        clearTimeout(timer)
        resolve()
      }
      const timer = setTimeout(done, waitMs)
      this.pollWaiters.add(done)
    })
    this.polled.set(input.controllerClientSessionId, { at: Date.now(), waitMs: 0 })

    const changes = this.store.listChangesAfter(input.controllerClientSessionId, after, limit)
    return {
      changes,
      cursor: changes.length ? changes[changes.length - 1]!.sequence : this.store.headSequence(),
    }
  }

  /**
   * Atomically claim a pending action for the authenticated controller.
   * Verifies binding, capability/grant, active turn, and pending state.
   */
  claim(input: {
    actionId: string
    expectedVersion: number
    controllerClientSessionId: string
    claimTtlMs?: number
  }): ClaimHostActionResult {
    this.reconcileExpiry()

    const existing = this.store.get(input.actionId)
    if (!existing) throw coded('host action not found', 'not_found')
    if (existing.controllerClientSessionId !== input.controllerClientSessionId) {
      throw coded('not the session controller', 'forbidden')
    }

    const session = this.deps.session(existing.sessionId)
    if (!session) throw coded('session not found', 'not_found')
    const targeted = this.store.targetMember(existing.actionId)
    if (!targeted) {
      if (session.controllerClientSessionId !== input.controllerClientSessionId) {
        throw coded('not the session controller', 'forbidden')
      }
      if (session.hostActionCapabilityVersion < 1) throw coded('hostActionV1 not granted', 'failed_precondition')
      if (!session.hostActionToolGroups.includes(existing.toolGroup)) {
        throw coded(`tool group not granted: ${existing.toolGroup}`, 'forbidden')
      }
    }
    if (session.closed) throw coded('session is closed', 'failed_precondition')
    if (!session.streaming) throw coded('no active turn', 'failed_precondition')

    const { row, claimToken } = this.store.claim({
      actionId: input.actionId,
      expectedVersion: input.expectedVersion,
      controllerClientSessionId: input.controllerClientSessionId,
      claimTtlMs: input.claimTtlMs ?? DEFAULT_HOST_ACTION_CLAIM_TTL_MS,
    })

    if (targeted && targeted.zonePaths.length > 0) {
      const resolved = this.deps.meshTargets?.resolve(targeted.member)
      this.deps.peers?.handPaths?.(existing.sessionId, resolved?.fingerprint ?? targeted.member, targeted.zonePaths)
    }

    const grants = targeted
      ? (this.deps.meshTargets?.members().find((member) => member.id === targeted.member)?.grantsCaller ?? [])
      : undefined
    const repoIdentity = targeted && row.toolName === 'terminal_tabs' ? this.deps.sessionRepoIdentity?.(row.sessionId) : null
    return {
      actionId: row.actionId,
      version: row.version,
      claimToken,
      claimExpiresAt: row.claimExpiresAt!,
      toolName: row.toolName,
      toolGroup: row.toolGroup,
      args: JSON.parse(row.argsJson),
      replayPolicy: row.replayPolicy,
      ...(grants ? { meshGrants: grants.map((capability) => ({ capability })) } : {}),
      ...(repoIdentity ? { sessionRepoIdentity: repoIdentity } : {}),
      sessionId: row.sessionId,
      turnId: row.turnId,
    }
  }

  async raiseConfirmation(input: {
    actionId: string
    callerClientSessionId: string
    question: string
    terminal?: RoutedTerminalSubject
  }): Promise<{ approved: boolean }> {
    const row = this.store.get(input.actionId)
    const target = row ? this.store.targetMember(input.actionId) : null
    if (!row || !target) throw coded('not a targeted action', 'failed_precondition')
    if (row.controllerClientSessionId !== input.callerClientSessionId) {
      throw coded('not the executing member', 'forbidden')
    }
    if (row.state !== 'pending' && row.state !== 'claimed') {
      throw coded(`host action is ${row.state}`, 'failed_precondition')
    }
    if (this.confirmingActions.has(input.actionId)) {
      throw coded('confirmation already pending', 'conflict')
    }
    if (!this.deps.raiseSessionInteraction) {
      const failed = this.store.failClosed(input.actionId)
      if (failed) this.settle(this.store.toTerminal(failed))
      throw coded('confirmation route is closed', 'failed_precondition')
    }
    const question = input.question.slice(0, 2_000)
    const abort = new AbortController()
    this.confirmingActions.set(input.actionId, { caller: input.callerClientSessionId, abort })
    this.store.pauseConfirmation(input.actionId)
    try {
      const answer = await this.deps.raiseSessionInteraction({
        actionId: input.actionId,
        sessionId: row.sessionId,
        member: target.member,
        question,
        // Only for the call it describes: another tool's confirmation stays a plain one.
        ...(input.terminal && row.toolName === 'terminal_tabs' ? { terminal: input.terminal } : {}),
        signal: abort.signal,
      })
      const resumed = this.store.resumeConfirmation(input.actionId)
      this.rescheduleWaiter(input.actionId, resumed, true)
      return answer
    } catch (err) {
      const resumed = this.store.resumeConfirmation(input.actionId)
      this.rescheduleWaiter(input.actionId, resumed, true)
      throw err
    } finally {
      this.confirmingActions.delete(input.actionId)
    }
  }

  private rescheduleWaiter(actionId: string, row: HostActionRow | null, isTarget: boolean): void {
    const waiter = this.waiters.get(actionId)
    if (!waiter || !row) return
    if (waiter.timer) clearTimeout(waiter.timer)
    const remaining = Math.max(0, row.deadline - Date.now())
    waiter.timer = setTimeout(() => {
      if (isTarget) {
        const failed = this.store.failUnanswered(actionId)
        if (failed) this.settle(this.store.toTerminal(failed))
        return
      }
      this.cancelAction(actionId, 'deadline_exceeded')
    }, remaining + 50)
  }

  /**
   * Extend a live claim instead of letting it lapse — the desktop asks when a
   * Host Action's outputs are still uploading. Bounded by the action's own
   * deadline, so the agent never waits longer than it already agreed to.
   */
  renew(input: {
    actionId: string
    claimToken: string
    controllerClientSessionId: string
    ttlMs?: number
  }): { actionId: string; version: number; claimExpiresAt: number } {
    const row = this.store.renewClaim({
      actionId: input.actionId,
      claimToken: input.claimToken,
      controllerClientSessionId: input.controllerClientSessionId,
      ttlMs: input.ttlMs ?? DEFAULT_HOST_ACTION_CLAIM_TTL_MS,
    })
    return { actionId: row.actionId, version: row.version, claimExpiresAt: row.claimExpiresAt! }
  }

  /**
   * Atomically verify claim token, persist terminal result, settle live waiter.
   * Identical response returns stored receipt; different payload → conflict.
   */
  respond(input: {
    actionId: string
    claimToken: string
    controllerClientSessionId: string
    outcome: 'succeeded' | 'failed'
    result?: unknown
    error?: unknown
  }): RespondHostActionResult {
    const { row, duplicate } = this.store.respond({
      actionId: input.actionId,
      claimToken: input.claimToken,
      controllerClientSessionId: input.controllerClientSessionId,
      outcome: input.outcome,
      result: input.result,
      error: input.error,
    })
    // A duplicate identical response still settles any waiter left behind.
    this.settle(this.store.toTerminal(row))
    return {
      actionId: row.actionId,
      state: row.state as 'succeeded' | 'failed',
      version: row.version,
      duplicate,
    }
  }

  listOutstanding(controllerClientSessionId: string): HostActionPublicView[] {
    return this.store.listOutstanding(controllerClientSessionId)
  }

  listChanges(controllerClientSessionId: string, afterSequence: string, limit = 100): HostActionChange[] {
    return this.store.listChangesAfter(controllerClientSessionId, afterSequence, limit)
  }

  /** Re-address a session's actions to its new controller; claims of the old one are cancelled. */
  rebind(sessionId: string, toControllerClientSessionId: string): void {
    const { cancelled } = this.store.rebindSessionController({ sessionId, toControllerClientSessionId })
    for (const row of cancelled) this.settle(this.store.toTerminal(row))
    this.wakePollers()
  }

  cancelForSession(sessionId: string, reason: string): void {
    this.cancel(() => this.store.cancel({ sessionId, reason }))
  }

  cancelAction(actionId: string, reason: string): void {
    this.cancel(() => this.store.cancel({ actionId, reason }))
  }

  /**
   * The host stops serving: refuse new actions, cancel every action a live
   * waiter is blocked on (while the store is still open) and settle each
   * waiter, so no tool call outlives the host. Then {@link dispose}.
   */
  shutdown(reason: string): void {
    this.shutDown = true
    this.cancelWaiting(reason)
    this.dispose()
  }

  /** Cancel and settle every action a live waiter is blocked on; new actions are still taken. */
  cancelWaiting(reason: string): void {
    for (const actionId of [...this.waiters.keys()]) this.cancelAction(actionId, reason)
    // A row the store could no longer cancel still owes its caller an answer.
    for (const actionId of [...this.waiters.keys()]) {
      this.settle({ actionId, state: 'cancelled', error: { code: reason } })
    }
  }

  /** Stop the reconciliation timer and release long-pollers. Pending actions stay for the caller to cancel. */
  dispose(): void {
    if (this.expiryTimer) {
      clearInterval(this.expiryTimer)
      this.expiryTimer = null
    }
    this.unsubscribe()
    this.wakePollers()
  }

  private cancel(run: () => HostActionRow[]): void {
    try {
      for (const row of run()) this.settle(this.store.toTerminal(row))
    } catch (err) {
      // Shutdown races: db may already be closed when turn finally runs.
      if ((err as Error).message?.includes('not open')) return
      throw err
    }
  }

  private settle(result: HostActionTerminalResult): void {
    // An answer would now approve nothing.
    this.confirmingActions.get(result.actionId)?.abort.abort()
    const waiter = this.waiters.get(result.actionId)
    if (!waiter) return
    if (waiter.timer) clearTimeout(waiter.timer)
    this.waiters.delete(result.actionId)
    waiter.settle(result)
  }

  private wakePollers(): void {
    for (const w of [...this.pollWaiters]) {
      try {
        w()
      } catch {
        /* ignore */
      }
    }
  }

  private reconcileExpiry(): void {
    try {
      for (const row of this.store.reconcileExpired()) {
        if (row.state === 'cancelled' || row.state === 'succeeded' || row.state === 'failed') {
          this.settle(this.store.toTerminal(row))
        }
      }
    } catch {
      /* ignore reconcile errors (db closed during dispose) */
    }
  }
}
