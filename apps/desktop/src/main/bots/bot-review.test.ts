import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentEvent, ChatMessage } from '@superone/shared/agent-types'

const { startSideChat, closeSideChat } = vi.hoisted(() => ({ startSideChat: vi.fn(), closeSideChat: vi.fn(async () => true) }))
vi.mock('../session/side-chat', () => ({ startSideChat, closeSideChat }))
vi.mock('../logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

import { BotReviewer, diffBotFiles, snapshotBotFiles, type BotReviewBaselines } from './bot-review'
import type { BotRow } from '../db/db-bots'

let home: string
let botHome: string

const note = (path: string, text: string) => {
  const file = join(botHome, 'memory', path)
  mkdirSync(join(file, '..'), { recursive: true })
  writeFileSync(file, text, 'utf8')
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'bot-review-'))
  botHome = join(home, 'bots', 'b1')
  mkdirSync(join(botHome, 'memory'), { recursive: true })
  mkdirSync(join(home, 'bots', 'shared'), { recursive: true })
  startSideChat.mockReset()
  closeSideChat.mockClear()
})
afterEach(() => { rmSync(home, { recursive: true, force: true }) })

describe('diffBotFiles', () => {
  it('reports added, updated, deprecated and removed notes, USER.md, and MACHINE.md, never index.md', () => {
    const user = join(home, 'bots/shared/USER.md')
    const machineDir = join(home, 'bots/machines/host')
    const machine = join(machineDir, 'MACHINE.md')
    mkdirSync(machineDir, { recursive: true })
    writeFileSync(user, '- Prefer short replies.\n')
    writeFileSync(machine, '- Harnesses: claude\n')
    note('a.md', '---\ntype: Note\ndescription: A\n---\n')
    note('b.md', '---\ntype: Note\ndescription: B\n---\n')
    note('c.md', 'c')
    const before = snapshotBotFiles(botHome, user, machine)
    note('a.md', '---\ntype: Note\ndescription: A2\n---\n')
    note('b.md', '---\ntype: Note\ndescription: B\nstatus: deprecated\n---\n')
    rmSync(join(botHome, 'memory/c.md'))
    note('browser/github.com/login.md', 'x')
    note('index.md', 'rebuilt')
    writeFileSync(user, '- Prefer short replies.\n- Always answer in English.\n')
    writeFileSync(machine, '- Harnesses: claude, codex\n')
    expect(diffBotFiles(before, snapshotBotFiles(botHome, user, machine))).toEqual([
      { path: 'a.md', change: 'updated' },
      { path: 'b.md', change: 'deprecated' },
      { path: 'browser/github.com/login.md', change: 'added' },
      { path: 'c.md', change: 'removed' },
      { path: 'MACHINE.md', change: 'updated' },
      { path: 'USER.md', change: 'updated' },
    ])
  })
})

