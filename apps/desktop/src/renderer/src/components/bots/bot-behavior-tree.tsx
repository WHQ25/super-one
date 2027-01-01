import { useRef, useState } from 'react'
import { Zap } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@superone/ui/components/ui/tooltip'
import { cn } from '@superone/ui/lib/utils'
import type { BotBehaviorItemView, BotPipelineEventType, BotPipelineNode, BotPipelineStep } from '@superone/shared/bot-program'
import {
  BOT_BEHAVIOR_EVENT_BY_TYPE,
  BOT_PIPELINE_EVENT_TYPES,
  isPipelineParallel,
  normalizePipelineNode,
} from '@superone/shared/bot-program'
import { behaviorStatusDotClass } from './BehaviorDryRunTrace'

export const P = 'settings.bots.behaviors'
export const EVENTS: readonly BotPipelineEventType[] = BOT_PIPELINE_EVENT_TYPES
export const NODE_HEIGHT = 76
const NODE_WIDTH = 216
const ROW_GAP = 10
const ROW_STEP = NODE_HEIGHT + ROW_GAP
const COL_GAP = 32
const TRUNK_OFFSET = 13
export const INSPECTOR_ASIDE_CLASS =
  'absolute inset-0 z-10 flex w-full flex-col overflow-hidden bg-background @4xl:inset-y-2 @4xl:left-auto @4xl:right-2 @4xl:w-[680px] @4xl:max-w-[calc(65%-1rem)] @4xl:rounded-xl @4xl:border @4xl:border-border/70 @4xl:bg-background/95 @4xl:shadow-lg @4xl:backdrop-blur-md'

export const EVENT_PAYLOADS: Record<BotPipelineEventType, string> = Object.fromEntries(
  BOT_PIPELINE_EVENT_TYPES.map((eventType) => [eventType, BOT_BEHAVIOR_EVENT_BY_TYPE[eventType].payloadSignature]),
) as Record<BotPipelineEventType, string>

export function behaviorDisplayName(entry: { id: string; name?: string }): string {
  return entry.name?.trim() || entry.id
}

interface PlacedNode {
  node: BotPipelineNode
  col: number
  row: number
}

interface PlacedEdgeGroup {
  parentId: string
  parentCol: number
  parentRow: number
  children: Array<{ id: string; row: number }>
}

interface SubtreeLayout {
  rootRow: number
  nodes: PlacedNode[]
  edges: PlacedEdgeGroup[]
  minRowByCol: Map<number, number>
  maxRowByCol: Map<number, number>
  channelMinByCol: Map<number, number>
  channelMaxByCol: Map<number, number>
}

export interface BehaviorTreeLayoutNode extends PlacedNode {
  x: number
  y: number
  width: number
}

export interface BehaviorTreeLayoutEdge {
  parentId: string
  parentRight: number
  parentCenterY: number
  trunkX: number
  children: Array<{ id: string; left: number; centerY: number }>
}

export interface BehaviorTreeLayout {
  nodes: BehaviorTreeLayoutNode[]
  edges: BehaviorTreeLayoutEdge[]
  eventWidth: number
  eventCenterY: number
  width: number
  height: number
  rowCount: number
}

function mergeRange(minMap: Map<number, number>, maxMap: Map<number, number>, key: number, minVal: number, maxVal: number) {
  const prevMin = minMap.get(key)
  minMap.set(key, prevMin === undefined ? minVal : Math.min(prevMin, minVal))
  const prevMax = maxMap.get(key)
  maxMap.set(key, prevMax === undefined ? maxVal : Math.max(prevMax, maxVal))
}

interface TreeItem {
  node: BotPipelineNode
  children: TreeItem[]
}

function stepsToTree(steps: BotPipelineStep[]): TreeItem[] {
  if (steps.length === 0) return []
  const [head, ...rest] = steps
  if (isPipelineParallel(head!)) {
    return head.parallel.flatMap((branch) => stepsToTree(branch))
  }
  return [{ node: normalizePipelineNode(head!), children: stepsToTree(rest) }]
}

