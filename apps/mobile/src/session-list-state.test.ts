import { describe, expect, it } from 'vitest'
import {
  applySessionListDelta,
  flattenSessionGroups,
  groupSessionRows,
  listActivityPaths,
  mergeActivityIntoRows,
  partitionSessionGroups,
  environmentListChanged,
  projectListChanged,
  sessionListChanges,
  sortSessionRows,
  visibleSessionGroups,
  type SessionListRow,
} from './session-list-state'

function row(sessionId: string, parentSessionId?: string): SessionListRow {
  return { sessionId, title: sessionId, ...(parentSessionId ? { parentSessionId } : {}) }
}

const NONE = new Set<string>()

describe('groupSessionRows', () => {
  it('nests collaboration children under their parent', () => {
    const groups = groupSessionRows([row('a'), row('a1', 'a'), row('a2', 'a'), row('b')])
    expect(groups.map((group) => group.parent.sessionId)).toEqual(['a', 'b'])
    expect(groups[0].children.map((child) => child.sessionId)).toEqual(['a1', 'a2'])
    expect(groups[1].children).toEqual([])
  })

  it('keeps a child whose parent is outside the loaded page as a root', () => {
    const groups = groupSessionRows([row('a1', 'missing'), row('b')])
    expect(groups.map((group) => group.parent.sessionId)).toEqual(['a1', 'b'])
  })
})

describe('flattenSessionGroups', () => {
  it('hides children of a collapsed parent and marks it collapsed', () => {
    const items = flattenSessionGroups([row('a'), row('a1', 'a'), row('b')], NONE)
    expect(items.map((item) => item.session.sessionId)).toEqual(['a', 'b'])
    expect(items[0]).toMatchObject({ child: false, hasChildren: true, collapsed: true })
    expect(items[1]).toMatchObject({ hasChildren: false, collapsed: false })
  })

  it('renders children indented once the parent is expanded', () => {
    const items = flattenSessionGroups([row('a'), row('a1', 'a')], new Set(['a']))
    expect(items.map((item) => item.session.sessionId)).toEqual(['a', 'a1'])
    expect(items[0].collapsed).toBe(false)
    expect(items[1].child).toBe(true)
  })

  it('hides idle and active children while their parent stays collapsed', () => {
    const items = flattenSessionGroups([row('a'), row('a1', 'a'), row('a2', 'a')], NONE, 'a2')
    expect(items.map((item) => item.session.sessionId)).toEqual(['a'])
    expect(items[0].collapsed).toBe(true)
  })

  it('leaves a childless parent without a toggle', () => {
    const [item] = flattenSessionGroups([row('a')], NONE)
    expect(item).toMatchObject({ hasChildren: false, collapsed: false })
  })
})

describe('pinning does not reorder a project list', () => {
  // Desktop surfaces pins in its cross-project Pinned section only; an expanded
  // project keeps the host's recency order. The drawer does the same.
  it('leaves a pinned group in its host-given position', () => {
    const rows: SessionListRow[] = [row('a'), { ...row('b'), isPinned: true }, row('c')]
    expect(groupSessionRows(rows).map((group) => group.parent.sessionId)).toEqual(['a', 'b', 'c'])
  })

  it('keeps a pinned child under its parent', () => {
    const rows: SessionListRow[] = [row('a'), { ...row('a1', 'a'), isPinned: true }, row('b')]
    const items = flattenSessionGroups(rows, new Set(['a']))
    expect(items.map((item) => item.session.sessionId)).toEqual(['a', 'a1', 'b'])
  })
})


describe('reveal limit', () => {
  const many = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map((id) => row(id))

  it('counts groups, not rows, so a page of children does not fill the list', () => {
    // Six groups, ten rows: the limit must let all six through.
    const rows = [row('a'), row('a1', 'a'), row('a2', 'a'), row('b'), row('b1', 'b'),
      row('c'), row('d'), row('e'), row('f'), row('g')]
    const items = flattenSessionGroups(rows, new Set(['a', 'b']), null, 6)
    expect(items.filter((item) => !item.child).map((item) => item.session.sessionId))
      .toEqual(['a', 'b', 'c', 'd', 'e', 'f'])
    // The expanded children ride along with their parent rather than costing slots.
    expect(items.map((item) => item.session.sessionId))
      .toEqual(['a', 'a1', 'a2', 'b', 'b1', 'c', 'd', 'e', 'f'])
  })

  it('holds back everything past the limit', () => {
    expect(visibleSessionGroups(groupSessionRows(many), 6).map((group) => group.parent.sessionId))
      .toEqual(['a', 'b', 'c', 'd', 'e', 'f'])
  })

  it('appends the group holding the active session rather than promoting it', () => {
    const groups = visibleSessionGroups(groupSessionRows(many), 6, 'h')
    expect(groups.map((group) => group.parent.sessionId)).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'h'])
  })

  it('reaches the active session through its parent group', () => {
    const rows = [...many, row('h1', 'h')]
    const groups = visibleSessionGroups(groupSessionRows(rows), 6, 'h1')
    expect(groups.map((group) => group.parent.sessionId)).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'h'])
  })

  it('is unbounded when no limit is given', () => {
    expect(visibleSessionGroups(groupSessionRows(many)).length).toBe(8)
  })
})

