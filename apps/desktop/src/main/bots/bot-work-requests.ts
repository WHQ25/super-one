/**
 * A work session's requests go to its parent bot (docs/features/bots.md
 * §Repositories and work sessions). While the bot controls the session, a
 * tool permission prompt, a question or a plan it raises becomes a turn of
 * the session that started it, which answers with `work_session_answer`. The
 * request stays open in the work session all along, so the user can answer
 * it too; once the user takes the session over, its requests are the user's.
 */

import { relative, resolve, sep } from 'node:path'
import type { AgentEvent } from '@superone/shared/agent-types'
import { delegableWorkRequest, summarizeWorkRequest, workQuestionAnswers, workRequestTurnText, type WorkRequestSummary } from '@superone/shared/bot-work-requests'
import { getBotSessionControl, type BotRow } from '../db-bots'
import log from '../logger'
import { collaborationStore } from '../session/collaboration-mailbox'
import { sessionTitle } from '../session/collaboration-host'
import { runHostReaction } from '../session/control-context'
import type { SessionManager } from '../session/types'
import type { BotService } from './bot-service'

export interface BotWorkRequestsDeps {
  sessions: Pick<SessionManager, 'getSession' | 'onAny'>
  bots: BotService
  /** Queue a host turn for `sessionId`; `notificationId` deduplicates it. */
  wake(sessionId: string, notificationId: string, text: string): void
  /** Withdraw queued turns of `sessionId` whose id starts with `prefix`. */
  cancelWakes(sessionId: string, prefix: string): void
}

export interface WorkAnswerInput {
  sessionId: string
  requestId: string
  decision?: 'allow' | 'deny'
  reason?: string
  answers?: readonly string[]
}

export type WorkAnswerResult =
  | { status: 'ok'; outcome: 'allowed' | 'denied' | 'answered' | 'already_answered' }
  | { status: 'error'; message: string }

export interface PendingWorkRequest extends WorkRequestSummary {
  sessionId: string
  title: string
  cwd: string
}

const requestIdOf = (event: AgentEvent): string | undefined => (event as { request?: { requestId?: string } }).request?.requestId
/**
 * `bot-work-request:<session>:<request>:<grant>`. The wake queue never queues
 * an id twice, so the grant keeps a request offered again after a handback
 * (a new grant) apart from the turn a takeover withdrew. The shorter forms
 * are the prefixes of one request's turns and of all a session's turns.
 */
const wakeId = (sessionId: string, requestId?: string, grantId = '') => `bot-work-request:${sessionId}:${requestId ? `${requestId}:${grantId}` : ''}`
const refused = (message: string): WorkAnswerResult => ({ status: 'error', message })

function isInside(root: string, path: string): boolean {
  const rel = relative(resolve(root), resolve(path))
  return rel === '' || (!rel.startsWith('..') && !rel.startsWith(sep))
}

let current: BotWorkRequests | null = null

export function setBotWorkRequests(requests: BotWorkRequests | null): void {
  current = requests
}

export function getBotWorkRequests(): BotWorkRequests | null {
  return current
}

export class BotWorkRequests {
  constructor(private readonly deps: BotWorkRequestsDeps) {}

  /** Follow every session's events; returns the unsubscribe. */
  start(): () => void {
    return this.deps.sessions.onAny((sessionId, event, replay) => {
      if (replay) return
      try {
        if (event.type === 'interaction_resolved') this.withdraw(sessionId, event.requestId)
        else if (delegableWorkRequest(event)) this.offer(sessionId, event)
      } catch (err) {
        log.warn('[bots] work request of %s not handed to its bot: %s', sessionId, String(err))
      }
    })
  }

  /**
   * The bot that decides for `sessionId` and the session it answers from:
   * a work session the bot still controls, started by a session of that bot
   * on this machine, while the bot may run. Otherwise the user decides.
   */
  private route(sessionId: string): { bot: BotRow; parentSessionId: string; grantId: string } | null {
    if (getBotSessionControl(sessionId) !== 'bot') return null
    const owner = this.deps.bots.sessionBot(sessionId)
    if (!owner || owner.role !== 'work' || owner.bot.spec?.computer.kind !== 'host' || !this.deps.bots.canRun(owner.bot)) return null
    const grant = collaborationStore().spawnGrantForChild(sessionId)
    if (!grant) return null
    const parentSessionId = grant.parent_session_id
    const parent = this.deps.bots.sessionBot(parentSessionId)
    return parent && !parent.review && parent.role !== 'work' && parent.bot.id === owner.bot.id ? { bot: owner.bot, parentSessionId, grantId: grant.grant_id } : null
  }