function buildSubtree(id: string, node: BotPipelineNode | null, children: TreeItem[], col: number): SubtreeLayout {
  const nodes: PlacedNode[] = []
  const edges: PlacedEdgeGroup[] = []
  const minRowByCol = new Map<number, number>()
  const maxRowByCol = new Map<number, number>()
  const channelMinByCol = new Map<number, number>()
  const channelMaxByCol = new Map<number, number>()

  const childPlaced: Array<{ node: BotPipelineNode; rootRow: number }> = []
  let prevChildRow = -1

  for (const child of children) {
    const sub = buildSubtree(child.node.id, child.node, child.children, col + 1)
    let shift = 0
    if (prevChildRow >= 0) {
      shift = Math.max(shift, prevChildRow + 1 - sub.rootRow)
    }
    for (const [c, subMin] of sub.minRowByCol.entries()) {
      const mergedMax = maxRowByCol.get(c)
      if (mergedMax !== undefined) shift = Math.max(shift, mergedMax + 1 - subMin)
    }
    for (const [ch, subMin] of sub.channelMinByCol.entries()) {
      const mergedMax = channelMaxByCol.get(ch)
      if (mergedMax !== undefined) shift = Math.max(shift, mergedMax + 1 - subMin)
    }
    for (const placed of sub.nodes) {
      const row = placed.row + shift
      nodes.push({ node: placed.node, col: placed.col, row })
      mergeRange(minRowByCol, maxRowByCol, placed.col, row, row)
    }
    for (const edge of sub.edges) {
      edges.push({
        ...edge,
        parentRow: edge.parentRow + shift,
        children: edge.children.map((item) => ({ ...item, row: item.row + shift })),
      })
    }
    for (const [ch, subMin] of sub.channelMinByCol.entries()) {
      mergeRange(channelMinByCol, channelMaxByCol, ch, subMin + shift, sub.channelMaxByCol.get(ch)! + shift)
    }
    const placedRow = sub.rootRow + shift
    childPlaced.push({ node: child.node, rootRow: placedRow })
    prevChildRow = placedRow
  }

  const rootRow = childPlaced.length > 0 ? childPlaced[0]!.rootRow : 0
  if (node) {
    nodes.push({ node, col, row: rootRow })
    mergeRange(minRowByCol, maxRowByCol, col, rootRow, rootRow)
  }
  if (childPlaced.length > 0) {
    const lastChildRow = childPlaced[childPlaced.length - 1]!.rootRow
    mergeRange(channelMinByCol, channelMaxByCol, col, rootRow, lastChildRow)
    edges.push({
      parentId: id,
      parentCol: col,
      parentRow: rootRow,
      children: childPlaced.map((item) => ({
        id: item.node.id,
        row: item.rootRow,
      })),
    })
  }

  return { rootRow, nodes, edges, minRowByCol, maxRowByCol, channelMinByCol, channelMaxByCol }
}

export function layoutBehaviorTree(eventType: BotPipelineEventType, steps: BotPipelineStep[]): BehaviorTreeLayout {
  const eventWidth = NODE_WIDTH
  const roots = stepsToTree(steps)
  if (roots.length === 0) {
    return { nodes: [], edges: [], eventWidth, eventCenterY: NODE_HEIGHT / 2, width: eventWidth, height: NODE_HEIGHT, rowCount: 1 }
  }

  const tree = buildSubtree(`__event:${eventType}`, null, roots, 0)
  let maxCol = 0
  let maxRow = 0
  for (const placed of tree.nodes) {
    if (placed.col > maxCol) maxCol = placed.col
    if (placed.row > maxRow) maxRow = placed.row
  }

  const colX = new Map<number, number>()
  let cursorX = 0
  for (let c = 0; c <= maxCol; c += 1) {
    colX.set(c, cursorX)
    cursorX += NODE_WIDTH + COL_GAP
  }

  const nodes: BehaviorTreeLayoutNode[] = tree.nodes.map((placed) => ({
    ...placed,
    x: colX.get(placed.col)!,
    y: placed.row * ROW_STEP,
    width: NODE_WIDTH,
  }))

  const edges: BehaviorTreeLayoutEdge[] = tree.edges.map((group) => {
    const parentRight = colX.get(group.parentCol)! + NODE_WIDTH
    return {
      parentId: group.parentId,
      parentRight,
      parentCenterY: group.parentRow * ROW_STEP + NODE_HEIGHT / 2,
      trunkX: parentRight + TRUNK_OFFSET,
      children: group.children.map((child) => ({
        id: child.id,
        left: colX.get(group.parentCol + 1)!,
        centerY: child.row * ROW_STEP + NODE_HEIGHT / 2,
      })),
    }
  })

  const rowCount = maxRow + 1
  return {
    nodes,
    edges,
    eventWidth,
    eventCenterY: tree.rootRow * ROW_STEP + NODE_HEIGHT / 2,
    width: cursorX - COL_GAP,
    height: rowCount * ROW_STEP - ROW_GAP,
    rowCount,
  }
}

