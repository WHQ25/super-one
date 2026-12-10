import { expect, test } from '@jest/globals'
import { act, renderHook, waitFor } from '@testing-library/react-native'
import type { RelayClient } from '@superone/relay-client'
import { WorkspaceListCache } from '../workspace-list-cache'
import { useProjectSessions } from './use-project-sessions'
import { SESSION_PAGE_SIZE } from './workspace-data'

type Row = { sessionId: string; title: string; isSettled?: boolean; isHidden?: boolean; updatedAt?: number }

/** A node reached through the paired desktop: its `session.list` pages every row, settled ones included. */
function nodeClient(rows: Row[], failAfterFirst = false) {
  const offsets: number[] = []
  const client = {
    environmentId: 'desk',
    rpc: async (method: string, payload: { limit: number; offset: number }) => {
      if (method === 'project.list') return [{ projectId: 'p1', path: '/repo' }]
      if (method !== 'session.list') throw new Error(`unexpected ${method}`)
      offsets.push(payload.offset)
      if (failAfterFirst && offsets.length > 1) throw new Error('disconnected')
      return rows.slice(payload.offset, payload.offset + payload.limit)
    },
  } as unknown as RelayClient
  return { client, offsets }
}

const row = (id: string, extra: Partial<Row> = {}): Row => ({ sessionId: id, title: id, ...extra })

test('a node page of settled and hidden rows stays out of the list and paging continues past it', async () => {
  const settled = Array.from({ length: SESSION_PAGE_SIZE - 1 }, (_, index) => row(`settled-${index}`, { isSettled: true }))
  const { client, offsets } = nodeClient([...settled, row('hidden', { isHidden: true }), row('a'), row('b')])
  const cache = new WorkspaceListCache()
  const project = { path: '/repo', name: 'repo' }
  const { result } = await renderHook(() => useProjectSessions({ client, project, cache, environmentId: 'node' }))

  await waitFor(() => expect(result.current.items.map(item => item.session.sessionId)).toEqual(['a', 'b']))
  // The second read starts after every raw row of the first, not after the listed ones.
  expect(offsets).toEqual([0, SESSION_PAGE_SIZE])
  expect(result.current.loadedCount).toBe(SESSION_PAGE_SIZE + 2)
})

test('an offline page read is tried once, not in a loop', async () => {
  const settled = Array.from({ length: SESSION_PAGE_SIZE }, (_, index) => row(`settled-${index}`, { isSettled: true }))
  const { client, offsets } = nodeClient([...settled, row('a')], true)
  const cache = new WorkspaceListCache()
  const project = { path: '/repo', name: 'repo' }
  const { result } = await renderHook(() => useProjectSessions({ client, project, cache, environmentId: 'node' }))

  await waitFor(() => expect(offsets).toEqual([0, SESSION_PAGE_SIZE]))
  await waitFor(() => expect(result.current.loadingMore).toBe(false))
  await new Promise(resolve => setTimeout(resolve, 50))
  expect(offsets).toEqual([0, SESSION_PAGE_SIZE])
  expect(result.current.error).toBe('')
})

test('a node list that fits its loaded rows has no more to page, so no loading row comes back', async () => {
  const { client, offsets } = nodeClient([row('a'), row('b'), row('c')])
  const cache = new WorkspaceListCache()
  const project = { path: '/repo', name: 'repo' }
  const { result } = await renderHook(() => useProjectSessions({ client, project, cache, environmentId: 'node' }))

  await waitFor(() => expect(result.current.loaded).toBe(true))
  expect(result.current.hasMore).toBe(false)
  expect(offsets).toEqual([0])
})

test('a page read stranded by a re-armed list does not leave its loading row behind', async () => {
  const settled = Array.from({ length: SESSION_PAGE_SIZE }, (_, index) => row(`settled-${index}`, { isSettled: true }))
  let release: (() => void) | undefined
  const rows = [...settled, row('a')]
  const client = {
    environmentId: 'desk',
    rpc: async (method: string, payload: { limit: number; offset: number }) => {
      if (method === 'project.list') return [{ projectId: 'p1', path: '/repo' }]
      if (payload.offset > 0) await new Promise<void>(resolve => { release = resolve })
      return rows.slice(payload.offset, payload.offset + payload.limit)
    },
  } as unknown as RelayClient
  const project = { path: '/repo', name: 'repo' }
  const { result, rerender } = await renderHook(({ cache }: { cache: WorkspaceListCache }) => useProjectSessions({ client, project, cache, environmentId: 'node' }),
    { initialProps: { cache: new WorkspaceListCache() } })

  await waitFor(() => expect(result.current.loadingMore).toBe(true))
  await rerender({ cache: new WorkspaceListCache() })
  release?.()
  await waitFor(() => expect(result.current.loaded).toBe(true))
  await new Promise(resolve => setTimeout(resolve, 20))
  expect(result.current.loadingMore).toBe(false)
})

const DAY = 86_400_000

test('a pushed row patches the open list in place, without reading it again', async () => {
  const { client, offsets } = nodeClient([row('a', { updatedAt: 3 * DAY }), row('b', { updatedAt: 2 * DAY })])
  const cache = new WorkspaceListCache()
  const project = { path: '/repo', name: 'repo' }
  const { result } = await renderHook(() => useProjectSessions({ client, project, cache, environmentId: 'node' }))
  await waitFor(() => expect(result.current.loaded).toBe(true))

  await act(async () => {
    cache.applyDelta('/repo', { upsert: { sessionId: 'b', title: 'b', lastActiveAt: new Date(4 * DAY).toISOString() } }, 'node')
    cache.applyDelta('/repo', { upsert: { sessionId: 'new', title: 'new', lastActiveAt: new Date(5 * DAY).toISOString() } }, 'node')
  })
  expect(result.current.items.map(item => item.session.sessionId)).toEqual(['new', 'b', 'a'])
  await new Promise(resolve => setTimeout(resolve, 20))
  expect(offsets).toEqual([0])
  expect(cache.get('/repo', 'node')?.rows.map(item => item.sessionId)).toEqual(['new', 'b', 'a'])
})

test('a row pushed while the first page is in flight makes the list read once more', async () => {
  let release: (() => void) | undefined
  const offsets: number[] = []
  const client = {
    environmentId: 'desk',
    rpc: async (method: string, payload: { limit: number; offset: number }) => {
      if (method === 'project.list') return [{ projectId: 'p1', path: '/repo' }]
      offsets.push(payload.offset)
      if (offsets.length === 1) await new Promise<void>(resolve => { release = resolve })
      return offsets.length === 1 ? [row('a')] : [row('new'), row('a')]
    },
  } as unknown as RelayClient
  const cache = new WorkspaceListCache()
  const project = { path: '/repo', name: 'repo' }
  const { result } = await renderHook(() => useProjectSessions({ client, project, cache, environmentId: 'node' }))
  await waitFor(() => expect(release).toBeDefined())

  await act(async () => { cache.applyDelta('/repo', { upsert: { sessionId: 'new', title: 'new' } }, 'node') })
  await act(async () => { release?.() })
  await waitFor(() => expect(offsets).toEqual([0, 0]))
  await waitFor(() => expect(result.current.items.map(item => item.session.sessionId)).toEqual(['new', 'a']))
})
