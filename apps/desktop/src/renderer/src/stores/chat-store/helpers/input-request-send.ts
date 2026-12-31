import type { SchemaFormValue } from '@superone/shared/schema-form'
import { isInputRequest } from '@superone/shared/input-request-presentation'
import { inputRequestMessageText, parseInputRequestError } from '@superone/shared/input-request'
import { hostTakesDesktopChoices } from '@/lib/session-client'
import { newMessageId } from '@superone/shared/message-id'
import type { ChatStore, SessionWriteTarget } from '../types'
import type { ChatStoreSet } from './lifecycle'
import { createLocalTextUserMessage } from './codex-helpers'
import { commitPerSession, resolveWriteScope } from './store-helpers'
import { resolveProvider } from './provider-routing'
import { botIdFromHomeSessionId } from './bot-home-session'
import { sendStartsStreaming, shouldQueueUserSend } from './session-send-request'
import { deliverSessionTurn, sessionTurnRequest } from './session-turn'
import { createSendWriteScope } from './send-write-scope'
import { setInputRequestError } from './input-request-errors'
import { getInputRequestDraft, setInputRequestDraft } from './input-request-draft-cache'

/** Submit a widget form as a normal user message, keeping the unrelated chat draft intact. */
export async function sendInputRequestImpl(
  set: ChatStoreSet,
  get: () => ChatStore,
  requestId: string,
  values: Record<string, SchemaFormValue>,
  target?: SessionWriteTarget,
): Promise<boolean> {
  const { projectPath, sessionId, session } = resolveWriteScope(get(), target)
  const pending = session.pendingPermissions.find(request => request.requestId === requestId)
  // Only this desktop's host takes a form answer as a turn; a node refuses it.
  if (!projectPath || !sessionId || !hostTakesDesktopChoices(projectPath)
    || !isInputRequest(pending) || pending.inputRequest.output !== 'agent' || !pending.schemaForm) return false
  const owner = { projectPath, sessionId }
  const draft = getInputRequestDraft(owner, requestId)
  setInputRequestError(owner, requestId)
  const content = inputRequestMessageText(pending.inputRequest, pending.schemaForm, values)
  const messageId = newMessageId('user')
  const provider = resolveProvider(session)
  const homeThread = Boolean(botIdFromHomeSessionId(sessionId))
  const queued = !homeThread && shouldQueueUserSend(provider, session.status)
  const awaitsReply = !queued
  const startsStreaming = sendStartsStreaming(provider, queued)
  const request = {
    ...sessionTurnRequest(get(), projectPath, sessionId, {
      text: content,
      clientMessageId: messageId,
      inputRequest: { requestId, values },
      userMessageContent: [{ type: 'text', text: content }],
      queued,
    }),
    clientMessageId: messageId,
  }
  const patchSession = (updater: Parameters<typeof commitPerSession>[2]) => set(state => state.projectSessions[projectPath]?._sessions[sessionId]
    ? commitPerSession(state, owner, updater) : {})
  patchSession(current => ({
    ...(!queued ? { messages: [...current.messages, createLocalTextUserMessage(messageId, content)] }
      : { queuedMessages: [...current.queuedMessages, createLocalTextUserMessage(messageId, content)] }),
    ...(homeThread ? { queuedMessages: [] } : {}),
    // The failed-send bubble owns retries; it must not create a second submission.
    pendingPermissions: current.pendingPermissions.filter(item => item.requestId !== requestId),
    ...(awaitsReply ? { awaitingAssistantReply: true } : {}),
    ...(startsStreaming ? { status: 'streaming' as const } : {}),
  }))
  const writeScope = createSendWriteScope(set, get, projectPath, owner)
  writeScope.patch = patchSession
  await deliverSessionTurn(set, writeScope, {
    projectPath,
    request,
    titleText: content,
    onRejected: error => {
      const rejected = parseInputRequestError(error)
      if (rejected?.code !== 'invalid') return false
      if (!get().projectSessions[projectPath]?._sessions[sessionId]) return true
      setInputRequestDraft(owner, requestId, draft ?? { values, added: new Map(), stepIndex: 0, touched: new Set(Object.keys(values)) })
      patchSession(current => ({
        messages: current.messages.filter(message => message.id !== messageId),
        queuedMessages: current.queuedMessages.filter(message => message.id !== messageId),
        pendingPermissions: current.pendingPermissions.some(item => item.requestId === requestId)
          ? current.pendingPermissions : [...current.pendingPermissions, pending],
        ...(awaitsReply ? { awaitingAssistantReply: false } : {}),
      }))
      setInputRequestError(owner, requestId, rejected.message)
      return true
    },
    retryable: error => parseInputRequestError(error) === null,
    retryState: () => ({
      ...(awaitsReply ? { awaitingAssistantReply: true } : {}),
      ...(startsStreaming ? { status: 'streaming' as const } : {}),
    }),
  })
  return true
}
