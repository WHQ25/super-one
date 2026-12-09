import type { ChatMessageContext } from '@superone/shared/agent-types'
import { IMAGE_EDIT_CONTEXT_PREFIX, type ImageEditChangeKind } from '@superone/shared/user-message-parts'

/** One change of an AI image edit: a chip in the composer, removable on its own. */
export interface ImageEditChange {
  id: string
  kind: ImageEditChangeKind
  /** What the chip says, e.g. "Move Buildings". */
  label: string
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
  /** What the agent reads before the changes: the picture, its companions and how to read positions. */
  intro: string
  changes: ImageEditChange[]
  /** Leftovers of removed changes. The pictures were made before the removal, so the agent is told to ignore these. */
  ignored: string[]
}

export function removeImageEditChange(edit: ImageEditDraft, changeId: string): ImageEditDraft {
  const removed = edit.changes.find((change) => change.id === changeId)
  if (!removed) return edit
  return {
    ...edit,
    changes: edit.changes.filter((change) => change !== removed),
    ignored: removed.leftover ? [...edit.ignored, removed.leftover] : edit.ignored,
  }
}

/**
 * How a sent edit shows on the user bubble: one context chip per change. The
 * contents, in order, are the whole request the agent read.
 */
export function imageEditContexts(edit: ImageEditDraft): ChatMessageContext[] {
  const last = edit.changes.length - 1
  const intro = edit.ignored.length
    ? `${edit.intro}\n\nNo longer part of this request, so ignore: ${edit.ignored.join('; ')}.`
    : edit.intro
  return edit.changes.map((change, index) => ({
    appId: `${IMAGE_EDIT_CONTEXT_PREFIX}${change.kind}:${edit.id}:${change.id}`,
    appName: edit.imageName,
    summary: change.label,
    content: `${index === 0 ? `<image_edit>\n${intro}\n\n` : ''}${change.text}${index === last ? '\n</image_edit>' : ''}`,
  }))
}
