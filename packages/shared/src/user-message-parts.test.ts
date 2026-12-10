import { describe, expect, it } from 'vitest'
import { attachmentForBlock, isComposerPasteChip, isLongPaste, joinComposerTextSegments, mentionLabel, messageContextsAbove, pasteSummary, userMessageParts } from './user-message-parts'
import type { ChatMessage } from './agent-types'
import { wrapImageEditMention } from './image-edit-tags'

describe('joinComposerTextSegments', () => {
  it('joins one-line pastes inline and multiline pastes on their own lines', () => {
    expect(joinComposerTextSegments([{ text: 'Before', isPaste: false }, { text: 'paste', isPaste: true }, { text: 'after', isPaste: false }])).toBe('Before paste after')
    expect(joinComposerTextSegments([{ text: 'Before', isPaste: false }, { text: 'line one\nline two', isPaste: true }, { text: 'after', isPaste: false }])).toBe('Before\nline one\nline two\nafter')
  })

  it('names attachments between words in place and leaves leading and trailing ones to the attachment note', () => {
    expect(joinComposerTextSegments([
      { type: 'image', name: 'lead.png' },
      { text: 'like', isPaste: false },
      { type: 'image', name: 'a.png' },
      { type: 'document', name: 'b.pdf' },
      { text: 'line one\nline two', isPaste: true },
      { type: 'image', name: 'tail.png' },
    ])).toBe('like [image: "a.png"] [file: "b.pdf"] line one\nline two')
  })
})

describe('pasteSummary', () => {
  it('collapses lines and whitespace into one line', () => {
    expect(pasteSummary('  first line\n\n\tsecond   line \n')).toBe('first line second line')
  })

  it('cuts long text at 40 characters with an ellipsis', () => {
    expect(pasteSummary('x'.repeat(60))).toBe(`${'x'.repeat(40)}…`)
  })

  it('never splits a surrogate pair', () => {
    expect(pasteSummary('😀'.repeat(41))).toBe(`${'😀'.repeat(40)}…`)
  })
})

describe('isComposerPasteChip', () => {
  it('chips pastes of more than three lines or 500 characters', () => {
    expect(isComposerPasteChip('a\nb\nc\nd')).toBe(true)
    expect(isComposerPasteChip('a\r\nb\r\nc\r\nd')).toBe(true)
    expect(isComposerPasteChip('a\nb\nc')).toBe(false)
    expect(isComposerPasteChip('\na\nb\nc\n\n')).toBe(false)
    expect(isComposerPasteChip('x'.repeat(500))).toBe(true)
    expect(isComposerPasteChip('x'.repeat(499))).toBe(false)
    expect(isComposerPasteChip(`https://example.com/${'a'.repeat(600)}`)).toBe(false)
  })
})

describe('isLongPaste', () => {
  it('chips ten lines or 500 characters', () => {
    expect(isLongPaste('a\n'.repeat(9))).toBe(true)
    expect(isLongPaste('a\n'.repeat(8))).toBe(false)
    expect(isLongPaste('x'.repeat(500))).toBe(true)
  })
})

describe('mentionLabel', () => {
  it('shows a path mention by its last segment and a labelled one by its name', () => {
    expect(mentionLabel('file', 'src/a/b.ts', 'b.ts')).toBe('b.ts')
    expect(mentionLabel('directory', 'src/a/', 'a')).toBe('a')
    expect(mentionLabel('session', 'sid-1', 'Fix the login')).toBe('Fix the login')
    expect(mentionLabel('miniapp', 'app.id')).toBe('app.id')
  })
})

describe('attachmentForBlock', () => {
  const photo = { id: 'a1', name: 'IMG_0005.jpg', mimeType: 'image/png', base64: 'AA==' }

  it('resolves a block to its attachment by id, or by name for older messages', () => {
    const renamed = { ...photo, name: 'other.jpg' }
    expect(attachmentForBlock({ attachments: [renamed] }, { name: 'IMG_0005.jpg', id: 'a1' })).toBe(renamed)
    expect(attachmentForBlock({ attachments: [photo] }, { name: 'IMG_0005.jpg' })).toBe(photo)
    expect(attachmentForBlock({ attachments: [photo] }, { name: 'missing.jpg', id: 'nope' })).toBeUndefined()
    expect(attachmentForBlock({}, { name: 'IMG_0005.jpg' })).toBeUndefined()
  })
})

describe('image edit mentions', () => {
  const tag = wrapImageEditMention('image-edit:move:e1:0', 'target 1')
  const message: ChatMessage = {
    id: 'm1', role: 'user', status: 'complete', createdAt: '2026-12-10T00:00:00.000Z', providerId: 'user',
    content: [{ type: 'text', text: `move ${tag} left` }],
    contexts: [
      { appId: 'image-edit:move:e1:0', appName: 'street.jpg', summary: 'Move Buildings', content: '<image_edit>…' },
      { appId: 'image-edit:removeBackground:e1:1', appName: 'street.jpg', summary: 'Remove Background', content: '…</image_edit>' },
    ],
  }

  it('reads as the chip label outside the bubble, or the request name without its context', () => {
    expect(userMessageParts(message)).toEqual([{ text: 'move ' }, { text: 'Move Buildings' }, { text: ' left' }])
    expect(userMessageParts({ ...message, contexts: [] })).toEqual([{ text: 'move ' }, { text: 'target 1' }, { text: ' left' }])
  })

  it('keeps a context the text mentions out of the chip row above it', () => {
    expect(messageContextsAbove(message).map((context) => context.appId)).toEqual(['image-edit:removeBackground:e1:1'])
  })
})
