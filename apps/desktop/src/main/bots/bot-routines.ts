/**
 * Running a bot's routine (docs/features/bots.md §Working unattended). A
 * routine runs either in a fresh background session of the bot (`isolated`),
 * which ends with a result card and a digest, or as a turn in its Home Thread
 * (`home`, a heartbeat), which is skipped — not queued — when the thread is
 * busy, waiting on the user or in error. Bot sessions are never unattended:
 * a run that waits for an approval keeps its slot until the user answers.
 *
 * The scheduler (`automation-service.ts`) owns timing, no-overlap, failure
 * counting and the awake gate; this module runs one routine.
 */

import type { AgentEvent, Automation, ChatMessage, SendMessageRequest } from '@superone/shared/agent-types'
import { baseSessionProviderId } from '@superone/shared/session-provider-definitions'
import { decrementBotUnread, getBotRow, type BotRow } from '../db/db-bots'
import log from '../logger'
import { notifyBotList } from '../session/session-list-watch'
import { runHostReaction } from '../session/control-context'
import type { SessionManager } from '../session/types'
import { postRunResult } from './bot-results'
import { botRoutineTurnText, botRunSummary, buildBotNoticeMessage } from '@superone/shared/bot'
import { turnEnded } from './bot-turn-wait'
import { botNodeId } from './bot-node'
import type { BotService } from './bot-service'

export type RoutineOutcome =
  | { status: 'completed' | 'error'; sessionId?: string; error?: string }
  | { status: 'skipped'; reason: string }

export interface BotRoutineDeps {
  recordEvidence?: import('./bot-runtime-host').BotRuntimeHost['recordEvidence']
  sessions: Pick<SessionManager, 'getSession' | 'createSession' | 'resumeSession' | 'onAny' | 'disposeSession'>
  bots: BotService
}

/** No end-of-turn deadline: an approval in a bot session waits however long it takes. */
const NO_DEADLINE_MS = 2 ** 31 - 1

function toolCalls(messages: readonly ChatMessage[]): number {
  return messages.reduce((count, message) => count + (message.role === 'assistant' ? message.content.filter((block) => block.type === 'tool_use').length : 0), 0)
}

function replyText(messages: readonly ChatMessage[]): string {
  return messages.flatMap((message) => message.content.flatMap((block) => (block.type === 'text' ? [block.text] : []))).join('\n').trim()
}

/** Model and effort a routine sets for itself, kept only when its run config names the bot's harness. */
function routineSelection(automation: Automation, bot: BotRow): Pick<SendMessageRequest, 'model' | 'effort'> {
  const cfg = automation.agentConfig as { type?: string; model?: string; effort?: string; reasoningEffort?: string }
  const harness = bot.spec!.runtime.harnessId
  const sameHarness = cfg.type === harness || (cfg.type === 'acp' && harness.startsWith('acp-'))
  if (!sameHarness) return {}
  const effort = cfg.effort ?? cfg.reasoningEffort
  return {
    ...(cfg.model ? { model: cfg.model } : {}),
    ...(effort ? { effort: effort as SendMessageRequest['effort'] } : {}),
  }
}

export class BotRoutineRunner {
  constructor(private readonly deps: BotRoutineDeps) {}

  /** Whether the scheduler may start this routine now: bots on, the bot present and not paused. */
  mayStart(automation: Automation): boolean {
    if (!automation.botId || !this.deps.bots.isEnabled()) return false
    const bot = getBotRow(automation.botId)
    // A bot on a paired machine has its routines on that machine (automations/service.ts there).
    return !!bot?.spec && this.deps.bots.canRun(bot) && !botNodeId(bot)
  }

  async run(automation: Automation): Promise<RoutineOutcome> {
    const bot = automation.botId ? getBotRow(automation.botId) : null
    if (!bot?.spec || !bot.homePath) return { status: 'skipped', reason: 'bot not found' }
    if (!this.deps.bots.isEnabled() || !this.deps.bots.canRun(bot)) return { status: 'skipped', reason: bot.pausedAt ? 'paused' : 'its harness is switched off' }
    if (botNodeId(bot)) return { status: 'skipped', reason: 'a bot on a paired machine runs its routines there' }
    return automation.runTarget === 'home' ? this.runInHome(bot, automation) : this.runIsolated(bot, automation)
  }

