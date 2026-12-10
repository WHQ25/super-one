/** @vitest-environment jsdom */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { chatInputAPI, type ImageEditPart } from '../composer/chat-input-api'
import { promptToken } from '../composer/media-composer/prompt-tokens'
import type { ImageEditDraft } from '@/stores/chat'
import { imageEditContexts } from '@/stores/chat-store/helpers/image-edit'
import type { AiEditSubmission } from './ImageAIEditor'
import { MASK_MARK } from './image-ai-editor-mark-tokens'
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
    prompt: `${promptToken('a')} ${promptToken(MASK_MARK)} make it night`,
    ...overrides,
  }
}

const insertImageEdit = vi.fn()
const stagedEdit = () => insertImageEdit.mock.calls[0]![0] as ImageEditDraft
const stagedParts = () => insertImageEdit.mock.calls[0]![1] as ImageEditPart[]
/** The pictures in the order they land in the chat input. */
const stagedImages = () => stagedParts().flatMap((part) => ('image' in part ? ['path' in part.image ? part.image.path : part.image.name] : []))
/** What the agent reads once the staged edit is sent with every chip in place. */
const stagedText = () => imageEditContexts(stagedEdit()).map((ctx) => ctx.content).join('\n\n')

beforeEach(() => {
  vi.clearAllMocks()
  Object.assign(chatInputAPI, { insertImageEdit, attachmentNames: null })
})

