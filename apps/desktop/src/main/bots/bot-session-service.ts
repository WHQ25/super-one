import { randomUUID } from 'node:crypto'
import { type BotRole, type BotSpec } from '@superone/shared/bot'
import type { ChatMessage, HarnessId } from '@superone/shared/agent-types'
import { baseSessionProviderId } from '@superone/shared/session-provider-definitions'
import { botHomeIdFor, type BotHomeId } from '@superone/shared/bot-home'
import { getDb } from '../db/database'
import { getBotSessionRole, listBotSessionRoles, markBotSessionRoleSettled, saveBotSessionRole } from '../db/db-bot-home'
import { computeRuntimeRevision } from './bot-router-runtime'
import {
  botForSession,
  botIdForProjectPath,
  getBotRow,
  markBotSession,
  newestBotSessionId,
  seedBotSessionLaunch,
  type BotRow,
} from '../db/db-bots'
import { createSession as insertSessionRow } from '../db/db-sessions'
import { botNodeId } from './bot-node'
import { notifyBotList } from '../session/session-list-watch'
import log from '../logger'

interface LiveSession {
  isStreaming(): boolean
  interrupt?(): Promise<unknown>
  getPendingInteractions(): unknown[]
  markSeen?(): void
  readonly projectPath?: string
  readonly snapshot?: { messages: readonly ChatMessage[] }
}

export interface BotServiceDeps {
  onCreated?: (row: BotRow) => void
  beforeRotate?: (botId: string, homeSessionId: string) => void
  /** A harness change keeps the bot's own MCP servers: copied into the new harness's project config. */
  onHarnessChange?: (homePath: string, from: HarnessId, to: HarnessId) => void
  /**
   * A bot is being deleted: its work sessions leave its Home Thread (their
   * spawn grants), so the kept ones list as sessions of their own.
   */
  detachWorkSessions?: (sessionIds: string[]) => Promise<void> | void
  /** The home was deleted with its checkouts: drop their worktree registrations from the bot's repositories. */
  onHomeRemoved?: (spec: BotSpec) => void
  /** The bot is gone for good: so are the sign-ins in the browser profile that was its own. */
  clearBrowserProfile?: (profileId: string) => Promise<void>
  /** After a rotation: the old thread's work sessions, messages and read positions move to the new one. */
  afterRotate?: (botId: string, from: string, to: string) => void
  superoneHome: () => string
  isEnabled: () => boolean
  isHarnessDisabled?: (harnessId: HarnessId) => boolean
  /** The harness a new main bot runs on. */
  defaultHarness: () => HarnessId
  getSession: (sessionId: string) => LiveSession | null
  disposeSession: (sessionId: string) => Promise<void>
  sendToSession?: (sessionId: string, content: string, clientMessageId: string) => Promise<void>
  /** A pause interrupted these work sessions of the bot: nothing else tells whoever started them. */
  onWorkSessionsStopped?: (bot: BotRow, sessionIds: string[]) => void
  /** A bot may run again (resumed): deliver what was held for its sessions and re-offer what its work sessions wait for. */
  onResumed?: (botId: string, workSessionIds: string[]) => void
}

/** The computer a bot moved away from, and how many of its routines were removed there (a sandbox is stopped with its routines in it). */
export interface BotLeftComputer {
  computer: BotSpec['computer']['kind']
  routines?: number
}

export interface BotHomeThread {
  botId: string
  sessionId: string
  projectPath: string
}

export interface BotHomeForwardResult {
  botId: string
  sessionId: string | null
  projectPath: string
  entryId?: string
  requestId?: string
}

