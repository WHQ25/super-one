/**
 * A bot's answer to its work session's request (docs/features/bots.md §On a
 * paired node): settled through the waiter a client's answer settles, with no
 * control lease, and only for what the harness itself asked.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { openNodeDatabase } from '../db/database'
import { ControlLeaseService } from './control-lease'
import { EventLog } from './event-log'
import { SessionRuntime, createSimulatedCodexRunner, type TurnRunner } from './session-runtime'

const dirs: string[] = []
const closers: Array<() => void> = []

afterEach(() => {
  for (const close of closers.splice(0)) close()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function boot(runner: TurnRunner) {
  const dir = mkdtempSync(join(tmpdir(), 'srw-'))
  dirs.push(dir)
  const db = openNodeDatabase(join(dir, 'state.sqlite'))
  closers.push(() => db.close())
  const events = new EventLog(db, 'env-work')
  const leases = new ControlLeaseService(db)
  const runtime = new SessionRuntime(db, events, leases, 'env-work', runner)
  const session = runtime.create({ projectId: 'proj-1', harnessId: 'codex' })
  const types = () => events.listAfter('0').filter((event) => event.aggregateId === session.sessionId).map((event) => event.eventType)
  return { runtime, leases, sessionId: session.sessionId, types }
}

async function until<T>(read: () => T | null | undefined | false, what: string): Promise<T> {
  for (let i = 0; i < 100; i++) {
    const value = read()
    if (value) return value
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error(`${what} not observed`)
}

const pendingId = (runtime: SessionRuntime, sessionId: string) => until(() => runtime.get(sessionId)?.pendingInteraction?.interactionId, 'pending interaction')
const settled = (runtime: SessionRuntime, sessionId: string) => until(() => {
  const session = runtime.get(sessionId)
  return session && session.status !== 'streaming' ? session : null
}, 'end of turn')

describe('stopping a paused bot\'s work session on this node', () => {
  it('stops a running turn with no lease and records why, and touches no session that does not run', async () => {
    const { runtime, sessionId, types } = boot(createSimulatedCodexRunner({ delayMs: 5, chunks: ['ok'], requestPermission: true }))
    // Nothing runs yet: nothing is stopped, nothing is recorded.
    expect(await runtime.interruptWithoutLease(sessionId, 'bot_paused')).toBe(false)
    expect(types()).not.toContain('session.turn_interrupted')

    void runtime.sendWithoutLease({ sessionId, text: 'need tool', source: 'task-notification' }).catch(() => {})
    await pendingId(runtime, sessionId)
    expect(await runtime.interruptWithoutLease(sessionId, 'bot_paused')).toBe(true)
    const final = await settled(runtime, sessionId)
    expect(final.status).toBe('interrupted')
    expect(final.pendingInteraction).toBeNull()
    expect(await runtime.interruptWithoutLease(sessionId, 'bot_paused')).toBe(false)
    expect(await runtime.interruptWithoutLease('missing', 'bot_paused')).toBe(false)
  })
})

describe('a bot answering its work session on this node', () => {
  it('allows a tool permission with no lease, and every client sees it answered', async () => {
    const { runtime, sessionId, types } = boot(createSimulatedCodexRunner({ delayMs: 5, chunks: ['ok'], requestPermission: true }))
    void runtime.sendWithoutLease({ sessionId, text: 'need tool', source: 'task-notification' })
    const interactionId = await pendingId(runtime, sessionId)

    expect(runtime.answerWorkRequest({ sessionId, interactionId, allow: true })).toBe(true)
    const final = await settled(runtime, sessionId)
    expect(final.pendingInteraction).toBeNull()
    expect(final.transcript.some((block) => block.role === 'assistant' && block.text.includes('ok'))).toBe(true)
    expect(types()).toEqual(expect.arrayContaining(['session.permission_requested', 'session.permission_responded', 'session.turn_completed']))
    // Nothing is remembered: the next request of the same tool asks again.
    expect(runtime.get(sessionId)?.alwaysAllowedTools ?? []).toEqual([])
    // A second answer finds nothing waiting.
    expect(runtime.answerWorkRequest({ sessionId, interactionId, allow: true })).toBe(false)
  })

  it('denies one, answers a question and decides a plan', async () => {
    const denied = boot(createSimulatedCodexRunner({ delayMs: 5, chunks: ['ok'], requestPermission: true }))
    void denied.runtime.sendWithoutLease({ sessionId: denied.sessionId, text: 'need tool', source: 'task-notification' })
    expect(denied.runtime.answerWorkRequest({ sessionId: denied.sessionId, interactionId: await pendingId(denied.runtime, denied.sessionId), allow: false })).toBe(true)
    expect((await settled(denied.runtime, denied.sessionId)).transcript.some((block) => block.text.includes('Permission denied.'))).toBe(true)

    const asked = boot(createSimulatedCodexRunner({ delayMs: 5, chunks: ['ok'], requestQuestion: true }))
    void asked.runtime.sendWithoutLease({ sessionId: asked.sessionId, text: 'ask', source: 'task-notification' })
    expect(asked.runtime.answerWorkRequest({ sessionId: asked.sessionId, interactionId: await pendingId(asked.runtime, asked.sessionId), answers: { 'Continue?': 'Yes' } })).toBe(true)
    await settled(asked.runtime, asked.sessionId)
    expect(asked.types()).toEqual(expect.arrayContaining(['session.question_requested', 'session.question_responded']))

    const planned = boot(createSimulatedCodexRunner({ delayMs: 5, chunks: ['ok'], requestPlan: true }))
    void planned.runtime.sendWithoutLease({ sessionId: planned.sessionId, text: 'plan', source: 'task-notification' })
    expect(planned.runtime.answerWorkRequest({ sessionId: planned.sessionId, interactionId: await pendingId(planned.runtime, planned.sessionId), allow: false })).toBe(true)
    expect((await settled(planned.runtime, planned.sessionId)).transcript.some((block) => block.text.includes('Plan rejected.'))).toBe(true)
    expect(planned.types()).toEqual(expect.arrayContaining(['session.plan_requested', 'session.plan_responded']))
  })

  it('finds nothing to answer once the user answered first, or for another request', async () => {
    const { runtime, leases, sessionId } = boot(createSimulatedCodexRunner({ delayMs: 5, chunks: ['ok'], requestPermission: true }))
    void runtime.sendWithoutLease({ sessionId, text: 'need tool', source: 'task-notification' })
    const interactionId = await pendingId(runtime, sessionId)
    expect(runtime.answerWorkRequest({ sessionId, interactionId: 'another-request', allow: true })).toBe(false)
    expect(runtime.answerWorkRequest({ sessionId: 'no-such-session', interactionId, allow: true })).toBe(false)
    expect(runtime.get(sessionId)?.pendingInteraction?.interactionId).toBe(interactionId)

    const lease = leases.acquire({ resource: { environmentId: 'env-work', sessionId }, holderClientId: 'client-1', ttlMs: 60_000 })
    runtime.respondPermission({ sessionId, interactionId, decision: 'deny', client: { clientSessionId: 'client-1' }, leaseId: lease.leaseId, generation: lease.generation })
    expect(runtime.answerWorkRequest({ sessionId, interactionId, allow: true })).toBe(false)
    expect((await settled(runtime, sessionId)).transcript.some((block) => block.text.includes('Permission denied.'))).toBe(true)
  })

  it('refuses every prompt the host or a server raised, and leaves it waiting for the user', async () => {
    const { runtime, sessionId } = boot(createSimulatedCodexRunner({ delayMs: 5, chunks: ['ok'] }))
    const prompts: Array<[string, (signal: AbortSignal) => Promise<unknown>]> = [
      ['a terminal command confirm', (signal) => runtime.requestTerminalCommandConfirm(sessionId, { action: 'run', command: 'rm -rf build', cwd: '/w', message: 'Run it?', allowAlwaysAllow: true, signal } as Parameters<SessionRuntime['requestTerminalCommandConfirm']>[1])],
      ['an MCP elicitation', (signal) => runtime.requestElicitation(sessionId, { interactionId: 'e1', kind: 'permission', toolName: 'github', requestKind: 'mcp_elicitation', serverName: 'github', createdAt: 1 }, signal)],
      ['a provider request that wants a person', (signal) => runtime.requestElicitation(sessionId, { interactionId: 'h1', kind: 'permission', toolName: 'Bash', requiresHumanApproval: true, createdAt: 1 }, signal)],
      ['a multi-launch confirm', (signal) => runtime.requestAgentsConfirm({ sessionId, launches: [], profiles: [], signal })],
      ['a permanent-delete confirm', (signal) => runtime.requestCleanupConfirm({ sessionId, sessions: [], message: 'Delete?', finalIds: [], signal })],
    ]
    for (const [name, raise] of prompts) {
      const abort = new AbortController()
      const waiting = raise(abort.signal).catch(() => null)
      const interactionId = await pendingId(runtime, sessionId)
      expect(() => runtime.answerWorkRequest({ sessionId, interactionId, allow: true }), name).toThrow('This request needs the user')
      // It still waits, for the user.
      expect(runtime.get(sessionId)?.pendingInteraction?.interactionId, name).toBe(interactionId)
      abort.abort()
      await waiting
      await until(() => !runtime.get(sessionId)?.pendingInteraction, `${name} withdrawn`)
    }
  })
})
