import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { RESTART_INTENT_FILE, RESTART_RESUME_FILE, RESTART_RESUME_MESSAGE } from '@superone/runtime/session/restart-resume'
import { openNodeDatabase, type NodeDatabase } from '../db/database'
import { EventLog } from './event-log'
import { ControlLeaseService } from './control-lease'
import { createSimulatedCodexRunner, SessionRuntime, type TurnRunner } from './session-runtime'
import { recordNodeRestartResumes, resumeNodeSessionsAfterRestart } from './restart-resume'

const dirs: string[] = []
const dbs: NodeDatabase[] = []
afterEach(() => {
  for (const db of dbs.splice(0)) db.close()
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

function nodeHome(): string {
  const dir = mkdtempSync(join(tmpdir(), 'node-restart-resume-'))
  dirs.push(dir)
  return dir
}

function boot(home: string, runner: TurnRunner): SessionRuntime {
  const db = openNodeDatabase(join(home, 'state.sqlite'))
  dbs.push(db)
  return new SessionRuntime(db, new EventLog(db, 'env'), new ControlLeaseService(db), 'env', runner)
}

async function until(check: () => boolean, ms = 4000): Promise<void> {
  const deadline = Date.now() + ms
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out')
    await new Promise((r) => setTimeout(r, 15))
  }
}

/** The simulated agent, with the harness session id a real one reports as it starts. */
function withProviderSession(runner: TurnRunner): TurnRunner {
  return (input) => {
    input.onProviderResume?.('provider-1')
    return runner(input)
  }
}

/** Start a turn that is still running, then stop the node the way `stop()` does. */
async function stopMidTurn(home: string, announced: boolean): Promise<string> {
  const runtime = boot(home, withProviderSession(createSimulatedCodexRunner({ delayMs: 5_000 })))
  const { sessionId } = runtime.create({ projectId: 'p1', harnessId: 'codex' })
  void runtime.sendWithoutLease({ sessionId, text: 'long task' }).catch(() => {})
  await until(() => runtime.get(sessionId)?.status === 'streaming')
  if (announced) writeFileSync(join(home, RESTART_INTENT_FILE), '')
  recordNodeRestartResumes(home, runtime)
  await runtime.dispose(1_000)
  dbs.pop()?.close()
  return sessionId
}

describe('node restart resume', () => {
  it('continues a session an upgrade restart interrupted', async () => {
    const home = nodeHome()
    const sessionId = await stopMidTurn(home, true)
    expect(existsSync(join(home, RESTART_INTENT_FILE))).toBe(false)
    expect(existsSync(join(home, RESTART_RESUME_FILE))).toBe(true)

    const runtime = boot(home, createSimulatedCodexRunner({ delayMs: 1 }))
    await resumeNodeSessionsAfterRestart(home, runtime, 0)
    await until(() => runtime.get(sessionId)?.status === 'idle')
    const texts = runtime.get(sessionId, { includeTranscript: true })!.transcript
      .filter((block) => block.role === 'user').map((block) => block.text)
    expect(texts).toEqual(['long task', RESTART_RESUME_MESSAGE])
    expect(existsSync(join(home, RESTART_RESUME_FILE))).toBe(false)
    await runtime.dispose()
  })

  it('records nothing for a stop no restart script announced', async () => {
    const home = nodeHome()
    await stopMidTurn(home, false)
    expect(existsSync(join(home, RESTART_RESUME_FILE))).toBe(false)
  })
})
