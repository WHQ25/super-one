import {
  boxCenter,
  normalizeAngle,
  normalizeBox,
  resizeRotatedBox,
  rotatePoint,
  type BoxRect,
  type EditorHistoryState,
  type Point,
} from '../image-editor/image-editor-model'

export type { BoxRect, Point }

export type AiEditorTool = 'select' | 'brush' | 'eraser'
export type AiCornerHandle = 'nw' | 'ne' | 'se' | 'sw'

/**
 * The one thing the user wants done with a target:
 * - `describe`: a change in the user's words (`note`)
 * - `transform`: move / resize / rotate it to `target`
 * - `color`: recolour it to `color`
 * - `delete`: remove it and fill the hole
 * - `extract`: cut it out as its own picture
 */
export type AiSelectionAction = 'describe' | 'transform' | 'color' | 'delete' | 'extract'

export type AiFrame = BoxRect & { rotation: number }

/** One marked target, in original-image pixels. */
export interface AiSelection {
  id: string
  name: string
  /** Where the target is in the picture. Fixed once drawn: it is what the model has to find. */
  source: BoxRect
  /** Where the user wants it: differs from `source` only for a transform. `rotation` is radians, clockwise. */
  target: AiFrame
  action: AiSelectionAction
  /** The describe task's text. */
  note: string
  /** `#RRGGBB` the color task asks for. */
  color?: string
}

export interface AiMaskStroke {
  id: string
  points: Point[]
  /** Brush diameter in image pixels. */
  size: number
  erase: boolean
}

export interface AiEditDocument {
  selections: AiSelection[]
  strokes: AiMaskStroke[]
  removeBackground: boolean
}

export type AiEditHistory = EditorHistoryState<AiEditDocument>

export const EMPTY_AI_DOCUMENT: AiEditDocument = { selections: [], strokes: [], removeBackground: false }

/** Colours that tell targets apart, on screen and in the exported guide. */
/** The one colour targets are drawn in on the editor's stage and panels. */
export const AI_MARK_COLOR = '#3b82f6'

export const AI_SELECTION_COLORS = ['#ef4444', '#3b82f6', '#22c55e', '#f59e0b', '#a855f7', '#ec4899', '#14b8a6', '#f97316'] as const

export function selectionColor(index: number): string {
  return AI_SELECTION_COLORS[index % AI_SELECTION_COLORS.length]!
}

/** Boxes smaller than this (image pixels) are treated as a stray click. */
export const MIN_SELECTION_SIZE = 6

export function createSelection(id: string, a: Point, b: Point, bounds: { width: number; height: number }): AiSelection | null {
  const clamp = (p: Point): Point => ({ x: Math.min(Math.max(p.x, 0), bounds.width), y: Math.min(Math.max(p.y, 0), bounds.height) })
  const start = clamp(a)
  const end = clamp(b)
  const source = normalizeBox(start.x, start.y, end.x, end.y)
  if (source.width < MIN_SELECTION_SIZE || source.height < MIN_SELECTION_SIZE) return null
  return { id, name: '', source, target: { ...source, rotation: 0 }, action: 'describe', note: '' }
}

export function selectionFromBox(id: string, name: string, box: BoxRect): AiSelection {
  return { id, name, source: box, target: { ...box, rotation: 0 }, action: 'describe', note: '' }
}

/** Give the target another task, dropping what the previous one had set. */
export function setSelectionAction(selection: AiSelection, action: AiSelectionAction): AiSelection {
  if (selection.action === action) return selection
  const target = action === 'transform' ? selection.target : { ...selection.source, rotation: 0 }
  return { ...selection, action, target, note: '', color: undefined }
}

export function moveTarget(selection: AiSelection, dx: number, dy: number): AiSelection {
  if (!dx && !dy) return selection
  return { ...selection, target: { ...selection.target, x: selection.target.x + dx, y: selection.target.y + dy } }
}

const OPPOSITE: Record<AiCornerHandle, { x: -1 | 1; y: -1 | 1 }> = {
  nw: { x: 1, y: 1 },
  ne: { x: -1, y: 1 },
  se: { x: -1, y: -1 },
  sw: { x: 1, y: -1 },
}

/**
 * Drag a corner of the target. The opposite corner stays put; `uniform` keeps
 * the proportions, which is what "make it bigger" usually means.
 */
export function resizeTarget(selection: AiSelection, handle: AiCornerHandle, point: Point, uniform: boolean): AiSelection {
  const { target } = selection
  const free = resizeRotatedBox(target, handle, point, MIN_SELECTION_SIZE, MIN_SELECTION_SIZE)
  if (!uniform) return { ...selection, target: { ...free, rotation: target.rotation } }
  const factor = Math.max(free.width / target.width, free.height / target.height)
  const width = target.width * factor
  const height = target.height * factor
  const center = boxCenter(target)
  const sign = OPPOSITE[handle]
  const anchor = rotatePoint({ x: center.x + (sign.x * target.width) / 2, y: center.y + (sign.y * target.height) / 2 }, center, target.rotation)
  // The resized box turns about its own centre, so walk back from the fixed corner.
  const offset = rotatePoint({ x: (sign.x * width) / 2, y: (sign.y * height) / 2 }, { x: 0, y: 0 }, target.rotation)
  const next = { x: anchor.x - offset.x, y: anchor.y - offset.y }
  return { ...selection, target: { x: next.x - width / 2, y: next.y - height / 2, width, height, rotation: target.rotation } }
}