export interface BotLifecycleListener {
  onBotCreated?: (info: { bot: BotRow; configRevision: string }) => void
  onBotUpdated?: (info: { bot: BotRow; changedFields: string[]; configRevision: string }) => void
  onBotPaused?: (info: { bot: BotRow; pausedAt: string }) => void
  onBotResumed?: (info: { bot: BotRow; pausedAt: string; resumedAt: string; pauseDurationMs: number }) => void
  onBotArchived?: (info: { bot: BotRow; archivedAt: string }) => void
  onBotRestored?: (info: { bot: BotRow; archivedAt: string; restoredAt: string; archiveDurationMs: number; configRevision: string }) => void
  onBotPurged?: (info: { botId: string }) => void
  forwardHome?: (input: { botId: string; content: string }) => Promise<{ sessionId: string | null; entryId: string; requestId: string }>
  onSessionCreated?: (info: {
    bot: BotRow
    sessionId: string
    role: BotRole
    reason: 'initial' | 'new' | 'fork' | 'replace' | 'work' | 'routine' | 'room' | 'voice' | 'restore'
    forkSourceSessionId?: string
    supervisingParentSessionId?: string
    predecessorSessionId?: string
  }) => void
  onSessionControlChanged?: (info: {
    botId: string
    sessionId: string
    previousController: 'bot' | 'user'
    newController: 'bot' | 'user'
    previousParentSessionId: string | null
    newParentSessionId: string | null
    reason: 'takeover' | 'handback' | 'replace' | 'detach'
  }) => void
}

export class BotSessionService {
  private readonly reviewSessions = new Set<string>()
  protected lifecycleListener: BotLifecycleListener | null = null

  constructor(protected readonly deps: BotServiceDeps) {}

  setLifecycleListener(listener: BotLifecycleListener | null): void {
    this.lifecycleListener = listener
  }

  markReviewSession(sessionId: string, review: boolean): void {
    if (review) this.reviewSessions.add(sessionId)
    else this.reviewSessions.delete(sessionId)
  }

  createHomeSession(
    botId: string,
    opts?: {
      title?: string
      forkSourceSessionId?: string
      reason?: 'initial' | 'new' | 'fork' | 'replace' | 'restore'
      predecessorSessionId?: string
    },
  ): BotHomeThread & { homeId: BotHomeId } {
    const row = this.requireLocalBot(botId)
    const hadAnyHome = listBotSessionRoles(getDb(), row.id, 'home').length > 0 || Boolean(newestBotSessionId(row.id, 'home'))
    const reason = opts?.reason ?? (opts?.forkSourceSessionId ? 'fork' : hadAnyHome ? 'new' : 'initial')
    const sessionId = this.createBotSession(row, 'home', opts?.title, { emitEvent: false })
    saveBotSessionRole(getDb(), {
      sessionId,
      botId: row.id,
      role: 'home',
      ...(opts?.forkSourceSessionId ? { forkSourceSessionId: opts.forkSourceSessionId } : {}),
      ...(opts?.predecessorSessionId ? { predecessorSessionId: opts.predecessorSessionId } : {}),
      runtimeConfigId: 'default',
      ...(row.spec?.runtime ? {
        runtimeRevision: computeRuntimeRevision({
          harnessId: row.spec.runtime.harnessId,
          providerId: row.spec.runtime.apiProviderId ?? undefined,
          model: row.spec.runtime.model,
          effort: row.spec.runtime.effort,
          options: row.spec.runtime.options,
          serviceTier: row.spec.runtime.serviceTier,
          permissionMode: row.spec.runtime.permissionMode,
          sandboxMode: row.spec.runtime.sandboxMode,
        }),
      } : {}),
      harnessId: row.spec?.runtime.harnessId,
      providerId: row.spec?.runtime.apiProviderId ?? undefined,
      modelId: row.spec?.runtime.model,
      accessScope: 'local',
      title: opts?.title ?? row.name,
      createdAt: new Date().toISOString(),
    })
    notifyBotList()
    try {
      this.lifecycleListener?.onSessionCreated?.({
        bot: row,
        sessionId,
        role: 'home',
        reason,
        ...(opts?.forkSourceSessionId ? { forkSourceSessionId: opts.forkSourceSessionId } : {}),
        ...(opts?.predecessorSessionId ? { predecessorSessionId: opts.predecessorSessionId } : {}),
      })
    } catch (err) {
      log.warn('[bots] onSessionCreated listener failed: %s', String(err))
    }
    return { botId, homeId: botHomeIdFor(botId), sessionId, projectPath: row.homePath! }
  }

  ensureHomeThread(botId: string): BotHomeThread & { homeId: BotHomeId } {
    const row = this.requireLocalBot(botId)
    const active = listBotSessionRoles(getDb(), botId, 'home').find((r) => !r.settledAt)
    const sessionId = active?.sessionId ?? newestBotSessionId(botId, 'home')
    return sessionId ? { botId, homeId: botHomeIdFor(botId), sessionId, projectPath: row.homePath! } : this.createHomeSession(botId)
  }