  /** A heartbeat: a host turn in the Home Thread, or a skip when the thread is not free. */
  private async runInHome(bot: BotRow, automation: Automation): Promise<RoutineOutcome> {
    const { sessionId } = this.deps.bots.ensureHomeThread(bot.id)
    const session = this.deps.sessions.getSession(sessionId) ?? this.deps.sessions.resumeSession(sessionId, { passive: true })
    if (session.isStreaming()) return { status: 'skipped', reason: 'the Home Thread is busy' }
    if (session.getPendingInteractions().length > 0) return { status: 'skipped', reason: 'the Home Thread is waiting for the user' }
    if (session.activityStatus() === 'error') return { status: 'skipped', reason: 'the Home Thread is in error' }
    const before = session.snapshot.messages.length
    const ended = turnEnded(this.deps.sessions, sessionId, NO_DEADLINE_MS)
    try {
      await runHostReaction(() => session.admitTaskNotification(
        botRoutineTurnText(automation.name, automation.prompt),
        { clientMessageId: `routine-${automation.id}-${Date.now()}` },
      ))
    } catch (err) {
      ended.cancel()
      throw err
    }
    const outcome = await ended.done
    const turn = session.snapshot.messages.slice(before).filter((message) => message.role === 'assistant' && message.providerId !== 'system')
    this.deps.recordEvidence?.(bot.id,`heartbeat:${sessionId}:${turn[0]?.id ?? before}`,[
      { role:'routine', text:automation.prompt },{role:'assistant',text:replyText(turn)},
    ],outcome!=='idle')
    const quiet = outcome === 'idle' && toolCalls(turn) === 0
    session.appendTranscriptMessage(buildBotNoticeMessage(
      { kind: 'heartbeat', botId: bot.id, automationId: automation.id, name: automation.name, quiet, replyMessageIds: turn.map((message) => message.id), ...(quiet ? { replyText: replyText(turn) } : {}) },
      automation.name,
    ))
    // A folded heartbeat is not a message the user has to read.
    if (quiet && turn.length && decrementBotUnread(sessionId)) notifyBotList()
    return outcome === 'error' ? { status: 'error', sessionId, error: 'The Home Thread turn failed.' } : { status: 'completed', sessionId }
  }

  /** A fresh background session of the bot; its result goes to the Home Thread as a card and a digest. */
  private async runIsolated(bot: BotRow, automation: Automation): Promise<RoutineOutcome> {
    const runtime = bot.spec!.runtime
    const sessionId = this.deps.bots.createBotSession(bot, 'run', `[Routine] ${automation.name}`)
    const selection = routineSelection(automation, bot)
    const session = this.deps.sessions.createSession({
      id: sessionId,
      projectPath: bot.homePath!,
      providerId: baseSessionProviderId(runtime.harnessId, runtime.acpAgentId),
      botId: bot.id,
      ...(selection.model ? { model: selection.model } : runtime.model ? { model: runtime.model } : {}),
      ...(selection.effort ? { effort: selection.effort } : runtime.effort ? { effort: runtime.effort as SendMessageRequest['effort'] } : {}),
      apiProviderId: runtime.apiProviderId ?? null,
      acpAgentId: runtime.acpAgentId ?? null,
    })
    const ended = turnEnded(this.deps.sessions, sessionId, NO_DEADLINE_MS)
    try {
      await runHostReaction(() => session.send({ content: automation.prompt, clientMessageId: `routine-${automation.id}-${Date.now()}`, ...selection }))
    } catch (err) {
      ended.cancel()
      throw err
    }
    const outcome = await ended.done
    const status = outcome === 'idle' ? 'completed' : 'error'
    const messages = session.snapshot.messages
    this.deps.recordEvidence?.(bot.id,'routine:'+sessionId,[
      {role:'routine',text:automation.prompt},{role:'assistant',text:botRunSummary(messages)},
    ],outcome!=='idle')
    try {
      postRunResult(this.deps, { bot, automationId: automation.id, name: automation.name, status, runSessionId: sessionId, summary: botRunSummary(messages) })
    } catch (err) {
      log.warn('[bots] result card for %s failed: %s', automation.id, String(err))
    }
    return status === 'completed' ? { status, sessionId } : { status, sessionId, error: 'The run failed.' }
  }
}

export function isRoutineEvent(event: AgentEvent): boolean {
  return event.type === 'status_change' || event.type === 'message_error'
}