describe('sessionListChanges', () => {
  it('reads the changes in a mixed batch in order', () => {
    expect(sessionListChanges([
      { type: 'content_delta', sessionId: 's1' },
      { type: 'session_list_changed', projectPath: '/repo', environmentId: 'desk' },
      { type: 'status_change', sessionId: 's1' },
      { type: 'session_list_changed', projectPath: '/other', remove: 's2' },
    ])).toEqual([
      { projectPath: '/repo', environmentId: 'desk' },
      { projectPath: '/other', delta: { remove: 's2' } },
    ])
  })

  it('normalizes a pushed row the way a page read does, whichever host sent it', () => {
    const [desktop, node] = sessionListChanges([
      { type: 'session_list_changed', projectPath: '/repo', upsert: { sessionId: 'a', title: 'A', provider: 'codex', lastActiveAt: '2026-12-10T00:00:00.000Z', unread: true } },
      { type: 'session_list_changed', projectPath: '/repo', upsert: { sessionId: 'b', title: 'B', harnessId: 'claude', updatedAt: 1_765_324_800_000, isSettled: true } },
    ])
    expect(desktop?.delta).toEqual({ upsert: { sessionId: 'a', title: 'A', provider: 'codex', lastActiveAt: '2026-12-10T00:00:00.000Z', isUnseen: true } })
    expect(node?.delta).toEqual({ upsert: { sessionId: 'b', title: 'B', provider: 'claude', lastActiveAt: new Date(1_765_324_800_000).toISOString(), isSettled: true } })
  })

  it('ignores malformed frames, and re-reads on a change whose row is unusable', () => {
    expect(sessionListChanges([
      null,
      'not an event',
      { type: 'session_list_changed' },
      { type: 'session_list_changed', projectPath: 42 },
      { type: 'session_list_changed', projectPath: '/repo', upsert: { title: 'no id' }, remove: '' },
    ])).toEqual([{ projectPath: '/repo' }])
  })
})

const at = (sessionId: string, day: number, parentSessionId?: string): SessionListRow => ({
  ...row(sessionId, parentSessionId),
  lastActiveAt: `2026-12-${String(day).padStart(2, '0')}T00:00:00.000Z`,
})

describe('sortSessionRows', () => {
  it('orders groups by their latest row and keeps a parent ahead of its children', () => {
    const rows = [at('old', 1), at('parent', 2), at('child', 9, 'parent'), at('mid', 5)]
    expect(sortSessionRows(rows).map((item) => item.sessionId)).toEqual(['parent', 'child', 'mid', 'old'])
  })

  it('keeps the current order of rows that tie', () => {
    const rows = [at('b', 3), at('a', 3)]
    expect(sortSessionRows(rows).map((item) => item.sessionId)).toEqual(['b', 'a'])
  })
})

describe('applySessionListDelta', () => {
  const list = { rows: [at('a', 9), at('b', 5), at('c', 2)], total: 3, revision: 4 }
  const ids = (value: { rows: SessionListRow[] }) => value.rows.map((item) => item.sessionId)

  it('moves a row that gained a user message to the top, keeping the count', () => {
    const next = applySessionListDelta(list, { upsert: at('c', 10) })
    expect(ids(next)).toEqual(['c', 'a', 'b'])
    expect(next).toMatchObject({ total: 3, revision: 4 })
  })

  it('adds a new session and counts it', () => {
    const next = applySessionListDelta(list, { upsert: at('new', 11) })
    expect(ids(next)).toEqual(['new', 'a', 'b', 'c'])
    expect(next.total).toBe(4)
  })

  it('replaces a renamed row in place', () => {
    const next = applySessionListDelta(list, { upsert: { ...at('b', 5), title: 'Renamed' } })
    expect(ids(next)).toEqual(['a', 'b', 'c'])
    expect(next.rows[1]?.title).toBe('Renamed')
  })

  it('removes a row and uncounts it, and ignores one it never held', () => {
    const next = applySessionListDelta(list, { remove: 'b' })
    expect(ids(next)).toEqual(['a', 'c'])
    expect(next.total).toBe(2)
    expect(applySessionListDelta(list, { remove: 'unknown' })).toBe(list)
  })

  // Paging still owes rows past the window; one that sorts after them is for paging to bring.
  it('leaves a partly loaded list alone for a row that sorts past what is loaded', () => {
    const partial = { ...list, total: 10 }
    expect(applySessionListDelta(partial, { upsert: at('older', 1) })).toBe(partial)
    expect(ids(applySessionListDelta(partial, { upsert: at('newer', 12) }))).toEqual(['newer', 'a', 'b', 'c'])
  })

  // Host pages count listed rows; the next page's offset must too.
  it('keeps a row that became settled until the next read but leaves it out of the count', () => {
    const settled = applySessionListDelta(list, { upsert: { ...at('b', 5), isSettled: true } })
    expect(ids(settled)).toEqual(['a', 'b', 'c'])
    expect(settled.total).toBe(2)
    expect(applySessionListDelta(settled, { remove: 'b' }).total).toBe(2)
    expect(applySessionListDelta(settled, { upsert: at('b', 5) }).total).toBe(3)
    expect(applySessionListDelta(list, { upsert: { ...at('elsewhere', 12), isSettled: true } })).toBe(list)
  })
})

