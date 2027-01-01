import './bot-script-inline.test-fixtures'
import type Database from 'better-sqlite3'
import { CollaborationStore } from '@superone/runtime/collaboration'
import { afterEach, vi } from 'vitest'
import { removeBehaviorTreeForce } from '@superone/runtime/bot'
import type { BotHomePrincipal } from '@superone/shared/bot-home'
import type { BotRow, DeletedBotRow } from '../db/db-bots'

export const hostTest = {
  db: undefined as unknown as Database.Database,
  row: null as BotRow | null,
  deletedRow: null as DeletedBotRow | null,
  temps: [] as string[],
  disposers: [] as Array<() => void>,
}

const mockRemoteGateway: unknown = null

vi.mock('../db/database', () => ({
  getDb: () => hostTest.db,
}))

vi.mock('../db/db-bots', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../db/db-bots')>()
  return {
    ...actual,
    getBotRow: (id: string) => (hostTest.row && hostTest.row.id === id ? hostTest.row : null),
    getDeletedBotRow: (id: string) => (hostTest.deletedRow && hostTest.deletedRow.id === id ? hostTest.deletedRow : null),
  }
})

vi.mock('../environment/environment-host', () => ({
  getEnvironmentHost: () => ({
    getGateway: () => mockRemoteGateway,
    interruptSession: vi.fn(async () => {}),
    sendSessionMessage: vi.fn(async () => {}),
  }),
}))

vi.mock('../harness/service', () => ({
  getHarnessManager: () => ({
    get: () => ({ enabled: true }),
  }),
}))

vi.mock('../mcp/superone-mcp-tool-surface', () => ({
  executeSuperoneMcpTool: vi.fn(async () => ({ content: [{ type: 'text', text: 'ok' }] })),
}))

vi.mock('../browser/browser-automation-bridge', () => ({
  pinnedDesktopLayoutCall: vi.fn(async () => ({ status: 'applied' })),
}))

export const { initBotRuntimeHost } = await import('./bot-runtime-host')

export const desktopPrincipal: BotHomePrincipal = {
  principalId: 'desktop:win-1',
  kind: 'desktop_window',
  windowId: 'win-1',
  connectionId: 'win-1',
}

afterEach(() => {
  for (const dispose of hostTest.disposers.splice(0)) dispose()
  if (hostTest.db?.open) hostTest.db.close()
  for (const dir of hostTest.temps.splice(0)) removeBehaviorTreeForce(dir)
  hostTest.row = null
  hostTest.deletedRow = null
})

export function attachWorker(botId: string, child: string, parent: string): void {
  const db = hostTest.db
  const now = new Date().toISOString()
  db.prepare('INSERT OR IGNORE INTO projects (id, path, name, added_at) VALUES (?, ?, ?, ?)').run(
    botId, hostTest.row!.homePath, botId, now,
  )
  for (const [session, role] of [[parent, 'home'], [child, 'work']]) {
    db.prepare(`INSERT OR IGNORE INTO sessions (id, project_id, title, provider, bot_id, bot_role, created_at)
                VALUES (?, ?, ?, 'claude', ?, ?, ?)`).run(session, botId, session, botId, role, now)
  }
  db.prepare("UPDATE sessions SET bot_control = 'bot' WHERE id = ?").run(child)
  const store = new CollaborationStore(db)
  const grant = store.createGrant({
    kind: 'spawn', parentSessionId: parent, childSessionId: child, agentId: 'claude', config: { launchId: child },
  })
  store.markStarted(grant)
}
