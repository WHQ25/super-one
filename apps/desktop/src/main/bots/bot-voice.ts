import type { AgentEvent, ChatMessage, SendMessageRequest } from '@superone/shared/agent-types'
import { botVoiceContextPreamble, buildBotNoticeMessage, summarizeBotVoiceCall } from '@superone/shared/bot'
import type { BotVoiceSessionRef } from '@superone/shared/bot-management'
import { baseSessionProviderId } from '@superone/shared/session-provider-definitions'
import { getBotRow, insertBotDigest } from '../db/db-bots'
import log from '../logger'
import { notifyBotList } from '../session/session-list-watch'
import { notifyCollaborationSessionsChanged } from '../session/collaboration-host'
import { collaborationStore } from '../session/collaboration-mailbox'
import { applyRealtimeTimelineEvent, loadRealtimeTimeline } from '../session/realtime-timeline-repo'
import type { SessionManager } from '../session/types'
import { botNodeId } from './bot-node'
import type { BotReviewer } from './bot-review'
import { BOT_RUN_REVIEW_MIN_TOOL_CALLS } from './bot-routines'
import type { BotService } from './bot-service'

export interface BotVoiceCoordinatorDeps {
  sessions: Pick<SessionManager, 'getSession' | 'createSession' | 'resumeSession' | 'onAny'>
  bots: BotService
  reviewer?: BotReviewer | null
  loadTimeline?: typeof loadRealtimeTimeline
  applyTimelineEvent?: typeof applyRealtimeTimelineEvent
  transferWorkSessions?: (fromSessionId: string, toSessionId: string) => boolean
  now?: () => number
}

interface PendingBotVoiceSession {
  botId: string
  homeSessionId: string
}

interface ActiveBotVoiceCall {
  botId: string
  homeSessionId: string
  voiceSessionId: string
  noticeId: string
  startedAtMs: number
  startedAtIso: string
}

const VOICE_FINALIZE_TIMEOUT_MS = 120_000

function waitForIdle(
  sessions: Pick<SessionManager, 'onAny'>,
  sessionId: string,
  timeoutMs: number,
): { done: Promise<'idle' | 'error' | 'timeout'>; cancel: () => void } {
  let stop = () => {}
  let timer: ReturnType<typeof setTimeout> | undefined
  const done = new Promise<'idle' | 'error' | 'timeout'>((resolve) => {
    stop = sessions.onAny((id, event: AgentEvent, replay) => {
      if (replay || id !== sessionId) return
      if (event.type === 'message_error') resolve('error')
      else if (event.type === 'status_change' && event.status === 'idle') resolve('idle')
    })
    timer = setTimeout(() => resolve('timeout'), timeoutMs)
  })
  return {
    done: done.finally(() => {
      stop()
      if (timer) clearTimeout(timer)
    }),
    cancel: () => {
      stop()
      if (timer) clearTimeout(timer)
    },
  }
}

function countToolCalls(messages: readonly ChatMessage[]): number {
  return messages.reduce(
    (count, message) => count + (message.role === 'assistant' ? message.content.filter((block) => block.type === 'tool_use').length : 0),
    0,
  )
}

function defaultTransferWorkSessions(fromSessionId: string, toSessionId: string): boolean {
  const store = collaborationStore()
  if (store.channelsFor(fromSessionId).length === 0 || store.successorOf(fromSessionId)) return false
  store.continueSession(fromSessionId, toSessionId)
  notifyCollaborationSessionsChanged()
  notifyBotList()
  return true
}

export class BotVoiceCoordinator {
  private readonly pending = new Map<string, PendingBotVoiceSession>()
  private readonly active = new Map<string, ActiveBotVoiceCall>()
  private readonly loadTimeline: typeof loadRealtimeTimeline
  private readonly applyTimelineEvent: typeof applyRealtimeTimelineEvent
  private readonly transferWorkSessions: (fromSessionId: string, toSessionId: string) => boolean
  private readonly now: () => number

  constructor(private readonly deps: BotVoiceCoordinatorDeps) {
    this.loadTimeline = deps.loadTimeline ?? loadRealtimeTimeline
    this.applyTimelineEvent = deps.applyTimelineEvent ?? applyRealtimeTimelineEvent
    this.transferWorkSessions = deps.transferWorkSessions ?? defaultTransferWorkSessions
    this.now = deps.now ?? Date.now
  }

