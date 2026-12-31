import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { botHomeIdFor } from '@superone/shared/bot-home'
import { runDatabaseMigrations } from '../db/database-migrations'
import { saveBotSessionRole } from '../db/db-bot-home'
import type { BotRow } from '../db/db-bots'
import type { SessionManager } from '../session/types'
import { type BotService } from './bot-service'
import { hostTest, initBotRuntimeHost } from './bot-runtime-host.test-fixtures'

export function setupHost(options?: {
  botId?: string
  reviewEnabled?: boolean
  decisionChoose?: (input: { prompt: string; choices: string[]; context?: string }) => { choice: string | null; unresolved: boolean }
}) {
  const dir = mkdtempSync(join(tmpdir(), 'superone-m4-events-'))
  hostTest.temps.push(dir)
  const botId = options?.botId ?? 'bot-m4'
  const homePath = join(dir, 'home')
  mkdirSync(homePath, { recursive: true })
  hostTest.db = new Database(join(dir, 'm4.db'))
  runDatabaseMigrations(hostTest.db)

  hostTest.row = {
    id: botId,
    slug: botId,
    name: 'M4Bot',
    spec: {
      version: 1,
      name: 'M4Bot',
      description: 'M4 test bot',
      runtime: { harnessId: 'claude', model: 'claude-sonnet-4-6' },
      computer: { kind: 'host' },
    },
    homePath,
    reviewEnabled: options?.reviewEnabled ?? false,
    pausedAt: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  } as BotRow

  const liveSessions = new Map<string, Record<string, unknown>>()
  const sessionListeners = new Set<(sid: string, ev: Record<string, unknown>, replay: boolean) => void>()
  const resumeCalls: string[] = []
  let seq = 0

  const makeSession = (id: string, messages: Array<Record<string, unknown>> = []) => {
    const s = {
      id,
      projectPath: homePath,
      snapshot: { contextTokens: 420, messages },
      lease: { assertMutation: () => {} },
      activityStatus: () => 'idle',
      getPendingInteractions: () => [],
      interrupt: async () => {},
      send: async () => {
        for (const fn of sessionListeners) {
          fn(id, { type: 'message_usage', inputTokens: 120, outputTokens: 45, cacheReadTokens: 80, costUsd: 0.001 }, false)
        }
      },
    }
    liveSessions.set(id, s)
    return s
  }

  const fakeSessions = {
    getSession: (id: string) => liveSessions.get(id),
    resumeSession: async (id: string) => {
      resumeCalls.push(id)
      return liveSessions.get(id) ?? makeSession(id)
    },
    createSession: (opts: Record<string, unknown>) => makeSession(String(opts.id ?? `sess-${++seq}`)),
    disposeSession: async () => {},
    onAny: (cb: (sid: string, ev: Record<string, unknown>, replay: boolean) => void) => {
      sessionListeners.add(cb)
      return () => sessionListeners.delete(cb)
    },
  } as unknown as SessionManager

  let lifecycleListener: Record<string, ((arg: unknown) => void) | undefined> | null = null
  const knownSessions = new Map<string, { role: 'home' | 'work' | 'review'; botId?: string; review?: true }>()
  const unownedLiveSessions = new Set<string>()

  const fakeBots = {
    isEnabled: () => true,
    canRun: () => !hostTest.row?.pausedAt,
    harnessDisabled: () => false,
    get: (id: string) => (id === botId ? { id, homeSessionId: 'sess-home-1' } : null),
    ensureHomeThread: () => {
      const sid = 'sess-home-1'
      knownSessions.set(sid, { role: 'home' })
      makeSession(sid)
      return { botId, homeId: botHomeIdFor(botId), sessionId: sid, projectPath: homePath }
    },
    createHomeSession: () => {
      const sid = `sess-home-${++seq}`
      knownSessions.set(sid, { role: 'home' })
      makeSession(sid)
      saveBotSessionRole(hostTest.db, {
        sessionId: sid,
        botId,
        role: 'home',
        harnessId: 'claude',
        accessScope: 'local',
        createdAt: new Date().toISOString(),
      })
      lifecycleListener?.onSessionCreated?.({
        bot: hostTest.row,
        sessionId: sid,
        role: 'home',
        reason: seq === 1 ? 'initial' : 'new',
      })
      return { botId, homeId: botHomeIdFor(botId), sessionId: sid, projectPath: homePath }
    },
    sessionBot: (id: string) => {
      if (unownedLiveSessions.has(id)) return null
      const info = knownSessions.get(id)
      if (info) {
        return {
          bot: info.botId && info.botId !== botId ? { ...hostTest.row, id: info.botId } : hostTest.row,
          role: info.role,
          ...(info.review ? { review: true as const } : {}),
        }
      }
      if (liveSessions.has(id)) return { bot: hostTest.row, role: 'home' }
      return null
    },
    setLifecycleListener: (listener: Record<string, ((arg: unknown) => void) | undefined> | null) => {
      lifecycleListener = listener
    },
    superoneHome: () => dir,
  } as unknown as BotService

  const host = initBotRuntimeHost({
    bots: fakeBots,
    sessions: fakeSessions,
    sendIpc: () => {},
  })
  hostTest.disposers.push(() => host.dispose())

  return {
    dir,
    botId,
    homePath,
    host,
    fakeBots,
    fakeSessions,
    liveSessions,
    knownSessions,
    unownedLiveSessions,
    sessionListeners,
    resumeCalls,
    makeSession,
    emitSessionEvent: (sid: string, ev: Record<string, unknown>) => {
      for (const fn of sessionListeners) fn(sid, ev, false)
    },
    getLifecycleListener: () => lifecycleListener,
  }
}
