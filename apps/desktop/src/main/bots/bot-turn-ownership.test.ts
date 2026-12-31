import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { botHomeIdFor } from '@superone/shared/bot-home'
import { saveBotSessionRole } from '../db/db-bot-home'
import { attachWorker, desktopPrincipal, hostTest } from './bot-runtime-host.test-fixtures'

import { setupHost } from './bot-routing.test-fixtures'

describe('Session authorization and acceptance', () => {
  it('enforces positive ownership and scope in inspectBotSession before reading live state and scopes workerSessionIds to the supervisor', async () => {
    const { botId, homePath, host, knownSessions, unownedLiveSessions, makeSession } = setupHost({ botId: 'bot-inspect' })
    const ws = await host.behaviors.ensureWorkspace(homePath)

    makeSession('live-unowned')
    unownedLiveSessions.add('live-unowned')
    makeSession('live-foreign')
    knownSessions.set('live-foreign', { botId: 'bot-other', role: 'home' })
    makeSession('live-review')
    knownSessions.set('live-review', { botId, role: 'review', review: true })

    makeSession('home-a')
    knownSessions.set('home-a', { role: 'home' })
    saveBotSessionRole(hostTest.db, { sessionId: 'home-a', botId, role: 'home', runtimeConfigId: 'default', harnessId: 'claude', modelId: 'claude-sonnet-4-6', accessScope: 'local', createdAt: new Date().toISOString() })

    makeSession('home-incompat')
    knownSessions.set('home-incompat', { role: 'home' })
    saveBotSessionRole(hostTest.db, { sessionId: 'home-incompat', botId, role: 'home', runtimeConfigId: 'default', harnessId: 'codex', modelId: 'gpt-5', accessScope: 'local', createdAt: new Date().toISOString() })

    makeSession('home-b')
    knownSessions.set('home-b', { role: 'home' })
    saveBotSessionRole(hostTest.db, { sessionId: 'home-b', botId, role: 'home', harnessId: 'claude', accessScope: 'local', createdAt: new Date().toISOString() })

    makeSession('work-a1')
    knownSessions.set('work-a1', { role: 'work' })
    saveBotSessionRole(hostTest.db, { sessionId: 'work-a1', botId, role: 'work', supervisingParentSessionId: 'home-a', accessScope: 'local', createdAt: new Date().toISOString() })

    makeSession('work-b1')
    knownSessions.set('work-b1', { role: 'work' })
    saveBotSessionRole(hostTest.db, { sessionId: 'work-b1', botId, role: 'work', supervisingParentSessionId: 'home-b', accessScope: 'local', createdAt: new Date().toISOString() })

    attachWorker(botId, 'work-a1', 'home-a')
    attachWorker(botId, 'work-b1', 'home-b')
    const probeDir = join(ws.behaviorsDir, 'inspector')
    mkdirSync(probeDir, { recursive: true })
    writeFileSync(
      join(probeDir, 'index.ts'),
      `export const meta = { name: 'Inspector' }
export async function run(event, ctx) {
  const results = {
    unowned: await ctx.sessions.inspect('live-unowned'),
    foreign: await ctx.sessions.inspect('live-foreign'),
    review: await ctx.sessions.inspect('live-review'),
    homeA: await ctx.sessions.inspect('home-a'),
    homeIncompat: await ctx.sessions.inspect('home-incompat'),
    homeB: await ctx.sessions.inspect('home-b'),
  }
  await ctx.kv.set('inspect.results', results)
  return {}
}
`,
      'utf8',
    )
    writeFileSync(
      join(probeDir, 'index.test.ts'),
      `export async function test(t) { t.ok(await t.runBehavior('./index.ts', { type: 'bot_updated' }, { sessions: { inspect: async () => null }, kv: { set: async () => {} } })) }`,
      'utf8',
    )
    await host.behaviors.savePipeline(botId, { message_received: ['dispatch'], bot_updated: ['inspector'] })
    await host.behaviors.deploy(botId, 'test inspector')

    await host.events.emit({
      type: 'bot_updated',
      eventId: 'evt_inspect_check',
      botId,
      homeId: botHomeIdFor(botId),
      environmentId: 'local',
      occurredAt: new Date().toISOString(),
      changedFields: ['name'],
      configRevision: 'rev_inspect',
    })
    await host.events.whenIdle()

    const results = JSON.parse(
      (hostTest.db.prepare("SELECT value_json FROM bot_kv WHERE bot_id = ? AND key = 'inspect.results'").get(botId) as { value_json: string }).value_json,
    ) as {
      unowned: unknown
      foreign: unknown
      review: unknown
      homeA: { workerSessionIds: string[]; role: string; eligibleForDispatch: boolean } | null
      homeIncompat: { eligibleForDispatch: boolean } | null
      homeB: { workerSessionIds: string[]; role: string; eligibleForDispatch: boolean } | null
    }
    expect(results.unowned).toBeNull()
    expect(results.foreign).toBeNull()
    expect(results.review).toBeNull()
    expect(results.homeA?.workerSessionIds).toEqual(['work-a1'])
    expect(results.homeA?.role).toBe('home')
    expect(results.homeA?.eligibleForDispatch).toBe(true)
    expect(results.homeIncompat?.eligibleForDispatch).toBe(false)
    expect(results.homeB?.workerSessionIds).toEqual(['work-b1'])
  }, 15000)

  it('keeps host acceptance as the single authoritative KV writer when a resolved target is blocked/cancelled before acceptance, prevents older dispatch from overwriting a correction, and skips sessionBot lookups on streaming deltas', async () => {
    const { botId, homePath, host, fakeBots, liveSessions, knownSessions, makeSession, emitSessionEvent } = setupHost({
      botId: 'bot-single-writer',
    })
    await host.behaviors.ensureWorkspace(homePath)

    const sessionBotSpy = vi.spyOn(fakeBots, 'sessionBot')
    emitSessionEvent('any-session', { type: 'text_delta', text: 'chunk' })
    emitSessionEvent('any-session', { type: 'thinking_delta', text: 'thought' })
    emitSessionEvent('any-session', { type: 'tool_input_delta', text: '{}' })
    emitSessionEvent('any-session', { type: 'message_usage', inputTokens: 10, outputTokens: 5 })
    expect(sessionBotSpy).not.toHaveBeenCalled()
    sessionBotSpy.mockRestore()

    const initial = host.home.sendHome({ botId, clientMessageId: 'sw-init', text: 'initial accepted task' }, desktopPrincipal)
    await host.router.dispatchHomeSend({
      botId,
      requestId: initial.request.requestId,
      invocationId: initial.invocation.invocationId,
      principal: desktopPrincipal,
    })
    const initialSession = host.home.getRequest(initial.request.requestId)!.assignedSessionRef!.sessionId
    expect(
      JSON.parse((hostTest.db.prepare("SELECT value_json FROM bot_kv WHERE bot_id = ? AND key = 'router.lastAcceptedSessionId'").get(botId) as { value_json: string }).value_json),
    ).toBe(initialSession)

    let releaseBlocker!: () => void
    const blockerWait = new Promise<void>((resolve) => {
      releaseBlocker = resolve
    })
    const blockedSession = makeSession('sess-blocked-2')
    let blockedCalls = 0
    blockedSession.send = async () => {
      blockedCalls += 1
      if (blockedCalls === 1) await blockerWait
    }
    liveSessions.set('sess-blocked-2', blockedSession)
    knownSessions.set('sess-blocked-2', { role: 'home' })
    saveBotSessionRole(hostTest.db, {
      sessionId: 'sess-blocked-2',
      botId,
      role: 'home',
      runtimeConfigId: 'default',
      harnessId: 'claude',
      modelId: 'claude-sonnet-4-6',
      accessScope: 'local',
      createdAt: new Date().toISOString(),
    })

    const holdReq = host.home.sendHome({ botId, clientMessageId: 'sw-hold', text: 'hold busy session' }, desktopPrincipal)
    host.home.assignRequestSession(holdReq.request.requestId, { environmentId: 'local', sessionId: 'sess-blocked-2', projectPath: homePath })
    const holdPromise = host.router.dispatchHomeSend({
      botId,
      requestId: holdReq.request.requestId,
      invocationId: holdReq.invocation.invocationId,
      principal: desktopPrincipal,
    })
    await vi.waitFor(() => expect(blockedCalls).toBe(1))

    const between = host.home.sendHome({ botId, clientMessageId: 'sw-between', text: '/new distinct accepted' }, desktopPrincipal)
    await host.router.dispatchHomeSend({
      botId,
      requestId: between.request.requestId,
      invocationId: between.invocation.invocationId,
      principal: desktopPrincipal,
    })
    const distinctAcceptedSession = host.home.getRequest(between.request.requestId)!.assignedSessionRef!.sessionId
    expect(distinctAcceptedSession).not.toBe('sess-blocked-2')

    const prevEntry = host.home.commitPost({
      botId,
      text: 'message on blocked session',
      sourceRef: { environmentId: 'local', sessionId: 'sess-blocked-2', role: 'home', messageId: 'blocked-message' },
    })
    const queuedCancelled = host.home.sendHome(
      { botId, clientMessageId: 'sw-cancel', text: 'queued behind busy', replyToEntryId: prevEntry.entry.entryId },
      desktopPrincipal,
    )
    const beforeCancelKv = JSON.parse(
      (hostTest.db.prepare("SELECT value_json FROM bot_kv WHERE bot_id = ? AND key = 'router.lastAcceptedSessionId'").get(botId) as { value_json: string }).value_json,
    )
    expect(beforeCancelKv).toBe(distinctAcceptedSession)
    const cancelDispatchPromise = host.router.dispatchHomeSend({
      botId,
      requestId: queuedCancelled.request.requestId,
      invocationId: queuedCancelled.invocation.invocationId,
      principal: desktopPrincipal,
    }).catch(() => null)
    await vi.waitFor(() => expect(host.home.getRequest(queuedCancelled.request.requestId)?.assignedSessionRef?.sessionId).toBe('sess-blocked-2'))
    expect(blockedCalls).toBe(1)
    await host.home.cancelWork({ botId, invocationId: queuedCancelled.invocation.invocationId }, desktopPrincipal)
    releaseBlocker()
    await Promise.all([holdPromise, cancelDispatchPromise])
    expect(blockedCalls).toBe(1)
    expect(
      JSON.parse((hostTest.db.prepare("SELECT value_json FROM bot_kv WHERE bot_id = ? AND key = 'router.lastAcceptedSessionId'").get(botId) as { value_json: string }).value_json),
    ).toBe(beforeCancelKv)

    let releaseOlderBlocker!: () => void
    const olderBlockerWait = new Promise<void>((resolve) => {
      releaseOlderBlocker = resolve
    })
    let olderCalls = 0
    const olderSession = makeSession('sess-older-race')
    olderSession.send = async () => {
      olderCalls += 1
      if (olderCalls === 1) await olderBlockerWait
    }
    liveSessions.set('sess-older-race', olderSession)
    knownSessions.set('sess-older-race', { role: 'home' })
    saveBotSessionRole(hostTest.db, {
      sessionId: 'sess-older-race',
      botId,
      role: 'home',
      runtimeConfigId: 'default',
      harnessId: 'claude',
      modelId: 'claude-sonnet-4-6',
      accessScope: 'local',
      createdAt: new Date().toISOString(),
    })

    const holdOld = host.home.sendHome({ botId, clientMessageId: 'sw-hold-old', text: 'hold old' }, desktopPrincipal)
    host.home.assignRequestSession(holdOld.request.requestId, { environmentId: 'local', sessionId: 'sess-older-race', projectPath: homePath })
    const holdOldPromise = host.router.dispatchHomeSend({
      botId,
      requestId: holdOld.request.requestId,
      invocationId: holdOld.invocation.invocationId,
      principal: desktopPrincipal,
    })
    await vi.waitFor(() => expect(olderCalls).toBe(1))

    const olderReq = host.home.sendHome({ botId, clientMessageId: 'sw-older-req', text: 'older queued request' }, desktopPrincipal)
    host.home.assignRequestSession(olderReq.request.requestId, { environmentId: 'local', sessionId: 'sess-older-race', projectPath: homePath })
    const assignSpy = vi.spyOn(host.home, 'assignRequestSession')
    const olderPromise = host.router.dispatchHomeSend({
      botId,
      requestId: olderReq.request.requestId,
      invocationId: olderReq.invocation.invocationId,
      principal: desktopPrincipal,
    })
    await vi.waitFor(() => expect(assignSpy).toHaveBeenCalledWith(olderReq.request.requestId, expect.objectContaining({ sessionId: 'sess-older-race' })))

    const newerReq = host.home.sendHome({ botId, clientMessageId: 'sw-newer-req', text: '/new fresh then correct' }, desktopPrincipal)
    await host.router.dispatchHomeSend({
      botId,
      requestId: newerReq.request.requestId,
      invocationId: newerReq.invocation.invocationId,
      principal: desktopPrincipal,
    })
    const newerInitialOwner = host.home.getRequest(newerReq.request.requestId)!.assignedSessionRef!.sessionId
    hostTest.db.prepare("UPDATE bot_home_requests SET state = 'dispatched' WHERE request_id = ?").run(newerReq.request.requestId)
    hostTest.db.prepare("UPDATE bot_home_invocations SET status = 'running' WHERE invocation_id = ?").run(newerReq.invocation.invocationId)
    const corrected = await host.router.handoffRequest({
      botId,
      requestId: newerReq.request.requestId,
      fromSessionId: newerInitialOwner,
      target: { kind: 'new' },
      reason: 'newer correction wins',
    })

    releaseOlderBlocker()
    await Promise.all([holdOldPromise, olderPromise])

    expect(
      JSON.parse((hostTest.db.prepare("SELECT value_json FROM bot_kv WHERE bot_id = ? AND key = 'router.lastAcceptedSessionId'").get(botId) as { value_json: string }).value_json),
    ).toBe(corrected.sessionRef.sessionId)
    expect(
      JSON.parse((hostTest.db.prepare("SELECT value_json FROM bot_kv WHERE bot_id = ? AND key = 'router.primaryTaskSessionId'").get(botId) as { value_json: string }).value_json),
    ).toBe(corrected.sessionRef.sessionId)
  }, 15000)

  it('finishes interrupted and cancelled turns once, then accepts a clean turn on the same session', async () => {
    const { botId, homePath, host, knownSessions, emitSessionEvent, makeSession } = setupHost()
    await host.behaviors.ensureWorkspace(homePath)
    const events = vi.spyOn(host.events, 'emit')
    const session = makeSession('home-interrupt')
    knownSessions.set(session.id, { role: 'home' })
    knownSessions.set('work-interrupt', { role: 'work' })
    saveBotSessionRole(hostTest.db, {
      sessionId: session.id, botId, role: 'home', runtimeConfigId: 'default',
      harnessId: 'claude', modelId: 'claude-sonnet-4-6', accessScope: 'local', createdAt: new Date().toISOString(),
    })
    for (const reason of ['client_interrupt', 'cancelled', undefined]) {
      const run = (id: string) => {
        emitSessionEvent(id, { type: 'status_change', status: 'streaming' })
        if (reason) emitSessionEvent(id, { type: 'message_interrupted', messageId: 'a', reason })
        emitSessionEvent(id, { type: 'status_change', status: 'idle' })
      }
      run('work-interrupt')
      session.send = async () => run(session.id)
      const sent = host.home.sendHome({ botId, clientMessageId: reason ?? 'complete', text: 'run' }, desktopPrincipal)
      host.home.assignRequestSession(sent.request.requestId, { environmentId: 'local', sessionId: session.id })
      const outcome = host.router.dispatchHomeSend({
        botId, requestId: sent.request.requestId, invocationId: sent.invocation.invocationId, principal: desktopPrincipal,
      })
      if (reason) await expect(outcome).rejects.toThrow(/interrupted|cancelled/i)
      else await outcome
    }
    await host.events.whenIdle()
    for (const id of [session.id, 'work-interrupt']) {
      const seen = events.mock.calls.map(([event]) => event).filter((e) => e.sessionId === id)
      const starts = seen.filter((e) => e.type === 'turn_started')
      const ends = seen.filter((e) => e.type === 'turn_finished')
      expect(ends.map((e) => e.outcome)).toEqual(['interrupted', 'cancelled', 'completed'])
      expect(ends.map((e) => e.turnId)).toEqual(starts.map((e) => e.turnId))
    }
  }, 15000)
})
