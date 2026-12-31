import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { botHomeIdFor } from '@superone/shared/bot-home'
import { getBotKv, saveBotSessionRole } from '../db/db-bot-home'
import { getActiveHomeSessionTurn } from './bot-home-side-effects'
import { desktopPrincipal, hostTest } from './bot-runtime-host.test-fixtures'
import { BotHomeService } from './bot-home-service'
import { reconcilePriorBootLocalDispatch } from './bot-home-recovery'
import { setupHost } from './bot-routing.test-fixtures'
import { resolveDecisionProvider, resolveDecisionProviderFor } from '../decision/provider'

vi.mock('../decision/provider', () => ({ resolveDecisionProvider: vi.fn(), resolveDecisionProviderFor: vi.fn() }))

function setup() {
  const fixture = setupHost()
  const { botId, host, knownSessions, makeSession, emitSessionEvent } = fixture
  const calls: Array<{ id: string; content: string }> = []
  function add(id: string, work?: () => Promise<void>) {
    knownSessions.set(id, { role: 'home' })
    saveBotSessionRole(hostTest.db, { sessionId: id, botId, role: 'home', harnessId: 'claude', modelId: hostTest.row?.spec?.runtime.model, accessScope: 'local', createdAt: new Date().toISOString() })
    const session = makeSession(id)
    Object.assign(session, { send: async ({ content }: { content: string }) => {
      calls.push({ id, content })
      await work?.()
      emitSessionEvent(id, { type: 'content_delta', delta: { type: 'text', text: 'result-' + id } })
    } })
    return session
  }
  const send = (text: string) => {
    const { request, invocation } = host.home.sendHome({ botId, clientMessageId: text, text }, desktopPrincipal)
    const done = host.router.dispatchHomeSend({ botId, requestId: request.requestId, invocationId: invocation.invocationId, principal: desktopPrincipal })
    return { request, invocation, done }
  }
  return { ...fixture, calls, add, send, access: host.router.tasks.access(botId) }
}

function mockRouting() {
  const fetch = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
    const { questions } = JSON.parse(String(init?.body))
    const answers = Object.fromEntries(Object.entries(questions).map(([id, raw]) => {
      const q = raw as { criteria: Record<string, string>; instructions: string }
      if (id === 'multiple' || id === 'serial') return [id, { type: 'noul', noul: id === 'multiple' ? 0.99 : 0.01 }]
      const choice = id === 'single' ? 'new' : /session (alpha|beta) /.test(q.instructions) ? 'use' : 'ignore'
      const probabilities = Object.fromEntries(Object.keys(q.criteria).map(k => [k, Number(choice === k)]))
      return [id, { type: 'choice', choice, probabilities }]
    }))
    return new Response(JSON.stringify({ model: 'jev', answers }))
  })
  const p = { credentialId: 'c', modelId: 'jev', protocol: 'typesafe-systemone' as const, apiKey: 'fake', fetch }
  vi.mocked(resolveDecisionProvider).mockReturnValue(p)
  vi.mocked(resolveDecisionProviderFor).mockReturnValue(p)
  return fetch
}

