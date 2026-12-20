import { describe, expect, it, vi } from 'vitest'
import { SESSION_DURABLE_EVENT, type EnvironmentEventEnvelope } from '@superone/shared/environment'
import type { NodeSessionRecord } from '../session/types'
import {
  buildWebhookSessionMessage,
  createRuntimeWebhookSessionSender,
  isRuntimeWebhookSessionActive,
  type RuntimeWebhookSessionStore,
} from './session-sender'

const BASE_INPUT = {
  sessionId: 's_1',
  sessionKey: 'org/repo#42',
  webhookId: 'wh_1',
  webhookName: 'GitHub',
  deliveryId: 'd_1',
  hookId: 'hk_1',
  receivedAt: '2026-12-20T02:00:00.000Z',
  prompt: 'Reply on #42:',
  summary: 'Comment by @bob',
  payload: { body: 'more logs' },
}

function makeSession(overrides: Partial<NodeSessionRecord> = {}): NodeSessionRecord {
  return {
    sessionId: 's_1',
    projectId: 'p_1',
    harnessId: 'claude',
    providerId: 'local',
    title: 'Issue #42',
    status: 'idle',
    transcript: [],
    pendingInteraction: null,
    providerResume: null,
    cwd: '/tmp/repo',
    createdAt: 1,
    updatedAt: 1,
    isPinned: false,
    isHidden: false,
    isUserRenamed: false,
    controllerClientSessionId: null,
    hostActionCapabilityVersion: 1,
    hostActionToolGroups: [],
    alwaysAllowedTools: [],
    ...overrides,
  }
}

describe('runtime webhook session sender', () => {
  it('builds consistent untrusted payload content and webhookTrigger metadata', () => {
    const built = buildWebhookSessionMessage(BASE_INPUT)
    expect(built.displayText).toBe('Reply on #42:')
    expect(built.content).toContain('<webhook_payload>')
    expect(built.content).toContain('more logs')
    expect(built.webhookTrigger).toEqual({
      webhookId: 'wh_1',
      webhookName: 'GitHub',
      sessionKey: 'org/repo#42',
      deliveryId: 'd_1',
      receivedAt: '2026-12-20T02:00:00.000Z',
      summary: 'Comment by @bob',
      payload: { body: 'more logs' },
    })
  })

  it('rejects closed, ended, settled, or missing sessions', async () => {
    const sessionsMap = new Map<string, NodeSessionRecord>([
      ['s_closed', makeSession({ sessionId: 's_closed', closed: true })],
      ['s_ended', makeSession({ sessionId: 's_ended', status: 'ended' })],
      ['s_settled', makeSession({ sessionId: 's_settled', isSettled: true })],
      ['s_live', makeSession({ sessionId: 's_live' })],
    ])
    const store: RuntimeWebhookSessionStore = {
      get: (id) => sessionsMap.get(id) ?? null,
      sendWithoutLease: vi.fn(async () => makeSession()),
      onEventsAppended: () => () => {},
    }
    expect(isRuntimeWebhookSessionActive(store, 's_missing')).toBe(false)
    expect(isRuntimeWebhookSessionActive(store, 's_closed')).toBe(false)
    expect(isRuntimeWebhookSessionActive(store, 's_ended')).toBe(false)
    expect(isRuntimeWebhookSessionActive(store, 's_settled')).toBe(false)
    expect(isRuntimeWebhookSessionActive(store, 's_live')).toBe(true)

    const sender = createRuntimeWebhookSessionSender(store)
    expect(await sender.send({ ...BASE_INPUT, sessionId: 's_settled' })).toEqual({
      status: 'error',
      reason: 'not_found',
      sessionId: 's_settled',
    })
    sender.dispose()
  })

  it('handles queue, skip, and queue-latest across streaming transitions', async () => {
    let current = makeSession({ status: 'streaming' })
    let listener: ((envelope: EnvironmentEventEnvelope) => void) | undefined
    const sent: Array<Record<string, unknown>> = []
    const store: RuntimeWebhookSessionStore = {
      get: (id) => (id === 's_1' ? current : null),
      sendWithoutLease: vi.fn(async (req: unknown) => {
        sent.push(req as Record<string, unknown>)
        return current
      }),
      onEventsAppended: (cb) => {
        listener = cb
        return () => {
          listener = undefined
        }
      },
    }
    const sender = createRuntimeWebhookSessionSender(store)

    expect(await sender.send({ ...BASE_INPUT, concurrency: 'skip' })).toEqual({
      status: 'skipped',
      reason: 'already_running',
      sessionId: 's_1',
    })
    expect(sent).toHaveLength(0)

    expect(await sender.send(BASE_INPUT)).toEqual({
      status: 'queued',
      sessionId: 's_1',
    })
    expect(sent).toHaveLength(1)
    expect(sent[0]?.source).toBe('automation')
    expect((sent[0]?.webhookTrigger as { sessionKey?: string }).sessionKey).toBe('org/repo#42')

    expect(await sender.send({ ...BASE_INPUT, deliveryId: 'd_2', concurrency: 'queue-latest' })).toEqual({
      status: 'queued',
      sessionId: 's_1',
    })
    expect(await sender.send({ ...BASE_INPUT, deliveryId: 'd_3', concurrency: 'queue-latest' })).toEqual({
      status: 'queued',
      sessionId: 's_1',
    })
    expect(sent).toHaveLength(1)

    current = makeSession({ status: 'idle' })
    listener?.({
      aggregateType: 'session',
      aggregateId: 's_1',
      eventType: SESSION_DURABLE_EVENT.turnCompleted,
      payload: { status: 'idle' },
    } as EnvironmentEventEnvelope)
    await new Promise((r) => setTimeout(r, 10))
    expect(sent).toHaveLength(2)
    expect((sent[1]?.webhookTrigger as { deliveryId?: string }).deliveryId).toBe('d_3')
    sender.dispose()
  })

  it('catches deliver failures and returns structured error result', async () => {
    const store: RuntimeWebhookSessionStore = {
      get: () => makeSession({ status: 'idle' }),
      sendWithoutLease: vi.fn(async () => {
        throw new Error('Session is still stopping')
      }),
      onEventsAppended: () => () => {},
    }
    const sender = createRuntimeWebhookSessionSender(store)
    expect(await sender.send(BASE_INPUT)).toEqual({
      status: 'error',
      reason: 'Session is still stopping',
      sessionId: 's_1',
    })
    sender.dispose()
  })
})
