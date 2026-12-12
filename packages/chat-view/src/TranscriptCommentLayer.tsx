import { useRef, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import type { ReplyCommentAnchor } from '@superone/ui/lib/annotations/reply-comment-anchor'
import {
  REPLY_COMMENT_DRAFT_KEY,
  ReplyCommentMarks,
  useReplyCommentMarks,
  type ReplyCommentMark,
} from '@superone/ui/components/annotations/reply-comment-marks'
import { requestNative } from './bridge'

export interface TranscriptComments {
  comments: ReplyCommentMark[]
  /** The passage whose note the shell has open for a new comment. */
  draft: ReplyCommentAnchor | null
  draftQuote?: string | null
  editingId?: string | null
}

export const NO_TRANSCRIPT_COMMENTS: TranscriptComments = { comments: [], draft: null }

/**
 * The desktop's highlighter strokes and pins for the comments the composer
 * holds. The shell owns the comments and writes them in a native note; a tap
 * on a stroke or pin asks it to open that note.
 */
export function TranscriptCommentLayer({ rootRef, value, scheme }: {
  rootRef: RefObject<HTMLElement | null>
  value: TranscriptComments
  scheme: 'light' | 'dark'
}) {
  const { t } = useTranslation()
  const layerRef = useRef<HTMLDivElement>(null)
  const open = (id: string) => { requestNative('openComment', { id }) }
  const openKey = value.draft ? REPLY_COMMENT_DRAFT_KEY : null
  const layout = useReplyCommentMarks({ rootRef, layerRef, comments: value.comments, draft: value.draft, openKey, onOpen: open })
  return (
    <div ref={layerRef} className="pointer-events-none absolute inset-0" data-testid="transcript-comment-layer">
      <ReplyCommentMarks
        layout={layout}
        comments={value.comments}
        isDark={scheme === 'dark'}
        openKey={openKey}
        pinLabel={(swatch) => `${t('chat.plan.comments')} · ${swatch.label}`}
        onOpen={open}
      />
    </div>
  )
}
