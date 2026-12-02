import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import type { AgentEvent, ChatMessage } from '@superone/shared/agent-types'
import { CORE_TABLES_DDL, memorySqlite } from '../test-utils/memory-sqlite'

const { getDbMock } = vi.hoisted(() => ({ getDbMock: vi.fn() }))
vi.mock('../db/database', () => ({ getDb: getDbMock }))
vi.mock('../logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('../usage-stats-service', () => ({ activityHarnessKind: vi.fn(), recordSessionStarted: vi.fn(), recordMessageCounts: vi.fn() }))
vi.mock('../session/control-context', () => ({ runHostReaction: (fn: () => unknown) => fn() }))

import type { BotSpec } from '@superone/shared/bot'
import { createRoomRow, ensureBotRoomsSchema, getRoomRow, listRoomMessages } from '../db/db-bot-rooms'
import { ensureBotsSchema, getBotRow } from '../db/db-bots'
import { setBotNodePort, type BotNodePort, type BotNodeSessionState } from './bot-node'
import { botRoomSeats, deliverNodeHostTurn, nodeReviewThread } from './bot-node-turns'
import { BotReviewer } from './bot-review'
import { localRoomSeats } from './bot-room-seats'
import { RoomFloor } from './bot-rooms'
import { configureBotService, _resetBotServiceForTests, type BotService } from './bot-service'

let db: Database.Database
let home: string
let bots: BotService

/** A node in memory: sessions that answer host turns with a scripted reply, and the bot home's files. */
function fakeNode(reply: (sessionId: string, text: string) => { text: string; files?: Record<string, string> }) {
  const sessions = new Map<string, BotNodeSessionState & { turns: string[]; hidden?: boolean }>()
  const watchers = new Map<string, Set<() => void>>()
  const files = new Map<string, string>()
  const notices: Array<{ sessionId: string; notes: unknown }> = []
  const removed: string[] = []
  const created: Array<Record<string, unknown>> = []
  let next = 0
  const fire = (id: string) => watchers.get(id)?.forEach((listener) => listener())
  const port: BotNodePort = {
    paired: async () => true,
    environment: async () => ({ connectionId: 'conn-1', label: 'Build box', harnessIds: ['claude'] }),
    openHome: async (_c, path) => ({ projectId: 'proj-home', path: path.replace('~', '/home/node') }),
    writeFile: async (_c, input) => { files.set(input.relativePath, input.content) },
    createSession: async (_c, input) => {
      const id = `node-session-${++next}`
      created.push(input as unknown as Record<string, unknown>)
      sessions.set(id, { status: 'idle', waiting: false, transcript: [], turns: [] })
      return { sessionId: id }
    },
    projectKey: (c, path) => `remote:${c}:${path}`,
    callAutomation: (async () => ({})) as unknown as BotNodePort['callAutomation'],
    sessionState: async (_c, id) => {
      const session = sessions.get(id)
      return session ? { status: session.status, waiting: session.waiting, transcript: session.transcript.map((block) => ({ ...block })) } : null
    },
    sendHostTurn: async (_c, input) => {
      const session = sessions.get(input.sessionId)!
      session.turns.push(input.text)
      setTimeout(() => {
        session.status = 'streaming'
        fire(input.sessionId)
        const answer = reply(input.sessionId, input.text)
        for (const [path, content] of Object.entries(answer.files ?? {})) files.set(path, content)
        session.transcript.push({ role: 'assistant', text: answer.text })
        session.status = 'idle'
        fire(input.sessionId)
      }, 0)
    },
    watchSession: async (_c, id, onEvent) => {
      const set = watchers.get(id) ?? new Set()
      set.add(onEvent)
      watchers.set(id, set)
      return () => set.delete(onEvent)
    },
    interrupt: async () => {},
    forkHidden: async (_c, id) => {
      const source = sessions.get(id)!
      const forkId = `fork-${++next}`
      sessions.set(forkId, { status: 'idle', waiting: false, transcript: source.transcript.map((block) => ({ ...block })), turns: [], hidden: true })
      return forkId
    },
    removeSession: async (_c, id) => { removed.push(id); sessions.delete(id) },
    listDir: async (_c, ref) => {
      const prefix = `${ref.relativePath}/`
      const names = new Map<string, string>()
      for (const path of files.keys()) {
        if (!path.startsWith(prefix)) continue
        const [name, ...rest] = path.slice(prefix.length).split('/')
        names.set(name!, rest.length ? 'directory' : 'file')
      }
      return [...names].map(([name, type]) => ({ name, type }))
    },
    readFile: async (_c, ref) => {
      const text = files.get(ref.relativePath)
      if (text === undefined) throw Object.assign(new Error('not found'), { code: 'not_found' })
      return text
    },
    appendLearnedNotice: async (_c, sessionId, notes) => { notices.push({ sessionId, notes }) },
  }
  return { port, sessions, files, notices, removed, created }
}

const nodeSpec: BotSpec = { version: 1, name: 'Builder', description: 'Builds.', runtime: { harnessId: 'claude' }, computer: { kind: 'remote', environmentId: 'env-node' } }
const localSpec = (name: string): BotSpec => ({ version: 1, name, description: name, runtime: { harnessId: 'claude' }, computer: { kind: 'host' } })

beforeEach(() => {
  db = memorySqlite(CORE_TABLES_DDL)
  ensureBotsSchema(db)
  ensureBotRoomsSchema(db)
  getDbMock.mockReturnValue(db)
  home = mkdtempSync(join(tmpdir(), 'bot-node-turns-'))
  bots = configureBotService({ superoneHome: () => home, isEnabled: () => true, defaultHarness: () => 'claude', getSession: () => null, disposeSession: async () => {} })
})

afterEach(() => {
  setBotNodePort(null)
  _resetBotServiceForTests()
  rmSync(home, { recursive: true, force: true })
})

describe('a host turn in a node session', () => {
  it('ends with the assistant text it added, or as an error when the session fails', async () => {
    const node = fakeNode(() => ({ text: 'Done.' }))
    const { sessionId } = await node.port.createSession('conn-1', {} as never)
    const turn = await deliverNodeHostTurn(node.port, 'conn-1', sessionId, 'remote:conn-1:/h', 'Go', 'c1', 5_000)
    expect(await turn.done).toEqual({ outcome: 'idle', reply: 'Done.' })

    node.port.sendHostTurn = async (_c, input) => {
      setTimeout(() => { node.sessions.get(input.sessionId)!.status = 'streaming' }, 0)
      setTimeout(() => { node.sessions.get(input.sessionId)!.status = 'error' }, 30)
    }
    const failed = await deliverNodeHostTurn(node.port, 'conn-1', sessionId, 'remote:conn-1:/h', 'Go', 'c2', 10_000)
    expect((await failed.done).outcome).toBe('error')
  })
})

describe('a node bot in a room', () => {
  it('holds a seat on its node beside a local bot, and the seat goes with the room', async () => {
    const node = fakeNode(() => ({ text: 'Built on the node.' }))
    setBotNodePort(node.port)
    const listeners = new Set<(id: string, event: AgentEvent, replay: boolean) => void>()
    const local = new Map<string, ChatMessage[]>()
    const emit = (id: string, status: string) => listeners.forEach((listener) => listener(id, { type: 'status_change', status } as AgentEvent, false))
    const manager = {
      getSession: () => null,
      resumeSession: () => { throw new Error('no row') },
      createSession: (opts: { id: string }) => {
        local.set(opts.id, [])
        return {
          get snapshot() { return { messages: local.get(opts.id)! } },
          isStreaming: () => false, getPendingInteractions: () => [], activityStatus: () => 'idle', interrupt: async () => true,
          admitTaskNotification: async () => {
            setTimeout(() => {
              emit(opts.id, 'thinking')
              local.get(opts.id)!.push({ id: `${opts.id}-r`, role: 'assistant', status: 'complete', content: [{ type: 'text', text: 'Local here.' }], createdAt: '', providerId: 'claude' })
              emit(opts.id, 'idle')
            }, 0)
          },
        }
      },
      onAny: (listener: (id: string, event: AgentEvent, replay: boolean) => void) => { listeners.add(listener); return () => listeners.delete(listener) },
      disposeSession: vi.fn(async () => {}),
    }
    const seats = botRoomSeats(localRoomSeats({ sessions: manager as never, bots }), () => home)
    const floor = new RoomFloor({ sessions: manager as never, bots, onChanged: () => {}, seats })
    const remote = bots.create({ spec: nodeSpec })
    const near = bots.create({ spec: localSpec('Near') })
    const room = createRoomRow({ name: 'Release', botIds: [remote.id, near.id] })
    floor.post(room.id, { kind: 'user' }, '@builder @near status?')
    await vi.waitFor(() => expect(listRoomMessages(room.id)).toHaveLength(3), { timeout: 5000 })
    // Each replies on its own, in whatever order they finish.
    expect(listRoomMessages(room.id).map((message) => message.content).sort()).toEqual(['@builder @near status?', 'Built on the node.', 'Local here.'])
    expect(node.created[0]).toMatchObject({ title: 'Release · Builder', bot: { botId: remote.id, role: 'room' } })
    const seat = [...node.sessions.entries()].find(([, session]) => session.turns.length)!
    expect(seat[1].turns[0]).toContain('<message seq="1" from="user">@builder @near status?</message>')

    await vi.waitFor(() => expect(floor.summary(getRoomRow(room.id)!).replyingBotIds).toBeUndefined())
    await floor.closeRoom(room.id)
    expect(node.removed).toEqual([seat[0]])
    expect(db.prepare("SELECT COUNT(*) AS n FROM bot_node_sessions WHERE role = 'room'").get()).toEqual({ n: 0 })
  })
})

describe('a node bot\'s self-learning review', () => {
  it('forks its Home Thread on the node, diffs its notes there, writes the row and removes the fork', async () => {
    const node = fakeNode((sessionId) => (sessionId.startsWith('fork')
      ? {
          text: 'memory/deploy.md, USER.md, MACHINE.md',
          files: {
            'memory/deploy.md': '---\ntype: Playbook\ndescription: Deploy\n---\nSteps.\n',
            'USER.md': '- Prefer short replies.\n- Always tag releases.\n',
            'MACHINE.md': '- Harnesses: claude, codex\n',
          },
        }
      : { text: 'ok' }))
    setBotNodePort(node.port)
    mkdirSync(join(home, 'bots', 'shared'), { recursive: true })
    writeFileSync(join(home, 'bots', 'shared', 'USER.md'), '- Prefer short replies.\n')
    mkdirSync(join(home, 'bots', 'machines', 'remote-env-node'), { recursive: true })
    writeFileSync(join(home, 'bots', 'machines', 'remote-env-node', 'MACHINE.md'), '- Harnesses: claude\n')
    const row = bots.create({ spec: nodeSpec })
    const thread = await bots.openHome(row.id)
    node.files.set('memory/index.md', 'host index')
    const reviewer = new BotReviewer(
      { sessions: {} as never, bots, superoneHome: () => home, remoteThread: (bot, id) => nodeReviewThread(bot, id, () => home) },
      { timeoutMs: 5000 },
    )
    const result = await reviewer.review(getBotRow(row.id)!, thread.sessionId, 'turns')
    expect(result).toEqual({ changes: [{ path: 'deploy.md', change: 'added' }, { path: 'MACHINE.md', change: 'updated' }, { path: 'USER.md', change: 'updated' }] })
    const fork = [...node.removed][0]!
    expect(fork).toMatch(/^fork-/)
    expect(node.sessions.has(fork)).toBe(false)
    expect(node.notices).toEqual([{ sessionId: thread.sessionId, notes: result!.changes }])
    expect(readFileSync(join(home, 'bots', 'shared', 'USER.md'), 'utf8')).toContain('Always tag releases.')
    expect(readFileSync(join(home, 'bots', 'machines', 'remote-env-node', 'MACHINE.md'), 'utf8')).toContain('Harnesses: claude, codex')
  })

  it('does not carry back MACHINE.md edit when desktop copy changed meanwhile', async () => {
    const machineFile = join(home, 'bots', 'machines', 'remote-env-node', 'MACHINE.md')
    let forkStarted = false
    const node = fakeNode((sessionId) => {
      if (sessionId.startsWith('fork')) {
        if (!forkStarted) {
          forkStarted = true
          writeFileSync(machineFile, '- Harnesses: edited-on-desktop\n')
        }
        return { text: 'MACHINE.md', files: { 'MACHINE.md': '- Harnesses: edited-on-node\n' } }
      }
      return { text: 'ok' }
    })
    setBotNodePort(node.port)
    mkdirSync(join(home, 'bots', 'shared'), { recursive: true })
    writeFileSync(join(home, 'bots', 'shared', 'USER.md'), '- Prefer short replies.\n')
    mkdirSync(join(home, 'bots', 'machines', 'remote-env-node'), { recursive: true })
    writeFileSync(machineFile, '- Harnesses: claude\n')
    const row = bots.create({ spec: nodeSpec })
    const thread = await bots.openHome(row.id)
    const reviewer = new BotReviewer(
      { sessions: {} as never, bots, superoneHome: () => home, remoteThread: (bot, id) => nodeReviewThread(bot, id, () => home) },
      { timeoutMs: 5000 },
    )
    await reviewer.review(getBotRow(row.id)!, thread.sessionId, 'turns')
    expect(readFileSync(machineFile, 'utf8')).toBe('- Harnesses: edited-on-desktop\n')
  })

  it('keeps the shared USER.md when the node\'s copy reads empty after a review', async () => {
    const userFile = join(home, 'bots', 'shared', 'USER.md')
    const node = fakeNode((sessionId) => {
      // The copy vanishes mid-review (emptied, or the node stopped answering for it).
      if (sessionId.startsWith('fork')) node.files.delete('USER.md')
      return { text: 'ok' }
    })
    setBotNodePort(node.port)
    mkdirSync(join(home, 'bots', 'shared'), { recursive: true })
    writeFileSync(userFile, '- Prefer short replies.\n')
    const row = bots.create({ spec: nodeSpec })
    const thread = await bots.openHome(row.id)
    node.files.set('USER.md', '- Prefer short replies.\n')
    const reviewer = new BotReviewer(
      { sessions: {} as never, bots, superoneHome: () => home, remoteThread: (bot, id) => nodeReviewThread(bot, id, () => home) },
      { timeoutMs: 5000 },
    )
    await reviewer.review(getBotRow(row.id)!, thread.sessionId, 'turns')
    expect(readFileSync(userFile, 'utf8')).toBe('- Prefer short replies.\n')
  })

  it('is no thread for a bot on this machine or a session the desktop did not start for it', () => {
    const near = bots.create({ spec: localSpec('Near') })
    expect(nodeReviewThread(getBotRow(near.id)!, 'any', () => home)).toBeNull()
    const remote = bots.create({ spec: nodeSpec })
    expect(nodeReviewThread(getBotRow(remote.id)!, 'unknown', () => home)).toBeNull()
  })
})
