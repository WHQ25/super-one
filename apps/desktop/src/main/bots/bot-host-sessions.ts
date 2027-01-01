import { HARNESS_CAPABILITIES } from '@superone/shared/harness/harness-capabilities'
import type { BotSessionListItem, BotSessionRole } from '@superone/shared/bot-program'
import { estimateCacheState } from '@superone/runtime/bot'
import { botForNodeSession, getBotRow } from '../db/db-bots'
import { botNodeId, resolveBotNode } from './bot-node'
import { getActiveHomeSessionTurn } from './bot-home-side-effects'
import { getDb } from '../db/database'
import { getBotSessionRole, listBotSessionRoles, mapTaskRow } from '../db/db-bot-home'
import type { SessionManager } from '../session/types'
import { isSessionCompatibleForReuse, resolveEffectiveRuntime, type BotRouterBotMeta } from './bot-router-runtime'
import { redactText } from './bot-redaction'
import { readRecentReactionSummaries } from './bot-review-receipt'
import type { BotService } from './bot-service'

export { runBotDecisionChoose, runBotDecisionBoolean } from './bot-decisions'

export function isBotSessionRowSettled(sessionId: string): boolean {
  try {
    const row = getDb().prepare('SELECT is_settled FROM sessions WHERE id = ?').get(sessionId) as { is_settled?: number } | undefined
    return Number(row?.is_settled) === 1
  } catch {
    return false
  }
}

function readBotSessionContextTokens(sessionId: string, botId: string): number | null {
  try {
    const row = getDb().prepare('SELECT context_tokens FROM sessions WHERE id = ? AND bot_id = ?').get(sessionId, botId) as { context_tokens?: number | null } | undefined
    return typeof row?.context_tokens === 'number' ? row.context_tokens : null
  } catch {
    return null
  }
}

