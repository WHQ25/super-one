import { expect, jest, test } from '@jest/globals'
import { act, renderHook, waitFor } from '@testing-library/react-native'
import { createRef } from 'react'
import type { RelayClient } from '@superone/relay-client'
import type { ChatRuntime } from '../runtime'
import { useComposerSuggestions } from './use-composer-suggestions'
import { preloadHarnessResources } from '../harness-resource-cache'
import { createDefaultChatCoreSession } from '@superone/chat-core'

const resolveProject = async () => ({ environmentId: 'desk', projectId: 'p' })
function catalogClient() { return { resolveProject, rpc: jest.fn(async (_method: string) => ({ userSlashCommands: [{ name: 'clear' }] })) } }

/** Resolves `get_system_info` only when the test says so. */
function deferredClient() {
  let release: (() => void) | undefined
  const client = {
    resolveProject,
    rpc: jest.fn(async (method: string) => {
      if (method !== 'harness.systemInfo') return {}
      await new Promise<void>((resolve) => { release = resolve })
      return { userSlashCommands: [{ name: 'clear' }, { name: 'compact' }] }
    }),
  }
  return { client, release: () => release?.() }
}

/** The device cache, without the encrypted native store behind it. */
function memoryIconStore() {
  const values = new Map<string, string>()
  return {
    get: async (key: string) => values.get(key) ?? null,
    set: async (key: string, value: string) => { values.set(key, value) },
  }
}

test('prefers the current OpenCode session skill catalog and ignores another session', async () => {
  const hook = await renderHook(({ sessionId }: { sessionId: string }) => useComposerSuggestions({ current: null }, `opencode:${sessionId}`, {
    client: { current: null }, connected: false, projectPath: '/project', provider: 'opencode', sessionId, iconStore: memoryIconStore(),
  }), { initialProps: { sessionId: 'session-v2' } })
  await act(() => {
    hook.result.current.update('/review')
    hook.result.current.syncSessionCatalog({ sessionId: 'session-v2', session: { ...createDefaultChatCoreSession(),
      runtimeCapabilities: { harnessId: 'opencode', supportsQueuedSteer: true },
      sessionSlashCommands: [{ name: 'review', description: 'Native worktree skill', argumentHint: '', isSkill: true, skillId: 'skill_native' }],
    } })
  })
  expect(hook.result.current.slashHits[0]).toMatchObject({ name: 'review', isSkill: true, skillId: 'skill_native' })
  expect(hook.result.current.slashCatalogStatus).toBe('ready')
  await hook.rerender({ sessionId: 'other-session' })
  expect(hook.result.current.slashHits).toEqual([])
})

async function mount(client: unknown, runtime: ChatRuntime | null = null, connected = true, target: { sessionId?: string; worktreePath?: string } = {}) {
  const runtimeRef = createRef<ChatRuntime>() as { current: ChatRuntime | null }
  runtimeRef.current = runtime
  const clientRef = { current: client as RelayClient | null }
  // `renderHook` is async in RNTL 14, like `render`.
  const hook = await renderHook(({ connected }: { connected: boolean }) =>
    useComposerSuggestions(runtimeRef, 'device:/work/app::claude', {
      client: clientRef,
      connected,
      projectPath: '/work/app',
      provider: 'claude',
      ...target,
      iconStore: memoryIconStore(),
    }), { initialProps: { connected } },
  )
  return { ...hook, clientRef }
}

test('opens the overlay when the catalog lands after the user typed', async () => {
  // The old hook only recomputed on a keystroke, so a catalog that arrived one
  // moment late left the overlay empty until the next character.
  const { client, release } = deferredClient()
  const { result } = await mount(client)

  await act(async () => { result.current.update('/c') })
  expect(result.current.slashCatalogStatus).toBe('loading')
  expect(result.current.slashHits).toEqual([])

  await act(async () => { release() })
  await waitFor(() => expect(result.current.slashCatalogStatus).toBe('ready'))
  // Both are prefix hits; the shorter name wins on the length penalty.
  expect(result.current.slashHits.map((hit) => hit.name)).toEqual(['clear', 'compact'])
})