function edgeStrokeClass(status?: { enabled: boolean; failed: boolean }): string {
  if (status && !status.enabled) return 'stroke-border/60'
  if (status?.failed) return 'stroke-destructive/30'
  return 'stroke-border/55'
}

function edgeFlowClass(status?: { enabled: boolean; failed: boolean }): string | null {
  if (status && !status.enabled) return null
  return status?.failed ? 'behavior-edge-flow behavior-edge-flow--failed' : 'behavior-edge-flow'
}

function ChevronArrow({ x, y, failed, disabled }: { x: number; y: number; failed?: boolean; disabled?: boolean }) {
  return (
    <path
      d={`M ${x - 4.5} ${y - 3.2} L ${x} ${y} L ${x - 4.5} ${y + 3.2}`}
      fill="none"
      strokeWidth={1.4}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={cn(
        disabled ? 'stroke-border/60' : failed ? 'stroke-destructive/75' : 'stroke-foreground/45',
      )}
    />
  )
}

function EdgeLine({
  d,
  status,
}: {
  d: string
  status?: { enabled: boolean; failed: boolean }
}) {
  const flowClass = edgeFlowClass(status)
  return (
    <>
      <path d={d} fill="none" strokeWidth={1.4} strokeLinecap="round" strokeLinejoin="round" className={edgeStrokeClass(status)} />
      {flowClass && <path d={d} fill="none" strokeWidth={1.6} strokeLinejoin="round" className={flowClass} />}
    </>
  )
}

export function TreeConnectorsSvg({
  layout,
  metaById,
  eventType,
  dimmed,
}: {
  layout: BehaviorTreeLayout
  metaById: Map<string, BotBehaviorItemView>
  eventType: BotPipelineEventType
  dimmed?: boolean
}) {
  const statusOf = (id: string) => {
    const item = metaById.get(`${eventType}:${id}`)
    return item ? { enabled: item.enabled, failed: item.lastStatus === 'failed' } : undefined
  }
  return (
    <svg
      aria-hidden="true"
      width={layout.width}
      height={layout.height}
      className={cn('pointer-events-none absolute inset-0 overflow-visible transition-opacity', dimmed && 'opacity-40')}
    >
      {layout.edges.map((group) => {
        if (group.children.length === 0) return null
        const py = group.parentCenterY
        const tx = group.trunkX
        const firstChild = group.children[0]!
        const lowerChildren = group.children.slice(1)
        const firstStatus = statusOf(firstChild.id)
        const hasStraightFirst = firstChild.centerY === py
        const lastLower = lowerChildren[lowerChildren.length - 1]
        const trunkRadius = lastLower ? Math.min(6, Math.max(0, (lastLower.centerY - py) / 2)) : 0
        const trunkStatus = lowerChildren.length > 0 && lowerChildren.every((c) => statusOf(c.id)?.enabled === false)
          ? { enabled: false, failed: false }
          : undefined
        return (
          <g key={group.parentId}>
            {hasStraightFirst && (
              <g>
                <EdgeLine d={`M ${group.parentRight} ${py} L ${firstChild.left - 1} ${py}`} status={firstStatus} />
                <ChevronArrow x={firstChild.left - 0.5} y={py} failed={firstStatus?.failed} disabled={firstStatus ? !firstStatus.enabled : false} />
              </g>
            )}
            {lastLower && (
              <EdgeLine
                d={
                  hasStraightFirst
                    ? `M ${tx} ${py} L ${tx} ${lastLower.centerY - trunkRadius}`
                    : `M ${group.parentRight} ${py} L ${tx - trunkRadius} ${py} Q ${tx} ${py} ${tx} ${py + trunkRadius} L ${tx} ${lastLower.centerY - trunkRadius}`
                }
                status={trunkStatus}
              />
            )}
            {lowerChildren.map((child) => {
              const dy = child.centerY - py
              const r = Math.min(6, Math.max(0, dy / 2))
              const status = statusOf(child.id)
              const d = `M ${tx} ${child.centerY - r} Q ${tx} ${child.centerY} ${tx + r} ${child.centerY} L ${child.left - 1} ${child.centerY}`
              return (
                <g key={child.id}>
                  <EdgeLine d={d} status={status} />
                  <ChevronArrow x={child.left - 0.5} y={child.centerY} failed={status?.failed} disabled={status ? !status.enabled : false} />
                </g>
              )
            })}
          </g>
        )
      })}
    </svg>
  )
}

