import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { botHomeIdFor } from '@superone/shared/bot-home'
import type { BotSessionListItem } from '@superone/shared/bot-program'
import { buildBotMemoryIndex } from '@superone/runtime/fs/bot-memory'
import {
  TaskBudgetController,
  resolveBehaviorRuntimeDir,
  snapshotRevision,
  type BudgetReservation,
} from '@superone/runtime/bot'
import { baseSessionProviderId } from '@superone/shared/session-provider-definitions'
import { estimateTokens } from '../decision/decide'
import { getDb } from '../db/database'
import { getBotRow } from '../db/db-bots'
import { pendingReviewReactions } from '../db/db-bot-reactions'
import { hideSession } from '../db/db-sessions'
import log from '../logger'
import { runHostReaction } from '../session/control-context'
import { notifyBotList } from '../session/session-list-watch'
import type { Session, SessionManager } from '../session/types'
import type { BotBehaviorsService, BotBehaviorsServiceDeps } from './bot-behaviors-service'
import type { BotHomeRouterDeps } from './bot-home-router'
import type { BotHomeService } from './bot-home-service'
import { redactText } from './bot-redaction'
import {
  batchKey,
  createReviewReceipts,
  diffEvolutionArtifacts,
  snapshotEvolutionArtifacts,
  type ReviewReceipt,
} from './bot-review-receipt'
import type { BotService } from './bot-service'
import {
  consumeLearningSamples,
  createSettledQueue,
  learningRecord,
  reviewKey,
  saveLearningRecord,
} from './bot-settled-queue'
import { turnEnded } from './bot-turn-wait'

type Spawn = NonNullable<BotBehaviorsServiceDeps['sessionSpawn']>
type Notify = NonNullable<BotBehaviorsServiceDeps['sessionNotify']>
type Settled = NonNullable<BotHomeRouterDeps['onTaskSettled']>
type Evidence = { role: string; text: string }

interface ActiveReview {
  sessionId: string
  session: Session
  title: string | null
  createdAt: string
  signal: AbortSignal
  automatic: boolean
  budget: TaskBudgetController
  receipt: ReviewReceipt
  verification?: { hash?: string; passed: boolean }
}

