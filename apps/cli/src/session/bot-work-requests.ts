/**
 * A work session's requests go to the bot that started it, on this node
 * (docs/features/bots.md §On a paired node), the node's side of the desktop's
 * `bots/bot-work-requests.ts`. A tool permission prompt, a question or a plan
 * a bot's work session raises is queued as a turn for the bot's own session
 * that started it, which answers with `work_session_answer`. The request
 * stays open throughout, so the user can answer it first from any client.
 *
 * A bot the user paused decides nothing (docs/features/bots.md §Pausing a
 * bot): its work sessions' requests are left to the user, and go back to the
 * bot when it is resumed (`rescan`).
 */

import { nodeWorkRequest, summarizeWorkRequest, workQuestionAnswers, workRequestTurnText, workRequestWakeId, type PendingWorkRequest, type WorkAnswerInput, type WorkAnswerResult } from '@superone/shared/bot-work-requests'
import { SESSION_DURABLE_EVENT } from '@superone/shared/environment/session-events'
import type { CollaborationStore, CollaborationWakeQueue } from '@superone/runtime/collaboration'
import type { NodeSessionRecord } from '@superone/runtime/session'
import { resolve } from 'node:path'
import { isInsideDir } from './bot-launch-policy'

type WorkSession = Pick<NodeSessionRecord, 'sessionId' | 'title' | 'cwd' | 'botOwner' | 'pendingInteraction'>

export interface NodeBotWorkRequestsDeps {
  sessions: {
    get(sessionId: string): WorkSession | null | undefined
    answerWorkRequest(input: { sessionId: string; interactionId: string; allow?: boolean; answers?: unknown }): boolean
  }
  store: Pick<CollaborationStore, 'spawnGrantForChild' | 'startedSpawnGrants'>
  wakes: Pick<CollaborationWakeQueue, 'enqueue' | 'cancelQueued'>
  /** The desktop the bot lives on has paused it (`NodeBotPauses`). */
  paused?(botId: string): boolean
  warn?(message: string): void
}

const REQUESTED: ReadonlySet<string> = new Set([SESSION_DURABLE_EVENT.permissionRequested, SESSION_DURABLE_EVENT.questionRequested, SESSION_DURABLE_EVENT.planRequested])
const SETTLED: ReadonlySet<string> = new Set([
  SESSION_DURABLE_EVENT.permissionResponded, SESSION_DURABLE_EVENT.permissionAborted,
  SESSION_DURABLE_EVENT.questionResponded, SESSION_DURABLE_EVENT.questionAborted,
  SESSION_DURABLE_EVENT.planResponded, SESSION_DURABLE_EVENT.planAborted,
])

const refused = (message: string): WorkAnswerResult => ({ status: 'error', message })

export type WorkSessionAnswerReply = WorkAnswerResult | { status: 'ok'; pending: PendingWorkRequest[] }

/**
 * `work_session_answer` as a bot's own session on this node calls it: with a
 * request it decides it, without one it lists what the caller's work sessions
 * wait for. The caller is the session the tool was registered for.
 */
export function workSessionAnswer(requests: NodeBotWorkRequests, callerSessionId: string, args: unknown): WorkSessionAnswerReply {
  const input = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>
  const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '')
  const sessionId = text(input.sessionId)
  const requestId = text(input.requestId)
  if (!sessionId && !requestId) return { status: 'ok', pending: requests.pending(callerSessionId) }
  if (!sessionId || !requestId) return refused('Pass sessionId and requestId together, or neither to list what your work sessions wait for.')
  return requests.answer(callerSessionId, {
    sessionId,
    requestId,
    ...(input.decision === 'allow' || input.decision === 'deny' ? { decision: input.decision } : {}),
    ...(typeof input.reason === 'string' ? { reason: input.reason } : {}),
    ...(Array.isArray(input.answers) ? { answers: input.answers.filter((answer): answer is string => typeof answer === 'string') } : {}),
  })
}

interface Route {
  child: WorkSession
  parent: WorkSession
  grantId: string
}

export class NodeBotWorkRequests {
  constructor(private readonly deps: NodeBotWorkRequestsDeps) {}

  /** Follow one durable session event: a request is handed to its bot, an answered one is withdrawn. */
  observe(sessionId: string, eventType: string, payload: unknown): void {
    try {
      if (REQUESTED.has(eventType)) this.offer(sessionId)
      else if (SETTLED.has(eventType)) this.withdraw(sessionId, (payload as { interactionId?: unknown } | null)?.interactionId)
    } catch (err) {
      this.deps.warn?.(`[bots] work request of ${sessionId} not handed to its bot: ${String(err)}`)
    }
  }

