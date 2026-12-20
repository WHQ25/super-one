import type { WebhookTriggerMessageMeta } from '@superone/shared/agent-types'
import { SESSION_DURABLE_EVENT, type EnvironmentEventEnvelope } from '@superone/shared/environment'
import { newMessageId } from '@superone/shared/message-id'
import type { SessionRuntime } from '../session/session-runtime'
import { buildWebhookPayloadPrompt } from './dispatcher'
import type { WebhookSendToSessionInput } from './types'

export interface WebhookSessionMessage {
  content: string
  displayText: string
  webhookTrigger: WebhookTriggerMessageMeta
}

export interface WebhookSessionDeliveryResult {
  status: 'started' | 'queued' | 'skipped' | 'error'
  reason?: string
  sessionId?: string
}

export interface WebhookSessionSender {
  send: (input: WebhookSendToSessionInput) => Promise<WebhookSessionDeliveryResult>
  dispose: () => void
}

export interface WebhookSessionSenderCoreDeps<TSession> {
  isSessionActive: (sessionId: string) => boolean
  resolveSession: (sessionId: string) => TSession | null | undefined | Promise<TSession | null | undefined>
  isStreaming: (session: TSession) => boolean
  deliver: (session: TSession, input: WebhookSendToSessionInput, queued: boolean) => Promise<void>
  subscribeTurnEnd?: (cb: (sessionId: string) => void) => () => void
  subscribeSessionClosed?: (cb: (sessionId: string) => void) => () => void
  onError?: (sessionId: string, error: unknown) => void
}

export function buildWebhookSessionMessage(input: WebhookSendToSessionInput): WebhookSessionMessage {
  const basePrompt = input.prompt?.trim() ?? ''
  const displayText = basePrompt || input.summary?.trim() || `Webhook delivery from ${input.webhookName}`
  const content = buildWebhookPayloadPrompt(basePrompt || displayText, input.payload)
  const webhookTrigger: WebhookTriggerMessageMeta = {
    webhookId: input.webhookId,
    webhookName: input.webhookName,
    ...(input.sessionKey ? { sessionKey: input.sessionKey } : {}),
    deliveryId: input.deliveryId,
    receivedAt: input.receivedAt,
    ...(input.summary ? { summary: input.summary } : {}),
    ...(input.payload !== undefined ? { payload: input.payload } : {}),
  }
  return { content, displayText, webhookTrigger }
}

export function createWebhookSessionSenderCore<TSession>(
  deps: WebhookSessionSenderCoreDeps<TSession>,
): WebhookSessionSender {
  const pendingLatest = new Map<string, WebhookSendToSessionInput>()
  let disposed = false

  const flushLatest = (sessionId: string) => {
    if (disposed) return
    const next = pendingLatest.get(sessionId)
    if (!next) return
    pendingLatest.delete(sessionId)
    void send(next).catch((err) => {
      deps.onError?.(sessionId, err)
    })
  }

  const unsubscribeTurnEnd = deps.subscribeTurnEnd?.(flushLatest)
  const unsubscribeClosed = deps.subscribeSessionClosed?.((sessionId) => {
    pendingLatest.delete(sessionId)
  })

  const send: WebhookSessionSender['send'] = async (input) => {
    if (disposed) {
      return { status: 'error', reason: 'disposed', sessionId: input.sessionId }
    }
    if (!deps.isSessionActive(input.sessionId)) {
      return { status: 'error', reason: 'not_found', sessionId: input.sessionId }
    }
    let session: TSession | null | undefined
    try {
      session = await deps.resolveSession(input.sessionId)
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err)
      return { status: 'error', reason: reason || 'resolve_failed', sessionId: input.sessionId }
    }
    if (disposed) {
      return { status: 'error', reason: 'disposed', sessionId: input.sessionId }
    }
    if (!session) {
      return { status: 'error', reason: 'not_found', sessionId: input.sessionId }
    }
    if (deps.isStreaming(session)) {
      const concurrency = input.concurrency ?? 'queue'
      if (concurrency === 'skip') {
        return { status: 'skipped', reason: 'already_running', sessionId: input.sessionId }
      }
      if (concurrency === 'queue-latest') {
        pendingLatest.set(input.sessionId, input)
        return { status: 'queued', sessionId: input.sessionId }
      }
      try {
        await deps.deliver(session, input, true)
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err)
        return { status: 'error', reason: reason || 'deliver_failed', sessionId: input.sessionId }
      }
      return { status: 'queued', sessionId: input.sessionId }
    }
    try {
      await deps.deliver(session, input, false)
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err)
      return { status: 'error', reason: reason || 'deliver_failed', sessionId: input.sessionId }
    }
    return { status: 'started', sessionId: input.sessionId }
  }

  return {
    send,
    dispose: () => {
      disposed = true
      unsubscribeTurnEnd?.()
      unsubscribeClosed?.()
      pendingLatest.clear()
    },
  }
}

