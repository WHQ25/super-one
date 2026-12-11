/** @vitest-environment jsdom */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { chatInputAPI, type ImageEditPart } from '../composer/chat-input-api'
import { promptToken } from '../composer/media-composer/prompt-tokens'
import type { ImageEditDraft, SessionWriteTarget } from '@/stores/chat'
import { imageEditContexts } from '@/stores/chat-store/helpers/image-edit'
import type { AiEditSubmission } from './ImageAIEditor'
import { MASK_MARK } from './image-ai-editor-mark-tokens'
import { EMPTY_AI_DOCUMENT, moveTarget, selectionFromBox } from './image-ai-editor-model'

const stageImagePath = vi.hoisted(() => vi.fn())
vi.mock('../composer/attachment-originals', () => ({ stageImagePath }))

import { buildAiEditGeneration, sendAiEditToAgent } from './image-ai-editor-handoff'

const png = (name: string) => ({ name, mimeType: 'image/png', base64: 'AAAA' })

function submission(overrides: Partial<AiEditSubmission> = {}): AiEditSubmission {
  return {
    document: { ...EMPTY_AI_DOCUMENT, selections: [selectionFromBox('a', 'sign', { x: 10, y: 10, width: 100, height: 50 })], strokes: [{ id: 's', points: [{ x: 1, y: 1 }], size: 10, erase: false }] },
    instruction: 'make it night',
    width: 800,
    height: 600,
    guide: undefined,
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
const stagedOwner = () => insertImageEdit.mock.calls[0]![2] as SessionWriteTarget | undefined
const stagedImages = () => stagedParts().filter((part) => 'image' in part)
const stagedText = () => imageEditContexts(stagedEdit()).map((ctx) => ctx.content).join('\n\n')

beforeEach(() => {
  vi.clearAllMocks()
  stageImagePath.mockImplementation(async (image: { name: string; sourcePath?: string }) => ({
    path: image.sourcePath ?? `/staged/${image.name}`,
  }))
  Object.assign(chatInputAPI, { insertImageEdit, attachmentNames: null })
})

describe('sending an AI edit to the agent', () => {
  it('stages only text and edit chips, referencing original and persisted mask by file path', async () => {
    expect(await sendAiEditToAgent(submission(), { path: '/tmp/street.jpg', name: 'street.jpg' })).toEqual({ ok: true })
    expect(stagedImages()).toEqual([])
    expect(stagedParts()).toEqual([
      { changeId: '0' },
      { text: ' ' },
      { changeId: '1' },
      { text: ' make it night' },
    ])
    const prompt = stagedText()
    expect(prompt.startsWith('<image_edit>\nEdit "street.jpg" (800×600 px).')).toBe(true)
    expect(prompt).not.toContain('Instruction:')
    expect(prompt).toContain('The original file is at /tmp/street.jpg. When you call an image tool, pass the original as its first reference image.')
    expect(prompt).toContain('Target 1: "sign" at [10, 10, 110, 60]')
    expect(prompt.endsWith('Mask: "/staged/street-ai-mask.png" is the same size as the original. White is the area to change; black must stay untouched. Changes may also touch the masked area; apply the request there.\n</image_edit>')).toBe(true)
  })

  it('persists an explicitly attached guide by path instead of attaching an image', async () => {
    await sendAiEditToAgent(submission({ guide: png('street-ai-guide.png') }), { path: '/tmp/street.jpg', name: 'street.jpg' })
    expect(stagedImages()).toEqual([])
    const prompt = stagedText()
    expect(prompt).toContain('- "/staged/street-ai-guide.png": the same image with my markup')
    expect(prompt).toContain('It is tinted red in "/staged/street-ai-guide.png".')
    expect(stagedEdit().changes[1]!.leftover).toBe('"/staged/street-ai-mask.png" and the red tint in "/staged/street-ai-guide.png"')
  })

  it('lays the prompt out as written: text, edit chips, and file mentions for reference pictures', async () => {
    const reference = { id: 'style', name: 'style.png', mediaType: 'image/png', base64: 'BBBB', role: 'reference' as const }
    await sendAiEditToAgent(
      submission({ references: [reference], prompt: `${promptToken('a')} glow like ${promptToken('style')} and soften ${promptToken(MASK_MARK)} ` }),
      { path: '/tmp/street.jpg', name: 'street.jpg' },
    )
    expect(stagedImages()).toEqual([])
    expect(stagedParts()).toEqual([
      { changeId: '0' },
      { text: ' glow like ' },
      { mention: { kind: 'file', value: '/staged/style.png', displayName: 'style.png' } },
      { text: ' and soften ' },
      { changeId: '1' },
      { text: ' ' },
    ])
    expect(stagedEdit().changes.map(({ kind, name }) => [kind, name])).toEqual([['target', 'target 1'], ['mask', 'the masked area']])
    expect(stagedText()).toContain('Reference pictures for the edit: "/staged/style.png".')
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
    expect(edit.changes[1]!.text).toBe('Target 2: the object at [200, 10, 250, 60] (0.250, 0.017, 0.313, 0.100)\n- Remove it and fill the area so it matches the surroundings.')
    expect(new Set(edit.changes.map((change) => change.id)).size).toBe(5)
    expect(edit.changes[3]!.leftover).toBe('"/staged/street-ai-mask.png"')
    expect(edit.ignored).toEqual([])
  })

  it('adds a fallback edit chip pointing to the original when there are no marks', async () => {
    await sendAiEditToAgent(
      submission({ document: EMPTY_AI_DOCUMENT, mask: undefined, prompt: 'make it night' }),
      { path: '/tmp/street.jpg', name: 'street.jpg' },
    )
    expect(stagedImages()).toEqual([])
    expect(stagedParts()).toEqual([{ changeId: '0' }, { text: ' ' }, { text: 'make it night' }])
    expect(stagedEdit().changes).toEqual([{ id: '0', kind: 'describe', label: 'street.jpg', name: '"street.jpg"', text: '' }])
    expect(stagedText()).toBe(
      '<image_edit>\nEdit "street.jpg" (800×600 px). Change only what is described below and keep everything else exactly as it is.\nThe original file is at /tmp/street.jpg. When you call an image tool, pass the original as its first reference image.\n</image_edit>',
    )
  })

  it('points the agent at an SVG source and hidden layers without attaching a rendering', async () => {
    await sendAiEditToAgent(submission({ document: EMPTY_AI_DOCUMENT, svg: true, hiddenLayers: ['grid'], guide: undefined, mask: undefined, prompt: '' }), { path: '/tmp/poster.svg', name: 'poster.svg' })
    expect(stagedImages()).toEqual([])
    expect(stagedParts()).toEqual([{ changeId: '0' }])
    const prompt = stagedText()
    expect(prompt).toContain('The original is an SVG file at /tmp/poster.svg. When the change can be made in the SVG source, edit the source')
    expect(prompt).not.toContain('attached picture')
    expect(prompt).toContain('These layers were switched off: grid.')
  })

  it('tracks remote upload paths and owner target when staging for a remote session', async () => {
    const remoteOwner = { projectPath: 'remote:node:/repo', sessionId: 'node-session' }
    stageImagePath.mockImplementation(async (image: { name: string }) => ({
      path: `/node/sync/node-session/attachment/${image.name}`,
      uploadPath: `/desktop/sync/node-session/attachment/${image.name}`,
      target: remoteOwner,
    }))
    const reference = { id: 'style', name: 'style.png', mediaType: 'image/png', base64: 'BBBB', role: 'reference' as const }
    await sendAiEditToAgent(
      submission({ references: [reference], prompt: `${promptToken('a')} ${promptToken('style')} ${promptToken(MASK_MARK)}` }),
      { path: '/tmp/street.jpg', name: 'street.jpg' },
      { projectPath: 'remote:node:/repo', sessionId: 'draft' },
    )
    expect(stagedOwner()).toEqual(remoteOwner)
    expect(stagedEdit().uploadPaths).toEqual([
      '/desktop/sync/node-session/attachment/street.jpg',
      '/desktop/sync/node-session/attachment/street-ai-mask.png',
    ])
    expect(stagedParts()).toContainEqual({
      mention: {
        kind: 'file',
        value: '/node/sync/node-session/attachment/style.png',
        displayName: 'style.png',
        uploadPath: '/desktop/sync/node-session/attachment/style.png',
      },
    })
    expect(stagedText()).toContain('The original file is at /node/sync/node-session/attachment/street.jpg.')
  })

  it('reports a missing chat input instead of dropping the request', async () => {
    chatInputAPI.insertImageEdit = null
    expect(await sendAiEditToAgent(submission(), { path: '/tmp/street.jpg', name: 'street.jpg' })).toEqual({ ok: false, reason: 'noChatInput' })
  })
})

describe('building an AI edit for an image model', () => {
  it('passes the original, guide and mask as references in the order the prompt names them', async () => {
    Object.assign(window.app, { readFileAsDataUri: vi.fn().mockResolvedValue({ ok: true, dataUri: 'data:image/jpeg;base64,QUJD' }) })
    const options = await buildAiEditGeneration(submission({ guide: png('street-ai-guide.png') }), { path: '/tmp/street.jpg', name: 'street.jpg' })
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