  private describe(sessionId: string, bot: BotRow, event: AgentEvent): PendingWorkRequest | null {
    const request = delegableWorkRequest(event)
    const session = this.deps.sessions.getSession(sessionId)
    if (!request || !session) return null
    const roots = [session.cwd, ...(bot.homePath ? [bot.homePath] : [])]
    return {
      sessionId,
      title: sessionTitle(sessionId)?.trim() || sessionId.slice(0, 8),
      cwd: session.cwd,
      ...summarizeWorkRequest(request, (path) => !roots.some((root) => isInside(root, resolve(session.cwd, path)))),
    }
  }

  private offer(sessionId: string, event: AgentEvent): void {
    const route = this.route(sessionId)
    const pending = route && this.describe(sessionId, route.bot, event)
    if (!route || !pending) return
    const { sessionId: _sessionId, title, cwd, ...request } = pending
    this.deps.wake(route.parentSessionId, wakeId(sessionId, request.requestId, route.grantId), workRequestTurnText({ sessionId, title, cwd, request }))
  }

  private withdraw(sessionId: string, requestId: string): void {
    const parentSessionId = collaborationStore().spawnGrantForChild(sessionId)?.parent_session_id
    if (parentSessionId) this.deps.cancelWakes(parentSessionId, wakeId(sessionId, requestId))
  }

  /** The user took `sessionId` over: what it waits for is the user's. Call before its grant is detached. */
  release(sessionId: string): void {
    const parentSessionId = collaborationStore().spawnGrantForChild(sessionId)?.parent_session_id
    if (parentSessionId) this.deps.cancelWakes(parentSessionId, wakeId(sessionId))
  }

  /** The bot has `sessionId` (back): hand it what the session is waiting for now. */
  rescan(sessionId: string): void {
    for (const event of this.deps.sessions.getSession(sessionId)?.getPendingInteractions() ?? []) this.offer(sessionId, event)
  }

  /** What the work sessions `parentSessionId` started are waiting for it to decide. */
  pending(parentSessionId: string): PendingWorkRequest[] {
    return collaborationStore().startedSpawnGrants().flatMap((grant) => {
      const sessionId = grant.child_session_id
      if (grant.parent_session_id !== parentSessionId || !sessionId) return []
      const route = this.route(sessionId)
      if (route?.parentSessionId !== parentSessionId) return []
      return (this.deps.sessions.getSession(sessionId)?.getPendingInteractions() ?? []).flatMap((event) => this.describe(sessionId, route.bot, event) ?? [])
    })
  }

  /**
   * `callerSessionId` decides a request of a work session it started. The
   * pending event itself is judged, never the id alone: a session resolves a
   * host confirm by the same id, and those are not the bot's to answer.
   * Nothing is saved: no "always allow", no suggested rule.
   */
  answer(callerSessionId: string, input: WorkAnswerInput): WorkAnswerResult {
    const route = this.route(input.sessionId)
    if (route?.parentSessionId !== callerSessionId) {
      return refused(getBotSessionControl(input.sessionId) === 'user'
        ? 'The user took this work session over; its requests are the user\'s to answer.'
        : `${input.sessionId} is not a work session you started and control.`)
    }
    const session = this.deps.sessions.getSession(input.sessionId)
    const event = session?.getPendingInteractions().find((item) => requestIdOf(item) === input.requestId)
    if (!session || !event) return { status: 'ok', outcome: 'already_answered' }
    const request = delegableWorkRequest(event)
    if (!request) return refused('This request needs the user; you cannot answer it.')
    const { requestId } = input
    if (request.type === 'ask_user_question') {
      const answers = input.answers?.map((answer) => answer.trim()) ?? []
      if (answers.length !== request.request.questions.length || answers.some((answer) => !answer)) {
        return refused(`Pass answers with one non-empty string per question (${request.request.questions.length}), in order.`)
      }
      runHostReaction(() => session.respondToQuestion(requestId, workQuestionAnswers(request, answers)))
      return { status: 'ok', outcome: 'answered' }
    }
    if (input.decision !== 'allow' && input.decision !== 'deny') return refused('Pass decision: "allow" or "deny".')
    const allow = input.decision === 'allow'
    const reason = input.reason?.trim() || undefined
    if (request.type === 'plan_approval') {
      runHostReaction(() => session.respondToPlanApproval(requestId, allow, reason))
    } else if (!runHostReaction(() => session.respondToPermission(requestId, allow, false, reason))) {
      return { status: 'ok', outcome: 'already_answered' }
    }
    log.info('[bots] %s %s request %s of work session %s', route.bot.id, allow ? 'allowed' : 'denied', requestId, input.sessionId)
    return { status: 'ok', outcome: allow ? 'allowed' : 'denied' }
  }
}
