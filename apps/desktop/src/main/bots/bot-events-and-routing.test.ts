import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  BOT_PIPELINE_EVENT_TYPES,
  type BotBehaviorEvent,
  type BotPipelineEventType,
  type BotPipelineManifest,
} from '@superone/shared/bot-program'
import { botHomeIdFor } from '@superone/shared/bot-home'
import { saveBotSessionRole } from '../db/db-bot-home'
import { BotEventDispatcher } from './bot-event-dispatcher'
import { BotBehaviorsService } from './bot-behaviors-service'
import { computeBotConfigRevision, diffBotSpecFields } from './bot-service'
import { desktopPrincipal, hostTest, initBotRuntimeHost } from './bot-runtime-host.test-fixtures'

import { setupHost } from './bot-routing.test-fixtures'

describe('Bot message and lifecycle events', () => {
  it('incurs zero script runs and zero model calls for omitted or empty event subscriptions, and delivers all 16 events when subscribed', async () => {
    const { botId, homePath, host, liveSessions, knownSessions, resumeCalls, makeSession, getLifecycleListener } = setupHost()
    const ws = await host.behaviors.ensureWorkspace(homePath)
    const execSpy = vi.spyOn(host.behaviors, 'executePipeline')

    const homeId = botHomeIdFor(botId)
    const now = new Date().toISOString()
    for (const eventType of BOT_PIPELINE_EVENT_TYPES) {
      if (eventType === 'message_received' || eventType === 'session_created' || eventType === 'session_settled') continue
      await host.events.emit({
        type: eventType,
        eventId: `evt_empty_${eventType}`,
        botId,
        homeId,
        environmentId: 'local',
        occurredAt: now,
      } as BotBehaviorEvent)
    }
    await host.events.whenIdle()
    expect(execSpy).not.toHaveBeenCalled()
    expect(host.behaviors.getLogs(botId, { limit: 50 })).toHaveLength(0)

    const readRecordedEvents = () =>
      (hostTest.db.prepare("SELECT value_json FROM bot_kv WHERE bot_id = ? AND key LIKE 'recorded.event.%' ORDER BY rowid ASC").all(botId) as Array<{ value_json: string }>)
        .map((r) => JSON.parse(r.value_json) as {
          type: string
          eventId?: string
          reason?: string
          outcome?: string
          sessionId?: string
          changedFields?: string[]
          cachedInputTokens?: number
        })

    const recordDir = join(ws.behaviorsDir, 'recorder')
    mkdirSync(recordDir, { recursive: true })
    writeFileSync(
      join(recordDir, 'index.ts'),
      `export const meta = { name: 'Recorder', description: 'Records events in kv' }
export async function run(event, ctx) {
  const key = 'recorded.event.' + (event.eventId || (event.type + '_' + Date.now() + '_' + Math.random()))
  await ctx.kv.set(key, { type: event.type, eventId: event.eventId, reason: event.reason, outcome: event.outcome, sessionId: event.sessionId, changedFields: event.changedFields, cachedInputTokens: event.usage?.cachedInputTokens })
  if (event.type === 'message_posted') {
    await ctx.home.post({ text: 'recursive-guard-child' })
  }
  return {}
}
`,
      'utf8',
    )
    writeFileSync(
      join(recordDir, 'index.test.ts'),
      `export async function test(t) { t.ok(await t.runBehavior('./index.ts', { type: 'bot_created', eventId: 'e1' })) }`,
      'utf8',
    )

    const manifest: BotPipelineManifest = {}
    for (const eventType of BOT_PIPELINE_EVENT_TYPES) {
      manifest[eventType] = eventType === 'message_received'
        ? ['recorder', 'dispatch']
        : ['recorder']
    }
    await host.behaviors.savePipeline(botId, manifest)
    await host.behaviors.deploy(botId, 'Subscribe to all 16 events')

    const listener = getLifecycleListener()!
    listener.onBotCreated?.({ bot: hostTest.row!, configRevision: computeBotConfigRevision(hostTest.row!.spec!) })
    const spec2 = { ...hostTest.row!.spec!, description: 'Updated desc' }
    const diffFields = diffBotSpecFields(hostTest.row!.spec!, spec2)
    expect(diffFields).toEqual(['description'])
    expect(diffBotSpecFields(hostTest.row!.spec!, { ...hostTest.row!.spec! })).toEqual([])
    listener.onBotUpdated?.({ bot: hostTest.row!, changedFields: diffFields, configRevision: computeBotConfigRevision(spec2) })

    knownSessions.set('sess-unloaded', { role: 'home' })
    saveBotSessionRole(hostTest.db, {
      sessionId: 'sess-unloaded',
      botId,
      role: 'home',
      harnessId: 'claude',
      accessScope: 'local',
      title: 'Unloaded Home',
      createdAt: now,
    })

    const listed = await host.behaviors.executePipeline(botId, 'bot_created', { type: 'bot_created', eventId: 'noop-check' })
    expect(listed.error).toBeUndefined()
    expect(resumeCalls).toEqual([])

    const req = host.home.sendHome({ botId, clientMessageId: 'm4-1', text: 'hello' }, desktopPrincipal)
    host.home.assignRequestSession(req.request.requestId, { environmentId: 'local', sessionId: 'sess-unloaded' })
    await host.router.dispatchHomeSend({
      botId,
      requestId: req.request.requestId,
      invocationId: req.invocation.invocationId,
      principal: desktopPrincipal,
    })
    expect(resumeCalls).toEqual(['sess-unloaded'])

    const reqHandoff = host.home.sendHome({ botId, clientMessageId: 'm4-2', text: 'wrong target' }, desktopPrincipal)
    host.home.assignRequestSession(reqHandoff.request.requestId, { environmentId: 'local', sessionId: 'sess-unloaded' })
    await host.router.handoffRequest({
      botId,
      requestId: reqHandoff.request.requestId,
      fromSessionId: 'sess-unloaded',
      target: { kind: 'new' },
      reason: 'belongs elsewhere',
    })

    const post = host.home.commitPost({
      botId,
      text: 'final posted answer',
      sourceRef: { environmentId: 'local', sessionId: 'sess-home-1', role: 'home' },
    })
    expect(post.deduplicated).toBe(false)

    listener.onSessionControlChanged?.({
      botId,
      sessionId: 'work-1',
      previousController: 'bot',
      newController: 'user',
      previousParentSessionId: 'sess-home-1',
      newParentSessionId: null,
      reason: 'takeover',
    })
    await host.notifySessionSettled({
      botId,
      sessionId: 'work-1',
      role: 'work',
      status: 'completed',
    })

    hostTest.row = { ...hostTest.row!, pausedAt: now }
    listener.onBotPaused?.({ bot: hostTest.row, pausedAt: now })
    listener.onSessionControlChanged?.({
      botId,
      sessionId: 'work-2',
      previousController: 'bot',
      newController: 'user',
      previousParentSessionId: 'sess-home-1',
      newParentSessionId: null,
      reason: 'detach',
    })
    await host.events.whenIdle()
    const pausedList = readRecordedEvents()
    expect(pausedList.some((e) => e.type === 'bot_paused')).toBe(false)
    expect(pausedList.some((e) => e.type === 'session_control_changed' && e.sessionId === 'work-2')).toBe(false)

    hostTest.row = { ...hostTest.row!, pausedAt: null }
    listener.onBotResumed?.({ bot: hostTest.row, pausedAt: now, resumedAt: new Date().toISOString(), pauseDurationMs: 1000 })
    await host.events.whenIdle()

    const afterResume = readRecordedEvents()
    const pauseIdx = afterResume.findIndex((e) => e.type === 'bot_paused')
    const detachIdx = afterResume.findIndex((e) => e.type === 'session_control_changed' && e.sessionId === 'work-2')
    const resumeIdx = afterResume.findIndex((e) => e.type === 'bot_resumed')
    expect(pauseIdx).toBeGreaterThan(-1)
    expect(detachIdx).toBeGreaterThan(pauseIdx)
    expect(resumeIdx).toBeGreaterThan(detachIdx)

    const postedEvents = afterResume.filter((e) => e.type === 'message_posted')
    expect(postedEvents).toHaveLength(1)
    const homeEntries = host.home.readHome({ botId }, desktopPrincipal).entries
    expect(homeEntries.filter((e) => e.text === 'recursive-guard-child')).toHaveLength(1)

    const savedRow = hostTest.row!
    hostTest.row = null
    hostTest.deletedRow = {
      id: botId,
      name: savedRow.name,
      spec: savedRow.spec,
      homePath,
      createdAt: savedRow.createdAt,
      deletedAt: now,
    }
    listener.onBotArchived?.({ bot: savedRow, archivedAt: now })
    await host.events.whenIdle()
    expect(host.home.listPendingBehaviorEvents(botId, ['buffered_archived']).map((e) => e.eventType)).toContain('bot_archived')
    const beforeRestore = readRecordedEvents()
    expect(beforeRestore.some((e) => e.type === 'bot_archived')).toBe(false)

    hostTest.row = savedRow
    hostTest.deletedRow = null
    listener.onBotRestored?.({
      bot: savedRow,
      archivedAt: now,
      restoredAt: new Date().toISOString(),
      archiveDurationMs: 5000,
      configRevision: computeBotConfigRevision(savedRow.spec!),
    })
    await host.events.whenIdle()

    const reqDirect = host.home.sendHome({ botId, clientMessageId: 'm4-3', text: 'intake event' }, desktopPrincipal)
    await host.router.dispatchHomeSend({
      botId,
      requestId: reqDirect.request.requestId,
      invocationId: reqDirect.invocation.invocationId,
      principal: desktopPrincipal,
    })
    await host.events.whenIdle()

    await host.events.emit({
      type: 'task_finished', eventId: 'evt_task_test', botId, homeId, environmentId: 'local', occurredAt: now,
      taskId: 'task-test', batchId: 'batch-test', requestId: 'req-test', invocationId: 'inv-test', status: 'completed',
    })
    const finalRecorded = readRecordedEvents()
    const finalTypes = finalRecorded.map((e) => e.type)
    expect(finalTypes).toContain('bot_archived')
    const archiveIdx = finalTypes.indexOf('bot_archived')
    const restoreIdx = finalTypes.indexOf('bot_restored')
    expect(archiveIdx).toBeGreaterThan(-1)
    expect(restoreIdx).toBeGreaterThan(archiveIdx)

    const seenTypes = new Set(finalRecorded.map((e) => e.type as BotPipelineEventType))
    for (const expectedType of BOT_PIPELINE_EVENT_TYPES) {
      expect(seenTypes.has(expectedType), `missing event ${expectedType}`).toBe(true)
    }
    expect(finalRecorded.some((e) => e.type === 'turn_finished' && e.outcome === 'completed' && e.cachedInputTokens === 80)).toBe(true)
    const failedDeliveries = hostTest.db.prepare("SELECT event_id, event_type, status, last_error FROM bot_event_deliveries WHERE bot_id = ? AND status = 'failed'").all(botId)
    expect(failedDeliveries).toEqual([])

    hostTest.row = null
    hostTest.deletedRow = {
      id: botId,
      name: savedRow.name,
      spec: savedRow.spec,
      homePath,
      createdAt: savedRow.createdAt,
      deletedAt: now,
    }
    listener.onBotArchived?.({ bot: savedRow, archivedAt: now })
    await host.events.whenIdle()
    expect(host.home.listPendingBehaviorEvents(botId, ['buffered_archived']).map((e) => e.eventType)).toContain('bot_archived')
    listener.onBotPurged?.({ botId })
    expect(host.home.listPendingBehaviorEvents(botId, ['pending', 'buffered_paused', 'buffered_archived'])).toHaveLength(0)

    makeSession('sess-read-only', [
      { id: 'm1', role: 'user', content: [{ type: 'text', text: 'first prompt' }] },
      { id: 'm2', role: 'user', content: '', attachments: [{ name: 'shot.png', mimeType: 'image/png', kind: 'image' }] },
    ])
    liveSessions.delete('sess-read-only')
  }, 15000)

  it('emits 1 message_received, 2 message_routed, and 1 message_posted for a corrected request, and 0 message_routed for a direct post', async () => {
    const { botId, homePath, host } = setupHost()
    const ws = await host.behaviors.ensureWorkspace(homePath)
    const readCountEvents = () =>
      (hostTest.db.prepare("SELECT value_json FROM bot_kv WHERE bot_id = ? AND key LIKE 'count.event.%' ORDER BY rowid ASC").all(botId) as Array<{ value_json: string }>)
        .map((r) => JSON.parse(r.value_json) as { type: string; requestId?: string; reason?: string; sessionId?: string; previousSessionId?: string })

    const trackerDir = join(ws.behaviorsDir, 'tracker')
    mkdirSync(trackerDir, { recursive: true })
    writeFileSync(
      join(trackerDir, 'index.ts'),
      `export async function run(event, ctx) {
  const key = 'count.event.' + (event.eventId || (event.type + '_' + Date.now() + '_' + Math.random()))
  await ctx.kv.set(key, { type: event.type, requestId: event.requestId, reason: event.reason, sessionId: event.sessionId, previousSessionId: event.previousSessionId })
  if (event.type === 'message_received' && event.text === 'ping') {
    await ctx.home.post({ text: 'pong', replyTo: event.entryId })
    return { stop: true }
  }
  return {}
}
`,
      'utf8',
    )
    writeFileSync(
      join(trackerDir, 'index.test.ts'),
      `export async function test(t) { t.ok(await t.runBehavior('./index.ts', { type: 'message_received', text: 'x' })) }`,
      'utf8',
    )
    await host.behaviors.savePipeline(botId, {
      message_received: ['tracker', 'dispatch'],
      message_routed: ['tracker'],
      message_posted: ['tracker'],
      session_settled: [],
    })
    await host.behaviors.deploy(botId, 'Track message lifecycle')

    const direct = host.home.sendHome({ botId, clientMessageId: 'direct-1', text: 'ping' }, desktopPrincipal)
    await host.router.dispatchHomeSend({
      botId,
      requestId: direct.request.requestId,
      invocationId: direct.invocation.invocationId,
      principal: desktopPrincipal,
    })
    await host.events.whenIdle()

    const afterDirect = readCountEvents()
    const directEvents = afterDirect.filter((e) => e.requestId === direct.request.requestId)
    expect(directEvents.filter((e) => e.type === 'message_received')).toHaveLength(1)
    expect(directEvents.filter((e) => e.type === 'message_routed')).toHaveLength(0)
    expect(directEvents.filter((e) => e.type === 'message_posted')).toHaveLength(1)

    const corrected = host.home.sendHome({ botId, clientMessageId: 'corr-1', text: 'needs handoff' }, desktopPrincipal)
    await host.router.dispatchHomeSend({
      botId,
      requestId: corrected.request.requestId,
      invocationId: corrected.invocation.invocationId,
      principal: desktopPrincipal,
    })
    const initialOwner = host.home.getRequest(corrected.request.requestId)!.assignedSessionRef!.sessionId
    hostTest.db.prepare("UPDATE bot_home_requests SET state = 'dispatched' WHERE request_id = ?").run(corrected.request.requestId)
    hostTest.db.prepare("UPDATE bot_home_invocations SET status = 'running' WHERE invocation_id = ?").run(corrected.invocation.invocationId)
    const handoff = await host.router.handoffRequest({
      botId,
      requestId: corrected.request.requestId,
      fromSessionId: initialOwner,
      target: { kind: 'new' },
      reason: 'moved to correct thread',
    })
    hostTest.db.prepare("UPDATE bot_home_requests SET state = 'dispatched' WHERE request_id = ?").run(corrected.request.requestId)
    hostTest.db.prepare("UPDATE bot_home_invocations SET status = 'running' WHERE invocation_id = ?").run(corrected.invocation.invocationId)
    host.home.commitPost({
      botId,
      requestId: corrected.request.requestId,
      expectedSessionId: handoff.sessionRef.sessionId,
      expectedEnvironmentId: 'local',
      text: 'answered after handoff',
      sourceRef: { environmentId: 'local', sessionId: handoff.sessionRef.sessionId, role: 'home' },
    })
    await host.events.whenIdle()

    const allEvents = readCountEvents()
    const corrEvents = allEvents.filter((e) => e.requestId === corrected.request.requestId)
    expect(corrEvents.filter((e) => e.type === 'message_received')).toHaveLength(1)
    expect(corrEvents.filter((e) => e.type === 'message_routed')).toEqual([
      expect.objectContaining({ type: 'message_routed', reason: 'dispatch', sessionId: initialOwner }),
      expect.objectContaining({ type: 'message_routed', reason: 'handoff', sessionId: handoff.sessionRef.sessionId, previousSessionId: initialOwner }),
    ])
    expect(corrEvents.filter((e) => e.type === 'message_posted')).toHaveLength(1)
  }, 15000)

  it('prevents duplicate handler effects during overlapping resume/flush, guards async pause races, and resumes pending events on restart', async () => {
    const { botId, homePath, host, fakeBots, fakeSessions } = setupHost({ botId: 'bot-race' })
    const ws = await host.behaviors.ensureWorkspace(homePath)

    let releaseHandler!: () => void
    const handlerBlocked = new Promise<void>((resolve) => {
      releaseHandler = resolve
    })
    const executedEventIds: string[] = []
    let paused = false
    let pauseDuringSubCheck = false

    const dispatcher = new BotEventDispatcher({
      home: host.home,
      behaviors: {
        hasEventSubscription: async () => {
          if (pauseDuringSubCheck) {
            paused = true
            pauseDuringSubCheck = false
          }
          return true
        },
        executePipeline: async (_botId, eventType, eventPayload) => {
          const evId = (eventPayload as { eventId?: string })?.eventId ?? ''
          executedEventIds.push(evId)
          if (evId === 'evt_overlap_1') {
            await handlerBlocked
          }
          return { eventType, stopped: false, runs: [] }
        },
      } as unknown as BotBehaviorsService,
      resolveBotState: () => ({
        exists: true,
        local: true,
        paused,
        archived: false,
        canRun: !paused,
      }),
      commitHomePost: async () => ({ entryId: 'e-noop', deduplicated: false }),
    })

    const homeId = botHomeIdFor(botId)
    const p1 = dispatcher.emit({
      type: 'turn_finished',
      eventId: 'evt_overlap_1',
      botId,
      homeId,
      environmentId: 'local',
      occurredAt: new Date().toISOString(),
      sessionId: 'sess-race-1',
      role: 'home',
      turnId: 'turn-1',
      requestIds: [],
      outcome: 'completed',
      elapsedMs: 10,
    })
    await new Promise((r) => setTimeout(r, 20))
    const pFlush = dispatcher.flushPending(botId)
    const pResume = dispatcher.emit({
      type: 'bot_resumed',
      eventId: 'evt_resume_overlap',
      botId,
      homeId,
      environmentId: 'local',
      occurredAt: new Date().toISOString(),
      pausedAt: new Date().toISOString(),
      resumedAt: new Date().toISOString(),
      pauseDurationMs: 100,
    })
    releaseHandler()
    await Promise.all([p1, pFlush, pResume])
    await dispatcher.whenIdle()
    expect(executedEventIds.filter((id) => id === 'evt_overlap_1')).toHaveLength(1)
    expect(executedEventIds.filter((id) => id === 'evt_resume_overlap')).toHaveLength(1)

    pauseDuringSubCheck = true
    await dispatcher.emit({
      type: 'session_resumed',
      eventId: 'evt_async_pause_race',
      botId,
      homeId,
      environmentId: 'local',
      occurredAt: new Date().toISOString(),
      sessionId: 'sess-race-2',
      role: 'home',
      previousActivityAt: null,
      reason: 'dispatch',
    })
    await dispatcher.whenIdle()
    expect(host.home.getBehaviorEventStatus('evt_async_pause_race')).toBe('buffered_paused')
    expect(executedEventIds.filter((id) => id === 'evt_async_pause_race')).toHaveLength(0)

    paused = false
    await dispatcher.emit({
      type: 'bot_resumed',
      eventId: 'evt_resume_after_race',
      botId,
      homeId,
      environmentId: 'local',
      occurredAt: new Date().toISOString(),
      pausedAt: new Date().toISOString(),
      resumedAt: new Date().toISOString(),
      pauseDurationMs: 50,
    })
    await dispatcher.whenIdle()
    expect(host.home.getBehaviorEventStatus('evt_async_pause_race')).toBe('delivered')
    expect(executedEventIds.filter((id) => id === 'evt_async_pause_race')).toHaveLength(1)
    dispatcher.dispose()

    const restartDir = join(ws.behaviorsDir, 'restart-rec')
    mkdirSync(restartDir, { recursive: true })
    writeFileSync(
      join(restartDir, 'index.ts'),
      `export const meta = { name: 'Restart Recorder' }
export async function run(event, ctx) {
  const prev = (await ctx.kv.get('restart.events')) || []
  prev.push(event.eventId)
  await ctx.kv.set('restart.events', prev)
  return {}
}
`,
      'utf8',
    )
    writeFileSync(
      join(restartDir, 'index.test.ts'),
      `export async function test(t) { t.ok(await t.runBehavior('./index.ts', { type: 'bot_updated', eventId: 'e' }, { kv: { get: async () => [], set: async () => {} } })) }`,
      'utf8',
    )
    await host.behaviors.savePipeline(botId, { message_received: ['dispatch'], bot_updated: ['restart-rec'] })
    await host.behaviors.deploy(botId, 'restart rec')

    host.home.enqueueBehaviorEvent(
      {
        type: 'bot_updated',
        eventId: 'evt_pending_across_restart',
        botId,
        homeId,
        environmentId: 'local',
        occurredAt: new Date().toISOString(),
        changedFields: ['description'],
        configRevision: 'rev_restart',
      },
      'pending',
    )
    host.dispose()

    const reopened = initBotRuntimeHost({
      bots: fakeBots,
      sessions: fakeSessions,
      sendIpc: () => {},
    })
    hostTest.disposers.push(() => reopened.dispose())
    await reopened.events.whenIdle()

    expect(reopened.home.getBehaviorEventStatus('evt_pending_across_restart')).toBe('delivered')
    expect(
      JSON.parse((hostTest.db.prepare("SELECT value_json FROM bot_kv WHERE bot_id = ? AND key = 'restart.events'").get(botId) as { value_json: string }).value_json),
    ).toEqual(['evt_pending_across_restart'])
  }, 15000)

  it('covers work session turns and session_settled when evolution is disabled vs enabled in pipeline with ctx.home.post and no duplicate or accidental learning', async () => {
    const { botId, homePath, host, knownSessions, emitSessionEvent, getLifecycleListener } = setupHost({
      botId: 'bot-work-events',
    })
    const ws = await host.behaviors.ensureWorkspace(homePath)

    const hookDir = join(ws.behaviorsDir, 'work-hook')
    mkdirSync(hookDir, { recursive: true })
    writeFileSync(
      join(hookDir, 'index.ts'),
      `export const meta = { name: 'Work Hook' }
export async function run(event, ctx) {
  const prev = (await ctx.kv.get('work.events')) || []
  prev.push({ type: event.type, role: event.role, sessionId: event.sessionId, outcome: event.outcome })
  await ctx.kv.set('work.events', prev)
  if (event.type === 'session_settled') {
    await ctx.home.post({ text: 'Settled notice for ' + event.sessionId })
  }
  return {}
}
`,
      'utf8',
    )
    writeFileSync(
      join(hookDir, 'index.test.ts'),
      `export async function test(t) { t.ok(await t.runBehavior('./index.ts', { type: 'session_settled', sessionId: 's1' }, { kv: { get: async () => [], set: async () => {} }, home: { post: async () => ({ entryId: 'e' }) } })) }`,
      'utf8',
    )
    await host.behaviors.savePipeline(botId, {
      message_received: ['dispatch'],
      session_created: ['work-hook'],
      turn_started: ['work-hook'],
      turn_finished: ['work-hook'],
      session_settled: [{ id: 'evolution', enabled: false }, 'work-hook'],
    })
    await host.behaviors.deploy(botId, 'work hooks')

    knownSessions.set('work-1', { role: 'work' })
    knownSessions.set('review-1', { role: 'review', review: true })
    getLifecycleListener()?.onSessionCreated?.({
      bot: hostTest.row,
      sessionId: 'work-1',
      role: 'work',
      reason: 'work',
      supervisingParentSessionId: 'sess-home-1',
    })
    emitSessionEvent('review-1', { type: 'status_change', status: 'streaming' })
    emitSessionEvent('review-1', { type: 'status_change', status: 'idle' })
    emitSessionEvent('work-1', { type: 'status_change', status: 'streaming' })
    emitSessionEvent('work-1', { type: 'message_usage', inputTokens: 200, outputTokens: 50, cacheReadTokens: 40, costUsd: 0.002 })
    emitSessionEvent('work-1', { type: 'status_change', status: 'idle' })
    await host.events.whenIdle()

    await host.notifySessionSettled({
      botId,
      sessionId: 'work-1',
      role: 'work',
      status: 'completed',
    })
    await host.events.whenIdle()

    const recorded = JSON.parse(
      (hostTest.db.prepare("SELECT value_json FROM bot_kv WHERE bot_id = ? AND key = 'work.events'").get(botId) as { value_json: string }).value_json,
    ) as Array<{ type: string; role?: string; sessionId?: string; outcome?: string }>
    expect(recorded).toEqual([
      { type: 'session_created', role: 'work', sessionId: 'work-1' },
      { type: 'turn_started', role: 'work', sessionId: 'work-1' },
      { type: 'turn_finished', role: 'work', sessionId: 'work-1', outcome: 'completed' },
      { type: 'session_settled', role: 'work', sessionId: 'work-1' },
    ])
    const homeEntriesDisabled = host.home.readHome({ botId, limit: 20 }, desktopPrincipal).entries
    expect(homeEntriesDisabled.some((e) => e.text === 'Settled notice for work-1')).toBe(true)
    expect(hostTest.db.prepare("SELECT value_json FROM bot_kv WHERE bot_id = ? AND key = 'evolution.pendingSessions'").get(botId)).toBeUndefined()

    await host.behaviors.savePipeline(botId, {
      message_received: ['dispatch'],
      session_created: ['work-hook'],
      turn_started: ['work-hook'],
      turn_finished: ['work-hook'],
      session_settled: ['evolution', 'work-hook'],
    })
    await host.behaviors.deploy(botId, 'enable evolution')
    knownSessions.set('work-2', { role: 'work' })
    await host.notifySessionSettled({
      botId,
      sessionId: 'work-2',
      role: 'work',
      status: 'completed',
    })
    await host.events.whenIdle()

    const recordedAfterEnabled = JSON.parse(
      (hostTest.db.prepare("SELECT value_json FROM bot_kv WHERE bot_id = ? AND key = 'work.events'").get(botId) as { value_json: string }).value_json,
    ) as Array<{ type: string; sessionId?: string }>
    expect(recordedAfterEnabled.filter((e) => e.type === 'session_settled' && e.sessionId === 'work-2')).toHaveLength(1)
    const homeEntriesEnabled = host.home.readHome({ botId, limit: 20 }, desktopPrincipal).entries
    expect(homeEntriesEnabled.some((e) => e.text === 'Settled notice for work-2')).toBe(true)
    const pendingEvolution = JSON.parse(
      (hostTest.db.prepare("SELECT value_json FROM bot_kv WHERE bot_id = ? AND key = 'evolution.pendingSessions'").get(botId) as { value_json: string }).value_json,
    ) as string[]
    expect(pendingEvolution).toEqual(['work-2'])
  }, 15000)
})