test('loads a catalog with no session, for the new-session landing', async () => {
  const client = catalogClient()
  const { result } = await mount(client)
  await act(async () => { result.current.update('/') })
  await waitFor(() => expect(result.current.slashCatalogStatus).toBe('ready'))
  // `/add-dir` and `/goal` ride along: the landing is exactly where the folders
  // a session will start with, and what it is being started for, are still
  // worth setting.
  expect(result.current.slashHits.map((hit) => hit.name)).toEqual(['clear', 'add-dir', 'goal'])
})

test('reports a catalog the host could not answer for', async () => {
  const client = { resolveProject, rpc: jest.fn(async () => { throw new Error('offline') }) }
  const { result } = await mount(client)
  await act(async () => { result.current.update('/') })
  await waitFor(() => expect(result.current.slashCatalogStatus).toBe('error'))
})

test('keeps the catalog load and its failure off screen until a slash is typed', async () => {
  // The load starts with every new session and harness switch; reported
  // unconditionally it flashed a "Loading commands…" strip above an empty input.
  const { client, release } = deferredClient()
  const { result } = await mount(client)
  expect(result.current.slashCatalogStatus).toBe('ready')
  await act(async () => { result.current.update('hello') })
  expect(result.current.slashCatalogStatus).toBe('ready')
  await act(async () => { result.current.update('/') })
  expect(result.current.slashCatalogStatus).toBe('loading')
  await act(async () => { result.current.dismissSlash() })
  expect(result.current.slashCatalogStatus).toBe('ready')
  await act(async () => { release() })
  await act(async () => { result.current.update('/c') })
  await waitFor(() => expect(result.current.slashHits.map((hit) => hit.name)).toEqual(['clear', 'compact']))
})

test('dismissing hides the overlay until the next edit re-arms it', async () => {
  const client = catalogClient()
  const { result } = await mount(client)

  await act(async () => { result.current.update('/c') })
  await waitFor(() => expect(result.current.slashHits).toHaveLength(1))

  await act(async () => { result.current.dismissSlash() })
  expect(result.current.slashHits).toEqual([])

  await act(async () => { result.current.update('/cl') })
  expect(result.current.slashHits).toHaveLength(1)
})

test('a toolbar slash inserts at the caret and opens the overlay', async () => {
  const client = catalogClient()
  const { result } = await mount(client)
  await waitFor(() => expect(client.rpc).toHaveBeenCalled())

  let value = ''
  await act(async () => { value = result.current.insertSnippet('/') })

  expect(value).toBe('/')
  await waitFor(() => expect(result.current.slashHits.map((hit) => hit.name)).toEqual(['clear', 'add-dir', 'goal']))
})

test('a draft the app rewrote does not re-open the overlay', async () => {
  const client = catalogClient()
  const { result } = await mount(client)

  await act(async () => { result.current.update('/c') })
  await waitFor(() => expect(result.current.slashHits).toHaveLength(1))
  await act(async () => { result.current.applyProgrammatic('/clear ') })
  expect(result.current.slashHits).toEqual([])
})

test('keeps matching once the draft grows a second line', async () => {
  const client = catalogClient()
  const { result } = await mount(client)

  await act(async () => { result.current.update('/cl\nand the diff') })
  await waitFor(() => expect(result.current.slashHits.map((hit) => hit.name)).toEqual(['clear']))
})


test('uses the connection-preloaded catalog without loading or another request', async () => {
  const client = catalogClient()
  await preloadHarnessResources(client, '/work/app', ['claude'])
  const { result } = await mount(client)
  await act(async () => { result.current.update('/c') })
  expect(result.current.slashCatalogStatus).toBe('ready')
  expect(result.current.slashHits.map((command) => command.name)).toEqual(['clear'])
  // Only the two preloaded harness resources; the `@` catalog is its own request.
  expect(client.rpc.mock.calls.filter(([method]) => method.startsWith('harness.'))).toHaveLength(2)
})

const mentionCatalog = {
  agentTargets: [{ ref: 'codex-review', slug: 'review', displayName: 'Code Reviewer' }],
  capabilityIds: ['browser', 'widget'],
  items: [
    { kind: 'miniapp', path: 'board', label: 'Board' },
    { kind: 'agent', path: 'reviewer', model: 'inherit' },
    { kind: 'desktop-app', path: 'com.apple.Safari', label: 'Safari' },
    { kind: 'file', path: 'src/nested.ts' },
    { kind: 'file', path: 'README.md' },
    { kind: 'directory', path: 'src', isDirectory: true },
  ],
}