  startVoiceSession(botId: string): BotVoiceSessionRef {
    this.deps.bots.assertEnabled()
    const bot = getBotRow(botId)
    if (!bot?.spec || !bot.homePath) {
      throw Object.assign(new Error(`Bot not found: ${botId}`), { code: 'not_found' })
    }
    if (botNodeId(bot)) {
      throw Object.assign(new Error(`${bot.name} runs on another computer; voice sessions work only on this machine.`), { code: 'failed_precondition' })
    }
    if (this.deps.bots.harnessDisabled(bot)) {
      throw Object.assign(
        new Error(`${bot.name} is disabled: its harness (${bot.spec.runtime.harnessId}) is switched off.`),
        { code: 'failed_precondition' },
      )
    }
    if (bot.pausedAt) {
      throw Object.assign(new Error(`${bot.name} is paused. Resume it before starting a voice call.`), { code: 'failed_precondition' })
    }

    const home = this.deps.bots.ensureHomeThread(botId)
    let homeMessages: readonly ChatMessage[] = []
    try {
      const homeSession = this.deps.sessions.getSession(home.sessionId)
        ?? this.deps.sessions.resumeSession(home.sessionId, { passive: true })
      homeMessages = homeSession.snapshot.messages
    } catch (err) {
      log.warn('[bots] reading home thread %s for voice context failed: %s', home.sessionId, String(err))
    }

    const firstTurnPreamble = botVoiceContextPreamble(homeMessages)
    const runtime = bot.spec.runtime
    const voiceSessionId = this.deps.bots.createBotSession(bot, 'voice', 'Voice Call')
    this.deps.sessions.createSession({
      id: voiceSessionId,
      projectPath: bot.homePath,
      providerId: baseSessionProviderId(runtime.harnessId, runtime.acpAgentId),
      botId: bot.id,
      ...(runtime.model ? { model: runtime.model } : {}),
      ...(runtime.effort ? { effort: runtime.effort as SendMessageRequest['effort'] } : {}),
      apiProviderId: runtime.apiProviderId ?? null,
      acpAgentId: runtime.acpAgentId ?? null,
      ...(firstTurnPreamble ? { firstTurnPreamble } : {}),
    })
    this.pending.set(voiceSessionId, { botId: bot.id, homeSessionId: home.sessionId })
    return {
      botId: bot.id,
      sessionId: voiceSessionId,
      projectPath: bot.homePath,
      homeSessionId: home.sessionId,
    }
  }

  handleCallStarted(voiceSessionId: string): void {
    if (this.active.has(voiceSessionId)) return
    const owner = this.deps.bots.sessionBot(voiceSessionId)
    if (!owner || owner.role !== 'voice') return
    const pendingEntry = this.pending.get(voiceSessionId)
    this.pending.delete(voiceSessionId)
    const homeSessionId = pendingEntry?.homeSessionId ?? this.deps.bots.ensureHomeThread(owner.bot.id).sessionId
    const startedAtMs = this.now()
    const startedAtIso = new Date(startedAtMs).toISOString()
    const noticeId = `bot_voice_${voiceSessionId}`
    const record: ActiveBotVoiceCall = {
      botId: owner.bot.id,
      homeSessionId,
      voiceSessionId,
      noticeId,
      startedAtMs,
      startedAtIso,
    }
    this.active.set(voiceSessionId, record)
    try {
      this.applyTimelineEvent(voiceSessionId, { type: 'realtime_started', realtimeSessionId: 'voice', version: 'bot-voice' })
    } catch (err) {
      log.warn('[bots] recording voice start timeline %s failed: %s', voiceSessionId, String(err))
    }
    this.upsertHomeVoiceCard(record, { status: 'active' })
  }

