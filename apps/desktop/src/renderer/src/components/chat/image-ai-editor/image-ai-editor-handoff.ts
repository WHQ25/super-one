import type { MediaComposerReference } from '@superone/shared/media-composer'
import type { ImageEditChange, SessionWriteTarget } from '@/stores/chat'
import { stageImagePath } from '../composer/attachment-originals'
import { chatInputAPI, type ImageEditPart } from '../composer/chat-input-api'
import { splitPrompt } from '../composer/media-composer/prompt-tokens'
import type { AiEditSubmission } from './ImageAIEditor'
import type { AiEditImage } from './image-ai-editor-export'
import { changeLabel } from './image-ai-editor-labels'
import { MASK_MARK } from './image-ai-editor-mark-tokens'
import { buildAiEditPrompt, buildAiEditRequest, MASK_NAME, targetName, type AiEditChange, type AiEditPromptImages } from './image-ai-editor-prompt'

export interface AiEditSource {
  path: string
  name: string
}

export type AiEditHandoff = { ok: true } | { ok: false; reason: 'noChatInput' }

const REFERENCE_TYPES = ['image/png', 'image/jpeg', 'image/webp']
const EXTENSION_MIME_TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  svg: 'image/svg+xml',
}
const ORDINALS = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth']

export const imageOrdinal = (index: number) => (index < ORDINALS.length ? `the ${ORDINALS[index]} image` : `image ${index + 1}`)

function mimeTypeForSource(source: AiEditSource, svg: boolean): string {
  if (svg) return 'image/svg+xml'
  const ext = source.path.split('.').pop()?.toLowerCase() ?? ''
  return EXTENSION_MIME_TYPES[ext] ?? 'image/png'
}

function sourceNote(submission: AiEditSubmission, originalPath: string, referencePaths: readonly string[]): string {
  const first = 'When you call an image tool, pass the original as its first reference image.'
  const base = submission.svg
    ? `The original is an SVG file at ${originalPath}. When the change can be made in the SVG source, edit the source; otherwise ${first.charAt(0).toLowerCase()}${first.slice(1)}${submission.hiddenLayers.length ? ` These layers were switched off: ${submission.hiddenLayers.join(', ')}.` : ''}`
    : `The original file is at ${originalPath}. ${first}`
  const references = referencePaths.length
    ? ` Reference pictures for the edit: ${referencePaths.map((item) => JSON.stringify(item)).join(', ')}.`
    : ''
  return base + references
}

function changeName(change: AiEditChange): string {
  if (change.number !== undefined) return targetName(change.number)
  return change.kind === 'mask' ? MASK_NAME : 'the background removal'
}

function appendSpaceIfNeeded(parts: ImageEditPart[]): void {
  const last = parts.at(-1)
  if (last && 'text' in last && !/\s$/.test(last.text)) parts.push({ text: ' ' })
}

