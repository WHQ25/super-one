import type { AutomationTriggerMessageMeta, ChatMessageContext, ChatMessageReplyComment, CollaborationMessageMeta, ContentBlock, WebhookTriggerMessageMeta } from './agent-types'
import { safeImageUri } from './image-uri'

/** User-facing override, independent of the actual model input. */
export interface MessageDisplayFields {
  userMessageContent?: ContentBlock[]
  contexts?: ChatMessageContext[]
  /** Text the user quoted into the message, shown as quote chips on its bubble. */
  userSelections?: string[]
  replyComments?: ChatMessageReplyComment[]
  replyToEntryId?: string
  quoteText?: string
  /**
   * The message is a collaboration delivery (a parent's launch task), named
   * after its launching session. A parent on another machine also carries that
   * machine's environment ID so its link resolves there, not on this host.
   */
  collaboration?: { kind: 'initial_task'; fromSessionId?: string; fromSessionTitle?: string; fromEnvironmentId?: string }
  automationTrigger?: AutomationTriggerMessageMeta
  webhookTrigger?: WebhookTriggerMessageMeta
}

/** Validate the remote boundary without allowing callers to author arbitrary tool blocks. */
export function parseMessageDisplay(value: unknown): MessageDisplayFields {
  const input = value && typeof value === 'object' ? value as Record<string, unknown> : {}
  const result: MessageDisplayFields = {}
  if (input.userMessageContent !== undefined) {
    if (!Array.isArray(input.userMessageContent)) throw new Error('Invalid user message display content')
    result.userMessageContent = input.userMessageContent.map(value => {
      const block = value as Record<string, unknown> | null
      if (block?.type === 'text' && typeof block.text === 'string') return { type: 'text', text: block.text }
      if ((block?.type === 'image' || block?.type === 'document') && typeof block.name === 'string') return { type: block.type, name: block.name, ...(typeof block.id === 'string' ? { id: block.id } : {}) }
      throw new Error('Unsupported user message display content')
    })
  }
  if (input.contexts !== undefined) {
    if (!Array.isArray(input.contexts)) throw new Error('Invalid message context attachments')
    result.contexts = input.contexts.map(value => {
      const item = value as Record<string, unknown> | null
      if (!item || ['appId', 'appName', 'summary', 'content'].some(key => typeof item[key] !== 'string')) throw new Error('Invalid message context attachment')
      const thumbnail = safeImageUri(item.thumbnail)
      return { appId: item.appId as string, appName: item.appName as string, summary: item.summary as string, content: item.content as string,
        ...(typeof item.color === 'string' ? { color: item.color } : {}), ...(thumbnail ? { thumbnail } : {}) }
    })
  }
  if (input.userSelections !== undefined) {
    if (!Array.isArray(input.userSelections) || input.userSelections.some(value => typeof value !== 'string')) throw new Error('Invalid quoted selections')
    if (input.userSelections.length) result.userSelections = input.userSelections as string[]
  }
  if (input.replyComments !== undefined) {
    if (!Array.isArray(input.replyComments) || input.replyComments.some(value => {
      const item = value as Record<string, unknown> | null
      return !item || typeof item.quote !== 'string' || typeof item.text !== 'string'
    })) throw new Error('Invalid reply comments')
    if (input.replyComments.length) {
      result.replyComments = input.replyComments.map(value => {
        const item = value as { quote: string; text: string }
        return { quote: item.quote, text: item.text }
      })
    }
  }
  if (input.collaboration !== undefined) {
    const collaboration = input.collaboration as Record<string, unknown> | null
    if (collaboration?.kind !== 'initial_task') throw new Error('Invalid collaboration delivery')
    result.collaboration = {
      kind: 'initial_task',
      ...(typeof collaboration.fromSessionId === 'string' && collaboration.fromSessionId ? { fromSessionId: collaboration.fromSessionId } : {}),
      ...(typeof collaboration.fromSessionTitle === 'string' && collaboration.fromSessionTitle ? { fromSessionTitle: collaboration.fromSessionTitle } : {}),
      ...(typeof collaboration.fromEnvironmentId === 'string' && collaboration.fromEnvironmentId ? { fromEnvironmentId: collaboration.fromEnvironmentId } : {}),
    }
  }
  if (input.automationTrigger !== undefined) {
    const at = input.automationTrigger as Record<string, unknown> | null
    if (!at || typeof at.automationId !== 'string' || typeof at.automationName !== 'string') {
      throw new Error('Invalid automation trigger metadata')
    }
    result.automationTrigger = {
      automationId: at.automationId,
      automationName: at.automationName,
    }
  }
  if (input.webhookTrigger !== undefined) {
    const wt = input.webhookTrigger as Record<string, unknown> | null
    if (!wt || typeof wt.automationId !== 'string' || typeof wt.automationName !== 'string' || typeof wt.deliveryId !== 'string' || typeof wt.receivedAt !== 'string') {
      throw new Error('Invalid webhook trigger metadata')
    }
    result.webhookTrigger = {
      automationId: wt.automationId,
      automationName: wt.automationName,
      ...(typeof wt.webhookId === 'string' && wt.webhookId ? { webhookId: wt.webhookId } : {}),
      ...(typeof wt.webhookName === 'string' && wt.webhookName ? { webhookName: wt.webhookName } : {}),
      deliveryId: wt.deliveryId,
      receivedAt: wt.receivedAt,
      ...(typeof wt.summary === 'string' && wt.summary ? { summary: wt.summary } : {}),
      ...(wt.payload !== undefined ? { payload: wt.payload } : {}),
    }
  }
  if (new TextEncoder().encode(JSON.stringify(result)).byteLength > 1024 * 1024) throw new Error('Message display exceeds the size limit')
  return result
}

/**
 * A launch task a paired controller's agent sent to this node. A session ID is
 * kept only with its environment, so the link never resolves on this host; an
 * untitled task is named after the controller's pairing label.
 */
export function controllerLaunchTask(
  sent: NonNullable<MessageDisplayFields['collaboration']>,
  controllerLabel: string | null | undefined,
): NonNullable<MessageDisplayFields['collaboration']> {
  const title = sent.fromSessionTitle?.trim() || controllerLabel
  return {
    kind: 'initial_task',
    ...(title ? { fromSessionTitle: title } : {}),
    ...(sent.fromSessionId && sent.fromEnvironmentId ? { fromSessionId: sent.fromSessionId, fromEnvironmentId: sent.fromEnvironmentId } : {}),
  }
}

/**
 * The chat metadata of a delivered launch task, as the local collaboration
 * path stores it, so every host renders it as "Task from <sender>".
 */
export function collaborationTaskMetadata(
  collaboration: MessageDisplayFields['collaboration'],
): { source: 'collaboration'; collaboration: CollaborationMessageMeta } | undefined {
  if (!collaboration) return undefined
  return { source: 'collaboration', collaboration: { ...collaboration, direction: 'inbound' } }
}
