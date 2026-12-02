import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { CORE_TABLES_DDL, memorySqlite } from '../test-utils/memory-sqlite'

const { getDbMock } = vi.hoisted(() => ({ getDbMock: vi.fn() }))

vi.mock('../logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('../superone-home', () => ({ projectSuperoneHome: (root: string) => join(root, '.superone') }))
vi.mock('../db/database', () => ({ getDb: getDbMock }))
vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (plain: string) => Buffer.from(`enc:${Buffer.from(plain, 'utf8').toString('base64')}`, 'utf8'),
    decryptString: (buf: Buffer) => Buffer.from(buf.toString('utf8').slice(4), 'base64').toString('utf8'),
  },
}))

import { ensureBotSecretsSchema, listBotSecretMeta, setBotSecret } from './bot-secrets'
import {
  buildBotToolsView,
  deleteBotSecretLocal,
  reloadBotToolsLocal,
  removeBotToolLocal,
  toggleBotMcpServerLocal,
} from './bot-tools-manage'
import { BotToolsReloader } from './bot-tools-reload'

let db: Database.Database
let home: string

beforeEach(() => {
  db = memorySqlite(CORE_TABLES_DDL)
  ensureBotSecretsSchema(db)
  getDbMock.mockReturnValue(db)
  home = mkdtempSync(join(tmpdir(), 'bot-tools-manage-'))
  mkdirSync(join(home, '.agents', 'skills', 'triage'), { recursive: true })
  writeFileSync(join(home, '.agents', 'skills', 'triage', 'SKILL.md'), '# triage')
  mkdirSync(join(home, '.superone', 'apps', 'dash'), { recursive: true })
  writeFileSync(join(home, '.superone', 'apps', 'dash', 'manifest.json'), '{}')
  mkdirSync(join(home, '.tools', 'bin'), { recursive: true })
  writeFileSync(join(home, '.tools', 'bin', 'ci-tool'), '#!/bin/sh\necho ok\n')
  writeFileSync(
    join(home, '.mcp.json'),
    JSON.stringify({
      mcpServers: {
        github: { command: 'gh-mcp', env: { TOKEN: '${superone:secret:gh_token}' } },
        sentry: { type: 'http', url: 'https://sentry.io/mcp' },
      },
    }),
    'utf8',
  )
})

afterEach(() => {
  BotToolsReloader.setInstance(null)
  rmSync(home, { recursive: true, force: true })
})

describe('bot-tools-manage', () => {
  it('assembles tools view with cli tools, secret metadata without values, and missing secret diagnostics', async () => {
    setBotSecret('b1', 'other_key', 'Other', 'secret-value-never-exposed')
    const view = await buildBotToolsView('b1', home, 'claude')
    expect(view.cliTools).toEqual(['ci-tool'])
    expect(view.skills).toEqual(['triage'])
    expect(view.apps).toEqual(['dash'])
    expect(view.secrets).toEqual([
      expect.objectContaining({ name: 'other_key', label: 'Other' }),
    ])
    expect(JSON.stringify(view)).not.toContain('secret-value-never-exposed')
    expect(view.servers.find((s) => s.name === 'github')).toMatchObject({
      status: 'missing-secret',
      missingSecrets: ['gh_token'],
    })
  })

  it('toggles, removes tools safely, deletes secrets, and triggers reloader', async () => {
    const reloadBot = vi.fn(async () => ({ reloadedSessions: 1 }))
    const probeBotServers = vi.fn(async () => [
      { name: 'github', status: 'connected' as const, tools: ['search_code'] },
      { name: 'sentry', status: 'disabled' as const },
    ])
    BotToolsReloader.setInstance({ reloadBot, probeBotServers } as unknown as BotToolsReloader)

    setBotSecret('b1', 'gh_token', 'GitHub', 'ghp_123')
    await reloadBotToolsLocal('b1', home, 'claude')
    expect(reloadBot).toHaveBeenCalledWith('b1')

    const toggled = await toggleBotMcpServerLocal('b1', home, 'claude', 'sentry', true)
    expect(toggled.servers.find((s) => s.name === 'sentry')?.disabled).toBe(true)

    const afterSkill = await removeBotToolLocal('b1', home, 'claude', 'skill', 'triage')
    expect(afterSkill.skills).toEqual([])

    const afterApp = await removeBotToolLocal('b1', home, 'claude', 'miniapp', 'dash')
    expect(afterApp.apps).toEqual([])

    const afterCli = await removeBotToolLocal('b1', home, 'claude', 'cli', 'ci-tool')
    expect(afterCli.cliTools).toEqual([])

    const afterMcp = await removeBotToolLocal('b1', home, 'claude', 'mcp', 'sentry')
    expect(afterMcp.servers.map((s) => s.name)).toEqual(['github'])

    const afterSecret = await deleteBotSecretLocal('b1', home, 'claude', 'gh_token')
    expect(afterSecret.secrets).toEqual([])
    expect(listBotSecretMeta('b1')).toEqual([])

    await expect(removeBotToolLocal('b1', home, 'claude', 'skill', '../escape')).rejects.toThrow('Invalid tool name')
    await expect(removeBotToolLocal('b1', home, 'claude', 'cli', '.hidden')).rejects.toThrow('Invalid tool name')
  })
})
