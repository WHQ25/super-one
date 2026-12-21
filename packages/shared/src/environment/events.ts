import type { DetailUpdate } from './detail'
import type { AgentEvent, TerminalEvent } from '../agent-types'
import type { TopicRef, TopicVersionCursor } from './topics'

/**
 * Durable environment event log contracts.
 * Sequence is a decimal string on the wire and a SQLite integer internally.
 */

export type EnvironmentAggregateType =
  | 'environment'
  | 'project'
  | 'session'
  | 'terminal'
  | 'interaction'
  | 'workspace'
  | 'access'
  | 'node'

/**
 * Environment-log event: the set of enabled, ready harnesses changed.
 * Payload is `{ harnessIds: string[] }`: session wire ids, plus
 * `acp-antigravity` when that catalog row is ready. Legacy `acp` is Grok only.
 */
export const HARNESS_CATALOG_CHANGED = 'harness_catalog_changed'

/** Stable comparison of advertised harness ids. Order on the wire does not matter. */
export function harnessAdvertisementKey(ids: readonly string[] | undefined): string {
  return [...(ids ?? [])].sort().join('\0')
}

export interface EnvironmentEventEnvelope<T = unknown> {
  eventId: string
  /** Monotonic environment-wide sequence as decimal string. */
  sequence: string
  timestamp: number
  aggregateType: EnvironmentAggregateType
  aggregateId: string
  eventType: string
  eventVersion: number
  payload: T
  /** Causation request ID when the event was produced by an RPC command. */
  causationRequestId?: string
  environmentId: string
  /**
   * Position within its session, across both tiers: increasing, never reused
   * within an epoch. Rows written before versions existed read as their
   * `sequence`, and new versions continue above it.
   */
  sessionVersion?: number
  /**
   * Streaming tier: kept in memory while its message streams, never stored.
   * `sequence` is then the last durable sequence before it.
   */
  ephemeral?: true
}

/** Where a stream reader stands in one environment's log. */
export interface SessionStreamCursor {
  /** Last durable sequence read. */
  sequence: string
  /** Process epoch the versions belong to; streaming events do not outlive it. */
  epoch: string
  /** Last version read, per session. */
  versions: Record<string, number>
}

export interface SubscribeEventsInput {
  /** Local consumer cancellation; never serialized as an RPC field. */
  signal?: AbortSignal
  environmentId: string
  /**
   * Resume from this sequence exclusive (subscribe from snapshotSequence + 1).
   * Omit or null to require a snapshot first.
   */
  afterSequence?: string | null
  /** With `versions`: resume streaming events too, from a cursor of this epoch (`SessionLoadCursor`). */
  epoch?: string
  versions?: Record<string, number>
  /** The topics to receive; a `*` instance covers its kind. */
  topics: TopicRef[]
  /** Local only: a topic set that changes while the stream runs; replaces `topics`. */
  interest?: TopicInterest
  /**
   * Local only: the stream came back on another socket. The node's state for
   * the old one is gone (held transcript windows, expanded rows), and a link of
   * another tier delivers transcripts differently; read every followed session again.
   */
  onRealign?: () => void
  /**
   * Local only: whether a lost connection is gone for good (blocked, removed),
   * so the stream should end with that error instead of resubscribing.
   */
  shouldStop?: (err: Error) => boolean
  /**
   * Local only: sessions whose missed events are gone after a resubscribe;
   * read their snapshot again (`SessionStreamFrame.resnapshot`).
   */
  onResnapshot?: (sessionIds: string[]) => void
  /**
   * Local only: the topic update frame is on the wire and its ack has not
   * arrived. `topics` is the set that was sent. The caller can overlap the
   * snapshot read with that ack.
   */
  onUpdateQueued?: (topics: TopicRef[]) => void
  /** Local observers of the shared native stream, before individual envelopes are yielded. */
  onFrame?: (frame: SessionStreamFrame) => void
  onTerminal?: (event: TerminalStreamMessage['event']) => void
  onDraft?: (event: DraftStreamMessage['event']) => void
  onTopic?: (frame: TopicNoticeFrame) => void
}

/** A topic set that changes over time; a running stream follows it in place (`topic.update`). */
export interface TopicInterest {
  current(): TopicRef[]
  /** `apply` runs with each new set and resolves once the host has it; returns the stop. */
  watch(apply: (topics: TopicRef[]) => Promise<void>): () => void
}

/** `topic.subscribe`: push the topics' events after `afterSequence`, then every new one. */
export interface TopicSubscribeInput {
  /** Client-chosen; frames may arrive before the RPC result. */
  subscriptionId: string
  afterSequence: string
  /** With `versions`: resume streaming events too, from a cursor of this epoch. */
  epoch?: string
  versions?: Record<string, number>
  /** The topics to receive; a `*` instance covers its kind. */
  topics: TopicRef[]
  /** Snapshot-plus-changes topics resume independently of session log cursors. */
  topicCursors?: Record<string, TopicVersionCursor>
}

/** A host-owned workspace topic, recovered from its version or a fresh snapshot. */
export interface TopicNoticeFrame {
  topic: TopicRef
  cursor?: TopicVersionCursor
  /** Compacted draft saves cover (afterVersion, cursor.version] within the cursor's epoch. */
  afterVersion?: number
  events: AgentEvent[]
  snapshot?: unknown
}

export interface TopicNoticeMessage {
  type: 'topic'
  subscriptionId: string
  frame: TopicNoticeFrame
}

