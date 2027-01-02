import type { NodeLinkPath } from '@superone/shared/environment/node-route'
import type { MeshTreeNode, ReachableDeviceTree } from './mesh-tree-model'
import { computePlanetMoonLayout } from './mesh-planet-layout'
import { computeTopologyLayout } from './mesh-topology-layout'

export type MeshGraphEdgeKind =
  | 'mesh-online'
  | 'mesh-offline'
  | 'mesh-suspended'
  | 'passed-on'
  | 'legacy-online'
  | 'legacy-offline'

export type MeshGraphLayoutMode = 'radial' | 'topology'

export interface PositionedGraphNode {
  node: MeshTreeNode
  x: number
  y: number
  ring: number
  angle: number
  parentId: string | null
  ancestorIds: string[]
}

export interface MeshGraphEdge {
  id: string
  fromId: string
  toId: string
  fromX: number
  fromY: number
  toX: number
  toY: number
  midX: number
  midY: number
  pathD: string
  kind: MeshGraphEdgeKind
  arrowFrom: boolean
  arrowTo: boolean
  routePath?: NodeLinkPath | null
  channelLabel?: string
  ancestorIds: string[]
}

export interface MeshGraphGroupBox {
  id: string
  title: string
  count: number
  kind: 'subnet' | 'direct' | 'legacy'
  x: number
  y: number
  width: number
  height: number
}

export interface RadialGraphLayout {
  layoutMode: MeshGraphLayoutMode
  nodes: PositionedGraphNode[]
  edges: MeshGraphEdge[]
  groups: MeshGraphGroupBox[]
  ring1Radius: number
  ring2Radius: number
  ringRadii: number[]
  hasRing2: boolean
  bounds: { minX: number; maxX: number; minY: number; maxY: number; width: number; height: number }
}

const SELF_BOX_W = 252
const SELF_BOX_H = 104
const NODE_BOX_W = 204
const NODE_BOX_H = 78
const MIN_RING_GAP = 108
const SUB_RING_STEP = 88
const ANGLE_NUDGES = [0, 0.08, -0.08, 0.16, -0.16, 0.24, -0.24, 0.32, -0.32, 0.4, -0.4]
const TOPO_AUTO_THRESHOLD = 12

function edgeKindOf(child: MeshTreeNode): MeshGraphEdgeKind {
  if (child.nodeKind === 'mesh-passed-on') return 'passed-on'
  if (child.nodeKind === 'mesh-member') {
    if (child.suspended) return 'mesh-suspended'
    return child.online ? 'mesh-online' : 'mesh-offline'
  }
  return child.online ? 'legacy-online' : 'legacy-offline'
}

/** Arrows drawn on a device's line. In a personal mesh, two devices that control each other have none. */
export function drawnControlArrows(child: MeshTreeNode): { arrowFrom: boolean; arrowTo: boolean } {
  const arrows = edgeControlArrows(child)
  return child.control && arrows.arrowFrom && arrows.arrowTo ? { arrowFrom: false, arrowTo: false } : arrows
}

/** `arrowFrom`: the device may use this one. `arrowTo`: this one may use the device. */
export function edgeControlArrows(child: MeshTreeNode): { arrowFrom: boolean; arrowTo: boolean } {
  if (child.control) return { arrowFrom: child.control.ofSelf, arrowTo: child.control.bySelf }
  const arrowFrom =
    child.grants.length > 0 ||
    child.nodeKind === 'legacy-phone' ||
    child.nodeKind === 'legacy-controller'

  let arrowTo = false
  if (child.nodeKind === 'legacy-environment' || child.nodeKind === 'mesh-passed-on') {
    arrowTo = true
  } else if (child.nodeKind === 'mesh-member') {
    arrowTo =
      child.member?.offeredCapabilities !== undefined
        ? child.member.offeredCapabilities.length > 0
        : child.deviceKind !== 'phone'
  }
  return { arrowFrom, arrowTo }
}

