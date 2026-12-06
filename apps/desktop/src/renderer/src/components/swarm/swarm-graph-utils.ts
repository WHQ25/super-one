import type {
  SwarmBoardMember,
  SwarmBoardMessage,
  SwarmBoardPlan,
  SwarmBoardSnapshot,
} from '@superone/shared/swarm-board-types'
import { isTaskDoneForMember } from './swarm-board-utils'

export const HEX_R = 62
export const HEX_GAP = 1.15
const SQRT3 = Math.sqrt(3)
const MAX_CELL_SLOTS = 6

const AXIAL_DIRECTIONS: Array<[number, number]> = [
  [1, 0],
  [0, 1],
  [-1, 1],
  [-1, 0],
  [0, -1],
  [1, -1],
]

export interface HiveWorkspace {
  id: string
  title: string
  goal?: string
  tasks: string[]
  doneCount: number
  totalCount: number
  isDone: boolean
}

export interface HiveBeePlacement {
  workspaceId: string
  name: string
  x: number
  y: number
}

export interface HiveOverflowBadge {
  workspaceId: string
  count: number
  x: number
  y: number
}

export interface HiveViewBox {
  minX: number
  minY: number
  width: number
  height: number
}

export interface HiveLayout {
  workspaceCenters: Map<string, { x: number; y: number }>
  memberCoords: Map<string, { x: number; y: number }>
  beePlacements: HiveBeePlacement[]
  overflowBadges: HiveOverflowBadge[]
  viewBox: HiveViewBox
}

export function generateAxialSpiral(count: number): Array<[number, number]> {
  if (count <= 0) return []
  if (count === 1) return [[0, -1]]
  if (count === 2) return [[0, -1], [0, 1]]
  if (count === 3) return [[0, -1], [1, 0], [-1, 1]]
  if (count === 4) return [[1, -1], [1, 0], [-1, 1], [-1, 0]]
  if (count === 5) return [[0, -1], [1, -1], [1, 0], [-1, 1], [-1, 0]]

  const result: Array<[number, number]> = []
  let ring = 1
  while (result.length < count) {
    let q = 0
    let r = -ring
    for (let dir = 0; dir < 6 && result.length < count; dir += 1) {
      const [dq, dr] = AXIAL_DIRECTIONS[dir]!
      for (let step = 0; step < ring && result.length < count; step += 1) {
        result.push([q, r])
        q += dq
        r += dr
      }
    }
    ring += 1
  }
  return result
}

export function axialToPixel(
  q: number,
  r: number,
  cx: number,
  cy: number,
  stepRadius: number,
): { x: number; y: number } {
  return {
    x: cx + stepRadius * 1.5 * q,
    y: cy + stepRadius * SQRT3 * (r + q / 2),
  }
}

export function hexPoints(cx: number, cy: number, r: number): string {
  const pts: string[] = []
  for (let i = 0; i < 6; i += 1) {
    const angle = (Math.PI / 3) * i
    pts.push(`${(cx + r * Math.cos(angle)).toFixed(1)},${(cy + r * Math.sin(angle)).toFixed(1)}`)
  }
  return pts.join(' ')
}

function collectPlanList(snapshot: SwarmBoardSnapshot): SwarmBoardPlan[] {
  const plans: SwarmBoardPlan[] = []
  for (const rev of snapshot.planHistory ?? []) {
    if (rev?.plan) plans.push(rev.plan)
  }
  if (snapshot.plan) {
    const last = plans[plans.length - 1]
    if (!last || JSON.stringify(last) !== JSON.stringify(snapshot.plan)) {
      plans.push(snapshot.plan)
    }
  }
  return plans
}

export function collectAllWorkerNames(snapshot: SwarmBoardSnapshot): string[] {
  const seen = new Set<string>()
  const ordered: string[] = []
  const add = (raw?: string) => {
    const name = raw?.trim()
    if (!name || name === 'coordinator' || name === 'all' || seen.has(name)) return
    seen.add(name)
    ordered.push(name)
  }

  for (const plan of collectPlanList(snapshot)) {
    for (const thread of plan.threads ?? []) {
      for (const task of thread.tasks) add(task)
    }
    for (const taskName of Object.keys(plan.tasks ?? {})) add(taskName)
  }
  for (const member of snapshot.members) {
    if (member.role !== 'coordinator') add(member.name)
  }
  for (const msg of snapshot.messages) {
    add(msg.agent)
    for (const mention of msg.mentions) add(mention)
  }
  return ordered
}

