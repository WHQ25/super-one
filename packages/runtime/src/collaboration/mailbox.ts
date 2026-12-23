import type { SessionAgentLaunchConfig } from '@superone/shared/agent-types'
import type { CollaborationMailboxMessage } from '@superone/shared/collaboration-mailbox'
import { CollaborationError } from './errors'
import {
  deriveCollaborationName,
  parseGrantConfig,
} from './launch'
import type { CollaborationGrantRow, CollaborationStore, MailboxAck } from './store'
import type { CollaborationWakeQueue } from './wake-queue'
import { DETACHED_FROM_PARENT, HANDOFF_NO_MAILBOX, NO_PEERS_HINT, detachedChildMessage } from './text'

/**
 * The mailbox is addressed by session id. A session may message another one
 * exactly when they share a spawn or started link grant; the host resolves the
 * calling session itself, so agents never hold a secret.
 */

export const MAX_MAILBOX_CONTENT = 100_000
export const MAX_MESSAGES_PER_RETRIEVE = 100

export type CollaborationPeerRelation = 'parent' | 'child' | 'link'

export interface CollaborationPeer {
  sessionId: string
  title: string
  relation: CollaborationPeerRelation
}

export interface MailboxChannel {
  grant: CollaborationGrantRow
  peer: CollaborationPeer
}

export interface MailboxMessage {
  messageId: string
  sequence: number
  fromSessionId: string
  from: CollaborationPeer
  content: string
  createdAt: string
}

/** Resolves a session's display title; null while untitled or unknown. */
export type SessionTitleLookup = (sessionId: string) => string | null

export function describeLaunchedPeer(grant: CollaborationGrantRow): {
  title: string
  agentId: string
  config: SessionAgentLaunchConfig
} {
  const config = parseGrantConfig(grant.config_json)
  const title = deriveCollaborationName({ title: config.title, name: config.name })
  return { title, agentId: grant.agent_id, config }
}

/** The other endpoint of a channel grant, as seen by `callerSessionId`. */
export function describePeerForCaller(
  grant: CollaborationGrantRow,
  callerSessionId: string,
  sessionTitle: SessionTitleLookup,
): CollaborationPeer {
  const relation: CollaborationPeerRelation = grant.kind === 'link'
    ? 'link'
    : callerSessionId === grant.child_session_id ? 'parent' : 'child'
  if (callerSessionId === grant.child_session_id) {
    const title = sessionTitle(grant.parent_session_id)?.trim() || grant.parent_session_id.slice(0, 8)
    return {
      sessionId: grant.parent_session_id,
      title,
      relation,
    }
  }
  const child = describeLaunchedPeer(grant)
  return {
    sessionId: grant.child_session_id ?? '',
    title: child.title,
    relation,
  }
}

/** Open channels of the caller, one per grant, oldest first. */
export function listMailboxChannels(
  store: CollaborationStore,
  callerSessionId: string,
  sessionTitle: SessionTitleLookup,
): MailboxChannel[] {
  return store.channelsFor(callerSessionId).map((grant) => ({
    grant,
    peer: describePeerForCaller(grant, callerSessionId, sessionTitle),
  }))
}

/** Distinct peers across channels; a later channel to the same session wins. */
export function peersOf(channels: MailboxChannel[]): CollaborationPeer[] {
  return [...new Map(channels.map((channel) => [channel.peer.sessionId, channel.peer])).values()]
}

/**
 * A link request must not open a second channel to a session that is already a
 * peer through another grant. Re-requesting the caller's own link stays
 * idempotent and is handled by the grant reuse path.
 */
export function assertNotPeeredElsewhere(
  store: CollaborationStore,
  callerSessionId: string,
  peerSessionId: string,
): void {
  const other = store.channelsFor(callerSessionId).find((grant) =>
    (grant.parent_session_id === peerSessionId || grant.child_session_id === peerSessionId)
    && !(grant.kind === 'link' && grant.parent_session_id === callerSessionId))
  if (other) {
    throw new CollaborationError(
      `Session ${peerSessionId} is already one of your collaboration peers; `
      + `message it with session_collab_send({ to: ${JSON.stringify(peerSessionId)} }).`,
      'failed_precondition',
    )
  }
}

function formatPeers(peers: CollaborationPeer[]): string {
  return peers.map((peer) => `${peer.sessionId} ("${peer.title}", ${peer.relation})`).join('; ')
}

/**
 * Pick the channel a send goes through. Without `to`, a spawn child reaches its
 * parent (its system prompt promises that, even after other sessions link it);
 * any other caller must have exactly one peer.
 */
