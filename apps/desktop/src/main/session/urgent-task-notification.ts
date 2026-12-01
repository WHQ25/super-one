import { CollaborationWakeDeferredError } from '@superone/runtime/collaboration'
import { resolveHarnessCapabilities } from '@superone/shared/harness/harness-capabilities'
import log from '../logger'
import { enqueueSessionQueueOp, queuedSteerCommand } from './session-queue'
import { taskNotificationRequest } from './task-notification-queue'
import type { Session, TaskNotificationAdmissionOptions } from './types'

/**
 * Deliver an urgent host wake (collaboration mail) to `session` now. A running
 * turn whose harness steers queued input takes it through that steer; any other
 * running turn is stopped first, so the wake runs next. A wake the turn does
 * not take is withdrawn and left to its queue as ordinary mail
 * ({@link CollaborationWakeDeferredError}).
 */
export async function admitUrgentTaskNotification(session: Session, content: string, opts: TaskNotificationAdmissionOptions): Promise<void> {
  if (!session.isStreaming()) return session.admitTaskNotification(content, opts)
  const harnessId = session.snapshot.harnessId
  const steer = resolveHarnessCapabilities(harnessId).supportsQueuedSteer ? queuedSteerCommand(harnessId, opts.clientMessageId) : null
  if (steer) return steerIntoTurn(session, content, opts, steer)
  try {
    await session.interrupt()
  } catch (error) {
    throw new CollaborationWakeDeferredError(`Could not stop the turn for urgent mail: ${String(error)}`)
  }
  return session.admitTaskNotification(content, opts)
}

/** The composer's steer: queue the wake behind the turn, then move it into the turn. */
function steerIntoTurn(
  session: Session,
  content: string,
  opts: TaskNotificationAdmissionOptions,
  steer: NonNullable<ReturnType<typeof queuedSteerCommand>>,
): Promise<void> {
  return enqueueSessionQueueOp(session.id, async () => {
    let accepted = false
    const receipt = await session.send({ ...taskNotificationRequest(content.trim()), clientMessageId: opts.clientMessageId, priority: 'next' }, {
      providerOrigin: 'host',
      beforeInput: opts.beforeInput,
      onInputAccepted: () => { accepted = true; opts.onInputAccepted?.() },
    })
    if (receipt?.duplicate || accepted) return
    try {
      await session.dispatchBackendCommand(steer)
    } catch (error) {
      log.warn('[urgent-task-notification] steer failed sid=%s: %s', session.id, error instanceof Error ? error.message : String(error))
    }
    // Withdrawn here, it waits in the wake queue for the turn's end; not found, the turn took it.
    if (!accepted && await session.dequeueMessage(opts.clientMessageId)) {
      throw new CollaborationWakeDeferredError('The running turn did not take the urgent mail')
    }
  })
}
