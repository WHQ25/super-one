import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Maximize2, Minus, Plus } from 'lucide-react'
import { Button } from '@superone/ui/components/ui/button'
import { IconButton } from '@superone/ui/components/ui/icon-button'
import { TooltipProvider } from '@superone/ui/components/ui/tooltip'
import { cn } from '@superone/ui/lib/utils'
import { computeRadialGraphLayout, edgeControlArrows, type MeshGraphEdgeKind } from './mesh-graph-layout'
import { EdgeRoutePill, GraphNodeCard } from './MeshGraphNodeCard'
import type { MeshTreeNode, ReachableDeviceTree } from './mesh-tree-model'
import { MeshAddDeviceMenu, type MeshAddAction } from './MeshAddDeviceMenu'

const MIN_SCALE = 0.2
const MAX_SCALE = 1.8
const GALAXY_THRESHOLD = 12

type ControlFilterMode = 'all' | 'controlled' | 'controllers'

function filterTreeByControl(tree: ReachableDeviceTree, filter: ControlFilterMode): ReachableDeviceTree {
  if (filter === 'all') return tree
  const matches = (node: MeshTreeNode): boolean => {
    const arrows = edgeControlArrows(node)
    return filter === 'controlled' ? arrows.arrowTo : arrows.arrowFrom
  }
  const visitChildren = (children: MeshTreeNode[]): MeshTreeNode[] => {
    const out: MeshTreeNode[] = []
    for (const child of children) {
      const filteredGrandchildren = visitChildren(child.children)
      if (matches(child) || filteredGrandchildren.length > 0) {
        out.push({ ...child, children: filteredGrandchildren })
      }
    }
    return out
  }
  const nextRoot: MeshTreeNode = {
    ...tree.root,
    children: visitChildren(tree.root.children),
  }
  let count = 0
  const countNodes = (n: MeshTreeNode) => {
    for (const c of n.children) {
      count += 1
      countNodes(c)
    }
  }
  countNodes(nextRoot)
  return { ...tree, root: nextRoot, totalReachableCount: count }
}

function edgeStrokeClass(kind: MeshGraphEdgeKind, active: boolean): string {
  if (kind === 'mesh-online' || kind === 'passed-on') {
    return active ? 'stroke-primary' : 'stroke-primary/55'
  }
  if (kind === 'legacy-online') {
    return active ? 'stroke-warning' : 'stroke-warning/75'
  }
  return active ? 'stroke-muted-foreground/80' : 'stroke-muted-foreground/35'
}

function edgeMarkerId(kind: MeshGraphEdgeKind, active: boolean): string {
  if (kind === 'mesh-online' || kind === 'passed-on') {
    return active ? 'mesh-arrow-primary-active' : 'mesh-arrow-primary'
  }
  if (kind === 'legacy-online') {
    return active ? 'mesh-arrow-warning-active' : 'mesh-arrow-warning'
  }
  return active ? 'mesh-arrow-muted-active' : 'mesh-arrow-muted'
}

function edgeDash(kind: MeshGraphEdgeKind): string | undefined {
  if (kind === 'legacy-online') return '6 4'
  if (kind === 'mesh-offline' || kind === 'mesh-suspended' || kind === 'legacy-offline') return '4 4'
  return undefined
}