export function resolveSendChannel(
  store: CollaborationStore,
  callerSessionId: string,
  to: string | undefined,
  sessionTitle: SessionTitleLookup,
): MailboxChannel {
  const channels = listMailboxChannels(store, callerSessionId, sessionTitle)
  const peers = peersOf(channels)
  // A peer may have been continued in a new session since the caller learned its id.
  const target = to?.trim() ? store.currentSessionFor(to.trim()) : undefined
  // A detached child reaches its former parent only through a later link.
  const detachedFrom = store.detachedGrantFor(callerSessionId)?.parent_session_id
  if (!target) {
    if (peers.length === 0) {
      throw new CollaborationError(detachedFrom ? DETACHED_FROM_PARENT : NO_PEERS_HINT, 'failed_precondition')
    }
    const parent = channels.find((channel) => channel.peer.relation === 'parent')
    if (parent) return parent
    if (peers.length > 1) {
      throw new CollaborationError(
        `You have several collaboration peers; pass \`to\` with one of their session ids: ${formatPeers(peers)}`,
        'invalid_argument',
      )
    }
    return channels[channels.length - 1]
  }
  const matches = channels.filter((channel) => channel.peer.sessionId === target)
  if (matches.length > 0) return matches[matches.length - 1]
  if (target === detachedFrom) throw new CollaborationError(DETACHED_FROM_PARENT, 'failed_precondition')
  if (store.detachedGrantFor(target)?.parent_session_id === callerSessionId) {
    throw new CollaborationError(detachedChildMessage(target), 'failed_precondition')
  }
  if (store.isHandoffPair(callerSessionId, target)) {
    throw new CollaborationError(HANDOFF_NO_MAILBOX, 'failed_precondition')
  }
  throw new CollaborationError(
    `Session ${target} is not one of your collaboration peers. `
    + (peers.length > 0 ? `Your peers: ${formatPeers(peers)}` : NO_PEERS_HINT),
    'forbidden',
  )
}

export interface DetachChildResult {
  status: 'detached'
  sessionId: string
  title: string
  /** The child was detached by an earlier call. */
  alreadyDetached?: true
  /** Unread messages from the child, received now: retrieve cannot read them later. */
  messages?: MailboxMessage[]
}

/**
 * The parent stops supervising its spawn child, which becomes an independent
 * top-level session (the grant takes the shape of a handoff): the mailbox
 * closes both ways, and wakes it carried (child stops, unread messages) are
 * withdrawn. The child keeps running for the user; a link reconnects them.
 */
export function detachSpawnChild(
  store: CollaborationStore,
  wakes: Pick<CollaborationWakeQueue, 'cancelQueued'>,
  callerSessionId: string,
  childSessionId: string,
  sessionTitle: SessionTitleLookup,
): DetachChildResult {
  const requested = childSessionId?.trim()
  if (!requested) throw new CollaborationError('sessionId is required', 'invalid_argument')
  const target = store.currentSessionFor(requested)
  const grant = store.spawnGrantForChild(target)
  if (!grant || grant.parent_session_id !== callerSessionId) {
    const detached = store.detachedGrantFor(target)
    if (detached?.parent_session_id === callerSessionId) {
      return { status: 'detached', sessionId: target, title: describeLaunchedPeer(detached).title, alreadyDetached: true }
    }
    throw new CollaborationError(
      `Session ${target} is not a spawn child of yours; session_collab_retrieve lists your peers.`,
      'forbidden',
    )
  }
  const { title } = describeLaunchedPeer(grant)
  return store.transaction(() => {
    const { messages } = readCallerMailbox(store, callerSessionId, { from: [target] }, sessionTitle)
    // The child can no longer read the parent's unread mail: settle it as read.
    const lastSequence = store.lastSequenceOf(grant.grant_id)
    if (lastSequence > 0) store.ackMailbox(target, [{ grantId: grant.grant_id, lastSequence }])
    const { pendingStopWake: _pending, ...config } = parseGrantConfig<{ pendingStopWake?: unknown }>(grant.config_json)
    store.detachSpawnGrant(grant.grant_id, target, { ...config, detachedAt: new Date().toISOString() })
    const ids = store.messageIdsOf(grant.grant_id).map(mailboxMessageWakeId)
    // Stop wakes are named after the child session that stopped, including the ones it continues.
    const prefixes = continuationChain(store, target).map((id) => `collab-stop:${id}:`)
    wakes.cancelQueued(callerSessionId, { ids, prefixes })
    wakes.cancelQueued(target, { ids })
    return { status: 'detached', sessionId: target, title, ...(messages.length > 0 ? { messages } : {}) }
  })
}

