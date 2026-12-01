import { describe, expect, it, vi } from 'vitest'
import { CollaborationWakeDeferredError } from '@superone/runtime/collaboration'
import type { SendMessageRequest } from '@superone/shared/agent-types'

vi.mock('../logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

import { admitUrgentTaskNotification } from './urgent-task-notification'
import type { Session, SessionSendOptions } from './types'

function busySession(harnessId: string, opts: { steerTakes?: boolean; interruptFails?: boolean } = {}) {
  let queued: SessionSendOptions | undefined
  const calls: string[] = []
  const session = {
    id: 'peer',
    snapshot: { harnessId },
    isStreaming: () => !calls.includes('interrupt'),
    send: vi.fn(async (request: SendMessageRequest, options?: SessionSendOptions) => {
      calls.push(`send:${request.priority ?? 'now'}:${request.source}`)
      queued = options
    }),
    dispatchBackendCommand: vi.fn(async (command: { kind: string }) => {
      calls.push(command.kind)
      if (opts.steerTakes === false) throw new Error('steer refused')
      queued?.onInputAccepted?.()
    }),
    dequeueMessage: vi.fn(async () => { calls.push('dequeue'); return true }),
    interrupt: vi.fn(async () => {
      if (opts.interruptFails) throw new Error('not confirmed')
      calls.push('interrupt')
      return true
    }),
    admitTaskNotification: vi.fn(async (_content: string, options?: { onInputAccepted?: () => void }) => {
      calls.push('admit')
      options?.onInputAccepted?.()
    }),
  }
  return { session: session as unknown as Session, calls }
}

const wake = () => ({ clientMessageId: 'collab-message:1', onInputAccepted: vi.fn() })

describe('urgent mail for a running turn', () => {
  it('steers the notice into the turn of a harness that takes queued steering', async () => {
    const { session, calls } = busySession('claude')
    const opts = wake()
    await admitUrgentTaskNotification(session, 'Mail is ready.', opts)
    expect(calls).toEqual(['send:next:task-notification', 'claude.steer_queued'])
    expect(opts.onInputAccepted).toHaveBeenCalledOnce()
  })

  it('stops the turn of a harness that cannot take input mid-turn, then delivers the notice next', async () => {
    const { session, calls } = busySession('opencode')
    await admitUrgentTaskNotification(session, 'Mail is ready.', wake())
    expect(calls).toEqual(['interrupt', 'admit'])
  })

  it('withdraws a notice the turn did not take and leaves it to the wake queue, without stopping the turn', async () => {
    const { session, calls } = busySession('codex', { steerTakes: false })
    const opts = wake()
    await expect(admitUrgentTaskNotification(session, 'Mail is ready.', opts)).rejects.toBeInstanceOf(CollaborationWakeDeferredError)
    expect(calls).toEqual(['send:next:task-notification', 'codex.steer_queued', 'dequeue'])
    expect(opts.onInputAccepted).not.toHaveBeenCalled()
  })

  it('leaves the notice queued when the turn cannot be stopped', async () => {
    const { session, calls } = busySession('opencode', { interruptFails: true })
    await expect(admitUrgentTaskNotification(session, 'Mail is ready.', wake())).rejects.toBeInstanceOf(CollaborationWakeDeferredError)
    expect(calls).toEqual([])
  })
})
