import type {
  AskUserQuestionRequest,
  ChatMessage,
  PermissionRequest,
  PlanApprovalRequest,
  UserQuestion,
} from '@superone/shared/agent-types'
import { isAcpProtocolHarness } from '@superone/shared/acp-brand'
import { botPermissionMode, type BotRuntime } from '@superone/shared/bot'
import { isBotHomeId } from '@superone/shared/bot-home'
import type { BotHomeEntry, BotHomeInteraction, BotHomeReadPage } from '@superone/shared/bot-home'
import { parseRemoteProjectKey } from '@superone/shared/remote-resource-key'
import { findCachedBot } from '@/lib/bots-cache'
import { HARNESS_STRATEGIES, seedNewSession } from '@/harness-ui/strategies'
import { useBotHomeStore } from '@/stores/bot-home-store'
import { createDefaultPerSessionState } from '../defaults'
import type { ChatStore, PerSessionState, ProjectState } from '../types'
import { _computeHasPendingInteraction, type ChatStoreSet } from './lifecycle'
import { applyCachedCodexPermissionPreset, toEffortLevel } from './prefs-cache'
import { updatePerSession } from './store-helpers'

const activeSubscriptions = new Map<string, { unsubscribe: () => void }>()
const refreshInFlight = new Map<string, Promise<void>>()
const runtimeSyncInFlight = new Map<string, Promise<void>>()

export function botIdFromHomeSessionId(sessionId: string | null | undefined): string | null {
  if (!sessionId || !isBotHomeId(sessionId)) return null
  return sessionId.slice('bot-home:'.length)
}

function subKey(projectPath: string, botId: string): string {
  return `${projectPath}\0${botId}`
}

function entryToChatMessage(entry: BotHomeEntry, providerId: ChatMessage['providerId']): ChatMessage {
  const isUser = entry.authorKind === 'user'
  const text = entry.status === 'streaming' && entry.progress && !entry.text
    ? entry.progress
    : entry.text
  return {
    id: entry.entryId,
    role: isUser ? 'user' : 'assistant',
    content: [{ type: 'text', text }],
    createdAt: entry.createdAt,
    providerId,
    status: isUser
      ? 'complete'
      : entry.status === 'streaming'
        ? 'streaming'
        : entry.status === 'failed'
          ? 'error'
          : 'complete',
  }
}

function interactionToQuestion(q: BotHomeInteraction): AskUserQuestionRequest {
  const questions: UserQuestion[] = q.questions && q.questions.length > 0
    ? q.questions.map((item) => ({
        question: item.question,
        header: item.header ?? 'Question',
        options: (item.options ?? []).map((opt) => ({
          label: opt.label,
          description: opt.description ?? '',
        })),
        multiSelect: item.multiSelect === true,
      }))
    : [{
        question: q.prompt,
        header: 'Question',
        options: (q.options ?? []).map((label) => ({ label, description: '' })),
        multiSelect: false,
      }]
  return { requestId: q.questionId, questions }
}

