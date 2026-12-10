import { describe, expect, it } from 'vitest'
import {
  EMPTY_AI_DOCUMENT,
  createSelection,
  frameBounds,
  hasMask,
  isDocumentEmpty,
  moveTarget,
  resetTarget,
  resizeTarget,
  rotateTarget,
  selectionTransform,
  setSelectionAction,
  strokePath,
  uniformScale,
  type AiSelection,
} from './image-ai-editor-model'
import { buildAiEditPrompt, buildAiEditRequest } from './image-ai-editor-prompt'
import { placePanel } from './AiSelectionPanel'

const bounds = { width: 1000, height: 800 }

function selection(): AiSelection {
  return createSelection('a', { x: 100, y: 100 }, { x: 300, y: 200 }, bounds)!
}

/** A target whose task is to be moved, resized or rotated. */
function transformable(): AiSelection {
  return setSelectionAction(selection(), 'transform')
}

describe('marking a target', () => {
  it('keeps the drawn box inside the image and ignores a stray click', () => {
    expect(createSelection('a', { x: -40, y: 700 }, { x: 200, y: 900 }, bounds)?.source).toEqual({ x: 0, y: 700, width: 200, height: 100 })
    expect(createSelection('a', { x: 10, y: 10 }, { x: 12, y: 300 }, bounds)).toBeNull()
  })

  it('reports no transform until the box is touched', () => {
    expect(selectionTransform(selection())).toBeNull()
  })
})

describe('transforming a target', () => {
  it('leaves the source in place when the target moves', () => {
    const moved = moveTarget(transformable(), 50, -20)
    expect(moved.source).toEqual({ x: 100, y: 100, width: 200, height: 100 })
    expect(selectionTransform(moved)).toMatchObject({ dx: 50, dy: -20, moved: true, resized: false, rotated: false })
  })

  it('scales uniformly about the opposite corner', () => {
    const resized = resizeTarget(transformable(), 'se', { x: 500, y: 250 }, true)
    expect(resized.target).toMatchObject({ x: 100, y: 100, width: 400, height: 200 })
    const transform = selectionTransform(resized)!
    expect(uniformScale(transform)).toBeCloseTo(2)
  })

  it('stretches freely when proportions are not locked', () => {
    const resized = resizeTarget(transformable(), 'nw', { x: 0, y: 100 }, false)
    expect(resized.target).toMatchObject({ x: 0, y: 100, width: 300, height: 100 })
    expect(uniformScale(selectionTransform(resized)!)).toBeNull()
  })

  it('keeps the opposite corner fixed when a rotated target is scaled', () => {
    const rotated: AiSelection = { ...transformable(), target: { x: 100, y: 100, width: 200, height: 100, rotation: Math.PI / 2 } }
    // Rotated a quarter turn about (200, 150): the local north-west corner sits at (250, 50).
    const resized = resizeTarget(rotated, 'se', { x: 150, y: 450 }, true)
    const center = { x: resized.target.x + resized.target.width / 2, y: resized.target.y + resized.target.height / 2 }
    const northWest = { x: center.x + resized.target.height / 2, y: center.y - resized.target.width / 2 }
    expect(northWest.x).toBeCloseTo(250)
    expect(northWest.y).toBeCloseTo(50)
  })

  it('rotates clockwise for a clockwise drag and snaps to 15° steps', () => {
    const base = transformable()
    const rotated = rotateTarget(base, { x: 200, y: 50 }, { x: 300, y: 150 }, 0, false)
    expect(selectionTransform(rotated)).toMatchObject({ rotation: 90, rotated: true })
    const snapped = rotateTarget(base, { x: 200, y: 50 }, { x: 232, y: 55 }, 0, true)
    expect(selectionTransform(snapped)?.rotation).toBeCloseTo(15)
    expect(frameBounds(rotated.target)).toMatchObject({ x: 150, y: 50, width: 100, height: 200 })
  })

  it('returns to the source on reset', () => {
    expect(selectionTransform(resetTarget(moveTarget(transformable(), 5, 5)))).toBeNull()
  })

  it('counts the box as moved only while moving is its task', () => {
    expect(selectionTransform(moveTarget(selection(), 50, 0))).toBeNull()
  })
})

