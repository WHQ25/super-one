import type Database from 'better-sqlite3'
import { afterEach, vi } from 'vitest'
import { removeBehaviorTreeForce } from '@superone/runtime/bot'
import type { BotHomePrincipal } from '@superone/shared/bot-home'
import type { BotRow } from '../db/db-bots'

export const hostTest = {
  db: undefined as unknown as Database.Database,
  row: null as BotRow | null,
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
    getDeletedBotRow: () => null,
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
})
