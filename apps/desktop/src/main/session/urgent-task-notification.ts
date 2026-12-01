import { CollaborationWakeDeferredError } from '@superone/runtime/collaboration'
import log from '../logger'
import { enqueueSessionQueueOp, queuedSteerCommand } from './session-queue'
import { taskNotificationRequest } from './task-notification-queue'
import type { Session, TaskNotificationAdmissionOptions } from './types'

/**
 * Deliver an urgent host wake (collaboration mail) to `session` now. A running
 * turn first gets it through the harness's queued steer; a turn that does not
 * take it (no steer, or the runtime refuses one) is stopped, so the wake runs
 * next. A stop that fails leaves the wake to its queue as ordinary mail
 * ({@link CollaborationWakeDeferredError}).
 */
export async function admitUrgentTaskNotification(session: Session, content: string, opts: TaskNotificationAdmissionOptions): Promise<void> {
  if (!session.isStreaming()) return session.admitTaskNotification(content, opts)
  const steer = queuedSteerCommand(session.snapshot.harnessId, opts.clientMessageId)
  if (steer && await steerIntoTurn(session, content, opts, steer)) return
  if (session.isStreaming()) try {
    await session.interrupt()
  } catch (error) {
    throw new CollaborationWakeDeferredError(`Could not stop the turn for urgent mail: ${String(error)}`)
  }
  return session.admitTaskNotification(content, opts)
}

/**
 * The composer's steer: queue the wake behind the turn, then move it into the
 * turn. Stable inbox work otherwise stays out of backend queues; here the wake
 * sits there only until the steer, and is withdrawn if the turn does not take
 * it, so no backend queue outlives this call holding it. False when withdrawn.
 */
function steerIntoTurn(
  session: Session,
  content: string,
  opts: TaskNotificationAdmissionOptions,
  steer: NonNullable<ReturnType<typeof queuedSteerCommand>>,
): Promise<boolean> {
  return enqueueSessionQueueOp(session.id, async () => {
    let accepted = false
    const receipt = await session.send({ ...taskNotificationRequest(content.trim()), clientMessageId: opts.clientMessageId, priority: 'next' }, {
      providerOrigin: 'host',
      beforeInput: opts.beforeInput,
      onInputAccepted: () => { accepted = true; opts.onInputAccepted?.() },
    })
    if (receipt?.duplicate || accepted) return true
    try {
      await session.dispatchBackendCommand(steer)
    } catch (error) {
      log.warn('[urgent-task-notification] steer failed sid=%s: %s', session.id, error instanceof Error ? error.message : String(error))
    }
    // Not found in the queue: the turn took it.
    return accepted || !await session.dequeueMessage(opts.clientMessageId)
  })
}
