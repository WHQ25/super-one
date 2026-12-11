import type { ChatMessageContext } from '@superone/shared/agent-types'
import { IMAGE_EDIT_CONTEXT_PREFIX, type ImageEditChangeKind } from '@superone/shared/user-message-parts'

/** One change of an AI image edit: an inline chip in the composer, which the message text mentions. */
export interface ImageEditChange {
  id: string
  kind: ImageEditChangeKind
  /** What the chip says, e.g. "Move Buildings". */
  label: string
  /** How the request refers to the change, and what the agent reads where the chip sits, e.g. `target 1`. */
  name: string
  /** What the agent reads for this change. */
  text: string
  /** What the attached pictures still show of this change after its chip is removed. */
  leftover?: string
}

/** An edit handed over by the AI image editor, waiting in the composer. Its pictures are ordinary attachments. */
export interface ImageEditDraft {
  id: string
  /** Name of the picture being edited, shown in the chips' preview. */
  imageName: string
  /** Attachment id of the original, which keeps the request alive without any change chip. */
  originalAttachmentId?: string
  /** What the agent reads before the changes: the picture, its companions and how to read positions. */
  intro: string
  changes: ImageEditChange[]
  /** Leftovers of removed changes. The pictures were made before the removal, so the agent is told to ignore these. */
  ignored: string[]
  uploadPaths?: string[]
}

/** The app id of the context that carries a change, which the message text mentions it by. */
export function imageEditContextId(editId: string, change: { id: string; kind: string }): string {
  return `${IMAGE_EDIT_CONTEXT_PREFIX}${change.kind}:${editId}:${change.id}`
}

/**
 * The edit a send carries: the changes the message still mentions, with the leftovers of the
 * rest for the agent to ignore. Null once neither a change nor the original is left in the message.
 */
export function imageEditToSend(edit: ImageEditDraft, mentioned: ReadonlySet<string>, attachmentIds: ReadonlySet<string>): ImageEditDraft | null {
  const changes = edit.changes.filter((change) => mentioned.has(imageEditContextId(edit.id, change)))
  if (!changes.length && !(edit.originalAttachmentId && attachmentIds.has(edit.originalAttachmentId))) return null
  const leftovers = edit.changes.flatMap((change) => (!changes.includes(change) && change.leftover ? [change.leftover] : []))
  return { ...edit, changes, ignored: [...edit.ignored, ...leftovers] }
}

/**
 * How a sent edit travels: one context per change, which the text mentions inline. The
 * contents, in order, are the whole request the agent reads; an edit left with no change
 * sends its intro alone, shown above the text.
 */
export function imageEditContexts(edit: ImageEditDraft): ChatMessageContext[] {
  const intro = edit.ignored.length
    ? `${edit.intro}\n\nNo longer part of this request, so ignore: ${edit.ignored.join('; ')}.`
    : edit.intro
  if (!edit.changes.length) {
    return [{ appId: `${IMAGE_EDIT_CONTEXT_PREFIX}edit:${edit.id}`, appName: edit.imageName, summary: edit.imageName, content: `<image_edit>\n${intro}\n</image_edit>` }]
  }
  const last = edit.changes.length - 1
  return edit.changes.map((change, index) => ({
    appId: imageEditContextId(edit.id, change),
    appName: edit.imageName,
    summary: change.label,
    content: `${index === 0 ? `<image_edit>\n${intro}${change.text ? '\n\n' : ''}` : ''}${change.text}${index === last ? '\n</image_edit>' : ''}`,
  }))
}
