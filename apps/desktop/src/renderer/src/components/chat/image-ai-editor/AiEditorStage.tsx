import { useId, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Trash2 } from 'lucide-react'
import { cn } from '@superone/ui/lib/utils'
import { boxCenter } from '../image-editor/image-editor-model'
import {
  AI_MARK_COLOR,
  createSelection,
  moveTarget,
  resizeTarget,
  rotateTarget,
  selectionTransform,
  setSelectionAction,
  strokePath,
  updateSelection,
  type AiCornerHandle,
  type AiEditDocument,
  type AiEditorTool,
  type AiFrame,
  type AiMaskStroke,
  type AiSelection,
  type BoxRect,
  type Point,
} from './image-ai-editor-model'

/** Where the picture sits inside the stage, in CSS pixels. */
export interface AiStageLayout {
  scale: number
  left: number
  top: number
  width: number
  height: number
}

/** A gesture on a target's box; it only takes effect once the pointer has travelled, so a click keeps the target's task. */
type BoxGesture =
  | { kind: 'move'; id: string; start: Point; base: AiEditDocument; started: boolean }
  | { kind: 'resize'; id: string; handle: AiCornerHandle; start: Point; base: AiEditDocument; started: boolean }
  | { kind: 'rotate'; id: string; start: Point; rotation: number; base: AiEditDocument; started: boolean }

type Gesture =
  | { kind: 'draw'; start: Point }
  | BoxGesture
  | { kind: 'paint'; stroke: AiMaskStroke; base: AiEditDocument }

/** CSS pixels the pointer travels before a press on a box becomes a drag. */
const DRAG_THRESHOLD = 3

export interface AiEditorStageProps {
  src: string
  alt: string
  width: number
  height: number
  document: AiEditDocument
  selectedId: string | null
  /** The target whose menu is open: only it can be dragged, resized or rotated. */
  editingId: string | null
  tool: AiEditorTool
  /** Brush diameter in image pixels. */
  brushSize: number
  /** Room kept clear around the picture for the bars, in CSS pixels. */
  inset: { top: number; bottom: number; side: number }
  onSelect: (id: string | null) => void
  /** Live state while a gesture runs; not yet part of the history. */
  onDraft: (document: AiEditDocument) => void
  /** The gesture ended: `document` is its result, or null when it changed nothing. */
  onCommit: (document: AiEditDocument | null) => void
  onLayout: (layout: AiStageLayout) => void
  /** Floating UI positioned by the parent in stage coordinates. */
  children?: ReactNode
}

