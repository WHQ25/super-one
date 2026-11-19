import type { MeshTreeNode, ReachableDeviceTree } from './mesh-tree-model'
import type { MeshGraphEdge, MeshGraphEdgeKind, PositionedGraphNode, RadialGraphLayout } from './mesh-graph-layout'

const SELF_BOX_W = 252
const SELF_BOX_H = 104
const NODE_BOX_W = 204
const NODE_BOX_H = 78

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

export function computePlanetMoonLayout(
  tree: ReachableDeviceTree,
  edgeKindOf: (child: MeshTreeNode) => MeshGraphEdgeKind,
  edgeControlArrows: (child: MeshTreeNode) => { arrowFrom: boolean; arrowTo: boolean },
  buildEdgePath: (
    fromX: number,
    fromY: number,
    toX: number,
    toY: number,
    fromSelf?: boolean,
  ) => { pathD: string; midX: number; midY: number },
  computeBounds: (nodes: PositionedGraphNode[]) => RadialGraphLayout['bounds'],
): RadialGraphLayout {
  const direct = tree.root.children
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

  const boxOf = (node: MeshTreeNode): { w: number; h: number } => {
    if (node.nodeKind === 'self') return { w: SELF_BOX_W, h: SELF_BOX_H }
    return { w: NODE_BOX_W, h: NODE_BOX_H }
  }

  const hasCollision = (x: number, y: number, node: MeshTreeNode): boolean => {
    const box = boxOf(node)
    if (boxesOverlap(x, y, box.w, box.h, 0, 0, SELF_BOX_W, SELF_BOX_H)) {
      return true
    }
    for (const placed of nodes) {
      if (placed.ring === 0) continue
      const pBox = boxOf(placed.node)
      if (boxesOverlap(x, y, box.w, box.h, placed.x, placed.y, pBox.w, pBox.h)) {
        return true
      }
    }
    return false
  }

  const leaves = direct.filter((d) => d.children.length === 0)
  const hubs = direct.filter((d) => d.children.length > 0)
  const innerNodes = leaves.length > 0 && hubs.length > 0 ? leaves.slice(0, 8) : direct.length > 8 ? direct.filter((_, i) => i % 2 === 0).slice(0, 8) : []
  const innerSet = new Set(innerNodes.map((n) => n.id))
  const outerNodes = direct.filter((d) => !innerSet.has(d.id))

  let innerRadius = 0
  if (innerNodes.length > 0) {
    innerRadius = Math.max(265, Math.ceil((innerNodes.length * 220) / (2 * Math.PI)))
    const innerAngles = innerNodes.map((_, idx) => -Math.PI / 2 + (idx * 2 * Math.PI) / innerNodes.length)
    while (true) {
      let overlap = false
      for (let i = 0; i < innerNodes.length && !overlap; i += 1) {
        const ai = innerAngles[i]!
        const xi = Math.cos(ai) * innerRadius
        const yi = Math.sin(ai) * innerRadius
        if (boxesOverlap(xi, yi, NODE_BOX_W, NODE_BOX_H, 0, 0, SELF_BOX_W, SELF_BOX_H)) {
          overlap = true
          break
        }
        for (let j = i + 1; j < innerNodes.length; j += 1) {
          const aj = innerAngles[j]!
          const xj = Math.cos(aj) * innerRadius
          const yj = Math.sin(aj) * innerRadius
          if (boxesOverlap(xi, yi, NODE_BOX_W, NODE_BOX_H, xj, yj, NODE_BOX_W, NODE_BOX_H)) {
            overlap = true
            break
          }
        }
      }
      if (!overlap) break
      innerRadius += 28
    }
    innerNodes.forEach((planet, idx) => {
      const angle = innerAngles[idx]!
      const positioned: PositionedGraphNode = {
        node: planet,
        x: Math.cos(angle) * innerRadius,
        y: Math.sin(angle) * innerRadius,
        ring: 1,
        angle,
        parentId: tree.root.id,
        ancestorIds: [tree.root.id],
      }
      placedById.set(planet.id, positioned)
      nodes.push(positioned)
    })
  }

  let planetRadius = Math.max(
    innerRadius > 0 ? innerRadius + 185 : 380,
    Math.ceil((outerNodes.length * 220) / (2 * Math.PI)),
  )
  const outerOffset = outerNodes.length > 0 ? Math.PI / outerNodes.length : 0
  const planetAngles = outerNodes.map(
    (_, idx) => -Math.PI / 2 + outerOffset + (idx * 2 * Math.PI) / Math.max(1, outerNodes.length),
  )

  while (outerNodes.length > 0) {
    let overlap = false
    for (let i = 0; i < outerNodes.length && !overlap; i += 1) {
      const ai = planetAngles[i]!
      const bi = boxOf(outerNodes[i]!)
      const xi = Math.cos(ai) * planetRadius
      const yi = Math.sin(ai) * planetRadius
      if (hasCollision(xi, yi, outerNodes[i]!)) {
        overlap = true
        break
      }
      for (let j = i + 1; j < outerNodes.length; j += 1) {
        const aj = planetAngles[j]!
        const bj = boxOf(outerNodes[j]!)
        const xj = Math.cos(aj) * planetRadius
        const yj = Math.sin(aj) * planetRadius
        if (boxesOverlap(xi, yi, bi.w, bi.h, xj, yj, bj.w, bj.h)) {
          overlap = true
          break
        }
      }
    }
    if (!overlap) break
    planetRadius += 32
  }

  const placeMoons = (
    parent: PositionedGraphNode,
    children: MeshTreeNode[],
    outwardAngle: number,
    ring: number,
  ) => {
    if (children.length === 0) return
    const localNudges = [0, 0.14, -0.14, 0.28, -0.28, 0.42, -0.42, 0.56, -0.56]
    const baseOrbit = ring === 1 ? 140 : 96
    const spread = Math.min(Math.PI * 0.78, Math.max(0.45, (children.length - 1) * 0.46))

    children.forEach((child, idx) => {
      const offset = children.length === 1 ? 0 : -spread / 2 + (idx * spread) / (children.length - 1)
      const targetAngle = outwardAngle + offset
      let placedMoon: PositionedGraphNode | null = null
      let orbit = baseOrbit

      while (!placedMoon) {
        for (const nudge of localNudges) {
          const a = targetAngle + nudge
          const mx = parent.x + Math.cos(a) * orbit
          const my = parent.y + Math.sin(a) * orbit
          if (!hasCollision(mx, my, child)) {
            placedMoon = {
              node: child,
              x: mx,
              y: my,
              ring: ring + 1,
              angle: a,
              parentId: parent.node.id,
              ancestorIds: [...parent.ancestorIds, parent.node.id],
            }
            break
          }
        }
        orbit += 72
      }

      placedById.set(child.id, placedMoon)
      nodes.push(placedMoon)
      if (child.children.length > 0) {
        placeMoons(placedMoon, child.children, placedMoon.angle, ring + 1)
      }
    })
  }

  outerNodes.forEach((planet, idx) => {
    const angle = planetAngles[idx]!
    const px = Math.cos(angle) * planetRadius
    const py = Math.sin(angle) * planetRadius
    const positioned: PositionedGraphNode = {
      node: planet,
      x: px,
      y: py,
      ring: 1,
      angle,
      parentId: tree.root.id,
      ancestorIds: [tree.root.id],
    }
    placedById.set(planet.id, positioned)
    nodes.push(positioned)
  })

  const ringRadii = innerRadius > 0 ? [innerRadius, planetRadius] : [planetRadius]

  direct.forEach((planet) => {
    const parent = placedById.get(planet.id)!
    if (planet.children.length > 0) {
      placeMoons(parent, planet.children, parent.angle, 1)
    }
  })

  const edges: MeshGraphEdge[] = []
  for (const item of nodes) {
    if (!item.parentId) continue
    const parent = placedById.get(item.parentId)
    if (!parent) continue
    const { pathD, midX, midY } = buildEdgePath(parent.x, parent.y, item.x, item.y, parent.ring === 0)
    const { arrowFrom, arrowTo } = edgeControlArrows(item.node)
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

  return {
    layoutMode: 'radial',
    nodes,
    edges,
    groups: [],
    ring1Radius: innerRadius > 0 ? innerRadius : planetRadius,
    ring2Radius: planetRadius,
    ringRadii,
    hasRing2: nodes.some((n) => n.ring >= 2),
    bounds: computeBounds(nodes),
  }
}
