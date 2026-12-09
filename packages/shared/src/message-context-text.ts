import type { ChatMessage, ChatMessageContext, ChatMessageReplyComment } from './agent-types'
import { isBrowserAnnotationContext, isImageEditContext } from './user-message-parts'

/**
 * The text the agent reads for what a user message carried beside its words:
 * quoted selections, comments on passages and contexts. A session bubble keeps
 * these as fields; a room message keeps only this text, which the parser below
 * turns back into chips.
 */

const REPLY_COMMENTS_HEADER = '<reply_comments>\nThe user commented on passages of this conversation:\n\n'
const REPLY_COMMENTS_END = '\n</reply_comments>'
const REPLY_COMMENT_ITEM = /^(\d+)\. On this passage:\n((?:>[^\n]*\n)*?)Comment: ([\s\S]*)$/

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
  return !ctx.appId.startsWith('mcp:') && !isBrowserAnnotationContext(ctx) && !isImageEditContext(ctx)
}

/**
 * Everything a user message carried beyond its words, in the order a send
 * appends it: mini-app contexts, quotes, comments, then the contexts whose
 * content is already the agent's text (browser annotations, image edits, MCP App
 * resources).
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

/** Where a block can start: at the top of the text, or after a blank line. */
function trailingBlockStarts(text: string, opener: string): number[] {
  const starts: number[] = []
  for (let at = text.indexOf(opener); at !== -1; at = text.indexOf(opener, at + 1)) {
    if (at === 0 || text.startsWith('\n\n', at - 2)) starts.push(at)
  }
  return starts
}

function parseReplyComments(block: string): ChatMessageReplyComment[] | null {
  if (!block.startsWith(REPLY_COMMENTS_HEADER) || !block.endsWith(REPLY_COMMENTS_END)) return null
  const body = block.slice(REPLY_COMMENTS_HEADER.length, -REPLY_COMMENTS_END.length)
  const comments: ChatMessageReplyComment[] = []
  for (const [index, item] of body.split(/\n\n(?=\d+\. On this passage:\n)/).entries()) {
    const match = REPLY_COMMENT_ITEM.exec(item)
    if (!match || Number(match[1]) !== index + 1) return null
    const quote = match[2]!.slice(0, -1).split('\n').map((line) => line.replace(/^> ?/, '')).join('\n')
    comments.push({ quote, text: match[3]! })
  }
  return comments
}

/** `<quote1>…</quote1>\n<quote2>…</quote2>…` as its selections; null unless it is that exactly. */
function parseNumberedQuotes(inner: string): string[] | null {
  const selections: string[] = []
  let rest = inner
  for (let n = 1; ; n++) {
    const open = `<quote${n}>\n`
    const close = `\n</quote${n}>`
    if (!rest.startsWith(open)) return null
    const end = rest.indexOf(`${close}\n<quote${n + 1}>\n`, open.length - 1)
    if (end !== -1) {
      selections.push(rest.slice(open.length, end))
      rest = rest.slice(end + close.length + 1)
      continue
    }
    if (!rest.endsWith(close) || rest.length < open.length + close.length - 1) return null
    selections.push(rest.slice(open.length, rest.length - close.length))
    return selections
  }
}

function parseQuotes(block: string): string[] | null {
  if (!block.startsWith('<quote>\n') || !block.endsWith('\n</quote>')) return null
  const inner = block.slice('<quote>\n'.length, -'\n</quote>'.length)
  // One selection is never numbered, so a lone `<quote1>` is that selection's own text.
  const numbered = inner.startsWith('<quote1>\n') ? parseNumberedQuotes(inner) : null
  return numbered && numbered.length > 1 ? numbered : [inner]
}

/** Strips the trailing block `parse` accepts, trying the earliest opener first. */
function takeTrailing<T>(text: string, opener: string, parse: (block: string) => T | null): { text: string; value: T } | null {
  for (const start of trailingBlockStarts(text, opener)) {
    const value = parse(text.slice(start))
    if (value) return { text: text.slice(0, Math.max(0, start - 2)), value }
  }
  return null
}

/**
 * The inverse of `quotedSelectionsText` + `replyCommentsText` appended to a
 * message: its own words and the chips. Null when the text ends with neither,
 * so anything that does not parse cleanly is still shown as written.
 */
export function parseMessageContextText(text: string): { text: string; userSelections: string[]; replyComments: ChatMessageReplyComment[] } | null {
  const comments = takeTrailing(text, '<reply_comments>\n', parseReplyComments)
  const rest = comments?.text ?? text
  const quotes = takeTrailing(rest, '<quote>\n', parseQuotes)
  if (!comments && !quotes) return null
  return { text: quotes?.text ?? rest, userSelections: quotes?.value ?? [], replyComments: comments?.value ?? [] }
}
