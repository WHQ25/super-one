import { useRef } from 'react'
import { TranscriptCommentLayer, type TranscriptComments } from './TranscriptCommentLayer'

const REPLY = 'The refresh handler rotates the token, then retries the request with the stale header. Move the retry after the header is rebuilt, and keep a single in-flight refresh so parallel requests wait for it.'

/** A phone-width transcript row under the production comment layer (`setComments`). */
function TranscriptWithComments({ value, scheme = 'light', width = 360 }: { value: TranscriptComments; scheme?: 'light' | 'dark'; width?: number }) {
  const rootRef = useRef<HTMLElement>(null)
  return (
    <div className={scheme === 'dark' ? 'dark' : undefined} style={{ width }}>
      <main ref={rootRef} className="relative bg-background p-4 text-foreground">
        <article data-message-id="a1"><div className="chat-md text-[15px] leading-relaxed"><p>{REPLY}</p></div></article>
        <TranscriptCommentLayer rootRef={rootRef} value={value} scheme={scheme} />
      </main>
    </div>
  )
}

const comments: TranscriptComments['comments'] = [
  { id: 'c1', messageId: 'a1', anchorText: 'rotates the token' },
  { id: 'c2', messageId: 'a1', anchorText: 'keep a single in-flight refresh so parallel requests wait for it' },
  // Shares the numbering; a file passage has nothing to paint here.
  { id: 'c3', messageId: null, anchorText: '', surface: 'code' },
]

export default { title: 'Chat/Portable/TranscriptComments', component: TranscriptWithComments }
export const Empty = { args: { value: { comments: [], draft: null } } }
export const Saved = { args: { value: { comments, draft: null } } }
export const Drafting = { args: { value: { comments: comments.slice(0, 1), draft: { messageId: 'a1', anchorText: 'stale header' } } } }
export const Dark = { args: { value: { comments, draft: null }, scheme: 'dark' } }
export const Narrow = { args: { value: { comments, draft: { messageId: 'a1', anchorText: 'Move the retry after the header is rebuilt' } }, width: 260 } }
export const MissingPassage = { args: { value: { comments: [{ id: 'gone', messageId: 'a1', anchorText: 'text no longer on the page' }], draft: null } } }