describe('BotReviewer', () => {
  const bot = { id: 'b1', isMain: false, homePath: '', reviewEnabled: true, pausedAt: null } as unknown as BotRow
  const user = (text: string): ChatMessage => ({ id: text, role: 'user', status: 'complete', content: [{ type: 'text', text }], createdAt: '', providerId: 'claude' })

  function harness(opts: { streaming?: boolean; reviewEnabled?: boolean; baselines?: BotReviewBaselines } = {}) {
    bot.homePath = botHome
    ;(bot as { reviewEnabled: boolean }).reviewEnabled = opts.reviewEnabled ?? true
    const listeners = new Set<(id: string, event: AgentEvent, replay: boolean) => void>()
    const appended: ChatMessage[] = []
    let messages: ChatMessage[] = []
    const thread = {
      snapshot: { get messages() { return messages } },
      isStreaming: () => opts.streaming === true,
      getPendingInteractions: () => [],
      appendTranscriptMessage: (message: ChatMessage) => { appended.push(message) },
    }
    const fork = {
      send: vi.fn(async () => {
        // The review writes a playbook, then the fork's turn ends.
        note('playbook-retry.md', '---\ntype: Playbook\ndescription: Retry a flaky job once\n---\n')
        for (const listener of listeners) {
          listener('fork', { type: 'status_change', status: 'thinking' } as AgentEvent, false)
          listener('fork', { type: 'status_change', status: 'idle' } as AgentEvent, false)
        }
      }),
      interrupt: vi.fn(async () => true),
    }
    const sessions = {
      getSession: (id: string) => (id === 'home' ? thread : id.startsWith('fork') || startSideChat.mock.calls.length ? fork : null),
      resumeSession: () => thread,
      createSession: vi.fn(),
      disposeSession: vi.fn(),
      onAny: (listener: (id: string, event: AgentEvent, replay: boolean) => void) => { listeners.add(listener); return () => listeners.delete(listener) },
    }
    const marks: Array<[string, boolean]> = []
    const bots = {
      isEnabled: () => true,
      canRun: (row: BotRow) => !row.pausedAt,
      sessionBot: (id: string) => (id === 'home' ? { bot, role: 'home' } : null),
      markReviewSession: (id: string, review: boolean) => { marks.push([id, review]) },
      ensureHomeThread: () => ({ botId: 'b1', sessionId: 'home', projectPath: botHome }),
    }
    startSideChat.mockImplementation(async (_mgr, _input, _assert, options: { sessionId: string }) => {
      sessions.getSession = (id: string) => (id === 'home' ? thread : id === options.sessionId ? fork : null)
      ;(sessions.onAny as unknown as { forkId: string }).forkId = options.sessionId
      return { ok: true, sessionId: options.sessionId }
    })
    // Route the fake fork's events to its real id.
    fork.send.mockImplementation(async () => {
      note('playbook-retry.md', '---\ntype: Playbook\ndescription: Retry a flaky job once\n---\n')
      const id = (sessions.onAny as unknown as { forkId: string }).forkId
      for (const listener of listeners) {
        listener(id, { type: 'status_change', status: 'thinking' } as AgentEvent, false)
        listener(id, { type: 'status_change', status: 'idle' } as AgentEvent, false)
      }
    })
    const reviewer = new BotReviewer({ sessions: sessions as never, bots: bots as never, superoneHome: () => home, ...(opts.baselines ? { baselines: opts.baselines } : {}) }, { turns: 3, timeoutMs: 1000 })
    return { reviewer, appended, marks, fork, setMessages: (next: ChatMessage[]) => { messages = next } }
  }

  it('reviews after enough user turns once the thread is idle, and names what changed', async () => {
    const { reviewer, appended, marks, fork, setMessages } = harness()
    setMessages([user('1')])
    reviewer.observe('home', { type: 'status_change', status: 'idle' } as AgentEvent)
    expect(startSideChat).not.toHaveBeenCalled()
    setMessages([user('1'), user('2'), user('3'), user('4')])
    reviewer.observe('home', { type: 'status_change', status: 'idle' } as AgentEvent)
    await vi.waitFor(() => expect(closeSideChat).toHaveBeenCalled())
    expect(startSideChat.mock.calls[0]![1]).toEqual({ parentSessionId: 'home' })
    expect(String((fork.send.mock.calls[0] as unknown[])[0] && (fork.send.mock.calls[0] as unknown as [{ content: string }])[0].content)).toContain('<superone-bot-review>')
    expect(appended).toEqual([expect.objectContaining({ providerId: 'system', metadata: { botNotice: { kind: 'learned', botId: 'b1', notes: [{ path: 'playbook-retry.md', change: 'added' }] } } })])
    expect(marks.map(([, review]) => review)).toEqual([true, false])
  })

  function baselineStore(initial: Record<string, number> = {}) {
    const stored = new Map(Object.entries(initial))
    const baselines: BotReviewBaselines = { get: (id) => stored.get(id) ?? null, set: (id, _botId, turns) => { stored.set(id, turns) } }
    return { stored, baselines }
  }

  it('keeps counting turns across a restart instead of starting over', async () => {
    // Before the restart the thread was last reviewed at one user turn.
    const { stored, baselines } = baselineStore({ home: 1 })
    const { reviewer, setMessages } = harness({ baselines })
    setMessages([user('1'), user('2'), user('3'), user('4')])
    reviewer.observe('home', { type: 'status_change', status: 'idle' } as AgentEvent)
    await vi.waitFor(() => expect(closeSideChat).toHaveBeenCalled())
    expect(stored.get('home')).toBe(4)
  })

  it('starts from the current count when the thread now has fewer turns than at its last review', async () => {
    const { stored, baselines } = baselineStore({ home: 50 })
    const { reviewer, setMessages } = harness({ baselines })
    setMessages([user('1'), user('2'), user('3'), user('4')])
    reviewer.observe('home', { type: 'status_change', status: 'idle' } as AgentEvent)
    expect(startSideChat).not.toHaveBeenCalled()
    expect(stored.get('home')).toBe(4)
    setMessages([user('1'), user('2'), user('3'), user('4'), user('5'), user('6'), user('7')])
    reviewer.observe('home', { type: 'status_change', status: 'idle' } as AgentEvent)
    await vi.waitFor(() => expect(closeSideChat).toHaveBeenCalled())
  })

  it('saves memory once when the context is nearly full, and again after a compaction', async () => {
    const { reviewer, fork, setMessages } = harness()
    setMessages([user('1')])
    const idle = { type: 'status_change', status: 'idle' } as AgentEvent
    const usage = (contextTokens: number) => ({ type: 'message_usage', messageId: 'm', inputTokens: 0, outputTokens: 0, contextTokens, contextWindow: 1000 }) as AgentEvent
    reviewer.observe('home', usage(500))
    reviewer.observe('home', idle)
    expect(startSideChat).not.toHaveBeenCalled()
    reviewer.observe('home', usage(850))
    reviewer.observe('home', idle)
    await vi.waitFor(() => expect(closeSideChat).toHaveBeenCalledTimes(1))
    expect((fork.send.mock.calls[0] as unknown as [{ content: string }])[0].content).toContain('nearly full')
    reviewer.observe('home', usage(900))
    reviewer.observe('home', idle)
    expect(startSideChat).toHaveBeenCalledTimes(1)
    reviewer.observe('home', { type: 'compact_boundary' } as AgentEvent)
    reviewer.observe('home', usage(820))
    reviewer.observe('home', idle)
    await vi.waitFor(() => expect(closeSideChat).toHaveBeenCalledTimes(2))
  })

  it('never reviews a busy thread, a bot with reviews off, or twice at once', async () => {
    expect(await harness({ streaming: true }).reviewer.review(bot, 'home', 'turns')).toBeNull()
    expect(await harness({ reviewEnabled: false }).reviewer.review(bot, 'home', 'turns')).toBeNull()
    const { reviewer } = harness()
    const first = reviewer.review(bot, 'home', 'rotation')
    expect(await reviewer.review(bot, 'home', 'rotation')).toBeNull()
    expect(await first).toEqual({ changes: [{ path: 'playbook-retry.md', change: 'added' }] })
  })

  it('writes no row when nothing changed', async () => {
    const { reviewer, appended, fork } = harness()
    fork.send.mockImplementation(async () => {})
    const review = reviewer.review(bot, 'home', 'turns')
    expect(await review).toEqual({ changes: [] })
    expect(appended).toEqual([])
  })
})
