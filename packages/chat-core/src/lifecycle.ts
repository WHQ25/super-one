import type { AgentEvent } from '@superone/shared/agent-types'
import { anchorAsyncAnswer } from '@superone/shared/transcript-boundary'
import { insertCodexTimelineRow, stampCodexTimelineOrder } from '@superone/shared/codex-timeline-rows'
import { isAppInputRequest } from '@superone/shared/input-request-presentation'
import { isSystemNoticeEvent } from '@superone/shared/system-notice'
import { DEFAULT_PROVIDER } from './transformers'
import type { ChatCoreSession } from './types'
import { retractContentBlocks, sealCodexMetadata, sealStreamingTools } from './shared'
import { defaultChatCorePorts, type ChatCorePorts } from './ports'

type LifecycleEvent = Extract<AgentEvent, {
  type:
    | 'queued_message_consumed'
    | 'queued_messages_changed'
    | 'message_start'
    | 'message_timestamp'
    | 'content_retracted'
    | 'user_message_appended'
    | 'message_interrupted'
    | 'message_error'
    | 'status_change'
    | 'session_init'
    | 'provider_session_id'
    | 'init_ready'
    | 'worktree_missing'
    | 'working_directory_changed'
}>

/** Drop a still-running retry. Exhausted and failed stay so Try again remains. */
function clearInProgressRetry(session: ChatCoreSession): { apiRetry: null } | Record<string, never> {
  const phase = session.apiRetry?.phase
  if (!session.apiRetry || phase === 'exhausted' || phase === 'failed') return {}
  return { apiRetry: null }
}

