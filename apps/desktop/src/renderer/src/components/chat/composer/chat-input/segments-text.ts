import type { ImageAttachment } from '@superone/shared/agent-types'
import type { InputSegment } from '@/stores/chat-store/types'
import { attachmentBlock, joinComposerTextSegments, type ComposerTextPart } from '@superone/shared/user-message-parts'

/**
 * The text the agent gets for the composer's segments. Each segment starts its
 * own line, except a one-line paste, which joins the words around it. With the
 * draft's `attachments`, an attachment between words stays in place by name.
 */
export function segmentsText(segments: InputSegment[], attachments: readonly ImageAttachment[] = []): string {
  return joinComposerTextSegments(segments.flatMap((segment): ComposerTextPart[] => {
    if ('text' in segment) return [segment]
    const attachment = attachments.find((a) => a.id === segment.attachmentId)
    return attachment ? [attachmentBlock(attachment)] : []
  }))
}
