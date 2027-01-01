import { botHomeIdFor } from '@superone/shared/bot-home'
import { getDb } from '../db/database'
import { ensureBotHomeSchema } from '../db/db-bot-home'
import { runHostReaction } from '../session/control-context'
import type { BotRuntimeHost } from './bot-runtime-host'
import log from '../logger'

export type SettledSample = Parameters<BotRuntimeHost['notifySessionSettled']>[0] & {
  batchedSessionIds?: string[]
}

const SIDE_DEBOUNCE_MS = 1_500

export function learningRecord(botId: string, key: string) {
  const row = getDb()
    .prepare('SELECT kind, payload_json FROM bot_learning_records WHERE bot_id = ? AND record_id = ?')
    .get(botId, key) as { kind: string; payload_json: string } | undefined
  return row && { kind: row.kind, data: JSON.parse(row.payload_json) }
}

export function saveLearningRecord(
  botId: string,
  key: string,
  kind: string,
  data: unknown,
  source?: { taskId?: string; requestId?: string; codeRevision?: string },
) {
  getDb()
    .prepare(
      `
    INSERT INTO bot_learning_records (record_id, bot_id, home_id, kind, payload_json, created_at, task_id, request_id, revision_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(record_id) DO UPDATE SET
      kind = excluded.kind,
      payload_json = excluded.payload_json,
      revision_id = COALESCE(excluded.revision_id, bot_learning_records.revision_id)
    WHERE bot_learning_records.bot_id = excluded.bot_id
  `,
    )
    .run(
      key,
      botId,
      botHomeIdFor(botId),
      kind,
      JSON.stringify(data),
      new Date().toISOString(),
      source?.taskId ?? null,
      source?.requestId ?? null,
      source?.codeRevision ?? null,
    )
}

export function reviewKey(botId: string, id: string) {
  return JSON.stringify(['review', botId, id])
}

function sampleKey(botId: string, id: string) {
  return JSON.stringify(['sample', botId, id])
}

export function consumeLearningSamples(botId: string, sources: string[], retainEvidence = false) {
  const db = getDb()
  const ack = db.prepare(
    "UPDATE bot_learning_records SET kind='delivered' WHERE bot_id=? AND record_id=? AND kind='pending'",
  )
  const clearEvidence = db.prepare(
    "DELETE FROM bot_learning_records WHERE bot_id=? AND record_id=? AND kind='evidence'",
  )
  for (const id of sources) {
    ack.run(botId, sampleKey(botId, id))
    if (!retainEvidence) clearEvidence.run(botId, JSON.stringify(['evidence', botId, id]))
  }
}