describe('sending an AI edit to the agent', () => {
  it('stages the original file, the guide and the mask, then a request that names them', async () => {
    expect(await sendAiEditToAgent(submission(), { path: '/tmp/street.jpg', name: 'street.jpg' })).toEqual({ ok: true })
    expect(stagedParts()[0]).toEqual({ image: { path: '/tmp/street.jpg', name: 'street.jpg' }, original: true })
    expect(stagedImages()).toEqual(['/tmp/street.jpg', 'street-ai-guide.png', 'street-ai-mask.png'])
    const prompt = stagedText()
    expect(prompt.startsWith('<image_edit>\nEdit "street.jpg" (800×600 px).')).toBe(true)
    // The instruction is the message itself, not part of the block.
    expect(prompt).not.toContain('Instruction:')
    expect(prompt.endsWith('White is the area to change; black must stay untouched. It is tinted red in "street-ai-guide.png". Changes may also touch the masked area; apply the request there.\n</image_edit>')).toBe(true)
    expect(prompt).toContain('The original file is at /tmp/street.jpg. When you call an image tool, pass the original as its first reference image.')
    expect(prompt).toContain('- "street-ai-guide.png": the same image with my markup')
    expect(prompt).toContain('Target 1: "sign" at [10, 10, 110, 60]')
  })

  it('names each picture apart from those already in the draft, in the request as in the chat input', async () => {
    chatInputAPI.attachmentNames = () => ['street.jpg', 'street-ai-mask.png', 'image.png']
    const reference = (id: string) => ({ id, name: 'image.png', mediaType: 'image/png', base64: 'BBBB', role: 'reference' as const })
    await sendAiEditToAgent(submission({ references: [reference('a1'), reference('a2')] }), { path: '/tmp/street.jpg', name: 'street.jpg' })
    expect(stagedParts()[0]).toEqual({ image: { path: '/tmp/street.jpg', name: 'street-2.jpg' }, original: true })
    expect(stagedImages()).toEqual(['/tmp/street.jpg', 'street-ai-guide.png', 'street-ai-mask-2.png', 'image-2.png', 'image-3.png'])
    const prompt = stagedText()
    expect(prompt.startsWith('<image_edit>\nEdit "street-2.jpg"')).toBe(true)
    expect(prompt).toContain('"street-ai-mask-2.png"')
    expect(prompt).toContain('I also attached reference pictures for the edit: "image-2.png", "image-3.png".')
    expect(prompt).not.toContain('"street.jpg"')
  })

  it('lays the prompt out as written: text, a chip for each mark and each reference picture where it sat', async () => {
    const reference = { id: 'style', name: 'style.png', mediaType: 'image/png', base64: 'BBBB', role: 'reference' as const }
    await sendAiEditToAgent(
      submission({ references: [reference], prompt: `${promptToken('a')} glow like ${promptToken('style')} and soften ${promptToken(MASK_MARK)} ` }),
      { path: '/tmp/street.jpg', name: 'street.jpg' },
    )
    expect(stagedParts().slice(3)).toEqual([
      { changeId: '0' },
      { text: ' glow like ' },
      { image: { base64: 'BBBB', mimeType: 'image/png', name: 'style.png', note: 'reference picture for the edit' } },
      { text: ' and soften ' },
      { changeId: '1' },
      { text: ' ' },
    ])
    expect(stagedEdit().changes.map(({ kind, name }) => [kind, name])).toEqual([['target', 'target 1'], ['mask', 'the masked area']])
    expect(stagedText()).toContain('I also attached reference pictures for the edit: "style.png".')
  })

  it('stages one chip per change, named after what it does, with what the prompt has no place for after it', async () => {
    const moved = moveTarget({ ...selectionFromBox('a', 'Buildings', { x: 10, y: 10, width: 100, height: 50 }), action: 'transform' as const }, 40, 0)
    const removed = { ...selectionFromBox('b', '', { x: 200, y: 10, width: 50, height: 50 }), action: 'delete' as const }
    const recoloured = { ...selectionFromBox('c', 'car', { x: 300, y: 10, width: 50, height: 50 }), action: 'color' as const, color: '#ff0000' }
    await sendAiEditToAgent(
      submission({
        document: { selections: [moved, removed, recoloured], strokes: submission().document.strokes, removeBackground: true },
        prompt: `${promptToken('a')} ${promptToken('b')} ${promptToken('c')} ${promptToken(MASK_MARK)} make it night`,
      }),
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
    ])
    expect(stagedParts().slice(-3)).toEqual([{ text: ' make it night' }, { text: ' ' }, { changeId: '4' }])
    // A change keeps its number from the guide, so dropping an earlier chip leaves it readable.
    expect(edit.changes[1]!.text).toBe('Target 2: the object at [200, 10, 250, 60] (0.250, 0.017, 0.313, 0.100)\n- Remove it and fill the area so it matches the surroundings.')
    expect(new Set(edit.changes.map((change) => change.id)).size).toBe(5)
    expect(edit.changes[3]!.leftover).toBe('"street-ai-mask.png" and the red tint in "street-ai-guide.png"')
    expect(edit.ignored).toEqual([])
  })

  it('sends a rendering of an SVG and points the agent at its source', async () => {
    await sendAiEditToAgent(submission({ svg: true, hiddenLayers: ['grid'], guide: undefined, mask: undefined }), { path: '/tmp/poster.svg', name: 'poster.svg' })
    expect(stagedParts()[0]).toEqual({ image: { base64: 'AAAA', mimeType: 'image/png', name: 'street.png', note: 'rendering of /tmp/poster.svg' }, original: true })
    const prompt = stagedText()
    expect(prompt).toContain('The original is an SVG file at /tmp/poster.svg')
    expect(prompt).toContain('These layers were switched off: grid.')
  })

  it('sends a rendering of a format the chat input cannot attach', async () => {
    await sendAiEditToAgent(submission(), { path: '/tmp/icon.bmp', name: 'icon.bmp' })
    expect(stagedImages()[0]).toBe('street.png')
    expect(stagedText()).toContain('Edit "street.png"')
  })

  it('reports a missing chat input instead of dropping the request', async () => {
    chatInputAPI.insertImageEdit = null
    expect(await sendAiEditToAgent(submission(), { path: '/tmp/street.jpg', name: 'street.jpg' })).toEqual({ ok: false, reason: 'noChatInput' })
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