export function createBotHostSessionAccess(deps: {
  bots: BotService
  sessions: SessionManager
  resolveBotMeta: (botId: string) => BotRouterBotMeta | null
  isReview: (botId: string, sessionId: string) => boolean
  listActiveReviews?: (botId: string) => BotSessionListItem[]
  assertCanRun: (botId: string) => void
  readEvidence: (botId: string, sessionId: string) => {
    sessionId: string
    messages: Array<{ role: string; text: string }>
    reactions?: Array<{ emoji: string; count: number; latestAt?: string }>
  } | null
}) {
  const inspectBotSession = (botId: string, sessionId?: string) => {
    const meta = deps.resolveBotMeta(botId)
    if (!meta) return null
    const targetId = sessionId ?? deps.bots.get(botId)?.homeSessionId
    if (!targetId) return null
    const owner = deps.bots.sessionBot(targetId)
    const binding = getBotSessionRole(getDb(), targetId)
    if (!owner && !binding) return null
    if (deps.isReview(botId, targetId)) return null
    if (owner && (owner.bot.id !== botId || owner.review || (owner.role !== 'home' && owner.role !== 'work'))) return null
    if (binding && (binding.botId !== botId || (binding.role !== 'home' && binding.role !== 'work'))) return null
    if (binding?.accessScope && binding.accessScope !== meta.environmentId) return null

    const role = (binding?.role ?? owner?.role ?? 'home') as BotSessionRole
    const settled = Boolean(binding?.settledAt || isBotSessionRowSettled(targetId))
    const harnessId = binding?.harnessId ?? meta.spec.runtime.harnessId
    const supportsFork = meta.environmentId === 'local' && Boolean(harnessId && HARNESS_CAPABILITIES[harnessId]?.supportsFork)
    const defaultRuntime = resolveEffectiveRuntime(meta)
    const runtimeCompatible = role === 'home' && (
      binding
        ? isSessionCompatibleForReuse(binding, {
            botId,
            role: 'home',
            runtime: defaultRuntime,
            accessScope: meta.environmentId,
          })
        : Boolean(owner && owner.bot.id === botId && owner.role === 'home' && meta.environmentId === 'local')
    )
    const eligibleForDispatch = role === 'home' && !settled && runtimeCompatible

    const workSessions = [...activeWorkerParents(botId)]
      .filter(([id, parent]) => parent === targetId && !deps.isReview(botId, id))
      .map(([id]) => id)

    const live = deps.sessions.getSession(targetId)
    const activeTurn = Boolean(getActiveHomeSessionTurn(targetId, meta.environmentId))
    const contextTokens = live?.snapshot?.contextTokens ?? (meta.environmentId === 'local'
      ? readBotSessionContextTokens(targetId, botId)
      : null) ?? 0
    if (!live) {
      const lastActivityAt = binding?.lastUserActivityAt ?? binding?.lastBackgroundActivityAt ?? null
      const cache = estimateCacheState(lastActivityAt)
      return {
        sessionRef: { environmentId: meta.environmentId, sessionId: targetId, projectPath: meta.homePath },
        role,
        busy: activeTurn,
        hasPendingInteractions: false,
        pendingInteractionIds: [],
        contextTokens,
        contextWindow: null,
        contextRatio: null,
        cacheState: cache.state,
        cacheExpiresAt: cache.expiresAt,
        lastActivityAt,
        lastUserActivityAt: binding?.lastUserActivityAt ?? null,
        lastBackgroundActivityAt: binding?.lastBackgroundActivityAt ?? null,
        supportsFork,
        settled,
        eligibleForDispatch,
        workerSessionIds: workSessions,
      }
    }
    const activity = live.activityStatus?.() ?? 'idle'
    const lastMsg = live.snapshot?.messages?.at(-1)
    const lastActivityAt = lastMsg?.createdAt ? new Date(lastMsg.createdAt).toISOString() : (binding?.lastUserActivityAt ?? null)
    const cache = estimateCacheState(lastActivityAt)
    const pendingInteractions = live.getPendingInteractions?.() ?? []
    const pendingInteractionIds = pendingInteractions
      .map((p) => ('request' in p && p.request && typeof p.request === 'object' && 'requestId' in p.request ? String((p.request as { requestId?: unknown }).requestId ?? '') : ''))
      .filter(Boolean)
    return {
      sessionRef: { environmentId: meta.environmentId, sessionId: live.id, projectPath: live.projectPath },
      role,
      busy: activeTurn || (activity !== 'idle' && activity !== 'error'),
      hasPendingInteractions: pendingInteractions.length > 0,
      pendingInteractionIds,
      contextTokens,
      contextWindow: null,
      contextRatio: null,
      cacheState: cache.state,
      cacheExpiresAt: cache.expiresAt,
      lastActivityAt,
      lastUserActivityAt: binding?.lastUserActivityAt ?? null,
      lastBackgroundActivityAt: binding?.lastBackgroundActivityAt ?? null,
      supportsFork,
      settled,
      eligibleForDispatch,
      workerSessionIds: workSessions,
    }
  }

  const idleDuration = (sessionId: string, blocked: Set<string>, timestamps: (string | null | undefined)[]) => {
    if (blocked.has(sessionId) || getActiveHomeSessionTurn(sessionId)) return
    const live = deps.sessions.getSession(sessionId)
    const now = Date.now()
    const blocker = live?.runtimeIdleBlocker?.(now, 0)
    if (blocker && blocker !== 'no runtime') return
    const latest = getDb().prepare(
      'SELECT created_at FROM chat_messages WHERE session_id = ? ORDER BY sort_order DESC LIMIT 1',
    ).get(sessionId) as { created_at: string } | undefined
    const last = Math.max(live?.lastRuntimeActivityAt ?? 0,
      ...[...timestamps, latest?.created_at].flatMap(value => value ? [Date.parse(value)] : []))
    return last > 0 && last <= now ? now - last : undefined
  }

  const canSettle = (botId: string, sessionId: string, minIdleMs: number, readyToSettleAt?: string): boolean => {
    if (!sessionId || typeof sessionId !== 'string' || !Number.isFinite(minIdleMs) || minIdleMs < 0) return false
    deps.assertCanRun(botId)
    const info = inspectBotSession(botId, sessionId)
    if (!info?.eligibleForDispatch || info.sessionRef.environmentId !== 'local' || info.busy ||
        info.hasPendingInteractions || info.workerSessionIds.length) return false
    const binding = getBotSessionRole(getDb(), sessionId)
    if (!binding || binding.botId !== botId || binding.role !== 'home') return false
    if (readyToSettleAt !== undefined && binding.readyToSettleAt !== readyToSettleAt) return false
    const idle = idleDuration(sessionId, blockedSessions(botId), [
      binding.createdAt, binding.readyToSettleAt, binding.lastUserActivityAt, binding.lastBackgroundActivityAt,
    ])
    return idle !== undefined && idle >= minIdleMs
  }

  const listBotSessions = ({
    botId,
    role,
    parentSessionId,
    readyToSettle,
    limit,
  }: {
    botId: string
    role?: string
    parentSessionId?: string
    readyToSettle?: boolean
    limit?: number
  }): BotSessionListItem[] => {
    const db = getDb()
    const targetRole = (role ?? 'home') as BotSessionRole
    if (targetRole === 'review') {
      const maxItems = Math.max(1, Math.min(50, limit ?? 20))
      return (deps.listActiveReviews?.(botId) ?? []).slice(0, maxItems)
    }
    const roles = listBotSessionRoles(db, botId, targetRole)
    const metaForRuntime = deps.resolveBotMeta(botId)
    const local = metaForRuntime?.environmentId === 'local'
    const sessionMeta = new Map<string, { title: string | null; settled: boolean }>()
    if (local) {
      const rows = db.prepare('SELECT id, title, is_settled FROM sessions WHERE bot_id = ?').all(botId) as Array<{ id: string; title: string | null; is_settled: number | null }>
      for (const r of rows) {
        sessionMeta.set(r.id, { title: r.title ?? null, settled: Boolean(r.is_settled) })
      }
    }
    const parents = local ? activeWorkerParents(botId) : new Map<string, string>()
    const workRoles = parents.size ? listBotSessionRoles(db, botId, 'work') : []
    const workersByParent = new Map<string, string[]>()
    for (const w of workRoles) {
      if (w.settledAt) continue
      const parent = parents.get(w.sessionId)
      if (!parent) continue
      const wTitle = sessionMeta.get(w.sessionId)?.title ?? w.title ?? w.sessionId.slice(0, 8)
      const list = workersByParent.get(parent) ?? []
      list.push(wTitle)
      workersByParent.set(parent, list)
    }
    const items: BotSessionListItem[] = []
    const defaultRuntime = metaForRuntime ? resolveEffectiveRuntime(metaForRuntime) : null
    for (const binding of roles) {
      if (readyToSettle && (!binding.readyToSettleAt || binding.settledAt)) continue
      const environmentId = binding.accessScope ?? 'local'
      if (metaForRuntime && environmentId !== metaForRuntime.environmentId) continue
      if (parentSessionId && parents.get(binding.sessionId) !== parentSessionId) continue
      if (
        targetRole === 'home'
        && !binding.settledAt
        && defaultRuntime
        && !isSessionCompatibleForReuse(binding, {
          botId,
          role: 'home',
          runtime: defaultRuntime,
          accessScope: metaForRuntime?.environmentId ?? 'local',
        })
      ) {
        continue
      }
      const live = environmentId === 'local' ? deps.sessions.getSession(binding.sessionId) : null
      const meta = environmentId === 'local' ? sessionMeta.get(binding.sessionId) : undefined
      const harnessId = binding.harnessId ?? metaForRuntime?.spec.runtime.harnessId
      const supportsFork = environmentId === 'local' && Boolean(harnessId && HARNESS_CAPABILITIES[harnessId]?.supportsFork)
      const settled = Boolean(binding.settledAt || meta?.settled)
      if (readyToSettle && settled) continue
      const liveActivity = live?.activityStatus?.() ?? 'idle'
      const busy = live ? (liveActivity !== 'idle' && liveActivity !== 'error') : Boolean(getActiveHomeSessionTurn(binding.sessionId, environmentId))
      const hasPendingInteractions = live ? (live.getPendingInteractions?.().length ?? 0) > 0 : false
      items.push({
        ...(binding.readyToSettleAt ? { readyToSettleAt: binding.readyToSettleAt } : {}),
        sessionId: binding.sessionId,
        botId,
        role: binding.role,
        environmentId: binding.accessScope ?? 'local',
        title: meta?.title ?? binding.title ?? null,
        ...(binding.firstUserText ? { firstUserText: binding.firstUserText } : {}),
        ...(binding.recentUserTexts?.length ? { recentUserTexts: binding.recentUserTexts } : {}),
        ...(binding.summary ? { summary: binding.summary } : {}),
        ...(binding.forkSourceSessionId ? { forkSourceSessionId: binding.forkSourceSessionId } : {}),
        ...(parents.has(binding.sessionId) ? { supervisingParentSessionId: parents.get(binding.sessionId) } : {}),
        settled,
        ...(binding.settledAt !== undefined ? { settledAt: binding.settledAt } : {}),
        busy,
        hasPendingInteractions,
        workerTitles: workersByParent.get(binding.sessionId) ?? [],
        supportsFork,
        lastUserActivityAt: binding.lastUserActivityAt ?? null,
        lastBackgroundActivityAt: binding.lastBackgroundActivityAt ?? null,
        createdAt: binding.createdAt,
      })
    }
    const maxItems = Math.max(1, Math.min(50, limit ?? 20))
    return readyToSettle && limit === undefined ? items : items.slice(0, maxItems)
  }

  const readBotSession = async ({
    botId,
    sessionId,
    roles,
    limit,
    includeFirst,
    checkActivation,
  }: {
    botId: string
    sessionId: string
    roles?: string[]
    limit?: number
    includeFirst?: boolean
    checkActivation?: boolean
  }) => {
    try {
      if (checkActivation) deps.assertCanRun(botId)
      if (typeof sessionId !== 'string') return null
      const maxMessages = Number.isFinite(limit) ? Math.max(1, Math.min(50, Math.floor(limit!))) : 16
      const allowedRoles = roles?.length ? new Set(roles) : new Set(['user', 'assistant'])
      const environmentId = deps.resolveBotMeta(botId)?.environmentId
      if (!environmentId) return null
      if (environmentId !== 'local') {
        const ref = botForNodeSession(environmentId, sessionId)
        const bot = getBotRow(botId)
        if (ref?.botId !== botId || ref.role !== 'home' || !bot || botNodeId(bot) !== environmentId) return null
        const node = await resolveBotNode(bot, environmentId)
        const state = await node.p.sessionState(node.env.connectionId, sessionId)
        if (!state) return null
        const visible = state.transcript.filter((item) =>
          (item.role === 'user' || item.role === 'assistant') && allowedRoles.has(item.role) && item.text.trim())
        const first = includeFirst ? visible.find((item) => item.role === 'user') : null
        return {
          sessionId, role: 'home' as const,
          ...(first ? { firstUserMessage: { role: 'user' as const, text: redactText(first.text).slice(0, 400) } } : {}),
          messages: visible.slice(-maxMessages).map(({ role, text }) => ({ role, text: redactText(text).slice(0, 400) })),
        }
      }
      const evidence = deps.readEvidence(botId, sessionId)
      if (evidence) return evidence
      const owner = deps.bots.sessionBot(sessionId)
      const binding = getBotSessionRole(getDb(), sessionId)
      if (!owner || owner.bot.id !== botId || owner.review || !['home', 'work'].includes(owner.role)
        || (binding && (binding.botId !== botId || (binding.accessScope && binding.accessScope !== 'local')))
        || deps.isReview(botId, sessionId)) return null
      const live = deps.sessions.getSession(sessionId) ?? await deps.sessions.resumeSession(sessionId, { passive: true })
      if (!live?.snapshot?.messages?.length) return null
      const role = binding?.role ?? owner.role
      const allNormalized = live.snapshot.messages
        .filter((msg) => allowedRoles.has(msg.role) && msg.providerId !== 'system')
        .map((msg) => {
          const raw = typeof msg.content === 'string'
            ? msg.content
            : Array.isArray(msg.content)
              ? msg.content.map((part) => (part && typeof part === 'object' && 'text' in part && typeof part.text === 'string' ? part.text : '')).join('\n')
              : ''
          const rawAttachments = Array.isArray((msg as { attachments?: unknown[] }).attachments)
            ? ((msg as { attachments: Array<{ name?: string; mimeType?: string; kind?: string }> }).attachments)
                .map((a) => ({
                  ...(typeof a?.name === 'string' ? { name: a.name } : {}),
                  ...(typeof a?.mimeType === 'string' ? { mimeType: a.mimeType } : {}),
                  ...(typeof a?.kind === 'string' ? { kind: a.kind } : {}),
                }))
            : []
          const text = redactText(raw.trim()).slice(0, 400)
          return {
            role: msg.role,
            text,
            ...(rawAttachments.length > 0 ? { attachments: rawAttachments } : {}),
          }
        })
        .filter((msg) => msg.text.length > 0 || Boolean(msg.attachments?.length))
      if (allNormalized.length === 0) return null
      const firstUser = includeFirst
        ? allNormalized.find((m) => m.role === 'user')
        : undefined
      const messages = allNormalized.slice(-maxMessages)
      const reactions = readRecentReactionSummaries(botId, sessionId)
      return {
        sessionId,
        ...(role ? { role: role as BotSessionRole } : {}),
        ...(binding?.title ? { title: binding.title } : {}),
        settled: Boolean(binding?.settledAt),
        ...(firstUser ? { firstUserMessage: { role: 'user' as const, text: firstUser.text } } : {}),
        messages,
        ...(reactions.length > 0 ? { reactions } : {}),
      }
    } catch {
      return null
    }
  }

  return {
    canSettle,
    inspectBotSession,
    listBotSessions,
    readBotSession,
  }
}

