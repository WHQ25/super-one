import type { AgentEvent, ChatMessage, ChatMessageContext, ChatMessageReplyComment, ContentBlock, ImageAttachment } from './agent-types'
import { parseInputRequestError } from './input-request'
import { messageContextSuffix } from './message-context-text'
import { composerTextParts, joinComposerTextSegments } from './user-message-parts'
import type { DraftSessionSettings } from './environment/draft-rpc'

/** Desktop recovery for a remote first turn that the node may never have seen. */
export interface FailedRemoteSend {
  projectPath: string
  sessionId: string
  hostSessionOwned: boolean
  firstSendDraft?: { projectPath: string; sessionId: string; draftId?: string }
  message: ChatMessage
  settings: DraftSessionSettings
  cwd: string
  title: string | null
}

/** Transport / connectivity failures from remote node RPC, relay, or environment host. */
const TRANSPORT_ERROR_RE =
  /not connected|disconnected|connection replaced|websocket closed|rpc timeout|heartbeat|connection blocked|network offline|connection removed|environment is not connected|failed_precondition/i

/** True when a send failed because the host could not be reached, not because it refused. */
export function isTransportSendError(error: string): boolean {
  return TRANSPORT_ERROR_RE.test(error)
}

/**
 * `Session.send` result for a user message id the host already took (admitted,
 * queued, answered or running): nothing is sent again. A Resend from a stale
 * client lands here instead of running the task twice.
 */
export interface DuplicateSend {
  duplicate: true
}

export function isDuplicateSend(value: unknown): value is DuplicateSend {
  return typeof value === 'object' && value !== null && (value as { duplicate?: unknown }).duplicate === true
}

/**
 * Agent events only the agent itself produces — reply text, tool work, a
 * question to the user — so seeing one proves the input reached it.
 * Lifecycle events a runner emits on its own (`message_start`,
 * `status_change`, `provider_session_id`, setting changes, a `message_error`
 * for a failed start) prove nothing. This is a safety net: the delivery
 * point itself is the runner's explicit input-accepted signal.
 */
const AGENT_OUTPUT_EVENT_TYPES: ReadonlySet<AgentEvent['type']> = new Set<AgentEvent['type']>([
  'content_delta',
  'tool_input_delta',
  'tool_progress',
  'permission_request',
  'ask_user_question',
  'plan_approval',
  'codex_plan_approval',
  'slash_command_output',
])

/** Whether `event` is output only the agent produces, so its input was delivered. */
export function isAgentOutputEvent(event: AgentEvent): boolean {
  return AGENT_OUTPUT_EVENT_TYPES.has(event.type)
}

export function withSendFailure(message: ChatMessage, error: string): ChatMessage {
  return { ...message, metadata: { ...message.metadata, sendFailure: { error } } }
}

/** Drop the failure row before the message is sent again. */
export function withoutSendFailure(message: ChatMessage): ChatMessage {
  if (!message.metadata?.sendFailure) return message
  const { sendFailure: _, ...metadata } = message.metadata
  return { ...message, metadata }
}

/**
 * Whether a reply follows the user message `id`. A reply (including an
 * interrupted or errored one) proves the send reached the agent, so a later
 * error belongs to that reply, not to the user bubble.
 */
export function userMessageAnswered(messages: readonly ChatMessage[], id: string): boolean {
  const index = messages.findIndex((m) => m.id === id)
  if (index === -1) return false
  const nextUserIndex = messages.findIndex((m, i) => i > index && m.role === 'user')
  return messages.some((m, i) => i > index && (nextUserIndex === -1 || i < nextUserIndex) && m.role === 'assistant')
}

/** `messages` with the failure on user row `id`; null when the row is gone or already answered. */
export function markSendFailure(messages: readonly ChatMessage[], id: string, error: string): ChatMessage[] | null {
  if (!messages.some((m) => m.id === id) || userMessageAnswered(messages, id)) return null
  return messages.map((m) => (m.id === id ? withSendFailure(m, error) : m))
}

export interface FailedMessageResend {
  clientMessageId: string
  /** What the agent reads: the user's words and every chip's text, as the first send built it. */
  content: string
  /** The user's own words, for a session title. */
  text: string
  userMessageContent: ContentBlock[]
  contexts?: ChatMessageContext[]
  userSelections?: string[]
  replyComments?: ChatMessageReplyComment[]
  replyToEntryId?: string
  quoteText?: string
  images?: ImageAttachment[]
}

/**
 * A failed row sent again from what the transcript kept, for when the original
 * request is gone (a reload, a reconnect). Same id, so the host reuses its row.
 * The chips (quotes, comments, contexts) go back into the agent's text the way
 * the first send appended them. Null when the row is not a failed send, or its
 * form submission was refused for good (an answered or expired request cannot
 * be resent).
 */
export function failedMessageResend(message: ChatMessage): FailedMessageResend | null {
  const failure = message.metadata?.sendFailure
  if (!failure || parseInputRequestError(failure.error)) return null
  const text = joinComposerTextSegments(message.content.flatMap((b) => (b.type === 'text' ? [b] : []))).trim()
  return {
    clientMessageId: message.id,
    content: joinComposerTextSegments(composerTextParts(message.content)).trim() + messageContextSuffix(message),
    text,
    userMessageContent: message.content,
    ...(message.contexts?.length ? { contexts: message.contexts } : {}),
    ...(message.userSelections?.length ? { userSelections: message.userSelections } : {}),
    ...(message.replyComments?.length ? { replyComments: message.replyComments } : {}),
    ...(message.replyToEntryId ? { replyToEntryId: message.replyToEntryId } : {}),
    ...(message.quoteText ? { quoteText: message.quoteText } : {}),
    ...(message.attachments?.length ? { images: message.attachments } : {}),
  }
}