it('promotes pending groups ahead of recency, like the desktop sidebar', () => {
  const rows = [
    { sessionId: 'first', title: 'First' },
    { sessionId: 'parent', title: 'Parent' },
    { sessionId: 'child', title: 'Needs input', parentSessionId: 'parent', pendingCount: 1 },
  ]
  expect(flattenSessionGroups(rows, new Set(), null, 1).map(item => item.session.sessionId))
    .toEqual(['parent', 'child'])
})

it('hides unseen children when their group is collapsed while still prioritizing the parent', () => {
  const rows = [row('first'), row('parent'), { ...row('unread', 'parent'), isUnseen: true }]
  expect(flattenSessionGroups(rows, NONE, null, 1).map(item => item.session.sessionId))
    .toEqual(['parent'])
})

it('hides a running child while its group is collapsed while still prioritizing the parent', () => {
  const rows = [row('first'), row('parent'), { ...row('running', 'parent'), status: 'streaming' }]
  expect(flattenSessionGroups(rows, NONE, null, 1).map(item => item.session.sessionId))
    .toEqual(['parent'])
})

describe('attention partition', () => {
  it('puts live, pending and unseen groups in attention, in host order', () => {
    const groups = groupSessionRows([
      row('idle-a'),
      { ...row('pending'), pendingCount: 1 },
      row('idle-b'),
      { ...row('unread'), isUnseen: true },
      { ...row('running'), status: 'streaming' },
    ])
    const sections = partitionSessionGroups(groups)
    expect(sections.attention.map((group) => group.parent.sessionId)).toEqual(['pending', 'unread', 'running'])
    expect(sections.normal.map((group) => group.parent.sessionId)).toEqual(['idle-a', 'idle-b'])
  })

  it('shows only pending-input groups while the project is collapsed', () => {
    const groups = groupSessionRows([
      row('idle'),
      { ...row('pending'), pendingCount: 2 },
      { ...row('unread'), isUnseen: true },
      { ...row('running'), status: 'streaming' },
    ])
    expect(visibleSessionGroups(groups, 0).map((group) => group.parent.sessionId))
      .toEqual(['pending'])
  })

  it('drops the active session while a project is collapsed', () => {
    const groups = groupSessionRows([row('idle'), { ...row('pending'), pendingCount: 1 }, row('current')])
    expect(visibleSessionGroups(groups, 0, 'current').map((group) => group.parent.sessionId))
      .toEqual(['pending'])
    const items = flattenSessionGroups([{ ...row('pending'), pendingCount: 1 }, row('current', 'pending')], new Set(), 'current', 0)
    expect(items.map((item) => item.session.sessionId)).toEqual(['pending'])
  })
})

describe('scheduled partition', () => {
  const scheduled = (id: string, sendAt: number): SessionListRow => ({ ...row(id), scheduledSendAt: sendAt })

  it('lists armed sends after attention, soonest first, ahead of the reveal limit', () => {
    const groups = groupSessionRows([
      ...Array.from({ length: 6 }, (_, index) => row(`idle-${index}`)),
      scheduled('later', 2_000),
      { ...row('running'), status: 'streaming' },
      scheduled('sooner', 1_000),
    ])
    const sections = partitionSessionGroups(groups)
    expect(sections.scheduled.map((group) => group.parent.sessionId)).toEqual(['sooner', 'later'])
    expect(visibleSessionGroups(groups, 6).map((group) => group.parent.sessionId))
      .toEqual(['running', 'sooner', 'later', 'idle-0', 'idle-1', 'idle-2'])
  })

  it('keeps a live scheduled session in attention, and leaves non-pending scheduled out of a collapsed project', () => {
    const groups = groupSessionRows([
      { ...scheduled('both', 1_000), isUnseen: true },
      { ...scheduled('asking', 1_500), pendingCount: 1 },
      scheduled('queued', 2_000),
      row('idle'),
    ])
    expect(partitionSessionGroups(groups).attention.map((group) => group.parent.sessionId)).toEqual(['both', 'asking'])
    expect(visibleSessionGroups(groups, 0).map((group) => group.parent.sessionId)).toEqual(['asking'])
  })
})