export function createSettledQueue(options: {
  enabled: (botId: string) => boolean
  runnable: (botId: string) => boolean
  recover: (botId: string) => Promise<void>
  dispatch: (sample: SettledSample, signal: AbortSignal, onRevision: (hash: string) => void) => Promise<{ error?: string }>
  isBusy?: (botId: string) => boolean
  sideDebounceMs?: number
}) {
  const db = getDb()
  ensureBotHomeSchema(db)
  const sideDebounceMs = options.sideDebounceMs ?? SIDE_DEBOUNCE_MS
  const running = new Map<string, Promise<void>>()
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  const backoff = new Set<string>()
  const activeDrainRecordId = new Map<string, string>()
  const sideTimers = new Map<string, ReturnType<typeof setTimeout>>()
  const sideInFlight = new Map<string, Promise<void>>()
  const sideForwarded = new Map<string, Set<string>>()
  const lifetime = new AbortController()
  const retries = new Map<string, number>()

  function schedule(botId: string, hold = false) {
    if (hold) backoff.add(botId)
    if (timers.has(botId) || lifetime.signal.aborted) return
    const attempts = retries.get(botId) ?? 0
    retries.set(botId, Math.min(6, attempts + 1))
    const timer = setTimeout(
      () => {
        timers.delete(botId)
        backoff.delete(botId)
        void runHostReaction(() => drain(botId))
      },
      60_000 * 2 ** attempts,
    )
    timer.unref?.()
    timers.set(botId, timer)
  }

  function cancelSideTimer(botId: string) {
    const timer = sideTimers.get(botId)
    if (timer) {
      clearTimeout(timer)
      sideTimers.delete(botId)
    }
  }

  function clearSideState(botId: string) {
    cancelSideTimer(botId)
    sideForwarded.delete(botId)
  }

  async function flushSide(botId: string): Promise<void> {
    if (lifetime.signal.aborted || !options.isBusy?.(botId) || !options.runnable(botId)) return
    const rows = db
      .prepare("SELECT record_id, payload_json FROM bot_learning_records WHERE bot_id=? AND kind='pending' ORDER BY rowid")
      .all(botId) as Array<{ record_id: string; payload_json: string }>
    const currentDrainId = activeDrainRecordId.get(botId)
    const sent = sideForwarded.get(botId) ?? new Set<string>()
    const candidates = rows.filter((row) => row.record_id !== currentDrainId && !sent.has(row.record_id))
    if (!candidates.length) return
    sideForwarded.set(botId, sent)
    const samples: SettledSample[] = []
    for (const row of candidates) {
      sent.add(row.record_id)
      samples.push(JSON.parse(row.payload_json) as SettledSample)
    }
    const first = samples[0]!
    const batchedSessionIds = samples.map((s) => s.sessionId)
    try {
      const result = await options.dispatch(
        { ...first, batchedSessionIds },
        lifetime.signal,
        () => {},
      )
      if (result.error) {
        for (const row of candidates) sent.delete(row.record_id)
      }
    } catch {
      for (const row of candidates) sent.delete(row.record_id)
    }
  }

  function scheduleSideFlush(botId: string) {
    if (lifetime.signal.aborted || !options.isBusy?.(botId)) return
    cancelSideTimer(botId)
    const timer = setTimeout(() => {
      sideTimers.delete(botId)
      const prev = sideInFlight.get(botId) ?? Promise.resolve()
      const next = prev.catch(() => undefined).then(() => runHostReaction(() => flushSide(botId)))
      sideInFlight.set(botId, next)
      void next.finally(() => {
        if (sideInFlight.get(botId) === next) sideInFlight.delete(botId)
      })
    }, sideDebounceMs)
    timer.unref?.()
    sideTimers.set(botId, timer)
  }

  function drain(botId: string): Promise<void> {
    const current = running.get(botId)
    if (current) return current
    const task = Promise.resolve()
      .then(async () => {
        if (!options.runnable(botId)) return schedule(botId)
        await options.recover(botId)
        const tried = new Set<string>()
        while (!lifetime.signal.aborted) {
          const rows = db
            .prepare(
              "SELECT record_id,payload_json FROM bot_learning_records WHERE bot_id=? AND kind='pending' ORDER BY rowid",
            )
            .all(botId) as Array<{ record_id: string; payload_json: string }>
          if (!rows.length) {
            retries.delete(botId)
            backoff.delete(botId)
            clearTimeout(timers.get(botId))
            timers.delete(botId)
            return
          }
          if (!options.runnable(botId)) return schedule(botId)
          const row = rows.find((item) => !tried.has(item.record_id))
          if (!row) return schedule(botId)
          tried.add(row.record_id)
          activeDrainRecordId.set(botId, row.record_id)
          const event = JSON.parse(row.payload_json) as SettledSample
          const result = await options.dispatch(event, lifetime.signal, (hash) => {
            db.prepare('UPDATE bot_learning_records SET revision_id=? WHERE record_id=? AND bot_id=?').run(
              hash,
              row.record_id,
              botId,
            )
          })
          activeDrainRecordId.delete(botId)
          if (lifetime.signal.aborted) return
          if (!result.error) {
            backoff.delete(botId)
            saveLearningRecord(botId, row.record_id, 'delivered', { sessionId: event.sessionId })
          } else if (learningRecord(botId, row.record_id)?.kind !== 'pending') {
            continue
          } else if (!/readable (batch|samples)/i.test(result.error)) {
            return schedule(botId, true)
          }
        }
      })
      .catch((error) => {
        if (lifetime.signal.aborted) return
        log.warn('[bots] settled queue paused for %s: %s', botId, String(error))
        schedule(botId, true)
      })
      .finally(() => {
        activeDrainRecordId.delete(botId)
        running.delete(botId)
      })
    running.set(botId, task)
    return task
  }

  return {
    revisionOf(botId: string, sessionId: string) {
      const row = db
        .prepare('SELECT revision_id FROM bot_learning_records WHERE record_id=? AND bot_id=?')
        .get(sampleKey(botId, sessionId), botId) as { revision_id?: string } | undefined
      return row?.revision_id
    },
    notifyBusy(botId: string) {
      scheduleSideFlush(botId)
    },
    cancelSideTimer,
    async waitSideFlush(botId: string) {
      const current = sideInFlight.get(botId)
      if (current) await current.catch(() => undefined)
    },
    clearSideState,
    async enqueue(input: SettledSample) {
      const { botId, sessionId } = input
      if (
        lifetime.signal.aborted ||
        !sessionId ||
        !options.enabled(botId) ||
        learningRecord(botId, reviewKey(botId, sessionId))
      )
        return
      const key = sampleKey(botId, sessionId)
      if (!learningRecord(botId, key)) saveLearningRecord(botId, key, 'pending', input)
      if (options.isBusy?.(botId)) {
        scheduleSideFlush(botId)
        return
      }
      if (backoff.has(botId)) return
      return runHostReaction(() => drain(botId))
    },
    resume() {
      const rows = db
        .prepare("SELECT DISTINCT bot_id FROM bot_learning_records WHERE kind IN ('pending', 'publishing')")
        .all() as Array<{
        bot_id: string
      }>
      for (const { bot_id } of rows) {
        backoff.delete(bot_id)
        void runHostReaction(() => drain(bot_id))
      }
    },
    dispose() {
      lifetime.abort()
      for (const timer of timers.values()) clearTimeout(timer)
      for (const timer of sideTimers.values()) clearTimeout(timer)
    },
  }
}
