import type { ChatMessage, ChatMessageContext, ContentBlock, ImageAttachment } from './agent-types'
import { isStoredCapabilityId } from './capability-prompt-tags'
import { imageEditTagIds } from './image-edit-tags'
import { parseUserMentions } from './user-mention-parser'
import { isSingleWebLink } from './web-links'

/** A mention as a chip carries it, in the composer, a sent bubble and the clipboard. */
export type UserMention = { kind: string; value: string; displayName: string }

/** A sent user message as the composer held it: text, mentions, paste chips and attachments. */
export type UserMessagePart =
  | { text: string }
  | { mention: UserMention }
  | { paste: string }
  | { attachment: ImageAttachment }

/** The bubble block for an attachment: a PDF is a document, anything else an image. */
export function attachmentBlock(attachment: ImageAttachment): Extract<ContentBlock, { type: 'image' | 'document' }> {
  return { type: attachment.mimeType === 'application/pdf' ? 'document' : 'image', name: attachment.name, ...(attachment.id ? { id: attachment.id } : {}) }
}

type ComposerTextSegment = { text: string; isPaste?: boolean }
/** A composer block as the agent text sees it: text, or an attachment chip by name. */
export type ComposerTextPart = ComposerTextSegment | { type: 'image' | 'document'; name?: string }

/** The blocks of a user message that make up its agent text. */
export function composerTextParts(blocks: readonly ContentBlock[]): ComposerTextPart[] {
  return blocks.flatMap((block) => (block.type === 'text' || block.type === 'image' || block.type === 'document' ? [block] : []))
}

/**
 * Model-facing text: a one-line paste joins adjacent words; other blocks start a
 * line. An attachment between words stays in place as its name — the same name
 * the attachment note lists — so "like [image: "style.png"] there" keeps its
 * meaning; leading and trailing attachments are left to that note.
 */
export function joinComposerTextSegments(parts: readonly ComposerTextPart[]): string {
  const first = parts.findIndex((part) => 'text' in part)
  const last = parts.findLastIndex((part) => 'text' in part)
  const texts = parts.flatMap((part, index): (ComposerTextSegment & { marker?: true })[] => 'text' in part ? [part]
    : index > first && index < last ? [{ text: `[${part.type === 'document' ? 'file' : 'image'}: ${JSON.stringify(part.name ?? 'attachment')}]`, marker: true }] : [])
  const inline = (segment: ComposerTextSegment & { marker?: true }) => segment.marker || (segment.isPaste && !segment.text.includes('\n'))
  return texts.map((segment, index) => index === 0 ? segment.text
    : (inline(segment) || inline(texts[index - 1]!) ? ' ' : '\n') + segment.text).join('')
}

/**
 * Chips that carry a human label rather than a path: they show `displayName`,
 * never the raw value. Shared so the composer and the sent bubble cannot
 * disagree — they did, and an @agent chip rendered as `codex-base`.
 */
export function isLabelMentionKind(kind: string): boolean {
  return (
    isStoredCapabilityId(kind)
    || kind === 'desktop-app'
    || kind === 'session'
    || kind === 'environment'
    || kind === 'git'
    || kind === 'agent-profile'
    || kind === 'mcp-resource'
  )
}

/** The label a sent chip shows: its display name, or a path's last segment. */
export function mentionLabel(kind: string, value: string, displayName?: string): string {
  if (kind === 'miniapp' || isLabelMentionKind(kind)) return displayName || value
  return value.replace(/[/\\]+$/, '').split(/[/\\]/).pop() || value
}

/** What a mention chip copies as in plain text: a path mention keeps its path. */
export function mentionCopyText({ kind, value, displayName }: UserMention): string {
  return `@${kind === 'file' || kind === 'directory' || kind === 'agent' ? value : displayName || value}`
}

/** The stored attachment an image/document block refers to: by id when it has one, else by name. */
export function attachmentForBlock(message: Pick<ChatMessage, 'attachments'>, block: { name: string; id?: string }): ImageAttachment | undefined {
  return message.attachments?.find((item) => (block.id ? item.id === block.id : item.name === block.name))
}

/** A browser annotation travels as a message context under this app id prefix, so every host draws and keeps it. */
export const BROWSER_ANNOTATION_CONTEXT_PREFIX = 'browser-annotation:'

export function isBrowserAnnotationContext(context: Pick<ChatMessageContext, 'appId'>): boolean {
  return context.appId.startsWith(BROWSER_ANNOTATION_CONTEXT_PREFIX)
}

/** What one change marked in the AI image editor does, which picks its chip's icon. */
export type ImageEditChangeKind =
  | 'move' | 'resize' | 'rotate' | 'transform' | 'recolor' | 'describe' | 'remove' | 'extract' | 'target'
  | 'mask' | 'removeBackground' | 'instruction'