  rotateHome(botId: string): BotHomeThread & { homeId: BotHomeId } {
    const row = this.requireLocalBot(botId)
    const previous = newestBotSessionId(botId, 'home')
    if (previous) {
      try { this.deps.beforeRotate?.(botId, previous) } catch (err) { log.warn('[bots] review before rotation failed: %s', String(err)) }
    }
    const movedWorkers = previous
      ? listBotSessionRoles(getDb(), row.id, 'work')
          .filter((r) => r.supervisingParentSessionId === previous && !r.settledAt)
          .map((r) => r.sessionId)
      : []
    const sessionId = this.createBotSession(row, 'home', undefined, { emitEvent: false })
    saveBotSessionRole(getDb(), {
      sessionId,
      botId: row.id,
      role: 'home',
      ...(previous ? { predecessorSessionId: previous } : {}),
      runtimeConfigId: 'default',
      ...(row.spec?.runtime ? {
        runtimeRevision: computeRuntimeRevision({
          harnessId: row.spec.runtime.harnessId,
          providerId: row.spec.runtime.apiProviderId ?? undefined,
          model: row.spec.runtime.model,
          effort: row.spec.runtime.effort,
          options: row.spec.runtime.options,
          serviceTier: row.spec.runtime.serviceTier,
          permissionMode: row.spec.runtime.permissionMode,
          sandboxMode: row.spec.runtime.sandboxMode,
        }),
      } : {}),
      harnessId: row.spec?.runtime.harnessId,
      providerId: row.spec?.runtime.apiProviderId ?? undefined,
      modelId: row.spec?.runtime.model,
      accessScope: 'local',
      title: row.name,
      createdAt: new Date().toISOString(),
    })
    if (previous) {
      markBotSessionRoleSettled(getDb(), previous, { reason: 'replaced', successorSessionId: sessionId })
      for (const workerId of movedWorkers) {
        saveBotSessionRole(getDb(), {
          sessionId: workerId,
          botId: row.id,
          role: 'work',
          supervisingParentSessionId: sessionId,
          createdAt: new Date().toISOString(),
        })
      }
      try { this.deps.afterRotate?.(botId, previous, sessionId) } catch (err) { log.warn('[bots] moving work sessions to the new Home Thread failed: %s', String(err)) }
    }
    notifyBotList()
    try {
      this.lifecycleListener?.onSessionCreated?.({
        bot: row,
        sessionId,
        role: 'home',
        reason: previous ? 'replace' : 'initial',
        ...(previous ? { predecessorSessionId: previous } : {}),
      })
      if (previous) {
        for (const workerId of movedWorkers) {
          this.lifecycleListener?.onSessionControlChanged?.({
            botId: row.id,
            sessionId: workerId,
            previousController: 'bot',
            newController: 'bot',
            previousParentSessionId: previous,
            newParentSessionId: sessionId,
            reason: 'replace',
          })
        }
      }
    } catch (err) {
      log.warn('[bots] rotateHome lifecycle listener failed: %s', String(err))
    }
    return { botId, homeId: botHomeIdFor(botId), sessionId, projectPath: row.homePath! }
  }

  recordWorkSessionCreated(input: {
    bot: BotRow
    sessionId: string
    parentSessionId?: string
    title?: string
    harnessId?: HarnessId
    providerId?: string
    modelId?: string
  }): void {
    const now = new Date().toISOString()
    saveBotSessionRole(getDb(), {
      sessionId: input.sessionId,
      botId: input.bot.id,
      role: 'work',
      ...(input.parentSessionId ? { supervisingParentSessionId: input.parentSessionId } : {}),
      ...(input.harnessId ? { harnessId: input.harnessId as BotSpec['runtime']['harnessId'] } : {}),
      ...(input.providerId ? { providerId: input.providerId } : {}),
      ...(input.modelId ? { modelId: input.modelId } : {}),
      accessScope: 'local',
      ...(input.title ? { title: input.title } : {}),
      createdAt: now,
    })
    try {
      this.lifecycleListener?.onSessionCreated?.({
        bot: input.bot,
        sessionId: input.sessionId,
        role: 'work',
        reason: 'work',
        ...(input.parentSessionId ? { supervisingParentSessionId: input.parentSessionId } : {}),
      })
    } catch (err) {
      log.warn('[bots] recordWorkSessionCreated listener failed: %s', String(err))
    }
  }

