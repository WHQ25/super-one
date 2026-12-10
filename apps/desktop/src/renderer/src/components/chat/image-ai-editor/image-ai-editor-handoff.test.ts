/** @vitest-environment jsdom */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { chatInputAPI } from '../composer/chat-input-api'
import type { ImageEditDraft } from '@/stores/chat'
import { imageEditContexts } from '@/stores/chat-store/helpers/image-edit'
import type { AiEditSubmission } from './ImageAIEditor'
import { EMPTY_AI_DOCUMENT, moveTarget, selectionFromBox } from './image-ai-editor-model'

import { buildAiEditGeneration, sendAiEditToAgent } from './image-ai-editor-handoff'

const png = (name: string) => ({ name, mimeType: 'image/png', base64: 'AAAA' })

function submission(overrides: Partial<AiEditSubmission> = {}): AiEditSubmission {
  return {
    document: { ...EMPTY_AI_DOCUMENT, selections: [selectionFromBox('a', 'sign', { x: 10, y: 10, width: 100, height: 50 })], strokes: [{ id: 's', points: [{ x: 1, y: 1 }], size: 10, erase: false }] },
    instruction: 'make it night',
    width: 800,
    height: 600,
    guide: png('street-ai-guide.png'),
    mask: png('street-ai-mask.png'),
    rasterOriginal: () => png('street.png'),
    svg: false,
    hiddenLayers: [],
    references: [],
    ...overrides,
  }
}

const addImageFromPath = vi.fn()
const addImageFromBase64 = vi.fn()
const addImageEdit = vi.fn()
const stagedEdit = () => addImageEdit.mock.calls[0]![0] as ImageEditDraft
/** What the agent reads once the staged edit is sent. */
const stagedText = () => imageEditContexts(stagedEdit()).map((ctx) => ctx.content).join('\n\n')

beforeEach(() => {
  vi.clearAllMocks()
  Object.assign(chatInputAPI, { addImageFromPath, addImageFromBase64, addImageEdit })
})