export function getBornWorkers(visibleMessages: SwarmBoardMessage[], allWorkerNames: string[]): Set<string> {
  const born = new Set<string>(['coordinator'])
  for (const msg of visibleMessages) {
    born.add(msg.agent)
    for (const mention of msg.mentions) {
      if (mention === 'all') {
        for (const name of allWorkerNames) born.add(name)
      } else {
        born.add(mention)
      }
    }
  }
  return born
}

interface WorkspaceAccumulator {
  id: string
  baseId: string
  title: string
  goal?: string
  tasks: string[]
}

function hasOverlap(a: string[], b: string[]): boolean {
  if (a.length === 0 || b.length === 0) return false
  const setA = new Set(a)
  return b.some((item) => setA.has(item))
}

export function buildReplayHiveWorkspaces(
  snapshot: SwarmBoardSnapshot,
  visibleMessages: SwarmBoardMessage[],
  membersByName: Map<string, SwarmBoardMember>,
  otherLabel = 'Other',
): {
  workspaces: HiveWorkspace[]
  doneTasks: number
  totalTasks: number
  allWorkerNames: string[]
} {
  const plans = collectPlanList(snapshot)
  const merged: WorkspaceAccumulator[] = []
  const usedIds = new Set<string>()

  const uniqueId = (baseId: string): string => {
    if (!usedIds.has(baseId)) {
      usedIds.add(baseId)
      return baseId
    }
    let idx = 2
    while (usedIds.has(`${baseId}#${idx}`)) idx += 1
    const next = `${baseId}#${idx}`
    usedIds.add(next)
    return next
  }

  for (const plan of plans) {
    for (const thread of plan.threads ?? []) {
      const cleanTasks = Array.from(
        new Set(thread.tasks.map((t) => t.trim()).filter((t) => t && t !== 'coordinator')),
      )
      const normalizedTitle = thread.title.trim().toLowerCase()
      const existing =
        merged.find(
          (acc) =>
            acc.baseId === thread.id &&
            (acc.title.trim().toLowerCase() === normalizedTitle || hasOverlap(acc.tasks, cleanTasks)),
        ) ??
        merged.find(
          (acc) =>
            acc.title.trim().toLowerCase() === normalizedTitle && hasOverlap(acc.tasks, cleanTasks),
        )

      if (existing) {
        existing.title = thread.title
        if (thread.goal) existing.goal = thread.goal
        const existingSet = new Set(existing.tasks)
        for (const task of cleanTasks) {
          if (!existingSet.has(task)) {
            existingSet.add(task)
            existing.tasks.push(task)
          }
        }
      } else {
        merged.push({
          id: uniqueId(thread.id),
          baseId: thread.id,
          title: thread.title,
          ...(thread.goal ? { goal: thread.goal } : {}),
          tasks: cleanTasks,
        })
      }
    }
  }

  const allWorkerNames = collectAllWorkerNames(snapshot)
  const coveredWorkers = new Set<string>()
  for (const acc of merged) {
    for (const task of acc.tasks) coveredWorkers.add(task)
  }

  const uncovered = allWorkerNames.filter((name) => !coveredWorkers.has(name))
  if (uncovered.length > 0) {
    const baseTitle = merged.length === 0 ? snapshot.title : otherLabel
    const baseId = merged.length === 0 ? 'default-workspace' : 'other-workspace'
    const totalChunks = Math.ceil(uncovered.length / MAX_CELL_SLOTS)
    for (let i = 0; i < totalChunks; i += 1) {
      const chunk = uncovered.slice(i * MAX_CELL_SLOTS, (i + 1) * MAX_CELL_SLOTS)
      merged.push({
        id: uniqueId(totalChunks > 1 ? `${baseId}-${i + 1}` : baseId),
        baseId,
        title: totalChunks > 1 ? `${baseTitle} (${i + 1})` : baseTitle,
        tasks: chunk,
      })
    }
  }

  const workspaces: HiveWorkspace[] = merged.map((acc) => {
    const doneCount = acc.tasks.filter((name) =>
      isTaskDoneForMember(name, visibleMessages, membersByName),
    ).length
    const totalCount = acc.tasks.length
    return {
      id: acc.id,
      title: acc.title,
      ...(acc.goal ? { goal: acc.goal } : {}),
      tasks: acc.tasks,
      doneCount,
      totalCount,
      isDone: totalCount > 0 && doneCount >= totalCount,
    }
  })

  const uniqueAllTasks = Array.from(new Set(workspaces.flatMap((ws) => ws.tasks)))
  const doneTasks = uniqueAllTasks.filter((name) =>
    isTaskDoneForMember(name, visibleMessages, membersByName),
  ).length

  return {
    workspaces,
    doneTasks,
    totalTasks: uniqueAllTasks.length,
    allWorkerNames,
  }
}