export function applyBotRuntimeToSession(
  session: PerSessionState,
  runtime: BotRuntime | undefined,
  context?: { state: ChatStore; project: ProjectState; projectPath: string },
): PerSessionState {
  if (!runtime) return session
  const isRemote = context ? Boolean(parseRemoteProjectKey(context.projectPath)) : false
  const isAcp = isAcpProtocolHarness(runtime.harnessId)
  const targetAcpAgentId = isAcp ? (runtime.acpAgentId ?? session.acpAgentId ?? null) : null
  const harnessChanged = session.sessionProvider !== runtime.harnessId
    || session.preferredProvider !== runtime.harnessId
    || (isAcp && runtime.acpAgentId !== undefined && session.acpAgentId !== targetAcpAgentId)
    || (!isAcp && session.acpAgentId !== null)
  const nextApiProviderId = 'apiProviderId' in runtime ? (runtime.apiProviderId ?? null) : session.apiProviderId
  const nextPermissionMode = botPermissionMode(runtime) ?? session.permissionMode
  const selectionAccess = HARNESS_STRATEGIES[runtime.harnessId].selection
  const currentSelection = selectionAccess.read(session)
  const shouldUpdateModel = Boolean(runtime.model && (harnessChanged || !session.modelUserChosen))
  const nextModel = shouldUpdateModel ? runtime.model! : session.selectedModel
  const parsedEffort = toEffortLevel(runtime.effort)
  const shouldUpdateEffort = Boolean(parsedEffort && (harnessChanged || !session.effortUserChosen))
  const nextEffort = shouldUpdateEffort ? parsedEffort : session.selectedEffort
  const selectionChanged = (shouldUpdateModel && currentSelection.model !== nextModel)
    || (shouldUpdateEffort && currentSelection.effort !== nextEffort)
  if (
    !harnessChanged
    && nextApiProviderId === session.apiProviderId
    && nextPermissionMode === session.permissionMode
    && nextModel === session.selectedModel
    && nextEffort === session.selectedEffort
    && !selectionChanged
  ) {
    return session
  }
  const next: PerSessionState = { ...session }
  if (harnessChanged && context && !isRemote) {
    seedNewSession(next, runtime.harnessId, {
      state: context.state,
      projectPath: context.projectPath,
      project: context.project,
      claudeModels: context.state.harnessResources?.claude?.models ?? [],
    })
  }
  next.sessionProvider = runtime.harnessId
  next.preferredProvider = runtime.harnessId
  next.acpAgentId = isAcp ? (runtime.acpAgentId ?? next.acpAgentId ?? null) : null
  next.apiProviderId = nextApiProviderId
  next.permissionMode = nextPermissionMode
  const selectionChange: { model?: string | null; effort?: string | null } = {}
  if (shouldUpdateModel) {
    next.selectedModel = nextModel
    selectionChange.model = nextModel
  }
  if (shouldUpdateEffort) {
    next.selectedEffort = nextEffort
    selectionChange.effort = nextEffort
  }
  if (selectionChange.model !== undefined || selectionChange.effort !== undefined) {
    Object.assign(next, selectionAccess.patch(selectionChange))
  }
  return next
}

export function projectBotHomePageToSession(
  prev: PerSessionState,
  page: BotHomeReadPage,
  runtime?: BotRuntime,
): Partial<PerSessionState> {
  const synced = runtime ? applyBotRuntimeToSession(prev, runtime) : prev
  const providerId = runtime?.harnessId ?? synced.sessionProvider ?? synced.preferredProvider ?? 'claude'
  const entryIds = new Set(page.entries.map((e) => e.entryId))
  const projected = page.entries.map((e) => entryToChatMessage(e, providerId))
  const failedLocals = prev.messages.filter(
    (m) => m.role === 'user' && m.metadata?.sendFailure && !entryIds.has(m.id),
  )
  const messages = failedLocals.length > 0 ? [...projected, ...failedLocals] : projected

  const pendingPermissions: PermissionRequest[] = []
  let pendingPlanApproval: PlanApprovalRequest | null = null
  let pendingQuestion: AskUserQuestionRequest | null = null

  for (const item of page.pendingInteractions) {
    if (item.state !== 'pending') continue
    if (item.interactionKind === 'permission') {
      pendingPermissions.push({
        requestId: item.questionId,
        toolName: item.toolName ?? 'Bot Action',
        input: {},
        decisionReason: item.prompt,
        allowAlwaysAllow: false,
      })
    } else if (item.interactionKind === 'plan_approval' && !pendingPlanApproval) {
      pendingPlanApproval = {
        requestId: item.questionId,
        planContent: item.prompt,
        planFilePath: '',
        allowedPrompts: [],
      }
    } else if (!pendingQuestion) {
      pendingQuestion = interactionToQuestion(item)
    }
  }

  const hasStreaming = page.entries.some((e) => e.authorKind !== 'user' && e.status === 'streaming')
  const hasActiveTask = page.tasks.some((t) => t.status === 'running' || t.status === 'waiting')
  const lastAssistant = [...messages].reverse().find((m) => m.role === 'assistant')

  return {
    ...(runtime ? {
      sessionProvider: synced.sessionProvider,
      preferredProvider: synced.preferredProvider,
      acpAgentId: synced.acpAgentId,
      apiProviderId: synced.apiProviderId,
      permissionMode: synced.permissionMode,
      selectedModel: synced.selectedModel,
      selectedCodexModel: synced.selectedCodexModel,
      selectedEffort: synced.selectedEffort,
      selectedCodexReasoningEffort: synced.selectedCodexReasoningEffort,
    } : {}),
    messages,
    pendingPermissions,
    pendingPlanApproval,
    pendingQuestion,
    status: hasStreaming || hasActiveTask ? 'streaming' : 'idle',
    awaitingAssistantReply: hasActiveTask && !hasStreaming,
    lastAssistantMessageId: lastAssistant?.id ?? null,
    _historyHydrated: true,
    session: null,
  }
}

