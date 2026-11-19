import type { MeshTreeNode, ReachableDeviceTree } from './mesh-tree-model'
import type {
  MeshGraphEdge,
  MeshGraphEdgeKind,
  MeshGraphGroupBox,
  PositionedGraphNode,
  RadialGraphLayout,
} from './mesh-graph-layout'

const SELF_HALF_H = 50
const CARD_W = 196
const CARD_H = 74
const INNER_GAP_X = 16
const INNER_GAP_Y = 16
const GROUP_PAD_X = 18
const GROUP_PAD_TOP = 42
const GROUP_PAD_BOTTOM = 18
const GROUP_GAP_X = 28
const GROUP_GAP_Y = 48
const MAX_ROW_WIDTH = 1480

function collectSubtreeNodes(
  node: MeshTreeNode,
  parentId: string,
  ring: number,
  ancestors: string[],
  out: Array<{ node: MeshTreeNode; parentId: string; ring: number; ancestors: string[] }>,
) {
  out.push({ node, parentId, ring, ancestors })
  const nextAncestors = [...ancestors, node.id]
  for (const child of node.children) {
    collectSubtreeNodes(child, node.id, ring + 1, nextAncestors, out)
  }
}

function buildGroupEdgePath(fromX: number, fromY: number, toX: number, toY: number): {
  pathD: string
  midX: number
  midY: number
} {
  const dy = toY - fromY
  const c1y = fromY + Math.max(36, dy * 0.45)
  const c2y = toY - Math.max(36, dy * 0.45)
  const pathD = `M ${fromX.toFixed(1)} ${fromY.toFixed(1)} C ${fromX.toFixed(1)} ${c1y.toFixed(1)}, ${toX.toFixed(1)} ${c2y.toFixed(1)}, ${toX.toFixed(1)} ${toY.toFixed(1)}`
  return {
    pathD,
    midX: (fromX + toX) / 2,
    midY: (fromY + toY) / 2,
  }
}

interface PendingGroup {
  id: string
  title: string
  kind: MeshGraphGroupBox['kind']
  leadNode: MeshTreeNode
  items: Array<{ node: MeshTreeNode; parentId: string; ring: number; ancestors: string[] }>
  cols: number
  width: number
  height: number
}

