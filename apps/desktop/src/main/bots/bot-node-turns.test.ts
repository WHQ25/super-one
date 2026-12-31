import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import type { AgentEvent, ChatMessage } from '@superone/shared/agent-types'
import { CORE_TABLES_DDL, memorySqlite } from '../test-utils/memory-sqlite'

const { getDbMock } = vi.hoisted(() => ({ getDbMock: vi.fn() }))
const { sendSessionMessage } = vi.hoisted(() => ({ sendSessionMessage: vi.fn() }))
vi.mock('../environment/environment-host', () => ({ getEnvironmentHost: () => ({ sendSessionMessage }) }))
vi.mock('../db/database', () => ({ getDb: getDbMock }))
vi.mock('../logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('../usage-stats-service', () => ({ activityHarnessKind: vi.fn(), recordSessionStarted: vi.fn(), recordMessageCounts: vi.fn() }))
vi.mock('../session/control-context', () => ({ runHostReaction: (fn: () => unknown) => fn() }))

import type { BotSpec } from '@superone/shared/bot'
import { BotHomeRouter } from './bot-home-router'
import { BotHomeService } from './bot-home-service'
import { createBotHostSessionAccess } from './bot-host-sessions'
import { createBotHostTurnRunner } from './bot-host-turns'
import { getActiveHomeSessionTurn } from './bot-home-side-effects'
import { createRoomRow, ensureBotRoomsSchema, getRoomRow, listRoomMessages } from '../db/db-bot-rooms'
import { ensureBotsSchema } from '../db/db-bots'
import { setBotNodePort, type BotNodePort, type BotNodeSessionState } from './bot-node'
import { botRoomSeats, deliverNodeHostTurn } from './bot-node-turns'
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
    writeFile: async (_c, input) => { files.set(input.relativePath, typeof input.content === 'string' ? input.content : Buffer.from(input.content).toString('utf8')) },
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
  it('routes a quote to its original node session, transfers files and keeps the private reply out of Home', async () => {
    const node = fakeNode(() => ({ text: 'private analysis' }))
    setBotNodePort(node.port)
    const row = bots.create({ spec: nodeSpec })
    const botId = row.id
    const environmentId = 'env-node'
    const meta = { botId, homePath: row.homePath!, environmentId, spec: nodeSpec, reviewEnabled: false }
    const service = new BotHomeService({ db: () => db, resolveBot: () => ({ botId, projectPath: meta.homePath, environmentId }) })
    const runner = createBotHostTurnRunner({
      bots, sessions: {} as never, home: service,
      serializeSessionTurn: (_key, run) => run(),
      createOrEnsureHomeSession: () => { throw new Error('unexpected local session') },
      memoryUpdate: () => undefined, emitEvent: () => undefined,
    })
    const router = new BotHomeRouter({ db: () => db, home: service, resolveBot: () => meta, ...runner })
    const principal = { principalId: 'u1', kind: 'host' as const }
    const send = async (input: { clientMessageId: string; text: string; replyToEntryId?: string; attachments?: Array<{ refId: string }> }) => {
      const sent = service.sendHome({ botId, ...input }, principal)
      const run = await router.dispatchHomeSend({
        botId, requestId: sent.request.requestId, invocationId: sent.invocation.invocationId, principal,
      })
      expect(run?.status).toBe('completed')
      return sent
    }
    const active: Array<string | undefined> = []
    sendSessionMessage.mockImplementation((connectionId, input) => {
      active.push(getActiveHomeSessionTurn(input.sessionId, environmentId)?.requestId)
      return node.port.sendHostTurn(connectionId, input)
    })
    try {
      const a = await send({ clientMessageId: 'a', text: 'original question' })
      await bots.newHome(botId)
      const doc = service.stageAttachment({ botId, name: 'notes.txt', base64: Buffer.from('node document').toString('base64') }, principal)
      const image = service.stageAttachment({ botId, name: 'capture.png', base64: 'AQID' }, principal)
      const reply = await send({
        clientMessageId: 'reply', text: 'see attached', replyToEntryId: a.entry.entryId,
        attachments: [{ refId: doc.refId! }, { refId: image.refId! }],
      })
      expect(active).toEqual([a.request.requestId, reply.request.requestId])
      const access = createBotHostSessionAccess({
        bots, sessions: {} as never, resolveBotMeta: () => meta, isReview: () => false,
        assertCanRun: vi.fn(), readEvidence: () => null,
      })
      expect(access.listBotSessions({ botId })).toMatchObject([{ sessionId: 'node-session-1', supportsFork: false }])
      expect(await access.readBotSession({ botId, sessionId: 'node-session-1', limit: 1 }))
        .toMatchObject({ messages: [{ role: 'assistant', text: 'private analysis' }] })
      expect(await access.readBotSession({ botId: 'foreign', sessionId: 'node-session-1' })).toBeNull()
      expect(getActiveHomeSessionTurn('node-session-1', environmentId)).toBeNull()
      expect(sendSessionMessage).toHaveBeenLastCalledWith('conn-1', expect.objectContaining({
        sessionId: 'node-session-1', images: [expect.objectContaining({ base64: 'AQID' })],
      }))
      const payload = sendSessionMessage.mock.calls.at(-1)![1]
      expect(JSON.stringify(payload)).not.toContain(meta.homePath)
      expect(payload.text).toContain('original question')
      expect(payload.text).toContain(`/home/node/.superone/bots/${botId}/.home-attachments/${doc.refId}-notes.txt`)
      expect(node.files.get(`.home-attachments/${doc.refId}-notes.txt`)).toBe('node document')
      expect(node.sessions.get('node-session-2')?.turns).toEqual([])
      expect(service.readHome({ botId }, principal).entries.map((e) => e.text)).toEqual(['original question', 'see attached'])
    } finally {
      router.dispose()
    }
  })

  it('tracks an ordinary remote Home send to completion and cancels waiting turns without resending',async()=>{
    const node=fakeNode(()=>({text:'unused'}))
    const {sessionId}=await node.port.createSession('conn-1',{} as never)
    const session=node.sessions.get(sessionId)!
    const send=vi.fn(async()=>{ session.transcript.push({role:'assistant',text:'remote response'}) })
    const turn=await deliverNodeHostTurn(node.port,'conn-1',sessionId,'remote:conn-1:/h','Go','client',5000,send)
    expect(await turn.done).toEqual({outcome:'idle',reply:'remote response'})
    expect(session.turns).toEqual([])
    const controller=new AbortController()
    const pending=await deliverNodeHostTurn(node.port,'conn-1',sessionId,'remote:conn-1:/h','Go','client2',5000,async()=>{},controller.signal)
    controller.abort()
    expect((await pending.done).outcome).toBe('error')
    expect(send).toHaveBeenCalledTimes(1)
  })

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