export function ensureBotHomeStub(
  project: ProjectState,
  projectPath: string,
  sessionId: string,
  state?: ChatStore,
  runtimeOverride?: BotRuntime,
): PerSessionState {
  const botId = botIdFromHomeSessionId(sessionId)
  const runtime = runtimeOverride ?? (botId ? findCachedBot(botId)?.spec.runtime : undefined)
  const context = state ? { state, project, projectPath } : undefined
  const existing = project._sessions[sessionId]
  if (existing) return runtime ? applyBotRuntimeToSession(existing, runtime, context) : existing
  const stub = applyCachedCodexPermissionPreset(projectPath, createDefaultPerSessionState())
  stub.cwd = projectPath
  stub._historyHydrated = false
  return runtime ? applyBotRuntimeToSession(stub, runtime, context) : stub
}

async function fetchBotRuntime(
  botId: string,
  botsApi: NonNullable<typeof window.app>['bots'],
): Promise<BotRuntime | undefined> {
  if (typeof botsApi?.list === 'function') {
    try {
      const bots = await botsApi.list()
      return bots.find((item) => item.id === botId)?.spec.runtime
    } catch {
      return findCachedBot(botId, botsApi)?.spec.runtime
    }
  }
  return findCachedBot(botId, botsApi)?.spec.runtime
}

export async function syncBotHomeRuntime(
  set: ChatStoreSet,
  get: () => ChatStore,
  projectPath: string,
  sessionId: string,
): Promise<void> {
  const botId = botIdFromHomeSessionId(sessionId)
  const botsApi = window.app?.bots
  if (!botId || !botsApi) return
  const key = subKey(projectPath, botId)
  const existingFlight = runtimeSyncInFlight.get(key)
  if (existingFlight) return existingFlight
  const run = (async () => {
    const runtime = await fetchBotRuntime(botId, botsApi)
    if (!runtime) return
    useBotHomeStore.getState().setRuntime(botId, runtime)
    set((s) => {
      const proj = s.projectSessions[projectPath]
      const current = proj?._sessions[sessionId]
      if (!proj || !current) return {}
      const synced = applyBotRuntimeToSession(current, runtime, { state: s, project: proj, projectPath })
      if (synced === current) return {}
      return {
        projectSessions: {
          ...s.projectSessions,
          [projectPath]: {
            ...proj,
            _sessions: { ...proj._sessions, [sessionId]: synced },
          },
        },
      }
    })
  })()
  runtimeSyncInFlight.set(key, run)
  try {
    await run
  } finally {
    if (runtimeSyncInFlight.get(key) === run) runtimeSyncInFlight.delete(key)
  }
}

