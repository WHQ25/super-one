import type { AgentEvent, ContentBlock, WebhookTriggerMessageMeta } from '@superone/shared/agent-types'
import { newMessageId } from '@superone/shared/message-id'
import {
  buildWebhookSessionMessage,
  createWebhookSessionSenderCore,
  type WebhookSessionSender,
} from '@superone/runtime/webhooks'
import { runHostReaction } from '../session/control-context'
import type { SessionSendOptions } from '../session/types'

export type { WebhookSessionSender }

export interface WebhookSessionLike {
  isStreaming: () => boolean
  send: (
    request: {
      content: string
      userMessageContent?: ContentBlock[]
      source?: 'automation'
      webhookTrigger?: WebhookTriggerMessageMeta
      clientMessageId: string
      priority?: 'next'
    },
    opts?: SessionSendOptions,
  ) => Promise<unknown>
}

export interface WebhookSessionSenderDeps {
  getSession: (sessionId: string) => WebhookSessionLike | null | undefined
  resumeSession: (
    sessionId: string,
    opts?: { passive?: boolean },
  ) => WebhookSessionLike | null | undefined | Promise<WebhookSessionLike | null | undefined>
  isSessionActive: (sessionId: string) => boolean
  subscribeEvents?: (cb: (event: AgentEvent) => void) => () => void
  onError?: (sessionId: string, error: unknown) => void
}

export function createWebhookSessionSender(deps: WebhookSessionSenderDeps): WebhookSessionSender {
  return createWebhookSessionSenderCore({
    isSessionActive: deps.isSessionActive,
    resolveSession: (sessionId) => deps.getSession(sessionId) ?? deps.resumeSession(sessionId, { passive: true }),
    isStreaming: (session) => session.isStreaming(),
    deliver: (session, input, queued) =>
      runHostReaction(
        () =>
          new Promise<void>((resolve, reject) => {
            let accepted = false
            const settleAccepted = () => {
              if (accepted) return
              accepted = true
              resolve()
            }
            const { content, displayText, webhookTrigger } = buildWebhookSessionMessage(input)
            void session
              .send(
                {
                  content,
                  userMessageContent: [{ type: 'text', text: displayText }],
                  source: 'automation',
                  webhookTrigger,
                  clientMessageId: newMessageId('auto'),
                  ...(queued ? { priority: 'next' as const } : {}),
                },
                { providerOrigin: 'host', onAccepted: settleAccepted },
              )
              .then(
                () => settleAccepted(),
                (err) => {
                  if (!accepted) reject(err)
                  else deps.onError?.(input.sessionId, err)
                },
              )
          }),
      ),
    subscribeTurnEnd: deps.subscribeEvents
      ? (cb) =>
          deps.subscribeEvents!((event) => {
            if (
              event.sessionId
              && (event.type === 'message_complete' || event.type === 'message_interrupted' || event.type === 'message_error')
            ) {
              cb(event.sessionId)
            }
          })
      : undefined,
    onError: deps.onError,
  })
}