  handleCallEnded(voiceSessionId: string): void {
    const record = this.active.get(voiceSessionId)
    this.active.delete(voiceSessionId)
    this.pending.delete(voiceSessionId)
    if (!record) return
    try {
      this.applyTimelineEvent(voiceSessionId, { type: 'realtime_closed' })
    } catch (err) {
      log.warn('[bots] recording voice end timeline %s failed: %s', voiceSessionId, String(err))
    }
    const endedAtMs = this.now()
    const endedAt = new Date(endedAtMs).toISOString()
    const durationMs = Math.max(0, endedAtMs - record.startedAtMs)
    const initialSegments = this.loadTimeline(voiceSessionId)?.segments ?? []
    const voiceSession = this.deps.sessions.getSession(voiceSessionId)
    const initialMessages = voiceSession?.snapshot.messages ?? []
    const initialSummary = summarizeBotVoiceCall({ segments: initialSegments, messages: initialMessages, durationMs })
    this.upsertHomeVoiceCard(record, {
      status: 'completed',
      endedAt,
      durationMs,
      ...(initialSummary.cardSummary ? { summary: initialSummary.cardSummary } : {}),
      turns: initialSummary.turns,
    })
    void this.finalizeCall(record, endedAt, durationMs).catch((err) => {
      log.warn('[bots] voice finalize for %s failed: %s', voiceSessionId, String(err))
    })
  }

  private async finalizeCall(record: ActiveBotVoiceCall, endedAt: string, durationMs: number): Promise<void> {
    let voiceSession = this.deps.sessions.getSession(record.voiceSessionId)
    if (voiceSession?.isStreaming()) {
      const ended = waitForIdle(this.deps.sessions, record.voiceSessionId, VOICE_FINALIZE_TIMEOUT_MS)
      if (voiceSession.isStreaming()) {
        await ended.done
      } else {
        ended.cancel()
      }
      voiceSession = this.deps.sessions.getSession(record.voiceSessionId) ?? voiceSession
    }

    const segments = this.loadTimeline(record.voiceSessionId)?.segments ?? []
    const messages = voiceSession?.snapshot.messages ?? []
    const { cardSummary, digestSummary, turns } = summarizeBotVoiceCall({ segments, messages, durationMs })
    this.upsertHomeVoiceCard(record, {
      status: 'completed',
      endedAt,
      durationMs,
      ...(cardSummary ? { summary: cardSummary } : {}),
      turns,
    })

    if (segments.length > 0 || messages.length > 0) {
      try {
        insertBotDigest({
          botId: record.botId,
          automationId: null,
          runSessionId: record.voiceSessionId,
          status: 'voice',
          summary: digestSummary,
        })
      } catch (err) {
        log.warn('[bots] inserting voice digest for %s failed: %s', record.voiceSessionId, String(err))
      }
    }

    try {
      this.transferWorkSessions(record.voiceSessionId, record.homeSessionId)
    } catch (err) {
      log.warn('[bots] moving work sessions from voice %s failed: %s', record.voiceSessionId, String(err))
    }

    if (countToolCalls(messages) >= BOT_RUN_REVIEW_MIN_TOOL_CALLS) {
      const fresh = getBotRow(record.botId)
      if (fresh) void this.deps.reviewer?.review(fresh, record.voiceSessionId, 'run')
    }
  }

  private upsertHomeVoiceCard(
    record: ActiveBotVoiceCall,
    patch: {
      status: 'active' | 'completed'
      endedAt?: string
      durationMs?: number
      summary?: string
      turns?: number
    },
  ): void {
    try {
      const homeSession = this.deps.sessions.getSession(record.homeSessionId)
        ?? this.deps.sessions.resumeSession(record.homeSessionId, { passive: true })
      const notice = buildBotNoticeMessage(
        {
          kind: 'voice',
          botId: record.botId,
          voiceSessionId: record.voiceSessionId,
          status: patch.status,
          startedAt: record.startedAtIso,
          ...(patch.endedAt ? { endedAt: patch.endedAt } : {}),
          ...(patch.durationMs !== undefined ? { durationMs: patch.durationMs } : {}),
          ...(patch.summary ? { summary: patch.summary } : {}),
          ...(patch.turns !== undefined ? { turns: patch.turns } : {}),
        },
        patch.summary ? `Voice Call: ${patch.summary}` : 'Voice Call',
      )
      homeSession.upsertTranscriptMessage({
        ...notice,
        id: record.noticeId,
        createdAt: record.startedAtIso,
      })
    } catch (err) {
      log.warn('[bots] upserting voice card into %s failed: %s', record.homeSessionId, String(err))
    }
  }
}

let currentCoordinator: BotVoiceCoordinator | null = null

export function setBotVoiceCoordinator(coordinator: BotVoiceCoordinator | null): void {
  currentCoordinator = coordinator
}

export function getBotVoiceCoordinator(): BotVoiceCoordinator | null {
  return currentCoordinator
}
