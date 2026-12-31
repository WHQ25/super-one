import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BotRow } from '../db/db-bots'
import { ensureBotHomeSchema, getBotSessionRole, saveBotSessionRole } from '../db/db-bot-home'
import type { SessionManager } from '../session/types'

const { getDbMock, getBotRowMock, getSessionRecordMock, getSessionProviderMock, harnessGetMock } = vi.hoisted(() => ({
  getDbMock: vi.fn(),
  getBotRowMock: vi.fn(),
  getSessionRecordMock: vi.fn(),
  getSessionProviderMock: vi.fn(),
  harnessGetMock: vi.fn(),
}))

vi.mock('../db/database', () => ({ getDb: getDbMock }))
vi.mock('../db/db-bots', () => ({
  getBotRow: getBotRowMock,
  markBotSession: vi.fn(),
  seedBotSessionLaunch: vi.fn(),
}))
vi.mock('../db/db-sessions', () => ({
  createSession: vi.fn(),
}))
vi.mock('../session/session-repo', () => ({
  getSessionRecord: getSessionRecordMock,
}))
vi.mock('../session/session-provider-repo', () => ({
  getSessionProvider: getSessionProviderMock,
}))
vi.mock('../session/harness-registry', () => ({
  harnessRegistry: { get: harnessGetMock },
}))

import { BOT_HOME_FORK_PREAMBLE, forkBotHomeSession } from './bot-home-fork'

describe('forkBotHomeSession', () => {
  let db: Database.Database
  let dir: string
  let homePath: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'superone-bot-fork-'))
    homePath = join(dir, 'home')
    mkdirSync(homePath, { recursive: true })
    db = new Database(join(dir, 'fork.db'))
    ensureBotHomeSchema(db)
    getDbMock.mockReturnValue(db)
    getBotRowMock.mockReturnValue({
      id: 'bot-1',
      name: 'ForkBot',
      homePath,
      spec: {
        version: 1,
        name: 'ForkBot',
        description: 'Fork test',
        runtime: { harnessId: 'claude', model: 'claude-sonnet-4-6' },
        computer: { kind: 'host' },
      },
    } as BotRow)
  })

  afterEach(() => {
    if (db.open) db.close()
    rmSync(dir, { recursive: true, force: true })
    vi.clearAllMocks()
  })

  it('creates a durable non-ephemeral Home fork with firstTurnPreamble and forkSourceSessionId without mutating source role', async () => {
    saveBotSessionRole(db, {
      sessionId: 'home-a',
      botId: 'bot-1',
      role: 'home',
      createdAt: '2026-01-01T00:00:00.000Z',
    })
    getSessionRecordMock.mockReturnValue({
      id: 'home-a',
      providerId: 'claude',
      providerSessionId: 'prov-a',
    })
    getSessionProviderMock.mockReturnValue({ id: 'claude', harnessId: 'claude' })
    const forkTranscript = vi.fn(async () => 'prov-forked-c')
    harnessGetMock.mockReturnValue({ id: 'claude', forkTranscript })

    const createdArgs: Array<Record<string, unknown>> = []
    const sessions = {
      getSession: (id: string) =>
        id === 'home-a'
          ? { id: 'home-a', cwd: homePath, snapshot: { providerId: 'claude', providerSessionId: 'prov-a' } }
          : undefined,
      createSession: (opts: Record<string, unknown>) => {
        createdArgs.push(opts)
        return { id: String(opts.id), projectPath: String(opts.projectPath) }
      },
      disposeSession: async () => {},
    } as unknown as Pick<SessionManager, 'getSession' | 'createSession' | 'disposeSession'>

    const result = await forkBotHomeSession({
      db,
      sessions,
      botId: 'bot-1',
      homePath,
      environmentId: 'local',
      sourceSessionId: 'home-a',
      runtime: { runtimeConfigId: 'default', runtimeRevision: 'r1', harnessId: 'claude', model: 'claude-sonnet-4-6' },
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(forkTranscript).toHaveBeenCalledTimes(1)
    expect(createdArgs).toHaveLength(1)
    expect(createdArgs[0]?.ephemeral).toBe(false)
    expect(createdArgs[0]?.providerSessionId).toBe('prov-forked-c')
    expect(createdArgs[0]?.firstTurnPreamble).toBe(BOT_HOME_FORK_PREAMBLE)

    const childRole = getBotSessionRole(db, result.sessionId)
    expect(childRole?.role).toBe('home')
    expect(childRole?.forkSourceSessionId).toBe('home-a')
    expect(getBotSessionRole(db, 'home-a')?.settledAt).toBeNull()
  })

  it('returns unsupported when the harness cannot fork transcripts', async () => {
    getSessionRecordMock.mockReturnValue({
      id: 'home-a',
      providerId: 'acp-grok',
      providerSessionId: 'prov-a',
    })
    getSessionProviderMock.mockReturnValue({ id: 'acp-grok', harnessId: 'acp' })
    harnessGetMock.mockReturnValue({ id: 'acp' })

    const sessions = {
      getSession: () => undefined,
      createSession: () => {
        throw new Error('should not create session')
      },
      disposeSession: async () => {},
    } as unknown as Pick<SessionManager, 'getSession' | 'createSession' | 'disposeSession'>

    const result = await forkBotHomeSession({
      db,
      sessions,
      botId: 'bot-1',
      homePath,
      environmentId: 'local',
      sourceSessionId: 'home-a',
      runtime: { runtimeConfigId: 'default', runtimeRevision: 'r1', harnessId: 'acp' },
    })

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.unsupported).toBe(true)
  })
})