function mentionClient() {
  return { resolveProject, rpc: jest.fn(async (method: string, payload: { path?: string } = {}, _options?: unknown): Promise<unknown> => {
    if (method === 'workspace.searchMentions') return mentionCatalog
    if (method === 'files.listDir') return { items: payload.path?.endsWith('/src')
      ? [{ name: 'nested.ts', isDirectory: false }]
      : [{ name: 'src', isDirectory: true }, { name: 'README.md', isDirectory: false }] }
    return {}
  }) }
}

test.each(['typed', 'native', 'toolbar'])('loads collaborators and miniapps on the first bare @ from %s', async (entry) => {
  const client = mentionClient()
  const { result } = await mount(client)
  await act(async () => {
    if (entry === 'native') result.current.updateNative('@', { start: 1, end: 1 }, false)
    else if (entry === 'toolbar') result.current.insertSnippet('@')
    else result.current.update('@')
  })
  await waitFor(() => expect(result.current.mentionSearch.loading).toBe(false))
  const items = result.current.mentionRows.map((row) => row.item)
  expect(items).toEqual(expect.arrayContaining([
    expect.objectContaining({ kind: 'agent-profile', path: 'codex-review' }),
    expect.objectContaining({ kind: 'miniapp', path: 'board' }),
    expect.objectContaining({ kind: 'agent', path: 'reviewer' }),
    expect.objectContaining({ kind: 'dir-entry', path: 'src', isDirectory: true }),
  ]))
  expect(items.filter((item) => item.path === 'README.md')).toHaveLength(1)
  expect(items.some((item) => item.path === 'src/nested.ts' || item.kind === 'desktop-app')).toBe(false)
  expect(result.current.mentionRows.find((row) => row.item.path === 'browser')?.disabled).toBeUndefined()
})

test('opens the first @ already matching the desktop, from the catalog fetched on connect', async () => {
  let answer: ((value: unknown) => void) | undefined
  const client = mentionClient()
  const rpc = client.rpc.getMockImplementation()!
  const { result } = await mount(client)
  await waitFor(() => expect(result.current.mentionRows).toEqual([]))
  await waitFor(() => expect(client.rpc).toHaveBeenCalledWith('workspace.searchMentions', expect.objectContaining({ query: '' }), { environmentId: 'desk' }))

  // The `@` search itself is still out; collaborators and switches are not waiting on it.
  client.rpc.mockImplementation((method, payload, options) => method === 'workspace.searchMentions'
    ? new Promise((resolve) => { answer = resolve }) : rpc(method, payload, options))
  await act(async () => { result.current.update('@') })
  const rows = result.current.mentionRows
  expect(rows.map((row) => row.item)).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'agent-profile', path: 'codex-review' })]))
  expect(rows.find((row) => row.item.path === 'browser')?.disabled).toBeUndefined()
  expect(rows.find((row) => row.item.path === 'computer')?.disabled).toBe(true)
  await act(async () => { answer?.(mentionCatalog) })
})

test('waits for the link instead of guessing, then asks', async () => {
  // The composer is usable before the client is dialled. That `@` used to show
  // a default list that the host's answer corrected a moment later.
  const { result, rerender, clientRef } = await mount(null, null, false)
  await act(async () => { result.current.update('@') })
  expect(result.current.mentionSearch).toEqual({ active: true, loading: true })
  expect(result.current.mentionRows).toEqual([])

  const client = mentionClient()
  clientRef.current = client as unknown as RelayClient
  await rerender({ connected: true })

  await waitFor(() => expect(result.current.mentionSearch.loading).toBe(false))
  expect(result.current.mentionRows.map((row) => row.item))
    .toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'agent-profile', path: 'codex-review' })]))
})

test('loads the slash catalog once the link comes up', async () => {
  const { result, rerender, clientRef } = await mount(null, null, false)
  await act(async () => { result.current.update('/') })
  expect(result.current.slashCatalogStatus).toBe('loading')

  clientRef.current = catalogClient() as unknown as RelayClient
  await rerender({ connected: true })

  await waitFor(() => expect(result.current.slashCatalogStatus).toBe('ready'))
  expect(result.current.slashHits.map((hit) => hit.name)).toContain('clear')
})

