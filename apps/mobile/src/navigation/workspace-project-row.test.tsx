import { beforeEach, expect, jest, test } from '@jest/globals'
import { useState } from 'react'
import { act, fireEvent, screen, waitFor } from '@testing-library/react-native'
import type { RelayClient } from '@superone/relay-client'
import type { SessionActivity } from '@superone/shared/session-activity'
import { renderWithTheme } from '../test-render'
import { SessionActivityContext } from './use-session-activity'
import { WorkspaceProjectRow, type WorkspaceProjectRowProps } from './workspace-project-row'
import type { SessionListRow } from '../session-list-state'
import { WorkspaceListCache } from '../workspace-list-cache'
import { resolveTestProject } from '../project-rpc.test-fixtures'

jest.mock('../ui/use-icon-motion', () => ({ useIconMotion: () => true }))

const seed: SessionListRow[] = [{ sessionId: 's1', title: 'Fix the drawer' }]
const noop = () => {}
const confirmed = () => Promise.resolve(true)
let cache = new WorkspaceListCache()
beforeEach(() => { cache = new WorkspaceListCache() })

const row = (overrides: Partial<WorkspaceProjectRowProps> = {}) => (
  <WorkspaceProjectRow
    client={null}
    cache={cache}
    project={{ path: '/repo', name: 'repo' }}
    expanded={false}
    onToggle={noop}
    seed={seed}
    activeSessionId={null}
    visible
    listRevision={0}
    onOpenSession={noop}
    onPinSession={confirmed}
    onSettleSession={confirmed}
    onDeleteSession={confirmed}
    {...overrides}
  />
)

test('the project heading keeps its chevron and offers new session and search behind a swipe', async () => {
  const onNewSession = jest.fn()
  const onSearch = jest.fn()
  const onToggle = jest.fn()
  await renderWithTheme(row({ onNewSession, onSearch, onToggle }))
  type Node = { props: Record<string, unknown>; parent: Node | null }
  let node: Node | null = screen.getByText('repo') as unknown as Node
  while (node && !node.props.onAccessibilityAction) node = node.parent
  const swipe = node!
  expect((swipe.props.accessibilityActions as Array<{ name: string }>).map((action) => action.name)).toEqual(['activate', 'new-session', 'search'])
  await act(async () => { fireEvent(swipe as never, 'accessibilityAction', { nativeEvent: { actionName: 'new-session' } }) })
  expect(onNewSession).toHaveBeenCalledTimes(1)
  await act(async () => { fireEvent(swipe as never, 'accessibilityAction', { nativeEvent: { actionName: 'search' } }) })
  expect(onSearch).toHaveBeenCalledTimes(1)
  await act(async () => { fireEvent(swipe as never, 'accessibilityAction', { nativeEvent: { actionName: 'activate' } }) })
  expect(onToggle).toHaveBeenCalledTimes(1)
})

test('does not mount a list for a project that has never been expanded', async () => {
  await renderWithTheme(row())
  expect(screen.getByText('repo')).toBeTruthy()
  expect(screen.queryByText('Fix the drawer')).toBeNull()
})

test('uses the same title and icon size as a session row', async () => {
  await renderWithTheme(row({ expanded: true }))
  expect(screen.getByText('repo')).toHaveStyle({ fontSize: 15 })
  expect(screen.getByText('Fix the drawer')).toHaveStyle({ fontSize: 15 })
  expect(screen.getByTestId('project-list-icon')).toHaveStyle({ width: 18, height: 18 })
  expect(screen.getByTestId('session-list-icon')).toHaveStyle({ width: 18, height: 18 })
})