describe('one task per target', () => {
  it('drops what the previous task set when the task changes', () => {
    const moved = moveTarget(transformable(), 50, 0)
    const described = setSelectionAction(moved, 'describe')
    expect(described).toMatchObject({ action: 'describe', target: { ...moved.source, rotation: 0 } })
    const coloured = setSelectionAction({ ...described, note: 'glow' }, 'color')
    expect(coloured).toMatchObject({ action: 'color', note: '' })
    expect(setSelectionAction({ ...coloured, color: '#ff0000' }, 'transform')).toMatchObject({ action: 'transform', color: undefined })
    expect(setSelectionAction(coloured, 'color')).toBe(coloured)
  })
})

describe('mask strokes', () => {
  it('counts only paint as a mask', () => {
    const erase = { id: 'e', points: [{ x: 1, y: 1 }], size: 10, erase: true }
    expect(hasMask({ ...EMPTY_AI_DOCUMENT, strokes: [erase] })).toBe(false)
    expect(isDocumentEmpty({ ...EMPTY_AI_DOCUMENT, strokes: [erase] })).toBe(true)
    expect(hasMask({ ...EMPTY_AI_DOCUMENT, strokes: [{ ...erase, erase: false }] })).toBe(true)
  })

  it('draws a single tap as a dot', () => {
    expect(strokePath({ points: [{ x: 4, y: 5 }] })).toBe('M4 5h0.01')
    expect(strokePath({ points: [{ x: 4, y: 5 }, { x: 6.26, y: 7 }] })).toBe('M4 5L6.3 7')
  })
})