export function reduceLifecycle(
  session: ChatCoreSession,
  event: LifecycleEvent,
  ports: ChatCorePorts = defaultChatCorePorts,
): Partial<ChatCoreSession> {
  switch (event.type) {
    case 'queued_messages_changed': {
      // The host owns membership and order. A bubble this client already holds
      // keeps its own copy: the sender has full attachment bytes, while a phone
      // receives previews only.
      const local = new Map(session.queuedMessages.map((m) => [m.id, m]))
      return { queuedMessages: event.messages.map((message) => local.get(message.id) ?? message) }
    }
    case 'queued_message_consumed': {
      const idx = session.queuedMessages.findIndex((m) => m.id === event.clientMessageId)
      if (idx === -1) return {}
      const consumed = session.queuedMessages[idx]
      const alreadyInTranscript = session.messages.some((m) => m.id === consumed.id)
      const lastAssistant = session.messages.findLast((m) => m.role === 'assistant' && m.providerId !== 'system')
      return {
        ...(alreadyInTranscript ? {} : { messages: [...session.messages, consumed] }),
        queuedMessages: session.queuedMessages.filter((_, i) => i !== idx),
        // A steer can join the current reply without another message_start
        // (Codex, and a Claude consume that does not close the assistant).
        // Desktop Claude closes the assistant first. Only wait if no reply is live.
        awaitingAssistantReply: lastAssistant?.status !== 'streaming',
        lastEventAt: ports.now(),
      }
    }

    case 'message_start': {
      const existingIdx = session.messages.findIndex((m) => m.id === event.message.id)
      const message = stampCodexTimelineOrder(event.message, event)
      const nextMessages = existingIdx === -1
        ? [...session.messages, message]
        : session.messages
      return {
        messages: nextMessages,
        promptSuggestion: null,
        promptSuggestions: [],
        apiRetry: null,
        awaitingAssistantReply: false,
        lastEventAt: ports.now(),
        ...(event.message.role === 'assistant'
          ? { lastAssistantMessageId: event.message.id, streamingTokens: { input: 0, output: 0 } }
          : {}),
      }
    }

    case 'message_timestamp': {
      let changed = false
      const messages = session.messages.map((msg) => {
        if (msg.id !== event.messageId || msg.createdAt === event.timestamp) return msg
        changed = true
        return { ...msg, createdAt: event.timestamp }
      })
      return changed ? { messages } : {}
    }

    case 'user_message_appended': {
      const pendingAsyncQuestions = session.pendingAsyncQuestions?.filter(q => q.request.requestId !== event.message.id)
      if (session.messages.some((m) => m.id === event.message.id)) {
        const incomingMeta = event.message.metadata
        const hasModelPatch = Boolean(incomingMeta && (incomingMeta.model !== undefined || incomingMeta.modelChange !== undefined))
        const hasBotNotice = Boolean(incomingMeta?.botNotice)
        let mergedMessages: typeof session.messages | undefined
        if (hasModelPatch || hasBotNotice) {
          let changed = false
          const nextMessages = session.messages.map((m) => {
            if (m.id !== event.message.id) return m
            let next = m
            if (hasModelPatch && (m.metadata?.model !== incomingMeta?.model || m.metadata?.modelChange !== incomingMeta?.modelChange)) {
              changed = true
              next = {
                ...next,
                metadata: {
                  ...next.metadata,
                  ...(incomingMeta?.model !== undefined ? { model: incomingMeta.model } : {}),
                  ...(incomingMeta?.modelChange !== undefined ? { modelChange: incomingMeta.modelChange } : {}),
                },
              }
            }
            if (hasBotNotice && (
              JSON.stringify(m.metadata?.botNotice) !== JSON.stringify(incomingMeta?.botNotice)
              || JSON.stringify(m.content) !== JSON.stringify(event.message.content)
            )) {
              changed = true
              next = {
                ...next,
                content: event.message.content,
                metadata: {
                  ...next.metadata,
                  botNotice: incomingMeta!.botNotice,
                },
              }
            }
            return next
          })
          if (changed) mergedMessages = nextMessages
        }
        return {
          ...(pendingAsyncQuestions ? { pendingAsyncQuestions } : {}),
          ...(mergedMessages ? { messages: mergedMessages } : {}),
        }
      }
      return {
        ...(pendingAsyncQuestions ? { pendingAsyncQuestions } : {}),
        // A backend-originated Codex row (the voice agent's delegation prompt)
        // takes its timeline order from the event like an assistant start does,
        // and lands ahead of the assistant row of the turn it opened.
        messages: insertCodexTimelineRow(session.messages, stampCodexTimelineOrder(anchorAsyncAnswer(event.message, session.messages), event)),
        ...(isSystemNoticeEvent(event) ? {} : { lastEventAt: ports.now() }),
      }
    }

    case 'content_retracted': {
      let changed = false
      const messages = session.messages.map((msg) => {
        if (msg.id !== event.messageId) return msg
        const content = retractContentBlocks(msg.content, event.blocks)
        if (content === msg.content) return msg
        changed = true
        return { ...msg, content }
      })
      // Idempotent by contract: blocks already evicted must not churn identity.
      if (!changed) return {}
      return { messages, lastEventAt: ports.now() }
    }

    case 'message_interrupted': {
      const ft = session.streamingTokens
      const consumedTokens = ft.input > 0 || ft.output > 0
        ? { input: ft.input, output: ft.output }
        : undefined
      return {
        messages: session.messages.map((msg) => {
          if (msg.id !== event.messageId) return msg
          const nextMeta = sealCodexMetadata({
            ...msg.metadata,
            ...(event.metadata ?? {}),
            ...(consumedTokens ? { consumedTokens } : {}),
          })
          return {
            ...msg,
            status: 'interrupted' as const,
            metadata: nextMeta,
            // Interrupt only flips message.status. In-flight tool_use rows stay
            // `streaming`, and React Compiler can reuse the previous tool tree
            // when content is unchanged — wait_for keeps shimmering under the
            // Interrupted footer. Seal the tools so the turn body invalidates.
            content: sealStreamingTools(msg.content),
          }
        }),
        // A node may already have presented a child or queued interaction before
        // this root interruption arrives. Its resolution events own that prompt.
        pendingPermissions: session.pendingPermissions.filter(request => request.lifetime === 'session' || isAppInputRequest(request)),
        pendingQuestion: session.pendingQuestion?.lifetime === 'session' ? session.pendingQuestion : null,
        pendingPlanApproval: session.pendingPlanApproval?.lifetime === 'session' ? session.pendingPlanApproval : null,
        awaitingAssistantReply: false,
        ...(session.status !== 'streaming' && session.composerBorderTurn ? { composerBorderTurn: null } : {}),
        // A sent `/recap` ends with its turn when the stdout never comes.
        isRecapping: false,
        lastEventAt: 0,
        streamingTokens: { input: 0, output: 0 },
      }
    }

    case 'message_error':
      return {
        awaitingAssistantReply: false,
        ...(session.status !== 'streaming' && session.composerBorderTurn ? { composerBorderTurn: null } : {}),
        isRecapping: false,
        lastEventAt: 0,
        streamingTokens: { input: 0, output: 0 },
        // The harness stopped retrying. Leaving phase `retrying` up hides the
        // error badge behind a spinner that never finishes.
        ...clearInProgressRetry(session),
        // A capacity 429 is not a spent quota. Drop a gauge tip this turn raised.
        ...(event.errorInfo?.code === 'overloaded' ? { rateLimitInfo: null } : {}),
        messages: session.messages.map((msg) => {
          if (msg.id !== event.messageId) return msg
          // The failure lives in metadata, not in a text block: the footer badge
          // owns the summary and its popover owns the detail. Harnesses that send
          // no structured info still get a badge via the raw fallback.
          return {
            ...msg,
            status: 'error' as const,
            metadata: sealCodexMetadata({
              ...msg.metadata,
              ...event.metadata,
              errorInfo: event.errorInfo ?? { raw: event.error },
            }),
            content: sealStreamingTools(msg.content),
          }
        }),
      }

    case 'status_change': {
      const ended = event.status !== 'streaming'
      return {
        status: event.status,
        ...(ended && session.composerBorderTurn !== null ? { composerBorderTurn: null } : {}),
        ...((event.status === 'idle' || event.status === 'error') ? clearInProgressRetry(session) : {}),
        ...(ended ? { runningSlashCommand: null, isSleeping: false } : {}),
        ...(event.status === 'idle' ? { runtimeHandoffWaiting: false } : {}),
      }

    }

    case 'session_init':
      ports.trace?.('chat.store', 'session_init', { sessionId: event.session?.sessionId, outputStyle: event.session?.outputStyle, availableOutputStyles: event.session?.availableOutputStyles })
      return {
        session: event.session,
        _providerSessionId: event.session?.sessionId ?? session._providerSessionId,
        sessionProvider: session.sessionProvider ?? DEFAULT_PROVIDER,
      }

    case 'provider_session_id':
      return { _providerSessionId: event.providerSessionId }

    case 'init_ready':
      return { permissionMode: event.permissionMode }

    case 'worktree_missing':
      return { _worktreeRemoved: true, cwd: event.fallbackCwd }

    case 'working_directory_changed':
      return { cwd: event.cwd }
  }
}