test('shows a pending session and red corner dot under a collapsed project', async () => {
  const pending: SessionActivity = {
    sessionId: 'ask', projectPath: '/repo', status: 'idle', provider: 'codex',
    pendingCount: 1, pendingReason: { en: 'Allow Bash?', zh: '允许 Bash？' }, title: 'Needs input',
  }
  await renderWithTheme(
    <SessionActivityContext.Provider value={{ ask: pending }}>
      {row({ seed: [] })}
    </SessionActivityContext.Provider>,
  )
  expect(screen.getByText('Needs input')).toBeTruthy()
  expect(screen.getByText('Allow Bash?')).toBeTruthy()
  expect(screen.getByTestId('sidebar-attention-dot')).toBeTruthy()
})

test('hides a running session under a collapsed project and shows a green corner dot', async () => {
  const running: SessionActivity = {
    sessionId: 'run', projectPath: '/repo', status: 'streaming', provider: 'claude',
    pendingCount: 0, pendingReason: { en: null, zh: null }, title: 'Long running task',
  }
  const { rerender } = await renderWithTheme(
    <SessionActivityContext.Provider value={{ run: running }}>
      {row({ seed: [{ sessionId: 'idle', title: 'Idle session' }, { sessionId: 'run', title: 'Long running task' }] })}
    </SessionActivityContext.Provider>,
  )
  expect(screen.queryByText('Long running task')).toBeNull()
  expect(screen.queryByText('Idle session')).toBeNull()
  expect(screen.getByTestId('sidebar-running-dot')).toBeTruthy()
  expect(screen.queryByTestId('sidebar-attention-dot')).toBeNull()

  await rerender(
    <SessionActivityContext.Provider value={{ run: running }}>
      {row({ expanded: true, seed: [{ sessionId: 'idle', title: 'Idle session' }, { sessionId: 'run', title: 'Long running task' }] })}
    </SessionActivityContext.Provider>,
  )
  expect(screen.getByText('Long running task')).toBeTruthy()
  expect(screen.queryByTestId('sidebar-running-dot')).toBeNull()
})

test('hides an unseen session under a collapsed project and prefers a red dot over green', async () => {
  await renderWithTheme(
    <SessionActivityContext.Provider value={{
      run: {
        sessionId: 'run', projectPath: '/repo', status: 'streaming', provider: 'claude',
        pendingCount: 0, pendingReason: { en: null, zh: null }, title: 'Running session',
      },
      unread: {
        sessionId: 'unread', projectPath: '/repo', status: 'idle', provider: 'codex',
        pendingCount: 0, pendingReason: { en: null, zh: null }, title: 'Unseen completed session',
        isUnseen: true,
      },
    }}>
      {row({ seed: [{ sessionId: 'idle', title: 'Idle session' }, { sessionId: 'unread', title: 'Unseen completed session' }] })}
    </SessionActivityContext.Provider>,
  )
  expect(screen.queryByText('Unseen completed session')).toBeNull()
  expect(screen.queryByText('Running session')).toBeNull()
  expect(screen.queryByText('Idle session')).toBeNull()
  expect(screen.getByTestId('sidebar-attention-dot')).toBeTruthy()
  expect(screen.queryByTestId('sidebar-running-dot')).toBeNull()
})

test('shows the sessions once expanded', async () => {
  await renderWithTheme(row({ expanded: true }))
  expect(screen.getByText('Fix the drawer')).toBeTruthy()
})

test('reports expanded state on the project row', async () => {
  const { rerender } = await renderWithTheme(row())
  expect(screen.getByRole('button', { name: 'repo', expanded: false })).toBeTruthy()
  await rerender(row({ expanded: true }))
  expect(screen.getByRole('button', { name: 'repo', expanded: true })).toBeTruthy()
})

test('keeps the loaded list mounted across a collapse, so re-expanding costs no request', async () => {
  const { rerender } = await renderWithTheme(row({ expanded: true }))
  expect(screen.getByText('Fix the drawer')).toBeTruthy()

  await rerender(row({ expanded: false }))
  expect(screen.queryByText('Fix the drawer')).toBeNull()

  await rerender(row({ expanded: true }))
  expect(screen.getByText('Fix the drawer')).toBeTruthy()
})