describe('edit request text', () => {
  const images = { original: '"street.png"', guide: '"street-ai-guide.png"', mask: '"street-ai-mask.png"' }

  it('spells out a move, resize and rotation with both coordinate forms', () => {
    let target: AiSelection = { ...transformable(), name: 'neon sign' }
    target = moveTarget(target, 200, -40)
    target = { ...target, target: { ...target.target, x: 250, y: 35, width: 300, height: 150, rotation: Math.PI / 12 } }
    const prompt = buildAiEditPrompt({
      document: { ...EMPTY_AI_DOCUMENT, selections: [target, { ...selection(), id: 'b', action: 'color', color: '#ff0080' }, { ...selection(), id: 'c', note: 'make it glow' }] },
      width: 1000,
      height: 800,
      instruction: '',
      images: { original: images.original, guide: images.guide },
    })
    expect(prompt).toContain('Edit "street.png" (1000×800 px).')
    expect(prompt).toContain('Target 1: "neon sign" at [100, 100, 300, 200] (0.100, 0.125, 0.300, 0.250)')
    expect(prompt).toContain('- Move it 200 px right and 40 px up, so its centre lands at (400, 110).')
    expect(prompt).toContain('- Resize it to 150% of its current size.')
    expect(prompt).toContain('- Rotate it 15° clockwise.')
    expect(prompt).toContain('Target 2: the object at [100, 100, 300, 200] (0.100, 0.125, 0.300, 0.250)\n- Change its colour to #FF0080.')
    expect(prompt).toContain('Target 3: the object at [100, 100, 300, 200] (0.100, 0.125, 0.300, 0.250)\n- Change: make it glow')
    expect(prompt).toContain('Never copy the markup into the result.')
    expect(prompt).not.toContain('mask')
  })

  it('reads only the field of the target\'s own task', () => {
    const prompt = buildAiEditPrompt({
      document: { ...EMPTY_AI_DOCUMENT, selections: [{ ...moveTarget(selection(), 50, 0), action: 'color', color: '#ff0080', note: 'stale' }] },
      width: 1000,
      height: 800,
      instruction: '',
      images: { original: images.original },
    })
    expect(prompt).toContain('- Change its colour to #FF0080.')
    expect(prompt).not.toMatch(/Move it|stale/)
  })

  it('describes removal, extraction and an unnamed reference target', () => {
    const remove: AiSelection = { ...selection(), action: 'delete', name: 'lamp' }
    const extract: AiSelection = { ...selection(), id: 'b', action: 'extract' }
    const plain: AiSelection = { ...selection(), id: 'c' }
    const prompt = buildAiEditPrompt({
      document: { ...EMPTY_AI_DOCUMENT, selections: [remove, extract, plain] },
      width: 1000,
      height: 800,
      instruction: 'make it night',
      images: { original: 'the first image' },
    })
    expect(prompt).toContain('Target 1: "lamp" at')
    expect(prompt).toContain('- Remove it and fill the area')
    expect(prompt).toContain('Target 2: the object at')
    expect(prompt).toContain('- Extract it as a separate image on a transparent background')
    expect(prompt).toContain('- This is the thing the instruction refers to.')
    expect(prompt.endsWith('Instruction: make it night')).toBe(true)
    expect(prompt).not.toContain('Pictures:')
  })

  it('limits a mask-only edit to the masked area and asks for a transparent background', () => {
    const prompt = buildAiEditPrompt({
      document: { selections: [], strokes: [{ id: 's', points: [{ x: 1, y: 1 }], size: 20, erase: false }], removeBackground: true },
      width: 1000,
      height: 800,
      instruction: 'add a cat',
      images,
      sourceNote: 'The original is an SVG file.',
    })
    expect(prompt).toContain('The original is an SVG file.')
    expect(prompt).toContain('Mask: "street-ai-mask.png" is the same size as the original. White is the area to change')
    expect(prompt).toContain('It is tinted red in "street-ai-guide.png". Apply the instruction only inside the masked area.')
    expect(prompt).toContain('Remove the background and return the result on a transparent background.')
    expect(prompt).not.toContain('Target')
  })

  it('splits the request into an intro and one self-contained entry per change, named by what it does', () => {
    const base = transformable()
    // A corner drag keeps the opposite corner, so the centre moves too; it still reads as a resize.
    const resized: AiSelection = { ...resizeTarget(base, 'se', { x: 500, y: 300 }, false), id: 'b' }
    const turned: AiSelection = { ...base, id: 'c', target: { ...base.target, rotation: Math.PI / 6 } }
    const input = {
      document: {
        ...EMPTY_AI_DOCUMENT,
        selections: [
          moveTarget(base, 50, 0),
          resized,
          turned,
          moveTarget(turned, 50, 0),
          { ...base, id: 'e', action: 'color' as const, color: '#00ff00' },
          { ...selection(), id: 'f', note: 'older' },
          { ...base, id: 'g', action: 'delete' as const },
          { ...base, id: 'h', action: 'extract' as const },
          { ...selection(), id: 'i' },
        ],
      },
      width: 1000,
      height: 800,
      instruction: 'make it night',
      images: { original: images.original, guide: images.guide },
    }
    const request = buildAiEditRequest(input)
    expect(request.changes.map((change) => change.kind)).toEqual(['move', 'resize', 'rotate', 'transform', 'recolor', 'describe', 'remove', 'extract', 'target', 'instruction'])
    expect(request.changes.map((change) => change.number)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, undefined])
    expect(request.intro.startsWith('Edit "street.png" (1000×800 px).')).toBe(true)
    expect(request.changes[3]!.text.startsWith('Target 4: the object at [100, 100, 300, 200]')).toBe(true)
    expect(request.changes.map((change) => change.leftover)).toEqual([...Array.from({ length: 9 }, (_, index) => `box ${index + 1} in "street-ai-guide.png"`), undefined])
    expect(buildAiEditPrompt(input)).toBe([request.intro, ...request.changes.map((change) => change.text)].join('\n\n'))
  })
})

describe('selection panel placement', () => {
  const panel = { width: 300, height: 150 }
  const stage = { width: 1200, height: 800, top: 56, bottom: 150 }

  it('sits under the box when there is room', () => {
    expect(placePanel({ left: 400, top: 100, right: 600, bottom: 300 }, panel, stage)).toEqual({ left: 350, top: 312 })
  })

  it('moves beside a box that reaches the bottom, and above one that fills the width', () => {
    expect(placePanel({ left: 400, top: 300, right: 600, bottom: 640 }, panel, stage)).toEqual({ left: 612, top: 300 })
    expect(placePanel({ left: 700, top: 300, right: 1150, bottom: 640 }, panel, stage)).toEqual({ left: 388, top: 300 })
    expect(placePanel({ left: 20, top: 300, right: 1190, bottom: 640 }, panel, stage)).toEqual({ left: 455, top: 138 })
  })

  it('falls back to the bottom-right corner when the box fills the stage', () => {
    expect(placePanel({ left: 20, top: 60, right: 1190, bottom: 640 }, panel, stage)).toEqual({ left: 892, top: 500 })
  })
})