export async function refreshBotHomeSession(
  set: ChatStoreSet,
  get: () => ChatStore,
  projectPath: string,
  sessionId: string,
): Promise<void> {
  const botId = botIdFromHomeSessionId(sessionId)
  const botsApi = window.app?.bots
  if (!botId || !botsApi?.homeOpen || !botsApi?.homeRead) return
  const key = subKey(projectPath, botId)
  const existingFlight = refreshInFlight.get(key)
  if (existingFlight) return existingFlight

  const run = (async () => {
    try {
      const [opened, page, listedRuntime] = await Promise.all([
        botsApi.homeOpen!(botId),
        botsApi.homeRead!({ botId, limit: 100 }),
        fetchBotRuntime(botId, botsApi),
      ])
      const snapshot = useBotHomeStore.getState().upsertSnapshot(botId, opened, page, listedRuntime)
      const runtime = snapshot.runtime ?? undefined
      const changeSeq = snapshot.latestChangeSeq
      set((s) => {
        const proj = s.projectSessions[projectPath]
        if (!proj) return {}
        const prev = proj._sessions[sessionId] ?? ensureBotHomeStub(proj, projectPath, sessionId, s, runtime)
        const nextUpdate = updatePerSession(
          {
            ...s,
            projectSessions: {
              ...s.projectSessions,
              [projectPath]: {
                ...proj,
                _sessions: { ...proj._sessions, [sessionId]: prev },
              },
            },
          },
          projectPath,
          sessionId,
          (sess) => {
            const synced = runtime
              ? applyBotRuntimeToSession(sess, runtime, { state: s, project: proj, projectPath })
              : sess
            return {
              ...synced,
              ...projectBotHomePageToSession(synced, page, runtime),
            }
          },
        )
        const updatedProj = (nextUpdate.projectSessions ?? s.projectSessions)[projectPath]
        if (!updatedProj) return nextUpdate
        return {
          projectSessions: {
            ...(nextUpdate.projectSessions ?? s.projectSessions),
            [projectPath]: {
              ...updatedProj,
              hasPendingInteraction: _computeHasPendingInteraction(updatedProj),
            },
          },
        }
      })
      const lastPos = page.entries.at(-1)?.position ?? 0
      const knownReadPos = snapshot.readPosition
      const cachedUnread = findCachedBot(botId, botsApi)?.unread ?? 0
      if ((lastPos > knownReadPos || opened.unreadCount > 0 || cachedUnread > 0) && botsApi.homeMarkRead) {
        useBotHomeStore.getState().markReadLocally(botId, lastPos, changeSeq)
        void botsApi.homeMarkRead({ botId, position: lastPos, changeSeq }).catch(() => undefined)
      }
    } catch (err) {
      console.warn('[bot-home-session] refresh failed:', err)
    }
  })()

  refreshInFlight.set(key, run)
  try {
    await run
  } finally {
    if (refreshInFlight.get(key) === run) refreshInFlight.delete(key)
  }
}

export function subscribeBotHomeSession(
  set: ChatStoreSet,
  get: () => ChatStore,
  projectPath: string,
  sessionId: string,
): void {
  const botId = botIdFromHomeSessionId(sessionId)
  const botsApi = window.app?.bots
  if (!botId || !botsApi?.onHomeChanged) return
  const key = subKey(projectPath, botId)
  if (activeSubscriptions.has(key)) return
  const entry = { unsubscribe: () => {} }
  const stopHomeChanged = botsApi.onHomeChanged((changedBotId) => {
    if (changedBotId !== botId) return
    const proj = get().projectSessions[projectPath]
    if (!proj?._sessions[sessionId]) return
    if (botsApi.homeSubscribe) {
      const afterChangeSeq = useBotHomeStore.getState().byBotId[botId]?.latestChangeSeq ?? 0
      void botsApi.homeSubscribe({ botId, afterChangeSeq }).then((res) => {
        if (res.resyncRequired || res.events.length > 0) {
          void refreshBotHomeSession(set, get, projectPath, sessionId)
        }
      }).catch(() => {
        void refreshBotHomeSession(set, get, projectPath, sessionId)
      })
    } else {
      void refreshBotHomeSession(set, get, projectPath, sessionId)
    }
  })
  const stopBotsChanged = typeof botsApi.onChanged === 'function'
    ? botsApi.onChanged(() => {
        const proj = get().projectSessions[projectPath]
        if (!proj?._sessions[sessionId]) return
        void syncBotHomeRuntime(set, get, projectPath, sessionId)
      })
    : () => {}
  entry.unsubscribe = () => {
    stopHomeChanged()
    stopBotsChanged()
  }
  activeSubscriptions.set(key, entry)
}

export function unsubscribeBotHomeSession(projectPath: string, sessionId: string): void {
  const botId = botIdFromHomeSessionId(sessionId)
  if (!botId) return
  const key = subKey(projectPath, botId)
  const existing = activeSubscriptions.get(key)
  if (!existing) return
  existing.unsubscribe()
  activeSubscriptions.delete(key)
}