describe('Behavior task dispatch', () => {
  it('routes one message to multiple eligible sessions in parallel and waits for both, retaining partial results', async () => {
    const fetch = mockRouting()
    const { host, botId, calls, add, send, access } = setup()
    const gate = Promise.withResolvers<void>()
    add('alpha', () => gate.promise)
    add('beta', async () => { throw new Error('beta failed') })
    for (let i = 0; i < 7; i++) add('other' + i)
    const { request, invocation, done } = send('Report the progress of both features')
    try {
      await vi.waitFor(() => expect(calls).toHaveLength(2), { timeout: 5000 })
      expect(host.home.getRequest(request.requestId)?.state).toBe('dispatched')
      expect(calls.map(c => c.id).sort()).toEqual(['alpha', 'beta'])
      expect(calls.every(c => c.content.includes('Report the progress'))).toBe(true)
      expect(host.home.readHome({ botId }, desktopPrincipal).entries).toHaveLength(1)
      expect(fetch).toHaveBeenCalledTimes(1)
    } finally {
      gate.resolve()
    }
    expect(await done).toMatchObject({ status: 'failed', error: '1 of 2 dispatched tasks did not complete' })
    const tasks = access.list({ parentInvocationId: invocation.invocationId })
    expect(tasks).toHaveLength(2)
    expect(new Set(tasks.map(t => t.originRequestId)).size).toBe(2)
    expect(tasks.map(t => access.inspect(t.taskId))).toEqual(expect.arrayContaining([
      expect.objectContaining({ status: 'completed', result: { text: 'result-alpha', entryIds: [] } }),
      expect.objectContaining({ status: 'failed', error: 'beta failed' }),
    ]))
    expect(getBotKv(hostTest.db, botId, 'router.lastAcceptedSessionId')).toBeUndefined()
    expect(getBotKv(hostTest.db, botId, 'router.lastAcceptedMeta')).toMatchObject({
      sessionIds: expect.arrayContaining(['alpha', 'beta']),
    })
    await host.events.whenIdle()
  }, 10000)

  it('serializes commits, cancels the active and queued children and never sends cancelled work', async () => {
    mockRouting()
    const { host, botId, calls, add, send, access } = setup()
    const gate = Promise.withResolvers<void>()
    const interrupt = vi.fn(async () => gate.resolve())
    for (const id of ['alpha', 'beta']) add(id, () => gate.promise).interrupt = interrupt
    const { request, invocation, done } = send('commit both features')
    try {
      await vi.waitFor(() => expect(calls).toHaveLength(1), { timeout: 5000 })
      const tasks = access.list({ parentInvocationId: invocation.invocationId })
      expect(tasks).toHaveLength(2)
      const cancelled = await host.home.cancelWork({ botId, taskId: request.taskId }, desktopPrincipal)
      expect(cancelled.cancelledTaskIds).toHaveLength(3)
      expect(interrupt).toHaveBeenCalledTimes(1)
    } finally {
      gate.resolve()
    }
    expect(await done).toMatchObject({ status: 'cancelled' })
    expect(calls).toHaveLength(1)
    expect(access.list().every(task => task.status === 'cancelled')).toBe(true)
    await host.events.whenIdle()
  }, 10000)

  it('runs proactive tasks from a deployed Behavior and routes private results to a coordinator on task_finished', async () => {
    const { host, botId, homePath, calls, add, access } = setup()
    let privateTurn = false
    add('alpha', async () => { privateTurn = Boolean(getActiveHomeSessionTurn('alpha')?.privateResult) })
    add('coordinator')
    const ws = await host.behaviors.ensureWorkspace(homePath)
    const dir = join(ws.behaviorsDir, 'chain')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'index.ts'), `
      export async function run(event, ctx) {
        if (event.type === 'bot_created') {
          const input = { tasks: [{ target: { kind: 'existing', sessionId: 'alpha' }, instruction: 'Check login', tag: 'check', replyTo: 'behavior' }] }
          await ctx.sessions.dispatch(input)
        }
        if (event.type === 'task_finished' && event.tag === 'check' && event.status === 'completed') {
          const task = await ctx.tasks.inspect(event.taskId)
          const items = await ctx.tasks.list({ batchId: event.batchId })
          if (items.length !== 1) throw Error('Unexpected batch')
          await ctx.sessions.dispatch({ tasks: [{ target: { kind: 'existing', sessionId: 'coordinator' }, instruction: 'Summarize ' + task.result.text, tag: 'summary' }] })
        }
        return {}
      }`)
    writeFileSync(join(dir, 'index.test.ts'), `export async function test(t) { t.ok(await t.runBehavior('./index.ts', { type: 'bot_created' })) }`)
    await host.behaviors.savePipeline(botId, { message_received: ['dispatch'], bot_created: ['chain'], task_finished: ['chain'] })
    await host.behaviors.deploy(botId, 'Test event chaining')
    const event = { type: 'bot_created' as const, eventId: 'start', botId, homeId: botHomeIdFor(botId), environmentId: 'local', occurredAt: new Date().toISOString(), configRevision: 'r' }
    await host.events.emit(event)
    await vi.waitFor(() => expect(calls).toHaveLength(2), { timeout: 5000 })
    await host.events.whenIdle()
    expect(calls[1].content).toContain('Summarize result-alpha')
    expect(privateTurn).toBe(true)
    expect(access.list().map(t => t.status)).toEqual(['completed', 'completed'])
    expect(host.home.readHome({ botId }, desktopPrincipal).entries).toEqual([])
    await host.behaviors.executePipeline(botId, 'bot_created', event)
    expect(calls).toHaveLength(2)
  }, 15000)

  it('accepts independent tasks in new sessions and reads posts from each branch under its own request', async () => {
    const { botId, host, fakeBots, liveSessions, access } = setup()
    const create = fakeBots.createHomeSession.bind(fakeBots)
    vi.spyOn(fakeBots, 'createHomeSession').mockImplementation(id => {
      const thread = create(id)
      const { sessionId } = thread
      saveBotSessionRole(hostTest.db, {
        sessionId, botId, role: 'home', harnessId: 'claude', modelId: hostTest.row?.spec?.runtime.model,
        accessScope: 'local', createdAt: new Date().toISOString(),
      })
      liveSessions.get(sessionId)!.send = async () => {
        const requestId = getActiveHomeSessionTurn(sessionId)!.requestId
        host.home.commitPost({ botId, requestId, expectedSessionId: sessionId, text: 'Posted by ' + sessionId })
      }
      return thread
    })
    const { tasks } = await host.router.tasks.dispatch(botId, {
      tasks: ['Review login', 'Review search'].map(instruction => ({ instruction, target: { kind: 'new' as const } })),
    }, 'independent')
    await vi.waitFor(() => expect(tasks.map(t => access.inspect(t.taskId)?.status)).toEqual(['completed', 'completed']))
    await host.events.whenIdle()
    expect(new Set(tasks.map(t => t.sessionRef?.sessionId)).size).toBe(2)
    for (const task of tasks) {
      expect(access.inspect(task.taskId)?.result).toMatchObject({ text: 'Posted by ' + task.sessionRef?.sessionId })
    }
    expect(host.home.readHome({ botId }, desktopPrincipal).entries.map(e => e.authorKind)).toEqual(['bot', 'bot'])
  })

  it('recovers a previous boot as a failed task with one durable event, without re-sending', async () => {
    const { host, botId, add, calls, access } = setup()
    const gate = Promise.withResolvers<void>()
    add('alpha', () => gate.promise)
    const input = { tasks: [{ target: { kind: 'existing' as const, sessionId: 'alpha' }, instruction: 'Check ownership' }] }
    const { tasks: [handle] } = await host.router.tasks.dispatch(botId, input, 'recover')
    try {
      await vi.waitFor(() => expect(calls).toHaveLength(1))
      const next = new BotHomeService({ db: () => hostTest.db, resolveBot: () => null })
      expect(next.reconcilePendingDispatches(botId)).toEqual([])
      const uncertain = next.listUncertainDispatches(botId)
      expect(uncertain).toHaveLength(1)
      const action = reconcilePriorBootLocalDispatch(uncertain[0])
      expect(next.completeInvocation(action.invocationId, 'failed', { error: action.error })).toBe(true)
      expect(next.completeInvocation(action.invocationId, 'completed')).toBe(false)
      expect(next.listPendingBehaviorEvents(botId).map(e => e.payload)).toEqual([
        expect.objectContaining({ type: 'task_finished', status: 'failed', taskId: handle.taskId }),
      ])
      expect((await host.router.tasks.dispatch(botId, input, 'recover')).deduplicated).toBe(true)
    } finally {
      gate.resolve()
    }
    await vi.waitFor(() => expect(getActiveHomeSessionTurn('alpha')).toBeNull())
    await host.events.flushPending(botId)
    expect(access.inspect(handle.taskId)?.status).toBe('failed')
    expect(calls).toHaveLength(1)
  })

  it('rejects a foreign fork and an unknown runtime before they create sessions', async () => {
    const { host, botId, knownSessions, liveSessions, access } = setup()
    knownSessions.set('foreign', { role: 'home', botId: 'foreign-bot' })
    const { tasks } = await host.router.tasks.dispatch(botId, {
      tasks: [
        { target: { kind: 'fork', sourceSessionId: 'foreign' }, instruction: 'Check' },
        { target: { kind: 'new' }, runtime: 'missing', instruction: 'Review' },
      ],
    }, 'invalid')
    expect(tasks.map(task => task.status)).toEqual(['failed', 'failed'])
    expect(access.inspect(tasks[0].taskId)?.error).toContain('Fork source')
    expect(access.inspect(tasks[1].taskId)?.error).toContain('Runtime config not found')
    expect(liveSessions.size).toBe(0)
    await host.events.whenIdle()
  })

  it('validates targets, scopes handles, isolates cancellation and checks idempotency keys', async () => {
    const { host, botId, calls, add, knownSessions, access } = setup()
    const gate = Promise.withResolvers<void>()
    add('alpha', () => gate.promise).interrupt = async () => gate.resolve()
    add('beta')
    knownSessions.set('other', { role: 'work' })
    const task = (id: string) => ({ target: { kind: 'existing' as const, sessionId: id }, instruction: 'Check ' + id })
    const dispatch = (...ids: string[]) => host.router.tasks.dispatch(botId, { tasks: ids.map(task) }, 'same')
    await expect(dispatch('alpha', 'alpha')).rejects.toThrow('duplicate')
    const { tasks } = await dispatch('alpha', 'other', 'beta')
    try {
      expect((await dispatch('alpha', 'other', 'beta')).deduplicated).toBe(true)
      await expect(dispatch('other')).rejects.toThrow('key already used')
      const foreign = host.router.tasks.access('foreign')
      expect(foreign.inspect(tasks[0].taskId)).toBeNull()
      await expect(foreign.cancel(tasks[0].taskId)).rejects.toThrow()
      await access.cancel(tasks[0].taskId)
    } finally {
      gate.resolve()
    }
    await vi.waitFor(() => expect(tasks.map(t => access.inspect(t.taskId)?.status)).toEqual(['cancelled', 'failed', 'completed']))
    expect(calls.map(c => c.id).sort()).toEqual(['alpha', 'beta'])
    await host.events.whenIdle()
  })
})
