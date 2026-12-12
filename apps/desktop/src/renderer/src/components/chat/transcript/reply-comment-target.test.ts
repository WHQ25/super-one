import { describe, expect, it, vi } from 'vitest'
import { onReplyCommentEditRequest, requestReplyCommentEdit } from './reply-comment-target'

describe('reply comment edit requests', () => {
  it('reach listeners until they unsubscribe', () => {
    const listener = vi.fn()
    const off = onReplyCommentEditRequest(listener)
    requestReplyCommentEdit('c1')
    off()
    requestReplyCommentEdit('c2')
    expect(listener.mock.calls).toEqual([['c1']])
  })
})