const SNAP_STEP = Math.PI / 12

export function rotateTarget(selection: AiSelection, start: Point, point: Point, startRotation: number, snap: boolean): AiSelection {
  const center = boxCenter(selection.target)
  const delta = Math.atan2(point.y - center.y, point.x - center.x) - Math.atan2(start.y - center.y, start.x - center.x)
  let rotation = normalizeAngle(startRotation + delta)
  if (snap) rotation = normalizeAngle(Math.round(rotation / SNAP_STEP) * SNAP_STEP)
  return { ...selection, target: { ...selection.target, rotation } }
}

export function resetTarget(selection: AiSelection): AiSelection {
  return { ...selection, target: { ...selection.source, rotation: 0 } }
}

/** The four corners of a frame, clockwise from top-left, after its rotation. */
export function frameCorners(frame: AiFrame): [Point, Point, Point, Point] {
  const center = boxCenter(frame)
  const corner = (x: number, y: number) => rotatePoint({ x, y }, center, frame.rotation)
  return [
    corner(frame.x, frame.y),
    corner(frame.x + frame.width, frame.y),
    corner(frame.x + frame.width, frame.y + frame.height),
    corner(frame.x, frame.y + frame.height),
  ]
}

/** Axis-aligned box around a rotated frame. */
export function frameBounds(frame: AiFrame): BoxRect {
  const corners = frameCorners(frame)
  const xs = corners.map((p) => p.x)
  const ys = corners.map((p) => p.y)
  const x = Math.min(...xs)
  const y = Math.min(...ys)
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y }
}

export interface AiTransform {
  /** Centre displacement in image pixels; +x right, +y down. */
  dx: number
  dy: number
  scaleX: number
  scaleY: number
  /** Degrees, clockwise positive, in (-180, 180]. */
  rotation: number
  moved: boolean
  resized: boolean
  rotated: boolean
}

/** What separates the target from the source, or null for another task or a box that was never touched. */
export function selectionTransform(selection: AiSelection): AiTransform | null {
  if (selection.action !== 'transform') return null
  const { source, target } = selection
  const from = boxCenter(source)
  const to = boxCenter(target)
  const dx = to.x - from.x
  const dy = to.y - from.y
  const scaleX = target.width / source.width
  const scaleY = target.height / source.height
  const rotation = (normalizeAngle(target.rotation) * 180) / Math.PI
  const moved = Math.hypot(dx, dy) >= 1
  const resized = Math.abs(scaleX - 1) >= 0.01 || Math.abs(scaleY - 1) >= 0.01
  const rotated = Math.abs(rotation) >= 0.5
  if (!moved && !resized && !rotated) return null
  return { dx, dy, scaleX, scaleY, rotation, moved, resized, rotated }
}

/** Width and height factors this close together read as one uniform scale. */
export const UNIFORM_SCALE_TOLERANCE = 0.05

export function uniformScale(transform: AiTransform): number | null {
  return Math.abs(transform.scaleX - transform.scaleY) <= UNIFORM_SCALE_TOLERANCE ? (transform.scaleX + transform.scaleY) / 2 : null
}

export function updateSelection(document: AiEditDocument, id: string, change: (selection: AiSelection) => AiSelection): AiEditDocument {
  let changed = false
  const selections = document.selections.map((selection) => {
    if (selection.id !== id) return selection
    const next = change(selection)
    if (next !== selection) changed = true
    return next
  })
  return changed ? { ...document, selections } : document
}

export function removeSelection(document: AiEditDocument, id: string): AiEditDocument {
  const selections = document.selections.filter((selection) => selection.id !== id)
  return selections.length === document.selections.length ? document : { ...document, selections }
}

/** True when the mask has paint left: an erase stroke only counts after a paint stroke. */
export function hasMask(document: AiEditDocument): boolean {
  return document.strokes.some((stroke) => !stroke.erase)
}

export function isDocumentEmpty(document: AiEditDocument): boolean {
  return document.selections.length === 0 && !hasMask(document) && !document.removeBackground
}

/** SVG path data for a brush stroke; a single point becomes a dot. */
export function strokePath(stroke: Pick<AiMaskStroke, 'points'>): string {
  const [first, ...rest] = stroke.points
  if (!first) return ''
  const round = (value: number) => Math.round(value * 10) / 10
  if (!rest.length) return `M${round(first.x)} ${round(first.y)}h0.01`
  return `M${round(first.x)} ${round(first.y)}${rest.map((p) => `L${round(p.x)} ${round(p.y)}`).join('')}`
}
