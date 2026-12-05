/**
 * Turns the desktop drives in a node bot's sessions (docs/features/bots.md
 * §On a paired node): its room seats and its self-learning reviews. Both send
 * a host turn to a session on the node and read the reply from its
 * transcript, so the room floor and the reviewer stay the same for every bot.
 */

import { posix } from 'node:path'
import { BOT_MACHINE, BOT_SHARED_DIRNAME, BOT_USER, botMachineFile, botsRoot, botUserFile, readBotText, writeBotText } from '@superone/runtime/fs/bot-home'
import type { RoomRow } from '../db/db-bot-rooms'
import { botNodeSessionById, deleteRoomNodeSessions, getBotRow, newestBotNodeSession, type BotRow } from '../db/db-bots'
import log from '../logger'
import { botNodeId, ensureBotNodeSession, resolveBotNode, type BotNodePort } from './bot-node'
import { isReviewedNote, noteState, snapshotBotFiles, type FileState, type ReviewThread } from './bot-review'
import type { RoomSeat, RoomSeats, SeatTurn } from './bot-room-seats'

const NO_DEADLINE_MS = 2 ** 31 - 1
/** Between node events, the session is read again this often. */
const NODE_TURN_POLL_MS = 2_000
/** A delivered turn that shows no sign of running by then has failed. */
const NODE_TURN_START_GRACE_MS = 60_000
/** Notes read from a node's memory folder per review, at most. */
const NODE_NOTES_MAX = 2_000
const NODE_MEMORY_DEPTH = 6

/**
 * Deliver `text` to a node session as a host turn. Resolves once the node
 * accepted it; `done` settles when the turn ends: idle with the assistant
 * text it added, an error or interruption, or `timeoutMs`.
 */
export async function deliverNodeHostTurn(
  p: BotNodePort,
  connectionId: string,
  sessionId: string,
  projectPath: string,
  text: string,
  clientMessageId: string,
  timeoutMs: number,
): Promise<{ done: Promise<SeatTurn> }> {
  const initial = await p.sessionState(connectionId, sessionId)
  const before = initial?.transcript.length ?? 0
  let resolveDone!: (turn: SeatTurn) => void
  const done = new Promise<SeatTurn>((resolve) => { resolveDone = resolve })
  let finished = false
  let started = false
  let checking = false
  let again = false
  let sentAt = 0
  let unwatch: () => void = () => {}
  // finish() can run before these start (a failed send), so they begin unset.
  let poll: ReturnType<typeof setInterval> | undefined = undefined
  let timer: ReturnType<typeof setTimeout> | undefined = undefined
  const finish = (outcome: SeatTurn['outcome'], reply = '') => {
    if (finished) return
    finished = true
    if (poll) clearInterval(poll)
    if (timer) clearTimeout(timer)
    unwatch()
    resolveDone({ outcome, reply })
  }
  const check = async (): Promise<void> => {
    if (finished || !sentAt) return
    if (checking) {
      again = true
      return
    }
    checking = true
    try {
      const state = await p.sessionState(connectionId, sessionId).catch(() => null)
      if (!state || finished) return
      const added = state.transcript.slice(before)
      if (state.status === 'streaming' || state.waiting) {
        started = true
        return
      }
      if (added.length) started = true
      if (state.status === 'error' || state.status === 'interrupted' || state.status === 'ended') {
        // A state the session was already in may be left from an earlier turn.
        if (started || state.status !== initial?.status) finish('error')
        return
      }
      if (started) {
        finish('idle', added.filter((block) => block.role === 'assistant').map((block) => block.text).join('\n').trim())
      } else if (Date.now() - sentAt > NODE_TURN_START_GRACE_MS) {
        finish('error')
      }
    } finally {
      checking = false
      if (again) {
        again = false
        void check()
      }
    }
  }
  // Watch before sending so no event of the turn is missed.
  unwatch = await p.watchSession(connectionId, sessionId, () => { void check() })
  try {
    await p.sendHostTurn(connectionId, { sessionId, text, clientMessageId, projectPath })
  } catch (err) {
    finish('error')
    throw err
  }
  sentAt = Date.now()
  poll = setInterval(() => { void check() }, NODE_TURN_POLL_MS)
  timer = setTimeout(() => finish('timeout'), timeoutMs)
  void check()
  return { done }
}

