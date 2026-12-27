import { botHomeIdFor } from '@superone/shared/bot-home'
import { getDb } from '../db/database'
import { ensureBotHomeSchema } from '../db/db-bot-home'
import type { BotRuntimeHost } from './bot-runtime-host'
import log from '../logger'

type Sample = Parameters<BotRuntimeHost['notifySessionSettled']>[0]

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

// Session events survive a restart independently of the programmable batching
// policy. A successful delivery acknowledges one event, not a whole queue.
export function createLearningQueue(options: {
  enabled: (botId: string) => boolean
  runnable: (botId: string) => boolean
  recover: (botId: string) => Promise<void>
  dispatch: (sample: Sample, signal: AbortSignal, onRevision: (hash: string) => void) => Promise<{ error?: string }>
}) {
  const db = getDb()
  ensureBotHomeSchema(db)
  const running = new Map<string, Promise<void>>()
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  const lifetime = new AbortController()
  const retries = new Map<string, number>()
  function schedule(botId: string) {
    if (timers.has(botId) || lifetime.signal.aborted) return
    const attempts = retries.get(botId) ?? 0
    retries.set(botId, Math.min(6, attempts + 1))
    const timer = setTimeout(
      () => {
        timers.delete(botId)
        void drain(botId)
      },
      60_000 * 2 ** attempts,
    )
    timer.unref?.()
    timers.set(botId, timer)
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
            clearTimeout(timers.get(botId))
            timers.delete(botId)
            return
          }
          if (!options.runnable(botId)) return schedule(botId)
          const row = rows.find((item) => !tried.has(item.record_id))
          if (!row) return schedule(botId)
          tried.add(row.record_id)
          const event = JSON.parse(row.payload_json) as Sample
          const result = await options.dispatch(event, lifetime.signal, (hash) => {
            db.prepare('UPDATE bot_learning_records SET revision_id=? WHERE record_id=? AND bot_id=?').run(
              hash,
              row.record_id,
              botId,
            )
          })
          if (lifetime.signal.aborted) return
          if (!result.error) {
            saveLearningRecord(botId, row.record_id, 'delivered', { sessionId: event.sessionId })
          } else if (learningRecord(botId, row.record_id)?.kind !== 'pending') {
            // A release can commit the batch before its model connection ends.
            continue
          } else if (!/readable (batch|samples)/i.test(result.error)) {
            // Preserve FIFO on model failures. Missing transcripts must not
            // prevent newer readable samples from forming a batch.
            return schedule(botId)
          }
        }
      })
      .catch((error) => {
        if (lifetime.signal.aborted) return
        log.warn('[bots] learning queue paused for %s: %s', botId, String(error))
        schedule(botId)
      })
      .finally(() => {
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
    async enqueue(input: Sample) {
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
      return drain(botId)
    },
    resume() {
      const rows = db
        .prepare("SELECT DISTINCT bot_id FROM bot_learning_records WHERE kind IN ('pending', 'publishing')")
        .all() as Array<{
        bot_id: string
      }>
      for (const { bot_id } of rows) void drain(bot_id)
    },
    dispose() {
      lifetime.abort()
      for (const timer of timers.values()) clearTimeout(timer)
    },
  }
}