describe('sending an AI edit to the agent', () => {
  it('attaches the original file, the guide and the mask, then stages a request that names them', async () => {
    expect(await sendAiEditToAgent(submission(), { path: '/tmp/street.jpg', name: 'street.jpg' })).toEqual({ ok: true })
    expect(addImageFromPath).toHaveBeenCalledWith('/tmp/street.jpg')
    expect(addImageFromBase64.mock.calls.map((call) => call[2])).toEqual(['street-ai-guide.png', 'street-ai-mask.png'])
    const prompt = stagedText()
    expect(prompt.startsWith('<image_edit>\nEdit "street.jpg" (800×600 px).')).toBe(true)
    expect(prompt.endsWith('Instruction: make it night\n</image_edit>')).toBe(true)
    expect(prompt).toContain('The original file is at /tmp/street.jpg. When you call an image tool, pass the original as its first reference image.')
    expect(prompt).toContain('- "street-ai-guide.png": the same image with my markup')
    expect(prompt).toContain('Mask: "street-ai-mask.png" is the same size as the original.')
    expect(prompt).toContain('Target 1: "sign" at [10, 10, 110, 60]')
  })

  it('attaches the pictures added in the composer after the mask and names them in the request', async () => {
    const reference = { id: 'style', name: 'style.png', mediaType: 'image/png', base64: 'BBBB', role: 'reference' as const }
    await sendAiEditToAgent(submission({ references: [reference] }), { path: '/tmp/street.jpg', name: 'street.jpg' })
    expect(addImageFromBase64.mock.calls.map((call) => call[2])).toEqual(['street-ai-guide.png', 'street-ai-mask.png', 'style.png'])
    expect(stagedText()).toContain('I also attached reference pictures for the edit: "style.png".')
  })

  it('stages one chip per change, named after what it does', async () => {
    const moved = moveTarget({ ...selectionFromBox('a', 'Buildings', { x: 10, y: 10, width: 100, height: 50 }), action: 'transform' as const }, 40, 0)
    const removed = { ...selectionFromBox('b', '', { x: 200, y: 10, width: 50, height: 50 }), action: 'delete' as const }
    const recoloured = { ...selectionFromBox('c', 'car', { x: 300, y: 10, width: 50, height: 50 }), action: 'color' as const, color: '#ff0000' }
    await sendAiEditToAgent(
      submission({ document: { selections: [moved, removed, recoloured], strokes: submission().document.strokes, removeBackground: true } }),
      { path: '/tmp/street.jpg', name: 'street.jpg' },
    )
    const edit = stagedEdit()
    expect(edit.imageName).toBe('street.jpg')
    expect(edit.changes.map(({ kind, label }) => [kind, label])).toEqual([
      ['move', 'Move Buildings'],
      ['remove', 'Remove Target 2'],
      ['recolor', 'Recolor car'],
      ['mask', 'Masked Area'],
      ['removeBackground', 'Remove Background'],
      ['instruction', 'make it night'],
    ])
    // A change keeps its number from the guide, so dropping an earlier chip leaves it readable.
    expect(edit.changes[1]!.text).toBe('Target 2: the object at [200, 10, 250, 60] (0.250, 0.017, 0.313, 0.100)\n- Remove it and fill the area so it matches the surroundings.')
    expect(new Set(edit.changes.map((change) => change.id)).size).toBe(6)
    expect(edit.changes[3]!.leftover).toBe('"street-ai-mask.png" and the red tint in "street-ai-guide.png"')
    expect(edit.ignored).toEqual([])
  })

  it('sends a rendering of an SVG and points the agent at its source', async () => {
    await sendAiEditToAgent(submission({ svg: true, hiddenLayers: ['grid'], guide: undefined, mask: undefined }), { path: '/tmp/poster.svg', name: 'poster.svg' })
    expect(addImageFromPath).not.toHaveBeenCalled()
    expect(addImageFromBase64).toHaveBeenCalledWith('AAAA', 'image/png', 'street.png', 'rendering of /tmp/poster.svg')
    const prompt = stagedText()
    expect(prompt).toContain('The original is an SVG file at /tmp/poster.svg')
    expect(prompt).toContain('These layers were switched off: grid.')
  })

  it('sends a rendering of a format the chat input cannot attach', async () => {
    await sendAiEditToAgent(submission(), { path: '/tmp/icon.bmp', name: 'icon.bmp' })
    expect(addImageFromPath).not.toHaveBeenCalled()
    expect(addImageFromBase64.mock.calls[0]![2]).toBe('street.png')
    expect(stagedText()).toContain('Edit "street.png"')
  })

  it('reports a missing chat input instead of dropping the request', async () => {
    chatInputAPI.addImageEdit = null
    expect(await sendAiEditToAgent(submission(), { path: '/tmp/street.jpg', name: 'street.jpg' })).toEqual({ ok: false, reason: 'noChatInput' })
    expect(addImageFromPath).not.toHaveBeenCalled()
  })
})

describe('building an AI edit for an image model', () => {
  it('passes the original, guide and mask as references in the order the prompt names them', async () => {
    Object.assign(window.app, { readFileAsDataUri: vi.fn().mockResolvedValue({ ok: true, dataUri: 'data:image/jpeg;base64,QUJD' }) })
    const options = await buildAiEditGeneration(submission(), { path: '/tmp/street.jpg', name: 'street.jpg' })
    expect(options.references).toEqual([
      { name: 'street.jpg', mediaType: 'image/jpeg', base64: 'QUJD' },
      { name: 'street-ai-guide.png', mediaType: 'image/png', base64: 'AAAA' },
      { name: 'street-ai-mask.png', mediaType: 'image/png', base64: 'AAAA' },
    ])
    expect(options.prompt).toContain('Edit the first image (800×600 px).')
    expect(options.prompt).toContain('- the second image: the same image with my markup')
    expect(options.prompt).toContain('Mask: the third image is the same size as the original. White is the area to change; black must stay untouched. It is tinted red in the second image.')
    expect(options.prompt.endsWith('\n\nInstruction: make it night')).toBe(true)
  })

  it('falls back to a PNG rendering when a model cannot read the file, and renumbers a mask without a guide', async () => {
    Object.assign(window.app, { readFileAsDataUri: vi.fn().mockResolvedValue({ ok: true, dataUri: 'data:image/gif;base64,QUJD' }) })
    const options = await buildAiEditGeneration(submission({ guide: undefined }), { path: '/tmp/street.gif', name: 'street.gif' })
    expect(options.references.map((ref) => ref.name)).toEqual(['street.png', 'street-ai-mask.png'])
    expect(options.prompt).toContain('Mask: the second image is the same size as the original.')
  })
})
