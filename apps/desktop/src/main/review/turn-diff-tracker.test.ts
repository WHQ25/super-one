import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentEvent, ChatMessage } from '@superone/shared/agent-types'
import type { SessionManagerImpl } from '../session/session-manager'
import { notifySessionSettled, notifySessionsDeleted } from '../session/session-list-watch'
import { memorySqlite } from '../test-utils/memory-sqlite'
import { MainPluginHost } from '../kernel/main-plugin-host'
import { createReviewMainPlugin, ReviewServiceToken } from './review-plugin'
import { ensureSessionTurnDiffsSchema, listTurnDiffs, loadSessionNetDiff } from './turn-diff-repo'
import * as git from './git-private-snapshot'

const state = vi.hoisted(() => ({ temp: '', getDb: vi.fn() }))
vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return { ...actual, tmpdir: () => state.temp || actual.tmpdir() }
})
vi.mock('electron', () => ({ ipcMain: { handle: vi.fn(), removeHandler: vi.fn() } }))
vi.mock('../db/database', () => ({ getDb: state.getDb }))

let host: MainPluginHost
let emit: (id: string, event: AgentEvent, replay?: boolean) => void
let cwd: string
let sid: string
let messages: ChatMessage[]
const realCapture = git.capturePrivateTreeSnapshot
let capture: ReturnType<typeof spyOnCapture>

function spyOnCapture() {
  return vi.spyOn(git, 'capturePrivateTreeSnapshot')
}

function mount() {
  host = new MainPluginHost()
  const sessionManager = {
    onAny(handler: typeof emit) {
      emit = handler
      return () => {}
    },
    getSession: () => ({ snapshot: { cwd, messages } }),
  } as unknown as SessionManagerImpl
  host.mount(createReviewMainPlugin({ sessionManager }))
}

beforeEach(() => {
  state.temp = mkdtempSync(join(tmpdir(), 'turn-review-'))
  cwd = join(state.temp, 'repo')
  mkdirSync(cwd)
  execFileSync('git', ['init', '-q'], { cwd })
  sid = randomUUID()
  messages = []
  const db = memorySqlite('CREATE TABLE sessions (id TEXT PRIMARY KEY)')
  db.prepare('INSERT INTO sessions VALUES (?)').run(sid)
  ensureSessionTurnDiffsSchema(db)
  state.getDb.mockReturnValue(db)
  capture = spyOnCapture()
  mount()
})

afterEach(async () => {
  await host.shutdown()
  vi.restoreAllMocks()
  state.getDb().close()
  rmSync(state.temp, { recursive: true, force: true })
  state.temp = ''
})

function start() {
  const message: ChatMessage = {
    id: randomUUID(), role: 'user', status: 'complete', createdAt: new Date().toISOString(),
    providerId: 'local', content: [{ type: 'text', text: 'edit' }],
  }
  messages.push(message)
  emit(sid, { type: 'user_message_appended', message })
}

function finish() {
  emit(sid, { type: 'message_complete', messageId: randomUUID() })
}

async function begin() {
  const index = capture.mock.calls.length
  start()
  await vi.waitFor(() => expect(capture.mock.results[index]).toBeDefined())
  await capture.mock.results[index].value
  return capture.mock.calls[index][1]
}

async function edit(file: string) {
  const dir = await begin()
  writeFileSync(join(cwd, file), file + '\n')
  finish()
  await vi.waitFor(() => expect(netPaths()).toContain(file))
  return dir
}

function netPaths() {
  return loadSessionNetDiff(sid)?.files.map((file) => file.path)
}

describe('session review after a new snapshot baseline', () => {
  it.each([false, true])('keeps earlier turns across restart (has HEAD: %s)', async (hasHead) => {
    if (hasHead) {
      execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.org',
        'commit', '-qm', 'initial', '--allow-empty'], { cwd })
    }
    await edit('first.txt')
    await host.shutdown()
    mount()
    await edit('second.txt')
    expect(listTurnDiffs(sid).map((turn) => turn.turnIndex)).toEqual([1, 2])
    expect(netPaths()).toEqual(['first.txt', 'second.txt'])
    expect(loadSessionNetDiff(sid)?.totalAdditions).toBe(2)
  })

  it('preserves tool edits when the first before-tree failed', async () => {
    capture.mockResolvedValueOnce(null)
    await begin()
    messages.push({
      ...messages[0], id: 'a1', role: 'assistant', content: [{
        type: 'tool_use', toolName: 'Edit', toolUseId: 'tool',
        input: JSON.stringify({ file_path: 'first.txt', old_string: 'old', new_string: 'new' }),
      }],
    })
    finish()
    await vi.waitFor(() => expect(netPaths()).toEqual(['first.txt']))
    await edit('second.txt')
    expect(netPaths()).toEqual(['first.txt', 'second.txt'])
  })

  it('ignores a stale summary when the session resumes during the previous final diff', async () => {
    const gate = Promise.withResolvers<void>()
    const realDiff = git.diffPrivateTrees
    const diff = vi.spyOn(git, 'diffPrivateTrees')
      .mockImplementationOnce(realDiff)
      .mockImplementationOnce(async (...args) => {
        await gate.promise
        return realDiff(...args)
      })
    try {
      await begin()
      writeFileSync(join(cwd, 'first.txt'), 'first')
      finish()
      await vi.waitFor(() => expect(diff).toHaveBeenCalledTimes(2))
      notifySessionSettled(sid)
      await edit('second.txt')
    } finally {
      gate.resolve()
    }
    await host.shutdown()
    expect(netPaths()).toEqual(['first.txt', 'second.txt'])
  })

  it('keeps the exact net when a live session reverts its own addition', async () => {
    await edit('first.txt')
    await begin()
    rmSync(join(cwd, 'first.txt'))
    finish()
    await vi.waitFor(() => expect(netPaths()).toEqual([]))
  })
})

