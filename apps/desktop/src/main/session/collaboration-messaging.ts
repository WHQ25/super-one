/**
 * session_collab_send / session_collab_retrieve: the durable mailbox between
 * a parent and its spawn child, or between link peers. The host authorizes by
 * the calling session; peers are addressed by session id.
 */

import {
  EMPTY_MAILBOX_HINT,
  NO_PEERS_HINT,
  cancelWakesForReadMessages,
  detachSpawnChild,
  normalizeMailboxContent,
  readCallerMailbox,
  readOnlyTargetMessage as collaborationTargetReadOnlyMessage,
  resolveSendChannel,
} from '@superone/runtime/collaboration'
import type { CollaborationPeer } from '@superone/runtime/collaboration'
import { denyMainThreadOnlyIfSubagent } from '../mcp/main-thread-session-guard'
import { describeCollaborationChild } from './collaboration-lifecycle'
import { collaborationWakeQueue } from './collaboration-wakes'
import { forwardToExternalParent } from './collaboration-external-parent'
import { collaborationStore as store, notifyCollaborationMailboxChanged } from './collaboration-mailbox'
import {
  errorResult,
  isCollaborationTargetReadOnly,
  notifyCollaborationSessionsChanged,
  sessionTitle,
  toolResult,
  wakeCollaborationPeer,
} from './collaboration-host'
import type { SessionManager } from './types'
import { getBotService } from '../bots/bot-service'
import { getDb } from '../db/database'

export interface SessionSendArgs {
  /** Peer session id. Optional for a spawn child (its parent) or a caller with one peer. */
  to?: string
  content: string
  clientMessageId?: string
  /** Reach the peer during its running turn (see `session_collab_send`). */
  urgent?: boolean
}

export async function sendSessionMessage(
  callerSessionId: string,
  args: SessionSendArgs,
  host: SessionManager,
  signal?: AbortSignal,
) {
  const denied = await denyMainThreadOnlyIfSubagent(callerSessionId, 'session_collab_send')
  if (denied) return toolResult(denied, true)
  const forwarded = await forwardToExternalParent(callerSessionId, 'session_collab_send', args, signal)
  if (forwarded) return forwarded
  const grants = store()
  let channel: ReturnType<typeof resolveSendChannel>
  let content: string
  try {
    channel = resolveSendChannel(grants, callerSessionId, args.to, sessionTitle)
    content = normalizeMailboxContent(args.content)
  } catch (error) {
    return errorResult(error)
  }
  const recipientSessionId = channel.peer.sessionId

  const liveRecipient = host.getSession(recipientSessionId)
  if (isCollaborationTargetReadOnly(recipientSessionId, liveRecipient)) {
    return toolResult({
      status: 'error',
      message: collaborationTargetReadOnlyMessage(recipientSessionId),
    }, true)
  }

  let insert: ReturnType<typeof grants.appendMessage>
  try {
    insert = getDb().transaction(() => {
      const inserted = grants.appendMessage({
        grantId: channel.grant.grant_id,
        senderSessionId: callerSessionId,
        recipientSessionId,
        clientMessageId: args.clientMessageId,
        content,
      })
      // Mailbox content and its wake are committed together. Reused sends
      // also repair legacy mailbox rows without duplicating an admitted wake.
      wakeCollaborationPeer(host, recipientSessionId, callerSessionId, inserted.row.id, args.urgent === true)
      return inserted
    })()
  } catch (error) {
    return errorResult(error)
  }
  if (!insert.reused) notifyCollaborationMailboxChanged(recipientSessionId)
  return toolResult({
    status: 'sent',
    messageId: insert.row.id,
    sequence: insert.row.sequence,
    reused: insert.reused,
    to: channel.peer,
    peerSessionId: recipientSessionId,
    // Durable, but not read yet: a paused bot's sessions take no turn.
    ...(getBotService()?.holdsTurns(recipientSessionId) ? { note: 'Its bot is paused: the message is delivered when the user resumes the bot.' } : {}),
  })
}