export function MeshRadialGraph(props: {
  tree: ReachableDeviceTree
  inMesh: boolean
  selectedId: string | null
  relayConnected: boolean
  lanActive: boolean
  busy: boolean
  onSelect: (id: string | null) => void
  canAdmit?: boolean
  onAddDevice?: (action: MeshAddAction) => void
}) {
  const { t } = useTranslation()
  const containerRef = useRef<HTMLDivElement>(null)
  const [viewport, setViewport] = useState({ width: 900, height: 640 })
  const [pan, setPan] = useState({ x: 0, y: 0 })
  const [scale, setScale] = useState(1)
  const [hoveredId, setHoveredId] = useState<string | null>(null)
  const [dragging, setDragging] = useState(false)
  const [controlFilter, setControlFilter] = useState<ControlFilterMode>('all')
  const dragOriginRef = useRef<{ pointerX: number; pointerY: number; panX: number; panY: number; moved: boolean } | null>(null)

  const filterCounts = useMemo(() => {
    let all = 0
    let controlled = 0
    let controllers = 0
    const walk = (n: MeshTreeNode) => {
      for (const c of n.children) {
        all += 1
        const arrows = edgeControlArrows(c)
        if (arrows.arrowTo) controlled += 1
        if (arrows.arrowFrom) controllers += 1
        walk(c)
      }
    }
    walk(props.tree.root)
    return { all, controlled, controllers }
  }, [props.tree.root])

  const filteredTree = useMemo(
    () => filterTreeByControl(props.tree, controlFilter),
    [props.tree, controlFilter],
  )

  const galaxyMode = filteredTree.totalReachableCount > GALAXY_THRESHOLD
  const layout = useMemo(
    () => computeRadialGraphLayout(filteredTree, 'radial'),
    [filteredTree],
  )

  const fitScale = useMemo(() => {
    const availW = Math.max(280, viewport.width - 64)
    const availH = Math.max(260, viewport.height - 120)
    const sx = availW / Math.max(1, layout.bounds.width)
    const sy = availH / Math.max(1, layout.bounds.height)
    return Math.max(MIN_SCALE, Math.min(1, sx, sy))
  }, [viewport.width, viewport.height, layout.bounds.width, layout.bounds.height])

  const fitPan = useMemo(() => {
    const cx = (layout.bounds.minX + layout.bounds.maxX) / 2
    const cy = (layout.bounds.minY + layout.bounds.maxY) / 2
    return { x: -cx * fitScale, y: -cy * fitScale }
  }, [layout.bounds.minX, layout.bounds.maxX, layout.bounds.minY, layout.bounds.maxY, fitScale])

  const resetView = useCallback(() => {
    setPan(fitPan)
    setScale(fitScale)
  }, [fitPan, fitScale])

  useEffect(() => {
    const el = containerRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const update = () => {
      const rect = el.getBoundingClientRect()
      if (rect.width > 0 && rect.height > 0) {
        setViewport({ width: rect.width, height: rect.height })
      }
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  // A new fit re-centres the view, adopted while rendering.
  const [fittedTo, setFittedTo] = useState<{ pan: typeof fitPan; scale: number } | null>(null)
  if (fittedTo?.pan !== fitPan || fittedTo.scale !== fitScale) {
    setFittedTo({ pan: fitPan, scale: fitScale })
    setPan(fitPan)
    setScale(fitScale)
  }

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) {
        return
      }
      if (e.key === '+' || e.key === '=') {
        e.preventDefault()
        setScale((prev) => Math.min(MAX_SCALE, Number((prev + 0.12).toFixed(2))))
      } else if (e.key === '-' || e.key === '_') {
        e.preventDefault()
        setScale((prev) => Math.max(MIN_SCALE, Number((prev - 0.12).toFixed(2))))
      } else if (e.key === '0' && !e.metaKey && !e.ctrlKey) {
        e.preventDefault()
        resetView()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [resetView])

  const focusId = hoveredId ?? props.selectedId
  const highlightState = useMemo(() => {
    if (!focusId) return null
    const found = layout.nodes.find((n) => n.node.id === focusId)
    if (!found) return null
    const ancestorIds = new Set<string>([focusId, ...found.ancestorIds])
    const nodeIds = new Set<string>(ancestorIds)
    for (const edge of layout.edges) {
      if (edge.fromId === focusId || edge.toId === focusId) {
        nodeIds.add(edge.fromId)
        nodeIds.add(edge.toId)
      }
    }
    return { nodeIds, ancestorIds }
  }, [focusId, layout.nodes, layout.edges])
  const highlightedIds = highlightState?.nodeIds ?? null

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    if ((e.target as HTMLElement).closest('[data-graph-node], button')) return
    e.currentTarget.setPointerCapture?.(e.pointerId)
    dragOriginRef.current = {
      pointerX: e.clientX,
      pointerY: e.clientY,
      panX: pan.x,
      panY: pan.y,
      moved: false,
    }
    setDragging(true)
  }

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const origin = dragOriginRef.current
    if (!origin) return
    const dx = e.clientX - origin.pointerX
    const dy = e.clientY - origin.pointerY
    if (Math.hypot(dx, dy) > 4) origin.moved = true
    setPan({ x: origin.panX + dx, y: origin.panY + dy })
  }

  const handlePointerUp = () => {
    const origin = dragOriginRef.current
    dragOriginRef.current = null
    setDragging(false)
    if (origin && !origin.moved && props.selectedId !== null) {
      props.onSelect(null)
    }
  }

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (!e.ctrlKey && !e.metaKey) return
    e.preventDefault()
    const delta = e.deltaY > 0 ? -0.08 : 0.08
    setScale((prev) => Math.max(MIN_SCALE, Math.min(MAX_SCALE, Number((prev + delta).toFixed(2)))))
  }

  const handleDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('button')) return
    const el = containerRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    const px = e.clientX - rect.left - rect.width / 2
    const py = e.clientY - rect.top - rect.height / 2
    const nextScale = Math.min(MAX_SCALE, Number(Math.max(scale + 0.35, 1.05).toFixed(2)))
    if (nextScale === scale) return
    const wx = (px - pan.x) / scale
    const wy = (py - pan.y) / scale
    setPan({ x: px - wx * nextScale, y: py - wy * nextScale })
    setScale(nextScale)
  }

  const svgSpan = Math.max(layout.bounds.width, layout.bounds.height, 900)
  const svgHalf = svgSpan / 2

  return (
    <TooltipProvider delayDuration={200}>
      <div
        ref={containerRef}
        data-mesh-radial-graph=""
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onWheel={handleWheel}
        onDoubleClick={handleDoubleClick}
        className={cn(
          '@container relative h-full w-full flex-1 overflow-hidden',
          dragging ? 'cursor-grabbing' : 'cursor-grab',
        )}
        style={{
          backgroundImage: 'radial-gradient(circle, color-mix(in oklab, var(--border) 75%, transparent) 1px, transparent 1px)',
          backgroundSize: '24px 24px',
        }}
      >
        <div
          className={cn(
            'absolute top-1/2 left-1/2',
            !dragging && 'transition-transform duration-200 ease-out',
          )}
          style={{
            transform: `translate(${pan.x}px, ${pan.y}px) scale(${scale})`,
            transformOrigin: '0 0',
          }}
        >
          {layout.groups.map((group) => (
            <div
              key={group.id}
              style={{
                left: `${group.x}px`,
                top: `${group.y}px`,
                width: `${group.width}px`,
                height: `${group.height}px`,
              }}
              className="pointer-events-none absolute z-0 rounded-2xl border border-border/60 bg-muted/20 backdrop-blur-[2px]"
            >
              <div className="flex items-center justify-between px-4 pt-2.5">
                <span className="truncate text-xs font-medium text-foreground/85">{group.title}</span>
                <span className="rounded-full bg-background/80 px-2 py-0.5 font-mono text-[10px] text-muted-foreground">
                  {group.count}
                </span>
              </div>
            </div>
          ))}

          <svg
            width={svgSpan}
            height={svgSpan}
            viewBox={`${-svgHalf} ${-svgHalf} ${svgSpan} ${svgSpan}`}
            className="pointer-events-none absolute top-0 left-0 overflow-visible"
            style={{ transform: 'translate(-50%, -50%)' }}
          >
            <defs>
              {(
                [
                  ['mesh-arrow-primary', 'fill-primary/65'],
                  ['mesh-arrow-primary-active', 'fill-primary'],
                  ['mesh-arrow-warning', 'fill-warning/80'],
                  ['mesh-arrow-warning-active', 'fill-warning'],
                  ['mesh-arrow-muted', 'fill-muted-foreground/45'],
                  ['mesh-arrow-muted-active', 'fill-muted-foreground/85'],
                ] as const
              ).map(([id, fillClass]) => (
                <marker
                  key={id}
                  id={id}
                  viewBox="0 0 10 10"
                  refX="8.5"
                  refY="5"
                  markerWidth="6"
                  markerHeight="6"
                  orient="auto-start-reverse"
                >
                  <path d="M 1 1.5 L 9 5 L 1 8.5 z" className={fillClass} />
                </marker>
              ))}
            </defs>
            {layout.ringRadii.map((radius, idx) => (
              <circle
                key={`ring-${idx + 1}`}
                cx={0}
                cy={0}
                r={radius}
                fill="none"
                className={idx === 0 ? 'stroke-border/50' : 'stroke-border/35'}
                strokeWidth={1}
                strokeDasharray={idx === 0 ? '3 5' : '3 6'}
              />
            ))}

            {layout.edges.map((edge) => {
              const active = highlightState
                ? edge.fromId === focusId ||
                  edge.toId === focusId ||
                  (highlightState.ancestorIds.has(edge.fromId) && highlightState.ancestorIds.has(edge.toId))
                : false
              const dimmed = Boolean(highlightedIds && !active)
              const liveFlow = edge.kind === 'mesh-online' || edge.kind === 'passed-on'
              const markerId = edgeMarkerId(edge.kind, active)
              return (
                <g key={edge.id} className={cn('transition-opacity duration-150', dimmed && 'opacity-20')}>
                  <path
                    d={edge.pathD}
                    fill="none"
                    className={edgeStrokeClass(edge.kind, active)}
                    strokeWidth={active ? 2.4 : galaxyMode ? 1.15 : 1.75}
                    strokeOpacity={active ? 1 : galaxyMode ? 0.45 : 1}
                    strokeDasharray={edgeDash(edge.kind)}
                    strokeLinecap="round"
                    markerStart={edge.arrowFrom ? `url(#${markerId})` : undefined}
                    markerEnd={edge.arrowTo ? `url(#${markerId})` : undefined}
                  />
                  {liveFlow && (
                    <circle r={active ? 3.5 : 2.5} className="fill-primary">
                      <animateMotion dur="3.2s" repeatCount="indefinite" path={edge.pathD} />
                    </circle>
                  )}
                </g>
              )
            })}
          </svg>

          {layout.edges.map((edge) => {
            const active = highlightState
              ? edge.fromId === focusId ||
                edge.toId === focusId ||
                (highlightState.ancestorIds.has(edge.fromId) && highlightState.ancestorIds.has(edge.toId))
              : false
            if (layout.edges.length > 12 && !active) return null
            const dimmed = Boolean(highlightedIds && !active)
            return (
              <EdgeRoutePill
                key={`pill-${edge.id}`}
                edge={edge}
                active={active}
                dimmed={dimmed}
                onSelect={() => props.onSelect(edge.toId)}
              />
            )
          })}

          {layout.nodes.map((item) => {
            const selected = props.selectedId === item.node.id
            const dimmed = Boolean(highlightedIds && !highlightedIds.has(item.node.id))
            return (
              <GraphNodeCard
                key={item.node.id}
                item={item}
                inMesh={props.inMesh}
                selected={selected}
                dimmed={dimmed}
                relayConnected={props.relayConnected}
                lanActive={props.lanActive}
                onSelect={() => props.onSelect(item.node.id)}
                onHover={setHoveredId}
              />
            )
          })}

          {props.tree.root.children.length === 0 && (
            <div
              style={{ left: '0px', top: '126px', transform: 'translate(-50%, 0)' }}
              className="absolute z-20 flex w-[320px] flex-col items-center rounded-xl border border-dashed border-border/80 bg-background/90 px-4 py-3 text-center shadow-xs backdrop-blur-md"
            >
              <p className="text-xs text-muted-foreground">{t('settings.remote.mesh.emptyTree')}</p>
              {props.onAddDevice && (
                <div className="mt-2.5 flex items-center gap-2">
                  <MeshAddDeviceMenu canAdmit={props.canAdmit ?? true} onSelect={props.onAddDevice} align="center">
                    <Button size="sm" variant="outline" className="h-7 gap-1 text-xs" disabled={props.busy}>
                      <Plus className="size-3" />
                      {t('settings.remote.mesh.addMenu.button')}
                    </Button>
                  </MeshAddDeviceMenu>
                </div>
              )}
            </div>
          )}
        </div>

        <div className="pointer-events-auto absolute bottom-16 left-4 z-20 flex flex-col gap-1 @5xl:bottom-4 rounded-lg border border-border/70 bg-background/85 px-3 py-1.5 text-[11px] text-muted-foreground shadow-xs backdrop-blur-md">
          <div className="flex flex-wrap items-center gap-3">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-0.5 w-3.5 rounded-full bg-primary" />
              {t('settings.remote.mesh.graph.legendOnline')}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-0 w-3.5 border-t-2 border-dashed border-warning" />
              {t('settings.remote.mesh.graph.legendLegacy')}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-0 w-3.5 border-t-2 border-dashed border-muted-foreground/50" />
              {t('settings.remote.mesh.graph.legendOffline')}
            </span>
          </div>
          {props.tree.root.roles && <span>{t('settings.remote.mesh.graph.legendRoles')}</span>}
        </div>

        <div
          data-mesh-control-filter=""
          className="pointer-events-auto absolute bottom-4 left-1/2 z-20 flex -translate-x-1/2 items-center gap-0.5 rounded-lg border border-border/70 bg-background/88 p-1 shadow-xs backdrop-blur-md"
        >
          {(
            [
              ['all', t('settings.remote.mesh.graph.filterAll'), filterCounts.all],
              ['controllers', t('settings.remote.mesh.graph.filterControllers'), filterCounts.controllers],
              ['controlled', t('settings.remote.mesh.graph.filterControlled'), filterCounts.controlled],
            ] as const
          ).map(([mode, label, count]) => (
            <button
              key={mode}
              type="button"
              onClick={() => setControlFilter(mode)}
              className={cn(
                'inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors',
                controlFilter === mode
                  ? 'bg-primary/14 text-primary'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <span>{label}</span>
              <span className="font-mono text-[10px] opacity-75">{count}</span>
            </button>
          ))}
        </div>

        <div className="pointer-events-auto absolute right-4 bottom-4 z-20 flex items-center gap-0.5 rounded-lg border border-border/70 bg-background/85 p-1 shadow-xs backdrop-blur-md">
          <IconButton
            size="sm"
            tooltip={t('settings.remote.mesh.graph.zoomOut')}
            onClick={() => setScale((prev) => Math.max(MIN_SCALE, Number((prev - 0.12).toFixed(2))))}
          >
            <Minus />
          </IconButton>
          <span className="w-10 text-center font-mono text-[11px] text-muted-foreground">
            {Math.round(scale * 100)}%
          </span>
          <IconButton
            size="sm"
            tooltip={t('settings.remote.mesh.graph.zoomIn')}
            onClick={() => setScale((prev) => Math.min(MAX_SCALE, Number((prev + 0.12).toFixed(2))))}
          >
            <Plus />
          </IconButton>
          <IconButton
            size="sm"
            tooltip={t('settings.remote.mesh.graph.resetView')}
            onClick={resetView}
          >
            <Maximize2 />
          </IconButton>
        </div>
      </div>
    </TooltipProvider>
  )
}
