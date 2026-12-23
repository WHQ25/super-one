import { CollaborationWakeQueue } from '@superone/runtime/collaboration'
import { getBotService } from '../bots/bot-service'
import { getDb } from '../db/database'
import log from '../logger'
import { runHostReaction } from './control-context'
import { isCollaborationTargetReadOnly, resolveLiveSession } from './collaboration-target'
import { remoteCollabTarget, sendToRemoteChild } from './collaboration-remote'
import { admitUrgentTaskNotification } from './urgent-task-notification'
import { settlePredecessorOnFirstReply } from './session-continuation'
import type { SessionManager } from './types'

const queues = new WeakMap<ReturnType<typeof getDb>, CollaborationWakeQueue>()
const subscriptions = new WeakMap<ReturnType<typeof getDb>, () => void>()

/** Producer acknowledgement is a durable local inbox write, independent of the harness. */
export function collaborationWakeQueue(host: SessionManager): CollaborationWakeQueue {
  const db = getDb()
  const existing = queues.get(db)
  if (existing) return existing
  const queue = new CollaborationWakeQueue(db, {
    canAdmit: (sessionId, { urgent }) => {
      // A paused bot takes no turn: what its work sessions report waits until it is resumed.
      if (getBotService()?.holdsTurns(sessionId)) return false
      const session = host.getSession(sessionId)
      // Urgent mail may enter a running turn: `admitUrgentTaskNotification` steers it in or stops the turn.
      return !session || (session.activityStatus() !== 'error' && (urgent || !session.isStreaming()) && session.getPendingInteractions().length === 0)
    },
    admit: (sessionId, content, notificationId, onInputAccepted, beforeInput, admission) => runHostReaction(async () => {
      if (remoteCollabTarget(sessionId)) {
        await sendToRemoteChild(sessionId, content, { clientMessageId: notificationId, source: 'task-notification' })
        return
      }
      const session = resolveLiveSession(host, sessionId)
      if (!session) throw new Error(`Notification recipient is unavailable: ${sessionId}`)
      if (isCollaborationTargetReadOnly(sessionId, session)) throw new Error(`Notification recipient is read-only: ${sessionId}`)
      const opts = { clientMessageId: notificationId, onInputAccepted, beforeInput }
      await (admission?.urgent ? admitUrgentTaskNotification(session, content, opts) : session.admitTaskNotification(content, opts))
    }),
    warn: (message) => log.warn(message),
  })
  queues.set(db, queue)
  const unsubscribe = host.onAny?.((sessionId, event, replay) => {
    if (replay) return
    queue.observe(sessionId, event)
    if (event.type === 'content_delta' || event.type === 'message_complete') {
      settlePredecessorOnFirstReply(sessionId)
    }
    if (event.type === 'status_change' || event.type === 'interaction_resolved') queue.start()
  })
  if (unsubscribe) subscriptions.set(db, unsubscribe)
  return queue
}

/** The queue {@link collaborationWakeQueue} started for the current database; null before startup. */
export function startedCollaborationWakeQueue(): CollaborationWakeQueue | null {
  return queues.get(getDb()) ?? null
}

export function stopCollaborationWakes(): void {
  const db = getDb()
  queues.get(db)?.dispose()
  subscriptions.get(db)?.()
}