describe('private review storage', () => {
  it('reclaims settled snapshots after persisting the last turn and supports resume', async () => {
    const dir = await begin()
    writeFileSync(join(cwd, 'first.txt'), 'first\n')
    notifySessionSettled(sid)
    expect(existsSync(dir)).toBe(true)
    finish()
    await vi.waitFor(() => expect(existsSync(dir)).toBe(false))
    expect(netPaths()).toEqual(['first.txt'])
    await edit('second.txt')
    expect(netPaths()).toEqual(['first.txt', 'second.txt'])
  })

  it('isolates resumed work from pending removal of the idle snapshot', async () => {
    const oldDir = await edit('first.txt')
    host.services.require(ReviewServiceToken).cleanupSession(sid)
    const newDir = await edit('second.txt')
    expect(oldDir).not.toBe(newDir)
    await vi.waitFor(() => expect(existsSync(oldDir)).toBe(false))
    expect(existsSync(newDir)).toBe(true)
    expect(netPaths()).toEqual(['first.txt', 'second.txt'])
  })

  it('cannot start a late capture if disposal wins the repository lookup', async () => {
    const repo = await git.resolveGitRepoInfo(cwd)
    const gate = Promise.withResolvers<git.GitRepoInfo | null>()
    const resolve = vi.spyOn(git, 'resolveGitRepoInfo').mockReturnValueOnce(gate.promise)
    start()
    await vi.waitFor(() => expect(resolve).toHaveBeenCalledOnce())
    host.services.require(ReviewServiceToken).cleanupSession(sid)
    gate.resolve(repo)
    await host.shutdown()
    expect(capture).not.toHaveBeenCalled()
    expect(readdirSync(state.temp)).toEqual(['repo'])
  })

  it('sweeps orphans on startup, preserving live processes, symlinks and unrelated folders', async () => {
    await host.shutdown()
    const snapshot = (id: string) => {
      const dir = join(state.temp, 'superone-review-snap-' + id)
      mkdirSync(join(dir, 'objects'), { recursive: true })
      return dir
    }
    const legacy = snapshot(sid)
    const otherProfile = snapshot(randomUUID())
    const stale = snapshot('v2-2147483647-' + randomUUID())
    const live = snapshot('v2-' + process.pid + '-' + randomUUID())
    const unrelated = snapshot('notes')
    const link = join(state.temp, 'superone-review-snap-' + randomUUID())
    symlinkSync(unrelated, link, 'junction')
    mount()
    await host.shutdown()
    expect([existsSync(stale), existsSync(legacy)]).toEqual([false, false])
    for (const kept of [live, unrelated, link, otherProfile]) expect(existsSync(kept)).toBe(true)
  })

  it('removes legacy snapshots on deletion even without a loaded session', async () => {
    const unloaded = randomUUID()
    const dir = join(state.temp, 'superone-review-snap-' + unloaded)
    mkdirSync(join(dir, 'objects'), { recursive: true })
    notifySessionsDeleted(['other', unloaded])
    await vi.waitFor(() => expect(existsSync(dir)).toBe(false))
  })

  it('does not persist a late turn after permanent deletion', async () => {
    const dir = await begin()
    writeFileSync(join(cwd, 'late.txt'), 'late')
    finish()
    notifySessionsDeleted([sid])
    await host.shutdown()
    expect(existsSync(dir)).toBe(false)
    expect(listTurnDiffs(sid)).toEqual([])
    expect(netPaths()).toBeUndefined()
  })

  it('bounds shutdown and stops late Git results from reopening the database', async () => {
    await begin()
    const gate = Promise.withResolvers<string | null>()
    capture.mockReturnValueOnce(gate.promise)
    finish()
    await vi.waitFor(() => expect(capture).toHaveBeenCalledTimes(2))
    vi.useFakeTimers()
    try {
      const closed = vi.fn()
      const closing = host.shutdown().then(closed)
      await vi.advanceTimersByTimeAsync(3000)
      expect(closed).toHaveBeenCalledOnce()
      state.getDb.mockClear()
      gate.resolve(null)
      await vi.advanceTimersByTimeAsync(0)
      await closing
      expect(state.getDb).not.toHaveBeenCalled()
    } finally {
      gate.resolve(null)
      vi.useRealTimers()
    }
  })

  it('waits for an unfinished capture before removing its directory on shutdown', async () => {
    const gate = Promise.withResolvers<void>()
    capture.mockImplementationOnce(async (repo, dir) => {
      await gate.promise
      return realCapture(repo, dir)
    })
    start()
    await vi.waitFor(() => expect(capture).toHaveBeenCalledOnce())
    const closing = host.shutdown()
    gate.resolve()
    await closing
    await capture.mock.results[0].value
    expect(readdirSync(state.temp)).toEqual(['repo'])
  })
})
