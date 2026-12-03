import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import type { AgentEvent, ChatMessage, RealtimeTimelineSegment } from '@superone/shared/agent-types'
import { COLLABORATION_TABLES_DDL, CORE_TABLES_DDL, memorySqlite } from '../test-utils/memory-sqlite'

const { getDbMock } = vi.hoisted(() => ({ getDbMock: vi.fn() }))
vi.mock('../db/database', () => ({ getDb: getDbMock }))
vi.mock('../logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('../usage-stats-service', () => ({ activityHarnessKind: vi.fn(), recordSessionStarted: vi.fn(), recordMessageCounts: vi.fn() }))

import { ensureBotsSchema, homeThreadUnread } from '../db/db-bots'
import { CollaborationStore } from '@superone/runtime/collaboration'
import { BotService } from './bot-service'
import { takeDigestContext } from './bot-results'
import { BotVoiceCoordinator } from './bot-voice'

interface FakeSession {
  id: string
  projectPath: string
  snapshot: { messages: ChatMessage[] }
  streaming: boolean
  isStreaming: () => boolean
  getPendingInteractions: () => unknown[]
  upsertTranscriptMessage: (message: ChatMessage) => void
}

let db: Database.Database
let home: string
let nowMs: number
let liveSessions: Map<string, FakeSession>
let createdInputs: Array<Record<string, unknown>>
let timelines: Map<string, RealtimeTimelineSegment[]>
let anyListeners: Set<(sessionId: string, event: AgentEvent, replay: boolean) => void>
let harnessDisabled: boolean

function makeMessage(id: string, role: 'user' | 'assistant', text: string, withToolUse = false): ChatMessage {
  return {
    id,
    role,
    status: 'complete',
    providerId: 'claude',
    createdAt: '2026-01-01T00:00:00Z',
    content: [
      ...(withToolUse
        ? [
            { type: 'tool_use' as const, id: 't1', name: 'read_file', input: {} },
            { type: 'tool_use' as const, id: 't2', name: 'bash', input: {} },
          ]
        : []),
      { type: 'text' as const, text },
    ],
  }
}

beforeEach(() => {
  db = memorySqlite(`${CORE_TABLES_DDL}\n${COLLABORATION_TABLES_DDL}`)
  ensureBotsSchema(db)
  getDbMock.mockReturnValue(db)
  home = mkdtempSync(join(tmpdir(), 'bot-voice-'))
  nowMs = Date.parse('2026-02-01T10:00:00.000Z')
  liveSessions = new Map()
  createdInputs = []
  timelines = new Map()
  anyListeners = new Set()
  harnessDisabled = false
})

afterEach(() => {
  rmSync(home, { recursive: true, force: true })
})

function setupHarness(opts: { review?: ReturnType<typeof vi.fn> } = {}) {
  const bots = new BotService({
    superoneHome: () => home,
    isEnabled: () => true,
    isHarnessDisabled: () => harnessDisabled,
    defaultHarness: () => 'claude',
    getSession: (id) => liveSessions.get(id) ?? null,
    disposeSession: async () => {},
  })
  const sessions = {
    getSession: (id: string) => (liveSessions.get(id) as never) ?? null,
    createSession: vi.fn((input: { id?: string; projectPath: string; firstTurnPreamble?: string }) => {
      createdInputs.push(input as Record<string, unknown>)
      const id = input.id!
      const session: FakeSession = {
        id,
        projectPath: input.projectPath,
        snapshot: { messages: [] },
        streaming: false,
        isStreaming: () => session.streaming,
        getPendingInteractions: () => [],
        upsertTranscriptMessage: (msg) => {
          const idx = session.snapshot.messages.findIndex((m) => m.id === msg.id)
          session.snapshot.messages = idx >= 0
            ? session.snapshot.messages.map((m, i) => (i === idx ? msg : m))
            : [...session.snapshot.messages, msg]
        },
      }
      liveSessions.set(id, session)
      return session as never
    }),
    resumeSession: vi.fn((id: string) => {
      const existing = liveSessions.get(id)
      if (existing) return existing as never
      const session: FakeSession = {
        id,
        projectPath: home,
        snapshot: { messages: [] },
        streaming: false,
        isStreaming: () => session.streaming,
        getPendingInteractions: () => [],
        upsertTranscriptMessage: (msg) => {
          const idx = session.snapshot.messages.findIndex((m) => m.id === msg.id)
          session.snapshot.messages = idx >= 0
            ? session.snapshot.messages.map((m, i) => (i === idx ? msg : m))
            : [...session.snapshot.messages, msg]
        },
      }
      liveSessions.set(id, session)
      return session as never
    }),
    onAny: (listener: (sessionId: string, event: AgentEvent, replay: boolean) => void) => {
      anyListeners.add(listener)
      return () => { anyListeners.delete(listener) }
    },
  }
  const reviewer = opts.review ? { review: opts.review } as never : null
  const applyTimelineEvent = vi.fn((sessionId: string, event: AgentEvent) => {
    if (!timelines.has(sessionId)) timelines.set(sessionId, [])
    if (event.type === 'realtime_transcript_item' && event.phase === 'completed' && event.role && event.text) {
      timelines.get(sessionId)!.push({
        id: `seg-${event.itemId}`,
        sourceItemId: event.itemId,
        realtimeSessionId: event.realtimeSessionId ?? 'voice',
        role: event.role,
        text: event.text,
      })
    }
  })
  const coordinator = new BotVoiceCoordinator({
    sessions,
    bots,
    reviewer,
    loadTimeline: (sessionId) => {
      const segments = timelines.get(sessionId)
      return segments ? { segments, threadMessages: [], activeRealtimeSessionId: null, hasTimeline: true } : null
    },
    applyTimelineEvent,
    now: () => nowMs,
  })
  return { bots, sessions, coordinator, applyTimelineEvent }
}

describe('BotVoiceCoordinator', () => {
  it('creates an isolated voice session with Home Thread context and rejects invalid bot states', async () => {
    const { bots, coordinator } = setupHarness()
    const bot = bots.create({
      spec: { version: 1, name: 'Ops', description: 'Ops', runtime: { harnessId: 'claude', model: 'opus' }, computer: { kind: 'host' } },
      skipGreeting: true,
    })
    const homeThread = bots.ensureHomeThread(bot.id)
    const homeSession = liveSessions.get(homeThread.sessionId) ?? {
      id: homeThread.sessionId,
      projectPath: homeThread.projectPath,
      snapshot: { messages: [] as ChatMessage[] },
      streaming: false,
      isStreaming: () => false,
      getPendingInteractions: () => [],
      upsertTranscriptMessage: () => {},
    }
    homeSession.snapshot.messages = [
      makeMessage('u1', 'user', 'Check the staging branch'),
      makeMessage('a1', 'assistant', 'Staging is clean.'),
    ]
    liveSessions.set(homeThread.sessionId, homeSession)

    const ref = coordinator.startVoiceSession(bot.id)
    expect(ref.botId).toBe(bot.id)
    expect(ref.homeSessionId).toBe(homeThread.sessionId)
    expect(ref.sessionId).not.toBe(homeThread.sessionId)
    expect(db.prepare('SELECT bot_id, bot_role FROM sessions WHERE id = ?').get(ref.sessionId)).toEqual({
      bot_id: bot.id,
      bot_role: 'voice',
    })
    expect(createdInputs[0]?.firstTurnPreamble).toContain('Check the staging branch')
    expect(createdInputs[0]?.firstTurnPreamble).toContain('Staging is clean.')

    await bots.setPaused(bot.id, true)
    expect(() => coordinator.startVoiceSession(bot.id)).toThrow(/paused/i)
    await bots.setPaused(bot.id, false)

    harnessDisabled = true
    expect(() => coordinator.startVoiceSession(bot.id)).toThrow(/disabled/i)
    harnessDisabled = false

    const remoteBot = bots.create({
      spec: {
        version: 1,
        name: 'RemoteOps',
        description: 'Remote',
        runtime: { harnessId: 'claude' },
        computer: { kind: 'remote', environmentId: 'env-1' },
      },
      skipGreeting: true,
    })
    expect(() => coordinator.startVoiceSession(remoteBot.id)).toThrow(/another computer/i)
  })

  it('posts an active card on start, updates it on end without unread, writes a digest, and moves work sessions', async () => {
    const reviewMock = vi.fn(async () => null)
    const { bots, coordinator, applyTimelineEvent } = setupHarness({ review: reviewMock })
    const bot = bots.create({
      spec: { version: 1, name: 'Ops', description: 'Ops', runtime: { harnessId: 'claude' }, computer: { kind: 'host' } },
      skipGreeting: true,
    })
    const ref = coordinator.startVoiceSession(bot.id)
    coordinator.handleCallStarted(ref.sessionId)

    expect(applyTimelineEvent).toHaveBeenCalledWith(ref.sessionId, {
      type: 'realtime_started',
      realtimeSessionId: 'voice',
      version: 'bot-voice',
    })
    const homeSession = liveSessions.get(ref.homeSessionId)!
    expect(homeSession.snapshot.messages).toHaveLength(1)
    expect(homeSession.snapshot.messages[0]).toMatchObject({
      id: `bot_voice_${ref.sessionId}`,
      providerId: 'system',
      metadata: {
        botNotice: {
          kind: 'voice',
          botId: bot.id,
          voiceSessionId: ref.sessionId,
          status: 'active',
          startedAt: '2026-02-01T10:00:00.000Z',
        },
      },
    })

    timelines.set(ref.sessionId, [
      { id: 's1', sourceItemId: 'i1', realtimeSessionId: 'voice', role: 'user', text: 'Run deploy check' },
      { id: 's2', sourceItemId: 'i2', realtimeSessionId: 'voice', role: 'assistant', text: 'Deploy check passed.' },
    ])
    const voiceSession = liveSessions.get(ref.sessionId)!
    voiceSession.snapshot.messages = [
      makeMessage('vu1', 'user', 'Run deploy check'),
      makeMessage('va1', 'assistant', '<spoken>Done.</spoken> Deploy check passed with 0 errors.', true),
    ]

    const collab = new CollaborationStore(db)
    db.prepare('INSERT INTO sessions (id, project_id, created_at, bot_id, bot_role) VALUES (?, ?, ?, ?, ?)')
      .run('work-1', bot.homeProjectId, '2026-02-01T10:00:05.000Z', bot.id, 'work')
    collab.createGrant({
      kind: 'spawn',
      parentSessionId: ref.sessionId,
      childSessionId: 'work-1',
      agentId: 'claude-base',
      config: { launchId: 'launch-1' },
    })

    nowMs += 75_000
    coordinator.handleCallEnded(ref.sessionId)
    await vi.waitFor(() => {
      expect(homeSession.snapshot.messages[0]?.metadata?.botNotice).toMatchObject({
        kind: 'voice',
        status: 'completed',
        durationMs: 75_000,
        turns: 1,
        summary: 'Deploy check passed with 0 errors.',
      })
    })

    expect(homeSession.snapshot.messages).toHaveLength(1)
    expect(homeThreadUnread().get(bot.id)?.unread ?? 0).toBe(0)
    const digest = takeDigestContext(bot.id)
    expect(digest).toContain('Results of your background runs and voice calls')
    expect(digest).toContain('Duration 01:15')
    expect(digest).toContain('Deploy check passed with 0 errors.')
    expect(takeDigestContext(bot.id)).toBeUndefined()
    expect(collab.spawnGrantForChild('work-1')?.parent_session_id).toBe(ref.homeSessionId)
    expect(reviewMock).toHaveBeenCalledWith(expect.objectContaining({ id: bot.id }), ref.sessionId, 'run')
  })

  it('does not continue session when no work grants exist and waits for streaming turn on hangup', async () => {
    const { bots, coordinator } = setupHarness()
    const bot = bots.create({
      spec: { version: 1, name: 'Ops', description: 'Ops', runtime: { harnessId: 'claude' }, computer: { kind: 'host' } },
      skipGreeting: true,
    })
    const ref = coordinator.startVoiceSession(bot.id)
    coordinator.handleCallStarted(ref.sessionId)

    const voiceSession = liveSessions.get(ref.sessionId)!
    voiceSession.streaming = true
    timelines.set(ref.sessionId, [
      { id: 's1', sourceItemId: 'i1', realtimeSessionId: 'voice', role: 'user', text: 'Check logs' },
    ])

    nowMs += 10_000
    coordinator.handleCallEnded(ref.sessionId)
    const homeSession = liveSessions.get(ref.homeSessionId)!
    expect(homeSession.snapshot.messages[0]?.metadata?.botNotice).toMatchObject({
      kind: 'voice',
      status: 'completed',
      summary: 'User: Check logs',
    })

    voiceSession.streaming = false
    voiceSession.snapshot.messages = [
      makeMessage('vu1', 'user', 'Check logs'),
      makeMessage('va1', 'assistant', 'Logs show no failures.'),
    ]
    for (const listener of anyListeners) {
      listener(ref.sessionId, { type: 'status_change', status: 'idle' }, false)
    }

    await vi.waitFor(() => {
      expect(homeSession.snapshot.messages[0]?.metadata?.botNotice).toMatchObject({
        kind: 'voice',
        status: 'completed',
        summary: 'Logs show no failures.',
      })
    })
    const collab = new CollaborationStore(db)
    expect(collab.successorOf(ref.sessionId)).toBeNull()
  })
})
