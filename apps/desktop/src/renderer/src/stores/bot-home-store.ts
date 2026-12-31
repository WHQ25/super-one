import { create } from 'zustand'
import { isAcpProtocolHarness } from '@superone/shared/acp-brand'
import type { PermissionMode, SandboxMode } from '@superone/shared/agent-types'
import type { BotRuntime, BotSummary } from '@superone/shared/bot'
import type {
  BotActiveSessionActivity,
  BotHomeEntry,
  BotHomeInteraction,
  BotHomeOpenResult,
  BotHomeReadPage,
  BotHomeSuggestionRecord,
  BotTaskRecord,
} from '@superone/shared/bot-home'
import type { SessionSettingsPatch } from '@superone/shared/environment/session-requests'

export interface BotHomeSnapshot {
  botId: string
  projectPath: string | null
  runtime: BotRuntime | null
  entries: BotHomeEntry[]
  tasks: BotTaskRecord[]
  activeActivities: BotActiveSessionActivity[]
  pendingInteractions: BotHomeInteraction[]
  suggestions: BotHomeSuggestionRecord[]
  activeRevision: string | null
  lastWorkingRevision: string | null
  unreadCount: number
  readPosition: number
  latestChangeSeq: number
  hasMore: boolean
  nextBeforePosition: number | null
}

interface BotHomeStoreState {
  byBotId: Record<string, BotHomeSnapshot>
  upsertSnapshot: (
    botId: string,
    opened: BotHomeOpenResult,
    page: BotHomeReadPage,
    fallbackRuntime?: BotRuntime,
  ) => BotHomeSnapshot
  setRuntime: (botId: string, runtime: BotRuntime) => void
  setActiveActivities: (botId: string, activeActivities: BotActiveSessionActivity[]) => void
  markReadLocally: (botId: string, position: number, changeSeq: number) => void
  clearBot: (botId: string) => void
}

export const useBotHomeStore = create<BotHomeStoreState>((set) => ({
  byBotId: {},
  upsertSnapshot: (botId, opened, page, fallbackRuntime) => {
    let next!: BotHomeSnapshot
    set((state) => {
      const prev = state.byBotId[botId]
      const latestChangeSeq = Math.max(opened.latestChangeSeq, page.snapshotChangeSeq, prev?.latestChangeSeq ?? 0)
      const readPosition = Math.max(opened.readPosition, prev?.readPosition ?? 0)
      next = {
        botId,
        projectPath: page.home.projectPath || opened.home.projectPath || prev?.projectPath || null,
        runtime: page.runtime ?? opened.runtime ?? fallbackRuntime ?? prev?.runtime ?? null,
        entries: page.entries,
        tasks: page.tasks,
        activeActivities: page.activeActivities ?? opened.activeActivities ?? prev?.activeActivities ?? [],
        pendingInteractions: page.pendingInteractions,
        suggestions: page.suggestions ?? [],
        activeRevision: opened.activeRevision,
        lastWorkingRevision: opened.lastWorkingRevision,
        unreadCount: opened.unreadCount,
        readPosition,
        latestChangeSeq,
        hasMore: page.hasMore,
        nextBeforePosition: page.nextBeforePosition,
      }
      return { byBotId: { ...state.byBotId, [botId]: next } }
    })
    return next
  },
  setRuntime: (botId, runtime) => set((state) => {
    const prev = state.byBotId[botId]
    if (!prev) return state
    return { byBotId: { ...state.byBotId, [botId]: { ...prev, runtime } } }
  }),
  setActiveActivities: (botId, activeActivities) => set((state) => {
    const prev = state.byBotId[botId]
    if (!prev) return state
    return { byBotId: { ...state.byBotId, [botId]: { ...prev, activeActivities } } }
  }),
  markReadLocally: (botId, position, changeSeq) => set((state) => {
    const prev = state.byBotId[botId]
    if (!prev) return state
    return {
      byBotId: {
        ...state.byBotId,
        [botId]: {
          ...prev,
          readPosition: Math.max(prev.readPosition, position),
          latestChangeSeq: Math.max(prev.latestChangeSeq, changeSeq),
          unreadCount: 0,
        },
      },
    }
  }),
  clearBot: (botId) => set((state) => {
    if (!state.byBotId[botId]) return state
    const next = { ...state.byBotId }
    delete next[botId]
    return { byBotId: next }
  }),
}))

export function buildBotRuntimeFromSettingsPatch(
  current: BotRuntime,
  patch: SessionSettingsPatch,
): BotRuntime | null {
  const next: BotRuntime = { ...current }
  let changed = false
  if ('model' in patch) {
    const value = patch.model ?? undefined
    if (next.model !== value) {
      if (value) next.model = value
      else delete next.model
      changed = true
    }
  }
  const effortValue = 'effort' in patch
    ? (patch.effort ?? undefined)
    : ('mode' in patch && isAcpProtocolHarness(current.harnessId) ? (patch.mode ?? undefined) : undefined)
  if ('effort' in patch || ('mode' in patch && isAcpProtocolHarness(current.harnessId))) {
    if (next.effort !== effortValue) {
      if (effortValue) next.effort = effortValue
      else delete next.effort
      changed = true
    }
  }
  if ('permissionMode' in patch && patch.permissionMode) {
    const value = patch.permissionMode as PermissionMode
    if (next.permissionMode !== value) {
      next.permissionMode = value
      changed = true
    }
  }
  if ('sandboxMode' in patch) {
    const value = (patch.sandboxMode ?? undefined) as SandboxMode | undefined
    if (next.sandboxMode !== value) {
      if (value) next.sandboxMode = value
      else delete next.sandboxMode
      changed = true
    }
  }
  if ('apiProviderId' in patch) {
    const value = patch.apiProviderId ?? null
    if (next.apiProviderId !== value) {
      next.apiProviderId = value
      changed = true
    }
  }
  return changed ? next : null
}

const runtimeUpdateQueues = new Map<string, Promise<unknown>>()

export async function updateBotRuntimeFromSettingsPatch(
  botId: string,
  patch: SessionSettingsPatch,
): Promise<{ sandboxMode?: string | null } | null> {
  const botsApi = window.app?.bots
  if (!botsApi?.list || !botsApi?.update) return null
  const prev = runtimeUpdateQueues.get(botId) ?? Promise.resolve()
  const task = prev.catch(() => undefined).then(async () => {
    const bots: BotSummary[] = await botsApi.list()
    const bot = bots.find((item) => item.id === botId)
    if (!bot) return null
    const nextRuntime = buildBotRuntimeFromSettingsPatch(bot.spec.runtime, patch)
    if (!nextRuntime) return { sandboxMode: bot.spec.runtime.sandboxMode ?? null }
    const updated = await botsApi.update({
      id: bot.id,
      spec: { ...bot.spec, runtime: nextRuntime },
    })
    useBotHomeStore.getState().setRuntime(botId, updated.spec.runtime)
    return { sandboxMode: updated.spec.runtime.sandboxMode ?? null }
  })
  runtimeUpdateQueues.set(botId, task)
  try {
    return await task
  } finally {
    if (runtimeUpdateQueues.get(botId) === task) runtimeUpdateQueues.delete(botId)
  }
}