function blockedSessions(botId: string): Set<string> {
  const db = getDb()
  const pending = db.prepare("SELECT owner_id FROM bot_home_interactions WHERE bot_id = ? AND state = 'pending'")
    .all(botId) as { owner_id: string }[]
  const blocked = new Set(pending.map(row => row.owner_id))
  const rows = db.prepare("SELECT * FROM bot_home_tasks WHERE bot_id = ? AND status IN ('open', 'running', 'waiting')")
    .all(botId) as Record<string, unknown>[]
  for (const task of rows.map(mapTaskRow)) {
    if (task.speakerSessionRef) blocked.add(task.speakerSessionRef.sessionId)
    for (const ref of task.sessionRefs) blocked.add(ref.sessionId)
  }
  return blocked
}

// Historical supervisor IDs survive takeover. Only an attached worker belongs
// in a Home session's routing context.
function activeWorkerParents(botId: string): Map<string, string> {
  const rows = getDb().prepare(`
    SELECT s.id, g.parent_session_id AS parent
    FROM sessions s JOIN session_collaboration_grants g ON g.child_session_id = s.id
    WHERE s.bot_id = ? AND s.bot_role = 'work' AND COALESCE(s.bot_control, 'bot') = 'bot'
      AND COALESCE(s.is_settled, 0) = 0 AND COALESCE(g.kind, 'spawn') = 'spawn'
  `).all(botId) as Array<{ id: string; parent: string }>
  return new Map(rows.map(({ id, parent }) => [id, parent]))
}
