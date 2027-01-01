/** @vitest-environment jsdom */
import { act, renderHook, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { appState, chatState, mockEnvironment, notifyChat, sessionFixtures, toastError } from './AppSidebar.test-setup'
import { ACTIVE_SESSION_PAGE_SIZE } from '@/lib/session-list-ops'
import { clearSessionActionPending, getSessionDeletePhase, isSessionSettlePending } from '@/lib/session-action-pending'
import { useSidebarSessions } from './use-sidebar-sessions'

const FOLDER = '/project-a'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

function setup() {
  const hostProjects = appState.recentFolders.map((folder) => ({
    ...folder, id: folder.path, lastOpened: folder.addedAt,
  }))
  return renderHook(() => useSidebarSessions({
    currentFolder: null, selectedHostConnectionId: 'local', hostProjects,
  }))
}

it('loads one non-settled page and appends the next page when asked', async () => {
  const rows = Array.from({ length: 150 }, (_, index) => ({
    sessionId: `root-${index}`, title: `Session ${index}`,
    lastActiveAt: '2026-03-02T00:00:00.000Z', messageCount: 1,
  }))
  sessionFixtures.byFolder[FOLDER] = rows
  const { result } = setup()
  await act(async () => { await result.current.loadFolderSessions(FOLDER, 'expand') })
  expect(result.current.folderSessions[FOLDER]).toHaveLength(ACTIVE_SESSION_PAGE_SIZE)
  expect(result.current.folderSessionsHasMore[FOLDER]).toBe(true)
  expect(mockEnvironment.listSessions.mock.calls.map((call) => call[2]?.offset)).toEqual([0])

  await act(async () => { await result.current.loadMoreFolderSessions(FOLDER) })
  expect(result.current.folderSessions[FOLDER]).toHaveLength(ACTIVE_SESSION_PAGE_SIZE * 2)
  expect(result.current.folderSessionsHasMore[FOLDER]).toBe(true)
  expect(mockEnvironment.listSessions).toHaveBeenLastCalledWith('local', FOLDER, {
    limit: ACTIVE_SESSION_PAGE_SIZE, offset: ACTIVE_SESSION_PAGE_SIZE, rootsOnly: true,
  })
})

it('loads one page of children when a parent is expanded and appends the next page', async () => {
  const children = Array.from({ length: 25 }, (_, index) => ({
    sessionId: `child-${index}`,
    parentSessionId: 'parent-0',
    title: `Child ${index}`,
    lastActiveAt: '2026-03-02T00:00:00.000Z',
    messageCount: 1,
  }))
  sessionFixtures.byFolder[FOLDER] = [
    { sessionId: 'parent-0', title: 'Parent', lastActiveAt: '2026-03-02T00:00:00.000Z', messageCount: 1 },
    ...children,
  ]
  const { result } = setup()
  await act(async () => { await result.current.loadFolderSessions(FOLDER, 'expand') })
  expect(result.current.folderSessions[FOLDER]?.map((row) => row.sessionId)).toEqual(['parent-0'])
  expect(result.current.folderSessions[FOLDER]?.[0]?.childCount).toBe(25)

  await act(async () => { await result.current.loadChildSessions(FOLDER, 'parent-0') })
  expect(result.current.folderChildSessions[FOLDER]?.['parent-0']).toHaveLength(ACTIVE_SESSION_PAGE_SIZE)
  expect(result.current.folderChildHasMore[FOLDER]?.['parent-0']).toBe(true)
  expect(mockEnvironment.listSessions).toHaveBeenCalledWith('local', FOLDER, {
    limit: ACTIVE_SESSION_PAGE_SIZE, offset: 0, parentSessionId: 'parent-0',
  })

  await act(async () => { await result.current.loadMoreChildSessions(FOLDER, 'parent-0') })
  expect(result.current.folderChildSessions[FOLDER]?.['parent-0']).toHaveLength(children.length)
  expect(result.current.folderChildHasMore[FOLDER]?.['parent-0']).toBe(false)
})

it('restarts an invalidated load at offset zero instead of appending the stale page', async () => {
  const rows = Array.from({ length: 40 }, (_, index) => ({
    sessionId: `root-${index}`, title: `Session ${index}`,
    lastActiveAt: '2026-03-02T00:00:00.000Z', messageCount: 1,
  }))
  sessionFixtures.byFolder[FOLDER] = rows
  const { result } = setup()
  await act(async () => { await result.current.loadFolderSessions(FOLDER, 'expand') })

  const stale = deferred<typeof rows>()
  mockEnvironment.listSessions.mockImplementationOnce(() => stale.promise)
  let refresh!: Promise<unknown>
  await act(async () => { refresh = result.current.loadFolderSessions(FOLDER, 'refresh') })
  await waitFor(() => expect(mockEnvironment.listSessions).toHaveBeenLastCalledWith('local', FOLDER, {
    limit: ACTIVE_SESSION_PAGE_SIZE, offset: 0, rootsOnly: true,
  }))
  const extra = { ...rows[0]!, sessionId: 'extra', title: 'Extra' }
  sessionFixtures.byFolder[FOLDER] = [extra, ...rows]
  await act(async () => {
    result.current.refreshFolderSessions(FOLDER)
    result.current.refreshFolderSessions(FOLDER)
  })
  await act(async () => { stale.resolve(rows.slice(0, ACTIVE_SESSION_PAGE_SIZE)); await refresh })

  const loaded = result.current.folderSessions[FOLDER]!
  expect(loaded.map((row) => row.sessionId)).toEqual(
    sessionFixtures.byFolder[FOLDER]!.slice(0, ACTIVE_SESSION_PAGE_SIZE).map((row) => row.sessionId),
  )
  expect(loaded[0]?.sessionId).toBe('extra')
  expect(new Set(loaded.map((row) => row.sessionId)).size).toBe(loaded.length)
  expect(mockEnvironment.listSessions.mock.calls.map((call) => call[2]?.offset)).toEqual([0, 0, 0])
})

it('keeps pages already revealed when a refresh re-reads the list', async () => {
  const rows = Array.from({ length: 25 }, (_, index) => ({
    sessionId: `root-${index}`, title: `Session ${index}`,
    lastActiveAt: '2026-03-02T00:00:00.000Z', messageCount: 1,
  }))
  sessionFixtures.byFolder[FOLDER] = rows
  const { result } = setup()
  await act(async () => { await result.current.loadFolderSessions(FOLDER, 'expand') })
  await act(async () => { await result.current.loadMoreFolderSessions(FOLDER) })
  expect(result.current.folderSessions[FOLDER]).toHaveLength(rows.length)
  expect(result.current.folderSessionsHasMore[FOLDER]).toBe(false)
  rows[0] = { ...rows[0]!, title: 'Renamed' }
  mockEnvironment.listSessions.mockClear()
  await act(async () => { await result.current.loadFolderSessions(FOLDER, 'refresh') })
  expect(result.current.folderSessions[FOLDER]?.map((row) => row.sessionId)).toEqual(
    rows.map((row) => row.sessionId),
  )
  expect(result.current.folderSessions[FOLDER]?.[0]?.title).toBe('Renamed')
  expect(mockEnvironment.listSessions.mock.calls.map((call) => call[2]?.offset)).toEqual([
    0, ACTIVE_SESSION_PAGE_SIZE,
  ])
})

it('pages settled sessions and appends the next page when asked', async () => {
  sessionFixtures.byFolder[FOLDER] = [
    { sessionId: 'live', title: 'Live', lastActiveAt: '2026-03-02T00:00:00.000Z', messageCount: 1 },
    ...Array.from({ length: 25 }, (_, index) => ({
      sessionId: `set-${index}`,
      title: `Settled ${index}`,
      lastActiveAt: '2026-03-01T00:00:00.000Z',
      messageCount: 1,
      isSettled: true,
    })),
  ]
  const { result } = setup()
  await act(async () => { await result.current.loadFolderSessions(FOLDER, 'expand') })
  await waitFor(() => expect(result.current.settledSessions).toHaveLength(20))
  expect(mockEnvironment.listSettledSessions).toHaveBeenCalledWith('local', {
    projectPath: FOLDER, limit: 20, offset: 0,
  })
  expect(result.current.settledCounts[FOLDER]).toBe(25)
  expect(result.current.settledHasMore[FOLDER]).toBe(true)

  await act(async () => { await result.current.loadMoreSettledSessions(FOLDER) })
  expect(result.current.settledSessions.map((row) => row.sessionId)).toEqual(
    Array.from({ length: 25 }, (_, index) => `set-${index}`),
  )
  expect(result.current.settledHasMore[FOLDER]).toBeUndefined()
  expect(result.current.settledCounts[FOLDER]).toBe(25)
  expect(mockEnvironment.listSettledSessions).toHaveBeenCalledWith('local', {
    projectPath: FOLDER, limit: 20, offset: 20,
  })
})

it('keeps the settled page when expanding again returns the same rows', async () => {
  sessionFixtures.byFolder[FOLDER] = [
    { sessionId: 'live', title: 'Live', lastActiveAt: '2026-03-02T00:00:00.000Z', messageCount: 1 },
    ...Array.from({ length: 25 }, (_, index) => ({
      sessionId: `set-${index}`,
      title: `Settled ${index}`,
      lastActiveAt: '2026-03-01T00:00:00.000Z',
      messageCount: 1,
      isSettled: true,
    })),
  ]
  const { result } = setup()
  await act(async () => { await result.current.loadFolderSessions(FOLDER, 'expand') })
  await waitFor(() => expect(result.current.settledSessions).toHaveLength(20))
  const first = result.current.settledSessions
  const calls = mockEnvironment.listSettledSessions.mock.calls.length
  await act(async () => { await result.current.loadFolderSessions(FOLDER, 'expand') })
  await waitFor(() => expect(mockEnvironment.listSettledSessions.mock.calls.length).toBeGreaterThan(calls))
  await act(async () => { await Promise.resolve() })
  expect(result.current.settledSessions).toBe(first)
})

it('shows settle as pending until the list refresh returns, and ignores a second click', async () => {
  sessionFixtures.byFolder[FOLDER] = [
    { sessionId: 'slow', title: 'Remote session', lastActiveAt: '2026-03-02T00:00:00.000Z', messageCount: 1 },
  ]
  clearSessionActionPending()
  const gate = deferred<void>()
  mockEnvironment.setSessionUiFlags.mockImplementationOnce(async () => { await gate.promise })
  const { result } = setup()
  await act(async () => { await result.current.loadFolderSessions(FOLDER, 'expand') })

  let flight!: Promise<void>
  act(() => { flight = result.current.handleSettleSession('slow', true, FOLDER) })
  expect(isSessionSettlePending(FOLDER, 'slow')).toBe(true)

  await act(async () => { await result.current.handleSettleSession('slow', true, FOLDER) })
  expect(mockEnvironment.setSessionUiFlags).toHaveBeenCalledTimes(1)

  gate.resolve()
  await act(async () => { await flight })
  expect(isSessionSettlePending(FOLDER, 'slow')).toBe(false)
})

it('keeps a deleting row listed until the host confirms, then drops it after the collapse', async () => {
  sessionFixtures.byFolder[FOLDER] = [
    { sessionId: 'doomed', title: 'Remote session', lastActiveAt: '2026-03-02T00:00:00.000Z', messageCount: 1 },
  ]
  clearSessionActionPending()
  const gate = deferred<void>()
  mockEnvironment.removeSession.mockImplementationOnce(async () => {
    await gate.promise
    sessionFixtures.byFolder[FOLDER] = []
  })
  const { result } = setup()
  await act(async () => { await result.current.loadFolderSessions(FOLDER, 'expand') })

  let flight!: Promise<void>
  act(() => { flight = result.current.executeDeleteSession({ sessionId: 'doomed', folderPath: FOLDER }) })
  expect(getSessionDeletePhase(FOLDER, 'doomed')).toBe('deleting')
  await act(async () => { await result.current.executeDeleteSession({ sessionId: 'doomed', folderPath: FOLDER }) })
  expect(mockEnvironment.removeSession).toHaveBeenCalledTimes(1)
  expect(result.current.folderSessions[FOLDER]?.map((row) => row.sessionId)).toContain('doomed')

  gate.resolve()
  await act(async () => { await flight })
  expect(result.current.folderSessions[FOLDER]?.map((row) => row.sessionId)).not.toContain('doomed')
  expect(getSessionDeletePhase(FOLDER, 'doomed')).toBeNull()
})

it('keeps the row and reports the error when the delete fails', async () => {
  sessionFixtures.byFolder[FOLDER] = [
    { sessionId: 'kept', title: 'Remote session', lastActiveAt: '2026-03-02T00:00:00.000Z', messageCount: 1 },
  ]
  clearSessionActionPending()
  toastError.mockClear()
  mockEnvironment.removeSession.mockRejectedValueOnce(new Error('node offline'))
  const { result } = setup()
  await act(async () => { await result.current.loadFolderSessions(FOLDER, 'expand') })

  await act(async () => { await result.current.executeDeleteSession({ sessionId: 'kept', folderPath: FOLDER }) })
  expect(toastError).toHaveBeenCalledWith('node offline')
  expect(getSessionDeletePhase(FOLDER, 'kept')).toBe('failed')
  expect(result.current.folderSessions[FOLDER]?.map((row) => row.sessionId)).toContain('kept')
  expect(chatState.removeSessionFromMemory).not.toHaveBeenCalledWith(FOLDER, 'kept')
})

it('clears the in-flight request after a failed load so a later refresh can recover', async () => {
  const { result } = setup()
  mockEnvironment.listSessions.mockRejectedValueOnce(new Error('disconnected'))
  await act(async () => { await result.current.loadFolderSessions(FOLDER, 'expand') })
  await act(async () => { await result.current.loadFolderSessions(FOLDER, 'refresh') })
  expect(result.current.folderSessions[FOLDER]).toMatchObject(sessionFixtures.byFolder[FOLDER])
  expect(mockEnvironment.listSessions).toHaveBeenCalledTimes(2)
})

it('coalesces a burst of project notices without rereading unrelated settled pages', async () => {
  let changed!: (projectPath?: string) => void
  vi.mocked(window.app.onSessionChanged).mockImplementation(callback => { changed = callback; return () => {} })
  const { result } = setup()
  await act(async () => {
    await result.current.loadFolderSessions(FOLDER, 'expand')
    await result.current.loadFolderSessions('/project-b', 'expand')
  })
  mockEnvironment.listSessions.mockClear()
  mockEnvironment.listSettledSessions.mockClear()
  mockEnvironment.listPinnedSessions.mockClear()
  await act(async () => { changed(FOLDER); changed(FOLDER); changed(FOLDER) })
  await waitFor(() => expect(mockEnvironment.listSettledSessions).toHaveBeenCalledTimes(1))
  expect(mockEnvironment.listSettledSessions).toHaveBeenCalledWith('local', expect.objectContaining({ projectPath: FOLDER }))
  expect(mockEnvironment.listPinnedSessions).toHaveBeenCalledTimes(1)
  expect(mockEnvironment.listSessions).toHaveBeenCalledTimes(1)
})

it('keeps other hosts’ pins intact without sending them local project refreshes', async () => {
  let changed!: (projectPath?: string) => void
  vi.mocked(window.app.onSessionChanged).mockImplementation(callback => { changed = callback; return () => {} })
  mockEnvironment.listPinnedSessions.mockImplementation(async id => [{
    sessionId: id, title: id, folderName: 'app', folderPath: id === 'local' ? FOLDER : 'remote:peer:/work',
    lastActiveAt: '2026-03-01T00:00:00.000Z', messageCount: 1, isPinned: true,
  }])
  const { result } = renderHook(() => useSidebarSessions({
    currentFolder: null, selectedHostConnectionId: 'local', hostProjects: [], pinnedConnectionIds: ['local', 'peer'],
  }))
  await waitFor(() => expect(result.current.pinnedSessions).toHaveLength(2))
  mockEnvironment.listPinnedSessions.mockClear()
  mockEnvironment.listPinnedSessions.mockResolvedValue([])
  act(() => changed(FOLDER))
  await waitFor(() => expect(mockEnvironment.listPinnedSessions).toHaveBeenCalled())
  expect(mockEnvironment.listPinnedSessions.mock.calls).toEqual([['local']])
  expect(result.current.pinnedSessions.map(row => row.sessionId)).toEqual(['peer'])
})

it('refreshes a phone-created voice session in another cached project without selecting it', async () => {
  let changed!: (projectPath?: string) => void
  vi.mocked(window.app.onSessionChanged).mockImplementation(callback => { changed = callback; return () => {} })
  const { result } = setup()
  await act(async () => { await result.current.loadFolderSessions(FOLDER, 'expand') })
  const voice = { sessionId: 'phone-voice', title: 'Voice conversation', provider: 'codex', lastActiveAt: '2026-10-10T00:00:00.000Z', messageCount: 0 }
  sessionFixtures.byFolder[FOLDER] = [voice, ...sessionFixtures.byFolder[FOLDER]]
  mockEnvironment.listSessions.mockClear()
  await act(async () => { changed(FOLDER) })
  await waitFor(() => expect(result.current.folderSessions[FOLDER][0]).toMatchObject(voice))
  expect(mockEnvironment.listSessions).toHaveBeenCalledWith('local', FOLDER, { limit: ACTIVE_SESSION_PAGE_SIZE, offset: 0, rootsOnly: true })
})

it("re-reads only the paired machine's project its list notice names", async () => {
  const REMOTE = 'remote:conn-b:/work/app'
  let changed!: (projectPath?: string) => void
  vi.mocked(window.app.onSessionChanged).mockImplementation(callback => { changed = callback; return () => {} })
  sessionFixtures.byFolder.p1 = [{ sessionId: 'b-own', title: 'New session', lastActiveAt: '2026-10-10T00:00:00.000Z', messageCount: 0 }]
  const { result } = renderHook(() => useSidebarSessions({
    currentFolder: null, selectedHostConnectionId: 'conn-b',
    hostProjects: [{ id: 'p1', path: REMOTE, name: 'app', addedAt: '2026-10-10T00:00:00.000Z', lastOpened: '2026-10-10T00:00:00.000Z' }],
  }))
  await act(async () => { await result.current.loadFolderSessions(FOLDER, 'expand') })
  await act(async () => { await result.current.loadFolderSessions(REMOTE, 'expand') })
  mockEnvironment.listSessions.mockClear()

  // B's window renames its session; B's `sessionList` notice names the project.
  sessionFixtures.byFolder.p1 = [{ ...sessionFixtures.byFolder.p1[0], title: 'Renamed on B' }]
  await act(async () => { changed(REMOTE) })
  await waitFor(() => expect(result.current.folderSessions[REMOTE][0]).toMatchObject({ sessionId: 'b-own', title: 'Renamed on B' }))
  expect(mockEnvironment.listSessions.mock.calls).toEqual([['conn-b', 'p1', { limit: ACTIVE_SESSION_PAGE_SIZE, offset: 0, rootsOnly: true }]])
})

it('keeps a cached folder quiet while a refresh is in flight', async () => {
  const { result } = setup()
  await act(async () => { await result.current.loadFolderSessions(FOLDER, 'expand') })
  const pending = deferred<typeof sessionFixtures.byFolder[typeof FOLDER]>()
  mockEnvironment.listSessions.mockImplementationOnce(() => pending.promise)
  let refresh!: Promise<unknown>
  await act(async () => { refresh = result.current.loadFolderSessions(FOLDER, 'refresh') })
  expect(result.current.loadingFolders[FOLDER]).toBeUndefined()
  await act(async () => { pending.resolve(sessionFixtures.byFolder[FOLDER]); await refresh })
  expect(result.current.loadingFolders[FOLDER]).toBeUndefined()
})

it('does not spin a local folder while its session list loads', async () => {
  const pending = deferred<typeof sessionFixtures.byFolder[typeof FOLDER]>()
  mockEnvironment.listSessions.mockImplementationOnce(() => pending.promise)
  const { result } = setup()
  let load!: Promise<unknown>
  await act(async () => { load = result.current.loadFolderSessions(FOLDER, 'expand') })
  expect(result.current.loadingFolders[FOLDER]).toBeUndefined()

  await act(async () => { pending.resolve(sessionFixtures.byFolder[FOLDER]); await load })
  expect(result.current.loadingFolders[FOLDER]).toBeUndefined()
})

it('reloads when the open session starts streaming and stays quiet when that turn ends', async () => {
  const hostProjects = appState.recentFolders.map((folder) => ({
    ...folder, id: folder.path, lastOpened: folder.addedAt,
  }))
  const { result } = renderHook(() => useSidebarSessions({
    currentFolder: FOLDER, selectedHostConnectionId: 'local', hostProjects,
  }))
  await waitFor(() => expect(result.current.folderSessions[FOLDER]).toHaveLength(1))
  mockEnvironment.listSessions.mockClear()

  const project = chatState.projectSessions[FOLDER] as {
    _activeSessionId: string
    _sessions: Record<string, { status: string }>
  }
  act(() => {
    project._sessions['sid-1'].status = 'streaming'
    notifyChat()
  })
  await waitFor(() => expect(mockEnvironment.listSessions).toHaveBeenCalled())
  await act(async () => { await Promise.resolve() })
  mockEnvironment.listSessions.mockClear()

  act(() => {
    project._sessions['sid-1'].status = 'idle'
    notifyChat()
  })
  await act(async () => { await Promise.resolve() })
  expect(mockEnvironment.listSessions).not.toHaveBeenCalled()

  act(() => {
    project._sessions['sid-2'] = { ...project._sessions['sid-1'], status: 'idle' }
    project._activeSessionId = 'sid-2'
    notifyChat()
  })
  await waitFor(() => expect(mockEnvironment.listSessions).toHaveBeenCalled())
})

it('marks a remote folder loading until its session list returns', async () => {
  const REMOTE = 'remote:conn-b:/work/app'
  const pending = deferred<typeof sessionFixtures.byFolder[typeof FOLDER]>()
  mockEnvironment.listSessions.mockImplementationOnce(() => pending.promise)
  const { result } = renderHook(() => useSidebarSessions({
    currentFolder: null, selectedHostConnectionId: 'conn-b',
    hostProjects: [{ id: 'p1', path: REMOTE, name: 'app', addedAt: '2026-10-10T00:00:00.000Z', lastOpened: '2026-10-10T00:00:00.000Z' }],
  }))
  let load!: Promise<unknown>
  await act(async () => { load = result.current.loadFolderSessions(REMOTE, 'expand') })
  expect(result.current.loadingFolders[REMOTE]).toBe(true)

  await act(async () => { pending.resolve(sessionFixtures.byFolder[FOLDER]); await load })
  expect(result.current.loadingFolders[REMOTE]).toBeUndefined()
})

it('settles all idle non-pinned sessions in a project and skips pinned and running ones', async () => {
  const { result } = setup()
  const sessions = [
    { sessionId: 'idle-1', title: 'Idle 1', lastActiveAt: '2026-10-10T00:00:00.000Z', messageCount: 1, provider: 'claude' as const },
    { sessionId: 'pinned-1', title: 'Pinned', lastActiveAt: '2026-10-10T00:00:00.000Z', messageCount: 1, provider: 'claude' as const, isPinned: true },
    { sessionId: 'running-1', title: 'Running', lastActiveAt: '2026-10-10T00:00:00.000Z', messageCount: 1, provider: 'claude' as const },
    { sessionId: 'parent-1', title: 'Parent', lastActiveAt: '2026-10-10T00:00:00.000Z', messageCount: 1, provider: 'claude' as const },
    { sessionId: 'idle-2', title: 'Idle 2', lastActiveAt: '2026-10-10T00:00:00.000Z', messageCount: 1, provider: 'claude' as const },
  ]
  mockEnvironment.listSessions.mockResolvedValue(sessions)
  mockEnvironment.setSessionUiFlags.mockClear()
  mockEnvironment.setSessionRead.mockClear()

  const project = chatState.projectSessions[FOLDER] as {
    _sessions: Record<string, { status: string; _parentSessionId?: string | null }>
  }
  project._sessions['running-1'] = { status: 'streaming' }
  project._sessions['child-1'] = { status: 'streaming', _parentSessionId: 'parent-1' }

  await act(async () => {
    await result.current.handleSettleAllIdleSessions(FOLDER)
  })

  expect(mockEnvironment.setSessionUiFlags).toHaveBeenCalledTimes(2)
  expect(mockEnvironment.setSessionUiFlags).toHaveBeenCalledWith('local', 'idle-1', { isSettled: true })
  expect(mockEnvironment.setSessionUiFlags).toHaveBeenCalledWith('local', 'idle-2', { isSettled: true })
  expect(mockEnvironment.setSessionRead).toHaveBeenCalledWith('local', 'idle-1', true)
  expect(mockEnvironment.setSessionRead).toHaveBeenCalledWith('local', 'idle-2', true)
})