test('keeps the seed and does not paint a dropped-transport error in the list', async () => {
  const request = jest.fn(() => Promise.reject(new Error('not connected')))
  await renderWithTheme(row({ expanded: true, client: { rpc: request, resolveProject: resolveTestProject } as unknown as RelayClient }))
  await waitFor(() => expect(request).toHaveBeenCalled())
  expect(screen.getByText('Fix the drawer')).toBeTruthy()
  expect(screen.queryByText(/not connected/i)).toBeNull()
})

test('still reports a host failure that is not a dropped transport', async () => {
  const request = jest.fn(() => Promise.reject(new Error('no such project')))
  await renderWithTheme(row({ expanded: true, client: { rpc: request, resolveProject: resolveTestProject } as unknown as RelayClient, seed: [] }))
  await waitFor(() => expect(screen.getByText('no such project')).toBeTruthy())
  expect(screen.getAllByText('no such project')).toHaveLength(1)
})

test('reports a settled read failure when the active list loaded', async () => {
  const request = jest.fn(async (method: string, _payload?: unknown, _options?: unknown) => {
    if (method === 'sessionList.settled') throw new Error('settled store offline')
    return { sessions: [{ sessionId: 's1', title: 'Fix the drawer' }], totalCount: 1 }
  })
  await renderWithTheme(row({ expanded: true, client: { rpc: request, resolveProject: resolveTestProject } as unknown as RelayClient, seed: [] }))
  expect(await screen.findByText('settled store offline')).toBeTruthy()
  expect(screen.getByText('Fix the drawer')).toBeTruthy()
})

test('shows the first read beside the project name, not inside the list', async () => {
  const request = jest.fn(() => new Promise(() => {}))
  await renderWithTheme(row({ expanded: true, client: { rpc: request, resolveProject: resolveTestProject } as unknown as RelayClient }))
  expect(screen.getByRole('button', { name: 'repo', expanded: true, busy: true })).toBeTruthy()
  expect(screen.getByTestId('project-list-loading')).toHaveStyle({ width: 18, height: 18 })
  expect(screen.queryByTestId('project-list-icon')).toBeNull()
  expect(screen.getByText('Fix the drawer')).toBeTruthy()
})

test('does not spin on a collapsed project', async () => {
  const request = jest.fn(() => new Promise(() => {}))
  await renderWithTheme(
    <SessionActivityContext.Provider value={{
      ask: {
        sessionId: 'ask', projectPath: '/repo', status: 'idle', provider: 'codex',
        pendingCount: 1, pendingReason: { en: 'Allow Bash?', zh: '允许 Bash？' }, title: 'Needs input',
      },
    }}>
      {row({ client: { rpc: request, resolveProject: resolveTestProject } as unknown as RelayClient })}
    </SessionActivityContext.Provider>,
  )
  await waitFor(() => expect(request).toHaveBeenCalled())
  expect(screen.queryByTestId('project-list-loading')).toBeNull()
})

const unfoldPlayed = () => JSON.stringify(screen.toJSON()).includes('"entering"')

test('lands an expansion nobody tapped already open, without the unfold', async () => {
  await renderWithTheme(row({ expanded: true }))
  expect(screen.getByText('Fix the drawer')).toBeTruthy()
  expect(unfoldPlayed()).toBe(false)
})

test('plays the unfold when the project row itself is tapped', async () => {
  function Toggling() {
    const [expanded, setExpanded] = useState(false)
    return row({ expanded, onToggle: () => setExpanded((open) => !open) })
  }
  await renderWithTheme(<Toggling />)
  await act(async () => { fireEvent.press(screen.getByRole('button', { name: 'repo' })) })
  expect(screen.getByText('Fix the drawer')).toBeTruthy()
  expect(unfoldPlayed()).toBe(true)
})

