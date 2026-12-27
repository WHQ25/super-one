import type { RoomRow } from '../db/db-bot-rooms'
import { deleteRoomNodeSessions, getBotRow, type BotRow } from '../db/db-bots'
import log from '../logger'
import { botNodeId, ensureBotNodeSession, resolveBotNode, type BotNodePort } from './bot-node'
import type { RoomSeat, RoomSeats, SeatTurn } from './bot-room-seats'

const NO_DEADLINE_MS = 2 ** 31 - 1
const NODE_TURN_POLL_MS = 2_000
const NODE_TURN_START_GRACE_MS = 60_000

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
  send?: () => Promise<void>,
  signal?: AbortSignal,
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
    signal?.removeEventListener("abort", abort)
    resolveDone({ outcome, reply })
  }
  const abort=()=> {
    finish('error')
    void p.interrupt(connectionId,sessionId).catch(()=>undefined)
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
    signal?.throwIfAborted()
    signal?.addEventListener('abort',abort,{once:true})
    if (send) await send()
    else await p.sendHostTurn(connectionId, { sessionId, text, clientMessageId, projectPath })
  } catch (err) {
    finish('error')
    throw err
  }
  if (finished) return {done}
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
