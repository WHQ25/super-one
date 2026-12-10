import type { ImageEditChangeKind } from '@superone/shared/user-message-parts'
import { boxCenter, type BoxRect } from '../image-editor/image-editor-model'
import {
  frameBounds,
  hasMask,
  selectionTransform,
  uniformScale,
  type AiEditDocument,
  type AiSelection,
} from './image-ai-editor-model'

/** How the prompt names each picture it travels with, e.g. `"cat.png"` or `the first image`. */
export interface AiEditPromptImages {
  original: string
  guide?: string
  mask?: string
}

export interface AiEditPromptInput {
  document: AiEditDocument
  width: number
  height: number
  /** The user's overall instruction. */
  instruction: string
  images: AiEditPromptImages
  /** Extra fact about the source, e.g. where its SVG file lives. */
  sourceNote?: string
}

/** One thing the request asks for. Its text stands on its own, so a change can be dropped without rewriting the rest. */
export interface AiEditChange {
  kind: ImageEditChangeKind
  /** The target's name as typed; empty for an unnamed target and for image-wide changes. */
  name: string
  /** The target's number, the one drawn on the guide. Absent for image-wide changes. */
  number?: number
  text: string
  /** What the pictures still show of this change once it is dropped from the request, for the model to ignore. */
  leftover?: string
}

export interface AiEditRequest {
  /** Which picture to edit, the pictures that travel with it and how to read positions. */
  intro: string
  changes: AiEditChange[]
}

const px = (value: number) => String(Math.round(value))
const fraction = (value: number) => (Math.round(value * 1000) / 1000).toFixed(3)

/** `[left, top, right, bottom]` in pixels, then the same box as fractions of the image size. */
export function describeBox(box: BoxRect, width: number, height: number): string {
  const right = box.x + box.width
  const bottom = box.y + box.height
  return `[${px(box.x)}, ${px(box.y)}, ${px(right)}, ${px(bottom)}] (${fraction(box.x / width)}, ${fraction(box.y / height)}, ${fraction(right / width)}, ${fraction(bottom / height)})`
}

function percent(scale: number): string {
  return `${Math.round(scale * 100)}%`
}

const REFERENCE_LINE = 'This is the thing the request refers to.'

/** How a request names the target numbered `number` on the guide, in the instruction and in the agent's message. */
export const targetName = (number: number) => `target ${number}`
/** How a request names the brushed area. */
export const MASK_NAME = 'the masked area'

function selectionLines(selection: AiSelection, width: number, height: number): string[] {
  switch (selection.action) {
    case 'delete': return ['Remove it and fill the area so it matches the surroundings.']
    case 'extract': return ['Extract it as a separate image on a transparent background, cropped to the target, leaving the original as it is.']
    case 'color': return [selection.color ? `Change its colour to ${selection.color.toUpperCase()}.` : REFERENCE_LINE]
    case 'describe': {
      const note = selection.note.trim()
      return [note ? `Change: ${note}` : REFERENCE_LINE]
    }
    case 'transform': return transformLines(selection, width, height)
  }
}

function transformLines(selection: AiSelection, width: number, height: number): string[] {
  const transform = selectionTransform(selection)
  if (!transform) return [REFERENCE_LINE]
  const lines: string[] = []
  if (transform.moved) {
    const parts: string[] = []
    if (Math.abs(transform.dx) >= 1) parts.push(`${px(Math.abs(transform.dx))} px ${transform.dx > 0 ? 'right' : 'left'}`)
    if (Math.abs(transform.dy) >= 1) parts.push(`${px(Math.abs(transform.dy))} px ${transform.dy > 0 ? 'down' : 'up'}`)
    const center = boxCenter(selection.target)
    lines.push(`Move it ${parts.join(' and ')}, so its centre lands at (${px(center.x)}, ${px(center.y)}).`)
  }
  if (transform.resized) {
    const uniform = uniformScale(transform)
    lines.push(
      uniform !== null
        ? `Resize it to ${percent(uniform)} of its current size.`
        : `Resize it to ${percent(transform.scaleX)} of its current width and ${percent(transform.scaleY)} of its current height.`,
    )
  }
  if (transform.rotated) {
    lines.push(`Rotate it ${Math.round(Math.abs(transform.rotation))}° ${transform.rotation > 0 ? 'clockwise' : 'counterclockwise'}.`)
  }
  lines.push(`After that it should occupy ${describeBox(frameBounds(selection.target), width, height)}.`)
  lines.push('Fill the area it leaves behind so it matches the surroundings, and blend it into its new place.')
  return lines
}