  /**
   * The bot's own session that decides for `sessionId`: the one that started
   * it as a work session of the same bot. Otherwise the user decides.
   */
  private route(sessionId: string): Route | null {
    const child = this.deps.sessions.get(sessionId)
    if (child?.botOwner?.role !== 'work') return null
    const grant = this.deps.store.spawnGrantForChild(sessionId)
    const parent = grant ? this.deps.sessions.get(grant.parent_session_id) : null
    const owner = parent?.botOwner
    return grant && parent && owner && owner.role !== 'work' && owner.botId === child.botOwner.botId ? { child, parent, grantId: grant.grant_id } : null
  }

  /** What `route.child` waits for, when its bot may decide it. */
  private describe({ child, parent }: Route): PendingWorkRequest | null {
    const request = nodeWorkRequest(child.pendingInteraction)
    if (!request) return null
    // The bot's own sessions run in its home.
    const roots = [child.cwd, parent.cwd].filter((root): root is string => !!root)
    return {
      sessionId: child.sessionId,
      title: child.title?.trim() || child.sessionId.slice(0, 8),
      cwd: child.cwd ?? '',
      ...summarizeWorkRequest(request, (path) => !roots.some((root) => isInsideDir(root, resolve(child.cwd ?? root, path)))),
    }
  }

  /** Hand what `sessionId` waits for to its bot, when the bot may decide it: on a request, and again when a paused bot is resumed. */
  rescan(sessionId: string): void {
    this.offer(sessionId)
  }

  private isPaused(route: Route): boolean {
    return this.deps.paused?.(route.child.botOwner!.botId) === true
  }

  private offer(sessionId: string): void {
    const route = this.route(sessionId)
    // A paused bot takes no turn: the request waits for the user, or for the resume.
    const pending = route && !this.isPaused(route) && this.describe(route)
    if (!route || !pending) return
    const { sessionId: _sessionId, title, cwd, ...request } = pending
    this.deps.wakes.enqueue(route.parent.sessionId, workRequestWakeId(sessionId, request.requestId, route.grantId), workRequestTurnText({ sessionId, title, cwd, request }))
  }

  private withdraw(sessionId: string, requestId: unknown): void {
    const parentSessionId = this.deps.store.spawnGrantForChild(sessionId)?.parent_session_id
    if (parentSessionId && typeof requestId === 'string') this.deps.wakes.cancelQueued(parentSessionId, { prefixes: [workRequestWakeId(sessionId, requestId)] })
  }

  /** What the work sessions `parentSessionId` started are waiting for it to decide. */
  pending(parentSessionId: string): PendingWorkRequest[] {
    return this.deps.store.startedSpawnGrants().flatMap((grant) => {
      const sessionId = grant.child_session_id
      if (grant.parent_session_id !== parentSessionId || !sessionId) return []
      const route = this.route(sessionId)
      return route?.parent.sessionId === parentSessionId ? this.describe(route) ?? [] : []
    })
  }

  /**
   * `callerSessionId` decides a request of a work session it started. What
   * waits now is judged, never the id alone, and nothing is saved by an
   * answer: no "always allow".
   */
  answer(callerSessionId: string, input: WorkAnswerInput): WorkAnswerResult {
    const route = this.route(input.sessionId)
    if (route?.parent.sessionId !== callerSessionId) return refused(`${input.sessionId} is not a work session you started.`)
    if (this.isPaused(route)) return refused('The user paused you: this request is the user\'s to answer until you are resumed.')
    const pending = route.child.pendingInteraction
    if (!pending || pending.interactionId !== input.requestId) return { status: 'ok', outcome: 'already_answered' }
    const request = nodeWorkRequest(pending)
    if (!request) return refused('This request needs the user; you cannot answer it.')
    const settle = (answer: { allow?: boolean; answers?: unknown }, outcome: 'allowed' | 'denied' | 'answered', note?: string): WorkAnswerResult => {
      try {
        if (!this.deps.sessions.answerWorkRequest({ sessionId: input.sessionId, interactionId: input.requestId, ...answer })) return { status: 'ok', outcome: 'already_answered' }
      } catch (err) {
        return refused(err instanceof Error ? err.message : String(err))
      }
      return { status: 'ok', outcome, ...(note ? { note } : {}) }
    }
    if (request.type === 'ask_user_question') {
      const answers = input.answers?.map((answer) => answer.trim()) ?? []
      if (answers.length !== request.request.questions.length || answers.some((answer) => !answer)) {
        return refused(`Pass answers with one non-empty string per question (${request.request.questions.length}), in order.`)
      }
      return settle({ answers: workQuestionAnswers(request, answers) }, 'answered')
    }
    if (input.decision !== 'allow' && input.decision !== 'deny') return refused('Pass decision: "allow" or "deny".')
    const allow = input.decision === 'allow'
    // A node's answer carries the decision alone.
    const note = !allow && input.reason?.trim() ? 'The session was told no, without your reason: send it with session_collab_send if it should know what to do instead.' : undefined
    return settle({ allow }, allow ? 'allowed' : 'denied', note)
  }
}
