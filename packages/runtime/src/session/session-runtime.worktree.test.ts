/**
 * A session whose worktree checkout was deleted reads as removed, the way the
 * desktop host reports it, so clients withdraw the composer.
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { SessionRuntime, type LeaseGuard, type NodeSessionRecord, type SessionStore, type TurnRunner } from './session-runtime'
import { openNodeDatabase } from '../db'
import { EventLog } from './event-log'
import { sessionReadModel } from './read-model'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

const client = { clientSessionId: 'c1' }
const lease = { leaseId: 'l1', generation: 'g1' }

function setup(runner: TurnRunner = async () => ({ finalText: '', providerResume: null })) {
  const root = mkdtempSync(join(tmpdir(), 'node-worktree-'))
  roots.push(root)
  const worktree = join(root, 'worktree')
  mkdirSync(worktree)
  const rows = new Map<string, NodeSessionRecord>()
  const store: SessionStore = {
    loadAll: () => [...rows.values()].map((s) => structuredClone(s)),
    save: (s) => { rows.set(s.sessionId, structuredClone(s)) },
    delete: (id) => { rows.delete(id) },
  }
  const leases: LeaseGuard = { assertValid: () => {} }
  const db = openNodeDatabase(':memory:')
  const events = new EventLog(db, 'env-worktree')
  const runtime = new SessionRuntime(store, events, leases, 'env-worktree', runner, {
    readModel: sessionReadModel(db, events),
    projectPath: (projectId) => projectId === 'p' ? root : null,
  })
  const readWindow = (sessionId: string, includeState = true) =>
    runtime.readTranscriptWindow({ sessionId, includeState, read: (view) => view.state })
  const worktreeEvents = () => events.listAfter('0', 1000).filter((envelope) =>
    (envelope.payload as { event?: { type?: string } }).event?.type === 'worktree_missing')
  return { root, worktree, runtime, readWindow, worktreeEvents }
}

describe('SessionRuntime: deleted worktree', () => {
  it('reads a present worktree as it is', async () => {
    const { worktree, runtime, readWindow } = setup()
    const { sessionId } = runtime.create({ projectId: 'p', harnessId: 'claude', cwd: worktree })
    expect((await readWindow(sessionId))._worktreeRemoved).toBe(false)
    expect(runtime.load({ sessionId }).state._worktreeRemoved).toBe(false)
  })

  it('reads a deleted worktree as removed at the project root, without touching a stateless read', async () => {
    const { root, worktree, runtime, readWindow } = setup()
    const { sessionId } = runtime.create({ projectId: 'p', harnessId: 'claude', cwd: worktree })
    rmSync(worktree, { recursive: true })
    expect(await readWindow(sessionId)).toMatchObject({ _worktreeRemoved: true, cwd: root })
    expect(runtime.load({ sessionId }).state).toMatchObject({ _worktreeRemoved: true, cwd: root })
    expect(await readWindow(sessionId, false)).toEqual({})
    expect(runtime.load({ sessionId, includeState: false }).state).toEqual({})
  })

  it('never reads a project-root session as removed', async () => {
    const { root, runtime, readWindow } = setup()
    const { sessionId } = runtime.create({ projectId: 'p', harnessId: 'claude', cwd: root })
    expect((await readWindow(sessionId))._worktreeRemoved).toBe(false)
  })

  it('refuses every new turn once the worktree is gone', async () => {
    const { worktree, runtime } = setup()
    const { sessionId } = runtime.create({ projectId: 'p', harnessId: 'claude', cwd: worktree })
    rmSync(worktree, { recursive: true })
    await expect(runtime.send({ sessionId, text: 'hi', client, ...lease })).rejects.toMatchObject({ code: 'failed_precondition', message: expect.stringContaining('worktree was removed') })
    await expect(runtime.sendWithoutLease({ sessionId, text: 'wake', source: 'host' } as never)).rejects.toMatchObject({ code: 'failed_precondition', message: expect.stringContaining('worktree was removed') })
    expect(runtime.get(sessionId, { includeTranscript: true })?.transcript).toEqual([])
    await runtime.dispose()
  })

  it('records a reported removal once and stops the running turn', async () => {
    let release!: () => void
    let aborted = false
    const { worktree, root, runtime, readWindow, worktreeEvents } = setup(async ({ signal }) => {
      signal.addEventListener('abort', () => { aborted = true; release() }, { once: true })
      await new Promise<void>((resolve) => { release = resolve })
      return { finalText: '' }
    })
    const { sessionId } = runtime.create({ projectId: 'p', harnessId: 'claude', cwd: worktree })
    try {
      await runtime.send({ sessionId, text: 'long task', client, ...lease })
      expect(runtime.get(sessionId)?.status).toBe('streaming')
      rmSync(worktree, { recursive: true })
      await runtime.callOperation(sessionId, 'session.reportWorktreeRemoved', {})
      await runtime.callOperation(sessionId, 'session.reportWorktreeRemoved', {})
      expect(aborted).toBe(true)
      expect(runtime.get(sessionId)?.status).toBe('interrupted')
      expect(worktreeEvents()).toHaveLength(1)
      expect(await readWindow(sessionId)).toMatchObject({ _worktreeRemoved: true, cwd: root })
    } finally { release(); await runtime.dispose() }
  })

  it('ignores a report while the worktree is still there', async () => {
    const { worktree, runtime, worktreeEvents } = setup()
    const { sessionId } = runtime.create({ projectId: 'p', harnessId: 'claude', cwd: worktree })
    await expect(runtime.callOperation(sessionId, 'session.reportWorktreeRemoved', {})).resolves.toBeNull()
    expect(worktreeEvents()).toHaveLength(0)
    expect(runtime.servedOperations.has('session.reportWorktreeRemoved')).toBe(true)
  })
})
