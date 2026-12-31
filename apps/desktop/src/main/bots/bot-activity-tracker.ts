import type { BotRole } from '@superone/shared/bot'
import {
  applyEventToBotActivity,
  createSessionActivityState,
  type SessionActivityAccumulatorState,
} from '@superone/shared/bot-activity-status'
import type { BotActiveSessionActivity, BotTaskRecord } from '@superone/shared/bot-home'
import type { SessionManager } from '../session/types'
import type { BotService } from './bot-service'

const TRACKED_ROLES = new Set<BotRole>(['home', 'work', 'run', 'review', 'consultation'])
const THROTTLE_MS = 600

interface TrackedSession {
  sessionId: string
  botId: string
  role: BotRole
  startedAt: string
  updatedAt: string
  state: SessionActivityAccumulatorState
}

export interface BotActivityTracker {
  listForBot: (botId: string, activeTasks?: readonly BotTaskRecord[]) => BotActiveSessionActivity[]
  dispose: () => void
}

export function createBotActivityTracker(deps: {
  sessions: SessionManager
  bots: BotService
  onActivityChanged: (botId: string) => void
  now?: () => number
}): BotActivityTracker {
  const getNow = deps.now ?? (() => Date.now())
  const tracked = new Map<string, TrackedSession>()
  const pendingTimers = new Map<string, ReturnType<typeof setTimeout>>()
  const lastEmitAt = new Map<string, number>()

  const notify = (botId: string, immediate = false) => {
    const now = getNow()
    const last = lastEmitAt.get(botId) ?? 0
    const existing = pendingTimers.get(botId)
    if (immediate || now - last >= THROTTLE_MS) {
      if (existing) {
        clearTimeout(existing)
        pendingTimers.delete(botId)
      }
      lastEmitAt.set(botId, now)
      deps.onActivityChanged(botId)
      return
    }
    if (existing) return
    const delay = Math.max(50, THROTTLE_MS - (now - last))
    const timer = setTimeout(() => {
      pendingTimers.delete(botId)
      lastEmitAt.set(botId, getNow())
      deps.onActivityChanged(botId)
    }, delay)
    pendingTimers.set(botId, timer)
  }

  const removeSession = (sessionId: string) => {
    const existing = tracked.get(sessionId)
    if (!existing) return
    tracked.delete(sessionId)
    notify(existing.botId, true)
  }

  const ensureTracked = (sessionId: string): TrackedSession | null => {
    const existing = tracked.get(sessionId)
    if (existing) return existing
    const owner = deps.bots.sessionBot(sessionId)
    if (!owner || !TRACKED_ROLES.has(owner.role)) return null
    const now = getNow()
    const iso = new Date(now).toISOString()
    const entry: TrackedSession = {
      sessionId,
      botId: owner.bot.id,
      role: owner.role,
      startedAt: iso,
      updatedAt: iso,
      state: createSessionActivityState(now),
    }
    tracked.set(sessionId, entry)
    return entry
  }

  const stop = deps.sessions.onAny?.((sessionId, event, replay) => {
    if (replay) return

    if (event.type === 'status_change') {
      if (event.status === 'streaming') {
        const already = tracked.has(sessionId)
        const entry = ensureTracked(sessionId)
        if (entry && !already) notify(entry.botId, true)
      } else if (event.status === 'idle' || event.status === 'error') {
        removeSession(sessionId)
      }
      return
    }

    if (event.type === 'message_interrupted' || event.type === 'message_error') {
      removeSession(sessionId)
      return
    }

    const entry = tracked.get(sessionId)
    if (!entry) return

    const now = getNow()
    const changed = applyEventToBotActivity(entry.state, event, { now })
    if (!changed) return
    entry.updatedAt = new Date(now).toISOString()
    const immediate = event.type === 'todos_updated' || event.type === 'status_indicator'
    notify(entry.botId, immediate)
  })

  const listForBot = (botId: string, activeTasks: readonly BotTaskRecord[] = []): BotActiveSessionActivity[] => {
    const items: BotActiveSessionActivity[] = []
    const coveredSessionIds = new Set<string>()
    const coveredTaskIds = new Set<string>()
    const botSummary = deps.bots.get?.(botId) ?? null

    for (const entry of tracked.values()) {
      if (entry.botId !== botId) continue
      const live = deps.sessions.getSession(entry.sessionId)
      const snap = live?.snapshot
      const matchedTask = activeTasks.find((task) =>
        task.speakerSessionRef?.sessionId === entry.sessionId
        || task.sessionRefs.some((ref) => ref.sessionId === entry.sessionId),
      )
      if (matchedTask) coveredTaskIds.add(matchedTask.taskId)
      coveredSessionIds.add(entry.sessionId)
      items.push({
        sessionId: entry.sessionId,
        environmentId: 'local',
        ...(snap?.projectPath ? { projectPath: snap.projectPath } : botSummary?.homePath ? { projectPath: botSummary.homePath } : {}),
        ...(snap?.harnessId ? { harnessId: snap.harnessId } : botSummary?.harnessId ? { harnessId: botSummary.harnessId } : {}),
        ...(snap?.acpAgentId !== undefined ? { acpAgentId: snap.acpAgentId } : botSummary?.acpAgentId !== undefined ? { acpAgentId: botSummary.acpAgentId } : {}),
        ...(snap?.title ? { title: snap.title } : {}),
        role: entry.role,
        ...(matchedTask ? { taskId: matchedTask.taskId, goal: matchedTask.goal } : {}),
        startedAt: entry.startedAt,
        updatedAt: entry.updatedAt,
        signal: entry.state.displayed,
      })
    }

    for (const task of activeTasks) {
      if (task.status !== 'open' && task.status !== 'running') continue
      if (coveredTaskIds.has(task.taskId)) continue
      const ref = task.speakerSessionRef ?? task.sessionRefs[0]
      if (ref && coveredSessionIds.has(ref.sessionId)) continue
      const live = ref && ref.environmentId === 'local' ? deps.sessions.getSession(ref.sessionId) : null
      const snap = live?.snapshot
      const goalText = task.goal.trim().slice(0, 72)
      items.push({
        sessionId: ref?.sessionId ?? `task:${task.taskId}`,
        environmentId: ref?.environmentId ?? 'local',
        ...(snap?.projectPath ?? ref?.projectPath ?? botSummary?.homePath ? { projectPath: snap?.projectPath ?? ref?.projectPath ?? botSummary?.homePath } : {}),
        ...(snap?.harnessId ?? botSummary?.harnessId ? { harnessId: snap?.harnessId ?? botSummary?.harnessId } : {}),
        ...(snap?.acpAgentId !== undefined ? { acpAgentId: snap.acpAgentId } : botSummary?.acpAgentId !== undefined ? { acpAgentId: botSummary.acpAgentId } : {}),
        ...(snap?.title ? { title: snap.title } : goalText ? { title: goalText } : {}),
        taskId: task.taskId,
        goal: task.goal,
        startedAt: task.createdAt,
        updatedAt: task.updatedAt,
        signal: goalText
          ? { source: 'goal', kind: 'custom', text: goalText }
          : { source: 'thinking', kind: 'thinking' },
      })
    }

    items.sort((a, b) => a.startedAt.localeCompare(b.startedAt))
    return items
  }

  return {
    listForBot,
    dispose: () => {
      stop?.()
      for (const timer of pendingTimers.values()) clearTimeout(timer)
      pendingTimers.clear()
      tracked.clear()
      lastEmitAt.clear()
    },
  }
}
