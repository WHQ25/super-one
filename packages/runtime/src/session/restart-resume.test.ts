import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  RESTART_BACKGROUND_RESUME_MESSAGE,
  RESTART_RESUME_MAX_AGE_MS,
  RESTART_RESUME_MESSAGE,
  continueRecordedSessions,
  restartedTurnMessageIds,
  takeRestartResume,
  writeRestartResume,
} from './restart-resume'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function recordPath(): string {
  const dir = mkdtempSync(join(tmpdir(), 'restart-resume-'))
  dirs.push(dir)
  return join(dir, 'restart-resume.json')
}

describe('restart resume record', () => {
  it('resumes each recorded session once', () => {
    const path = recordPath()
    writeRestartResume(path, { sessionIds: ['a', 'b', 'a'] }, 1_000)
    expect(takeRestartResume(path, 2_000)).toEqual({ at: 1_000, sessionIds: ['a', 'b'] })
    expect(existsSync(path)).toBe(false)
    expect(takeRestartResume(path, 2_000)).toBeNull()
  })

  it('records sessions whose background work the restart stops, apart from cut-off turns', () => {
    const path = recordPath()
    writeRestartResume(path, { sessionIds: ['a'], backgroundSessionIds: ['bg', 'a', 'bg'] }, 1_000)
    expect(takeRestartResume(path, 2_000)).toEqual({ at: 1_000, sessionIds: ['a'], backgroundSessionIds: ['bg'] })

    writeRestartResume(path, { sessionIds: [], backgroundSessionIds: ['bg'] }, 1_000)
    expect(takeRestartResume(path, 2_000)).toEqual({ at: 1_000, sessionIds: [], backgroundSessionIds: ['bg'] })
  })

  it('writes nothing when no session was running', () => {
    const path = recordPath()
    writeRestartResume(path, { sessionIds: [], backgroundSessionIds: [] })
    expect(existsSync(path)).toBe(false)
  })

  it('drops a stale or malformed record', () => {
    const path = recordPath()
    writeRestartResume(path, { sessionIds: ['a'] }, 0)
    expect(takeRestartResume(path, RESTART_RESUME_MAX_AGE_MS + 1)).toBeNull()
    expect(existsSync(path)).toBe(false)

    writeFileSync(path, '{not json')
    expect(takeRestartResume(path)).toBeNull()
    expect(existsSync(path)).toBe(false)
  })
})

describe('continueRecordedSessions', () => {
  it('continues a cut-off turn and tells a session its background work stopped', async () => {
    const sent: Array<{ sessionId: string; message: string; cutTurn: boolean; clientMessageId: string }> = []
    await continueRecordedSessions({ at: 7, sessionIds: ['turn'], backgroundSessionIds: ['bg'] }, async (wake) => { sent.push(wake) })
    expect(sent).toEqual([
      { sessionId: 'turn', message: RESTART_RESUME_MESSAGE, cutTurn: true, clientMessageId: 'restart-resume:turn:7' },
      { sessionId: 'bg', message: RESTART_BACKGROUND_RESUME_MESSAGE, cutTurn: false, clientMessageId: 'restart-resume:bg:7' },
    ])
  })
})

describe('restartedTurnMessageIds', () => {
  it('names every unfinished message of the last turn and nothing before it', () => {
    expect(restartedTurnMessageIds([
      { id: 'stopped-earlier', role: 'assistant', status: 'interrupted' },
      { id: 'ask', role: 'user', status: 'interrupted' },
      { id: 'tool-step', role: 'assistant', status: 'complete' },
      { id: 'cut-off', role: 'assistant', status: 'streaming' },
    ])).toEqual(['ask', 'cut-off'])
  })

  it('is empty when the turn left no marker', () => {
    expect(restartedTurnMessageIds([{ id: 'ask', role: 'user', status: 'complete' }])).toEqual([])
    expect(restartedTurnMessageIds([])).toEqual([])
  })
})
