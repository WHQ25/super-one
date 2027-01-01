import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { CORE_TABLES_DDL, memorySqlite } from '../test-utils/memory-sqlite'

const state = vi.hoisted(() => ({
  db: null as Database.Database | null,
  enabled: true,
  owners: new Map<string, { bot: { id: string; name: string; isMain?: boolean; homePath?: string }; role: string; review?: boolean }>(),
  sessionProjects: new Map<string, string>(),
  remoteEnvIds: new Map<string, string>(),
}))

vi.mock('electron', () => ({ app: { getPath: () => '/tmp/bot-home-tools-test' }, BrowserWindow: vi.fn() }))
vi.mock('@anthropic-ai/claude-agent-sdk', () => ({}))
vi.mock('../logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('../db/database', () => ({ getDb: () => state.db! }))
vi.mock('../db/db-sessions', () => ({
  projectPathOfSession: (sid: string) => state.sessionProjects.get(sid) ?? null,
}))
vi.mock('../bots/bot-service', () => ({
  BOTS_DISABLED_MESSAGE: 'Bots are disabled.',
  getBotService: () => ({
    isEnabled: () => state.enabled,
    sessionBot: (sid: string) => state.owners.get(sid) ?? null,
    ensureHomeThread: (botId: string) => ({ botId, sessionId: `home-${botId}`, projectPath: `/bots/${botId}` }),
  }),
}))
vi.mock('../environment/environment-host', () => ({
  getEnvironmentHost: () => ({
    environmentIdOf: (connId: string) => state.remoteEnvIds.get(connId) ?? null,
  }),
}))
vi.mock('./superone-mcp-server', () => ({
  getSessionHost: () => ({
    getSession: (sid: string) => {
      const projectPath = state.sessionProjects.get(sid)
      return projectPath ? { projectPath, cwd: projectPath } : null
    },
  }),
  getAppSettingsApplier: () => () => ({}),
  getTerminalToolDeps: () => undefined,
  isShownOnDesktop: () => () => false,
  shortensSessionWidgetResult: () => () => false,
  miniappToolDepsForSurface: () => ({}),
  mcpAppToolDepsForSurface: () => ({}),
  notifyDevAppReady: vi.fn(),
}))
vi.mock('./browser-mcp-tools', () => ({
  executeBrowserTool: vi.fn(),
  getBrowserToolDescriptors: () => [],
  isBrowserToolName: () => false,
}))
vi.mock('../computer-use/tools', () => ({
  executeComputerUseTool: vi.fn(),
  getComputerUseToolDescriptors: () => [],
  isComputerUseEnabled: () => false,
  isComputerUseToolName: () => false,
}))
vi.mock('../device-agent', () => ({
  executeDeviceAgentTool: vi.fn(),
  getDeviceAgentToolDescriptors: () => [],
  isDeviceAgentEnabled: () => false,
  isDeviceAgentToolName: () => false,
}))
vi.mock('./miniapp-mcp-tools', () => ({
  executeMiniappFixedTool: () => null,
  getMiniappFixedToolDescriptors: () => [],
}))
vi.mock('./mcp-app-tools-mcp', () => ({
  executeMcpAppFixedTool: () => null,
  getMcpAppToolDescriptors: () => [],
  isMcpAppToolName: () => false,
}))
vi.mock('../codex/codex-managed-capability-policy', () => ({
  CODEX_MANAGED_BROWSER_COMPUTER_DENIED_MESSAGE: 'denied',
  isCodexBrowserAndComputerUseDenied: () => false,
}))
vi.mock('../node-host/mesh-domain-ref', () => ({
  meshActiveDomain: () => null,
}))
vi.mock('./main-thread-session-guard', () => ({
  denyMainThreadOnlyIfSubagent: async () => null,
}))

import { ensureBotsSchema, insertBotNodeSession } from '../db/db-bots'
import { ensureBotHomeSchema, getBotSessionRole, recordBotSessionUserActivity, saveBotSessionRole } from '../db/db-bot-home'
import { BotHomeService } from '../bots/bot-home-service'
import { registerActiveHomeSessionTurn } from '../bots/bot-home-side-effects'
import { listSuperoneMcpTools, executeSuperoneMcpTool } from './superone-mcp-tool-surface'
import {
  BOT_HOME_DISABLED_SUGGEST_TASK_ERROR,
  BOT_HOME_DISABLED_WIDGET_SHOW_ERROR,
  BOT_HOME_EXPLICIT_TOOL_NAMES,
  botHomeToolFromNode,
  setBotHomeToolRuntime,
} from './bot-home-tools'
import { notifyUserHandler, setBotNotifier } from './bot-notify-tools'
import type { BotHomeRouter } from '../bots/bot-home-router'

let home: BotHomeService
let handoffSpy: ReturnType<typeof vi.fn>

beforeEach(() => {
  state.db = memorySqlite(CORE_TABLES_DDL)
  ensureBotsSchema(state.db)
  ensureBotHomeSchema(state.db)
  state.enabled = true
  state.owners.clear()
  state.sessionProjects.clear()
  state.remoteEnvIds.clear()

  state.owners.set('std-1', null as never)
  state.owners.delete('std-1')
  state.owners.set('bot-home-1', { bot: { id: 'b1', name: 'Helper', homePath: '/bots/b1' }, role: 'home' })
  state.owners.set('bot-home-2', { bot: { id: 'b1', name: 'Helper', homePath: '/bots/b1' }, role: 'home' })
  state.owners.set('bot-work-proj', { bot: { id: 'b1', name: 'Helper', homePath: '/bots/b1' }, role: 'work' })
  state.owners.set('bot-work-home', { bot: { id: 'b1', name: 'Helper', homePath: '/bots/b1' }, role: 'work' })
  state.owners.set('bot-review-1', { bot: { id: 'b1', name: 'Helper', homePath: '/bots/b1' }, role: 'home', review: true })
  state.owners.set('bot-consult-1', { bot: { id: 'b1', name: 'Helper', homePath: '/bots/b1' }, role: 'consultation' })

  state.sessionProjects.set('std-1', '/projects/app')
  state.sessionProjects.set('bot-home-1', '/bots/b1')
  state.sessionProjects.set('bot-work-proj', '/projects/app')
  state.sessionProjects.set('bot-work-home', '/bots/b1')

  home = new BotHomeService({
    db: () => state.db!,
    resolveBot: (botId) => ({
      botId,
      projectPath: `/bots/${botId}`,
      environmentId: botId === 'b-remote' ? 'env-mac' : 'local',
      paused: false,
      deleted: false,
    }),
    authorize: () => true,
  })
  handoffSpy = vi.fn(async ({ target }: { target: { kind: string; sessionId?: string } }) => ({
    sessionRef: {
      environmentId: 'local',
      sessionId: target.sessionId ?? 'bot-home-2',
      projectPath: '/bots/b1',
    },
  }))
  setBotHomeToolRuntime({
    home,
    router: { handoffRequest: handoffSpy } as unknown as BotHomeRouter,
    listSessions: ({ botId, role }) => [
      {
        sessionId: 'bot-home-1',
        botId,
        role: role ?? 'home',
        environmentId: 'local',
        title: 'Primary',
        settled: false,
        busy: false,
        hasPendingInteractions: false,
        workerTitles: [],
        supportsFork: true,
        lastUserActivityAt: null,
        lastBackgroundActivityAt: null,
        createdAt: new Date().toISOString(),
      },
    ],
    readSession: async ({ botId, sessionId }) => {
      if (botId !== 'b1' || sessionId !== 'bot-home-1') return null
      return {
        sessionId,
        role: 'home',
        title: 'Primary',
        settled: false,
        messages: [{ role: 'user', text: 'check deploy' }],
      }
    },
  })
})

afterEach(() => {
  setBotHomeToolRuntime(null)
  setBotNotifier(null)
})

describe('Bot Home 3-profile tool surface and explicit posting', () => {
  it('enforces Standard, Bot Home, Bot Work (regular & BOT_HOME), and Review profiles at discovery and execution', async () => {
    const namesOf = (sid: string) => listSuperoneMcpTools(sid).map((t) => t.name)

    const std = namesOf('std-1')
    for (const name of BOT_HOME_EXPLICIT_TOOL_NAMES) expect(std).not.toContain(name)
    expect(std).toContain('widget_show')
    expect(std).toContain('session_suggest_task')
    const stdPost = await executeSuperoneMcpTool('std-1', 'bot_home_post', { text: 'hi' })
    expect(stdPost.isError).toBe(true)

    const botHome = namesOf('bot-home-1')
    for (const name of BOT_HOME_EXPLICIT_TOOL_NAMES) expect(botHome).toContain(name)
    expect(botHome).not.toContain('widget_show')
    expect(botHome).not.toContain('session_suggest_task')
    expect(botHome).toContain('widget_list_templates')
    expect(botHome).toContain('widget_save')

    const rejectedWidget = await executeSuperoneMcpTool('bot-home-1', 'widget_show', {
      title: 'Card',
      widget_code: '<div>hi</div>',
    })
    expect(rejectedWidget.isError).toBe(true)
    expect(rejectedWidget.content[0]?.text).toBe(BOT_HOME_DISABLED_WIDGET_SHOW_ERROR)

    const rejectedSuggest = await executeSuperoneMcpTool('bot-home-1', 'session_suggest_task', {
      title: 'Refactor',
      tldr: 'Clean up module',
      prompt: 'Refactor auth',
    })
    expect(rejectedSuggest.isError).toBe(true)
    expect(rejectedSuggest.content[0]?.text).toBe(BOT_HOME_DISABLED_SUGGEST_TASK_ERROR)

    const workProj = namesOf('bot-work-proj')
    for (const name of BOT_HOME_EXPLICIT_TOOL_NAMES) expect(workProj).not.toContain(name)
    expect(workProj).not.toContain('bot_action')
    expect(workProj).not.toContain('bot_behavior')
    expect(workProj).toContain('widget_show')
    expect(workProj).toContain('session_suggest_task')

    const workHome = namesOf('bot-work-home')
    for (const name of BOT_HOME_EXPLICIT_TOOL_NAMES) expect(workHome).not.toContain(name)
    expect(workHome).toContain('bot_action')
    expect(workHome).toContain('bot_behavior')
    expect(workHome).toContain('widget_show')
    expect(workHome).toContain('session_suggest_task')

    const review = namesOf('bot-review-1')
    for (const name of BOT_HOME_EXPLICIT_TOOL_NAMES) expect(review).not.toContain(name)
    expect((await executeSuperoneMcpTool('bot-review-1', 'bot_home_post', { text: 'leak' })).isError).toBe(true)

    const consult = namesOf('bot-consult-1')
    for (const name of BOT_HOME_EXPLICIT_TOOL_NAMES) expect(consult).not.toContain(name)
    expect((await executeSuperoneMcpTool('bot-consult-1', 'bot_home_post', { text: 'leak' })).isError).toBe(true)
  })

  it('denies public posts for internal dispatch tasks even with an explicit request ID', async () => {
    const unregister = registerActiveHomeSessionTurn({
      botId: 'b1', requestId: 'private', environmentId: 'local', sessionId: 'bot-home-1',
      privateResult: true, ownerGeneration: 1, assertAndRecordSideEffect: () => {},
    })
    try {
      for (const requestId of [undefined, 'other']) {
        const post = await executeSuperoneMcpTool('bot-home-1', 'bot_home_post', { text: 'private', requestId })
        expect(post.isError).toBe(true)
        expect(post.content[0]?.text).toContain('calling Behavior')
      }
    } finally {
      unregister()
    }
  })

  it('records readiness on commit and never restores it on a duplicate post after a follow-up', async () => {
    const db = state.db!
    const sessionId = 'bot-home-1'
    saveBotSessionRole(db, { botId: 'b1', sessionId, role: 'home', createdAt: new Date().toISOString() })
    const ready = () => getBotSessionRole(db, sessionId)?.readyToSettleAt
    const post = (args: Record<string, unknown>) => executeSuperoneMcpTool(sessionId, 'bot_home_post', args)
    const done = { text: 'Done', readyToSettle: true, postKey: 'done' }
    await post(done)
    expect(ready()).toBeTruthy()
    expect((await post({ ...done, readyToSettle: false })).isError).toBe(true)
    expect(ready()).toBeTruthy()
    recordBotSessionUserActivity(db, sessionId, { text: 'One more thing' })
    await post(done)
    expect(ready()).toBeUndefined()
    await post({ ...done, postKey: 'done-again' })
    expect(ready()).toBeTruthy()
    await post({ text: 'Checking another detail' })
    expect(ready()).toBeUndefined()
  })

  it('supports silent completion, multiple posts per request, postKey deduplication, and suggestion registration', async () => {
    const sent = home.sendHome(
      { botId: 'b1', text: 'Investigate build', clientMessageId: 'cm-1' },
      { principalId: 'u1', kind: 'desktop_window' },
    )
    home.assignRequestSession(sent.request.requestId, {
      environmentId: 'local',
      sessionId: 'bot-home-1',
      projectPath: '/bots/b1',
    })

    const unregister = registerActiveHomeSessionTurn({
      botId: 'b1',
      requestId: sent.request.requestId,
      environmentId: 'local',
      sessionId: 'bot-home-1',
      ownerGeneration: 1,
      assertAndRecordSideEffect: () => {},
    })
    try {
      const before = home.readHome({ botId: 'b1' }, { principalId: 'u1', kind: 'desktop_window' })
      expect(before.entries.filter((e) => e.authorKind === 'bot')).toHaveLength(0)

      const first = await executeSuperoneMcpTool('bot-home-1', 'bot_home_post', {
        text: 'Checking logs now.',
        postKey: 'progress-1',
      })
      expect(first.isError).toBeFalsy()

      const second = await executeSuperoneMcpTool('bot-home-1', 'bot_home_post', {
        text: 'Build is green again.',
        widget: {
          template: '@native/ui/task-suggestion',
          data: {
            suggestionId: 'spoofed-by-model',
            title: 'Tighten CI cache',
            tldr: 'Add cache key for bun lockfile',
            prompt: 'Update CI workflow to cache bun deps',
          },
        },
        postKey: 'final-card',
      })
      expect(second.isError).toBeFalsy()
      const secondBody = JSON.parse(second.content[0]!.text) as { entryId: string; deduplicated: boolean; suggestionId: string }
      expect(secondBody.deduplicated).toBe(false)
      expect(secondBody.suggestionId).toBeTruthy()
      expect(secondBody.suggestionId).not.toBe('spoofed-by-model')

      const retry = await executeSuperoneMcpTool('bot-home-1', 'bot_home_post', {
        text: 'Build is green again.',
        widget: {
          template: '@native/ui/task-suggestion',
          data: {
            title: 'Tighten CI cache',
            tldr: 'Add cache key for bun lockfile',
            prompt: 'Update CI workflow to cache bun deps',
          },
        },
        postKey: 'final-card',
      })
      expect(retry.isError).toBeFalsy()
      const retryBody = JSON.parse(retry.content[0]!.text) as { entryId: string; deduplicated: boolean; suggestionId: string }
      expect(retryBody.deduplicated).toBe(true)
      expect(retryBody.entryId).toBe(secondBody.entryId)
      expect(retryBody.suggestionId).toBe(secondBody.suggestionId)

      const after = home.readHome({ botId: 'b1' }, { principalId: 'u1', kind: 'desktop_window' })
      expect(after.entries.filter((e) => e.authorKind === 'bot')).toHaveLength(2)
      const suggestions = state.db!.prepare('SELECT * FROM bot_home_suggestions WHERE bot_id = ?').all('b1')
      expect(suggestions).toHaveLength(1)
    } finally {
      unregister()
    }
  })

  it('rejects late post from old owner after handoff and rejects widget + appView in the same post', async () => {
    const sent = home.sendHome(
      { botId: 'b1', text: 'Fix OAuth', clientMessageId: 'cm-2' },
      { principalId: 'u1', kind: 'desktop_window' },
    )
    home.assignRequestSession(sent.request.requestId, {
      environmentId: 'local',
      sessionId: 'bot-home-1',
      projectPath: '/bots/b1',
    })

    const dual = await executeSuperoneMcpTool('bot-home-1', 'bot_home_post', {
      requestId: sent.request.requestId,
      widget: { template: '@native/ui/media-gallery', data: { items: [] } },
      appView: { viewId: 'v1', appId: 'a1', resourceUri: 'ui://a1/v1' },
    })
    expect(dual.isError).toBe(true)

    const forgedApp = await executeSuperoneMcpTool('bot-home-1', 'bot_home_post', {
      requestId: sent.request.requestId,
      appView: { viewId: 'forged-v1', appId: 'a1', resourceUri: 'ui://a1/v1' },
    })
    expect(forgedApp.isError).toBe(true)

    const transferred = home.transferRequestOwnership({
      botId: 'b1',
      requestId: sent.request.requestId,
      fromSessionId: 'bot-home-1',
      toSessionRef: { environmentId: 'local', sessionId: 'bot-home-2', projectPath: '/bots/b1' },
      reason: 'Better context in session 2',
    })
    expect(transferred.request.assignedSessionRef?.sessionId).toBe('bot-home-2')

    const late = await executeSuperoneMcpTool('bot-home-1', 'bot_home_post', {
      requestId: sent.request.requestId,
      text: 'Stale answer from old session',
    })
    expect(late.isError).toBe(true)
    expect(late.content[0]?.text).toContain('no longer owns')

    const newOwner = await executeSuperoneMcpTool('bot-home-2', 'bot_home_post', {
      requestId: sent.request.requestId,
      text: 'Fresh answer from owning session',
    })
    expect(newOwner.isError).toBeFalsy()
  })

  it('keeps notify_user independent from Home publishing and isolates notifier failures', async () => {
    const appended: unknown[] = []
    setBotNotifier(() => {
      throw new Error('push gateway offline')
    })

    const posted = await executeSuperoneMcpTool('bot-home-1', 'bot_home_post', {
      text: 'Need your approval on staging deploy.',
    })
    expect(posted.isError).toBeFalsy()

    const alert = await notifyUserHandler(
      { message: 'Staging deploy awaits approval' },
      {
        sessionId: 'bot-home-1',
        sessionHost: {
          getSession: () => ({ appendTranscriptMessage: (m: unknown) => appended.push(m) }),
        },
      } as never,
    )
    expect(alert.isError).toBe(true)
    expect(appended).toHaveLength(0)

    const entries = home.readHome({ botId: 'b1' }, { principalId: 'u1', kind: 'desktop_window' }).entries
    expect(entries.filter((e) => e.authorKind === 'bot')).toHaveLength(1)
  })

  it('dispatches bot_home_read, bot_session_list, bot_session_read, bot_session_handoff, and remote node calls', async () => {
    const listed = await executeSuperoneMcpTool('bot-home-1', 'bot_session_list', { role: 'home' })
    expect(listed.isError).toBeFalsy()
    expect(JSON.parse(listed.content[0]!.text).sessions[0]).toMatchObject({ sessionId: 'bot-home-1', isCurrent: true })

    const readSess = await executeSuperoneMcpTool('bot-home-1', 'bot_session_read', { sessionId: 'bot-home-1' })
    expect(readSess.isError).toBeFalsy()
    expect(JSON.parse(readSess.content[0]!.text).messages[0].text).toBe('check deploy')

    const handoff = await executeSuperoneMcpTool('bot-home-1', 'bot_session_handoff', {
      requestId: 'req-1',
      target: { kind: 'existing', sessionId: 'bot-home-2' },
      reason: 'Thread 2 has context',
    })
    expect(handoff.isError).toBeFalsy()
    expect(handoffSpy).toHaveBeenCalledTimes(1)

    const now = new Date().toISOString()
    state.db!.prepare(
      'INSERT INTO projects (id, name, path, added_at) VALUES (?, ?, ?, ?)',
    ).run('p-remote', 'RemoteBot', '/bots/b-remote', now)
    state.db!.prepare(
      'INSERT INTO bots (id, slug, name, is_main, spec_json, home_project_id, created_at, updated_at) VALUES (?, ?, ?, 0, ?, ?, ?, ?)',
    ).run(
      'b-remote',
      'remote-bot',
      'RemoteBot',
      JSON.stringify({
        version: 1,
        name: 'RemoteBot',
        description: 'Remote',
        runtime: { harnessId: 'claude' },
        computer: { kind: 'remote', environmentId: 'env-mac' },
      }),
      'p-remote',
      now,
      now,
    )
    insertBotNodeSession({
      environmentId: 'env-mac',
      sessionId: 'remote-home-1',
      botId: 'b-remote',
      role: 'home',
      harnessId: 'claude',
      homePath: '/h',
    })
    insertBotNodeSession({
      environmentId: 'env-mac',
      sessionId: 'remote-work-1',
      botId: 'b-remote',
      role: 'work',
      harnessId: 'claude',
      homePath: '/h',
    })
    state.remoteEnvIds.set('conn-mac', 'env-mac')

    const remotePost = await botHomeToolFromNode(
      'bot_home_post',
      { text: 'Posted from remote Mac node' },
      { environmentId: 'env-mac', sessionId: 'remote-home-1' },
    )
    expect(remotePost.isError).toBeFalsy()
    const remoteRead = await botHomeToolFromNode(
      'bot_home_read',
      { limit: 5 },
      { environmentId: 'env-mac', sessionId: 'remote-home-1' },
    )
    expect(remoteRead.isError).toBeFalsy()
    expect(JSON.parse(remoteRead.content[0]!.text).entries[0].text).toBe('Posted from remote Mac node')

    const remoteWorkPost = await botHomeToolFromNode(
      'bot_home_post',
      { text: 'Illegal work post' },
      { environmentId: 'env-mac', sessionId: 'remote-work-1' },
    )
    expect(remoteWorkPost.isError).toBe(true)

    const remoteWidget = await executeSuperoneMcpTool(
      'remote-home-1',
      'widget_show',
      { title: 'Card', widget_code: '<div/>' },
      undefined,
      'conn-mac',
    )
    expect(remoteWidget.isError).toBe(true)
    expect(remoteWidget.content[0]?.text).toBe(BOT_HOME_DISABLED_WIDGET_SHOW_ERROR)
  })
})