function clipRayDist(ux: number, uy: number, halfW: number, halfH: number, pad: number): number {
  const tx = Math.abs(ux) > 1e-4 ? halfW / Math.abs(ux) : Infinity
  const ty = Math.abs(uy) > 1e-4 ? halfH / Math.abs(uy) : Infinity
  return Math.min(tx, ty) + pad
}

function buildEdgePath(
  fromX: number,
  fromY: number,
  toX: number,
  toY: number,
  fromSelf = false,
): {
  pathD: string
  midX: number
  midY: number
} {
  const dx = toX - fromX
  const dy = toY - fromY
  const len = Math.hypot(dx, dy) || 1
  const ux = dx / len
  const uy = dy / len
  const startOffset = clipRayDist(ux, uy, fromSelf ? 122 : 98, fromSelf ? 48 : 34, 5)
  const endOffset = clipRayDist(ux, uy, 98, 34, 6)
  const sx = startOffset + endOffset < len ? fromX + ux * startOffset : fromX
  const sy = startOffset + endOffset < len ? fromY + uy * startOffset : fromY
  const ex = startOffset + endOffset < len ? toX - ux * endOffset : toX
  const ey = startOffset + endOffset < len ? toY - uy * endOffset : toY
  const midX = (sx + ex) / 2
  const midY = (sy + ey) / 2
  return {
    pathD: `M ${sx.toFixed(1)} ${sy.toFixed(1)} Q ${midX.toFixed(1)} ${midY.toFixed(1)} ${ex.toFixed(1)} ${ey.toFixed(1)}`,
    midX,
    midY,
  }
}

function ring1Angles(count: number): number[] {
  if (count <= 0) return []
  if (count === 1) return [0]
  if (count === 2) return [Math.PI, 0]
  if (count === 3) return [-Math.PI / 6, Math.PI / 2, (7 * Math.PI) / 6]
  return [-Math.PI / 4, Math.PI / 4, (3 * Math.PI) / 4, (-3 * Math.PI) / 4]
}

function boxesOverlap(
  ax: number,
  ay: number,
  aw: number,
  ah: number,
  bx: number,
  by: number,
  bw: number,
  bh: number,
): boolean {
  return Math.abs(ax - bx) < (aw + bw) / 2 && Math.abs(ay - by) < (ah + bh) / 2
}

function computeSubtreeWeights(node: MeshTreeNode, weights: Map<string, number>): number {
  if (node.children.length === 0) {
    weights.set(node.id, 1)
    return 1
  }
  let sum = 0
  for (const child of node.children) {
    sum += computeSubtreeWeights(child, weights)
  }
  const weight = Math.max(1, sum)
  weights.set(node.id, weight)
  return weight
}

function computeBounds(nodes: PositionedGraphNode[]) {
  const padX = 150
  const padY = 95
  let minX = -padX
  let maxX = padX
  let minY = -padY
  let maxY = padY
  for (const item of nodes) {
    minX = Math.min(minX, item.x - padX)
    maxX = Math.max(maxX, item.x + padX)
    minY = Math.min(minY, item.y - padY)
    maxY = Math.max(maxY, item.y + padY)
  }
  return {
    minX,
    maxX,
    minY,
    maxY,
    width: maxX - minX,
    height: maxY - minY,
  }
}

interface PendingNode {
  node: MeshTreeNode
  ring: number
  angle: number
  parentId: string
  ancestorIds: string[]
}

