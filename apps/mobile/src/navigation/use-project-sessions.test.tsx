import { expect, test } from '@jest/globals'
import { renderHook, waitFor } from '@testing-library/react-native'
import type { RelayClient } from '@superone/relay-client'
import { WorkspaceListCache } from '../workspace-list-cache'
import { useProjectSessions } from './use-project-sessions'
import { SESSION_PAGE_SIZE } from './workspace-data'

type Row = { sessionId: string; title: string; isSettled?: boolean; isHidden?: boolean }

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