const answering = (rows: SessionListRow[]) => {
  const request = jest.fn(async (method: string) => method === 'sessionList.settled'
    ? { sessions: [], totalCount: 0 }
    : { sessions: rows, totalCount: rows.length })
  return { client: { rpc: request, resolveProject: resolveTestProject } as unknown as RelayClient, request }
}

const pageCalls = (request: { mock: { calls: ReadonlyArray<ReadonlyArray<unknown>> } }) =>
  request.mock.calls.filter((call) => call[0] === 'sessionList.page').length

test('updates the scheduled icon from a host list invalidation without reopening the drawer', async () => {
  const scheduled = { sessionId: 'h1', title: 'Scheduled review', scheduledSendAt: Date.UTC(2026, 8, 15, 10) }
  const { client, request } = answering([scheduled])
  const { rerender } = await renderWithTheme(row({ expanded: true, client, seed: [] }))
  await waitFor(() => expect(screen.getByTestId('session-scheduled-send')).toBeTruthy())

  request.mockResolvedValue({ sessions: [{ ...scheduled, scheduledSendAt: null }], totalCount: 1 })
  cache.invalidate('/repo')
  await rerender(row({ expanded: true, client, seed: [], listRevision: 1 }))
  await waitFor(() => expect(screen.queryByTestId('session-scheduled-send')).toBeNull())
  expect(screen.getByText('Scheduled review')).toBeTruthy()
})

test('reads past a page that ends inside a collaboration parent\'s children', async () => {
  const children = Array.from({ length: 60 }, (_, index) => ({ sessionId: `c${index}`, title: `Child ${index}`, parentSessionId: 'p' }))
  const hosted: SessionListRow[] = [{ sessionId: 'p', title: 'Parent' }, ...children, { sessionId: 'q', title: 'Next parent' }]
  const request = jest.fn(async (method: string, payload: { offset?: number; limit?: number }) => {
    if (method === 'sessionList.settled') return { sessions: [], totalCount: 0 }
    const offset = payload.offset ?? 0
    return { sessions: hosted.slice(offset, offset + (payload.limit ?? 30)), totalCount: hosted.length }
  })
  const client = { rpc: request, resolveProject: resolveTestProject } as unknown as RelayClient
  await renderWithTheme(row({ expanded: true, client, seed: [] }))
  await waitFor(() => expect(pageCalls(request)).toBe(3))
  await act(async () => { fireEvent.press(await screen.findByRole('button', { name: 'Show sessions started by Parent' })) })
  await act(async () => {
    fireEvent.scroll(screen.getByTestId('child-session-list-p'), {
      nativeEvent: { contentOffset: { y: 100000 }, contentSize: { height: 2400, width: 300 }, layoutMeasurement: { height: 144, width: 300 } },
    })
  })
  expect(screen.getByText('Child 59')).toBeTruthy()
  expect(screen.getByText('Next parent')).toBeTruthy()
  expect(pageCalls(request)).toBe(3)
})

test('nests a child the host has not listed yet under its parent and keeps it hidden until expanded', async () => {
  const running: SessionActivity = {
    sessionId: 'child', projectPath: '/repo', status: 'streaming', provider: 'claude', parentSessionId: 's1',
    pendingCount: 0, pendingReason: { en: null, zh: null }, title: 'Woken child',
  }
  await renderWithTheme(
    <SessionActivityContext.Provider value={{ child: running }}>
      {row({ expanded: true })}
    </SessionActivityContext.Provider>,
  )
  const toggle = screen.getByRole('button', { name: 'Show sessions started by Fix the drawer' })
  expect(toggle).toBeTruthy()
  expect(screen.queryByText('Woken child')).toBeNull()
  await act(async () => { fireEvent.press(toggle) })
  expect(screen.getByText('Woken child')).toBeTruthy()
})

const remountable = (mounted: boolean, overrides: Partial<WorkspaceProjectRowProps>) => <>{mounted ? row(overrides) : null}</>

