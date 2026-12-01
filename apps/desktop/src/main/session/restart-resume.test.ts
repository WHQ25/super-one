import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RESTART_RESUME_MESSAGE } from '@superone/runtime/session/restart-resume'

vi.mock('../logger', () => ({ default: { info: vi.fn(), warn: vi.fn() } }))

import { recordRestartResumes, resumeSessionsAfterRestart } from './restart-resume'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function recordPath(): string {
  const dir = mkdtempSync(join(tmpdir(), 'desktop-restart-resume-'))
  dirs.push(dir)
  return join(dir, 'restart-resume.json')
}

function fakeSession(id: string, streaming = false) {
  return { id, isStreaming: vi.fn(() => streaming), send: vi.fn(async () => {}) }
}

describe('restart resume', () => {
  it('continues the sessions that were running when the update restart began', async () => {
    const path = recordPath()
    const running = fakeSession('running')
    const busyAgain = fakeSession('busy', true)
    const sessions = {
      streamingSessionIds: () => ['running', 'busy'],
      getSession: vi.fn((id: string) => (id === 'busy' ? busyAgain : null)),
      resumeSession: vi.fn(() => running),
    }
    recordRestartResumes(sessions as never, path)
    expect(existsSync(path)).toBe(true)

    await resumeSessionsAfterRestart(sessions as never, path, 0)
    expect(sessions.resumeSession).toHaveBeenCalledWith('running', { passive: true })
    expect(running.send).toHaveBeenCalledWith({
      content: RESTART_RESUME_MESSAGE,
      clientMessageId: expect.stringMatching(/^restart-resume:running:\d+$/),
    })
    // A session already running again after launch is not nudged twice.
    expect(busyAgain.send).not.toHaveBeenCalled()

    // The record is consumed: a second launch resumes nothing.
    running.send.mockClear()
    await resumeSessionsAfterRestart(sessions as never, path, 0)
    expect(running.send).not.toHaveBeenCalled()
  })

  it('retries a session that cannot be resumed yet with the same message id', async () => {
    const path = recordPath()
    const session = fakeSession('s')
    session.send.mockRejectedValueOnce(new Error('harness not ready'))
    const sessions = { streamingSessionIds: () => ['s'], getSession: () => session, resumeSession: vi.fn() }
    recordRestartResumes(sessions as never, path)

    await resumeSessionsAfterRestart(sessions as never, path, 0)
    expect(session.send).toHaveBeenCalledTimes(2)
    const [first, second] = session.send.mock.calls as unknown as Array<[{ clientMessageId: string }]>
    expect(second[0].clientMessageId).toBe(first[0].clientMessageId)
  })
})
