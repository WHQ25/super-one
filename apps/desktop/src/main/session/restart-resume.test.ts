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

const DEFAULTS = { permissionMode: 'default' as const, sandboxMode: undefined }

function fakeSession(id: string, opts: { streaming?: boolean; providerSessionId?: string | null } = {}) {
  return {
    id,
    snapshot: { providerSessionId: opts.providerSessionId === undefined ? `provider-${id}` : opts.providerSessionId },
    isStreaming: vi.fn(() => opts.streaming ?? false),
    send: vi.fn(async (_request: unknown, delivery?: { onInputAccepted?: () => void }) => { delivery?.onInputAccepted?.() }),
  }
}

function resume(sessions: unknown, filePath: string) {
  return resumeSessionsAfterRestart({ sessions: sessions as never, filePath, resumeDefaults: () => DEFAULTS, retryDelayMs: 0 })
}

describe('restart resume', () => {
  it('continues the sessions that were running when the update restart began', async () => {
    const path = recordPath()
    const running = fakeSession('running')
    const busyAgain = fakeSession('busy', { streaming: true })
    const blank = fakeSession('blank', { providerSessionId: null })
    const sessions = {
      streamingSessionIds: () => ['running', 'busy', 'blank'],
      getSession: vi.fn((id: string) => (id === 'busy' ? busyAgain : id === 'blank' ? blank : null)),
      resumeSession: vi.fn(() => running),
    }
    recordRestartResumes(sessions as never, path)
    expect(existsSync(path)).toBe(true)

    await resume(sessions, path)
    // Resumed with the same prefs a scheduled send would use.
    expect(sessions.resumeSession).toHaveBeenCalledWith('running', { ...DEFAULTS, passive: true })
    expect(running.send).toHaveBeenCalledWith(
      { content: RESTART_RESUME_MESSAGE, clientMessageId: expect.stringMatching(/^restart-resume:running:\d+$/) },
      { onInputAccepted: expect.any(Function) },
    )
    // Already running again after launch: not nudged twice.
    expect(busyAgain.send).not.toHaveBeenCalled()
    // Cut off before its harness had a session: nothing to continue.
    expect(blank.send).not.toHaveBeenCalled()

    // The record is consumed: a second launch resumes nothing.
    running.send.mockClear()
    await resume(sessions, path)
    expect(running.send).not.toHaveBeenCalled()
  })

  it('retries a send the harness never took, with the same message id', async () => {
    const path = recordPath()
    const session = fakeSession('s')
    session.send.mockRejectedValueOnce(new Error('harness not ready'))
    const sessions = { streamingSessionIds: () => ['s'], getSession: () => session, resumeSession: vi.fn() }
    recordRestartResumes(sessions as never, path)

    await resume(sessions, path)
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
    const sessions = { streamingSessionIds: () => ['s'], getSession: () => session, resumeSession: vi.fn() }
    recordRestartResumes(sessions as never, path)

    await resume(sessions, path)
    expect(session.send).toHaveBeenCalledTimes(1)
  })
})