export function computeTopologyLayout(
  tree: ReachableDeviceTree,
  edgeKindOf: (child: MeshTreeNode) => MeshGraphEdgeKind,
  computeBounds: (nodes: PositionedGraphNode[]) => RadialGraphLayout['bounds'],
): RadialGraphLayout {
  const rootPlaced: PositionedGraphNode = {
    node: tree.root,
    x: 0,
    y: 0,
    ring: 0,
    angle: 0,
    parentId: null,
    ancestorIds: [],
  }
  const nodes: PositionedGraphNode[] = [rootPlaced]
  const edges: MeshGraphEdge[] = []
  const groups: MeshGraphGroupBox[] = []

  const direct = tree.root.children
  const hubChildren = direct.filter((c) => c.children.length > 0)
  const directMeshLeaves = direct.filter((c) => c.children.length === 0 && (c.nodeKind === 'mesh-member' || c.nodeKind === 'mesh-passed-on'))
  const legacyLeaves = direct.filter((c) => c.children.length === 0 && c.nodeKind !== 'mesh-member' && c.nodeKind !== 'mesh-passed-on')

  const pendingGroups: PendingGroup[] = []

  const makeGroup = (
    id: string,
    title: string,
    kind: MeshGraphGroupBox['kind'],
    leadNode: MeshTreeNode,
    items: PendingGroup['items'],
    preferredCols?: number,
  ) => {
    if (items.length === 0) return
    const cols = preferredCols ?? (items.length <= 2 ? items.length : items.length <= 6 ? 2 : 3)
    const rows = Math.ceil(items.length / cols)
    const width = GROUP_PAD_X * 2 + cols * CARD_W + (cols - 1) * INNER_GAP_X
    const height = GROUP_PAD_TOP + GROUP_PAD_BOTTOM + rows * CARD_H + (rows - 1) * INNER_GAP_Y
    pendingGroups.push({ id, title, kind, leadNode, items, cols, width, height })
  }

  for (const hub of hubChildren) {
    const items: PendingGroup['items'] = []
    collectSubtreeNodes(hub, tree.root.id, 1, [tree.root.id], items)
    makeGroup(`group:${hub.id}`, hub.name, 'subnet', hub, items)
  }

  if (directMeshLeaves.length > 0) {
    const cols = Math.min(5, Math.max(2, Math.ceil(Math.sqrt(directMeshLeaves.length * 1.5))))
    makeGroup(
      'group:direct',
      'Direct Peers',
      'direct',
      directMeshLeaves[0]!,
      directMeshLeaves.map((node) => ({
        node,
        parentId: tree.root.id,
        ring: 1,
        ancestors: [tree.root.id],
      })),
      cols,
    )
  }

  if (legacyLeaves.length > 0) {
    const cols = Math.min(4, Math.max(1, legacyLeaves.length))
    makeGroup(
      'group:legacy',
      'Legacy Pairing',
      'legacy',
      legacyLeaves[0]!,
      legacyLeaves.map((node) => ({
        node,
        parentId: tree.root.id,
        ring: 1,
        ancestors: [tree.root.id],
      })),
      cols,
    )
  }

  const groupRows: Array<{ items: PendingGroup[]; width: number; height: number }> = []
  let curRow: PendingGroup[] = []
  let curW = 0
  let curH = 0

  for (const g of pendingGroups) {
    const nextW = curRow.length === 0 ? g.width : curW + GROUP_GAP_X + g.width
    if (curRow.length > 0 && nextW > MAX_ROW_WIDTH) {
      groupRows.push({ items: curRow, width: curW, height: curH })
      curRow = [g]
      curW = g.width
      curH = g.height
    } else {
      curRow.push(g)
      curW = nextW
      curH = Math.max(curH, g.height)
    }
  }
  if (curRow.length > 0) {
    groupRows.push({ items: curRow, width: curW, height: curH })
  }

  let rowY = 136
  for (const row of groupRows) {
    let cursorX = -row.width / 2
    for (const g of row.items) {
      const gx = cursorX
      const gy = rowY
      groups.push({
        id: g.id,
        title: g.title,
        count: g.items.length,
        kind: g.kind,
        x: gx,
        y: gy,
        width: g.width,
        height: g.height,
      })

      g.items.forEach((item, idx) => {
        const c = idx % g.cols
        const r = Math.floor(idx / g.cols)
        const nx = gx + GROUP_PAD_X + c * (CARD_W + INNER_GAP_X) + CARD_W / 2
        const ny = gy + GROUP_PAD_TOP + r * (CARD_H + INNER_GAP_Y) + CARD_H / 2
        nodes.push({
          node: item.node,
          x: nx,
          y: ny,
          ring: item.ring,
          angle: Math.PI / 2,
          parentId: item.parentId,
          ancestorIds: item.ancestors,
        })
      })

      const targetX = gx + g.width / 2
      const targetY = gy
      const { pathD, midX, midY } = buildGroupEdgePath(0, SELF_HALF_H, targetX, targetY)
      edges.push({
        id: `${tree.root.id}->${g.id}`,
        fromId: tree.root.id,
        toId: g.leadNode.id,
        fromX: 0,
        fromY: SELF_HALF_H,
        toX: targetX,
        toY: targetY,
        midX,
        midY,
        pathD,
        kind: edgeKindOf(g.leadNode),
        arrowFrom: false,
        arrowTo: true,
        routePath: g.kind === 'subnet' ? g.leadNode.routePath : null,
        ancestorIds: [tree.root.id, ...g.items.map((it) => it.node.id)],
      })

      cursorX += g.width + GROUP_GAP_X
    }
    rowY += row.height + GROUP_GAP_Y
  }

  return {
    layoutMode: 'topology',
    nodes,
    edges,
    groups,
    ring1Radius: 136,
    ring2Radius: 280,
    ringRadii: [],
    hasRing2: false,
    bounds: computeBounds(nodes),
  }
}