export function EventNodeCard({
  eventType,
  description,
  selected,
  dimmed,
  style,
  onSelect,
}: {
  eventType: BotPipelineEventType
  description: string
  selected: boolean
  dimmed?: boolean
  style?: { left: number; top: number; width: number }
  onSelect: () => void
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          data-event-node={eventType}
          aria-pressed={selected}
          style={style ?? { width: NODE_WIDTH }}
          onClick={(event) => {
            event.stopPropagation()
            onSelect()
          }}
          className={cn(
            'flex h-[76px] shrink-0 cursor-pointer flex-col justify-center gap-1.5 rounded-xl border bg-card px-3.5 text-left shadow-xs transition-all',
            style && 'absolute',
            selected
              ? 'border-primary ring-2 ring-primary/25'
              : 'border-border hover:border-foreground/35',
            dimmed && 'opacity-45 hover:opacity-80',
          )}
        >
          <div className="flex min-w-0 items-center gap-2">
            <Zap className="size-4 shrink-0 text-amber-500" />
            <span className="truncate font-mono text-xs font-semibold leading-none text-foreground">{eventType}</span>
          </div>
          <p className="line-clamp-2 pl-6 text-[11px] leading-[1.35] text-muted-foreground">{description}</p>
        </button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={6} className="max-w-xs space-y-1 text-left text-wrap">
        <p className="font-mono text-xs font-semibold">{eventType}</p>
        <p className="text-[11px] leading-relaxed opacity-90">{description}</p>
      </TooltipContent>
    </Tooltip>
  )
}

