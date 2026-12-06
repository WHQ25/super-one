import { OPERATION_SCOPES } from '@superone/shared/environment'
import { meshSessionVisible } from '@superone/runtime/server/mesh-visibility'
import { asRecord, mapThrown, requireScopes } from '@superone/runtime/server/rpc-helpers'
import type { RpcContext, RpcResult } from './handlers'

/** Methods this module serves. */
export const SESSION_ATTACHMENT_RPC_METHODS: ReadonlySet<string> = new Set(['session.attachment'])

const text = (p: Record<string, unknown>, key: string): string => typeof p[key] === 'string' ? p[key] as string : ''

/**
 * The full bytes behind a transcript thumbnail (`session.attachment`), for a
 * phone opening or re-sending an attachment. Same reply as the desktop's.
 */
function readAttachment(payload: unknown, ctx: RpcContext): RpcResult {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.readSession)
  if (denied) return denied
  const p = asRecord(payload)
  const sessionId = text(p, 'sessionId')
  const messageId = text(p, 'messageId')
  if (!sessionId || !messageId) return { error: { code: 'invalid_argument', message: 'sessionId and messageId are required' } }
  const session = ctx.sessions.get(sessionId)
  if (!session || !meshSessionVisible(ctx.client, session.harnessId)) return { error: { code: 'not_found', message: 'session not found' } }
  try {
    const attachment = ctx.sessions.attachment(sessionId, messageId, { attachmentId: text(p, 'attachmentId') || undefined, name: text(p, 'name') })
    if (!attachment?.base64) return { error: { code: 'not_found', message: 'That attachment is no longer available' } }
    return { result: { attachment } }
  } catch (err) {
    return mapThrown(err)
  }
}

/** Attachment reads for this node; null hands the method on. */
export function dispatchSessionAttachmentRpc(method: string, payload: unknown, ctx: RpcContext): RpcResult | null {
  return method === 'session.attachment' ? readAttachment(payload, ctx) : null
}