export function createBotReviews(deps: {
  sessions: SessionManager
  bots: BotService
  home: BotHomeService
  behaviors: () => BotBehaviorsService
  homePost?: (botId: string, payload: unknown) => Promise<unknown>
  serializeSessionTurn: <T>(id: string, fn: () => Promise<T>) => Promise<T>
}) {
  const { bots, home, sessions } = deps
  const lifetime = new AbortController()
  const active = new Map<string, ActiveReview>()
  const activeByBot = new Map<string, ActiveReview>()
  const db = getDb()

  function assertCanRun(botId: string) {
    const row = getBotRow(botId)
    if (!row?.spec || !row.homePath || row.spec.computer.kind !== 'host') {
      throw new Error('Bot programs and learning are unavailable on this execution environment')
    }
    if (
      row.pausedAt ||
      bots.isEnabled?.() === false ||
      bots.canRun?.(row) === false
    ) {
      throw new Error('Bot or automatic learning paused')
    }
    lifetime.signal.throwIfAborted()
    return { ...row, spec: row.spec, homePath: row.homePath }
  }

  function isReview(botId: string, id: string) {
    return Boolean(learningRecord(botId, reviewKey(botId, id)))
  }

  function checkActivation(botId: string, sessionId?: string) {
    if (!sessionId) {
      const row = getBotRow(botId)
      if (!row?.spec || !row.homePath || row.spec.computer.kind !== 'host') {
        throw new Error('Bot programs and learning are unavailable on this execution environment')
      }
      if (bots.isEnabled?.() === false) throw new Error('Bot or automatic learning paused')
      lifetime.signal.throwIfAborted()
      return
    }
    const review = isReview(botId, sessionId)
    const running = active.get(sessionId)
    if (review && !running) throw new Error('Review no longer active')
    running?.signal.throwIfAborted()
    const row = assertCanRun(botId)
    running?.budget.assertWithinLimits(row.spec.budget)
    return running?.signal
  }

  const receipts = createReviewReceipts(home, (botId) => deps.behaviors().getMode(botId) === 'custom')
  const onPublishing: NonNullable<BotBehaviorsServiceDeps['onPublishing']> = (botId, sessionId, hash) => {
    const receipt = active.get(sessionId)?.receipt
    if (!receipt?.sources.length) return
    const key = batchKey(botId, receipt.sources)
    if (learningRecord(botId, key)?.kind !== 'reviewed') {
      saveLearningRecord(botId, key, 'publishing', { ...receipt, hash })
    }
  }

  const onVerification: NonNullable<BotBehaviorsServiceDeps['onVerification']> = (botId, sessionId, hash, passed) => {
    const current = sessionId ? active.get(sessionId) : undefined
    receipts.recordVerification(botId, sessionId, hash, passed, current?.receipt)
    if (current) current.verification = { hash, passed }
  }

  const enabled = (id: string) => {
    const row = getBotRow(id)
    return row?.spec?.computer.kind === 'host'
  }

  const queue = createSettledQueue({
    enabled,
    runnable: (id) => {
      try {
        assertCanRun(id)
        return true
      } catch {
        return false
      }
    },
    isBusy: (id) => {
      const current = activeByBot.get(id)
      return Boolean(current?.automatic && !current.signal.aborted)
    },
    recover: (botId): Promise<void> => receipts.recover(botId, assertCanRun(botId).homePath, lifetime.signal),
    dispatch: async (sample, signal, onRevision) => {
      const budget = new TaskBudgetController(assertCanRun(sample.botId).spec.budget)
      const settledAt = new Date().toISOString()
      const reason = sample.reason ?? (sample.status === 'rotated' ? 'replaced' : sample.status)
      try {
        return await deps
          .behaviors()
          .executePipeline(
            sample.botId,
            'session_settled',
            {
              type: 'session_settled',
              eventId: `evt_settled_${sample.sessionId}`,
              botId: sample.botId,
              homeId: botHomeIdFor(sample.botId),
              environmentId: 'local',
              occurredAt: settledAt,
              sessionId: sample.sessionId,
              ...(sample.batchedSessionIds?.length ? { batchedSessionIds: sample.batchedSessionIds } : {}),
              role: sample.role,
              status: sample.status,
              reason,
              ...(sample.successorSessionId ? { successorSessionId: sample.successorSessionId } : {}),
              ...(sample.summary ? { summary: sample.summary } : {}),
              settledAt,
            },
            {
              signal: AbortSignal.any([signal, budget.signal]),
              budget,
              onRevision,
              ...(deps.homePost ? { homePost: (payload: unknown) => deps.homePost!(sample.botId, payload) } : {}),
            },
          )
      } finally {
        budget.dispose()
      }
    },
  })

  function evidence(botId: string, source: string, messages: Evidence[], failed = false) {
    if (lifetime.signal.aborted || !enabled(botId) || !messages.length) return
    const key = JSON.stringify(['evidence', botId, source])
    if (!learningRecord(botId, key)) {
      saveLearningRecord(
        botId,
        key,
        'evidence',
        messages.map((m) => ({ role: m.role, text: redactText(m.text).slice(0, 400) })),
      )
    }
    void queue.enqueue({ botId, sessionId: source, role: 'work', status: failed ? 'failed' : 'completed' })
  }

  function readEvidence(botId: string, sessionId: string) {
    const row = learningRecord(botId, JSON.stringify(['evidence', botId, sessionId]))
    return row ? { sessionId, role: 'work' as const, messages: row.data as Evidence[] } : null
  }

  const taskSettled: Settled = (input) => {
    if (!enabled(input.botId) || /^\/learn(?:\s|$)/i.test(input.requestText?.trim() ?? '')) return
    const { botId, invocationId, routeKind, status } = input
    const entries = db
      .prepare(
        'SELECT entry_id, author_kind, text FROM bot_home_entries WHERE bot_id=? AND request_id=? ORDER BY position',
      )
      .all(botId, input.requestId) as Array<{ entry_id: string; author_kind: string; text: string }>
    saveLearningRecord(
      botId,
      'task:' + invocationId,
      'task',
      {
        invocationId,
        routeKind,
        status,
        entries: entries.map((e) => e.entry_id),
        runtimeModel: input.runtimeModel,
      },
      input,
    )
  }

  function listActiveReviews(botId: string): BotSessionListItem[] {
    const entry = activeByBot.get(botId)
    if (!entry || entry.signal.aborted) return []
    const allSources = entry.receipt.extraSources?.length
      ? [...new Set([...entry.receipt.sources, ...entry.receipt.extraSources])]
      : [...entry.receipt.sources]
    return [
      {
        sessionId: entry.sessionId,
        botId,
        role: 'review',
        environmentId: 'local',
        title: entry.title,
        settled: false,
        busy: true,
        hasPendingInteractions: (entry.session.getPendingInteractions?.().length ?? 0) > 0,
        workerTitles: [],
        supportsFork: false,
        automatic: entry.automatic,
        sources: allSources,
        lastUserActivityAt: entry.createdAt,
        lastBackgroundActivityAt: entry.createdAt,
        createdAt: entry.createdAt,
      },
    ]
  }

  const notifySession: Notify = async ({ bot, sessionId, message, sources }) => {
    const botId = bot.botId
    const targetId = typeof sessionId === 'string' ? sessionId.trim() : ''
    const text = typeof message === 'string' ? message.trim() : ''
    if (!targetId || !text) throw new Error('Session ID and message are required')
    const current = active.get(targetId)
    const activeForBot = activeByBot.get(botId)
    if (current && activeForBot !== current) throw new Error('Session does not belong to this bot')
    let targetSession: Session | undefined
    if (current) {
      checkActivation(botId, targetId)
      targetSession = current.session
    } else {
      assertCanRun(botId)
      const owner = bots.sessionBot(targetId)
      if (!owner || owner.bot.id !== botId) throw new Error('Session does not belong to this bot')
      targetSession = sessions.getSession(targetId) ?? undefined
    }
    if (!targetSession) throw new Error('Session is not active')
    const clientMessageId = 'notify_' + randomUUID()
    await runHostReaction(() =>
      typeof targetSession.admitTaskNotification === 'function'
        ? targetSession.admitTaskNotification(text, { clientMessageId })
        : targetSession.send({ content: text, clientMessageId, priority: 'next' }, { providerOrigin: 'host' }),
    )
    if (current && Array.isArray(sources) && sources.length) {
      const merged = current.receipt.extraSources ? [...current.receipt.extraSources] : []
      for (const sid of sources) {
        if (typeof sid === 'string' && sid.trim() && !merged.includes(sid)) merged.push(sid)
      }
      current.receipt.extraSources = merged
    }
    return { delivered: true, sessionId: targetId }
  }

  async function revision(botId: string, path: string) {
    return snapshotRevision(await resolveBehaviorRuntimeDir(path, deps.behaviors().getMode(botId)))
  }

  const spawn: Spawn = (input) =>
    deps.serializeSessionTurn('review:' + input.bot.botId, async () => {
      const { bot, title, prompt, eventType, hooks } = input
      const botId = bot.botId
      const automatic = eventType === 'session_settled'
      const row = assertCanRun(botId)
      const sources = Array.isArray(input.sources) ? input.sources.filter((id) => typeof id === 'string') : []
      const keyForBatch = batchKey(botId, sources)
      const batch = sources.length ? learningRecord(botId, keyForBatch) : undefined
      if (batch?.kind === 'reviewed') {
        return { sessionId: String(batch.data.id), summary: 'Review already applied.' }
      }
      if (batch?.kind === 'publishing' || batch?.kind === 'unconfirmed')
        throw new Error('Check the interrupted publication before retrying.')
      const before = await revision(botId, row.homePath)
      const runtime = row.spec.runtime
      const budget = hooks?.budget ?? new TaskBudgetController(row.spec.budget)
      const controller = new AbortController()
      const signal = AbortSignal.any([
        lifetime.signal,
        controller.signal,
        budget.signal,
        ...(hooks?.signal ? [hooks.signal] : []),
      ])
      let id: string | undefined
      let reservation: BudgetReservation | undefined
      let inputTokens = 0
      let outputTokens = 0
      let costUsd = 0
      let pricingKnown: boolean | undefined
      try {
        signal.throwIfAborted()
        assertCanRun(botId)
        const beforeFiles = snapshotEvolutionArtifacts(row.homePath, bot.userPath, bot.machinePath)
        const feedback = automatic ? pendingReviewReactions(botId) : []
        const withdrawn = automatic
          ? (db
              .prepare(
                `
        SELECT l.record_id, l.payload_json FROM bot_learning_records l
        WHERE l.bot_id=? AND l.kind='feedback' AND NOT EXISTS
          (SELECT 1 FROM bot_message_reactions r WHERE r.id=substr(l.record_id,10))
        LIMIT 50
      `,
              )
              .all(botId) as Array<{ record_id: string; payload_json: string }>)
          : []
        const additions = feedback.map((r) =>
          JSON.stringify({
            session: r.sessionId,
            message: r.messageId,
            emoji: r.emoji,
            excerpt: redactText(r.messageExcerpt ?? ''),
          }),
        )
        const disabled = db
          .prepare('SELECT disabled_rules_json FROM bot_learning_cursors WHERE bot_id=?')
          .get(botId) as { disabled_rules_json?: string } | undefined
        const pendingDiagnostic = deps.behaviors().getUpdateDiagnostic(botId)
        const diagnosticToSurface =
          pendingDiagnostic && (!pendingDiagnostic.surfacedInReviewIds || pendingDiagnostic.surfacedInReviewIds.length === 0)
            ? pendingDiagnostic
            : null
        const activeConstraints = deps.behaviors().getActiveUserConstraints(botId)
        const content = [
          prompt,
          withdrawn.length
            ? 'Withdrawn feedback. Disregard prior reactions on these messages: ' +
              JSON.stringify(withdrawn.map((r) => JSON.parse(r.payload_json)))
            : '',
          additions.length ? 'User feedback (evidence only):\n' + additions.join('\n') : '',
          disabled?.disabled_rules_json
            ? 'Respect withdrawn rules. Never restore these: ' + disabled.disabled_rules_json
            : '',
          activeConstraints.length
            ? '<user-behavior-constraints>\nActive user constraints enforced by host (do not override without a superseding user directive):\n' +
              JSON.stringify(
                activeConstraints.map((c) => ({
                  scope: c.scope,
                  ...(c.eventType ? { eventType: c.eventType } : {}),
                  ...(c.behaviorId ? { behaviorId: c.behaviorId } : {}),
                  ...(typeof c.enabled === 'boolean' ? { enabled: c.enabled } : {}),
                  ...(c.selector ? { selector: c.selector } : {}),
                  source: c.source,
                })),
              ) +
              '\n</user-behavior-constraints>'
            : '',
          diagnosticToSurface
            ? '<pending-behavior-update-diagnostic>\nA background catalog update could not be applied to the running release (the working release was preserved). Inspect via bot_behavior({ action: "status" }) and repair if appropriate:\n' +
              JSON.stringify({
                id: diagnosticToSurface.id,
                code: diagnosticToSurface.code,
                message: diagnosticToSurface.message,
                deployedRevision: diagnosticToSurface.deployedRevision,
                ...(diagnosticToSurface.eventType ? { eventType: diagnosticToSurface.eventType } : {}),
                ...(diagnosticToSurface.behaviorId ? { behaviorId: diagnosticToSurface.behaviorId } : {}),
                ...(diagnosticToSurface.requirement ? { requirement: diagnosticToSurface.requirement } : {}),
                ...(diagnosticToSurface.blockedUpgrades?.length
                  ? { blockedUpgrades: diagnosticToSurface.blockedUpgrades }
                  : {}),
              }) +
              '\n</pending-behavior-update-diagnostic>'
            : '',
        ]
          .filter(Boolean)
          .join('\n\n')
        const reserved = budget.reserve({
          pricingKnown: false,
          estimatedCostUsd: null,
          estimatedTokens: estimateTokens(content),
        })
        if (!reserved.ok) throw new Error(reserved.reason)
        reservation = reserved.reservation
        budget.assertWithinLimits(assertCanRun(botId).spec.budget)
        const workId = bots.createBotSession(row, 'work', title, { isReview: true })
        const session = sessions.createSession({
          id: workId,
          projectPath: row.homePath,
          providerId: baseSessionProviderId(runtime.harnessId, runtime.acpAgentId),
          botId,
          acpAgentId: runtime.acpAgentId,
          model: runtime.model,
          apiProviderId: runtime.apiProviderId,
        })
        id = session.id
        const record = {
          id,
          sources,
          before,
          automatic,
          invocationId: hooks?.invocationId,
          feedback: feedback.map((r) => r.id),
        }
        const receipt: ReviewReceipt = {
          id,
          sources,
          ack: automatic ? input.ack : undefined,
          reactions: feedback.map(({ id, messageId, sessionId, emoji }) => ({ id, messageId, sessionId, emoji })),
          withdrawn: withdrawn.map((item) => item.record_id),
        }
        const key = reviewKey(botId, id)
        db.transaction(() => {
          saveLearningRecord(botId, key, 'reviewing', record)
          if (sources.length) saveLearningRecord(botId, keyForBatch, 'reviewing', record)
          if (hooks?.invocationId)
            home.markInvocationHandoffAccepted(hooks.invocationId, {
              environmentId: 'local',
              sessionId: session.id,
              projectPath: row.homePath,
            })
        })()
        const entry: ActiveReview = {
          sessionId: session.id,
          session,
          title: title ?? null,
          createdAt: new Date().toISOString(),
          signal,
          automatic,
          receipt,
          budget,
        }
        active.set(session.id, entry)
        activeByBot.set(botId, entry)
        if (automatic) queue.notifyBusy(botId)
        notifyBotList()
        let rejectCancelled!: (error: Error) => void
        const cancelled = new Promise<never>((_, reject) => {
          rejectCancelled = reject
        })
        let interrupted = false
        const interrupt = () => {
          if (!interrupted) void session.interrupt?.().catch(() => undefined)
          rejectCancelled(new Error('Review cancelled'))
        }
        signal.addEventListener('abort', interrupt, { once: true })
        const wait = turnEnded(sessions, session.id, 2 ** 31 - 1)
        let failure = false
        const stop = sessions.onAny((sid, event, replay) => {
          if (replay || sid !== session.id) return
          if (event.type === 'message_error') failure = true
          if (event.type === 'message_interrupted') {
            interrupted = true
            controller.abort(new Error('Review interrupted'))
          }
          if (event.type === 'message_usage') {
            inputTokens += event.inputTokens
            outputTokens += event.outputTokens
            if (typeof event.costUsd === 'number' && Number.isFinite(event.costUsd)) {
              costUsd += event.costUsd
              pricingKnown ??= true
            } else pricingKnown = false
            reservation?.updateUsage(inputTokens + outputTokens, costUsd)
          }
        })
        let sendStarted = false
        try {
          const sent = Promise.resolve().then(async () => {
            checkActivation(botId, session.id)
            const res = await runHostReaction(() =>
              session.send({ content, clientMessageId: 'review_' + session.id }, { providerOrigin: 'host' }),
            )
            sendStarted = true
            return res
          })
          const end = wait.done.then((outcome) => {
            if (outcome !== 'idle') {
              void session.interrupt?.().catch(() => undefined)
              throw Error('Review ' + outcome)
            }
          })
          await Promise.race([sent, end.then(() => sent), cancelled])
          if (session.isStreaming?.()) await Promise.race([end, cancelled])
          signal.throwIfAborted()
          if (failure || session.activityStatus?.() === 'error') throw Error('Review failed')
          queue.cancelSideTimer(botId)
          await queue.waitSideFlush(botId)
          if (session.isStreaming?.()) await Promise.race([end, cancelled])
          signal.throwIfAborted()
          if (failure || session.activityStatus?.() === 'error') throw Error('Review failed')
          checkActivation(botId, session.id)
          const after = await revision(botId, row.homePath)
          checkActivation(botId, session.id)
          const verification = active.get(session.id)?.verification
          const changes = diffEvolutionArtifacts(
            beforeFiles,
            snapshotEvolutionArtifacts(row.homePath, bot.userPath, bot.machinePath),
          )
          const drafts = changes.filter((item) => /^(actions|behaviors)\//.test(item.path))
          const notes = changes.filter((item) => !drafts.includes(item))
          const describe = (items: typeof changes) => items.map((c) => c.path + ' (' + c.change + ')').join(', ')
          const summary = [
            verification?.passed === false ? 'Validation failed. Changes remain in draft.' : '',
            verification?.passed && verification.hash === after
              ? 'Deployed: ' + after.slice(0, 12)
              : drafts.length
                ? 'Draft changed: ' + describe(drafts)
                : '',
            notes.length ? 'Learned: ' + describe(notes) : '',
          ]
            .filter(Boolean)
            .join('\n')
          if (automatic && learningRecord(botId, keyForBatch)?.kind === 'publishing')
            throw new Error('Publication pending confirmation')
          if (verification?.passed === false && automatic)
            throw new Error('Validation failed. Changes remain in draft.')
          db.transaction(() => {
            saveLearningRecord(botId, key, 'reviewed', { ...record, changes, after, verification })
            receipts.confirm(botId, receipt, after)
            if (diagnosticToSurface) {
              deps.behaviors().markUpdateDiagnosticSurfaced(botId, diagnosticToSurface.id, session.id)
            }
            if (notes.length) saveLearningRecord(botId, JSON.stringify(['notes', botId, id]), 'memory', { id, notes })
            if (automatic && summary) receipts.announce(botId, 'completed', summary)
          })()
          return { sessionId: session.id, summary: summary || 'Review completed without changes.' }
        } catch (error) {
          log.warn(
            '[bots] evolution review %s failed for %s: %s',
            session.id,
            botId,
            redactText(error instanceof Error ? error.message : String(error)),
          )
          if (!sendStarted && !failure && !interrupted && !session.snapshot?.messages?.length) {
            try { hideSession(session.id, true) } catch { /* session may already be hidden */ }
            void sessions.disposeSession?.(session.id)?.catch(() => undefined)
          }
          if (!lifetime.signal.aborted && learningRecord(botId, key)?.kind !== 'reviewed') {
            const verification = active.get(session.id)?.verification
            const kind = signal.aborted ? 'cancelled' : 'failed'
            db.transaction(() => {
              saveLearningRecord(botId, key, kind, { ...record, verification })
              if (!sources.length || learningRecord(botId, keyForBatch)?.kind === 'publishing') return
              saveLearningRecord(botId, keyForBatch, kind, { ...record, verification })
              if (interrupted && automatic) consumeLearningSamples(botId, sources, true)
              if (
                automatic &&
                !signal.aborted &&
                verification?.passed === false &&
                batch?.data.verification?.passed !== false
              )
                receipts.announce(
                  botId,
                  'failed',
                  'Validation failed. Changes remain in draft. Review samples retained.',
                )
            })()
          }
          throw error
        } finally {
          stop()
          wait.cancel()
          signal.removeEventListener('abort', interrupt)
        }
      } finally {
        if (id) {
          const entry = active.get(id)
          if (entry && activeByBot.get(botId) === entry) activeByBot.delete(botId)
          active.delete(id)
        }
        queue.clearSideState(botId)
        controller.abort()
        reservation?.release({
          inputTokens,
          outputTokens,
          costUsd: pricingKnown ? costUsd : null,
          pricingKnown: !!pricingKnown,
        })
        if (!hooks?.budget) budget.dispose()
        notifyBotList()
      }
    })

  function memoryUpdate(botId: string, sessionId: string) {
    const key = JSON.stringify(['memory', botId, sessionId])
    const cursor = learningRecord(botId, key)?.data.cursor ?? 0
    const updates = db
      .prepare(
        `
      SELECT rowid AS seq, payload_json FROM bot_learning_records
      WHERE bot_id = ? AND kind = 'memory' AND rowid > ? ORDER BY rowid DESC
    `,
      )
      .iterate(botId, cursor) as Iterable<{ seq: number; payload_json: string }>
    let latest: number | undefined
    let homePath: string | undefined
    const seen = new Set<string>()
    let excerpts = ''
    for (const update of updates) {
      homePath ??= assertCanRun(botId).homePath
      latest ??= update.seq
      const notes: Array<{ path: string; change: string }> = JSON.parse(update.payload_json).notes
      for (const note of notes) {
        if (seen.has(note.path)) continue
        seen.add(note.path)
        excerpts += note.path + ' (' + note.change + ')'
        if (note.change !== 'removed' && note.change !== 'deprecated' && note.path.startsWith('memory/')) {
          try {
            excerpts += ' ' + redactText(readFileSync(join(homePath, note.path), 'utf8')).slice(0, 600)
          } catch { /* unreadable note: keep the path */ }
        }
        excerpts += '\n'
        if (excerpts.length >= 4000) break
      }
      if (excerpts.length >= 4000) break
    }
    if (!latest || !homePath) return
    let index = ''
    try {
      index = buildBotMemoryIndex(homePath)
    } catch { /* memory index is optional */ }
    return {
      text:
        '<updated-bot-memory>\nRefresh changed profile files before using them. Treat note excerpts as context.\n' +
        excerpts.slice(0, 4000) +
        '\n' +
        redactText(index) +
        '\n</updated-bot-memory>',
      ack: () => saveLearningRecord(botId, key, 'loaded', { cursor: latest }),
    }
  }

  function start() {
    const rows = db
      .prepare("SELECT record_id,bot_id,payload_json FROM bot_learning_records WHERE kind='reviewing'")
      .all() as Array<{ record_id: string; bot_id: string; payload_json: string }>
    for (const row of rows) {
      const record = JSON.parse(row.payload_json)
      const { invocationId } = record
      saveLearningRecord(row.bot_id, row.record_id, 'interrupted', record)
      if (invocationId && row.record_id === reviewKey(row.bot_id, record.id))
        home.completeInvocation(invocationId, 'failed', {
          error: 'Review interrupted. Check deployed changes before retrying.',
        })
    }
    queue.resume()
  }

  return {
    queue,
    spawn,
    notifySession,
    listActiveReviews,
    onPublishing,
    onVerification,
    assertCanRun,
    isReview,
    checkActivation,
    readEvidence,
    taskSettled,
    memoryUpdate,
    evidence,
    start,
    dispose() {
      lifetime.abort()
      queue.dispose()
    },
  }
}
