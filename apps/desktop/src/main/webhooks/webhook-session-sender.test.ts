import { describe, expect, it, vi } from 'vitest'
import type { AgentEvent } from '@superone/shared/agent-types'
import { currentControlScope, runRpcControl } from '../session/control-context'
import { createWebhookSessionSender, type WebhookSessionLike } from './webhook-session-sender'

function makeSession(streaming = false): WebhookSessionLike & { send: ReturnType<typeof vi.fn> } {
  return {
    isStreaming: () => streaming,
    send: vi.fn(async () => undefined),
  }
}

const BASE_INPUT = {
  sessionId: 's_1',
  sessionKey: 'org/repo#42',
  webhookId: 'wh_1',
  webhookName: 'GitHub',
  deliveryId: 'd_1',
  hookId: 'hk_1',
  receivedAt: '2026-12-20T02:00:00.000Z',
  prompt: 'Developer replied on issue #42:',
  summary: 'Comment by @alice',
  payload: { body: 'Here are the logs' },
}

describe('createWebhookSessionSender', () => {
  it('returns not_found when session is inactive or cannot be resumed', async () => {
    const sender = createWebhookSessionSender({
      getSession: () => null,
      resumeSession: async () => null,
      isSessionActive: (id) => id === 's_active',
    })
    await expect(sender.send({ ...BASE_INPUT, sessionId: 's_gone' })).resolves.toEqual({
      status: 'error',
      reason: 'not_found',
      sessionId: 's_gone',
    })
    await expect(sender.send({ ...BASE_INPUT, sessionId: 's_active' })).resolves.toEqual({
      status: 'error',
      reason: 'not_found',
      sessionId: 's_active',
    })
  })

  it('resumes unloaded session and sends with webhookTrigger metadata', async () => {
    const session = makeSession(false)
    const resumeSession = vi.fn(async () => session)
    const sender = createWebhookSessionSender({
      getSession: () => null,
      resumeSession,
      isSessionActive: () => true,
    })

    await expect(sender.send(BASE_INPUT)).resolves.toEqual({ status: 'started', sessionId: 's_1' })
    expect(resumeSession).toHaveBeenCalledWith('s_1', { passive: true })
    expect(session.send).toHaveBeenCalledTimes(1)
    const sent = session.send.mock.calls[0][0]
    expect(sent.priority).toBeUndefined()
    expect(sent.source).toBe('automation')
    expect(sent.content).toContain('<webhook_payload>')
    expect(sent.content).toContain('Here are the logs')
    expect(sent.userMessageContent).toEqual([{ type: 'text', text: BASE_INPUT.prompt }])
    expect(sent.webhookTrigger).toMatchObject({
      webhookId: 'wh_1',
      webhookName: 'GitHub',
      sessionKey: 'org/repo#42',
      deliveryId: 'd_1',
      summary: 'Comment by @alice',
    })
  })

  it('queues by default and skips when concurrency is skip during streaming', async () => {
    const session = makeSession(true)
    const sender = createWebhookSessionSender({
      getSession: () => session,
      resumeSession: async () => session,
      isSessionActive: () => true,
    })

    await expect(sender.send(BASE_INPUT)).resolves.toEqual({ status: 'queued', sessionId: 's_1' })
    expect(session.send.mock.calls[0][0].priority).toBe('next')

    await expect(sender.send({ ...BASE_INPUT, concurrency: 'skip' })).resolves.toEqual({
      status: 'skipped',
      reason: 'already_running',
      sessionId: 's_1',
    })
    expect(session.send).toHaveBeenCalledTimes(1)
  })

  it('coalesces queue-latest deliveries and flushes on message_complete', async () => {
    let streaming = true
    let listener: ((event: AgentEvent) => void) | undefined
    const session = {
      isStreaming: () => streaming,
      send: vi.fn(async () => undefined),
    }
    const sender = createWebhookSessionSender({
      getSession: () => session,
      resumeSession: async () => session,
      isSessionActive: () => true,
      subscribeEvents: (cb) => {
        listener = cb
        return () => {
          listener = undefined
        }
      },
    })

    await expect(sender.send({ ...BASE_INPUT, deliveryId: 'd_1', prompt: 'first', concurrency: 'queue-latest' }))
      .resolves.toEqual({ status: 'queued', sessionId: 's_1' })
    await expect(sender.send({ ...BASE_INPUT, deliveryId: 'd_2', prompt: 'second', concurrency: 'queue-latest' }))
      .resolves.toEqual({ status: 'queued', sessionId: 's_1' })
    expect(session.send).not.toHaveBeenCalled()

    streaming = false
    listener?.({ type: 'message_complete', sessionId: 's_1' } as AgentEvent)
    await new Promise((r) => setTimeout(r, 10))
    expect(session.send).toHaveBeenCalledTimes(1)
    expect(session.send.mock.calls[0][0].webhookTrigger.deliveryId).toBe('d_2')
    sender.dispose()
  })

  it('resolves on onAccepted inside host reaction without awaiting full turn and catches resumeSession throws', async () => {
    let finishTurn!: () => void
    const turnPromise = new Promise<void>((resolve) => {
      finishTurn = resolve
    })
    let seenScope: unknown = 'unset'
    let seenOrigin: unknown = 'unset'
    const session: WebhookSessionLike = {
      isStreaming: () => false,
      send: vi.fn((_req, opts) => {
        seenScope = currentControlScope()
        seenOrigin = opts?.providerOrigin
        opts?.onAccepted?.()
        return turnPromise
      }),
    }
    const sender = createWebhookSessionSender({
      getSession: () => session,
      resumeSession: () => {
        throw new Error('session missing')
      },
      isSessionActive: () => true,
    })

    const result = await runRpcControl('mesh:peer', { sessionId: 's_1' }, () => sender.send(BASE_INPUT))
    expect(result).toEqual({ status: 'started', sessionId: 's_1' })
    expect(seenScope).toBeUndefined()
    expect(seenOrigin).toBe('host')
    finishTurn()

    const failingSender = createWebhookSessionSender({
      getSession: () => null,
      resumeSession: () => {
        throw new Error('session missing')
      },
      isSessionActive: () => true,
    })
    await expect(failingSender.send(BASE_INPUT)).resolves.toEqual({
      status: 'error',
      reason: 'session missing',
      sessionId: 's_1',
    })
  })
})
