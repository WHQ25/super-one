import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WindowViews } from '@superone/runtime/stream/delivery/window-views'
import type { AgentEvent, ChatMessage } from '@superone/shared/agent-types'
import type { TranscriptWindowRequest, TranscriptWindowResult } from '@superone/shared/environment/transcript-window'
import { conversation, textMessage } from '@superone/shared/transcript-window/window-fixtures'
import type { TranscriptWindowSync } from '@superone/shared/transcript-window/window-sync'

vi.mock('electron', () => ({
  safeStorage: { isEncryptionAvailable: () => false },
  app: { getPath: () => tmpdir() },
}))

import { EnvironmentHost } from './environment-host'
import { DESKTOP_WINDOW_BUDGET, loadRemoteTranscriptWindow, type DesktopWindowPatch } from './remote-transcript-window'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const target = { sessionId: 's', projectPath: '/proj', providerId: 'claude' }
const cursor = { sequence: '1', epoch: 'e', version: 1 }

type WindowRead = (request: TranscriptWindowRequest & { holder: string }) => Promise<TranscriptWindowResult>

/**
 * A desktop holding the tail of a 200-message session, and the node's own
 * held windows. `reply` answers each window read; the node holds the page
 * as soon as it serves it.
 */
async function hostWithWindow(reply: (served: TranscriptWindowResult) => Promise<TranscriptWindowResult>) {
  const dir = mkdtempSync(join(tmpdir(), 'eh-window-'))
  dirs.push(dir)
  const host = new EnvironmentHost(dir)
  const node = { messages: conversation(200), views: new WindowViews() }
  const serve: WindowRead = async (request) => ({
    ...node.views.serve({ sessionId: 's', holder: request.holder, messages: node.messages, request, budget: request.budget ?? DESKTOP_WINDOW_BUDGET }),
    sessionId: 's', schema: 1, state: {}, cursor,
  })
  const held = (await loadRemoteTranscriptWindow(serve, null, { sessionId: 's', viewport: { width: 350, height: 600 } })).held
  const raw = host as unknown as {
    remoteWindows: Map<string, TranscriptWindowSync>
    followedSessions: Map<string, Promise<{ input: typeof target; unfollow: () => void }>>
    resolveRemote: (connectionId: string) => unknown
    presentWindowPatch: (connectionId: string, input: typeof target, key: string, event: DesktopWindowPatch) => void
  }
  raw.remoteWindows.set('c:s', held)
  raw.followedSessions.set('c:s', Promise.resolve({ input: target, unfollow: () => {} }))
  raw.resolveRemote = () => ({
    gateway: {
      sessions: { transcriptWindow: async ({ session: _session, ...request }: { session: unknown } & TranscriptWindowRequest & { holder: string }) => reply(await serve(request)) },
      cachedDescriptor: { capabilities: { transcriptWindowHeader: true } },
      syncZone: () => null,
    },
    environmentId: 'env',
    connectionId: 'c',
  })
  const resyncs: unknown[] = []
  host.onRemoteSessionResync((session) => { resyncs.push(session) })
  const painted: AgentEvent[] = []
  host.setAgentEventSink((event) => { painted.push(event) })
  /** The node's next live patch for the desktop holder, as the session stream delivers it. */
  const livePatch = (message: ChatMessage) => {
    node.messages = [...node.messages, message]
    const [patch] = node.views.patches('s', node.messages)
    raw.presentWindowPatch('c', target, 'c:s', { type: 'transcript_window', holder: patch.holder, patch: patch.patch })
  }
  const pageOlder = () => host.openRemoteSession('c', { ...target, transcript: true, anchor: held.current.older!, direction: 'before' })
  return { host, held, livePatch, pageOlder, resyncs, painted }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

describe('live window patches while a page is read', () => {
  it('joins a patch based on the page the node served before the page reached main', async () => {
    const reply = deferred<TranscriptWindowResult>()
    let served: TranscriptWindowResult | null = null
    const { host, held, livePatch, pageOlder, resyncs, painted } = await hostWithWindow(async (page) => {
      served = page
      return reply.promise
    })
    const oldest = held.current.messages[0].index
    const paging = pageOlder()
    await vi.waitFor(() => expect(served).not.toBeNull())
    // Its order names the page rows main does not hold yet.
    livePatch(textMessage('m200', 'user', 'Sent while the page was on the wire'))
    expect(painted).toEqual([])
    reply.resolve(served!)
    const page = await paging
    expect(resyncs).toEqual([])
    expect(page.messages[0].id).not.toBe(`m${oldest}`)
    expect(page.messages.at(-1)?.id).toBe('m200')
    expect(page.transcriptWindow?.total).toBe(201)

    // With the page joined, later patches paint again.
    livePatch(textMessage('m201', 'assistant', 'Next'))
    expect(painted).toHaveLength(1)
    expect(painted[0]).toMatchObject({ type: 'transcript_window', rows: [{ id: 'm201' }] })
    expect(resyncs).toEqual([])
    host.dispose()
  })

  it('resyncs a patch that does not apply when no read is in flight', async () => {
    // The node serves the page, but its reply never reaches main.
    const { host, held, livePatch, pageOlder, resyncs, painted } = await hostWithWindow(async () => { throw new Error('socket lost') })
    await expect(pageOlder()).rejects.toThrow('socket lost')
    const before = held.current
    livePatch(textMessage('m200', 'user', 'New'))
    expect(resyncs).toEqual([{ connectionId: 'c', ...target }])
    expect(painted).toEqual([])
    expect(held.current).toBe(before)
    host.dispose()
  })

  it('keeps the held tail when a page is read again for bodies main lacks', async () => {
    let reads = 0
    const { host, held, livePatch, pageOlder, resyncs, painted } = await hostWithWindow(async (page) => {
      reads += 1
      if (reads > 1) return page
      // The first reply claims main holds the first row's bodies.
      const [first, ...rest] = page.messages
      return { ...page, messages: [{ ...first, fragments: first.fragments.map(({ body: _body, ...fragment }) => fragment) }, ...rest] }
    })
    const tail = held.current.messages.map((message) => message.id)
    const page = await pageOlder()
    expect(reads).toBe(2)
    expect(page.messages.slice(-tail.length).map((message) => message.id)).toEqual(tail)
    expect(page.messages.length).toBeGreaterThan(tail.length)

    livePatch(textMessage('m200', 'user', 'New'))
    expect(resyncs).toEqual([])
    expect(painted).toHaveLength(1)
    expect(painted[0]).toMatchObject({ type: 'transcript_window', rows: [{ id: 'm200' }] })
    host.dispose()
  })

  it('resyncs when the read fails with patches waiting', async () => {
    const reply = deferred<TranscriptWindowResult>()
    let served = false
    const { host, livePatch, pageOlder, resyncs } = await hostWithWindow(async () => {
      served = true
      return reply.promise
    })
    const paging = pageOlder()
    await vi.waitFor(() => expect(served).toBe(true))
    livePatch(textMessage('m200', 'user', 'New'))
    expect(resyncs).toEqual([])
    reply.reject(new Error('offline'))
    await expect(paging).rejects.toThrow('offline')
    await vi.waitFor(() => expect(resyncs).toEqual([{ connectionId: 'c', ...target }]))
    host.dispose()
  })
})