/** True when a corner of the box stayed where it was: the centre moved only because a corner was dragged. */
function keepsCorner(source: BoxRect, target: BoxRect): boolean {
  const near = (a: number, b: number) => Math.abs(a - b) < 1
  return (near(source.x, target.x) || near(source.x + source.width, target.x + target.width))
    && (near(source.y, target.y) || near(source.y + source.height, target.y + target.height))
}

/** The one word for what happens to a target: its task, with a transform named by what it changes. */
function selectionKind(selection: AiSelection): ImageEditChangeKind {
  switch (selection.action) {
    case 'delete': return 'remove'
    case 'extract': return 'extract'
    case 'color': return selection.color ? 'recolor' : 'target'
    case 'describe': return selection.note.trim() ? 'describe' : 'target'
    case 'transform': {
      const transform = selectionTransform(selection)
      if (!transform) return 'target'
      const cornerResize = transform.resized && !transform.rotated && keepsCorner(selection.source, selection.target)
      const kinds: ImageEditChangeKind[] = []
      if (transform.moved && !cornerResize) kinds.push('move')
      if (transform.resized) kinds.push('resize')
      if (transform.rotated) kinds.push('rotate')
      return kinds.length === 1 ? kinds[0]! : 'transform'
    }
  }
}

/**
 * English edit request for an image model or the agent driving one, as an
 * intro and one entry per change. Positions are given in pixels and as
 * fractions, so they survive a downscaled copy.
 */
export function buildAiEditRequest({ document, width, height, instruction, images, sourceNote }: AiEditPromptInput): AiEditRequest {
  const intro: string[] = [
    `Edit ${images.original} (${width}×${height} px). Change only what is described below and keep everything else exactly as it is.`,
  ]
  if (sourceNote) intro.push(sourceNote)
  if (images.guide) {
    const legend = document.selections.length
      ? ' A solid numbered box is where a target is now, and a dashed box with the same number followed by ′ is where it should end up.'
      : ''
    intro.push(
      '',
      'Pictures:',
      `- ${images.original}: the image to edit.`,
      `- ${images.guide}: the same image with my markup drawn on it, only for locating things.${legend} Never copy the markup into the result.`,
    )
  }
  if (document.selections.length) {
    intro.push(
      '',
      'Boxes are [left, top, right, bottom] in pixels of the original, measured from its top-left corner; the values in parentheses are the same box as fractions of the image width and height.',
    )
  }

  const changes: AiEditChange[] = document.selections.map((selection, index) => {
    const name = selection.name.trim()
    const number = index + 1
    return {
      kind: selectionKind(selection),
      name,
      number,
      text: [
        `Target ${number}: ${name ? JSON.stringify(name) : 'the object'} at ${describeBox(selection.source, width, height)}`,
        ...selectionLines(selection, width, height).map((line) => `- ${line}`),
      ].join('\n'),
      leftover: images.guide ? `box ${number} in ${images.guide}` : undefined,
    }
  })
  if (hasMask(document) && images.mask) {
    const tint = images.guide ? ` It is tinted red in ${images.guide}.` : ''
    const scope = document.selections.length
      ? 'Changes may also touch the masked area; apply the request there.'
      : 'Apply the request only inside the masked area.'
    changes.push({
      kind: 'mask',
      name: '',
      text: `Mask: ${images.mask} is the same size as the original. White is the area to change; black must stay untouched.${tint} ${scope}`,
      leftover: images.guide ? `${images.mask} and the red tint in ${images.guide}` : images.mask,
    })
  }
  if (document.removeBackground) {
    changes.push({ kind: 'removeBackground', name: '', text: 'Remove the background and return the result on a transparent background.' })
  }
  const text = instruction.trim()
  if (text) changes.push({ kind: 'instruction', name: '', text: `Instruction: ${text}` })
  return { intro: intro.join('\n'), changes }
}

/** The whole request as one text. */
export function buildAiEditPrompt(input: AiEditPromptInput): string {
  const { intro, changes } = buildAiEditRequest(input)
  return [intro, ...changes.map((change) => change.text)].join('\n\n')
}
