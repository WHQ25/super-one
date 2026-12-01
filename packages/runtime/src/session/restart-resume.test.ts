import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { RESTART_RESUME_MAX_AGE_MS, restartedTurnMessageIds, takeRestartResume, writeRestartResume } from './restart-resume'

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
    writeRestartResume(path, ['a', 'b', 'a'], 1_000)
    expect(takeRestartResume(path, 2_000)).toEqual({ at: 1_000, sessionIds: ['a', 'b'] })
    expect(existsSync(path)).toBe(false)
    expect(takeRestartResume(path, 2_000)).toBeNull()
  })

  it('writes nothing when no session was running', () => {
    const path = recordPath()
    writeRestartResume(path, [])
    expect(existsSync(path)).toBe(false)
  })

  it('drops a stale or malformed record', () => {
    const path = recordPath()
    writeRestartResume(path, ['a'], 0)
    expect(takeRestartResume(path, RESTART_RESUME_MAX_AGE_MS + 1)).toBeNull()
    expect(existsSync(path)).toBe(false)

    writeFileSync(path, '{not json')
    expect(takeRestartResume(path)).toBeNull()
    expect(existsSync(path)).toBe(false)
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