/** `sessionId` and every session it continues, newest first. */
function continuationChain(store: CollaborationStore, sessionId: string): string[] {
  const chain = [sessionId]
  for (let previous = store.predecessorOf(sessionId); previous && !chain.includes(previous); previous = store.predecessorOf(previous)) {
    chain.push(previous)
  }
  return chain
}

export function normalizeMailboxContent(raw: unknown): string {
  const content = typeof raw === 'string' ? raw.trim() : ''
  if (!content) throw new CollaborationError('content must not be empty', 'invalid_argument')
  if (content.length > MAX_MAILBOX_CONTENT) {
    throw new CollaborationError('content may contain at most 100,000 characters', 'invalid_argument')
  }
  return content
}

/** What a person sees of `sessionId`'s unread mail; leaves it unread for the agent. */
export function listUnreadMailbox(
  store: CollaborationStore,
  sessionId: string,
  sessionTitle: SessionTitleLookup,
): CollaborationMailboxMessage[] {
  return store.unreadMessages(sessionId).map((row) => ({
    id: row.id,
    fromSessionId: row.sender_session_id,
    fromTitle: sessionTitle(row.sender_session_id)?.trim() || row.sender_session_id.slice(0, 8),
    content: row.content,
    createdAt: row.created_at,
  }))
}

/** Notification id of the wake `session_collab_send` queues for one mailbox row. */
export function mailboxMessageWakeId(messageId: string): string {
  return `collab-message:${messageId}`
}

/**
 * A retrieve already handed these messages to the reader. Drop wakes that
 * would start another turn only to find them gone. An admitted wake is left
 * alone — that turn is underway — and a message that arrives later keeps its
 * own id.
 */
export function cancelWakesForReadMessages(
  wakes: Pick<CollaborationWakeQueue, 'cancelQueued'>,
  recipientSessionId: string,
  messageIds: readonly string[],
): void {
  if (messageIds.length === 0) return
  wakes.cancelQueued(recipientSessionId, { ids: messageIds.map(mailboxMessageWakeId) })
}

/**
 * Drain the caller's unread messages (optionally only from `from` peers) and
 * list its peers. Channels share `limit` fairly ({@link CollaborationStore.peekMailbox}).
 */
export function readCallerMailbox(
  store: CollaborationStore,
  callerSessionId: string,
  options: {
    from?: string[]
    limit?: number
    /**
     * Leave the messages unread: the caller acknowledges `acks` with
     * `store.ackMailbox` once the reader has them. Until then a retrieve
     * returns them again.
     */
    deferAck?: boolean
  },
  sessionTitle: SessionTitleLookup,
): { messages: MailboxMessage[]; peers: CollaborationPeer[]; acks: MailboxAck[] } {
  const channels = listMailboxChannels(store, callerSessionId, sessionTitle)
  const peers = peersOf(channels)
  const from = options.from?.map((id) => id.trim()).filter(Boolean).map((id) => store.currentSessionFor(id)) ?? []
  if (from.length > 0) {
    const known = new Set(peers.map((peer) => peer.sessionId))
    const unknown = from.filter((id) => !known.has(id))
    if (unknown.length > 0) {
      throw new CollaborationError(
        `Not your collaboration peers: ${unknown.join(', ')}. `
        + (peers.length > 0 ? `Your peers: ${formatPeers(peers)}` : NO_PEERS_HINT),
        'forbidden',
      )
    }
  }
  const selected = from.length > 0
    ? channels.filter((channel) => from.includes(channel.peer.sessionId))
    : channels
  if (selected.length === 0) return { messages: [], peers, acks: [] }

  const limit = Math.min(MAX_MESSAGES_PER_RETRIEVE, Math.max(1, Math.floor(options.limit ?? MAX_MESSAGES_PER_RETRIEVE)))
  const peerByGrant = new Map(selected.map((channel) => [channel.grant.grant_id, channel.peer]))
  const batches = store.peekMailbox(callerSessionId, [...peerByGrant.keys()], limit)
  const acks = batches.map(({ grantId, rows }) => ({ grantId, lastSequence: rows[rows.length - 1]!.sequence }))
  if (!options.deferAck) store.ackMailbox(callerSessionId, acks)
  const messages = batches
    .flatMap(({ grantId, rows }) => rows.map((row): MailboxMessage => ({
      messageId: row.id,
      sequence: row.sequence,
      fromSessionId: row.sender_session_id,
      from: peerByGrant.get(grantId)!,
      content: row.content,
      createdAt: row.created_at,
    })))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  return { messages, peers, acks }
}