test('the toolbar @ opens the overlay even right after a word', async () => {
  const client = mentionClient()
  const { result } = await mount(client)
  await act(async () => { result.current.updateNative('检查', { start: 2, end: 2 }, false) })
  // The native editor places this itself; the fallback path goes through insertSnippet.
  expect(result.current.snippetAtCursor('@')).toBe(' @')

  let value = ''
  await act(async () => { value = result.current.insertSnippet('@') })

  expect(value).toBe('检查 @')
  expect(result.current.mentionQuery).toBe('')
  await waitFor(() => expect(result.current.mentionSearch.loading).toBe(false))
  expect(result.current.mentionRows.length).toBeGreaterThan(0)
})

test('loads the bare @ catalog through the active runtime and browses its worktree', async () => {
  const client = mentionClient()
  const runtime = {
    mentionRoot: '/work/review-tree',
    searchMentions: jest.fn(async (..._args: unknown[]) => mentionCatalog),
  }
  const { result } = await mount(client, runtime as unknown as ChatRuntime)
  await act(async () => { result.current.update('@') })
  await waitFor(() => expect(result.current.mentionSearch.loading).toBe(false))
  expect(runtime.searchMentions).toHaveBeenCalledWith('', {})
  expect(client.rpc).toHaveBeenCalledWith('files.listDir', expect.objectContaining({ path: '/work/review-tree' }), { environmentId: 'desk' })
  expect(result.current.mentionRows.some((row) => row.item.path === 'board')).toBe(true)
})

test.each([
  ['an open session', { sessionId: 'sid-phone' }],
  ['a draft worktree', { worktreePath: '/work/app-feat' }],
])('searches the checkout of %s, not whichever the host has active', async (_label, target) => {
  const client = mentionClient()
  const { result } = await mount(client, null, true, target)
  await act(async () => { result.current.update('@readme') })
  await waitFor(() => expect(result.current.mentionSearch.loading).toBe(false))
  const searches = client.rpc.mock.calls.filter(([method]) => method === 'workspace.searchMentions')
  expect(searches.map(([, payload]) => payload)).toEqual([
    expect.objectContaining({ query: '', ...target }),
    expect.objectContaining({ query: 'readme', ...target }),
  ])
})

test('falls back to an unscoped file search when the directory is missing', async () => {
  const client = {
    resolveProject,
    rpc: jest.fn(async (method: string, payload: { path?: string; query?: string } = {}) => {
      if (method === 'workspace.searchMentions') {
        if (payload.query === 'feat/') return { items: [{ kind: 'file', path: 'docs/features/composer.md' }] }
        return mentionCatalog
      }
      if (method === 'files.listDir') {
        if (payload.path?.endsWith('/feat')) return { items: [], error: 'ENOENT' }
        return { items: [{ name: 'src', isDirectory: true }, { name: 'README.md', isDirectory: false }] }
      }
      return {}
    }),
  }
  const { result } = await mount(client)
  await act(async () => { result.current.update('@feat/') })
  await waitFor(() => expect(result.current.mentionSearch.loading).toBe(false))
  const searches = client.rpc.mock.calls.filter(([method]) => method === 'workspace.searchMentions')
  expect(searches.map(([, payload]) => payload)).toEqual([
    expect.objectContaining({ query: '' }),
    expect.objectContaining({ query: 'feat/' }),
  ])
  expect((searches[1]?.[1] as { scopeDir?: string }).scopeDir).toBeUndefined()
  expect(result.current.mentionRows.map((row) => row.item.path)).toContain('docs/features/composer.md')
  expect(result.current.mentionSearch.error).toBeUndefined()
})

test('falls back to an unscoped search when a scoped query matches nothing', async () => {
  const client = {
    resolveProject,
    rpc: jest.fn(async (method: string, payload: { query?: string; scopeDir?: string } = {}) => {
      if (method === 'workspace.searchMentions') {
        if (payload.query === 'src/nope') return { items: [{ kind: 'file', path: 'src/nope-found.ts' }] }
        if (payload.scopeDir) return { items: [], appliedOptions: { scopeDir: true } }
        return mentionCatalog
      }
      return {}
    }),
  }
  const { result } = await mount(client)
  await act(async () => { result.current.update('@src/nope') })
  await waitFor(() => expect(result.current.mentionRows.some((row) => row.item.path === 'src/nope-found.ts')).toBe(true))
  const searches = client.rpc.mock.calls.filter(([method]) => method === 'workspace.searchMentions')
  expect(searches.map(([, payload]) => payload)).toEqual([
    expect.objectContaining({ query: '' }),
    expect.objectContaining({ query: 'nope', scopeDir: 'src/' }),
    expect.objectContaining({ query: 'src/nope' }),
  ])
  expect((searches[2]?.[1] as { scopeDir?: string }).scopeDir).toBeUndefined()
  expect(result.current.mentionRows.find((row) => row.item.path === 'src/nope-found.ts')?.label).toBe('src/nope-found.ts')
})