describe('mergeActivityIntoRows', () => {
  it('overlays pending counts onto listed rows and inserts missing attention sessions', () => {
    const rows: SessionListRow[] = [row('listed'), row('other-project')]
    const merged = mergeActivityIntoRows(rows, {
      listed: {
        sessionId: 'listed', projectPath: '/repo', status: 'idle', pendingCount: 1, provider: 'codex',
      },
      missing: {
        sessionId: 'missing', projectPath: '/repo', status: 'idle', pendingCount: 1,
        title: 'Allow Bash?', provider: 'claude',
      },
      elsewhere: {
        sessionId: 'elsewhere', projectPath: '/other', status: 'idle', pendingCount: 1, title: 'Other',
      },
    }, ['/repo'])
    expect(merged.map((session) => session.sessionId)).toEqual(['missing', 'listed', 'other-project'])
    expect(merged[0]).toMatchObject({ title: 'Allow Bash?', pendingCount: 1, provider: 'claude' })
    expect(merged[1]?.pendingCount).toBe(1)
  })

  it('keeps the collaboration parent of a live session it inserts', () => {
    const merged = mergeActivityIntoRows([row('parent')], {
      child: { sessionId: 'child', projectPath: '/repo', status: 'streaming', pendingCount: 0, parentSessionId: 'parent' },
    }, ['/repo'])
    expect(groupSessionRows(merged).map(({ parent, children }) => [parent.sessionId, children.map((child) => child.sessionId)]))
      .toEqual([['parent', ['child']]])
  })

  it('keeps a session in a voice call live, listed or not', () => {
    const merged = mergeActivityIntoRows([row('listed')], {
      listed: { sessionId: 'listed', projectPath: '/repo', status: 'idle', pendingCount: 0, realtimeActive: true },
      voice: { sessionId: 'voice', projectPath: '/repo', status: 'idle', pendingCount: 0, realtimeActive: true, title: 'Call' },
    }, ['/repo'])
    expect(merged.map((session) => [session.sessionId, session.realtimeActive])).toEqual([['voice', true], ['listed', true]])
    expect(partitionSessionGroups(groupSessionRows(merged)).attention).toHaveLength(2)
  })

  it('inserts a running session the host has not paged in yet', () => {
    const merged = mergeActivityIntoRows([row('listed')], {
      listed: {
        sessionId: 'listed', projectPath: '/repo', status: 'idle', pendingCount: 0,
      },
      running: {
        sessionId: 'running', projectPath: '/repo', status: 'streaming', pendingCount: 0,
        title: 'Long running task',
      },
      idle: {
        sessionId: 'idle', projectPath: '/repo', status: 'idle', pendingCount: 0, title: 'Idle elsewhere',
      },
    }, ['/repo'])
    expect(merged.map((session) => session.sessionId)).toEqual(['running', 'listed'])
    expect(merged[0]).toMatchObject({ title: 'Long running task', status: 'streaming' })
  })

  it('leaves a row alone when the same session id is live in another project', () => {
    const listed = { ...row('shared'), provider: 'claude' as const }
    const merged = mergeActivityIntoRows([listed], {
      shared: { sessionId: 'shared', projectPath: '/desktop/repo', status: 'idle', pendingCount: 1, provider: 'acp-antigravity' },
    }, ['remote:node:/repo'])
    expect(merged).toEqual([listed])
  })
})

describe('listActivityPaths', () => {
  it('also accepts the bare path for a host-less list keyed apart from it', () => {
    expect(listActivityPaths('remote:node:/repo', '/repo')).toEqual(['remote:node:/repo', '/repo'])
    expect(listActivityPaths('remote:node:/repo', '/repo', 'node')).toEqual(['remote:node:/repo'])
    expect(listActivityPaths('/repo', '/repo')).toEqual(['/repo'])
  })
})

describe('projectListChanged', () => {
  it('spots the signal in a mixed batch and ignores malformed frames', () => {
    expect(projectListChanged([null, { type: 'content_delta', sessionId: 's1' }, { type: 'project_list_changed' }])).toBe(true)
    expect(projectListChanged([null, 'project_list_changed', { type: 'session_list_changed', projectPath: '/repo' }])).toBe(false)
  })
})

describe('environmentListChanged', () => {
  it('spots a machine coming up or going away and nothing else', () => {
    expect(environmentListChanged([null, { type: 'environment_list_changed', environmentId: 'desk' }])).toBe(true)
    expect(environmentListChanged([{ type: 'project_list_changed' }, 'environment_list_changed'])).toBe(false)
  })
})