/** One push of a `topic.subscribe` stream. */
export interface SessionStreamFrame {
  /** Last durable sequence scanned, including filtered-out events; the resume cursor. */
  sequence: string
  epoch: string
  events: EnvironmentEventEnvelope[]
  /**
   * Sessions whose missed events are gone (their message committed, the
   * streaming tier was evicted, or the node restarted): read their snapshot
   * again, then apply only events above its version.
   */
  resnapshot?: string[]
  /** The same sessions as scoped topics: the recovery signal every topic kind shares. */
  recover?: TopicRef[]
}

/**
 * `topic.catchUp`: the session events after the cursor, plus each workspace
 * topic's resume (a replay above its `topicCursors` entry, or a snapshot) at
 * the same cut, so a reader joining a shared stream starts from a version.
 */
export interface TopicCatchUpFrame extends SessionStreamFrame {
  notices?: TopicNoticeFrame[]
}

/** Server → client message carrying a stream frame. */
export interface SessionStreamMessage {
  type: 'stream'
  subscriptionId: string
  frame: SessionStreamFrame
}

/** Server → client packet of a row's detail this connection expanded (`session.subscribeDetail`). */
export interface SessionDetailMessage {
  type: 'detail'
  sessionId: string
  update: DetailUpdate
}

/** Server → client terminal event of a terminal or the terminal list this stream follows. */
export interface TerminalStreamMessage {
  type: 'terminal'
  subscriptionId: string
  event: TerminalEvent
}

/** Server → client draft change of the drafts this stream follows (attachment bytes left out). */
export interface DraftStreamMessage {
  type: 'draft'
  subscriptionId: string
  event: import('./draft-rpc').DraftChangedEvent
}

export interface MiniAppHostsStreamMessage {
  type: 'miniappHosts'
  subscriptionId: string
  event: import('./miniapp-rpc').MiniAppHostsTopicPayload
}

export interface MiniAppEventStreamMessage {
  type: 'miniapp'
  subscriptionId: string
  instanceId: string
  event: import('./miniapp-rpc').MiniAppTopicEvent
}

/** Revokes only this exact resource proof, including an acquire receipt still in flight. */
export interface ControlLostEvent {
  type: 'control_lost'
  resource: import('./refs').SessionRef | import('./refs').TerminalRef
  leaseId: string
  generation: string
}

/** A private frontend result or control notice, bound to its authenticated connection. */
/** A mesh grant this connection was using was removed. Open streams on it have closed. */
export interface GrantRevokedEvent {
  type: 'grant_revoked'
  reason: string
  subscriptionId?: string
}

/** What this host offers the bound mesh member changed; the member exchanges `mesh.offers` again. */
export interface MeshOffersChangedEvent {
  type: 'mesh_offers_changed'
}

export interface ClientStreamMessage {
  type: 'client'
  event: import('../agent-types').ComposerSettledEvent | ControlLostEvent | GrantRevokedEvent | MeshOffersChangedEvent
    | Extract<import('../agent-types').AgentEvent, { type: 'realtime_call_signal' }>
    | import('../mcp-app-tools').McpAppToolClientEvent
}

export interface EnvironmentSnapshot {
  environmentId: string
  /** Sequence included in this snapshot; subscribe from snapshotSequence + 1. */
  snapshotSequence: string
  capturedAt: number
  /** Opaque phase-specific snapshot body; typed per aggregate in later phases. */
  projects: ProjectSnapshot[]
  sessions: SessionEventSnapshot[]
  terminals: TerminalEventSnapshot[]
  pendingInteractions: PendingInteractionSnapshot[]
}

export interface ProjectSnapshot {
  projectId: string
  /** Absolute path on the environment filesystem. */
  path: string
  name: string
  /** True when the registered path no longer resolves to a directory on its host. */
  missing?: boolean
  /** Stable repository identity when available. */
  repoIdentity?: string | null
  /**
   * Project-level workspace folders, owned by the host's project catalog rather
   * than by any harness config file. Optional: an older node omits it, and the
   * desktop then behaves exactly as it did before the feature existed.
   */
  extraDirs?: string[]
  openedAt?: number
  lastActiveAt?: number
}

/** `git.clone` result. */
export interface ClonedProject extends ProjectSnapshot {
  /** The checkout existed before the call (`ifExists: 'reuse-or-rename'`) and was not cloned now. */
  reused?: boolean
}

export interface SessionEventSnapshot {
  sessionId: string
  projectId: string
  status: string
  title: string | null
  providerId: string
  harnessId: string
  updatedAt: number
}

export interface TerminalEventSnapshot {
  terminalId: string
  projectId?: string
  title?: string
  cwd?: string
  updatedAt: number
}

export interface PendingInteractionSnapshot {
  interactionId: string
  sessionId: string
  kind: 'permission' | 'question' | 'plan' | 'session_agents_confirm'
  createdAt: number
  payload: unknown
}

export type SnapshotRequiredError = {
  code: 'cursor_too_old'
  message: string
  snapshotRequired: true
}

export function sequenceToNumber(sequence: string): bigint {
  if (!/^\d+$/.test(sequence)) {
    throw new Error(`invalid event sequence: ${sequence}`)
  }
  return BigInt(sequence)
}

export function compareSequences(a: string, b: string): number {
  const na = sequenceToNumber(a)
  const nb = sequenceToNumber(b)
  if (na < nb) return -1
  if (na > nb) return 1
  return 0
}

export function nextSequence(sequence: string): string {
  return (sequenceToNumber(sequence) + 1n).toString()
}
