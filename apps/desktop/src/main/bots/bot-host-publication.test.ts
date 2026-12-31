import { attachWorker, hostTest, desktopPrincipal, initBotRuntimeHost } from './bot-runtime-host.test-fixtures'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { describe, expect, it } from 'vitest'
import { runDatabaseMigrations } from '../db/database-migrations'
import { saveBotSessionRole } from '../db/db-bot-home'
import { executeBotHomePost } from '../mcp/bot-home-tools'
import type { BotRow } from '../db/db-bots'
import type { SessionManager } from '../session/types'
import type { BotService } from './bot-service'

describe('Home publication authorization', () => {
  it('Seq 25 #3: enforces real-host appView ownership via initBotRuntimeHost across caller, delegated work, peer home, unavailable, and forged views', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'superone-host-appview-'))
    hostTest.temps.push(dir)
    const homePath = join(dir, 'home')
    mkdirSync(homePath, { recursive: true })

    hostTest.db = new Database(join(dir, 'appview.db'))
    runDatabaseMigrations(hostTest.db)

    hostTest.row = {
      id: 'bot-av',
      spec: {
        version: 1,
        name: 'AppViewBot',
        description: 'AppView ownership host test',
        runtime: { harnessId: 'claude', model: 'claude-sonnet-4-6' },
        computer: { kind: 'host' },
      },
      homePath,
      reviewEnabled: false,
      pausedAt: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    } as BotRow

    const now = new Date().toISOString()
    saveBotSessionRole(hostTest.db, { sessionId: 'home-a', botId: 'bot-av', role: 'home', accessScope: 'local', createdAt: now })
    saveBotSessionRole(hostTest.db, { sessionId: 'home-b', botId: 'bot-av', role: 'home', accessScope: 'local', createdAt: now })
    saveBotSessionRole(hostTest.db, {
      sessionId: 'work-a1',
      botId: 'bot-av',
      role: 'work',
      supervisingParentSessionId: 'home-a',
      accessScope: 'local',
      createdAt: now,
    })

    attachWorker('bot-av', 'work-a1', 'home-a')
    const makeAppMessage = (opts: {
      msgId: string
      sessionId: string
      viewId: string
      server: string
      resourceUri: string
      status: 'result' | 'error' | 'cancelled'
      title: string
      gen: number
      fp: string
    }) => ({
      id: opts.msgId,
      role: 'assistant',
      status: 'complete',
      content: [
        {
          type: 'tool_use',
          toolUseId: `tu-${opts.viewId}`,
          toolName: `mcp__${opts.server}__open`,
          input: JSON.stringify({ id: opts.viewId }),
          status: 'complete',
          app: {
            appInstanceId: opts.viewId,
            binding: {
              node: 'local',
              session: opts.sessionId,
              server: opts.server,
              configGeneration: opts.gen,
              configFingerprint: opts.fp,
            },
            resourceUri: opts.resourceUri,
            toolName: 'open',
            toolInput: { id: opts.viewId },
            status: opts.status,
            presentation: { toolTitle: opts.title },
          },
        },
      ],
      createdAt: now,
      providerId: 'claude',
    })

    const sessionsById = new Map<string, unknown>([
      [
        'home-a',
        {
          id: 'home-a',
          projectPath: homePath,
          snapshot: {
            contextTokens: 0,
            messages: [
              makeAppMessage({
                msgId: 'm-a-ok',
                sessionId: 'home-a',
                viewId: 'view-a-ok',
                server: 'calendar',
                resourceUri: 'ui://calendar/month',
                status: 'result',
                title: 'Calendar A',
                gen: 4,
                fp: 'fp-a',
              }),
              makeAppMessage({
                msgId: 'm-a-err',
                sessionId: 'home-a',
                viewId: 'view-a-err',
                server: 'calendar',
                resourceUri: 'ui://calendar/month',
                status: 'error',
                title: 'Broken A',
                gen: 4,
                fp: 'fp-a',
              }),
              makeAppMessage({
                msgId: 'm-a-cancel',
                sessionId: 'home-a',
                viewId: 'view-a-cancel',
                server: 'calendar',
                resourceUri: 'ui://calendar/month',
                status: 'cancelled',
                title: 'Cancelled A',
                gen: 4,
                fp: 'fp-a',
              }),
            ],
          },
          lease: { assertMutation: () => {} },
          activityStatus: () => 'idle',
          getPendingInteractions: () => [],
          interrupt: async () => {},
          send: async () => {},
        },
      ],
      [
        'work-a1',
        {
          id: 'work-a1',
          projectPath: homePath,
          snapshot: {
            contextTokens: 0,
            messages: [
              makeAppMessage({
                msgId: 'm-w-ok',
                sessionId: 'work-a1',
                viewId: 'view-work-a1',
                server: 'metrics',
                resourceUri: 'ui://metrics/board',
                status: 'result',
                title: 'Worker Board',
                gen: 7,
                fp: 'fp-w1',
              }),
            ],
          },
          lease: { assertMutation: () => {} },
          activityStatus: () => 'idle',
          getPendingInteractions: () => [],
          interrupt: async () => {},
          send: async () => {},
        },
      ],
      [
        'home-b',
        {
          id: 'home-b',
          projectPath: homePath,
          snapshot: {
            contextTokens: 0,
            messages: [
              makeAppMessage({
                msgId: 'm-b-ok',
                sessionId: 'home-b',
                viewId: 'view-peer-b',
                server: 'calendar',
                resourceUri: 'ui://calendar/private',
                status: 'result',
                title: 'Peer Home B',
                gen: 9,
                fp: 'fp-b',
              }),
            ],
          },
          lease: { assertMutation: () => {} },
          activityStatus: () => 'idle',
          getPendingInteractions: () => [],
          interrupt: async () => {},
          send: async () => {},
        },
      ],
    ])

    const fakeSessions = {
      getSession: (id: string) => sessionsById.get(id),
      resumeSession: async (id: string) => sessionsById.get(id),
      createSession: () => { throw new Error('unused') },
      disposeSession: async () => {},
      onAny: () => () => {},
    } as unknown as SessionManager

    const fakeBots = {
      isEnabled: () => true,
      get: (id: string) => (id === 'bot-av' ? { id, homeSessionId: 'home-a' } : null),
      ensureHomeThread: () => ({ sessionId: 'home-a', projectPath: homePath }),
      rotateHome: () => ({ sessionId: 'home-a', projectPath: homePath }),
      sessionBot: (sid: string) => {
        if (sid === 'home-a' || sid === 'home-b') return { bot: hostTest.row, role: 'home' }
        if (sid === 'work-a1') return { bot: hostTest.row, role: 'work' }
        return null
      },
      superoneHome: () => dir,
    } as unknown as BotService

    const host = initBotRuntimeHost({ bots: fakeBots, sessions: fakeSessions, sendIpc: () => {} })
    hostTest.disposers.push(() => host.dispose())

    const ownerA = { botId: 'bot-av', environmentId: 'local', sessionId: 'home-a' }

    const ownOk = await executeBotHomePost(
      {
        text: 'Calendar view',
        appView: {
          viewId: 'view-a-ok',
          appId: 'calendar',
          resourceUri: 'ui://calendar/month',
          environmentId: 'local',
          sessionId: 'home-a',
        },
      },
      ownerA,
    )
    expect(ownOk.isError).toBeUndefined()
    const ownEntryId = JSON.parse(ownOk.content[0]!.text).entryId as string
    const ownEntry = host.home.readHome({ botId: 'bot-av' }, desktopPrincipal).entries.find((e) => e.entryId === ownEntryId)
    expect(ownEntry?.appView?.sessionId).toBe('home-a')
    expect(ownEntry?.appView?.configGeneration).toBe(4)
    expect(ownEntry?.appView?.configFingerprint).toBe('fp-a')

    const workOk = await executeBotHomePost(
      {
        text: 'Delegated work view',
        appView: {
          viewId: 'view-work-a1',
          appId: 'metrics',
          resourceUri: 'ui://metrics/board',
          environmentId: 'local',
          sessionId: 'work-a1',
        },
      },
      ownerA,
    )
    expect(workOk.isError).toBeUndefined()
    const workEntryId = JSON.parse(workOk.content[0]!.text).entryId as string
    const workEntry = host.home.readHome({ botId: 'bot-av' }, desktopPrincipal).entries.find((e) => e.entryId === workEntryId)
    expect(workEntry?.appView?.sessionId).toBe('work-a1')
    expect(workEntry?.appView?.configGeneration).toBe(7)
    expect(workEntry?.appView?.configFingerprint).toBe('fp-w1')

    const publishWorkerView = () => executeBotHomePost({
      appView: { viewId: 'view-work-a1', appId: 'metrics', resourceUri: 'ui://metrics/board', sessionId: 'work-a1' },
    }, ownerA)
    const publishArtifact = () => executeBotHomePost({
      artifacts: [{ sessionId: 'work-a1', artifactId: 'artifact', kind: 'report', label: 'Metrics' }],
    }, ownerA)
    hostTest.db.prepare("UPDATE sessions SET bot_control = 'user' WHERE id = 'work-a1'").run()
    expect((await publishWorkerView()).isError).toBe(true)
    expect((await publishArtifact()).isError).toBe(true)
    hostTest.db.prepare("DELETE FROM session_collaboration_grants WHERE child_session_id = 'work-a1'").run()
    hostTest.db.prepare("UPDATE sessions SET bot_control = 'bot' WHERE id = 'work-a1'").run()
    expect((await publishWorkerView()).isError).toBe(true)
    expect((await publishArtifact()).isError).toBe(true)
    attachWorker('bot-av', 'work-a1', 'home-a')
    expect((await publishWorkerView()).isError).toBeUndefined()
    expect((await publishArtifact()).isError).toBeUndefined()
    expect(host.home.readHome({ botId: 'bot-av' }, desktopPrincipal).entries.find((e) => e.entryId === workEntryId)).toEqual(workEntry)

    const peerExplicit = await executeBotHomePost(
      {
        text: 'Peer hijack explicit',
        appView: {
          viewId: 'view-peer-b',
          appId: 'calendar',
          resourceUri: 'ui://calendar/private',
          environmentId: 'local',
          sessionId: 'home-b',
        },
      },
      ownerA,
    )
    expect(peerExplicit.isError).toBe(true)
    expect(peerExplicit.content[0]!.text).toMatch(/not authorized for caller session/)

    const peerImplicit = await executeBotHomePost(
      {
        text: 'Peer hijack implicit',
        appView: {
          viewId: 'view-peer-b',
          appId: 'calendar',
          resourceUri: 'ui://calendar/private',
          environmentId: 'local',
          sessionId: '',
        },
      },
      ownerA,
    )
    expect(peerImplicit.isError).toBe(true)
    expect(peerImplicit.content[0]!.text).toMatch(/unavailable or not owned/)

    const errView = await executeBotHomePost(
      {
        text: 'Error view',
        appView: {
          viewId: 'view-a-err',
          appId: 'calendar',
          resourceUri: 'ui://calendar/month',
          environmentId: 'local',
          sessionId: 'home-a',
        },
      },
      ownerA,
    )
    expect(errView.isError).toBe(true)

    const cancelView = await executeBotHomePost(
      {
        text: 'Cancelled view',
        appView: {
          viewId: 'view-a-cancel',
          appId: 'calendar',
          resourceUri: 'ui://calendar/month',
          environmentId: 'local',
          sessionId: 'home-a',
        },
      },
      ownerA,
    )
    expect(cancelView.isError).toBe(true)

    const forgedUri = await executeBotHomePost(
      {
        text: 'Forged URI',
        appView: {
          viewId: 'view-a-ok',
          appId: 'calendar',
          resourceUri: 'ui://calendar/forged',
          environmentId: 'local',
          sessionId: 'home-a',
        },
      },
      ownerA,
    )
    expect(forgedUri.isError).toBe(true)

    const forgedEnv = await executeBotHomePost(
      {
        text: 'Forged Env',
        appView: {
          viewId: 'view-a-ok',
          appId: 'calendar',
          resourceUri: 'ui://calendar/month',
          environmentId: 'env-mac',
          sessionId: 'home-a',
        },
      },
      ownerA,
    )
    expect(forgedEnv.isError).toBe(true)
  })
})