export async function sendAiEditToAgent(submission: AiEditSubmission, source: AiEditSource, session?: SessionWriteTarget): Promise<AiEditHandoff> {
  const { insertImageEdit } = chatInputAPI
  if (!insertImageEdit) return { ok: false, reason: 'noChatInput' }
  const uploadPaths: string[] = []
  let owner = session
  const stage = async (image: { name: string; mimeType: string; sourcePath?: string; base64?: string }, trackOnEdit = true) => {
    const staged = await stageImagePath(image, owner)
    if (staged.target) owner = staged.target
    if (trackOnEdit && staged.uploadPath) uploadPaths.push(staged.uploadPath)
    return staged
  }

  const original = await stage({ name: source.name, mimeType: mimeTypeForSource(source, submission.svg), sourcePath: source.path })
  const images: AiEditPromptImages = { original: JSON.stringify(source.name) }
  if (submission.guide) {
    const guide = await stage({ name: submission.guide.name, mimeType: submission.guide.mimeType, base64: submission.guide.base64 })
    images.guide = JSON.stringify(guide.path)
  }
  if (submission.mask) {
    const mask = await stage({ name: submission.mask.name, mimeType: submission.mask.mimeType, base64: submission.mask.base64 })
    images.mask = JSON.stringify(mask.path)
  }
  const referenceFiles = new Map<string, { path: string; uploadPath?: string; name: string }>()
  for (const reference of submission.references) {
    const staged = await stage({ name: reference.name, mimeType: reference.mediaType, base64: reference.base64 }, false)
    referenceFiles.set(reference.id, { path: staged.path, uploadPath: staged.uploadPath, name: reference.name })
  }

  const request = buildAiEditRequest({
    ...submission,
    instruction: '',
    images,
    sourceNote: sourceNote(submission, original.path, [...referenceFiles.values()].map((item) => item.path)),
  })
  const changes: ImageEditChange[] = request.changes.map((change, index) => ({
    id: String(index),
    kind: change.kind,
    label: changeLabel(change),
    name: changeName(change),
    text: change.text,
    leftover: change.leftover,
  }))
  const fallbackOnly = changes.length === 0
  if (fallbackOnly) {
    changes.push({ id: '0', kind: 'describe', label: source.name, name: JSON.stringify(source.name), text: '' })
  }

  const markId = (change: AiEditChange) => (change.number !== undefined ? submission.document.selections[change.number - 1]!.id : change.kind === 'mask' ? MASK_MARK : null)
  const changeByMark = new Map(request.changes.flatMap((change, index) => {
    const id = markId(change)
    return id ? [[id, changes[index]!] as const] : []
  }))
  const referencePart = (referenceId: string): ImageEditPart | null => {
    const file = referenceFiles.get(referenceId)
    if (!file) return null
    return { mention: { kind: 'file', value: file.path, displayName: file.name, ...(file.uploadPath ? { uploadPath: file.uploadPath } : {}) } }
  }

  const parts: ImageEditPart[] = []
  const promptParts = splitPrompt(submission.prompt)
  if (fallbackOnly) {
    parts.push({ changeId: '0' })
    const first = promptParts[0]
    if (first && (!('text' in first) || !/^\s/.test(first.text))) parts.push({ text: ' ' })
  }
  const placed = new Set<string>()
  for (const part of promptParts) {
    if ('text' in part) {
      parts.push(part)
      continue
    }
    const change = changeByMark.get(part.token)
    const refPart = referencePart(part.token)
    if (change) parts.push({ changeId: change.id })
    else if (refPart) parts.push(refPart)
    placed.add(part.token)
  }
  for (const reference of submission.references) {
    if (placed.has(reference.id)) continue
    const refPart = referencePart(reference.id)
    if (!refPart) continue
    appendSpaceIfNeeded(parts)
    parts.push(refPart)
  }
  if (!fallbackOnly) {
    for (const [index, change] of changes.entries()) {
      const id = markId(request.changes[index]!)
      if (id && placed.has(id)) continue
      appendSpaceIfNeeded(parts)
      parts.push({ changeId: change.id })
    }
  }
  await insertImageEdit(
    {
      id: crypto.randomUUID(),
      imageName: source.name,
      intro: request.intro,
      changes,
      ignored: [],
      ...(uploadPaths.length ? { uploadPaths } : {}),
    },
    parts,
    owner,
  )
  return { ok: true }
}

function dataUriImage(dataUri: string, name: string): AiEditImage | null {
  const match = /^data:([^;,]+)[^,]*;base64,(.*)$/s.exec(dataUri)
  return match ? { name, mimeType: match[1]!, base64: match[2]! } : null
}

async function originalReference(submission: AiEditSubmission, source: AiEditSource): Promise<AiEditImage> {
  if (!submission.svg && source.path) {
    const res = await window.app.readFileAsDataUri(source.path)
    const image = res.ok ? dataUriImage(res.dataUri, source.name) : null
    if (image && REFERENCE_TYPES.includes(image.mimeType)) return image
  }
  return submission.rasterOriginal()
}

export interface AiEditGeneration {
  prompt: string
  references: MediaComposerReference[]
}

export async function buildAiEditGeneration(submission: AiEditSubmission, source: AiEditSource): Promise<AiEditGeneration> {
  const pictures = [await originalReference(submission, source), submission.guide, submission.mask].filter((image): image is AiEditImage => Boolean(image))
  const images: AiEditPromptImages = { original: imageOrdinal(0) }
  if (submission.guide) images.guide = imageOrdinal(1)
  if (submission.mask) images.mask = imageOrdinal(submission.guide ? 2 : 1)
  return {
    prompt: buildAiEditPrompt({ ...submission, images, sourceNote: submission.svg ? 'The first image is a rendering of an SVG drawing.' : undefined }),
    references: pictures.map((image) => ({ name: image.name, mediaType: image.mimeType, base64: image.base64 })),
  }
}
