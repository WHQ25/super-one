import { describe, expect, it } from 'vitest'
import { attachmentNamer, uniqueAttachmentName } from './attachment-names'

describe('uniqueAttachmentName', () => {
  it('numbers a taken name before its extension and keeps a free one', () => {
    const taken = new Set(['image.png', 'image-2.png', 'notes', '.env'])
    expect(uniqueAttachmentName('image.png', taken)).toBe('image-3.png')
    expect(uniqueAttachmentName('notes', taken)).toBe('notes-2')
    expect(uniqueAttachmentName('.env', taken)).toBe('.env-2')
    expect(uniqueAttachmentName('style.png', taken)).toBe('style.png')
  })

  it('keeps names it hands out unique against each other', () => {
    const name = attachmentNamer(['image.png'])
    expect([name('image.png'), name('image.png'), name('mask.png')]).toEqual(['image-2.png', 'image-3.png', 'mask.png'])
  })
})
