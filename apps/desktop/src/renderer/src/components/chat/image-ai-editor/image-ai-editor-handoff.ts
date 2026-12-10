import type { MediaComposerReference } from '@superone/shared/media-composer'
import { chatInputAPI, type ImageEditPart } from '../composer/chat-input-api'
import { splitPrompt } from '../composer/media-composer/prompt-tokens'
import type { AiEditSubmission } from './ImageAIEditor'
import type { AiEditImage } from './image-ai-editor-export'
import { changeLabel } from './image-ai-editor-labels'
import { MASK_MARK } from './image-ai-editor-mark-tokens'
import { buildAiEditPrompt, buildAiEditRequest, MASK_NAME, targetName, type AiEditChange, type AiEditPromptImages } from './image-ai-editor-prompt'
import { attachmentNamer } from '@/stores/chat-store/helpers/attachment-names'

export interface AiEditSource {
  /** Path of the original on this machine. */
  path: string
  name: string
}

export type AiEditHandoff = { ok: true } | { ok: false; reason: 'noChatInput' }

/** What image models take as a reference picture. */
const REFERENCE_TYPES = ['image/png', 'image/jpeg', 'image/webp']
/** Files the chat input attaches as they are; anything else (SVG, BMP, ICO) goes as a PNG rendering. */
const ATTACHABLE_FILE = /\.(png|jpe?g|webp|gif)$/i
const ORDINALS = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth']

/** How an image-model prompt names the picture at `index` among the references it is sent. */
export const imageOrdinal = (index: number) => (index < ORDINALS.length ? `the ${ORDINALS[index]} image` : `image ${index + 1}`)

function sourceNote(submission: AiEditSubmission, source: AiEditSource): string {
  // The path is always stated: an attachment can be downscaled, or too large to attach at all.
  const first = 'When you call an image tool, pass the original as its first reference image.'
  if (!submission.svg) return `The original file is at ${source.path}. ${first}`
  const hidden = submission.hiddenLayers.length ? ` These layers were switched off: ${submission.hiddenLayers.join(', ')}.` : ''
  return `The original is an SVG file at ${source.path}; the attached picture is a rendering of it. When the change can be made in the SVG source, edit the source; otherwise ${first.charAt(0).toLowerCase()}${first.slice(1)}${hidden}`
}

/** How the request names a change, which is what the agent reads where its chip sits in the message. */
function changeName(change: AiEditChange): string {
  if (change.number !== undefined) return targetName(change.number)
  return change.kind === 'mask' ? MASK_NAME : 'the background removal'
}

/**
 * Stage the edit in the chat input as the composer's prompt had it: the original, guide and
 * mask, then the text with each mark as a change chip and each reference picture where it
 * sat. Changes the prompt has no place for (Remove Background) follow it.
 */
export async function sendAiEditToAgent(submission: AiEditSubmission, source: AiEditSource): Promise<AiEditHandoff> {
  const { insertImageEdit, attachmentNames } = chatInputAPI
  if (!insertImageEdit) return { ok: false, reason: 'noChatInput' }
  // The request names each picture as the draft will, so they are made unique against it here.
  const name = attachmentNamer(attachmentNames?.() ?? [])
  const parts: ImageEditPart[] = []
  let originalName: string
  if (ATTACHABLE_FILE.test(source.path)) {
    originalName = name(source.name)
    parts.push({ image: { path: source.path, name: originalName }, original: true })
  } else {
    const raster = submission.rasterOriginal()
    originalName = name(raster.name)
    parts.push({ image: { base64: raster.base64, mimeType: raster.mimeType, name: originalName, note: `rendering of ${source.path}` }, original: true })
  }
  const images: AiEditPromptImages = { original: JSON.stringify(originalName) }
  if (submission.guide) {
    const guide = { ...submission.guide, name: name(submission.guide.name) }
    images.guide = JSON.stringify(guide.name)
    parts.push({ image: { ...guide, note: 'markup guide, not the image to edit' } })
  }
  if (submission.mask) {
    const mask = { ...submission.mask, name: name(submission.mask.name) }
    images.mask = JSON.stringify(mask.name)
    parts.push({ image: { ...mask, note: 'edit mask: white = change, black = keep' } })
  }
  const referenceNames = new Map(submission.references.map((reference) => [reference.id, name(reference.name)]))
  const references = submission.references.length
    ? ` I also attached reference pictures for the edit: ${[...referenceNames.values()].map((item) => JSON.stringify(item)).join(', ')}.`
    : ''
  const request = buildAiEditRequest({ ...submission, instruction: '', images, sourceNote: sourceNote(submission, source) + references })
  const changes = request.changes.map((change, index) => ({
    id: String(index),
    kind: change.kind,
    label: changeLabel(change),
    name: changeName(change),
    text: change.text,
    leftover: change.leftover,
  }))
  // The prompt mentions a mark by its id: a target's selection, or the mask.
  const markId = (change: AiEditChange) => (change.number !== undefined ? submission.document.selections[change.number - 1]!.id : change.kind === 'mask' ? MASK_MARK : null)
  const changeByMark = new Map(request.changes.flatMap((change, index) => {
    const id = markId(change)
    return id ? [[id, changes[index]!] as const] : []
  }))
  const referencePart = (reference: AiEditSubmission['references'][number]): ImageEditPart => (
    { image: { base64: reference.base64, mimeType: reference.mediaType, name: referenceNames.get(reference.id)!, note: 'reference picture for the edit' } }
  )
  const placed = new Set<string>()
  for (const part of splitPrompt(submission.prompt)) {
    if ('text' in part) {
      parts.push(part)
      continue
    }
    const change = changeByMark.get(part.token)
    const reference = submission.references.find((item) => item.id === part.token)
    if (change) parts.push({ changeId: change.id })
    else if (reference) parts.push(referencePart(reference))
    placed.add(part.token)
  }
  for (const reference of submission.references) {
    if (!placed.has(reference.id)) parts.push(referencePart(reference))
  }
  for (const [index, change] of changes.entries()) {
    const id = markId(request.changes[index]!)
    if (id && placed.has(id)) continue
    const last = parts.at(-1)
    if (last && 'text' in last && !/\s$/.test(last.text)) parts.push({ text: ' ' })
    parts.push({ changeId: change.id })
  }
  await insertImageEdit({ id: crypto.randomUUID(), imageName: originalName, intro: request.intro, changes, ignored: [] }, parts)
  return { ok: true }
}

function dataUriImage(dataUri: string, name: string): AiEditImage | null {
  const match = /^data:([^;,]+)[^,]*;base64,(.*)$/s.exec(dataUri)
  return match ? { name, mimeType: match[1]!, base64: match[2]! } : null
}

/** The original as a reference picture: the file itself when a model can read it, else a PNG rendering. */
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
  /** The original first (Compare with Source reads it), then the guide and the mask. */
  references: MediaComposerReference[]
}

/** The request for an image model: the pictures as references, named by position in the prompt. */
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
