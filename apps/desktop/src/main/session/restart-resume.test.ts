import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RESTART_BACKGROUND_RESUME_MESSAGE, RESTART_RESUME_MESSAGE } from '@superone/runtime/session/restart-resume'

const db = vi.hoisted(() => ({ settleRestartedTurn: vi.fn() }))
vi.mock('../logger', () => ({ default: { info: vi.fn(), warn: vi.fn() } }))
vi.mock('../db/db-sessions', () => db)

import { continueAfterRestart, recordRestartResumes, settleAfterRestart } from './restart-resume'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  db.settleRestartedTurn.mockClear()
})

function recordPath(): string {
  const dir = mkdtempSync(join(tmpdir(), 'desktop-restart-resume-'))
  dirs.push(dir)
  return join(dir, 'restart-resume.json')
}

const DEFAULTS = { permissionMode: 'default' as const, sandboxMode: undefined }

function fakeSession(id: string, opts: { streaming?: boolean; providerSessionId?: string | null } = {}) {
  return {
    id,
    snapshot: { providerSessionId: opts.providerSessionId === undefined ? `provider-${id}` : opts.providerSessionId },
    isStreaming: vi.fn(() => opts.streaming ?? false),
    send: vi.fn(async (_request: unknown, delivery?: { onInputAccepted?: () => void }) => { delivery?.onInputAccepted?.() }),
  }
}

async function restart(sessions: unknown, filePath: string) {
  const record = settleAfterRestart(filePath)
  if (record) await continueAfterRestart(record, { sessions: sessions as never, resumeDefaults: () => DEFAULTS, retryDelayMs: 0 })
  return record
}

describe('restart resume', () => {
  it('settles the cut-off replies and continues each turn with a hidden wake', async () => {
    const path = recordPath()
    const running = fakeSession('running')
    const busyAgain = fakeSession('busy', { streaming: true })
    const blank = fakeSession('blank', { providerSessionId: null })
    recordRestartResumes({ streamingSessionIds: () => ['running', 'busy', 'blank'], backgroundSessionIds: () => [] } as never, path)
    expect(existsSync(path)).toBe(true)

    // After the restart nothing is live; sessions come back from the database.
    const sessions = {
      streamingSessionIds: () => [],
      getSession: vi.fn((id: string) => (id === 'busy' ? busyAgain : id === 'blank' ? blank : null)),
      resumeSession: vi.fn(() => running),
    }
    await restart(sessions, path)
    // Every recorded turn is settled before anything is sent.
    expect(db.settleRestartedTurn.mock.calls).toEqual([['running'], ['busy'], ['blank']])
    // Resumed with the same prefs a scheduled send would use.
    expect(sessions.resumeSession).toHaveBeenCalledWith('running', { ...DEFAULTS, passive: true })
    // Model-only: the transcript keeps no bubble for it.
    expect(running.send).toHaveBeenCalledWith(
      {
        content: RESTART_RESUME_MESSAGE,
        clientMessageId: expect.stringMatching(/^restart-resume:running:\d+$/),
        source: 'task-notification',
      },
      { onInputAccepted: expect.any(Function) },
    )
    // Already running again after launch: not nudged twice.
    expect(busyAgain.send).not.toHaveBeenCalled()
    // Cut off before its harness had a session: nothing to continue.
    expect(blank.send).not.toHaveBeenCalled()

    // The record is consumed: a second launch does nothing.
    running.send.mockClear()
    expect(await restart(sessions, path)).toBeNull()
    expect(running.send).not.toHaveBeenCalled()
  })

  it('tells a session between turns that the restart stopped its background work', async () => {
    const path = recordPath()
    const session = fakeSession('bg')
    recordRestartResumes({ streamingSessionIds: () => [], backgroundSessionIds: () => ['bg'] }, path)

    await restart({ getSession: () => null, resumeSession: vi.fn(() => session) }, path)
    // Its last turn finished: nothing to settle.
    expect(db.settleRestartedTurn).not.toHaveBeenCalled()
    expect(session.send).toHaveBeenCalledWith(
      {
        content: RESTART_BACKGROUND_RESUME_MESSAGE,
        clientMessageId: expect.stringMatching(/^restart-resume:bg:\d+$/),
        source: 'task-notification',
      },
      { onInputAccepted: expect.any(Function) },
    )
  })

  it('retries a send the harness never took, with the same message id', async () => {
    const path = recordPath()
    const session = fakeSession('s')
    session.send.mockRejectedValueOnce(new Error('harness not ready'))
    const sessions = { streamingSessionIds: () => ['s'], backgroundSessionIds: () => [], getSession: () => session, resumeSession: vi.fn() }
    recordRestartResumes(sessions as never, path)

    await restart(sessions, path)
    expect(session.send).toHaveBeenCalledTimes(2)
    const [first, second] = session.send.mock.calls as unknown as Array<[{ clientMessageId: string }]>
    expect(second[0].clientMessageId).toBe(first[0].clientMessageId)
  })

  it('does not start another turn when the accepted one fails', async () => {
    const path = recordPath()
    const session = fakeSession('s')
    session.send.mockImplementationOnce(async (_request, delivery) => {
      delivery?.onInputAccepted?.()
      throw new Error('turn failed')
    })
    const sessions = { streamingSessionIds: () => ['s'], backgroundSessionIds: () => [], getSession: () => session, resumeSession: vi.fn() }
    recordRestartResumes(sessions as never, path)

    await restart(sessions, path)
    expect(session.send).toHaveBeenCalledTimes(1)
  })
})