  createBotSession(
    row: BotRow,
    role: BotRole,
    title?: string,
    opts?: { emitEvent?: boolean; supervisingParentSessionId?: string; isReview?: boolean },
  ): string {
    if (!row.spec || !row.homePath) throw new Error(`Bot not found: ${row.id}`)
    if (botNodeId(row)) throw onNode(row)
    const sessionId = randomUUID()
    const { runtime } = row.spec
    insertSessionRow(row.homePath, sessionId, title ?? row.name, false, undefined, undefined, baseSessionProviderId(runtime.harnessId, runtime.acpAgentId))
    markBotSession(sessionId, { botId: row.id, role })
    seedBotSessionLaunch(sessionId, runtime)
    if (opts?.emitEvent !== false && !opts?.isReview && role !== 'review') {
      const reason = role === 'work'
        ? 'work'
        : role === 'run'
          ? 'routine'
          : role === 'room'
            ? 'room'
            : role === 'voice'
              ? 'voice'
              : 'new'
      try {
        this.lifecycleListener?.onSessionCreated?.({
          bot: row,
          sessionId,
          role,
          reason,
          ...(opts?.supervisingParentSessionId ? { supervisingParentSessionId: opts.supervisingParentSessionId } : {}),
        })
      } catch (err) {
        log.warn('[bots] onSessionCreated listener failed: %s', String(err))
      }
    }
    return sessionId
  }

  sessionBot(sessionId: string, projectPath?: string): { bot: BotRow; role: BotRole; review?: true } | null {
    if (this.reviewSessions.has(sessionId)) {
      const path = projectPath ?? this.deps.getSession(sessionId)?.projectPath
      const botId = path ? botIdForProjectPath(path) : null
      const bot = botId ? getBotRow(botId) : null
      return bot ? { bot, role: 'review', review: true } : null
    }
    try {
      const persistedRole = getBotSessionRole(getDb(), sessionId)
      if (persistedRole) {
        const bot = getBotRow(persistedRole.botId)
        if (!bot) return null
        return {
          bot,
          role: persistedRole.role,
          ...(persistedRole.role === 'review' ? { review: true as const } : {}),
        }
      }
    } catch { /* Continue with the session ownership fallback. */ }
    const ref = botForSession(sessionId)
    if (ref) {
      const bot = getBotRow(ref.botId)
      return bot ? { bot, role: ref.role } : null
    }
    const path = projectPath ?? this.deps.getSession(sessionId)?.projectPath
    const botId = path ? botIdForProjectPath(path) : null
    const bot = botId ? getBotRow(botId) : null
    return bot ? { bot, role: 'home' } : null
  }

  claimSession(sessionId: string, projectPath: string): void {
    if (botForSession(sessionId)) return
    try {
      const persistedRole = getBotSessionRole(getDb(), sessionId)
      if (persistedRole) {
        markBotSession(sessionId, { botId: persistedRole.botId, role: persistedRole.role })
        return
      }
    } catch { /* Continue with the session ownership fallback. */ }
    const botId = botIdForProjectPath(projectPath)
    if (!botId) return
    markBotSession(sessionId, { botId, role: 'home' })
    notifyBotList()
  }

  /** Sessions this desktop runs itself: a bot on a node has none here. */
  private requireLocalBot(botId: string): BotRow {
    const row = this.requireBot(botId)
    if (botNodeId(row)) throw onNode(row)
    return row
  }

  protected requireBot(botId: string): BotRow {
    const row = getBotRow(botId)
    if (!row?.spec || !row.homePath) throw new Error(`Bot not found: ${botId}`)
    return row
  }
}

function onNode(row: BotRow): Error {
  const where = row.spec?.computer.kind === 'sandbox' ? 'in a sandbox' : 'on a paired machine'
  return Object.assign(new Error(`${row.name} runs ${where}; this works only for bots on this machine.`), { code: 'failed_precondition' })
}