const HANDLES: AiCornerHandle[] = ['nw', 'ne', 'se', 'sw']
const HANDLE_CURSOR: Record<AiCornerHandle, string> = { nw: 'nwse-resize', se: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize' }
const MASK_TINT = '#ef4444'

/** Rough text width at 12px: wide for CJK, narrow otherwise. */
function labelUnits(label: string): number {
  let units = 0
  for (const char of label) units += char.codePointAt(0)! > 0x2e7f ? 12 : 6.8
  return units
}

/** How far a rounded corner's arc midpoint sits in from the box's corner, along each side. */
const ARC_INSET = 1 - Math.SQRT1_2

const LABEL_FONT = '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif'
const DELETE_CHIP_HEIGHT = 22
const DELETE_CHIP_GAP = 6

/** Where a removed target's chip sits, under its box (inside it at the picture's bottom edge), in image pixels. */
function deleteChipBox(selection: AiSelection, ui: number, imageHeight: number, label: string): BoxRect {
  const width = (labelUnits(label) + 34) * ui
  const height = DELETE_CHIP_HEIGHT * ui
  const { source } = selection
  const below = source.y + source.height + DELETE_CHIP_GAP * ui
  const y = below + height <= imageHeight ? below : source.y + source.height - height - DELETE_CHIP_GAP * ui
  return { x: source.x + source.width / 2 - width / 2, y, width, height }
}

/** The midpoints of a frame's four rounded corners, so a line drawn to them meets the outline. */
function cornerAnchors(frame: AiFrame, radius: number): Point[] {
  const center = boxCenter(frame)
  const cos = Math.cos(frame.rotation)
  const sin = Math.sin(frame.rotation)
  const dx = frame.width / 2 - radius * ARC_INSET
  const dy = frame.height / 2 - radius * ARC_INSET
  return [[-dx, -dy], [dx, -dy], [dx, dy], [-dx, dy]].map(([x, y]) => ({ x: center.x + x! * cos - y! * sin, y: center.y + x! * sin + y! * cos }))
}

const SHADOW = 'drop-shadow(0 0 1px rgba(0,0,0,0.6))'
/** Boxes stay a soft white so they don't compete with the picture; only the selected label takes the accent. */
const MARK_LINE = 'rgba(255,255,255,0.75)'

function SelectionShape({ selection, index, selected, editing, ui, interactive, imageHeight }: {
  selection: AiSelection
  index: number
  selected: boolean
  /** Its menu is open: the handles show. */
  editing: boolean
  /** Image pixels per CSS pixel: sizes multiplied by it stay constant on screen. */
  ui: number
  interactive: boolean
  imageHeight: number
}) {
  const { t } = useTranslation()
  const { source, target } = selection
  const transform = selectionTransform(selection)
  const center = boxCenter(target)
  const radius = Math.min(14 * ui, Math.min(target.width, target.height) / 4)
  const sourceRadius = Math.min(14 * ui, Math.min(source.width, source.height) / 4)
  const handle = 11 * ui
  const stem = 34 * ui
  const badge = 11 * ui
  const name = selection.name.trim()
  const label = name ? `${index + 1}  ${name}` : String(index + 1)
  const labelWidth = Math.max(badge * 2, (labelUnits(label) + 16) * ui)

  return (
    <g data-testid={`ai-selection-${index + 1}`}>
      {transform && (
        // Where the target was: an outline joined corner to corner to where it goes.
        <g pointerEvents="none" style={{ filter: SHADOW }}>
          <rect
            x={source.x} y={source.y} width={source.width} height={source.height} rx={sourceRadius}
            fill="none" stroke={MARK_LINE} strokeWidth={1.5} vectorEffect="non-scaling-stroke"
          />
          {cornerAnchors({ ...source, rotation: 0 }, sourceRadius).map((from, corner) => {
            const to = cornerAnchors(target, radius)[corner]!
            return (
              <line
                key={corner} x1={from.x} y1={from.y} x2={to.x} y2={to.y}
                stroke={MARK_LINE} strokeWidth={1.5} vectorEffect="non-scaling-stroke"
              />
            )
          })}
        </g>
      )}

      <g transform={`translate(${center.x} ${center.y}) rotate(${(target.rotation * 180) / Math.PI})`}>
        <rect
          data-role="target" data-id={selection.id}
          x={-target.width / 2} y={-target.height / 2} width={target.width} height={target.height} rx={radius}
          // An adjusted target is tinted, so it reads apart from the outline of where it was.
          fill={`rgba(255,255,255,${(transform ? 0.28 : 0.1) + (selected ? 0.08 : 0)})`}
          stroke={selected ? '#fff' : MARK_LINE} strokeWidth={selected ? 2 : 1.5}
          vectorEffect="non-scaling-stroke"
          pointerEvents={interactive ? 'all' : 'none'}
          style={{ cursor: interactive ? (editing ? 'move' : 'pointer') : undefined, filter: SHADOW }}
        />
        {editing && interactive && (
          <>
            <line
              x1={0} y1={-target.height / 2} x2={0} y2={-target.height / 2 - stem}
              stroke="#fff" strokeWidth={1.5} vectorEffect="non-scaling-stroke" pointerEvents="none"
            />
            <rect
              data-handle="rotate" data-id={selection.id} data-testid="ai-handle-rotate"
              x={-handle / 2} y={-target.height / 2 - stem - handle / 2} width={handle} height={handle} rx={handle / 3}
              fill="#fff" stroke="rgba(0,0,0,0.25)" strokeWidth={1} vectorEffect="non-scaling-stroke"
              style={{ cursor: 'grab' }}
            />
            {HANDLES.map((corner) => {
              const inset = Math.min(radius, 12 * ui)
              const x = (corner === 'nw' || corner === 'sw' ? -1 : 1) * (target.width / 2 - inset)
              const y = (corner === 'nw' || corner === 'ne' ? -1 : 1) * (target.height / 2 - inset)
              return (
                <rect
                  key={corner} data-handle={corner} data-id={selection.id} data-testid={`ai-handle-${corner}`}
                  x={x - handle / 2} y={y - handle / 2} width={handle} height={handle} rx={handle / 3}
                  fill="#fff" stroke="rgba(0,0,0,0.25)" strokeWidth={1} vectorEffect="non-scaling-stroke"
                  style={{ cursor: HANDLE_CURSOR[corner] }}
                />
              )
            })}
          </>
        )}
      </g>

      <g pointerEvents="none" transform={`translate(${source.x} ${Math.max(0, source.y - badge * 2 - 4 * ui)})`} style={{ filter: SHADOW }}>
        <rect width={labelWidth} height={badge * 2} rx={badge} fill={selected ? AI_MARK_COLOR : 'rgba(255,255,255,0.8)'} />
        <text
          x={name ? 8 * ui : labelWidth / 2} y={badge} fill={selected ? '#fff' : 'rgba(17,24,39,0.85)'} fontSize={12 * ui} fontWeight={600}
          textAnchor={name ? 'start' : 'middle'} dominantBaseline="central"
          style={{ fontFamily: LABEL_FONT }}
        >
          {label}
        </text>
      </g>
      {/* Picked, the removal shows as its summary instead. */}
      {selection.action === 'delete' && !selected && <DeleteChip selection={selection} ui={ui} imageHeight={imageHeight} label={t('chat.imageAiEditor.actionDelete')} />}
    </g>
  )
}

/** Marks a removed target apart from the others, under its box. */
function DeleteChip({ selection, ui, imageHeight, label }: { selection: AiSelection; ui: number; imageHeight: number; label: string }) {
  const box = deleteChipBox(selection, ui, imageHeight, label)
  const icon = 12 * ui
  return (
    <g pointerEvents="none" transform={`translate(${box.x} ${box.y})`} style={{ filter: SHADOW }} data-testid="ai-delete-chip">
      <rect width={box.width} height={box.height} rx={box.height / 2} fill="var(--destructive)" />
      <Trash2 x={9 * ui} y={(box.height - icon) / 2} width={icon} height={icon} color="#fff" strokeWidth={2.25} />
      <text
        x={25 * ui} y={box.height / 2} fill="#fff" fontSize={12 * ui} fontWeight={600} dominantBaseline="central"
        style={{ fontFamily: LABEL_FONT }}
      >
        {label}
      </text>
    </g>
  )
}

/** The picture with the markup over it. All geometry is in original-image pixels. */
export function AiEditorStage({
  src, alt, width, height, document: doc, selectedId, editingId, tool, brushSize, inset, onSelect, onDraft, onCommit, onLayout, children,
}: AiEditorStageProps) {
  const maskId = useId()
  const containerRef = useRef<HTMLDivElement>(null)
  const svgRef = useRef<SVGSVGElement>(null)
  const gestureRef = useRef<Gesture | null>(null)
  const resultRef = useRef<AiEditDocument | null>(null)
  const [layout, setLayout] = useState<AiStageLayout | null>(null)
  const [drawing, setDrawing] = useState<BoxRect | null>(null)
  const [cursor, setCursor] = useState<Point | null>(null)

  const onLayoutRef = useRef(onLayout)
  useLayoutEffect(() => { onLayoutRef.current = onLayout })
  useLayoutEffect(() => {
    const container = containerRef.current
    if (!container) return
    const measure = () => {
      const availableWidth = Math.max(40, container.clientWidth - inset.side * 2)
      const availableHeight = Math.max(40, container.clientHeight - inset.top - inset.bottom)
      const scale = Math.min(availableWidth / width, availableHeight / height)
      const next: AiStageLayout = {
        scale,
        width: width * scale,
        height: height * scale,
        left: inset.side + (availableWidth - width * scale) / 2,
        top: inset.top + (availableHeight - height * scale) / 2,
      }
      setLayout(next)
      onLayoutRef.current(next)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(container)
    return () => observer.disconnect()
  }, [width, height, inset.top, inset.bottom, inset.side])

  const ui = layout ? 1 / layout.scale : 1
  const painting = tool !== 'select'

  const toImage = (event: { clientX: number; clientY: number }): Point => {
    const rect = svgRef.current!.getBoundingClientRect()
    return { x: ((event.clientX - rect.left) / rect.width) * width, y: ((event.clientY - rect.top) / rect.height) * height }
  }

  const draft = (next: AiEditDocument) => {
    resultRef.current = next
    onDraft(next)
  }

  const handlePointerDown = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (event.button !== 0) return
    const point = toImage(event)
    const element = event.target as SVGElement
    const id = element.dataset.id
    const handle = element.dataset.handle
    const selection = id ? doc.selections.find((item) => item.id === id) : undefined
    resultRef.current = null
    if (painting) {
      const stroke: AiMaskStroke = { id: crypto.randomUUID(), points: [point], size: brushSize, erase: tool === 'eraser' }
      gestureRef.current = { kind: 'paint', stroke, base: doc }
      draft({ ...doc, strokes: [...doc.strokes, stroke] })
    } else if (selection && handle === 'rotate') {
      gestureRef.current = { kind: 'rotate', id: selection.id, start: point, rotation: selection.target.rotation, base: doc, started: false }
    } else if (selection && handle) {
      gestureRef.current = { kind: 'resize', id: selection.id, handle: handle as AiCornerHandle, start: point, base: doc, started: false }
    } else if (selection) {
      onSelect(selection.id)
      // Only the target whose menu is open moves; a drag makes moving it its task.
      gestureRef.current = selection.id === editingId ? { kind: 'move', id: selection.id, start: point, base: doc, started: false } : null
    } else {
      onSelect(null)
      gestureRef.current = { kind: 'draw', start: point }
    }
    if (gestureRef.current) event.currentTarget.setPointerCapture(event.pointerId)
  }

  const handlePointerMove = (event: ReactPointerEvent<SVGSVGElement>) => {
    const point = toImage(event)
    if (painting) setCursor(point)
    const gesture = gestureRef.current
    if (!gesture) return
    if (gesture.kind === 'move' || gesture.kind === 'resize' || gesture.kind === 'rotate') {
      if (!gesture.started && Math.hypot(point.x - gesture.start.x, point.y - gesture.start.y) < DRAG_THRESHOLD * ui) return
      gesture.started = true
    }
    const transformed = (base: AiEditDocument, id: string, change: (item: AiSelection) => AiSelection) =>
      updateSelection(base, id, (item) => change(setSelectionAction(item, 'transform')))
    switch (gesture.kind) {
      case 'draw':
        setDrawing(createSelection('draft', gesture.start, point, { width, height })?.source ?? null)
        break
      case 'move':
        draft(transformed(gesture.base, gesture.id, (item) => moveTarget(item, point.x - gesture.start.x, point.y - gesture.start.y)))
        break
      case 'resize':
        draft(transformed(gesture.base, gesture.id, (item) => resizeTarget(item, gesture.handle, point, !event.shiftKey)))
        break
      case 'rotate':
        draft(transformed(gesture.base, gesture.id, (item) => rotateTarget(item, gesture.start, point, gesture.rotation, event.shiftKey)))
        break
      case 'paint': {
        const last = gesture.stroke.points[gesture.stroke.points.length - 1]!
        if (Math.hypot(point.x - last.x, point.y - last.y) < 2 * ui) return
        gesture.stroke = { ...gesture.stroke, points: [...gesture.stroke.points, point] }
        draft({ ...gesture.base, strokes: [...gesture.base.strokes, gesture.stroke] })
        break
      }
    }
  }

  const finishGesture = (event: ReactPointerEvent<SVGSVGElement>) => {
    const gesture = gestureRef.current
    if (!gesture) return
    gestureRef.current = null
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
    if (gesture.kind === 'draw') {
      setDrawing(null)
      const selection = createSelection(crypto.randomUUID(), gesture.start, toImage(event), { width, height })
      if (!selection) return onCommit(null)
      onSelect(selection.id)
      return onCommit({ ...doc, selections: [...doc.selections, selection] })
    }
    // An eraser stroke over nothing leaves the mask as it was.
    const result = gesture.kind === 'paint' && gesture.stroke.erase && !gesture.base.strokes.length ? null : resultRef.current
    onCommit(result && result !== gesture.base ? result : null)
  }

  return (
    <div ref={containerRef} className="absolute inset-0 overflow-hidden" data-testid="ai-editor-stage">
      {layout && (
        <div
          className="image-checkerboard absolute overflow-visible rounded-sm shadow-lg"
          style={{ left: layout.left, top: layout.top, width: layout.width, height: layout.height }}
        >
          <img src={src} alt={alt} draggable={false} className="pointer-events-none absolute inset-0 size-full select-none" />
          <svg
            ref={svgRef}
            viewBox={`0 0 ${width} ${height}`}
            className={cn('absolute inset-0 size-full touch-none overflow-visible', painting ? 'cursor-none' : 'cursor-crosshair')}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={finishGesture}
            onPointerCancel={finishGesture}
            onPointerLeave={() => setCursor(null)}
            data-testid="ai-editor-canvas"
          >
            <defs>
              <mask id={maskId} maskUnits="userSpaceOnUse" x={0} y={0} width={width} height={height}>
                {doc.strokes.map((stroke) => (
                  <path
                    key={stroke.id} d={strokePath(stroke)} fill="none" stroke={stroke.erase ? '#000' : '#fff'}
                    strokeWidth={stroke.size} strokeLinecap="round" strokeLinejoin="round"
                  />
                ))}
              </mask>
            </defs>
            {/* Catches presses on the bare picture, including its transparent parts. */}
            <rect width={width} height={height} fill="transparent" />
            {doc.strokes.length > 0 && (
              <rect width={width} height={height} fill={MASK_TINT} opacity={0.45} mask={`url(#${maskId})`} pointerEvents="none" data-testid="ai-mask-tint" />
            )}
            {doc.selections.map((selection, index) => (
              <SelectionShape
                key={selection.id} selection={selection} index={index} ui={ui}
                selected={selection.id === selectedId} editing={selection.id === editingId} interactive={!painting} imageHeight={height}
              />
            ))}
            {drawing && (
              <rect
                x={drawing.x} y={drawing.y} width={drawing.width} height={drawing.height} rx={Math.min(14 * ui, Math.min(drawing.width, drawing.height) / 4)}
                fill="rgba(255,255,255,0.18)" stroke="#fff" strokeWidth={2} vectorEffect="non-scaling-stroke" pointerEvents="none"
              />
            )}
            {painting && cursor && (
              <circle
                cx={cursor.x} cy={cursor.y} r={brushSize / 2} fill={tool === 'brush' ? 'rgba(239,68,68,0.25)' : 'rgba(255,255,255,0.25)'}
                stroke="#fff" strokeWidth={1.5} vectorEffect="non-scaling-stroke" pointerEvents="none"
                style={{ filter: 'drop-shadow(0 0 1px rgba(0,0,0,0.6))' }}
              />
            )}
          </svg>
        </div>
      )}
      {layout && children}
    </div>
  )
}
