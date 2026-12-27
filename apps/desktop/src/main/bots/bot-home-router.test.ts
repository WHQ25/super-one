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
      text: 'ok',
    }))
    const router = new BotHomeRouter({
      db: () => db,
      home,
      resolveBot: (id) => (id === botId ? meta : null),
      dispatchToHarness,
      executeMessagePipeline: async ({ event, homeReply, homeSend }) => {
        if (event.text === 'ping') {
          await homeReply({ text: 'pong' })
          return { stopped: true }
        }
        if (event.text === 'broken') {
          return { stopped: false, pipelineError: true, error: 'bad pipeline.json' }
        }
        if (event.text === 'noop') {
          return { stopped: false }
        }
        await homeSend({ newSession: true })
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
      executeMessagePipeline: async ({ homeSend }) => {
        await homeSend({})
        return { stopped: false }
      },
      dispatchToHarness: async (input) => {
        captured.push(input.event)
        return {
          sessionRef: { environmentId: 'local', sessionId: 'sess-1', projectPath: homePath },
          text: `ok:${input.event.text}`,
        }
      },
    })
    routers.push(router)

    const first = home.sendHome(
      {
        botId,
        clientMessageId: 'mobile-001',
        text: 'first-input',
        attachments: [{ id: 'a1', name: 'sample.png', path: '/tmp/sample.png', mimeType: 'image/png' }],
        replyToEntryId: 'entry-prev',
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
    expect(captured[0]?.attachments).toEqual([{ id: 'a1', name: 'sample.png', path: '/tmp/sample.png', mimeType: 'image/png' }])
    expect(captured[0]?.replyToEntryId).toBe('entry-prev')
    expect(captured[0]?.source).toBe('forward')
    expect(captured[0]?.newContext).toBe(true)

    const attOnly = home.sendHome(
      {
        botId,
        clientMessageId: 'att-only-1',
        text: '',
        attachments: [{ id: 'a2', name: 'photo.png', path: '/tmp/photo.png', mimeType: 'image/png' }],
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
      executeMessagePipeline: async ({ homeSend }) => {
        await homeSend({})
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

  it('forwards home session rotation to onSessionSettled when newSession rotates the thread', async () => {
    const { db, home, botId, meta, homePath } = setup()
    const settledEvents: unknown[] = []
    const router = new BotHomeRouter({
      db: () => db,
      home,
      resolveBot: (id) => (id === botId ? meta : null),
      getCurrentHomeSessionId: () => 'home-old-1',
      onSessionSettled: (ev) => { settledEvents.push(ev) },
      dispatchToHarness: async () => ({
        sessionRef: { environmentId: 'local', sessionId: 'home-new-2', projectPath: homePath },
        text: 'ok',
      }),
      executeMessagePipeline: async ({ homeSend }) => {
        await homeSend({ newSession: true })
        return { stopped: false }
      },
    })
    routers.push(router)

    const sent = home.sendHome({ botId, text: 'start fresh topic', clientMessageId: 'cm-rotate' }, { principalId: 'u1', kind: 'host' })
    await router.dispatchHomeSend({
      botId,
      requestId: sent.request.requestId,
      invocationId: sent.invocation.invocationId,
      principal: { principalId: 'u1', kind: 'host' },
    })
    await Promise.resolve()
    expect(settledEvents).toEqual([
      expect.objectContaining({
        botId,
        sessionId: 'home-old-1',
        role: 'home',
        status: 'rotated',
      }),
    ])
  })
})
