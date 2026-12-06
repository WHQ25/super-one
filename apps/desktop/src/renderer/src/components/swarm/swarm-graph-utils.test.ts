import { describe, expect, it } from 'vitest'
import type { SwarmBoardSnapshot } from '@superone/shared/swarm-board-types'
import { buildReplayHiveWorkspaces, computeHiveLayout, getBornWorkers } from './swarm-graph-utils'

function makeBaseSnapshot(overrides: Partial<SwarmBoardSnapshot> = {}): SwarmBoardSnapshot {
  return {
    sessionId: 'sess-1',
    title: 'Multi-phase Swarm',
    isLive: false,
    headSeq: 6,
    members: [
      { name: 'coordinator', conversationId: 'c0', role: 'coordinator', killed: false, isWorking: false },
      { name: 'alpha', conversationId: 'c1', role: 'worker', killed: true, isWorking: false },
      { name: 'beta', conversationId: 'c2', role: 'worker', killed: true, isWorking: false },
      { name: 'gamma', conversationId: 'c3', role: 'worker', killed: false, isWorking: false },
      { name: 'delta', conversationId: 'c4', role: 'worker', killed: false, isWorking: false },
    ],
    messages: [
      { seq: 1, agent: 'coordinator', text: '@alpha start', mentions: ['alpha'], isDone: false },
      { seq: 2, agent: 'alpha', text: '@coordinator [done]', mentions: ['coordinator'], isDone: true },
      { seq: 3, agent: 'coordinator', text: '@beta start', mentions: ['beta'], isDone: false },
      { seq: 4, agent: 'beta', text: '@coordinator [done]', mentions: ['coordinator'], isDone: true },
      { seq: 5, agent: 'coordinator', text: '@gamma @delta build', mentions: ['gamma', 'delta'], isDone: false },
      { seq: 6, agent: 'gamma', text: '@coordinator [done]', mentions: ['coordinator'], isDone: true },
    ],
    ...overrides,
  }
}

describe('buildReplayHiveWorkspaces', () => {
  it('preserves workspaces from earlier planHistory revisions during replay', () => {
    const snapshot = makeBaseSnapshot({
      planHistory: [
        {
          stepIndex: 2,
          plan: {
            threads: [{ id: 't-phase1', title: 'Phase 1 Research', tasks: ['alpha', 'beta'] }],
          },
        },
        {
          stepIndex: 8,
          plan: {
            threads: [{ id: 't-phase2', title: 'Phase 2 Build', tasks: ['gamma', 'delta'] }],
          },
        },
      ],
      plan: {
        threads: [{ id: 't-phase2', title: 'Phase 2 Build', tasks: ['gamma', 'delta'] }],
      },
    })

    const membersByName = new Map(snapshot.members.map((m) => [m.name, m]))
    const atStep2 = buildReplayHiveWorkspaces(snapshot, snapshot.messages.slice(0, 2), membersByName)
    expect(atStep2.workspaces.map((w) => w.id)).toEqual(['t-phase1', 't-phase2'])
    expect(atStep2.workspaces[0]?.doneCount).toBe(1)
    expect(atStep2.workspaces[0]?.totalCount).toBe(2)
    expect(atStep2.workspaces[1]?.doneCount).toBe(0)
    expect(atStep2.doneTasks).toBe(1)
    expect(atStep2.totalTasks).toBe(4)

    const atStep6 = buildReplayHiveWorkspaces(snapshot, snapshot.messages, membersByName)
    expect(atStep6.workspaces[0]?.isDone).toBe(true)
    expect(atStep6.workspaces[1]?.doneCount).toBe(1)
    expect(atStep6.doneTasks).toBe(3)
  })

  it('retains both workspaces when a later revision reuses an id for unrelated work', () => {
    const snapshot = makeBaseSnapshot({
      planHistory: [
        {
          plan: {
            threads: [{ id: 't-main', title: 'Discovery', tasks: ['alpha'] }],
          },
        },
        {
          plan: {
            threads: [{ id: 't-main', title: 'Implementation', tasks: ['gamma'] }],
          },
        },
      ],
      plan: {
        threads: [{ id: 't-main', title: 'Implementation', tasks: ['gamma'] }],
      },
    })

    const membersByName = new Map(snapshot.members.map((m) => [m.name, m]))
    const res = buildReplayHiveWorkspaces(snapshot, snapshot.messages, membersByName)
    expect(res.workspaces.map((w) => w.title)).toEqual(['Discovery', 'Implementation', 'Other'])
    expect(res.workspaces[0]?.tasks).toEqual(['alpha'])
    expect(res.workspaces[1]?.tasks).toEqual(['gamma'])
    expect(res.workspaces[2]?.tasks).toEqual(['beta', 'delta'])
  })

  it('chunks ungrouped workers so none are dropped when exceeding 6 workers', () => {
    const workerNames = Array.from({ length: 10 }, (_, i) => `worker-${i + 1}`)
    const snapshot = makeBaseSnapshot({
      members: [
        { name: 'coordinator', conversationId: 'c0', role: 'coordinator', killed: false, isWorking: false },
        ...workerNames.map((name, i) => ({
          name,
          conversationId: `c-${i}`,
          role: 'worker' as const,
          killed: false,
          isWorking: false,
        })),
      ],
      messages: [],
      plan: undefined,
      planHistory: undefined,
    })

    const membersByName = new Map(snapshot.members.map((m) => [m.name, m]))
    const res = buildReplayHiveWorkspaces(snapshot, [], membersByName)
    expect(res.workspaces).toHaveLength(2)
    expect(res.workspaces[0]?.tasks).toHaveLength(6)
    expect(res.workspaces[1]?.tasks).toHaveLength(4)

    const layout = computeHiveLayout(res.workspaces)
    for (const name of workerNames) {
      expect(layout.memberCoords.has(name)).toBe(true)
    }
  })

  it('maps overflow workers beyond 6 in a single workspace to a +N badge with valid coordinates', () => {
    const tasks = Array.from({ length: 8 }, (_, i) => `w${i + 1}`)
    const layout = computeHiveLayout([
      { id: 't-big', title: 'Big Thread', tasks, doneCount: 0, totalCount: 8, isDone: false },
    ])

    expect(layout.beePlacements).toHaveLength(5)
    expect(layout.overflowBadges).toHaveLength(1)
    expect(layout.overflowBadges[0]?.count).toBe(3)
    for (const name of tasks) {
      expect(layout.memberCoords.has(name)).toBe(true)
    }
  })

  it('tracks born workers incrementally across replay steps', () => {
    const snapshot = makeBaseSnapshot()
    const bornAt1 = getBornWorkers(snapshot.messages.slice(0, 1), ['alpha', 'beta', 'gamma', 'delta'])
    expect(bornAt1.has('coordinator')).toBe(true)
    expect(bornAt1.has('alpha')).toBe(true)
    expect(bornAt1.has('gamma')).toBe(false)
  })
})