export interface SessionRetrieveArgs {
  /** Only drain messages from these peer session ids. Default: every peer. */
  from?: string[]
}

/**
 * Child peers also carry what they are doing, so a woken parent can decide
 * without reading transcripts. Reading does not control notification delivery.
 */
function withChildStatus(peers: CollaborationPeer[], host: SessionManager) {
  const now = Date.now()
  return Promise.all(peers.map(async (peer) => {
    if (peer.relation !== 'child') return peer
    const status = await describeCollaborationChild(host, peer.sessionId, now)
    return { ...peer, ...status }
  }))
}

/**
 * Non-blocking mailbox read. Advances this endpoint's cursor for any messages
 * currently available and lists the caller's peers. Peers are woken via task
 * notification on send; the agent calls this after a wake, or to rediscover
 * who it can message.
 *
 * With `deferAck` the messages stay unread: it receives the acknowledgement
 * to run once the reply reached the reader, and until then a retrieve returns
 * them again.
 */
export async function retrieveSessionMessages(
  callerSessionId: string,
  args: SessionRetrieveArgs,
  host: SessionManager,
  signal?: AbortSignal,
  deferAck?: (ack: () => void) => void,
) {
  const denied = await denyMainThreadOnlyIfSubagent(callerSessionId, 'session_collab_retrieve')
  if (denied) return toolResult(denied, true)
  const forwarded = await forwardToExternalParent(callerSessionId, 'session_collab_retrieve', args, signal)
  if (forwarded) return forwarded
  let read: ReturnType<typeof readCallerMailbox>
  try {
    read = readCallerMailbox(store(), callerSessionId, { from: args.from, deferAck: Boolean(deferAck) }, sessionTitle)
  } catch (error) {
    return errorResult(error)
  }
  const { messages, acks } = read
  let peers: Awaited<ReturnType<typeof withChildStatus>>
  try {
    peers = await withChildStatus(read.peers, host)
  } catch (error) {
    return errorResult(error)
  }
  // Ack and wake withdrawal commit together. A deferred reply that never
  // arrives leaves the messages unread, so their wakes must stay queued.
  const commit = () => {
    if (messages.length === 0) return
    if (deferAck) store().ackMailbox(callerSessionId, acks)
    cancelWakesForReadMessages(collaborationWakeQueue(host), callerSessionId, messages.map((message) => message.messageId))
    notifyCollaborationMailboxChanged(callerSessionId)
  }
  if (deferAck) deferAck(commit)
  else commit()
  if (messages.length > 0) return toolResult({ status: 'messages', messages, peers })
  return toolResult({
    status: 'empty',
    messages: [],
    peers,
    hint: peers.length > 0 ? EMPTY_MAILBOX_HINT : NO_PEERS_HINT,
  })
}

export interface SessionDetachArgs {
  /** The spawn child to stop supervising. */
  sessionId: string
}

/**
 * session_collab_detach: the parent stops supervising a spawn child the user
 * took over. Its stops and messages no longer wake the parent; the child runs on.
 */
export async function detachSessionChild(callerSessionId: string, args: SessionDetachArgs, host: SessionManager) {
  const denied = await denyMainThreadOnlyIfSubagent(callerSessionId, 'session_collab_detach')
  if (denied) return toolResult(denied, true)
  let result: ReturnType<typeof detachSpawnChild>
  try {
    result = detachSpawnChild(store(), collaborationWakeQueue(host), callerSessionId, args.sessionId, sessionTitle)
  } catch (error) {
    return errorResult(error)
  }
  if (!result.alreadyDetached) {
    notifyCollaborationMailboxChanged(callerSessionId)
    notifyCollaborationMailboxChanged(result.sessionId)
    // The child leaves the parent's tree in the sidebar.
    notifyCollaborationSessionsChanged()
  }
  return toolResult(result)
}
