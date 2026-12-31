import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BotSpec } from '@superone/shared/bot'
import type { BotHomePrincipal } from '@superone/shared/bot-home'
import type { BotRouterEvent } from '@superone/shared/bot-program'
import { TaskBudgetController } from '@superone/runtime/bot'
import { BotHomeService } from './bot-home-service'
import { BotHomeRouter, resolveEffectiveRuntime, type BotRouterBotMeta } from './bot-home-router'

describe('BotHomeRouter', () => {
  const temps: string[] = []
  const dbs: Database.Database[] = []
  const routers: BotHomeRouter[] = []

  afterEach(() => {
    for (const r of routers.splice(0)) r.dispose()
    for (const db of dbs.splice(0)) {
      if (db.open) db.close()
    }
    for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true })
  })

  function setup() {
    const dir = mkdtempSync(join(tmpdir(), 'superone-bot-router-'))
    temps.push(dir)
    const botId = 'bot-1'
    const homePath = join(dir, 'home')
    mkdirSync(homePath, { recursive: true })
    const dbPath = join(dir, 'router.db')
    const db = new Database(dbPath)
    dbs.push(db)
    const spec: BotSpec = {
      version: 1,
      name: 'RouterBot',
      description: 'Test bot',
      runtime: { harnessId: 'claude', model: 'claude-sonnet-4-6' },
      computer: { kind: 'host' },
      runtimes: [
        { id: 'fast', label: 'Fast', harnessId: 'claude', model: 'claude-haiku-4-5' },
      ],
    }
    const meta: BotRouterBotMeta = {
      botId,
      homePath,
      environmentId: 'local',
      spec,
      reviewEnabled: true,
    }
    const home = new BotHomeService({
      db: () => db,
      resolveBot: (id) => (id === botId ? { botId, projectPath: homePath, environmentId: 'local' } : null),
    })
    return { db, dbPath, home, botId, homePath, meta }
  }

  it('enforces runtime resolution and task budget controls', () => {
    const { meta } = setup()
    expect(resolveEffectiveRuntime(meta).model).toBe('claude-sonnet-4-6')
    expect(resolveEffectiveRuntime(meta, 'fast').model).toBe('claude-haiku-4-5')

    const budget = new TaskBudgetController({ maxCostUsd: 0.5, maxCalls: 2 })
    const first = budget.reserve({ pricingKnown: true, estimatedCostUsd: 0.3 })
    expect(first.ok).toBe(true)
    const second = budget.reserve({ pricingKnown: true, estimatedCostUsd: 0.4 })
    expect(second.ok).toBe(false)
    if (first.ok) first.reservation.release({ inputTokens: 100, outputTokens: 50, costUsd: 0.35, pricingKnown: true })
    expect(budget.snapshot()).toMatchObject({ calls: 1, costUsd: 0.35, pricingKnown: true })
  })

  it('falls back on corrupt or unhandled pipelines before any effects', async () => {
    const { db, home, botId, meta, homePath } = setup()
    const dispatchToHarness = vi.fn(async () => ({
      sessionRef: { environmentId: 'local', sessionId: 'sess-home', projectPath: homePath },
    }))
    const router = new BotHomeRouter({
      db: () => db,
      home,
      resolveBot: (id) => (id === botId ? meta : null),
      dispatchToHarness,
      executeMessagePipeline: async ({ event, homePost, sessionsSend }) => {
        if (event.text === 'ping') {
          await homePost({ text: 'pong' })
          return { stopped: true }
        }
        if (event.text === 'broken') {
          return { stopped: false, pipelineError: true, error: 'bad pipeline.json' }
        }
        if (event.text === 'noop') {
          return { stopped: false }
        }
        await sessionsSend({ target: { kind: 'new' } })
        return { stopped: false }
      },
    })
    routers.push(router)

    const pingReq = home.sendHome({ botId, text: 'ping', clientMessageId: 'cm-ping' }, { principalId: 'u1', kind: 'host' })
    const pingRun = await router.dispatchHomeSend({
      botId,
      requestId: pingReq.request.requestId,
      invocationId: pingReq.invocation.invocationId,
      principal: { principalId: 'u1', kind: 'host' },
    })
    expect(pingRun?.result).toEqual({ kind: 'local_reply' })
    expect(dispatchToHarness).not.toHaveBeenCalled()
    expect(home.readHome({ botId, limit: 10 }, { principalId: 'u1', kind: 'host' }).entries.some((e) => e.text === 'pong')).toBe(true)

    const sendReq = home.sendHome({ botId, text: 'hello', clientMessageId: 'cm-send' }, { principalId: 'u1', kind: 'host' })
    await router.dispatchHomeSend({
      botId,
      requestId: sendReq.request.requestId,
      invocationId: sendReq.invocation.invocationId,
      principal: { principalId: 'u1', kind: 'host' },
    })
    expect(dispatchToHarness).toHaveBeenCalledTimes(1)

    const brokenReq = home.sendHome({ botId, text: 'broken', clientMessageId: 'cm-broken' }, { principalId: 'u1', kind: 'host' })
    const brokenRun = await router.dispatchHomeSend({
      botId,
      requestId: brokenReq.request.requestId,
      invocationId: brokenReq.invocation.invocationId,
      principal: { principalId: 'u1', kind: 'host' },
    })
    expect(brokenRun?.status).toBe('completed')
    expect(brokenRun?.fallbackFromError).toBe('bad pipeline.json')
    expect(dispatchToHarness).toHaveBeenCalledTimes(2)

    const noopReq = home.sendHome({ botId, text: 'noop', clientMessageId: 'cm-noop' }, { principalId: 'u1', kind: 'host' })
    const noopRun = await router.dispatchHomeSend({
      botId,
      requestId: noopReq.request.requestId,
      invocationId: noopReq.invocation.invocationId,
      principal: { principalId: 'u1', kind: 'host' },
    })
    expect(noopRun?.status).toBe('completed')
    expect(noopRun?.result).toMatchObject({ kind: 'agent_handoff' })
    expect(dispatchToHarness).toHaveBeenCalledTimes(3)
  })

  it('resolves exact request past 20 entries and preserves clientMessageId, attachments, source, replyToEntryId and newContext', async () => {
    const principal: BotHomePrincipal = {
      principalId: 'desktop:owner',
      kind: 'desktop_window',
      connectionId: 'window:1',
      windowId: '1',
    }
    const { db, home, botId, homePath, meta } = setup()
    const captured: BotRouterEvent[] = []
    const router = new BotHomeRouter({
      db: () => db,
      home,
      resolveBot: (id) => (id === botId ? meta : null),
      executeMessagePipeline: async ({ sessionsSend }) => {
        await sessionsSend({ target: { kind: 'new' } })
        return { stopped: false }
      },
      dispatchToHarness: async (input) => {
        captured.push(input.event)
        return {
          sessionRef: { environmentId: 'local', sessionId: 'sess-1', projectPath: homePath },
        }
      },
    })
    routers.push(router)

    const staged1 = home.stageAttachment(
      { botId, id: 'a1', name: 'sample.png', mimeType: 'image/png', base64: Buffer.from('png-1').toString('base64') },
      principal,
    )
    const staged2 = home.stageAttachment(
      { botId, id: 'a2', name: 'photo.png', mimeType: 'image/png', base64: Buffer.from('png-2').toString('base64') },
      principal,
    )
    const prev = home.sendHome({ botId, clientMessageId: 'prev-000', text: 'previous message' }, principal)
    const first = home.sendHome(
      {
        botId,
        clientMessageId: 'mobile-001',
        text: 'first-input',
        attachments: [staged1],
        replyToEntryId: prev.entry.entryId,
        source: 'forward',
        newContext: true,
      },
      principal,
    )
    for (let i = 0; i < 25; i++) {
      home.sendHome({ botId, clientMessageId: `filler-${i}`, text: `filler-${i}` }, principal)
    }

    await router.dispatchHomeSend({
      botId,
      requestId: first.request.requestId,
      invocationId: first.invocation.invocationId,
      principal,
    })

    expect(captured).toHaveLength(1)
    expect(captured[0]?.text).toBe('first-input')
    expect(captured[0]?.entryId).toBe(first.entry.entryId)
    expect(captured[0]?.clientMessageId).toBe('mobile-001')
    expect(captured[0]?.attachments?.[0]?.refId).toBe(staged1.refId)
    expect(captured[0]?.attachments?.[0]?.name).toBe('sample.png')
    expect(captured[0]?.replyToEntryId).toBe(prev.entry.entryId)
    expect(captured[0]?.source).toBe('forward')
    expect(captured[0]?.newContext).toBe(true)

    const attOnly = home.sendHome(
      {
        botId,
        clientMessageId: 'att-only-1',
        text: '',
        attachments: [staged2],
      },
      principal,
    )
    await router.dispatchHomeSend({
      botId,
      requestId: attOnly.request.requestId,
      invocationId: attOnly.invocation.invocationId,
      principal,
    })
    expect(captured).toHaveLength(2)
    expect(captured[1]?.clientMessageId).toBe('att-only-1')
    expect(captured[1]?.attachments?.[0]?.name).toBe('photo.png')
  })

  it('recovers claimed-but-unhanded-off dispatch after crash without blindly replaying accepted handoffs', () => {
    const principal: BotHomePrincipal = {
      principalId: 'desktop:owner',
      kind: 'desktop_window',
      connectionId: 'window:1',
      windowId: '1',
    }
    const { dbPath, db, botId, homePath } = setup()
    const homeBoot1 = new BotHomeService({
      db: () => db,
      bootId: 'boot-1',
      resolveBot: (id) => (id === botId ? { botId, projectPath: homePath, environmentId: 'local' } : null),
    })

    const unhanded = homeBoot1.sendHome({ botId, clientMessageId: 'crash-before-handoff', text: 'recover me' }, principal)
    expect(homeBoot1.claimPendingDispatch(unhanded.invocation.invocationId, 'rev-1')?.status).toBe('running')

    const accepted = homeBoot1.sendHome({ botId, clientMessageId: 'crash-after-handoff', text: 'do not replay blindly' }, principal)
    homeBoot1.claimPendingDispatch(accepted.invocation.invocationId, 'rev-1')
    homeBoot1.markInvocationHandoffAccepted(accepted.invocation.invocationId, { environmentId: 'local', sessionId: 'sess-live' })

    db.close()
    const db2 = new Database(dbPath)
    dbs.push(db2)
    const homeBoot2 = new BotHomeService({
      db: () => db2,
      bootId: 'boot-2',
      resolveBot: (id) => (id === botId ? { botId, projectPath: homePath, environmentId: 'local' } : null),
    })

    const pending = homeBoot2.reconcilePendingDispatches(botId)
    expect(pending.map((p) => p.request.clientMessageId)).toEqual(['crash-before-handoff'])

    const uncertain = homeBoot2.listUncertainDispatches(botId)
    expect(uncertain.map((u) => u.request.clientMessageId)).toEqual(['crash-after-handoff'])
  })

  it('enforces requireKnownPricing hard cost limit honestly when pricing estimator is absent', async () => {
    const principal: BotHomePrincipal = {
      principalId: 'desktop:owner',
      kind: 'desktop_window',
      connectionId: 'window:1',
      windowId: '1',
    }
    const { db, home, botId, meta } = setup()
    meta.spec = {
      ...meta.spec,
      budget: { maxCostUsd: 5, requireKnownPricing: true },
    }
    const dispatchSpy = vi.fn()
    const router = new BotHomeRouter({
      db: () => db,
      home,
      resolveBot: (id) => (id === botId ? meta : null),
      executeMessagePipeline: async ({ sessionsSend }) => {
        await sessionsSend({ target: { kind: 'new' } })
        return { stopped: false }
      },
      dispatchToHarness: dispatchSpy,
    })
    routers.push(router)
    const sent = home.sendHome({ botId, clientMessageId: 'budget-unknown-1', text: 'check budget' }, principal)
    await expect(
      router.dispatchHomeSend({
        botId,
        requestId: sent.request.requestId,
        invocationId: sent.invocation.invocationId,
        principal,
      }),
    ).rejects.toThrow('Pricing data unavailable')
    expect(home.getInvocationStatus(sent.invocation.invocationId)).toBe('failed')
    expect(dispatchSpy).not.toHaveBeenCalled()
  })

  it('creates peer Home sessions concurrently without auto-settling existing sessions and preserves per-Bot intake order', async () => {
    const { db, home, botId, meta, homePath } = setup()
    const settledEvents: unknown[] = []
    const intakeOrder: string[] = []
    const interrupted: string[] = []
    let releaseA!: () => void
    const holdA = new Promise<void>((r) => { releaseA = r })
    let nextNew = 0
    const router = new BotHomeRouter({
      db: () => db,
      home,
      resolveBot: (id) => (id === botId ? meta : null),
      onSessionSettled: (ev) => { settledEvents.push(ev) },
      onInterruptSession: async (_bot, ref) => { interrupted.push(ref.sessionId) },
      resolveSessionTarget: async ({ target }) => {
        if (target.kind === 'existing') {
          return { sessionRef: { environmentId: 'local', sessionId: target.sessionId, projectPath: homePath } }
        }
        nextNew += 1
        return { sessionRef: { environmentId: 'local', sessionId: `home-peer-${nextNew}`, projectPath: homePath }, created: true }
      },
      dispatchToHarness: async (input) => {
        const sid = input.target?.kind === 'existing' ? input.target.sessionId : 'home-peer-unknown'
        if (sid === 'home-peer-1') {
          await holdA
        }
        return { sessionRef: { environmentId: 'local', sessionId: sid, projectPath: homePath } }
      },
      executeMessagePipeline: async ({ event, sessionsSend }) => {
        intakeOrder.push(event.text)
        await sessionsSend({ target: { kind: 'new' } })
        return { stopped: true }
      },
    })
    routers.push(router)

    const reqA = home.sendHome({ botId, text: 'Task A', clientMessageId: 'cm-a' }, { principalId: 'u1', kind: 'host' })
    const reqB = home.sendHome({ botId, text: 'Task B', clientMessageId: 'cm-b' }, { principalId: 'u1', kind: 'host' })

    const pA = router.dispatchHomeSend({ botId, requestId: reqA.request.requestId, invocationId: reqA.invocation.invocationId, principal: { principalId: 'u1', kind: 'host' } })
    const pB = router.dispatchHomeSend({ botId, requestId: reqB.request.requestId, invocationId: reqB.invocation.invocationId, principal: { principalId: 'u1', kind: 'host' } })

    const runB = await pB
    expect(runB?.status).toBe('completed')
    expect(intakeOrder).toEqual(['Task A', 'Task B'])
    expect(settledEvents).toEqual([])

    releaseA()
    const runA = await pA
    expect(runA?.status).toBe('completed')
    expect(home.getRequest(reqA.request.requestId)?.assignedSessionRef?.sessionId).toBe('home-peer-1')
    expect(home.getRequest(reqB.request.requestId)?.assignedSessionRef?.sessionId).toBe('home-peer-2')
    expect(interrupted).toEqual([])
  })

  it('supports single atomic handoff before effects, fences second transfer and post-effect transfer, and blocks unsupported remote hosts before dispatch', async () => {
    const { db, home, botId, meta, homePath } = setup()
    const routedEvents: Array<{ reason: string; sessionId: string; previousSessionId?: string }> = []
    const interrupted: string[] = []
    let capabilitySupported = true
    const dispatchSpy = vi.fn(async (input: { target?: { kind: string; sessionId?: string } }) => ({
      sessionRef: {
        environmentId: 'local',
        sessionId: input.target?.kind === 'existing' && input.target.sessionId ? input.target.sessionId : 'home-a',
        projectPath: homePath,
      },
    }))
    const router = new BotHomeRouter({
      db: () => db,
      home,
      resolveBot: (id) => (id === botId ? meta : null),
      checkExplicitHostCapability: async () => (capabilitySupported ? { supported: true } : { supported: false, reason: 'upgrade node' }),
      onMessageRouted: (ev) => {
        routedEvents.push({ reason: ev.reason, sessionId: ev.sessionId, previousSessionId: ev.previousSessionId })
      },
      onInterruptSession: async (_bot, ref) => {
        interrupted.push(ref.sessionId)
      },
      resolveSessionTarget: async ({ target }) => {
        if (target.kind === 'existing') {
          return { sessionRef: { environmentId: 'local', sessionId: target.sessionId, projectPath: homePath } }
        }
        return { sessionRef: { environmentId: 'local', sessionId: 'home-b', projectPath: homePath }, created: true }
      },
      dispatchToHarness: dispatchSpy,
      executeMessagePipeline: async ({ sessionsSend }) => {
        await sessionsSend({ target: { kind: 'existing', sessionId: 'home-a' } })
        return { stopped: true }
      },
    })
    routers.push(router)

    const req = home.sendHome({ botId, text: 'Wrongly assigned to A', clientMessageId: 'cm-ho' }, { principalId: 'u1', kind: 'host' })
    home.assignRequestSession(req.request.requestId, { environmentId: 'local', sessionId: 'home-a', projectPath: homePath })

    const transferred = await router.handoffRequest({
      botId,
      requestId: req.request.requestId,
      fromSessionId: 'home-a',
      target: { kind: 'new' },
      reason: 'belongs to new thread',
    })
    expect(transferred.sessionRef.sessionId).toBe('home-b')
    expect(interrupted).toEqual(['home-a'])
    expect(routedEvents).toContainEqual({ reason: 'handoff', sessionId: 'home-b', previousSessionId: 'home-a' })

    await expect(
      router.handoffRequest({
        botId,
        requestId: req.request.requestId,
        fromSessionId: 'home-b',
        target: { kind: 'existing', sessionId: 'home-c' },
      }),
    ).rejects.toMatchObject({ code: 'already_transferred' })

    const req2 = home.sendHome({ botId, text: 'Already acted', clientMessageId: 'cm-eff' }, { principalId: 'u1', kind: 'host' })
    home.assignRequestSession(req2.request.requestId, { environmentId: 'local', sessionId: 'home-a', projectPath: homePath })
    home.recordRequestSideEffect(req2.request.requestId)
    await expect(
      router.handoffRequest({
        botId,
        requestId: req2.request.requestId,
        fromSessionId: 'home-a',
        target: { kind: 'new' },
      }),
    ).rejects.toMatchObject({ code: 'side_effect_recorded' })

    capabilitySupported = false
    dispatchSpy.mockClear()
    const gated = home.sendHome({ botId, text: 'Remote gated', clientMessageId: 'cm-remote-gate' }, { principalId: 'u1', kind: 'host' })
    await expect(
      router.dispatchHomeSend({
        botId,
        requestId: gated.request.requestId,
        invocationId: gated.invocation.invocationId,
        principal: { principalId: 'u1', kind: 'host' },
      }),
    ).rejects.toMatchObject({ code: 'capability_unavailable' })
    expect(dispatchSpy).not.toHaveBeenCalled()
  })

  it('keeps original owner untouched when handoff target admission fails, fences old turn exit after handoff, and replays persisted assignment without re-routing', async () => {
    const { db, home, botId, meta, homePath } = setup()
    const interrupted: string[] = []
    let failTargetResolve = true
    let releaseOldTurn!: () => void
    const oldTurnHold = new Promise<void>((r) => { releaseOldTurn = r })
    let releaseNewTurn!: () => void
    const newTurnHold = new Promise<void>((r) => { releaseNewTurn = r })
    const dispatchedSessions: string[] = []
    const pipelineSpy = vi.fn(async ({ sessionsSend }: { sessionsSend: (p: { target: { kind: 'existing'; sessionId: string } }) => Promise<unknown> }) => {
      await sessionsSend({ target: { kind: 'existing', sessionId: 'home-a' } })
      return { stopped: true }
    })

    const router = new BotHomeRouter({
      db: () => db,
      home,
      resolveBot: (id) => (id === botId ? meta : null),
      onInterruptSession: async (_bot, ref) => { interrupted.push(ref.sessionId) },
      resolveSessionTarget: async ({ target }) => {
        if (target.kind === 'existing' && target.sessionId === 'home-bad' && failTargetResolve) {
          throw Object.assign(new Error('Target session settled'), { code: 'failed_precondition' })
        }
        const sid = target.kind === 'existing' ? target.sessionId : 'home-b'
        return { sessionRef: { environmentId: 'local', sessionId: sid, projectPath: homePath } }
      },
      dispatchToHarness: async (input) => {
        const sid = input.target?.kind === 'existing' ? input.target.sessionId : 'home-a'
        dispatchedSessions.push(sid)
        if (sid === 'home-a') {
          await oldTurnHold
          throw new Error('interrupted old turn error')
        }
        if (sid === 'home-b') {
          await newTurnHold
        }
        return { sessionRef: { environmentId: 'local', sessionId: sid, projectPath: homePath } }
      },
      executeMessagePipeline: pipelineSpy,
    })
    routers.push(router)

    const sent = home.sendHome({ botId, text: 'handoff isolation test', clientMessageId: 'ho-iso-1' }, { principalId: 'u1', kind: 'host' })
    const oldDispatch = router.dispatchHomeSend({
      botId,
      requestId: sent.request.requestId,
      invocationId: sent.invocation.invocationId,
      principal: { principalId: 'u1', kind: 'host' },
    })

    await vi.waitFor(() => {
      expect(dispatchedSessions).toContain('home-a')
    })

    await expect(
      router.handoffRequest({
        botId,
        requestId: sent.request.requestId,
        fromSessionId: 'home-a',
        target: { kind: 'existing', sessionId: 'home-bad' },
        reason: 'bad target',
      }),
    ).rejects.toMatchObject({ code: 'failed_precondition' })
    expect(interrupted).toEqual([])
    expect(home.getRequest(sent.request.requestId)?.assignedSessionRef?.sessionId).toBe('home-a')

    failTargetResolve = false
    const handoffPromise = router.handoffRequest({
      botId,
      requestId: sent.request.requestId,
      fromSessionId: 'home-a',
      target: { kind: 'new' },
      reason: 'move to home-b',
    })
    await vi.waitFor(() => {
      expect(dispatchedSessions).toContain('home-b')
    })
    expect(interrupted).toEqual(['home-a'])

    releaseOldTurn()
    await oldDispatch
    expect(home.getInvocationStatus(sent.invocation.invocationId)).toBe('running')

    releaseNewTurn()
    const transferred = await handoffPromise
    expect(transferred.sessionRef.sessionId).toBe('home-b')
    expect(home.getInvocationStatus(sent.invocation.invocationId)).toBe('completed')

    pipelineSpy.mockClear()
    const preAssigned = home.sendHome({ botId, text: 'replay persisted target', clientMessageId: 'replay-target-1' }, { principalId: 'u1', kind: 'host' })
    home.assignRequestSession(preAssigned.request.requestId, { environmentId: 'local', sessionId: 'home-pinned' })
    await router.dispatchHomeSend({
      botId,
      requestId: preAssigned.request.requestId,
      invocationId: preAssigned.invocation.invocationId,
      principal: { principalId: 'u1', kind: 'host' },
    })
    expect(pipelineSpy).not.toHaveBeenCalled()
    expect(dispatchedSessions.at(-1)).toBe('home-pinned')
  })

  it('commits transfer ownership and claimed invocation atomically and replays with handoff reason after immediate DB reopen without duplicate intake', async () => {
    const { dbPath, db, botId, homePath, meta } = setup()
    const homeBoot1 = new BotHomeService({
      db: () => db,
      bootId: 'boot-1',
      resolveBot: (id) => (id === botId ? { botId, projectPath: homePath, environmentId: 'local' } : null),
    })
    const sent = homeBoot1.sendHome({ botId, text: 'crash right after transfer commit', clientMessageId: 'cm-xfr-crash' }, { principalId: 'u1', kind: 'host' })
    homeBoot1.claimPendingDispatch(sent.invocation.invocationId, 'rev-1')
    homeBoot1.assignRequestSession(sent.request.requestId, { environmentId: 'local', sessionId: 'home-a' })
    homeBoot1.markInvocationHandoffAccepted(sent.invocation.invocationId, { environmentId: 'local', sessionId: 'home-a' })

    const transferred = homeBoot1.transferRequestOwnership({
      botId,
      requestId: sent.request.requestId,
      fromSessionId: 'home-a',
      toSessionRef: { environmentId: 'local', sessionId: 'home-b' },
      reason: 'belongs in B',
    })
    expect(transferred.request.ownerGeneration).toBe(2)
    expect(transferred.request.assignedSessionRef?.sessionId).toBe('home-b')
    const invRow = db.prepare('SELECT status, dispatch_phase, session_id FROM bot_home_invocations WHERE invocation_id = ?')
      .get(sent.invocation.invocationId) as { status: string; dispatch_phase: string; session_id: string }
    expect(invRow).toEqual({ status: 'running', dispatch_phase: 'claimed', session_id: 'home-b' })

    db.close()
    const db2 = new Database(dbPath)
    dbs.push(db2)
    const homeBoot2 = new BotHomeService({
      db: () => db2,
      bootId: 'boot-2',
      resolveBot: (id) => (id === botId ? { botId, projectPath: homePath, environmentId: 'local' } : null),
    })
    const pending = homeBoot2.reconcilePendingDispatches(botId)
    expect(pending.map((p) => p.request.requestId)).toEqual([sent.request.requestId])

    const pipelineSpy = vi.fn()
    const routedEvents: Array<{ reason: string; sessionId: string; previousSessionId?: string; transferReason?: string }> = []
    const router2 = new BotHomeRouter({
      db: () => db2,
      home: homeBoot2,
      resolveBot: (id) => (id === botId ? meta : null),
      executeMessagePipeline: pipelineSpy,
      onMessageRouted: (ev) => {
        routedEvents.push({
          reason: ev.reason,
          sessionId: ev.sessionId,
          previousSessionId: ev.previousSessionId,
          transferReason: ev.transferReason,
        })
      },
      dispatchToHarness: async (input) => {
        const sid = input.target?.kind === 'existing' ? input.target.sessionId : 'wrong'
        input.onHandoffAccepted?.({ environmentId: 'local', sessionId: sid, projectPath: homePath })
        return { sessionRef: { environmentId: 'local', sessionId: sid, projectPath: homePath } }
      },
    })
    routers.push(router2)

    await router2.dispatchHomeSend({
      botId,
      requestId: pending[0]!.request.requestId,
      invocationId: pending[0]!.invocation.invocationId,
      principal: { principalId: 'u1', kind: 'host' },
    })
    expect(pipelineSpy).not.toHaveBeenCalled()
    expect(routedEvents).toEqual([
      { reason: 'handoff', sessionId: 'home-b', previousSessionId: 'home-a', transferReason: 'belongs in B' },
    ])
  })
})
