import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

const sessionBotMock = vi.fn()
vi.mock('../bots/bot-service', () => ({
  BOTS_DISABLED_MESSAGE: 'Bots disabled',
  getBotService: () => ({
    isEnabled: () => true,
    sessionBot: sessionBotMock,
  }),
}))

import { BotToolsReloader } from '../bots/bot-tools-reload'
import { botToolsReloadHandler } from './bot-tool-reload-handler'
import type { BuiltInSuperoneToolDeps } from './superone-mcp-builtins'

let home: string

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'bot-reload-handler-'))
  sessionBotMock.mockReset()
})

afterEach(() => {
  BotToolsReloader.setInstance(null)
  rmSync(home, { recursive: true, force: true })
})

function makeDeps(sessionId = 'home-1'): BuiltInSuperoneToolDeps {
  return {
    sessionId,
    sessionHost: { getSession: () => null },
    notifyDevAppReady: vi.fn(),
    applyAppSettings: vi.fn(),
  } as unknown as BuiltInSuperoneToolDeps
}

describe('botToolsReloadHandler', () => {
  it('blocks work and review sessions', async () => {
    sessionBotMock.mockReturnValue({ bot: { id: 'b1', homePath: home, spec: { runtime: { harnessId: 'claude' } } }, role: 'work' })
    const res = await botToolsReloadHandler({}, makeDeps('work-1'))
    expect(res.isError).toBe(true)
    expect(JSON.parse(res.content[0]!.text).message).toContain('own sessions')
  })

  it('rejects oversized continueWith and delegates valid calls to BotToolsReloader', async () => {
    sessionBotMock.mockReturnValue({ bot: { id: 'b1', homePath: home, spec: { runtime: { harnessId: 'claude' } } }, role: 'home' })
    const bad = await botToolsReloadHandler({ continueWith: 'x'.repeat(1001) }, makeDeps())
    expect(bad.isError).toBe(true)

    const reloadForSession = vi.fn(async () => ({
      ok: true,
      status: 'reloaded',
      mode: 'instant',
      added: [],
      removed: [],
      servers: [],
      skills: [],
      apps: [],
      cliTools: [],
    }))
    BotToolsReloader.setInstance({ reloadForSession } as unknown as BotToolsReloader)

    const ok = await botToolsReloadHandler({ scope: 'miniapp', continueWith: 'continue' }, makeDeps())
    expect(ok.isError).toBeUndefined()
    expect(reloadForSession).toHaveBeenCalledWith('home-1', { scope: 'miniapp', continueWith: 'continue', midTurn: true })
  })
})