export function BehaviorNodeCard({
  item,
  selected,
  dimmed,
  constrained,
  style,
  onSelect,
}: {
  item: BotBehaviorItemView
  selected: boolean
  dimmed?: boolean
  constrained?: boolean
  style: { left: number; top: number; width: number }
  onSelect: () => void
}) {
  const title = behaviorDisplayName(item)
  const summary = item.description || item.file
  const isPinned = Boolean(item.selector && /^\d+\.\d+\.\d+$/.test(item.selector))
  const metaTag = item.sourceKind === 'fork'
    ? 'fork'
    : item.sourceKind === 'local'
      ? 'local'
      : isPinned && item.version
        ? `=${item.version}`
        : item.version
          ? `v${item.version}`
          : null
  const titleRef = useRef<HTMLSpanElement>(null)
  const descRef = useRef<HTMLParagraphElement>(null)
  const [truncated, setTruncated] = useState(false)
  const [open, setOpen] = useState(false)

  const checkTruncated = () => {
    const titleEl = titleRef.current
    const descEl = descRef.current
    const titleOverflow = titleEl ? titleEl.scrollWidth > titleEl.clientWidth + 1 : false
    const descOverflow = descEl
      ? descEl.scrollHeight > descEl.clientHeight + 1 || descEl.scrollWidth > descEl.clientWidth + 1
      : false
    const next = titleOverflow || descOverflow
    setTruncated(next)
    return next
  }

  return (
    <Tooltip
      open={open && truncated}
      onOpenChange={(nextOpen) => {
        if (nextOpen) {
          setOpen(checkTruncated())
          return
        }
        setOpen(false)
      }}
    >
      <TooltipTrigger asChild>
        <button
          type="button"
          data-behavior-node={item.id}
          {...(dimmed ? { 'data-behavior-dimmed': '' } : {})}
          aria-pressed={selected}
          style={style}
          onPointerEnter={checkTruncated}
          onFocus={checkTruncated}
          onClick={(event) => {
            event.stopPropagation()
            onSelect()
          }}
          className={cn(
            'group absolute flex h-[76px] cursor-pointer flex-col justify-center gap-1.5 rounded-xl border border-solid bg-background px-3.5 text-left shadow-xs transition-all',
            selected
              ? 'border-primary ring-2 ring-primary/25'
              : item.lastStatus === 'failed'
                ? 'border-destructive/70 hover:border-destructive'
                : 'border-border/80 hover:border-foreground/35',
            dimmed ? 'opacity-30 hover:opacity-75' : !item.enabled && 'opacity-55',
          )}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-1.5">
              <span className={cn('size-2 shrink-0 rounded-full', behaviorStatusDotClass(item.lastStatus, item.enabled))} />
              <span ref={titleRef} className="truncate text-xs font-semibold leading-none text-foreground">{title}</span>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {metaTag && (
                <span
                  className="rounded bg-muted px-1 py-0.5 font-mono text-[9px] leading-none text-muted-foreground"
                  data-behavior-node-meta=""
                >
                  {metaTag}
                </span>
              )}
              {constrained && (
                <span
                  className="size-1.5 shrink-0 rounded-full bg-amber-500"
                  data-behavior-node-constrained=""
                />
              )}
              {item.lastDurationMs !== undefined && (
                <span className="shrink-0 font-mono text-[10px] leading-none text-muted-foreground">{item.lastDurationMs}ms</span>
              )}
            </div>
          </div>
          <p ref={descRef} className="line-clamp-2 pl-3.5 text-[11px] leading-[1.35] text-muted-foreground">
            {summary}
          </p>
        </button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={6} className="max-w-xs space-y-1 text-left text-wrap">
        <p className="text-xs font-semibold">{title}</p>
        <p className="text-[11px] leading-relaxed opacity-90">{summary}</p>
      </TooltipContent>
    </Tooltip>
  )
}

export function setNodeEnabled(
  steps: BotPipelineStep[],
  targetId: string,
  enabled: boolean,
): BotPipelineStep[] {
  return steps.map((step) => {
    if (isPipelineParallel(step)) {
      return { parallel: step.parallel.map((branch) => setNodeEnabled(branch, targetId, enabled)) }
    }
    const node = normalizePipelineNode(step)
    if (node.id !== targetId) return step
    return enabled ? node.id : { id: node.id, enabled: false }
  })
}

function versionStatusDotClass(status: 'deployed' | 'draft' | 'undeployed'): string {
  if (status === 'deployed') return 'bg-emerald-500'
  if (status === 'draft') return 'bg-amber-500'
  return 'bg-destructive'
}

export function VersionStatusDot({
  status,
  label,
  dataAttr,
}: {
  status: 'deployed' | 'draft' | 'undeployed'
  label: string
  dataAttr?: string
}) {
  return (
    <span
      title={label}
      data-behavior-status-dot={status}
      {...(dataAttr ? { [dataAttr]: '' } : {})}
      className={cn('size-1.5 shrink-0 rounded-full', versionStatusDotClass(status))}
    />
  )
}

