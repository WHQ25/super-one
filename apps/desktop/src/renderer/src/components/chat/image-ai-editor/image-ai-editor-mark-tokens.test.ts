import { describe, expect, it } from 'vitest'
import { promptToken } from '../composer/media-composer/prompt-tokens'
import { EMPTY_AI_DOCUMENT, selectionFromBox } from './image-ai-editor-model'
import { MASK_MARK, applyPromptMarks, emptyRemovedMarks } from './image-ai-editor-mark-tokens'

describe('prompt edits and marks', () => {
  const first = selectionFromBox('a', 'sign', { x: 0, y: 0, width: 10, height: 10 })
  const second = selectionFromBox('b', '', { x: 20, y: 0, width: 10, height: 10 })
  const strokes = [{ id: 's', points: [{ x: 1, y: 1 }], size: 4, erase: false }]
  const document = { ...EMPTY_AI_DOCUMENT, selections: [first, second], strokes }
  const prompt = `${promptToken('a')} ${promptToken('b')} ${promptToken(MASK_MARK)} night`

  it('drops the marks whose chips were deleted in one step and brings them back as they were', () => {
    const removed = emptyRemovedMarks()
    const cleared = applyPromptMarks(document, prompt, 'night', removed)
    expect(cleared.selections).toEqual([])
    expect(cleared.strokes).toEqual([])
    expect(applyPromptMarks(cleared, 'night', prompt, removed)).toEqual(document)
    expect(removed.selections.size).toBe(0)
    expect(removed.strokes).toBeUndefined()
  })

  it('leaves the document alone for typing, and for a chip of a mark it never removed', () => {
    expect(applyPromptMarks(document, prompt, `${prompt}!`, emptyRemovedMarks())).toBe(document)
    expect(applyPromptMarks(document, '', promptToken('gone'), emptyRemovedMarks())).toBe(document)
  })
})
