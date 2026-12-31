import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BotHomePrincipal } from '@superone/shared/bot-home'

const { builtInSpy, computerSpy } = vi.hoisted(() => ({
  builtInSpy: vi.fn(async () => ({ content: [{ type: 'text', text: 'mutated' }] })),
  computerSpy: vi.fn(async () => ({ content: [{ type: 'text', text: 'apps-ok' }] })),
}))

vi.mock('../mcp/superone-mcp-builtins', () => ({
  BUILT_IN_SUPERONE_TOOL_DEFS: [],
  BUILT_IN_SUPERONE_TOOL_NAMES: ['notify_user', 'session_collab_request', 'bot_home_read'],
  executeBuiltInSuperoneTool: builtInSpy,
}))
vi.mock('../computer-use/tools', () => ({
  getComputerUseToolDescriptors: () => [],
  isComputerUseEnabled: () => true,
  isComputerUseToolName: (name: string) => name === 'computer_apps',
  executeComputerUseTool: computerSpy,
}))
vi.mock('../mcp/tool-error-log', () => ({
  logToolFailure: (_sid: string, _tool: string, fn: () => unknown) => fn(),
}))
vi.mock('../mcp/superone-mcp-server', () => ({
  getSessionHost: () => null,
  getAppSettingsApplier: () => null,
  getTerminalToolDeps: () => null,
  isShownOnDesktop: () => false,
  shortensSessionWidgetResult: () => false,
  miniappToolDepsForSurface: () => ({}),
  mcpAppToolDepsForSurface: () => ({}),
  notifyDevAppReady: () => {},
}))

import { BotHomeService, type BotHomeHostContext } from './bot-home-service'
import {
  assertAndRecordActiveSessionToolEffect,
  isSideEffectingTool,
  registerActiveHomeSessionTurn,
} from './bot-home-side-effects'
import { executeSuperoneMcpTool } from '../mcp/superone-mcp-tool-surface'

const desktopPrincipal: BotHomePrincipal = {
  principalId: 'desktop:owner',
  kind: 'desktop_window',
  connectionId: 'window:1',
  windowId: '1',
}

describe('Bot Home fail-closed side-effect gate (pre-execution & tool classification)', () => {
  const temps: string[] = []
  const dbs: Database.Database[] = []

  afterEach(() => {
    vi.clearAllMocks()
    for (const db of dbs.splice(0)) {
      try { db.close() } catch { continue }
    }
    for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  it('classifies tool actions and namespaced MCP tools accurately without falsely disabling handoff on reads', () => {
    expect(isSideEffectingTool('computer_apps', { action: 'list' })).toBe(false)
    expect(isSideEffectingTool('computer_apps', { action: 'launch', app: 'Safari' })).toBe(true)
    expect(isSideEffectingTool('computer_apps', { action: 'focus', app: 'Safari' })).toBe(true)
    expect(isSideEffectingTool('computer_apps', {})).toBe(true)

    expect(isSideEffectingTool('mcp__superone__bot_home_read', {})).toBe(false)
    expect(isSideEffectingTool('mcp__superone__bot_session_handoff', {})).toBe(false)
    expect(isSideEffectingTool('superone:bot_session_list', {})).toBe(false)
    expect(isSideEffectingTool('mcp__superone__bot_home_post', {})).toBe(true)
    expect(isSideEffectingTool('mcp__superone__session_collab_request', {})).toBe(true)
    expect(isSideEffectingTool('mcp__thirdparty__read_something', {})).toBe(true)
  })

  it('blocks stale-owner mutating calls and persistence failures BEFORE executing the handler, while allowing read -> handoff', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'superone-side-effect-'))
    temps.push(dir)
    const db = new Database(join(dir, 'se.db'))
    dbs.push(db)
    const bot: BotHomeHostContext = { botId: 'bot-se', projectPath: join(dir, 'bot-se'), environmentId: 'local' }
    const home = new BotHomeService({ db: () => db, resolveBot: (id) => (id === 'bot-se' ? bot : null) })

    const sent = home.sendHome({ botId: 'bot-se', clientMessageId: 'se-1', text: 'do work' }, desktopPrincipal)
    home.assignRequestSession(sent.request.requestId, { environmentId: 'local', sessionId: 'sess-a' })

    let forceDbError = false
    const unregisterA = registerActiveHomeSessionTurn({
      botId: 'bot-se',
      requestId: sent.request.requestId,
      environmentId: 'local',
      sessionId: 'sess-a',
      ownerGeneration: 1,
      assertAndRecordSideEffect: () => {
        if (forceDbError) throw new Error('SQLITE_BUSY: persistence failed')
        home.recordRequestSideEffect(sent.request.requestId, {
          environmentId: 'local',
          sessionId: 'sess-a',
          expectedGeneration: 1,
        })
      },
    })

    try {
      const readRes = await executeSuperoneMcpTool('sess-a', 'bot_home_read', {})
      expect(readRes.isError).toBeFalsy()
      expect(home.getRequest(sent.request.requestId)?.sideEffectRecorded).not.toBe(true)

      const listAppsRes = await executeSuperoneMcpTool('sess-a', 'computer_apps', { action: 'list' })
      expect(listAppsRes.isError).toBeFalsy()
      expect(computerSpy).toHaveBeenCalledTimes(1)
      expect(home.getRequest(sent.request.requestId)?.sideEffectRecorded).not.toBe(true)

      forceDbError = true
      const persistFailRes = await executeSuperoneMcpTool('sess-a', 'notify_user', { title: 'hi', body: 'msg' })
      expect(persistFailRes.isError).toBe(true)
      expect(builtInSpy).toHaveBeenCalledTimes(1)
      forceDbError = false

      const transferred = home.transferRequestOwnership({
        botId: 'bot-se',
        requestId: sent.request.requestId,
        fromSessionId: 'sess-a',
        toSessionRef: { environmentId: 'local', sessionId: 'sess-b' },
        reason: 'handoff allowed after read-only calls',
      })
      expect(transferred.request.assignedSessionRef?.sessionId).toBe('sess-b')

      builtInSpy.mockClear()
      const lateCallRes = await executeSuperoneMcpTool('sess-a', 'session_collab_request', { launches: [] })
      expect(lateCallRes.isError).toBe(true)
      expect(builtInSpy).not.toHaveBeenCalled()

      expect(() =>
        assertAndRecordActiveSessionToolEffect('sess-a', 'computer_apps', { action: 'launch', app: 'Mail' }),
      ).toThrow(/does not own request/)
    } finally {
      unregisterA()
    }
  })
})