function computeRadialLayout(tree: ReachableDeviceTree): RadialGraphLayout {
  const direct = tree.root.children
  if (tree.totalReachableCount > TOPO_AUTO_THRESHOLD && direct.length > 0) {
    return computePlanetMoonLayout(tree, edgeKindOf, drawnControlArrows, buildEdgePath, computeBounds)
  }

  const rootPlaced: PositionedGraphNode = {
    node: tree.root,
    x: 0,
    y: 0,
    ring: 0,
    angle: 0,
    parentId: null,
    ancestorIds: [],
  }

  const placedById = new Map<string, PositionedGraphNode>([[tree.root.id, rootPlaced]])
  const nodes: PositionedGraphNode[] = [rootPlaced]

  const hasCollision = (x: number, y: number, node: MeshTreeNode): boolean => {
    const w = node.nodeKind === 'self' ? SELF_BOX_W : NODE_BOX_W
    const h = node.nodeKind === 'self' ? SELF_BOX_H : NODE_BOX_H
    if (boxesOverlap(x, y, w, h, 0, 0, SELF_BOX_W, SELF_BOX_H)) return true
    for (const placed of nodes) {
      if (placed.ring === 0) continue
      if (boxesOverlap(x, y, w, h, placed.x, placed.y, NODE_BOX_W, NODE_BOX_H)) return true
    }
    return false
  }

  const weights = new Map<string, number>()
  computeSubtreeWeights(tree.root, weights)

  const pending: PendingNode[] = []
  let maxRing = 0

  const assignSubtree = (
    parent: MeshTreeNode,
    parentRing: number,
    parentAncestors: string[],
    startAngle: number,
    spanAngle: number,
  ) => {
    const children = parent.children
    if (children.length === 0) return
    const ring = parentRing + 1
    if (ring > maxRing) maxRing = ring
    const totalWeight = children.reduce((sum, c) => sum + (weights.get(c.id) ?? 1), 0) || 1
    let cursor = startAngle
    for (const child of children) {
      const w = weights.get(child.id) ?? 1
      const childSpan = (spanAngle * w) / totalWeight
      const angle = cursor + childSpan / 2
      const ancestorIds = [...parentAncestors, parent.id]
      pending.push({
        node: child,
        ring,
        angle,
        parentId: parent.id,
        ancestorIds,
      })
      assignSubtree(child, ring, ancestorIds, cursor, childSpan)
      cursor += childSpan
    }
  }

  const allDirectLeaves = direct.every((c) => c.children.length === 0)
  if (direct.length <= 4 && allDirectLeaves) {
    maxRing = direct.length > 0 ? 1 : 0
    const fixedAngles = ring1Angles(direct.length)
    direct.forEach((child, idx) => {
      pending.push({
        node: child,
        ring: 1,
        angle: fixedAngles[idx] ?? 0,
        parentId: tree.root.id,
        ancestorIds: [tree.root.id],
      })
    })
  } else {
    assignSubtree(tree.root, 0, [], -Math.PI / 2, Math.PI * 2)
  }

  const byRing = new Map<number, PendingNode[]>()
  for (const item of pending) {
    const list = byRing.get(item.ring) ?? []
    list.push(item)
    byRing.set(item.ring, list)
  }

  const ringRadii: number[] = [0]
  const usedRadii: number[] = []
  let maxUsedRadius = 0

  for (let ring = 1; ring <= maxRing; ring += 1) {
    let remaining = (byRing.get(ring) ?? []).slice().sort((a, b) => a.angle - b.angle)
    let r = ring === 1 ? 260 : maxUsedRadius + MIN_RING_GAP
    let firstRadiusForRing: number | null = null

    if (ring === 1 && maxRing === 1 && remaining.length > 8) {
      let layer = 0
      while (remaining.length > 0) {
        const layerRadius = 285 + layer * 175
        const maxPerLayer = Math.max(8, Math.floor((2 * Math.PI * layerRadius) / 235))
        const count = Math.min(remaining.length, maxPerLayer)
        const batch = remaining.slice(0, count)
        remaining = remaining.slice(count)
        const offset = layer % 2 === 1 ? Math.PI / count : 0
        batch.forEach((item, idx) => {
          const angle = -Math.PI / 2 + offset + (idx * 2 * Math.PI) / count
          const positioned: PositionedGraphNode = {
            node: item.node,
            x: Math.cos(angle) * layerRadius,
            y: Math.sin(angle) * layerRadius,
            ring: item.ring,
            angle,
            parentId: item.parentId,
            ancestorIds: item.ancestorIds,
          }
          placedById.set(item.node.id, positioned)
          nodes.push(positioned)
        })
        usedRadii.push(layerRadius)
        maxUsedRadius = Math.max(maxUsedRadius, layerRadius)
        if (firstRadiusForRing === null) firstRadiusForRing = layerRadius
        layer += 1
      }
      ringRadii[ring] = firstRadiusForRing ?? r
      continue
    }

    while (remaining.length > 0) {
      const nextRemaining: PendingNode[] = []
      let placedOnThisRadius = false
      for (const item of remaining) {
        let placedItem: PositionedGraphNode | null = null
        for (const nudge of ANGLE_NUDGES) {
          const candidateAngle = item.angle + nudge
          const x = Math.cos(candidateAngle) * r
          const y = Math.sin(candidateAngle) * r
          if (!hasCollision(x, y, item.node)) {
            placedItem = {
              node: item.node,
              x,
              y,
              ring: item.ring,
              angle: candidateAngle,
              parentId: item.parentId,
              ancestorIds: item.ancestorIds,
            }
            break
          }
        }
        if (placedItem) {
          placedById.set(item.node.id, placedItem)
          nodes.push(placedItem)
          placedOnThisRadius = true
          if (firstRadiusForRing === null) firstRadiusForRing = r
        } else {
          nextRemaining.push(item)
        }
      }
      if (placedOnThisRadius) {
        usedRadii.push(r)
        maxUsedRadius = Math.max(maxUsedRadius, r)
      }
      remaining = nextRemaining
      if (remaining.length > 0) {
        r += placedOnThisRadius ? SUB_RING_STEP : 24
      }
    }

    ringRadii[ring] = firstRadiusForRing ?? r
  }

  const edges: MeshGraphEdge[] = []
  for (const item of nodes) {
    if (!item.parentId) continue
    const parent = placedById.get(item.parentId)
    if (!parent) continue
    const { pathD, midX, midY } = buildEdgePath(parent.x, parent.y, item.x, item.y, parent.ring === 0)
    const { arrowFrom, arrowTo } = drawnControlArrows(item.node)
    edges.push({
      id: `${parent.node.id}->${item.node.id}`,
      fromId: parent.node.id,
      toId: item.node.id,
      fromX: parent.x,
      fromY: parent.y,
      toX: item.x,
      toY: item.y,
      midX,
      midY,
      pathD,
      kind: edgeKindOf(item.node),
      arrowFrom,
      arrowTo,
      routePath: item.node.routePath,
      channelLabel: item.node.channelLabel,
      ancestorIds: [...item.ancestorIds, item.node.id],
    })
  }

  const ring1Radius = ringRadii[1] ?? 250
  const ring2Radius = ringRadii[2] ?? ring1Radius + MIN_RING_GAP
  const hasRing2 = maxRing >= 2

  return {
    layoutMode: 'radial',
    nodes,
    edges,
    groups: [],
    ring1Radius,
    ring2Radius,
    ringRadii: usedRadii,
    hasRing2,
    bounds: computeBounds(nodes),
  }
}

export function computeRadialGraphLayout(
  tree: ReachableDeviceTree,
  mode: 'auto' | MeshGraphLayoutMode = 'auto',
): RadialGraphLayout {
  const resolved: MeshGraphLayoutMode =
    mode === 'auto'
      ? tree.totalReachableCount > TOPO_AUTO_THRESHOLD
        ? 'topology'
        : 'radial'
      : mode
  return resolved === 'topology'
    ? computeTopologyLayout(tree, edgeKindOf, computeBounds)
    : computeRadialLayout(tree)
}
