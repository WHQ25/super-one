import type { MediaComposerReference } from '@superone/shared/media-composer'
import { chatInputAPI } from '../composer/chat-input-api'
import type { AiEditSubmission } from './ImageAIEditor'
import type { AiEditImage } from './image-ai-editor-export'
import { changeLabel } from './image-ai-editor-labels'
import { buildAiEditPrompt, buildAiEditRequest, type AiEditPromptImages } from './image-ai-editor-prompt'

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

/**
 * Stage the edit in the chat input: the pictures as attachments and each change
 * as a chip, for the agent to carry out with its image tools.
 */
export async function sendAiEditToAgent(submission: AiEditSubmission, source: AiEditSource): Promise<AiEditHandoff> {
  const { addImageFromPath, addImageFromBase64, addImageEdit } = chatInputAPI
  if (!addImageFromPath || !addImageFromBase64 || !addImageEdit) return { ok: false, reason: 'noChatInput' }
  let originalName = source.name
  if (ATTACHABLE_FILE.test(source.path)) {
    await addImageFromPath(source.path)
  } else {
    const raster = submission.rasterOriginal()
    originalName = raster.name
    await addImageFromBase64(raster.base64, raster.mimeType, raster.name, `rendering of ${source.path}`)
  }
  const images: AiEditPromptImages = { original: JSON.stringify(originalName) }
  if (submission.guide) {
    images.guide = JSON.stringify(submission.guide.name)
    await addImageFromBase64(submission.guide.base64, submission.guide.mimeType, submission.guide.name, 'markup guide, not the image to edit')
  }
  if (submission.mask) {
    images.mask = JSON.stringify(submission.mask.name)
    await addImageFromBase64(submission.mask.base64, submission.mask.mimeType, submission.mask.name, 'edit mask: white = change, black = keep')
  }
  for (const reference of submission.references) {
    await addImageFromBase64(reference.base64, reference.mediaType, reference.name, 'reference picture for the edit')
  }
  const references = submission.references.length
    ? ` I also attached reference pictures for the edit: ${submission.references.map((reference) => JSON.stringify(reference.name)).join(', ')}.`
    : ''
  const request = buildAiEditRequest({ ...submission, images, sourceNote: sourceNote(submission, source) + references })
  addImageEdit({
    id: crypto.randomUUID(),
    imageName: originalName,
    intro: request.intro,
    changes: request.changes.map((change, index) => ({
      id: String(index),
      kind: change.kind,
      label: changeLabel(change, submission.instruction),
      text: change.text,
      leftover: change.leftover,
    })),
    ignored: [],
  })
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
