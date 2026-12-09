import type { ChatMessage, ChatMessageContext, ChatMessageReplyComment } from './agent-types'
import { BROWSER_ANNOTATION_CONTEXT_PREFIX } from './user-message-parts'

/**
 * The text the agent reads for what a user message carried beside its words:
 * quoted selections, comments on passages and contexts. A session bubble keeps
 * these as fields and a Resend rebuilds the text from them; a room message
 * keeps only this text.
 */

const REPLY_COMMENTS_HEADER = '<reply_comments>\nThe user commented on passages of this conversation:\n\n'
const REPLY_COMMENTS_END = '\n</reply_comments>'

/** The `<quote>` block for quoted selections; empty when none. */
export function quotedSelectionsText(selections: readonly string[]): string {
  if (selections.length === 0) return ''
  if (selections.length === 1) return `<quote>\n${selections[0]}\n</quote>`
  return `<quote>\n${selections.map((s, i) => `<quote${i + 1}>\n${s}\n</quote${i + 1}>`).join('\n')}\n</quote>`
}

/** The `<reply_comments>` block for comments on passages; empty when none. */
export function replyCommentsText(comments: readonly ChatMessageReplyComment[]): string {
  if (comments.length === 0) return ''
  const items = comments.map((c, i) => `${i + 1}. On this passage:\n${c.quote.split('\n').map((line) => `> ${line}`).join('\n')}\nComment: ${c.text}`)
  return `${REPLY_COMMENTS_HEADER}${items.join('\n\n')}${REPLY_COMMENTS_END}`
}

/** A mini-app context as the agent reads it. */
export function miniAppContextText(ctx: Pick<ChatMessageContext, 'appName' | 'summary' | 'content'>): string {
  return `<app-context app="${ctx.appName}" summary="${ctx.summary}">\n${ctx.content}\n</app-context>`
}

function isMiniAppContext(ctx: ChatMessageContext): boolean {
  return !ctx.appId.startsWith('mcp:') && !ctx.appId.startsWith(BROWSER_ANNOTATION_CONTEXT_PREFIX)
}

/**
 * Everything a user message carried beyond its words, in the order a send
 * appends it: mini-app contexts, quotes, comments, then the contexts whose
 * content is already the agent's text (browser annotations, MCP App resources).
 * Each block starts with a blank line; empty when there is nothing.
 */
export function messageContextSuffix(message: Pick<ChatMessage, 'contexts' | 'userSelections' | 'replyComments'>): string {
  const contexts = message.contexts ?? []
  return [
    ...contexts.filter(isMiniAppContext).map(miniAppContextText),
    quotedSelectionsText(message.userSelections ?? []),
    replyCommentsText(message.replyComments ?? []),
    ...contexts.filter((ctx) => !isMiniAppContext(ctx)).map((ctx) => ctx.content),
  ].filter(Boolean).map((block) => `\n\n${block}`).join('')
}
