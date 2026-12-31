import { hostTest, desktopPrincipal, initBotRuntimeHost } from './bot-runtime-host.test-fixtures'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { describe, expect, it, vi } from 'vitest'
import { runDatabaseMigrations } from '../db/database-migrations'
import { saveSessionState } from '../db/db-sessions'
import { getBotSessionRole } from '../db/db-bot-home'
import { assertAndRecordActiveSessionToolEffect } from './bot-home-side-effects'
import type { BotRow } from '../db/db-bots'
import type { SessionManager } from '../session/types'
import type { BotService } from './bot-service'

describe('initBotRuntimeHost production wiring (P0-1, P0-4, P1-5)', () => {
  it('P0-1: migrates real content_json (array + wrapped), retries after failure, and backfills mis-marked legacy_migrated=1 DBs', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'superone-host-p01-'))
    hostTest.temps.push(dir)
    const homePath = join(dir, 'home')
    mkdirSync(homePath, { recursive: true })

    hostTest.db = new Database(join(dir, 'real.db'))
    runDatabaseMigrations(hostTest.db)

    const projectId = 'proj-bot-host'
    hostTest.db.prepare('INSERT INTO projects (id, path, name, added_at) VALUES (?, ?, ?, ?)').run(
      projectId,
      homePath,
      'HostBot',
      '2026-01-01T00:00:00.000Z',
    )
    hostTest.db.prepare('INSERT INTO sessions (id, project_id, title, provider, bot_id, bot_role, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
      'legacy-home-1',
      projectId,
      'Legacy Home',
      'claude',
      'bot-host',
      'home',
      '2026-01-01T00:00:00.000Z',
    )

    saveSessionState('legacy-home-1', {
      totalCostUsd: 0,
      contextTokens: 0,
      messages: [
        {
          id: 'm-array',
          role: 'user',
          status: 'complete',
          content: [{ type: 'text', text: 'array content user message' }],
          createdAt: '2026-01-01T00:00:01.000Z',
          providerId: 'claude',
        },
        {
          id: 'm-tool-only',
          role: 'assistant',
          status: 'complete',
          content: [
            { type: 'thinking', thinking: 'internal hidden chain of thought' } as never,
            { type: 'tool_use', id: 'tu-1', name: 'Read', input: { path: '/etc/secret' } } as never,
          ],
          createdAt: '2026-01-01T00:00:01.500Z',
          providerId: 'claude',
        },
        {
          id: 'm-wrapped',
          role: 'assistant',
          status: 'complete',
          content: [{ type: 'text', text: 'wrapped content assistant reply' }],
          attachments: [{ name: 'chart.png', mimeType: 'image/png', base64: 'AA==' }],
          createdAt: '2026-01-01T00:00:02.000Z',
          providerId: 'claude',
        },
      ],
    })
    hostTest.db.prepare('INSERT INTO sessions (id, project_id, title, provider, bot_id, bot_role, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
      'new-evolution-home-session',
      projectId,
      'New Evolution Home',
      'claude',
      'bot-host',
      'home',
      '2026-01-02T00:00:00.000Z',
    )
    saveSessionState('new-evolution-home-session', {
      totalCostUsd: 0,
      contextTokens: 0,
      messages: [
        {
          id: 'm-new-runtime',
          role: 'assistant',
          status: 'complete',
          content: [{ type: 'text', text: 'new runtime session message must not duplicate' }],
          createdAt: '2026-01-02T00:00:01.000Z',
          providerId: 'claude',
        },
      ],
    })
    hostTest.db.prepare(`
      INSERT INTO bot_session_roles (session_id, bot_id, role, created_at)
      VALUES ('new-evolution-home-session', 'bot-host', 'home', '2026-01-02T00:00:00.000Z')
    `).run()

    hostTest.row = {
      id: 'bot-host',
      spec: {
        version: 1,
        name: 'HostBot',
        description: 'Host integration test bot',
        runtime: { harnessId: 'claude', model: 'claude-sonnet-4-6' },
        computer: { kind: 'host' },
      },
      homePath,
      reviewEnabled: true,
      pausedAt: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    } as BotRow

    const legacyListeners = new Set<(sid: string, event: Record<string, unknown>, replay: boolean) => void>()
    const legacySession = {
      id: 'legacy-home-1',
      projectPath: homePath,
      snapshot: { contextTokens: 0, messages: [] },
      lease: { assertMutation: () => {} },
      activityStatus: () => 'idle',
      getPendingInteractions: () => [],
      interrupt: async () => {},
      send: async (payload: { content?: string; clientMessageId?: string }) => {
        const nowIso = new Date().toISOString()
        hostTest.db.prepare(`
          INSERT INTO chat_messages (id, session_id, sort_order, role, status, content_json, created_at, provider_id)
          VALUES (?, 'legacy-home-1', 99, 'user', 'complete', ?, ?, 'claude')
        `).run(
          payload.clientMessageId ?? 'post-takeover-user',
          JSON.stringify([{ type: 'text', text: payload.content ?? '' }]),
          nowIso,
        )
        hostTest.db.prepare(`
          INSERT INTO chat_messages (id, session_id, sort_order, role, status, content_json, created_at, provider_id)
          VALUES ('post-takeover-assistant', 'legacy-home-1', 100, 'assistant', 'complete', ?, ?, 'claude')
        `).run(
          JSON.stringify([{ type: 'text', text: 'post-takeover reply' }]),
          nowIso,
        )
        for (const fn of legacyListeners) {
          fn('legacy-home-1', { type: 'content_delta', delta: { type: 'text', text: 'post-takeover reply' } }, false)
        }
      },
    }

    const fakeSessions = {
      getSession: (id: string) => (id === 'legacy-home-1' ? legacySession : undefined),
      resumeSession: async (id: string) => (id === 'legacy-home-1' ? legacySession : undefined),
      createSession: () => { throw new Error('unused') },
      disposeSession: async () => {},
      onAny: (cb: (sid: string, event: Record<string, unknown>, replay: boolean) => void) => {
        legacyListeners.add(cb)
        return () => legacyListeners.delete(cb)
      },
    } as unknown as SessionManager

    const fakeBots = {
      isEnabled: () => true,
      get: (id: string) => (id === 'bot-host' ? { id, homeSessionId: 'legacy-home-1' } : null),
      ensureHomeThread: () => ({ sessionId: 'legacy-home-1', projectPath: homePath }),
      rotateHome: () => ({ sessionId: 'legacy-home-1', projectPath: homePath }),
      sessionBot: () => ({ bot: hostTest.row, role: 'home' }),
      superoneHome: () => dir,
    } as unknown as BotService

    const host = initBotRuntimeHost({
      bots: fakeBots,
      sessions: fakeSessions,
      sendIpc: () => {},
    })
    hostTest.disposers.push(() => host.dispose())

    const origPrepare = hostTest.db.prepare.bind(hostTest.db)
    let failOnce = true
    vi.spyOn(hostTest.db, 'prepare').mockImplementation((sql: string) => {
      if (failOnce && sql.includes('FROM chat_messages')) {
        failOnce = false
        throw new Error('simulated transient read error')
      }
      return origPrepare(sql)
    })

    host.home.openHome('bot-host', desktopPrincipal)
    const afterFailureRow = hostTest.db.prepare('SELECT legacy_migrated FROM bot_homes WHERE bot_id = ?').get('bot-host') as { legacy_migrated: number }
    expect(afterFailureRow.legacy_migrated).toBe(0)
    expect(host.home.readHome({ botId: 'bot-host' }, desktopPrincipal).entries).toHaveLength(0)

    vi.restoreAllMocks()
    host.home.openHome('bot-host', desktopPrincipal)
    const afterRetry = host.home.readHome({ botId: 'bot-host' }, desktopPrincipal)
    expect(afterRetry.entries.map((e) => e.text)).toEqual([
      'array content user message',
      'wrapped content assistant reply',
    ])

    hostTest.db.prepare('DELETE FROM bot_home_entries WHERE bot_id = ?').run('bot-host')
    hostTest.db.prepare('UPDATE bot_homes SET legacy_migrated = 1 WHERE bot_id = ?').run('bot-host')
    const beforeReopen = host.home.sendHome({ botId: 'bot-host', clientMessageId: 'new-before-reopen', text: 'brand new message before reopen' }, desktopPrincipal)
    const run = await host.router.dispatchHomeSend({
      botId: 'bot-host',
      requestId: beforeReopen.request.requestId,
      invocationId: beforeReopen.invocation.invocationId,
      principal: desktopPrincipal,
    })
    expect(run?.error).toBeUndefined()
    expect(getBotSessionRole(hostTest.db, 'legacy-home-1')?.role).toBe('home')
    expect(host.home.readHome({ botId: 'bot-host' }, desktopPrincipal).entries.some((e) => e.text === 'post-takeover reply')).toBe(false)

    host.home.openHome('bot-host', desktopPrincipal)
    const afterMisMarkedBackfill = host.home.readHome({ botId: 'bot-host' }, desktopPrincipal)
    const texts = afterMisMarkedBackfill.entries.map((e) => e.text)
    expect(texts).toContain('brand new message before reopen')
    expect(texts).toContain('array content user message')
    expect(texts).toContain('wrapped content assistant reply')
    expect(texts.some((t) => t.includes('internal hidden') || t.includes('tool_use'))).toBe(false)
    expect(texts.some((t) => t.includes('must not duplicate'))).toBe(false)
  })

  it('P0-4: projects real harness permission/question/plan events into Home, checks lease, handles failure/retry & stale expiry, and cancels active sessions', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'superone-host-p04-'))
    hostTest.temps.push(dir)
    const homePath = join(dir, 'home')
    mkdirSync(homePath, { recursive: true })
    const imgPath = join(dir, 'sample.png')
    writeFileSync(imgPath, Buffer.from('fake-png-bytes'))

    hostTest.db = new Database(join(dir, 'host.db'))
    runDatabaseMigrations(hostTest.db)

    hostTest.row = {
      id: 'bot-host',
      spec: {
        version: 1,
        name: 'HostBot',
        description: 'Host integration test bot',
        runtime: { harnessId: 'claude', model: 'claude-sonnet-4-6' },
        computer: { kind: 'host' },
      },
      homePath,
      reviewEnabled: true,
      pausedAt: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    } as BotRow

    const listeners = new Set<(sid: string, event: Record<string, unknown>, replay: boolean) => void>()
    const sentPayloads: Array<Record<string, unknown>> = []
    const permissionResponses: Array<{ requestId: string; allow: boolean }> = []
    const questionResponses: Array<{ requestId: string; answers: Record<string, string> }> = []
    const planResponses: Array<{ requestId: string; approved: boolean }> = []
    let leaseOwned = true
    let sessionAvailable = true
    let permissionAccepts = true
    let pendingList: Array<Record<string, unknown>> = []
    const interruptSpy = vi.fn(async () => {})
    let releaseTurn!: () => void
    const turnHold = new Promise<void>((r) => { releaseTurn = r })

    const fakeSession = {
      id: 'sess-home-1',
      projectPath: homePath,
      snapshot: { contextTokens: 1200, messages: [{ createdAt: '2026-01-01T00:00:02.000Z' }] },
      lease: {
        assertMutation: () => {
          if (!leaseOwned) throw Object.assign(new Error('Lease transferred'), { code: 'control_transferred' })
        },
      },
      activityStatus: () => 'streaming',
      getPendingInteractions: () => pendingList,
      respondToPermission: (requestId: string, allow: boolean) => {
        if (!permissionAccepts) return false
        permissionResponses.push({ requestId, allow })
        pendingList = pendingList.filter((p) => (p.request as { requestId: string }).requestId !== requestId)
        return true
      },
      respondToQuestion: (requestId: string, answers: Record<string, string>) => {
        questionResponses.push({ requestId, answers })
        pendingList = pendingList.filter((p) => (p.request as { requestId: string }).requestId !== requestId)
      },
      respondToPlanApproval: (requestId: string, approved: boolean) => {
        planResponses.push({ requestId, approved })
        pendingList = pendingList.filter((p) => (p.request as { requestId: string }).requestId !== requestId)
      },
      interrupt: interruptSpy,
      send: async (payload: Record<string, unknown>) => {
        sentPayloads.push(payload)
        const permEv = {
          type: 'permission_request',
          request: { requestId: 'perm-live-1', toolName: 'Bash', decisionReason: 'Run deploy?', input: {}, allowAlwaysAllow: false },
        }
        const qEv = {
          type: 'ask_user_question',
          request: {
            requestId: 'q-live-1',
            questions: [
              { question: 'Pick target?', header: 'Target', options: [{ label: 'staging' }, { label: 'prod' }] },
              { question: 'Run smoke tests?', header: 'Smoke', options: [{ label: 'yes' }, { label: 'no' }] },
            ],
          },
        }
        const planEv = {
          type: 'plan_approval',
          request: { requestId: 'plan-live-1', planContent: 'Apply migration?', planFilePath: '', allowedPrompts: [] },
        }
        pendingList = [permEv, qEv, planEv]
        for (const fn of listeners) {
          fn('sess-home-1', permEv, false)
          fn('sess-home-1', qEv, false)
          fn('sess-home-1', planEv, false)
        }
        await turnHold
        for (const fn of listeners) {
          fn('sess-home-1', { type: 'content_delta', delta: { type: 'text', text: 'done-after-interactions' } }, false)
          fn('sess-home-1', { type: 'message_usage', inputTokens: 10, outputTokens: 5, cacheReadTokens: 2, costUsd: 0.002 }, false)
        }
      },
    }

    const fakeSessions = {
      getSession: (id: string) => (sessionAvailable && id === 'sess-home-1' ? fakeSession : undefined),
      resumeSession: async () => (sessionAvailable ? fakeSession : undefined),
      createSession: () => fakeSession,
      disposeSession: async () => {},
      onAny: (cb: (sid: string, event: Record<string, unknown>, replay: boolean) => void) => {
        listeners.add(cb)
        return () => listeners.delete(cb)
      },
    } as unknown as SessionManager

    const fakeBots = {
      isEnabled: () => true,
      get: (id: string) => (id === 'bot-host' ? { id, homeSessionId: 'sess-home-1' } : null),
      ensureHomeThread: () => ({ sessionId: 'sess-home-1', projectPath: homePath }),
      rotateHome: () => ({ sessionId: 'sess-home-1', projectPath: homePath }),
      sessionBot: () => ({ bot: hostTest.row, role: 'home' }),
      superoneHome: () => dir,
    } as unknown as BotService

    const host = initBotRuntimeHost({
      bots: fakeBots,
      sessions: fakeSessions,
      sendIpc: () => {},
    })
    hostTest.disposers.push(() => host.dispose())

    expect(() =>
      host.home.sendHome(
        { botId: 'bot-host', clientMessageId: 'unlinked-send', text: 'denied' },
        { principalId: 'phone:unlinked', kind: 'paired_phone' },
      ),
    ).toThrow(/not allowed to write/)

    const stagedImg = host.home.stageAttachment(
      { botId: 'bot-host', id: 'img-1', name: 'sample.png', sourcePath: imgPath, mimeType: 'image/png' },
      desktopPrincipal,
    )
    const sent = host.home.sendHome(
      {
        botId: 'bot-host',
        clientMessageId: 'client-wire-1',
        text: 'hello with image',
        attachments: [stagedImg],
      },
      desktopPrincipal,
    )
    const dispatchPromise = host.router.dispatchHomeSend({
      botId: 'bot-host',
      requestId: sent.request.requestId,
      invocationId: sent.invocation.invocationId,
      principal: desktopPrincipal,
    })

    await vi.waitFor(() => {
      const open = host.home.openHome('bot-host', desktopPrincipal)
      expect(open.pendingInteractions.map((i) => i.questionId).sort()).toEqual(['perm-live-1', 'plan-live-1', 'q-live-1'])
      const permItem = open.pendingInteractions.find((i) => i.questionId === 'perm-live-1')
      const qItem = open.pendingInteractions.find((i) => i.questionId === 'q-live-1')
      const planItem = open.pendingInteractions.find((i) => i.questionId === 'plan-live-1')
      expect(permItem?.interactionKind).toBe('permission')
      expect(permItem?.toolName).toBe('Bash')
      expect(qItem?.interactionKind).toBe('question')
      expect(qItem?.questions).toHaveLength(2)
      expect(qItem?.questions?.[1]?.options?.map((o) => o.label)).toEqual(['yes', 'no'])
      expect(planItem?.interactionKind).toBe('plan_approval')
    }, { timeout: 5000 })

    leaseOwned = false
    await expect(
      host.home.replyInteraction({ botId: 'bot-host', questionId: 'perm-live-1', answer: 'allow' }, desktopPrincipal),
    ).rejects.toThrow(/Lease transferred/)
    expect(host.home.openHome('bot-host', desktopPrincipal).pendingInteractions.some((i) => i.questionId === 'perm-live-1')).toBe(true)

    leaseOwned = true
    sessionAvailable = false
    await expect(
      host.home.replyInteraction({ botId: 'bot-host', questionId: 'perm-live-1', answer: 'allow' }, desktopPrincipal),
    ).rejects.toThrow(/not active|unavailable/)
    expect(host.home.openHome('bot-host', desktopPrincipal).pendingInteractions.some((i) => i.questionId === 'perm-live-1')).toBe(true)

    sessionAvailable = true
    permissionAccepts = false
    await expect(
      host.home.replyInteraction({ botId: 'bot-host', questionId: 'perm-live-1', answer: 'allow' }, desktopPrincipal),
    ).rejects.toThrow(/rejected permission/)
    expect(host.home.openHome('bot-host', desktopPrincipal).pendingInteractions.some((i) => i.questionId === 'perm-live-1')).toBe(true)

    permissionAccepts = true
    await expect(
      host.home.replyInteraction({ botId: 'bot-host', questionId: 'perm-live-1', answer: { 'Run deploy?': 'allow' } }, desktopPrincipal),
    ).rejects.toThrow(/Invalid permission answer/)
    expect(permissionResponses).toHaveLength(0)
    expect(host.home.openHome('bot-host', desktopPrincipal).pendingInteractions.some((i) => i.questionId === 'perm-live-1')).toBe(true)

    await expect(
      host.home.replyInteraction({ botId: 'bot-host', questionId: 'plan-live-1', answer: { 'Apply migration?': 'approve' } }, desktopPrincipal),
    ).rejects.toThrow(/Invalid plan approval answer/)
    expect(planResponses).toHaveLength(0)

    await host.home.replyInteraction({ botId: 'bot-host', questionId: 'perm-live-1', answer: 'allow' }, desktopPrincipal)
    expect(permissionResponses).toEqual([{ requestId: 'perm-live-1', allow: true }])

    await host.home.replyInteraction(
      { botId: 'bot-host', questionId: 'q-live-1', answer: { 'Pick target?': 'staging', 'Run smoke tests?': 'yes' } },
      desktopPrincipal,
    )
    expect(questionResponses).toEqual([{ requestId: 'q-live-1', answers: { 'Pick target?': 'staging', 'Run smoke tests?': 'yes' } }])

    pendingList = []
    await expect(
      host.home.replyInteraction({ botId: 'bot-host', questionId: 'plan-live-1', answer: 'approve' }, desktopPrincipal),
    ).rejects.toThrow(/no longer pending/)
    expect(planResponses).toHaveLength(0)
    const expiredRow = hostTest.db.prepare('SELECT state FROM bot_home_interactions WHERE question_id = ?').get('plan-live-1') as { state: string }
    expect(expiredRow.state).toBe('expired')

    const sentQueued = host.home.sendHome(
      { botId: 'bot-host', clientMessageId: 'queued-cancel', text: 'queued turn that will be cancelled' },
      desktopPrincipal,
    )
    const queuedDispatch = host.router.dispatchHomeSend({
      botId: 'bot-host',
      requestId: sentQueued.request.requestId,
      invocationId: sentQueued.invocation.invocationId,
      principal: desktopPrincipal,
    })
    await vi.waitFor(() => {
      expect(host.home.getInvocationStatus(sentQueued.invocation.invocationId)).toBe('running')
    })
    await host.home.cancelWork({ botId: 'bot-host', taskId: sentQueued.task.taskId }, desktopPrincipal)
    expect(host.home.getInvocationStatus(sentQueued.invocation.invocationId)).toBe('cancelled')

    releaseTurn()
    const [run, queuedResult] = await Promise.all([dispatchPromise, queuedDispatch.catch(() => null)])
    await new Promise((r) => setTimeout(r, 30))
    expect(run?.status).toBe('completed')
    if (queuedResult) expect(queuedResult.status).not.toBe('completed')
    expect(sentPayloads.map((p) => p.clientMessageId)).toEqual(['client-wire-1'])
    expect((sentPayloads[0]?.images as Array<{ name: string }>)?.[0]?.name).toBe('sample.png')
    expect(host.home.getInvocationStatus(sentQueued.invocation.invocationId)).toBe('cancelled')
    expect(host.home.readHome({ botId: 'bot-host' }, desktopPrincipal).entries.some((e) => e.text === 'done-after-interactions')).toBe(false)

    const sent2 = host.home.sendHome({ botId: 'bot-host', clientMessageId: 'client-cancel-1', text: 'cancel this task' }, desktopPrincipal)
    host.home.linkTaskSession(sent2.task.taskId, { environmentId: 'local', sessionId: 'sess-home-1', projectPath: homePath }, true)
    await host.home.cancelWork({ botId: 'bot-host', taskId: sent2.task.taskId }, desktopPrincipal)
    expect(interruptSpy).toHaveBeenCalledTimes(1)
  })


  it('persists manual learning review sessions as bot work sessions on homePath without disposing them', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bot-evo-learn-work-'))
    hostTest.temps.push(dir)
    const homePath = join(dir, 'bots', 'bot-learn-work')
    mkdirSync(homePath, { recursive: true })
    hostTest.db = new Database(join(dir, 'learn-work.db'))
    runDatabaseMigrations(hostTest.db)
    hostTest.row = {
      id: 'bot-learn-work',
      spec: {
        version: 1,
        name: 'LearnWorkBot',
        description: 'learning work session test',
        runtime: { harnessId: 'claude', model: 'claude-sonnet-4-6' },
        computer: { kind: 'host' },
      },
      homePath,
      reviewEnabled: true,
      pausedAt: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    } as BotRow

    const createBotSessionCalls: Array<{ role: string; title?: string }> = []
    const createSessionCalls: Array<Record<string, unknown>> = []
    const disposeCalls: string[] = []
    const fakeSessions = {
      getSession: () => undefined,
      resumeSession: async () => undefined,
      createSession: (opts: Record<string, unknown>) => {
        createSessionCalls.push(opts)
        return {
          id: String(opts.id ?? 'learn-sess-1'),
          projectPath: String(opts.projectPath),
          snapshot: { contextTokens: 0, messages: [] },
          lease: { assertMutation: () => {} },
          activityStatus: () => 'idle',
          getPendingInteractions: () => [],
          interrupt: async () => {},
          send: async () => {},
        }
      },
      disposeSession: async (id: string) => { disposeCalls.push(id) },
      onAny: () => () => {},
    } as unknown as SessionManager
    const fakeBots = {
      isEnabled: () => true,
      get: (id: string) => (id === 'bot-learn-work' ? { id, homeSessionId: 'home-1' } : null),
      createBotSession: (_row: BotRow, role: string, title?: string) => {
        createBotSessionCalls.push({ role, title })
        return 'work-learn-1'
      },
      ensureHomeThread: () => ({ sessionId: 'home-1', projectPath: homePath }),
      rotateHome: () => ({ sessionId: 'home-1', projectPath: homePath }),
      sessionBot: () => ({ bot: hostTest.row, role: 'home' }),
      superoneHome: () => dir,
    } as unknown as BotService

    const host = initBotRuntimeHost({
      bots: fakeBots,
      sessions: fakeSessions,
      sendIpc: () => {},
    })
    hostTest.disposers.push(() => host.dispose())

    const res = await host.behaviors.executePipeline('bot-learn-work', 'message_received', { type: 'message_received', text: '/learn reply pong to ping' })
    expect(res.stopped).toBe(true)
    expect(createBotSessionCalls).toEqual([{ role: 'work', title: 'Evolution: reply pong to ping' }])
    expect(createSessionCalls).toHaveLength(1)
    expect(createSessionCalls[0]?.id).toBe('work-learn-1')
    expect(createSessionCalls[0]?.projectPath).toBe(homePath)
    expect(createSessionCalls[0]?.ephemeral).toBeUndefined()
    expect(disposeCalls).toEqual([])
  })

  it('persists session_settled dedup across host re-init and posts a Learned summary when evolution edits files', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bot-evo-dedup-learned-'))
    hostTest.temps.push(dir)
    const homePath = join(dir, 'bots', 'bot-evo-1')
    mkdirSync(join(homePath, 'memory'), { recursive: true })
    hostTest.db = new Database(join(dir, 'evo-dedup.db'))
    runDatabaseMigrations(hostTest.db)
    hostTest.row = {
      id: 'bot-evo-1',
      spec: {
        version: 1,
        name: 'EvoBot',
        description: 'evolution dedup and summary test',
        runtime: { harnessId: 'claude', model: 'claude-sonnet-4-6' },
        computer: { kind: 'host' },
      },
      homePath,
      reviewEnabled: true,
      pausedAt: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    } as BotRow

    const appendedNotices: unknown[] = []
    const liveHomeSession = {
      id: 'home-evo-1',
      projectPath: homePath,
      snapshot: { contextTokens: 0, messages: [] },
      lease: { assertMutation: () => {} },
      activityStatus: () => 'idle',
      getPendingInteractions: () => [],
      interrupt: async () => {},
      send: async () => {},
      appendTranscriptMessage: (msg: unknown) => { appendedNotices.push(msg) },
    }
    const workTranscript = {
      id: 'work-sess-1',
      projectPath: homePath,
      snapshot: {
        contextTokens: 0,
        messages: [{ id: 'm1', role: 'user', content: 'fix flaky build' }],
      },
      lease: { assertMutation: () => {} },
      activityStatus: () => 'idle',
      getPendingInteractions: () => [],
      interrupt: async () => {},
      send: async () => {},
    }
    let spawnedCount = 0
    const fakeSessions = {
      getSession: (id: string) => {
        if (id === 'home-evo-1') return liveHomeSession
        if (id.startsWith('work-sess-')) return {...workTranscript,id}
        return undefined
      },
      resumeSession: async () => undefined,
      createSession: (opts: Record<string, unknown>) => {
        spawnedCount += 1
        return {
          id: String(opts.id ?? `evo-run-${spawnedCount}`),
          projectPath: String(opts.projectPath),
          snapshot: { contextTokens: 0, messages: [] },
          lease: { assertMutation: () => {} },
          activityStatus: () => 'idle',
          isStreaming: () => false,
          getPendingInteractions: () => [],
          interrupt: async () => {},
          send: async () => {
            writeFileSync(join(homePath, 'memory', 'ci-fix.md'), '---\ntype: Playbook\n---\nAlways run bun install first.\n', 'utf8')
          },
        }
      },
      disposeSession: async () => {},
      onAny: () => () => {},
    } as unknown as SessionManager
    const fakeBots = {
      isEnabled: () => true,
      get: (id: string) => (id === 'bot-evo-1' ? { id, homeSessionId: 'home-evo-1' } : null),
      createBotSession: () => `evo-work-${spawnedCount + 1}`,
      ensureHomeThread: () => ({ sessionId: 'home-evo-1', projectPath: homePath }),
      rotateHome: () => ({ sessionId: 'home-evo-1', projectPath: homePath }),
      sessionBot: () => ({ bot: hostTest.row, role: 'home' }),
      superoneHome: () => dir,
    } as unknown as BotService

    const host1 = initBotRuntimeHost({
      bots: fakeBots,
      sessions: fakeSessions,
      sendIpc: () => {},
    })
    hostTest.disposers.push(() => host1.dispose())

    await host1.behaviors.ensureWorkspace(homePath)
    for (let i = 1; i <= 5; i += 1) {
      await host1.notifySessionSettled({
        botId: 'bot-evo-1',
        sessionId: `work-sess-${i}`,
        role: 'work',
        status: 'completed',
      })
    }
    const homePage = host1.home.readHome({ botId: 'bot-evo-1', limit: 20 }, { principalId: 'desktop:1', kind: 'desktop_window' })
    const learnedEntry = homePage.entries.find((e) => e.authorKind === 'system' && e.text.includes('memory/ci-fix.md (added)'))
    expect(learnedEntry?.text).toContain('Learned: memory/ci-fix.md (added)')
    expect(spawnedCount).toBe(1)

    const logsBeforeReinit = host1.behaviors.getLogs('bot-evo-1', { eventType: 'session_settled', limit: 50 }).length
    const host2 = initBotRuntimeHost({
      bots: fakeBots,
      sessions: fakeSessions,
      sendIpc: () => {},
    })
    hostTest.disposers.push(() => host2.dispose())

    await host2.notifySessionSettled({
      botId: 'bot-evo-1',
      sessionId: 'work-sess-1',
      role: 'work',
      status: 'completed',
    })
    await host2.notifySessionSettled({
      botId: 'bot-evo-1',
      sessionId: 'evo-work-1',
      role: 'work',
      status: 'completed',
    })
    const logsAfterReinit = host2.behaviors.getLogs('bot-evo-1', { eventType: 'session_settled', limit: 50 }).length
    expect(logsAfterReinit).toBe(logsBeforeReinit)
    expect(appendedNotices.length).toBeGreaterThanOrEqual(0)
  })

  it('M3: reconciles prior-boot accepted turns without fabricating posts and isolates sibling session transcripts', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'superone-host-m3-'))
    hostTest.temps.push(dir)
    const homePath = join(dir, 'home')
    mkdirSync(homePath, { recursive: true })
    hostTest.db = new Database(join(dir, 'm3.db'))
    runDatabaseMigrations(hostTest.db)

    hostTest.row = {
      id: 'bot-m3',
      spec: {
        version: 1,
        name: 'M3Bot',
        description: 'M3 integration test bot',
        runtime: { harnessId: 'claude', model: 'claude-sonnet-4-6' },
        computer: { kind: 'host' },
      },
      homePath,
      reviewEnabled: true,
      pausedAt: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    } as BotRow

    const sentToSessions = new Map<string, string[]>()
    let sessionSeq = 0
    const liveSessions = new Map<string, Record<string, unknown>>()
    const makeFakeSession = (id: string) => {
      const s = {
        id,
        projectPath: homePath,
        snapshot: { contextTokens: 0, messages: [] },
        lease: { assertMutation: () => {} },
        activityStatus: () => 'idle',
        getPendingInteractions: () => [],
        interrupt: async () => {},
        send: async (payload: { content?: string }) => {
          const list = sentToSessions.get(id) ?? []
          list.push(payload.content ?? '')
          sentToSessions.set(id, list)
        },
      }
      liveSessions.set(id, s)
      return s
    }
    const fakeSessions = {
      getSession: (id: string) => liveSessions.get(id),
      resumeSession: async (id: string) => liveSessions.get(id) ?? makeFakeSession(id),
      createSession: (opts: Record<string, unknown>) => makeFakeSession(String(opts.id ?? `m3-sess-${++sessionSeq}`)),
      disposeSession: async () => {},
      onAny: () => () => {},
    } as unknown as SessionManager
    const fakeBots = {
      isEnabled: () => true,
      harnessDisabled: () => false,
      get: (id: string) => (id === 'bot-m3' ? { id, homeSessionId: 'm3-home-1' } : null),
      ensureHomeThread: () => {
        const s = makeFakeSession('m3-home-1')
        return { sessionId: s.id, projectPath: homePath }
      },
      createHomeSession: () => {
        const s = makeFakeSession(`m3-home-${++sessionSeq}`)
        return { sessionId: s.id, projectPath: homePath }
      },
      sessionBot: (id: string) => (liveSessions.has(id) || id === 'm3-home-1' ? { bot: hostTest.row, role: 'home' } : null),
      superoneHome: () => dir,
    } as unknown as BotService

    const host1 = initBotRuntimeHost({ bots: fakeBots, sessions: fakeSessions, sendIpc: () => {} })
    const ambiguousAccepted = host1.home.sendHome({ botId: 'bot-m3', clientMessageId: 'm3-inflight-ambiguous', text: 'ambiguous crash after acceptance' }, desktopPrincipal)
    host1.home.claimPendingDispatch(ambiguousAccepted.invocation.invocationId, 'rev-1')
    host1.home.assignRequestSession(ambiguousAccepted.request.requestId, { environmentId: 'local', sessionId: 'm3-home-1' })
    host1.home.markInvocationHandoffAccepted(ambiguousAccepted.invocation.invocationId, { environmentId: 'local', sessionId: 'm3-home-1' })

    const claimedUnstarted = host1.home.sendHome({ botId: 'bot-m3', clientMessageId: 'm3-claimed-unstarted', text: 'durably claimed before acceptance' }, desktopPrincipal)
    host1.home.claimPendingDispatch(claimedUnstarted.invocation.invocationId, 'rev-1')
    host1.home.assignRequestSession(claimedUnstarted.request.requestId, { environmentId: 'local', sessionId: 'm3-home-1' })
    host1.dispose()

    liveSessions.clear()
    const host2 = initBotRuntimeHost({ bots: fakeBots, sessions: fakeSessions, sendIpc: () => {} })
    hostTest.disposers.push(() => host2.dispose())
    expect(host2.home.getInvocationStatus(ambiguousAccepted.invocation.invocationId)).toBe('failed')
    await vi.waitFor(() => {
      expect(sentToSessions.get('m3-home-1')?.some((c) => c.includes('durably claimed before acceptance'))).toBe(true)
    }, { timeout: 5000 })
    expect(sentToSessions.get('m3-home-1')?.some((c) => c.includes('ambiguous crash after acceptance'))).toBe(false)
    const afterRecoveryEntries = host2.home.readHome({ botId: 'bot-m3' }, desktopPrincipal).entries
    expect(afterRecoveryEntries.filter((e) => e.authorKind === 'bot')).toHaveLength(0)

    const siblingMsg = host2.home.sendHome({ botId: 'bot-m3', clientMessageId: 'm3-sib', text: 'SECRET_SIBLING_CONTEXT_B' }, desktopPrincipal)
    host2.home.assignRequestSession(siblingMsg.request.requestId, { environmentId: 'local', sessionId: 'm3-home-b' })
    host2.home.commitPost({
      botId: 'bot-m3',
      homeId: siblingMsg.request.homeId,
      requestId: siblingMsg.request.requestId,
      text: 'SECRET_BOT_REPLY_B',
      sourceRef: { environmentId: 'local', sessionId: 'm3-home-b', projectPath: homePath },
    })
    host2.home.completeInvocation(siblingMsg.invocation.invocationId, 'completed', {})

    const reqA = host2.home.sendHome({ botId: 'bot-m3', clientMessageId: 'm3-req-a', text: 'Only A context' }, desktopPrincipal)
    await host2.router.dispatchHomeSend({
      botId: 'bot-m3',
      requestId: reqA.request.requestId,
      invocationId: reqA.invocation.invocationId,
      principal: desktopPrincipal,
    })
    const allPrompts = [...sentToSessions.values()].flat().join('\n')
    expect(allPrompts).toContain('Only A context')
    expect(allPrompts).not.toContain('SECRET_SIBLING_CONTEXT_B')
    expect(allPrompts).not.toContain('SECRET_BOT_REPLY_B')

    let releaseSideEffectTurn!: () => void
    const holdSideEffectTurn = new Promise<void>((r) => { releaseSideEffectTurn = r })
    let toolTurnEntered = false
    const sideEffectListeners = new Set<(sid: string, event: Record<string, unknown>, replay: boolean) => void>()
    const sessionWithTools = {
      id: 'm3-home-tools',
      projectPath: homePath,
      snapshot: { contextTokens: 0, messages: [] },
      lease: { assertMutation: () => {} },
      activityStatus: () => 'streaming',
      getPendingInteractions: () => [],
      interrupt: async () => {},
      send: async () => {
        toolTurnEntered = true
        for (const fn of sideEffectListeners) {
          fn('m3-home-tools', { type: 'content_delta', messageId: 'm1', delta: { type: 'tool_use', toolUseId: 't1', toolName: 'Read', input: {} } }, false)
        }
        await holdSideEffectTurn
      },
    }
    liveSessions.set('m3-home-tools', sessionWithTools)
    const fakeSessionsWithListeners = {
      ...fakeSessions,
      onAny: (cb: (sid: string, event: Record<string, unknown>, replay: boolean) => void) => {
        sideEffectListeners.add(cb)
        return () => sideEffectListeners.delete(cb)
      },
    } as unknown as SessionManager
    const host3 = initBotRuntimeHost({ bots: fakeBots, sessions: fakeSessionsWithListeners, sendIpc: () => {} })
    hostTest.disposers.push(() => host3.dispose())
    const reqTool = host3.home.sendHome({ botId: 'bot-m3', clientMessageId: 'm3-tool-guard', text: 'check tools' }, desktopPrincipal)
    host3.home.assignRequestSession(reqTool.request.requestId, { environmentId: 'local', sessionId: 'm3-home-tools' })
    const toolTurn = host3.router.dispatchHomeSend({
      botId: 'bot-m3',
      requestId: reqTool.request.requestId,
      invocationId: reqTool.invocation.invocationId,
      principal: desktopPrincipal,
    })
    await vi.waitFor(() => {
      expect(toolTurnEntered).toBe(true)
    })
    expect(host3.home.getRequest(reqTool.request.requestId)?.sideEffectRecorded).not.toBe(true)
    expect(assertAndRecordActiveSessionToolEffect('m3-home-tools', 'session_collab_request', {}).recorded).toBe(true)
    expect(host3.home.getRequest(reqTool.request.requestId)?.sideEffectRecorded).toBe(true)
    await expect(
      host3.router.handoffRequest({
        botId: 'bot-m3',
        requestId: reqTool.request.requestId,
        fromSessionId: 'm3-home-tools',
        target: { kind: 'new' },
        reason: 'too late after delegation',
      }),
    ).rejects.toMatchObject({ code: 'side_effect_recorded' })
    releaseSideEffectTurn()
    await toolTurn
  })

  it('keeps queued turns in claimed phase until execution starts so crash fails only active turn and replays queued turn cleanly', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'superone-host-queue-boundary-'))
    hostTest.temps.push(dir)
    const homePath = join(dir, 'home')
    mkdirSync(homePath, { recursive: true })
    hostTest.db = new Database(join(dir, 'queue-boundary.db'))
    runDatabaseMigrations(hostTest.db)

    hostTest.row = {
      id: 'bot-qb',
      spec: {
        version: 1,
        name: 'QueueBoundaryBot',
        description: 'Queue boundary test',
        runtime: { harnessId: 'claude', model: 'claude-sonnet-4-6' },
        computer: { kind: 'host' },
      },
      homePath,
      reviewEnabled: false,
      pausedAt: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    } as BotRow

    let releaseTurn1!: () => void
    const holdTurn1 = new Promise<void>((r) => { releaseTurn1 = r })
    let turn1Entered = false
    const boot1Sends: string[] = []
    const boot2Sends: string[] = []
    let currentBoot = 1

    const makeSession = () => ({
      id: 'qb-sess-a',
      projectPath: homePath,
      snapshot: { contextTokens: 0, messages: [] },
      lease: { assertMutation: () => {} },
      activityStatus: () => 'idle',
      getPendingInteractions: () => [],
      interrupt: async () => {},
      send: async (payload: { content?: string }) => {
        const text = payload.content ?? ''
        if (currentBoot === 1) {
          boot1Sends.push(text)
          if (text.includes('FIRST_ACTIVE_TURN')) {
            turn1Entered = true
            await holdTurn1
          }
        } else {
          boot2Sends.push(text)
        }
      },
    })

    let liveSession = makeSession()
    const fakeSessions = {
      getSession: (id: string) => (id === 'qb-sess-a' ? liveSession : undefined),
      resumeSession: async (id: string) => (id === 'qb-sess-a' ? liveSession : undefined),
      createSession: () => liveSession,
      disposeSession: async () => {},
      onAny: () => () => {},
    } as unknown as SessionManager
    const fakeBots = {
      isEnabled: () => true,
      harnessDisabled: () => false,
      get: (id: string) => (id === 'bot-qb' ? { id, homeSessionId: 'qb-sess-a' } : null),
      ensureHomeThread: () => ({ sessionId: 'qb-sess-a', projectPath: homePath }),
      createHomeSession: () => ({ sessionId: 'qb-sess-a', projectPath: homePath }),
      sessionBot: (id: string) => (id === 'qb-sess-a' ? { bot: hostTest.row, role: 'home' } : null),
      superoneHome: () => dir,
    } as unknown as BotService

    const host1 = initBotRuntimeHost({ bots: fakeBots, sessions: fakeSessions, sendIpc: () => {} })
    const req1 = host1.home.sendHome({ botId: 'bot-qb', clientMessageId: 'qb-1', text: 'FIRST_ACTIVE_TURN' }, desktopPrincipal)
    host1.home.assignRequestSession(req1.request.requestId, { environmentId: 'local', sessionId: 'qb-sess-a' })
    const p1 = host1.router.dispatchHomeSend({
      botId: 'bot-qb',
      requestId: req1.request.requestId,
      invocationId: req1.invocation.invocationId,
      principal: desktopPrincipal,
    }).catch(() => null)

    await vi.waitFor(() => {
      expect(turn1Entered).toBe(true)
    })

    const req2 = host1.home.sendHome({ botId: 'bot-qb', clientMessageId: 'qb-2', text: 'SECOND_QUEUED_TURN' }, desktopPrincipal)
    host1.home.assignRequestSession(req2.request.requestId, { environmentId: 'local', sessionId: 'qb-sess-a' })
    const p2 = host1.router.dispatchHomeSend({
      botId: 'bot-qb',
      requestId: req2.request.requestId,
      invocationId: req2.invocation.invocationId,
      principal: desktopPrincipal,
    }).catch(() => null)

    await vi.waitFor(() => {
      const inv2 = hostTest.db
        .prepare('SELECT status, dispatch_phase FROM bot_home_invocations WHERE invocation_id = ?')
        .get(req2.invocation.invocationId) as { status: string; dispatch_phase: string } | undefined
      expect(inv2).toEqual({ status: 'running', dispatch_phase: 'claimed' })
    })

    const inv1BeforeCrash = hostTest.db
      .prepare('SELECT status, dispatch_phase FROM bot_home_invocations WHERE invocation_id = ?')
      .get(req1.invocation.invocationId) as { status: string; dispatch_phase: string }
    expect(inv1BeforeCrash).toEqual({ status: 'running', dispatch_phase: 'handoff_accepted' })

    host1.dispose()
    releaseTurn1()
    await Promise.all([p1, p2])

    hostTest.db.prepare(`
      UPDATE bot_home_invocations
      SET status = 'running', dispatch_phase = 'handoff_accepted'
      WHERE invocation_id = ?
    `).run(req1.invocation.invocationId)
    hostTest.db.prepare(`
      UPDATE bot_home_requests
      SET state = 'dispatched'
      WHERE request_id = ?
    `).run(req1.request.requestId)
    hostTest.db.prepare(`
      UPDATE bot_home_invocations
      SET status = 'running', dispatch_phase = 'claimed'
      WHERE invocation_id = ?
    `).run(req2.invocation.invocationId)
    hostTest.db.prepare(`
      UPDATE bot_home_requests
      SET state = 'dispatched'
      WHERE request_id = ?
    `).run(req2.request.requestId)

    currentBoot = 2
    liveSession = makeSession()
    const host2 = initBotRuntimeHost({ bots: fakeBots, sessions: fakeSessions, sendIpc: () => {} })
    hostTest.disposers.push(() => host2.dispose())

    expect(host2.home.getInvocationStatus(req1.invocation.invocationId)).toBe('failed')
    await vi.waitFor(() => {
      expect(boot2Sends.some((s) => s.includes('SECOND_QUEUED_TURN'))).toBe(true)
    }, { timeout: 5000 })
    expect(boot2Sends.some((s) => s.includes('FIRST_ACTIVE_TURN'))).toBe(false)
    expect(boot1Sends.some((s) => s.includes('SECOND_QUEUED_TURN'))).toBe(false)
    expect(host2.home.getRequest(req2.request.requestId)?.assignedSessionRef?.sessionId).toBe('qb-sess-a')
  })
})