export type RuntimeWebhookSessionStore = Pick<SessionRuntime, 'get' | 'sendWithoutLease' | 'onEventsAppended'>

const TERMINAL_DURABLE_EVENTS = new Set<string>([
  SESSION_DURABLE_EVENT.turnCompleted,
  SESSION_DURABLE_EVENT.turnError,
  SESSION_DURABLE_EVENT.turnInterrupted,
])

export function isRuntimeWebhookSessionActive(
  sessions: Pick<SessionRuntime, 'get'>,
  sessionId: string,
): boolean {
  const session = sessions.get(sessionId)
  return Boolean(session && !session.closed && session.status !== 'ended' && !session.isSettled)
}

export function createRuntimeWebhookSessionSender(
  sessions: RuntimeWebhookSessionStore,
  opts?: { onError?: (sessionId: string, error: unknown) => void },
): WebhookSessionSender {
  let onTurnEnd: ((sessionId: string) => void) | undefined
  let onSessionClosed: ((sessionId: string) => void) | undefined
  let unsubscribeEvents: (() => void) | undefined
  const ensureSubscribed = () => {
    if (unsubscribeEvents) return
    unsubscribeEvents = sessions.onEventsAppended((envelope: EnvironmentEventEnvelope) => {
      if (envelope.aggregateType !== 'session') return
      if (TERMINAL_DURABLE_EVENTS.has(envelope.eventType)) {
        onTurnEnd?.(envelope.aggregateId)
        return
      }
      if (
        envelope.eventType === SESSION_DURABLE_EVENT.removed
        || (envelope.eventType === SESSION_DURABLE_EVENT.uiFlags
          && (envelope.payload as { isSettled?: unknown } | undefined)?.isSettled === true)
      ) {
        onSessionClosed?.(envelope.aggregateId)
      }
    })
  }
  const releaseIfUnused = () => {
    if (!onTurnEnd && !onSessionClosed) {
      unsubscribeEvents?.()
      unsubscribeEvents = undefined
    }
  }
  return createWebhookSessionSenderCore({
    isSessionActive: (sessionId) => isRuntimeWebhookSessionActive(sessions, sessionId),
    resolveSession: (sessionId) => sessions.get(sessionId),
    isStreaming: (session) => session.status === 'streaming',
    deliver: async (session, input) => {
      const { content, displayText, webhookTrigger } = buildWebhookSessionMessage(input)
      await sessions.sendWithoutLease({
        sessionId: session.sessionId,
        text: content,
        source: 'automation',
        userMessageContent: [{ type: 'text', text: displayText }],
        webhookTrigger,
        requestId: `webhook-${input.webhookId}-${newMessageId('auto')}`,
      })
    },
    subscribeTurnEnd: (cb) => {
      onTurnEnd = cb
      ensureSubscribed()
      return () => {
        onTurnEnd = undefined
        releaseIfUnused()
      }
    },
    subscribeSessionClosed: (cb) => {
      onSessionClosed = cb
      ensureSubscribed()
      return () => {
        onSessionClosed = undefined
        releaseIfUnused()
      }
    },
    onError: opts?.onError,
  })
}