/** A node bot's seat in `room`: its `room` session for that room on its node. */
async function nodeRoomSeat(room: RoomRow, bot: BotRow, superoneHome: string): Promise<RoomSeat> {
  const thread = await ensureBotNodeSession(bot, 'room', { superoneHome, title: `${room.name} · ${bot.name}`, scope: room.id })
  const node = await resolveBotNode(bot, thread.environmentId)
  const connectionId = node.env.connectionId
  return {
    async busy() {
      const state = await node.p.sessionState(connectionId, thread.sessionId)
      return !!state && (state.status === 'streaming' || state.waiting)
    },
    deliver: (text, clientMessageId) => deliverNodeHostTurn(node.p, connectionId, thread.sessionId, thread.projectPath, text, clientMessageId, NO_DEADLINE_MS),
    interrupt: () => node.p.interrupt(connectionId, thread.sessionId),
    canRead: node.env.roomTools === true,
  }
}

/** Seats wherever each member runs: `local` for bots on this machine, their node for the rest. */
export function botRoomSeats(local: RoomSeats, superoneHome: () => string): RoomSeats {
  return {
    seat: (room, bot) => (botNodeId(bot) ? nodeRoomSeat(room, bot, superoneHome()) : local.seat(room, bot)),
    async close(roomId) {
      await local.close(roomId)
      for (const row of deleteRoomNodeSessions(roomId)) {
        const bot = getBotRow(row.botId)
        if (!bot) continue
        try {
          const node = await resolveBotNode(bot, row.environmentId)
          await node.p.removeSession(node.env.connectionId, row.sessionId)
        } catch (err) {
          log.info('[rooms] seat %s on %s left in place: %s', row.sessionId, row.environmentId, String(err))
        }
      }
    },
  }
}

/** Every reviewed note under the node home's `memory/`, read through the node's file RPC. */
async function nodeMemorySnapshot(p: BotNodePort, connectionId: string, ref: { environmentId: string; projectId: string }): Promise<{ state: FileState }> {
  const state: FileState = new Map()
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > NODE_MEMORY_DEPTH || state.size >= NODE_NOTES_MAX) return
    for (const entry of await p.listDir(connectionId, { ...ref, relativePath: dir })) {
      if (entry.name.startsWith('.')) continue
      const path = `${dir}/${entry.name}`
      if (entry.type === 'directory') await walk(path, depth + 1)
      else if (entry.type === 'file' && isReviewedNote(entry.name) && state.size < NODE_NOTES_MAX) {
        state.set(path.slice('memory/'.length), noteState(await p.readFile(connectionId, { ...ref, relativePath: path })))
      }
    }
  }
  await walk('memory', 0)
  return { state }
}

/**
 * The review of a node bot's thread. It forks on the node (`session.fork`,
 * hidden from its lists) and is removed after its one turn. A sandbox mounts
 * the bot's home, so its notes and USER.md are diffed here; a paired machine's
 * are read through the node, and an edit to its USER.md copy is carried back
 * to this machine when the file here did not change meanwhile.
 */