test('browses a nested directory without loading unrelated mention targets', async () => {
  const client = mentionClient()
  const { result } = await mount(client)
  await act(async () => { result.current.update('@src/') })
  await waitFor(() => expect(result.current.mentionSearch.loading).toBe(false))
  expect(result.current.mentionRows.map((row) => row.item.path)).toEqual(['src/nested.ts'])
  // The one search is the catalog fetched on connect, not one for this folder.
  expect(client.rpc.mock.calls.filter(([method]) => method === 'workspace.searchMentions')).toEqual([
    ['workspace.searchMentions', expect.objectContaining({ query: '' }), { environmentId: 'desk' }],
  ])
})

test('restores collaborators and miniapps when a breadcrumb returns to the root', async () => {
  const client = mentionClient()
  const { result } = await mount(client)
  await act(async () => { result.current.update('@src/') })
  await waitFor(() => expect(result.current.mentionSearch.loading).toBe(false))
  await act(async () => { result.current.insert({ kind: 'dir-entry', path: '', navigateTo: '' }) })
  await waitFor(() => expect(result.current.mentionSearch.loading).toBe(false))
  expect(result.current.mentionQuery).toBe('')
  expect(result.current.mentionRows.map((row) => row.item.path)).toEqual(expect.arrayContaining(['codex-review', 'board', 'src']))
})

test('reports a failed root catalog and reloads it on retry', async () => {
  const client = mentionClient()
  const rpc = client.rpc.getMockImplementation()!
  let failed = true
  client.rpc.mockImplementation(async (method, payload, options) => method === 'workspace.searchMentions' && failed
    ? { error: 'Host unavailable' } : rpc(method, payload, options))
  const { result } = await mount(client)
  await act(async () => { result.current.update('@') })
  await waitFor(() => expect(result.current.mentionSearch.error).toBe('Host unavailable'))
  failed = false
  await act(async () => { result.current.retry() })
  await waitFor(() => expect(result.current.mentionSearch.loading).toBe(false))
  expect(result.current.mentionSearch.error).toBeUndefined()
  expect(result.current.mentionRows.some((row) => row.item.path === 'board')).toBe(true)
})

test('@agent lists other machines, then a chosen machine\'s collaborators as chips carrying it', async () => {
  const client = mentionClient()
  const rpc = client.rpc.getMockImplementation()!
  client.rpc.mockImplementation(async (method, payload, options) => method === 'environment.agentMentionTargets'
    ? { environments: [{ environmentId: 'env-mbp', label: "25's MBP 16", agents: [
      { ref: 'codex-base', providerId: 'codex-base', harnessId: 'codex', slug: 'codex', aliases: ['gpt'], displayName: 'Codex', brandKey: 'codex', isBase: true },
    ] }] }
    : rpc(method, payload, options))
  const { result } = await mount(client)
  await act(async () => { result.current.update('@agent ') })
  await waitFor(() => expect(result.current.mentionSearch.loading).toBe(false))
  // A desktop project: the desktop answers for itself, and the portal owns the list.
  expect(client.rpc).toHaveBeenCalledWith('environment.agentMentionTargets', {})
  expect(result.current.mentionRows.map((row) => row.item)).toEqual([
    expect.objectContaining({ kind: 'agent-environment', label: "25's MBP 16", navigateTo: "agent 25's MBP 16 " }),
  ])

  await act(async () => { result.current.insert(result.current.mentionRows[0]!.item) })
  await waitFor(() => expect(result.current.mentionRows[0]?.item.kind).toBe('agent-profile'))
  expect(result.current.mentionRows.map((row) => row.item)).toEqual([
    expect.objectContaining({ path: 'codex-base@env-mbp', label: "Codex · 25's MBP 16" }),
  ])
})
