import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { SESSION_DURABLE_EVENT } from '@superone/shared/environment'
import { RESTART_BACKGROUND_RESUME_MESSAGE, RESTART_INTENT_FILE, RESTART_RESUME_FILE } from '@superone/runtime/session/restart-resume'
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

type TurnEvent = Parameters<NonNullable<Parameters<TurnRunner>[0]['onEvent']>>[0]

/** A turn that reports `first`, if anything, and then works until it is stopped. */
function stalls(first?: TurnEvent): TurnRunner {
  return withProviderSession(async ({ onInputAccepted, onEvent, signal }) => {
    onInputAccepted?.()
    onEvent?.({ kind: 'status', status: 'streaming' })
    if (first) onEvent?.(first)
    await new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))))
    return { finalText: '', providerResume: null }
  })
}

const CUTS: Record<string, TurnRunner> = {
  'mid-reply': withProviderSession(createSimulatedCodexRunner({ chunks: Array.from({ length: 200 }, () => 'work '), delayMs: 20, emitStructuredEvents: true })),
  'mid-tool': stalls({ kind: 'tool', phase: 'started', toolUseId: 't1', toolName: 'Bash', input: '{"command":"make"}' }),
  'before the first token': stalls(),
}

/** Start a turn and cut it off, then stop the node the way `stop()` does. */
async function stopMidTurn(home: string, announced: boolean, runner = CUTS['mid-reply']!): Promise<string> {
  const runtime = boot(home, runner)
  const { sessionId } = runtime.create({ projectId: 'p1', harnessId: 'codex' })
  void runtime.sendWithoutLease({ sessionId, text: 'long task' }).catch(() => {})
  await until(() => runtime.get(sessionId)?.status === 'streaming')
  await new Promise((r) => setTimeout(r, 150))
  if (announced) writeFileSync(join(home, RESTART_INTENT_FILE), '')
  recordNodeRestartResumes(home, runtime)
  await runtime.dispose(1_000)
  dbs.pop()?.close()
  return sessionId
}

describe('node restart resume', () => {
  it.each(Object.keys(CUTS))('continues a turn cut off %s, leaving no trace of the restart', async (cut) => {
    const home = nodeHome()
    const sessionId = await stopMidTurn(home, true, CUTS[cut])
    expect(existsSync(join(home, RESTART_INTENT_FILE))).toBe(false)
    expect(existsSync(join(home, RESTART_RESUME_FILE))).toBe(true)

    const runtime = boot(home, createSimulatedCodexRunner({ chunks: ['done'], delayMs: 1, emitStructuredEvents: true }))
    await resumeNodeSessionsAfterRestart(home, runtime, 0)
    await until(() => runtime.get(sessionId)?.status === 'idle')
    expect(existsSync(join(home, RESTART_RESUME_FILE))).toBe(false)

    const messages = runtime.messages(sessionId)
    // No continuation bubble: the user's own message is the only one.
    expect(messages.filter((m) => m.role === 'user').map((m) => m.content)).toEqual([[{ type: 'text', text: 'long task' }]])
    // Nothing reads as interrupted or still running.
    expect(messages.filter((m) => m.status !== 'complete').map((m) => [m.role, m.status])).toEqual([])
    // The continuation answered.
    expect(JSON.stringify(messages.at(-1)!.content)).toContain('done')
    // Recorded as a restart, so collaboration does not report a Stop.
    const interruptions = dbs.at(-1)!.prepare('SELECT payload_json FROM environment_events WHERE aggregate_id = ? AND event_type = ?')
      .all(sessionId, SESSION_DURABLE_EVENT.turnInterrupted) as Array<{ payload_json: string }>
    expect(interruptions.map((row) => JSON.parse(row.payload_json).reason)).toEqual(['node_restart'])
    await runtime.dispose()
  })

  it('tells a session between turns that the restart stopped its background work', async () => {
    const home = nodeHome()
    const before = boot(home, withProviderSession(async ({ onInputAccepted, onAgentEvent }) => {
      onInputAccepted?.()
      onAgentEvent?.({ type: 'status_change', status: 'background' })
      return { finalText: 'started', providerResume: null }
    }))
    const { sessionId } = before.create({ projectId: 'p1', harnessId: 'codex' })
    await before.sendWithoutLease({ sessionId, text: 'run tests in the background' })
    await until(() => before.get(sessionId)?.status === 'idle')
    writeFileSync(join(home, RESTART_INTENT_FILE), '')
    recordNodeRestartResumes(home, before)
    await before.dispose(1_000)
    dbs.pop()?.close()

    const prompts: string[] = []
    const after = boot(home, async ({ text, onInputAccepted }) => {
      onInputAccepted?.()
      prompts.push(text)
      return { finalText: 'restarted', providerResume: null }
    })
    await resumeNodeSessionsAfterRestart(home, after, 0)
    await until(() => prompts.length === 1 && after.get(sessionId)?.status === 'idle')
    expect(prompts).toEqual([RESTART_BACKGROUND_RESUME_MESSAGE])
    // A model-only wake: the user's own message stays the only bubble.
    expect(after.messages(sessionId).filter((m) => m.role === 'user').map((m) => m.content))
      .toEqual([[{ type: 'text', text: 'run tests in the background' }]])
    await after.dispose()
  })

  it('records nothing for a stop no restart script announced', async () => {
    const home = nodeHome()
    await stopMidTurn(home, false)
    expect(existsSync(join(home, RESTART_RESUME_FILE))).toBe(false)
  })
})