test('a remount paints the cached list without a request or a spinner', async () => {
  const { client, request } = answering([{ sessionId: 'h1', title: 'From the host' }])
  const { rerender } = await renderWithTheme(remountable(true, { expanded: true, client, seed: [] }))
  await waitFor(() => expect(screen.getByText('From the host')).toBeTruthy())
  expect(pageCalls(request)).toBe(1)
  await rerender(remountable(false, { expanded: true, client, seed: [] }))
  expect(screen.queryByText('From the host')).toBeNull()

  await rerender(remountable(true, { expanded: true, client, seed: [] }))
  expect(screen.getByText('From the host')).toBeTruthy()
  expect(screen.queryByTestId('project-list-loading')).toBeNull()
  await act(async () => {})
  expect(pageCalls(request)).toBe(1)
})

test('a remount after the host invalidated this project re-reads in place', async () => {
  const { client, request } = answering([{ sessionId: 'h1', title: 'From the host' }])
  const { rerender } = await renderWithTheme(remountable(true, { expanded: true, client, seed: [] }))
  await waitFor(() => expect(pageCalls(request)).toBe(1))
  await rerender(remountable(false, { expanded: true, client, seed: [] }))

  cache.invalidate('/repo')
  await rerender(remountable(true, { expanded: true, client, seed: [], listRevision: 1 }))
  expect(screen.getByText('From the host')).toBeTruthy()
  expect(screen.queryByTestId('project-list-loading')).toBeNull()
  await waitFor(() => expect(pageCalls(request)).toBe(2))
})

test('a change in another project costs this one nothing', async () => {
  const { client, request } = answering([{ sessionId: 'h1', title: 'From the host' }])
  const { rerender } = await renderWithTheme(row({ expanded: true, client, seed: [] }))
  await waitFor(() => expect(pageCalls(request)).toBe(1))

  cache.invalidate('/elsewhere')
  await rerender(row({ expanded: true, client, seed: [], listRevision: 1 }))
  await act(async () => {})
  expect(pageCalls(request)).toBe(1)
})

test('a reconnect stales every list, so the next open re-reads it', async () => {
  const { client, request } = answering([{ sessionId: 'h1', title: 'From the host' }])
  const { rerender } = await renderWithTheme(row({ expanded: true, client, seed: [] }))
  await waitFor(() => expect(pageCalls(request)).toBe(1))

  cache.invalidateAll()
  await rerender(row({ expanded: true, client, seed: [], listRevision: 1 }))
  await waitFor(() => expect(pageCalls(request)).toBe(2))
})

test('a collapsed list does not chase an invalidation until it is opened', async () => {
  const { client, request } = answering([{ sessionId: 'h1', title: 'From the host' }])
  const { rerender } = await renderWithTheme(row({ expanded: true, client, seed: [] }))
  await waitFor(() => expect(pageCalls(request)).toBe(1))

  await rerender(row({ expanded: false, client, seed: [] }))
  cache.invalidate('/repo')
  await rerender(row({ expanded: false, client, seed: [], listRevision: 1 }))
  await act(async () => {})
  expect(pageCalls(request)).toBe(1)

  await rerender(row({ expanded: true, client, seed: [], listRevision: 1 }))
  await waitFor(() => expect(pageCalls(request)).toBe(2))
})

test('a seed left standing by a failed read is not remembered as a read', async () => {
  const request = jest.fn(() => Promise.reject(new Error('not connected')))
  const client = { rpc: request, resolveProject: resolveTestProject } as unknown as RelayClient
  const { rerender } = await renderWithTheme(remountable(true, { expanded: true, client }))
  await waitFor(() => expect(pageCalls(request)).toBe(1))
  await rerender(remountable(false, { expanded: true, client }))

  await rerender(remountable(true, { expanded: true, client }))
  await waitFor(() => expect(pageCalls(request)).toBe(2))
})

