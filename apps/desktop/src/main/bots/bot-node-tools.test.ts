import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import type { BotSpec } from '@superone/shared/bot'
import { CONFIG_APPLY_FIELD } from '@superone/shared/agent-types'
import { CORE_TABLES_DDL, memorySqlite } from '../test-utils/memory-sqlite'

const { getDbMock } = vi.hoisted(() => ({ getDbMock: vi.fn() }))

vi.mock('../db/database', () => ({ getDb: getDbMock }))
vi.mock('../logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (plain: string) => Buffer.from(`enc:${Buffer.from(plain, 'utf8').toString('base64')}`, 'utf8'),
    decryptString: (buf: Buffer) => Buffer.from(buf.toString('utf8').slice(4), 'base64').toString('utf8'),
  },
}))

import { ensureBotsSchema, insertBotNodeSession, insertBotRow } from '../db/db-bots'
import { ensureBotSecretsSchema, getBotSecretValue } from './bot-secrets'
import { configureBotService, _resetBotServiceForTests } from './bot-service'
import { nodeBotToolsView, setBotNodePort, _resetNodeBotSessionsForTests, type BotNodePort } from './bot-node'
import { _resetBotSecretConfirmsForTests, resolveBotSecretConfirm } from '../mcp/bot-secret-confirm'
import { BOT_SECRET_FIELD, botSecretRequestFromNode } from '../mcp/bot-secret-tools'

const spec: BotSpec = {
  version: 1,
  name: 'RemoteBuilder',
  description: 'Runs on node',
  runtime: { harnessId: 'claude' },
  computer: { kind: 'remote', environmentId: 'env-node' },
}

let db: Database.Database
let tmpDir: string
let secretSyncs: Array<{ botId: string; secrets: Record<string, string> }>
let confirmCalls: Array<{ sessionId: string; interactionId?: string }>

beforeEach(() => {
  db = memorySqlite(CORE_TABLES_DDL)
  ensureBotsSchema(db)
  ensureBotSecretsSchema(db)
  getDbMock.mockReturnValue(db)
  tmpDir = mkdtempSync(join(tmpdir(), 'bot-node-tools-'))
  secretSyncs = []
  confirmCalls = []
  _resetBotSecretConfirmsForTests()
  _resetNodeBotSessionsForTests()
  _resetBotServiceForTests()
  configureBotService({
    superoneHome: () => tmpDir,
    isEnabled: () => true,
    defaultHarness: () => 'claude',
    getSession: () => null,
    disposeSession: async () => {},
  })
})

afterEach(() => {
  setBotNodePort(null)
  _resetBotSecretConfirmsForTests()
  _resetNodeBotSessionsForTests()
  _resetBotServiceForTests()
  rmSync(tmpDir, { recursive: true, force: true })
})

describe('bot-node tools and secret parity', () => {
  it('handles bot_request_secret from node via requestConfigConfirm and syncs secrets to node RAM', async () => {
    insertBotRow({ id: 'b-node', slug: 'b-node', name: 'RemoteBuilder', isMain: false, spec, homePath: join(tmpDir, 'bots', 'b-node') })
    insertBotNodeSession({
      sessionId: 'node-home-1',
      environmentId: 'env-node',
      botId: 'b-node',
      role: 'home',
      harnessId: 'claude',
      homePath: '/home/node/.superone/bots/b-node',
    })

    let resolveConfirmRpc: ((value: { action: string }) => void) | null = null
    const port: BotNodePort = {
      paired: async () => true,
      environment: async () => ({ connectionId: 'conn-1', label: 'Node', harnessIds: ['claude'] }),
      openHome: async () => ({ projectId: 'p-node', path: '/home/node/.superone/bots/b-node' }),
      writeFile: async () => {},
      createSession: async () => ({ sessionId: 'node-home-1' }),
      projectKey: (c, path) => `remote:${c}:${path}`,
      callAutomation: (async () => ({})) as BotNodePort['callAutomation'],
      sessionState: async () => null,
      sendHostTurn: async () => {},
      watchSession: async () => () => {},
      interrupt: async () => {},
      forkHidden: async () => null,
      removeSession: async () => {},
      listDir: async () => [],
      readFile: async () => '',
      appendLearnedNotice: async () => {},
      setBotPaused: async () => ({ stoppedWorkSessions: 0 }),
      syncBotSecrets: async (_c, botId, secrets) => {
        secretSyncs.push({ botId, secrets })
      },
      requestConfigConfirm: async (_c, input) => {
        confirmCalls.push({ sessionId: input.sessionId, interactionId: input.interactionId })
        return new Promise<{ action: string }>((resolve) => {
          resolveConfirmRpc = resolve
        })
      },
      botTools: async () => ({
        support: 'any-cwd',
        servers: [{ name: 'github', type: 'stdio', disabled: false, status: 'connected' }],
        skills: ['triage'],
        apps: [],
        cliTools: ['gh-cli'],
      }),
    }
    setBotNodePort(port)

    const pending = botSecretRequestFromNode({
      environmentId: 'env-node',
      connectionId: 'conn-1',
      sessionId: 'node-home-1',
      args: { name: 'github_token', label: 'GitHub Token' },
    })

    await vi.waitFor(() => expect(confirmCalls).toHaveLength(1))
    const interactionId = confirmCalls[0]!.interactionId!
    resolveBotSecretConfirm(interactionId, 'accept', {
      [CONFIG_APPLY_FIELD]: JSON.stringify({ [BOT_SECRET_FIELD]: 'ghp_remote_secret' }),
    })
    resolveConfirmRpc?.({ action: 'accept' })

    const res = await pending
    expect(res.isError).toBeUndefined()
    expect(res.content[0]!.text).not.toContain('ghp_remote_secret')
    expect(JSON.parse(res.content[0]!.text)).toMatchObject({
      status: 'saved',
      name: 'github_token',
      ref: '${superone:secret:github_token}',
    })
    expect(getBotSecretValue('b-node', 'github_token')).toBe('ghp_remote_secret')
    expect(secretSyncs).toEqual([{ botId: 'b-node', secrets: { github_token: 'ghp_remote_secret' } }])

    const row = (await import('../db/db-bots')).getBotRow('b-node')!
    const view = await nodeBotToolsView(row)
    expect(view.cliTools).toEqual(['gh-cli'])
    expect(view.secrets).toEqual([expect.objectContaining({ name: 'github_token', label: 'GitHub Token' })])
  })
})