export function nodeReviewThread(bot: BotRow, threadSessionId: string, superoneHome: () => string): ReviewThread | null {
  if (!botNodeId(bot) || !bot.homePath || !bot.spec) return null
  const row = botNodeSessionById(bot.id, threadSessionId)
  if (!row) return null
  const sandboxed = bot.spec.computer.kind === 'sandbox'
  const shared = botsRoot(superoneHome())
  const readText = (path: string) => readBotText(shared, path) ?? ''
  const localUser = botUserFile(superoneHome())
  const localMachine = botMachineFile(superoneHome(), bot.spec.computer)
  let resolved: ReturnType<typeof resolveBotNode> | null = null
  const node = () => (resolved ??= resolveBotNode(bot, row.environmentId))
  const state = async () => {
    const { p, env } = await node()
    return p.sessionState(env.connectionId, threadSessionId)
  }
  let userBefore: { copy: string; local: string } | null = null
  let machineBefore: { copy: string; local: string } | null = null
  const readCopy = async (relativePath: string) => {
    const { p, env, environmentId, home } = await node()
    return p.readFile(env.connectionId, { environmentId, projectId: home.projectId, relativePath }).catch(() => '')
  }
  return {
    memoryPath: posix.join(row.homePath, 'memory'),
    userPath: sandboxed ? posix.join(posix.dirname(row.homePath), BOT_SHARED_DIRNAME, BOT_USER) : posix.join(row.homePath, BOT_USER),
    machinePath: sandboxed ? posix.join(posix.dirname(row.homePath), 'machine', BOT_MACHINE) : posix.join(row.homePath, BOT_MACHINE),
    async busy() {
      const current = await state()
      return !current || current.status === 'streaming' || current.waiting
    },
    async userTurns() {
      return (await state())?.transcript.filter((block) => block.role === 'user').length ?? 0
    },
    async snapshot() {
      if (sandboxed) return snapshotBotFiles(bot.homePath!, localUser, localMachine)
      const { p, env, environmentId, home } = await node()
      const { state: notes } = await nodeMemorySnapshot(p, env.connectionId, { environmentId, projectId: home.projectId })
      const userCopy = await readCopy(BOT_USER)
      userBefore ??= { copy: userCopy, local: readText(localUser) }
      if (userCopy) notes.set(BOT_USER, noteState(userCopy))
      const machineCopy = await readCopy(BOT_MACHINE)
      machineBefore ??= { copy: machineCopy, local: readText(localMachine) }
      if (machineCopy) notes.set(BOT_MACHINE, noteState(machineCopy))
      return notes
    },
    async runFork(prompt, timeoutMs) {
      const { p, env } = await node()
      const forkId = await p.forkHidden(env.connectionId, threadSessionId)
      if (!forkId) {
        log.info('[bots] review of %s skipped: the node cannot fork it', threadSessionId)
        return false
      }
      try {
        const turn = await deliverNodeHostTurn(p, env.connectionId, forkId, p.projectKey(env.connectionId, row.homePath), prompt, `bot-review-${forkId}`, timeoutMs)
        if ((await turn.done).outcome === 'timeout') {
          log.warn('[bots] review of %s timed out', threadSessionId)
          await p.interrupt(env.connectionId, forkId).catch(() => {})
        }
        return true
      } finally {
        await p.removeSession(env.connectionId, forkId).catch((err) => log.info('[bots] review fork %s left on the node: %s', forkId, String(err)))
      }
    },
    async settle(before, after) {
      if (sandboxed) return
      const copies = [
        { key: BOT_USER, localPath: localUser, initial: userBefore },
        { key: BOT_MACHINE, localPath: localMachine, initial: machineBefore },
      ]
      for (const { key, localPath, initial } of copies) {
        if (!initial || before.get(key)?.hash === after.get(key)?.hash) continue
        if (readText(localPath) !== initial.local || initial.local !== initial.copy) {
          log.info('[bots] %s edit from %s not carried back: the file here changed', key, bot.id)
          continue
        }
        // A copy the node could not return reads as empty: never carry that back over the shared file.
        const copy = await readCopy(key)
        if (!copy.trim()) {
          log.info('[bots] %s edit from %s not carried back: its copy is empty or unreadable', key, bot.id)
          continue
        }
        writeBotText(shared, localPath, copy)
      }
    },
    async appendNotice(notes) {
      const { p, env } = await node()
      const current = newestBotNodeSession(bot.id, 'home', row.environmentId, bot.spec!.runtime.harnessId)?.sessionId ?? threadSessionId
      await p.appendLearnedNotice(env.connectionId, current, notes).catch((err) => log.info('[bots] learned row for %s not written: %s', bot.id, String(err)))
    },
  }
}