test('folds a project\'s settled sessions until the heading is opened', async () => {
  const request = jest.fn(async (method: string) => method === 'sessionList.settled'
    ? { sessions: [{ sessionId: 'done', title: 'Finished thread', isSettled: true }], totalCount: 4 }
    : { sessions: [{ sessionId: 's1', title: 'Fix the drawer' }], totalCount: 1 })
  const client = { rpc: request, resolveProject: resolveTestProject } as unknown as RelayClient
  await renderWithTheme(row({ expanded: true, client, seed: [] }))
  const heading = await screen.findByRole('button', { name: 'Settled, 4' })
  expect(screen.queryByText('Finished thread')).toBeNull()
  await act(async () => { fireEvent.press(heading) })
  expect(screen.getByText('Finished thread')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Settled, 4' })).toBeNull()
  await act(async () => { fireEvent.press(screen.getByRole('button', { name: 'Settled' })) })
  expect(screen.queryByText('Finished thread')).toBeNull()
})

test('does not ask for settled sessions while the project is collapsed', async () => {
  const request = jest.fn(async (_method: string) => ({ sessions: [], totalCount: 0 }))
  const client = { rpc: request, resolveProject: resolveTestProject } as unknown as RelayClient
  await renderWithTheme(row({ expanded: false, client }))
  await act(async () => {})
  expect(request.mock.calls.filter((call) => call[0] === 'sessionList.settled')).toHaveLength(0)
})

test('triggers project focus on long-press and session focus only for a parent with children', async () => {
  const onFocusProject = jest.fn()
  const onFocusSession = jest.fn()
  await renderWithTheme(row({
    expanded: true,
    seed: [
      { sessionId: 'p1', title: 'Parent task' },
      { sessionId: 'c1', title: 'Child task', parentSessionId: 'p1' },
      { sessionId: 's2', title: 'Solo task' },
    ],
    onFocusProject,
    onFocusSession,
  }))

  await act(async () => { fireEvent(screen.getByRole('button', { name: 'repo' }), 'longPress') })
  expect(onFocusProject).toHaveBeenCalledWith({ path: '/repo', name: 'repo' })

  await act(async () => { fireEvent(screen.getByText('Solo task'), 'longPress') })
  expect(onFocusSession).not.toHaveBeenCalled()

  await act(async () => { fireEvent(screen.getByText('Parent task'), 'longPress') })
  expect(onFocusSession).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'p1' }))
  // One arrow per parent row: the chevron expands children, focus is a long press.
  expect(screen.queryByTestId('session-focus-drill-p1')).toBeNull()
})

test('forwards remote environmentId to session RPCs and isolates cache from local path', async () => {
  cache.store('/repo', { rows: [{ sessionId: 'local-1', title: 'Local thread' }], total: 1, revision: 0 })
  const request = jest.fn(async (method: string, _payload?: unknown, _options?: unknown) => {
    if (method === 'project.list') return [{ projectId: 'proj-remote', path: '/repo', name: 'repo' }]
    if (method === 'session.list') return [{ sessionId: 'remote-1', title: 'Remote thread' }]
    if (method === 'session.listSettled') return { sessions: [], total: 0 }
    return []
  })
  const client = { environmentId: 'env-local', rpc: request, resolveProject: resolveTestProject } as unknown as RelayClient

  await renderWithTheme(row({
    expanded: true,
    client,
    seed: [],
    environmentId: 'env-remote',
    cacheKey: 'remote:node-1:/repo',
  }))

  await waitFor(() => expect(screen.getByText('Remote thread')).toBeTruthy())
  expect(screen.queryByText('Local thread')).toBeNull()
  expect(request).toHaveBeenCalledWith('session.list', { projectId: 'proj-remote', limit: 31, offset: 0, listedOnly: true }, { environmentId: 'env-remote' })
})