function slotOffset(slotIdx: number, slotCount: number): { ox: number; oy: number } {
  const topRowCount = Math.min(slotCount, 3)
  const row = Math.floor(slotIdx / 3)
  const col = slotIdx % 3
  const rowCount = row === 0 ? topRowCount : Math.min(3, slotCount - 3)
  return {
    ox: (col - (rowCount - 1) / 2) * 34,
    oy: slotCount > 3 ? (row === 0 ? 0 : 26) : 12,
  }
}

export function computeHiveLayout(workspaces: HiveWorkspace[]): HiveLayout {
  const workspaceCenters = new Map<string, { x: number; y: number }>()
  const memberCoords = new Map<string, { x: number; y: number }>()
  const beePlacements: HiveBeePlacement[] = []
  const overflowBadges: HiveOverflowBadge[] = []

  memberCoords.set('coordinator', { x: 0, y: 0 })

  const homedWorkspaceByWorker = new Map<string, string>()
  for (const ws of workspaces) {
    for (const name of ws.tasks) {
      const existingId = homedWorkspaceByWorker.get(name)
      if (!existingId) {
        homedWorkspaceByWorker.set(name, ws.id)
      } else {
        const existingWs = workspaces.find((candidate) => candidate.id === existingId)
        if (existingWs?.isDone && !ws.isDone) {
          homedWorkspaceByWorker.set(name, ws.id)
        }
      }
    }
  }

  const offsets = generateAxialSpiral(workspaces.length)
  const stepRadius = HEX_R * HEX_GAP

  workspaces.forEach((ws, idx) => {
    const offset = offsets[idx]
    if (!offset) return
    const center = axialToPixel(offset[0], offset[1], 0, 0, stepRadius)
    workspaceCenters.set(ws.id, center)

    const wsBees = ws.tasks.filter((name) => homedWorkspaceByWorker.get(name) === ws.id)
    const hasOverflow = wsBees.length > MAX_CELL_SLOTS
    const visibleBees = hasOverflow ? wsBees.slice(0, MAX_CELL_SLOTS - 1) : wsBees
    const slotCount = hasOverflow ? MAX_CELL_SLOTS : visibleBees.length

    visibleBees.forEach((name, slotIdx) => {
      const { ox, oy } = slotOffset(slotIdx, slotCount)
      const pos = { x: center.x + ox, y: center.y + oy }
      beePlacements.push({ workspaceId: ws.id, name, x: pos.x, y: pos.y })
      memberCoords.set(name, pos)
    })

    if (hasOverflow) {
      const overflowWorkers = wsBees.slice(MAX_CELL_SLOTS - 1)
      const { ox, oy } = slotOffset(MAX_CELL_SLOTS - 1, MAX_CELL_SLOTS)
      const badgePos = { x: center.x + ox, y: center.y + oy }
      overflowBadges.push({
        workspaceId: ws.id,
        count: overflowWorkers.length,
        x: badgePos.x,
        y: badgePos.y,
      })
      for (const name of overflowWorkers) {
        memberCoords.set(name, badgePos)
      }
    }

    for (const name of ws.tasks) {
      if (!memberCoords.has(name)) {
        memberCoords.set(name, center)
      }
    }
  })

  let minX = -HEX_R
  let maxX = HEX_R
  let minY = -HEX_R
  let maxY = HEX_R
  for (const pos of workspaceCenters.values()) {
    minX = Math.min(minX, pos.x - HEX_R)
    maxX = Math.max(maxX, pos.x + HEX_R)
    minY = Math.min(minY, pos.y - HEX_R)
    maxY = Math.max(maxY, pos.y + HEX_R)
  }

  const pad = 22
  const rawW = maxX - minX + pad * 2
  const rawH = maxY - minY + pad * 2
  const width = Math.max(320, rawW)
  const height = Math.max(260, rawH)
  const centerX = (minX + maxX) / 2
  const centerY = (minY + maxY) / 2

  return {
    workspaceCenters,
    memberCoords,
    beePlacements,
    overflowBadges,
    viewBox: {
      minX: centerX - width / 2,
      minY: centerY - height / 2,
      width,
      height,
    },
  }
}