/** A change marked in the AI image editor travels as a message context with the app id `image-edit:<kind>:<id>`. */
export const IMAGE_EDIT_CONTEXT_PREFIX = 'image-edit:'

export function isImageEditContext(context: Pick<ChatMessageContext, 'appId'>): boolean {
  return context.appId.startsWith(IMAGE_EDIT_CONTEXT_PREFIX)
}

export function imageEditContextKind(context: Pick<ChatMessageContext, 'appId'>): string {
  return context.appId.slice(IMAGE_EDIT_CONTEXT_PREFIX.length).split(':')[0] ?? ''
}

/** The contexts a bubble shows above its text: all but the image edit changes its text mentions inline. */
export function messageContextsAbove(message: Pick<ChatMessage, 'contexts' | 'content'>): ChatMessageContext[] {
  const inline = new Set(message.content.flatMap((block) => (block.type === 'text' ? imageEditTagIds(block.text) : [])))
  return (message.contexts ?? []).filter((context) => !inline.has(context.appId))
}

/**
 * Whether a user bubble has anything to draw: a message of only contexts (an
 * annotation, an image edit, an MCP App resource) shows its chips without an empty bubble.
 */
export function userMessageHasBubbleContent(message: Pick<ChatMessage, 'content' | 'userSelections' | 'replyComments'>): boolean {
  return message.content.some((block) => block.type !== 'text' || block.text.trim() !== '')
    || !!message.userSelections?.length || !!message.replyComments?.length
}

/**
 * What a mention of an image edit change reads as outside its bubble (copied,
 * put back in the composer): the label its chip shows, as plain text, since
 * the change itself does not come along.
 */
export function imageEditMentionText(message: Pick<ChatMessage, 'contexts'>, contextId: string, name = ''): string {
  return message.contexts?.find((context) => context.appId === contextId)?.summary || name
}

/** A user message's parts in the order it was written; an image edit mention becomes its label. */
export function userMessageParts(message: ChatMessage): UserMessagePart[] {
  return message.content.flatMap((block): UserMessagePart[] => {
    if (block.type === 'image' || block.type === 'document') {
      const attachment = attachmentForBlock(message, block)
      return attachment ? [{ attachment }] : []
    }
    if (block.type !== 'text') return []
    if (block.isPaste) return [{ paste: block.text }]
    return parseUserMentions(block.text).map((seg): UserMessagePart => {
      if (seg.type === 'text') return { text: seg.text }
      if (seg.kind === 'image-edit') return { text: imageEditMentionText(message, seg.value, seg.displayName) }
      return { mention: { kind: seg.kind, value: seg.value, displayName: seg.displayName ?? seg.value } }
    })
  })
}

const PASTE_CHIP_LINE_THRESHOLD = 10
const PASTE_CHIP_CHAR_THRESHOLD = 500
const PASTE_SUMMARY_CHARS = 40
const PASTE_EXCERPT_LINES = 10
/** Mirrored by the mobile native editors (`MentionEditorView` on iOS and Android). */
const COMPOSER_PASTE_CHIP_MIN_LINES = 4

/**
 * Whether the composer lands a paste as a chip: more than three lines, not
 * counting line breaks at its ends, or at least 500 UTF-16 units. Shorter
 * pastes insert as typed text, and so does a lone link, however long.
 */
export function isComposerPasteChip(text: string): boolean {
  if (isSingleWebLink(text)) return false
  return text.length >= PASTE_CHIP_CHAR_THRESHOLD
    || text.replace(/^[\r\n]+|[\r\n]+$/g, '').split(/\r\n|\r|\n/).length >= COMPOSER_PASTE_CHIP_MIN_LINES
}

/**
 * A message from before pastes were marked (`isPaste`) shows its long text
 * runs as a paste chip; a lone link stays a link.
 */
export function isLongPaste(text: string): boolean {
  if (isSingleWebLink(text)) return false
  return text.split('\n').length >= PASTE_CHIP_LINE_THRESHOLD || text.length >= PASTE_CHIP_CHAR_THRESHOLD
}

/** A paste chip's label: the text's start on one line, whitespace collapsed. */
export function pasteSummary(text: string): string {
  const chars = Array.from(text.replace(/\s+/g, ' ').trim())
  return chars.length > PASTE_SUMMARY_CHARS ? `${chars.slice(0, PASTE_SUMMARY_CHARS).join('')}…` : chars.join('')
}

/** The first lines of a paste, for a preview card. */
export function pasteExcerpt(text: string): string {
  const lines = text.split('\n')
  return lines.length > PASTE_EXCERPT_LINES ? `${lines.slice(0, PASTE_EXCERPT_LINES).join('\n')}\n…` : text
}
