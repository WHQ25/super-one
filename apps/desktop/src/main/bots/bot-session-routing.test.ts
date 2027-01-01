import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { describe, expect, it, vi } from 'vitest'
import { runDatabaseMigrations } from '../db/database-migrations'
import { getBotKv, getBotSessionRole, markBotSessionRoleSettled, saveBotSessionRole, setBotKv } from '../db/db-bot-home'
import { BotBehaviorsService } from './bot-behaviors-service'
import { desktopPrincipal, hostTest } from './bot-runtime-host.test-fixtures'

import { setupHost } from './bot-routing.test-fixtures'

describe('Default Bot session routing', () => {
  it('settles only ready, idle Home sessions on creation of another Home session', async () => {
    const { botId, homePath, host, makeSession, fakeBots } = setupHost()
    await host.behaviors.ensureWorkspace(homePath)
    const db = hostTest.db
    const old = new Date(Date.now() - 3601000).toISOString()
    for (const id of ['done', 'busy', 'recent', 'unfinished', 'general']) {
      saveBotSessionRole(db, {
        botId, sessionId: id, role: 'home', createdAt: old,
        harnessId: 'claude', modelId: hostTest.row!.spec!.runtime.model, accessScope: 'local',
      })
      const session = makeSession(id)
      if (id === 'busy') Object.assign(session, { runtimeIdleBlocker: () => 'background tasks' })
      if (id !== 'unfinished') {
        db.prepare('UPDATE bot_session_roles SET ready_to_settle_at = ? WHERE session_id = ?')
          .run(id === 'recent' ? new Date().toISOString() : old, id)
      }
    }
    setBotKv(db, botId, 'router.generalSessionId', 'general')
    fakeBots.createHomeSession(botId)
    await host.events.whenIdle()
    expect(getBotSessionRole(db, 'done')?.settledAt).toBeTruthy()
    for (const id of ['busy', 'recent', 'unfinished', 'general']) {
      expect(getBotSessionRole(db, id)?.settledAt).toBeFalsy()
    }
  })

  it('reuses General below 128K and settles it only on the next accepted independent request', async () => {
    const decisions = await import('./bot-host-sessions')
    let choice = 'general'
    const choose = vi.spyOn(decisions, 'runBotDecisionChoose').mockImplementation(async () => ({ choice, unresolved: false }))
    try {
      const { botId, host, liveSessions } = setupHost()
      const db = hostTest.db
      const send = async (text: string) => {
        const { request, invocation } = host.home.sendHome({ botId, clientMessageId: text, text }, desktopPrincipal)
        await host.router.dispatchHomeSend({ botId, requestId: request.requestId, invocationId: invocation.invocationId, principal: desktopPrincipal })
        return host.home.getRequest(request.requestId)!.assignedSessionRef!.sessionId
      }
      const first = await send('Hello')
      expect(choose.mock.calls[0]?.[1].choices).toContain('general')
      expect(getBotKv(db, botId, 'router.generalSessionId')).toBe(first)
      choice = 'new'
      const task = await send('Develop the app')
      choice = 'general'
      const session = liveSessions.get(first)!
      session.snapshot = { contextTokens: 127999, messages: [] }
      expect(await send('Translate hello')).toBe(first)
      session.snapshot = { contextTokens: 128000, messages: [] }
      choice = 'use:' + first
      expect(await send('Explain that translation')).toBe(first)
      expect(getBotSessionRole(db, first)?.settledAt).toBeFalsy()
      choice = 'general'
      const next = await send('Local time in Tokyo')
      expect(next).not.toBe(first)
      expect(getBotSessionRole(db, first)).toMatchObject({ settlementReason: 'replaced', successorSessionId: next })
      expect(getBotSessionRole(db, first)?.settledAt).toBeTruthy()
      expect(getBotKv(db, botId, 'router.generalSessionId')).toBe(next)
      expect(getBotKv(db, botId, 'router.primaryTaskSessionId')).toBe(task)
      expect(await send('What is 12 times 3?')).toBe(next)
    } finally {
      choose.mockRestore()
    }
  })

  it('uses persisted context_tokens when General is unloaded from memory', async () => {
    const decisions = await import('./bot-host-sessions')
    const choose = vi.spyOn(decisions, 'runBotDecisionChoose').mockResolvedValue({ choice: 'general', unresolved: false })
    try {
      const { botId, homePath, host, liveSessions, resumeCalls } = setupHost()
      const db = hostTest.db
      const send = async (text: string) => {
        const { request, invocation } = host.home.sendHome({ botId, clientMessageId: text, text }, desktopPrincipal)
        await host.router.dispatchHomeSend({ botId, requestId: request.requestId, invocationId: invocation.invocationId, principal: desktopPrincipal })
        return host.home.getRequest(request.requestId)!.assignedSessionRef!.sessionId
      }
      const first = await send('Hello')
      db.prepare("INSERT INTO projects (id, path, name, added_at) VALUES ('proj-gen', ?, 'BotGen', '2026-01-01')").run(homePath)
      db.prepare("INSERT INTO sessions (id, project_id, title, bot_id, bot_role, context_tokens, is_settled, created_at) VALUES (?, 'proj-gen', 'General', ?, 'home', 127999, 0, '2026-01-01')").run(first, botId)

      liveSessions.delete(first)
      expect(await send('Translate hello')).toBe(first)
      expect(resumeCalls).toContain(first)
      expect(getBotSessionRole(db, first)?.settledAt).toBeFalsy()

      liveSessions.delete(first)
      db.prepare('UPDATE sessions SET context_tokens = 128000 WHERE id = ?').run(first)
      const next = await send('Local time in Tokyo')
      expect(next).not.toBe(first)
      expect(getBotSessionRole(db, first)).toMatchObject({ settlementReason: 'replaced', successorSessionId: next })
      expect(getBotSessionRole(db, first)?.settledAt).toBeTruthy()
      expect(getBotKv(db, botId, 'router.generalSessionId')).toBe(next)
    } finally {
      choose.mockRestore()
    }
  })

  it('does not reuse or settle General while busy, pending, working, or when replacement fails before acceptance', async () => {
    const decisions = await import('./bot-host-sessions')
    const choose = vi.spyOn(decisions, 'runBotDecisionChoose').mockResolvedValue({ choice: 'general', unresolved: false })
    try {
      const { botId, homePath, host, fakeBots, liveSessions } = setupHost()
      const db = hostTest.db
      const send = async (text: string) => {
        const { request, invocation } = host.home.sendHome({ botId, clientMessageId: text, text }, desktopPrincipal)
        await host.router.dispatchHomeSend({ botId, requestId: request.requestId, invocationId: invocation.invocationId, principal: desktopPrincipal })
        return host.home.getRequest(request.requestId)!
      }

      const first = (await send('Hello')).assignedSessionRef!.sessionId
      const firstSession = liveSessions.get(first)!
      firstSession.snapshot = { contextTokens: 128000, messages: [] }

      firstSession.activityStatus = () => 'running'
      const busyReply = await send('While busy')
      expect(busyReply.assignedSessionRef?.sessionId).not.toBe(first)
      expect(getBotKv(db, botId, 'router.generalSessionId')).toBe(first)
      expect(getBotSessionRole(db, first)?.settledAt).toBeFalsy()

      firstSession.activityStatus = () => 'idle'
      firstSession.getPendingInteractions = () => [{ request: { requestId: 'pending-1' } }]
      const pendingReply = await send('While pending')
      expect(pendingReply.assignedSessionRef?.sessionId).not.toBe(first)
      expect(getBotKv(db, botId, 'router.generalSessionId')).toBe(first)
      expect(getBotSessionRole(db, first)?.settledAt).toBeFalsy()

      firstSession.getPendingInteractions = () => []
      db.prepare("INSERT INTO projects (id, path, name, added_at) VALUES ('proj-work', ?, 'BotWork', '2026-01-01')").run(homePath)
      db.prepare("INSERT INTO sessions (id, project_id, title, bot_id, bot_role, is_settled, created_at) VALUES (?, 'proj-work', 'General', ?, 'home', 0, '2026-01-01')").run(first, botId)
      db.prepare("INSERT INTO sessions (id, project_id, title, bot_id, bot_role, is_settled, created_at) VALUES ('work-1', 'proj-work', 'Worker', ?, 'work', 0, '2026-01-01')").run(botId)
      db.prepare(
        "INSERT INTO session_collaboration_grants (credential_hash, credential_hint, parent_session_id, child_session_id, agent_id, task, config_json, created_at, kind) VALUES ('hash-work-1', 'hint', ?, 'work-1', 'claude', 'work', '{}', '2026-01-01', 'spawn')",
      ).run(first)
      const workerReply = await send('While worker active')
      expect(workerReply.assignedSessionRef?.sessionId).not.toBe(first)
      expect(getBotKv(db, botId, 'router.generalSessionId')).toBe(first)
      expect(getBotSessionRole(db, first)?.settledAt).toBeFalsy()
      db.prepare("UPDATE sessions SET is_settled = 1 WHERE id = 'work-1'").run()

      const createSpy = vi.spyOn(fakeBots, 'createHomeSession').mockImplementation(() => {
        throw new Error('create home session failed')
      })
      try {
        const { request, invocation } = host.home.sendHome({ botId, clientMessageId: 'fail-rotate', text: 'Fail before accept' }, desktopPrincipal)
        const failedRun = await host.router.dispatchHomeSend({ botId, requestId: request.requestId, invocationId: invocation.invocationId, principal: desktopPrincipal })
        expect(failedRun).toMatchObject({ status: 'failed', error: expect.stringContaining('create home session failed') })
      } finally {
        createSpy.mockRestore()
      }
      expect(getBotKv(db, botId, 'router.generalSessionId')).toBe(first)
      expect(getBotSessionRole(db, first)?.settledAt).toBeFalsy()

      const beforeRaceIds = new Set(liveSessions.keys())
      const origSet = liveSessions.set.bind(liveSessions)
      const setSpy = vi.spyOn(liveSessions, 'set').mockImplementation((id, session) => {
        if (!beforeRaceIds.has(id)) {
          firstSession.activityStatus = () => 'running'
        }
        return origSet(id, session)
      })
      try {
        const raced = await send('Race while old starts work')
        const nextId = raced.assignedSessionRef!.sessionId
        expect(nextId).not.toBe(first)
        expect(getBotKv(db, botId, 'router.generalSessionId')).toBe(nextId)
        expect(getBotSessionRole(db, first)?.settledAt).toBeFalsy()
      } finally {
        setSpy.mockRestore()
      }
    } finally {
      choose.mockRestore()
    }
  })

  it('falls back safely when the Decision model is unavailable', async () => {
    const decisions = await import('./bot-host-sessions')
    const choose = vi.spyOn(decisions, 'runBotDecisionChoose').mockResolvedValue({ choice: null, unresolved: true })
    try {
      const { botId, host, liveSessions } = setupHost()
      const db = hostTest.db
      const send = async (text: string) => {
        const { request, invocation } = host.home.sendHome({ botId, clientMessageId: text, text }, desktopPrincipal)
        await host.router.dispatchHomeSend({ botId, requestId: request.requestId, invocationId: invocation.invocationId, principal: desktopPrincipal })
        return host.home.getRequest(request.requestId)!.assignedSessionRef!.sessionId
      }

      const first = await send('First message without decision model')
      expect(getBotKv(db, botId, 'router.generalSessionId')).toBeUndefined()
      expect(await send('Follow-up without decision model')).toBe(first)

      setBotKv(db, botId, 'router.generalSessionId', first)
      liveSessions.get(first)!.snapshot = { contextTokens: 128000, messages: [] }
      expect(await send('Another message while decision model unavailable')).toBe(first)
      expect(getBotSessionRole(db, first)?.settledAt).toBeFalsy()
    } finally {
      choose.mockRestore()
    }
  })

  it('replays routing cases with deterministic Decision fakes and verifies clean, deduplicated, budgeted Decision context', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'superone-m4-routing-'))
    hostTest.temps.push(dir)
    const db = new Database(join(dir, 'routing.db'))
    hostTest.db = db
    runDatabaseMigrations(db)
    const botId = 'bot-route'
    const homePath = join(dir, 'home')
    mkdirSync(homePath, { recursive: true })

    const decisionCalls: Array<{ prompt: string; choices: string[]; context: string }> = []
    let nextDecision: { choice: string | null; unresolved: boolean } = { choice: 'new', unresolved: false }

    const sessionsState = [
      {
        sessionId: 'sess-a',
        botId,
        role: 'home' as const,
        environmentId: 'local',
        title: 'Login Refactor',
        firstUserText: 'Propose a login refactor.',
        recentUserTexts: ['Propose a login refactor.'],
        settled: false,
        busy: false,
        hasPendingInteractions: false,
        workerTitles: ['Auth Worker'],
        supportsFork: true,
        lastUserActivityAt: '2026-01-01T10:00:00.000Z',
        lastBackgroundActivityAt: null,
        createdAt: '2026-01-01T10:00:00.000Z',
      },
      {
        sessionId: 'sess-b',
        botId,
        role: 'home' as const,
        environmentId: 'local',
        title: 'Tokyo Time',
        firstUserText: 'What time is it in Tokyo?',
        recentUserTexts: ['What time is it in Tokyo?', 'And New York?'],
        settled: false,
        busy: false,
        hasPendingInteractions: false,
        workerTitles: [],
        supportsFork: true,
        lastUserActivityAt: '2026-01-01T10:02:00.000Z',
        lastBackgroundActivityAt: null,
        createdAt: '2026-01-01T10:01:00.000Z',
      },
      {
        sessionId: 'sess-old',
        botId,
        role: 'home' as const,
        environmentId: 'local',
        title: 'Retired Migration',
        firstUserText: 'Migrate legacy DB',
        recentUserTexts: ['Migrate legacy DB'],
        settled: true,
        settledAt: '2026-01-01T09:00:00.000Z',
        busy: false,
        hasPendingInteractions: false,
        workerTitles: [],
        supportsFork: true,
        lastUserActivityAt: '2026-01-01T08:00:00.000Z',
        lastBackgroundActivityAt: null,
        createdAt: '2026-01-01T08:00:00.000Z',
      },
    ]

    const homeTimeline = [
      {
        entryId: 'e-a-post',
        authorKind: 'bot',
        role: 'assistant',
        text: 'Option 1: OAuth PKCE. Option 2: Passkey flow.',
        sourceRef: { sessionId: 'sess-a', environmentId: 'local' },
        widgets: [{ id: 'w1', template: '@native/ui/files-previewer', title: 'Auth Plan' }],
      },
      {
        entryId: 'e-a-post',
        authorKind: 'bot',
        role: 'assistant',
        text: 'Option 1: OAuth PKCE. Option 2: Passkey flow.',
        sourceRef: { sessionId: 'sess-a', environmentId: 'local' },
      },
      {
        entryId: 'e-b-post',
        authorKind: 'bot',
        role: 'assistant',
        text: 'Option 1: OAuth PKCE. Option 2: Passkey flow.',
        sourceRef: { sessionId: 'sess-b', environmentId: 'local' },
      },
    ]

    const dispatched: Array<{ target: unknown; contextIds?: string[] }> = []
    const service = new BotBehaviorsService({
      db: () => db,
      resolveBot: (id) =>
        id === botId
          ? {
              botId,
              homePath,
              spec: {
                version: 1,
                name: 'RouteBot',
                description: '',
                runtime: { harnessId: 'claude' },
                computer: { kind: 'host' },
              },
            }
          : null,
      sessionsList: () => sessionsState,
      homeRead: () => ({ entries: homeTimeline }),
      decisionChoose: async (_bot, input) => {
        decisionCalls.push({ prompt: input.prompt, choices: input.choices, context: input.context ?? '' })
        return nextDecision
      },
      sessionsSend: async ({ payload }) => {
        dispatched.push({ target: payload.target, contextIds: payload.contextIds })
        const sid = payload.target.kind === 'existing' ? payload.target.sessionId : `sess-new-${dispatched.length}`
        setBotKv(db, botId, 'router.lastAcceptedSessionId', sid)
        setBotKv(db, botId, 'router.lastAcceptedAt', new Date().toISOString())
        if (payload.target.kind !== 'fork') {
          setBotKv(db, botId, 'router.primaryTaskSessionId', sid)
        }
        return {
          accepted: true,
          sessionRef: { environmentId: 'local', sessionId: sid },
          targetKind: payload.target.kind,
          invocationId: 'inv-1',
          requestId: 'req-1',
        }
      },
    })
    await service.ensureWorkspace(homePath)

    nextDecision = { choice: 'use:sess-a', unresolved: false }
    await service.executePipeline(botId, 'message_received', {
      type: 'message_received',
      requestId: 'r-aba',
      entryId: 'e-aba',
      text: 'Go ahead with the second refactoring option. token=testcredential123',
      attachments: [
        { id: 'att1', refId: 'att_ref_1', name: 'diagram.png', mimeType: 'image/png', kind: 'image', size: 1024 },
        ...Array.from({ length: 64 }, (_, i) => ({ id: 'extra-' + i, name: 'x'.repeat(240) + '.txt', mimeType: 'text/plain' })),
      ],
      source: 'user',
    })
    expect(dispatched.at(-1)?.target).toEqual({ kind: 'existing', sessionId: 'sess-a' })
    expect(decisionCalls).toHaveLength(1)
    const ctxText = decisionCalls[0]!.context
    expect(ctxText.length).toBeLessThanOrEqual(14000)
    expect(ctxText).toContain('Go ahead with the second refactoring option. [REDACTED]')
    expect(ctxText).not.toContain('testcredential123')
    expect(ctxText).toContain('Attachments x65')
    expect(ctxText).toContain('diagram.png (image/png)')
    expect(ctxText).not.toContain('base64')
    expect(ctxText).not.toContain('/Users/')
    expect(ctxText).not.toContain('PRIVATE_INTERNAL')
    expect(ctxText.match(/\[e-a-post\]/g)).toHaveLength(1)
    expect(ctxText).toContain('[Card: Auth Plan]')

    decisionCalls.length = 0
    await service.executePipeline(botId, 'message_received', {
      type: 'message_received',
      requestId: 'r-quote-a',
      entryId: 'e-qa',
      text: 'Use the second one',
      replyToEntryId: 'e-a-post',
      quote: { replyToEntryId: 'e-a-post', sessionId: 'sess-a', sessionEligibility: 'eligible', excerpt: 'Option 1: OAuth PKCE. Option 2: Passkey flow.' },
      source: 'user',
    })
    expect(dispatched.at(-1)).toEqual({ target: { kind: 'existing', sessionId: 'sess-a' }, contextIds: ['e-a-post'] })
    expect(decisionCalls).toHaveLength(0)

    await service.executePipeline(botId, 'message_received', {
      type: 'message_received',
      requestId: 'r-quote-b',
      entryId: 'e-qb',
      text: 'Use the second one',
      replyToEntryId: 'e-b-post',
      quote: { replyToEntryId: 'e-b-post', sessionId: 'sess-b', sessionEligibility: 'eligible', excerpt: 'Option 1: OAuth PKCE. Option 2: Passkey flow.' },
      source: 'user',
    })
    expect(dispatched.at(-1)).toEqual({ target: { kind: 'existing', sessionId: 'sess-b' }, contextIds: ['e-b-post'] })
    expect(decisionCalls).toHaveLength(0)

    await service.executePipeline(botId, 'message_received', {
      type: 'message_received',
      requestId: 'r-img-only',
      entryId: 'e-img-only',
      text: '',
      attachments: [{ id: 'att2', refId: 'att_ref_2', name: 'error.png', mimeType: 'image/png', kind: 'image', size: 2048 }],
      source: 'user',
    })
    expect(dispatched.at(-1)?.target).toEqual({ kind: 'existing', sessionId: 'sess-b' })
    expect(decisionCalls).toHaveLength(0)

    nextDecision = { choice: null, unresolved: true }
    await service.executePipeline(botId, 'message_received', {
      type: 'message_received',
      requestId: 'r-unresolved',
      entryId: 'e-unresolved',
      text: 'Ambiguous follow-up with missing model',
      source: 'user',
    })
    expect(decisionCalls).toHaveLength(1)
    expect(dispatched.at(-1)?.target).toEqual({ kind: 'existing', sessionId: 'sess-b' })

    decisionCalls.length = 0
    await service.executePipeline(botId, 'message_received', {
      type: 'message_received',
      requestId: 'r-quote-settled',
      entryId: 'e-qs',
      text: 'Revisit that migration plan',
      replyToEntryId: 'e-old-post',
      quote: { replyToEntryId: 'e-old-post', sessionId: 'sess-old', sessionEligibility: 'settled', excerpt: 'Old plan' },
      source: 'user',
    })
    expect(dispatched.at(-1)).toEqual({ target: { kind: 'new' }, contextIds: ['e-old-post'] })
    expect(decisionCalls).toHaveLength(0)

    await service.executePipeline(botId, 'message_received', {
      type: 'message_received',
      requestId: 'r-fresh',
      entryId: 'e-fresh',
      text: '/new',
      replyToEntryId: 'e-a-post',
      source: 'user',
    })
    expect(dispatched.at(-1)).toEqual({ target: { kind: 'new' }, contextIds: ['e-a-post'] })
    expect(decisionCalls).toHaveLength(0)

    markBotSessionRoleSettled(db, 'sess-old', { reason: 'retired' })
  }, 15000)

  it('resolves quoted reply targets outside the 20-session window via inspect, preserves quote context on fallback, and rechecks eligibility at dispatch', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'superone-m4-quote21-'))
    hostTest.temps.push(dir)
    const db = new Database(join(dir, 'quote21.db'))
    hostTest.db = db
    runDatabaseMigrations(db)
    const botId = 'bot-quote21'
    const homePath = join(dir, 'home')
    mkdirSync(homePath, { recursive: true })

    const sessions25 = Array.from({ length: 25 }, (_, i) => {
      const idx = String(i + 1).padStart(2, '0')
      return {
        sessionId: `sess-${idx}`,
        botId,
        role: 'home' as const,
        environmentId: 'local',
        title: `Topic ${idx}`,
        settled: false,
        busy: false,
        hasPendingInteractions: false,
        workerTitles: [],
        supportsFork: true,
        lastUserActivityAt: new Date(Date.UTC(2026, 0, 1, 10, i)).toISOString(),
        lastBackgroundActivityAt: null,
        createdAt: new Date(Date.UTC(2026, 0, 1, 10, i)).toISOString(),
      }
    })
    const newest20 = [...sessions25].reverse().slice(0, 20)
    const inspectedStates = new Map<string, { role: 'home' | 'work'; settled: boolean; eligibleForDispatch: boolean; supportsFork: boolean }>([
      ['sess-01', { role: 'home', settled: false, eligibleForDispatch: true, supportsFork: true }],
      ['sess-02', { role: 'home', settled: true, eligibleForDispatch: false, supportsFork: true }],
      ['sess-03', { role: 'home', settled: false, eligibleForDispatch: false, supportsFork: false }],
    ])

    const decisionCalls: string[] = []
    const dispatched: Array<{ target: unknown; contextIds?: string[] }> = []
    const service = new BotBehaviorsService({
      db: () => db,
      resolveBot: (id) =>
        id === botId
          ? {
              botId,
              homePath,
              spec: { version: 1, name: 'Q21Bot', description: '', runtime: { harnessId: 'claude' }, computer: { kind: 'host' } },
            }
          : null,
      sessionsList: () => newest20,
      sessionInspect: async ({ sessionId }) => {
        const s = sessionId ? inspectedStates.get(sessionId) : undefined
        if (!s || !sessionId) return null
        return {
          sessionRef: { environmentId: 'local', sessionId, projectPath: homePath },
          role: s.role,
          busy: false,
          hasPendingInteractions: false,
          contextTokens: 0,
          contextWindow: null,
          contextRatio: null,
          cacheState: 'cold',
          cacheExpiresAt: null,
          lastActivityAt: null,
          supportsFork: s.supportsFork,
          settled: s.settled,
          eligibleForDispatch: s.eligibleForDispatch,
          workerSessionIds: [],
        }
      },
      homeRead: () => ({ entries: [] }),
      decisionChoose: async () => {
        decisionCalls.push('called')
        return { choice: null, unresolved: true }
      },
      sessionsSend: async ({ payload }) => {
        dispatched.push({ target: payload.target, contextIds: payload.contextIds })
        const sid = payload.target.kind === 'existing' ? payload.target.sessionId : `fresh-${dispatched.length}`
        return {
          accepted: true,
          sessionRef: { environmentId: 'local', sessionId: sid },
          targetKind: payload.target.kind,
          invocationId: 'inv-q',
          requestId: 'req-q',
        }
      },
    })
    await service.ensureWorkspace(homePath)

    expect(newest20.some((s) => s.sessionId === 'sess-01')).toBe(false)
    await service.executePipeline(botId, 'message_received', {
      type: 'message_received',
      requestId: 'r-q01',
      entryId: 'e-u-01',
      text: 'Continue with step 2',
      replyToEntryId: 'e-old-01',
      quote: { replyToEntryId: 'e-old-01', sessionId: 'sess-01', sessionEligibility: 'eligible', excerpt: 'Step 1 done' },
      source: 'user',
    })
    expect(dispatched.at(-1)).toEqual({ target: { kind: 'existing', sessionId: 'sess-01' }, contextIds: ['e-old-01'] })
    expect(decisionCalls).toHaveLength(0)

    await service.executePipeline(botId, 'message_received', {
      type: 'message_received',
      requestId: 'r-q02',
      entryId: 'e-u-02',
      text: 'Continue that settled one',
      replyToEntryId: 'e-old-02',
      quote: { replyToEntryId: 'e-old-02', sessionId: 'sess-02', sessionEligibility: 'eligible', excerpt: 'Settled output' },
      source: 'user',
    })
    expect(dispatched.at(-1)).toEqual({ target: { kind: 'new' }, contextIds: ['e-old-02'] })
    expect(decisionCalls).toHaveLength(0)

    await service.executePipeline(botId, 'message_received', {
      type: 'message_received',
      requestId: 'r-q03',
      entryId: 'e-u-03',
      text: 'Continue incompatible runtime one',
      replyToEntryId: 'e-old-03',
      quote: { replyToEntryId: 'e-old-03', sessionId: 'sess-03', sessionEligibility: 'eligible', excerpt: 'Incompatible output' },
      source: 'user',
    })
    expect(dispatched.at(-1)?.contextIds).toEqual(['e-old-03'])

    const { botId: hostBotId, host, knownSessions, makeSession } = setupHost({ botId: 'bot-dispatch-check' })
    makeSession('sess-settled-dispatch')
    knownSessions.set('sess-settled-dispatch', { role: 'home' })
    saveBotSessionRole(hostTest.db, {
      sessionId: 'sess-settled-dispatch',
      botId: hostBotId,
      role: 'home',
      harnessId: 'claude',
      accessScope: 'local',
      createdAt: new Date().toISOString(),
    })
    markBotSessionRoleSettled(hostTest.db, 'sess-settled-dispatch', { reason: 'completed' })
    const s1 = host.home.sendHome({ botId: hostBotId, clientMessageId: 'disp-settled', text: 'route directly' }, desktopPrincipal)
    host.home.assignRequestSession(s1.request.requestId, { environmentId: 'local', sessionId: 'sess-settled-dispatch', projectPath: hostTest.row.homePath! })
    await expect(
      host.router.dispatchHomeSend({
        botId: hostBotId,
        requestId: s1.request.requestId,
        invocationId: s1.invocation.invocationId,
        principal: desktopPrincipal,
      }),
    ).rejects.toThrow(/not eligible|settled/i)
  }, 15000)

  it('tracks accepted fork and post-correction destinations without stale pre-dispatch KV, routes fork screenshot to fork, and handles delayed uploads and quote override', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'superone-m4-fork-upload-'))
    hostTest.temps.push(dir)
    const db = new Database(join(dir, 'fork-upload.db'))
    hostTest.db = db
    runDatabaseMigrations(db)
    const botId = 'bot-fork-upload'
    const homePath = join(dir, 'home')
    mkdirSync(homePath, { recursive: true })

    const baseNow = Date.UTC(2026, 0, 1, 12, 0, 0)
    const sessionsList = [
      {
        sessionId: 'sess-a',
        botId,
        role: 'home' as const,
        environmentId: 'local',
        title: 'Primary Task A',
        settled: false,
        busy: false,
        hasPendingInteractions: false,
        workerTitles: [],
        supportsFork: true,
        lastUserActivityAt: new Date(baseNow).toISOString(),
        lastBackgroundActivityAt: null,
        createdAt: new Date(baseNow).toISOString(),
      },
    ]
    const timeline: Array<Record<string, unknown>> = []
    let nextDecision: { choice: string | null; unresolved: boolean } = { choice: 'use:sess-a', unresolved: false }
    let failNextSend = false
    const decisionCalls: string[] = []
    const dispatched: Array<{ target: unknown; contextIds?: string[] }> = []

    const service = new BotBehaviorsService({
      db: () => db,
      resolveBot: (id) =>
        id === botId
          ? {
              botId,
              homePath,
              spec: { version: 1, name: 'ForkBot', description: '', runtime: { harnessId: 'claude' }, computer: { kind: 'host' } },
            }
          : null,
      sessionsList: () => sessionsList,
      homeRead: () => ({ entries: timeline as never }),
      decisionChoose: async (_bot, input) => {
        decisionCalls.push(input.choices.join(','))
        return nextDecision
      },
      sessionsSend: async ({ payload }) => {
        if (failNextSend) {
          failNextSend = false
          throw new Error('simulated dispatch failure')
        }
        dispatched.push({ target: payload.target, contextIds: payload.contextIds })
        if (payload.target.kind === 'fork') {
          const forkId = 'sess-c-fork'
          sessionsList.push({
            sessionId: forkId,
            botId,
            role: 'home',
            environmentId: 'local',
            title: 'Side Fork C',
            settled: false,
            busy: false,
            hasPendingInteractions: false,
            workerTitles: [],
            supportsFork: true,
            lastUserActivityAt: new Date(baseNow).toISOString(),
            lastBackgroundActivityAt: null,
            createdAt: new Date(baseNow).toISOString(),
          })
          setBotKv(db, botId, 'router.lastAcceptedSessionId', forkId)
          setBotKv(db, botId, 'router.lastAcceptedAt', new Date(baseNow).toISOString())
          return {
            accepted: true,
            sessionRef: { environmentId: 'local', sessionId: forkId },
            targetKind: 'fork',
            invocationId: 'inv-fork',
            requestId: 'req-fork',
          }
        }
        const sid = payload.target.kind === 'existing' ? payload.target.sessionId : `sess-new-${dispatched.length}`
        setBotKv(db, botId, 'router.lastAcceptedSessionId', sid)
        setBotKv(db, botId, 'router.lastAcceptedAt', new Date(baseNow).toISOString())
        setBotKv(db, botId, 'router.primaryTaskSessionId', sid)
        return {
          accepted: true,
          sessionRef: { environmentId: 'local', sessionId: sid },
          targetKind: payload.target.kind,
          invocationId: 'inv-1',
          requestId: 'req-1',
        }
      },
    })
    await service.ensureWorkspace(homePath)

    nextDecision = { choice: 'use:sess-a', unresolved: false }
    await service.executePipeline(botId, 'message_received', {
      type: 'message_received',
      requestId: 'r-1',
      entryId: 'e-1',
      text: 'Work on primary task A',
      occurredAt: new Date(baseNow).toISOString(),
      source: 'user',
    })
    expect(JSON.parse((db.prepare("SELECT value_json FROM bot_kv WHERE bot_id = ? AND key = 'router.lastAcceptedSessionId'").get(botId) as { value_json: string }).value_json)).toBe('sess-a')
    expect(JSON.parse((db.prepare("SELECT value_json FROM bot_kv WHERE bot_id = ? AND key = 'router.primaryTaskSessionId'").get(botId) as { value_json: string }).value_json)).toBe('sess-a')

    failNextSend = true
    await service.executePipeline(botId, 'message_received', {
      type: 'message_received',
      requestId: 'r-fail',
      entryId: 'e-fail',
      text: 'Quote A but dispatch fails',
      replyToEntryId: 'e-a-1',
      quote: { replyToEntryId: 'e-a-1', sessionId: 'sess-a', sessionEligibility: 'eligible', excerpt: 'A msg' },
      occurredAt: new Date(baseNow + 1000).toISOString(),
      source: 'user',
    })
    expect(JSON.parse((db.prepare("SELECT value_json FROM bot_kv WHERE bot_id = ? AND key = 'router.lastAcceptedSessionId'").get(botId) as { value_json: string }).value_json)).toBe('sess-a')

    await service.executePipeline(botId, 'message_received', {
      type: 'message_received',
      requestId: 'r-fork',
      entryId: 'e-fork',
      text: 'Let us have a separate discussion about this error',
      replyToEntryId: 'e-a-1',
      quote: { replyToEntryId: 'e-a-1', sessionId: 'sess-a', sessionEligibility: 'eligible', excerpt: 'A msg' },
      occurredAt: new Date(baseNow + 2000).toISOString(),
      source: 'user',
    })
    expect(dispatched.at(-1)?.target).toEqual({ kind: 'fork', sourceSessionId: 'sess-a' })
    expect(JSON.parse((db.prepare("SELECT value_json FROM bot_kv WHERE bot_id = ? AND key = 'router.lastAcceptedSessionId'").get(botId) as { value_json: string }).value_json)).toBe('sess-c-fork')
    expect(JSON.parse((db.prepare("SELECT value_json FROM bot_kv WHERE bot_id = ? AND key = 'router.primaryTaskSessionId'").get(botId) as { value_json: string }).value_json)).toBe('sess-a')

    timeline.push({
      entryId: 'e-c-ask',
      authorKind: 'bot',
      role: 'assistant',
      text: 'Please send me a screenshot of the error dialog.',
      sourceRef: { sessionId: 'sess-c-fork', environmentId: 'local' },
      createdAt: new Date(baseNow + 3000).toISOString(),
    })
    db.prepare("UPDATE bot_kv SET value_json = ? WHERE bot_id = ? AND key = 'router.lastAcceptedAt'").run(
      JSON.stringify(new Date(baseNow + 2000).toISOString()),
      botId,
    )
    decisionCalls.length = 0
    await service.executePipeline(botId, 'message_received', {
      type: 'message_received',
      requestId: 'r-photo-c',
      entryId: 'e-photo-c',
      text: '',
      attachments: [{ id: 'p1', refId: 'ref-p1', name: 'dialog.png', mimeType: 'image/png', kind: 'image', size: 1200 }],
      occurredAt: new Date(baseNow + 15000).toISOString(),
      source: 'user',
    })
    expect(dispatched.at(-1)?.target).toEqual({ kind: 'existing', sessionId: 'sess-c-fork' })
    expect(decisionCalls).toHaveLength(0)

    await service.executePipeline(botId, 'message_received', {
      type: 'message_received',
      requestId: 'r-photo-quote-a',
      entryId: 'e-photo-quote-a',
      text: '',
      replyToEntryId: 'e-a-1',
      quote: { replyToEntryId: 'e-a-1', sessionId: 'sess-a', sessionEligibility: 'eligible', excerpt: 'A msg' },
      attachments: [{ id: 'p2', refId: 'ref-p2', name: 'a-proof.png', mimeType: 'image/png', kind: 'image', size: 900 }],
      occurredAt: new Date(baseNow + 20000).toISOString(),
      source: 'user',
    })
    expect(dispatched.at(-1)).toEqual({ target: { kind: 'existing', sessionId: 'sess-a' }, contextIds: ['e-a-1'] })
    expect(decisionCalls).toHaveLength(0)

    const twoHoursLater = baseNow + 2 * 60 * 60 * 1000
    nextDecision = { choice: 'new', unresolved: false }
    await service.executePipeline(botId, 'message_received', {
      type: 'message_received',
      requestId: 'r-delayed-photo',
      entryId: 'e-delayed-photo',
      text: '',
      attachments: [{ id: 'p3', refId: 'ref-p3', name: 'receipt.jpg', mimeType: 'image/jpeg', kind: 'image', size: 3000 }],
      occurredAt: new Date(twoHoursLater).toISOString(),
      source: 'user',
    })
    expect(decisionCalls).toHaveLength(1)
    expect(dispatched.at(-1)?.target).toEqual({ kind: 'new' })

    const { botId: hostBotId, host } = setupHost({ botId: 'bot-handoff-kv' })
    await host.behaviors.ensureWorkspace(hostTest.row.homePath!)
    const initialReq = host.home.sendHome({ botId: hostBotId, clientMessageId: 'h-kv-1', text: 'start here' }, desktopPrincipal)
    await host.router.dispatchHomeSend({
      botId: hostBotId,
      requestId: initialReq.request.requestId,
      invocationId: initialReq.invocation.invocationId,
      principal: desktopPrincipal,
    })
    const oldSessionId = host.home.getRequest(initialReq.request.requestId)!.assignedSessionRef!.sessionId
    hostTest.db.prepare("UPDATE bot_home_requests SET state = 'dispatched' WHERE request_id = ?").run(initialReq.request.requestId)
    hostTest.db.prepare("UPDATE bot_home_invocations SET status = 'running' WHERE invocation_id = ?").run(initialReq.invocation.invocationId)
    const transferred = await host.router.handoffRequest({
      botId: hostBotId,
      requestId: initialReq.request.requestId,
      fromSessionId: oldSessionId,
      target: { kind: 'new' },
      reason: 'correction to B',
    })
    expect(transferred.sessionRef.sessionId).not.toBe(oldSessionId)
    expect(
      JSON.parse((hostTest.db.prepare("SELECT value_json FROM bot_kv WHERE bot_id = ? AND key = 'router.lastAcceptedSessionId'").get(hostBotId) as { value_json: string }).value_json),
    ).toBe(transferred.sessionRef.sessionId)
    expect(
      JSON.parse((hostTest.db.prepare("SELECT value_json FROM bot_kv WHERE bot_id = ? AND key = 'router.primaryTaskSessionId'").get(hostBotId) as { value_json: string }).value_json),
    ).toBe(transferred.sessionRef.sessionId)
  }, 15000)
})
