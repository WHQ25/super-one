import { resolveBehaviorRuntimeDir, snapshotRevision } from '@superone/runtime/bot'
import { getDb } from '../db/database'
import { setBotKv } from '../db/db-bot-home'
import type { BotHomeService } from './bot-home-service'
import { consumeLearningSamples, learningRecord, reviewKey, saveLearningRecord } from './bot-learning-queue'

export interface ReviewReceipt {
  id: string
  sources: string[]
  ack?: { key: string; value: unknown }
  reactions: Array<{ id: string; messageId: string; sessionId: string; emoji: string }>
  withdrawn: string[]
}

export function batchKey(botId: string, sources: string[]) {
  return JSON.stringify(['batch', botId, sources])
}

export function createReviewReceipts(home: BotHomeService, isCustom: (botId: string) => boolean) {
  const db = getDb()

  function announce(botId: string, status: 'failed' | 'completed', text: string) {
    const reply = home.beginReply({ botId, authorKind: 'system', initialText: text })
    home.finishReply({ entryId: reply.entry.entryId, writerToken: reply.writerToken, status, text })
  }

  function consume(botId: string, { ack, sources }: ReviewReceipt, retainEvidence = false) {
    if (typeof ack?.key === 'string' && ack.key.startsWith('evolution.')) setBotKv(db, botId, ack.key, ack.value)
    consumeLearningSamples(botId, sources, retainEvidence)
  }

  // The caller commits the deployment record or successful turn in this transaction.
  function confirm(botId: string, receipt: ReviewReceipt, after: string) {
    const { id, sources, reactions, withdrawn } = receipt
    const key = batchKey(botId, sources)
    if (sources.length && learningRecord(botId, key)?.kind === 'reviewed') return
    consume(botId, receipt)
    for (const previous of withdrawn) saveLearningRecord(botId, previous, 'withdrawn', { id })
    for (const { id: reactionId, ...reaction } of reactions) {
      saveLearningRecord(botId, 'reaction:' + reactionId, 'feedback', { id, ...reaction })
    }
    if (sources.length) saveLearningRecord(botId, key, 'reviewed', { id, after }, { codeRevision: after })
  }

  function recordVerification(
    botId: string,
    sessionId: string | undefined,
    hash: string | undefined,
    passed: boolean,
    receipt?: ReviewReceipt,
  ) {
    db.transaction(() => {
      saveLearningRecord(
        botId,
        JSON.stringify(['check', botId, sessionId, hash]),
        passed ? 'deployed' : 'rejected',
        { sessionId, hash, passed },
        { codeRevision: hash },
      )
      if (passed && hash) {
        if (isCustom(botId)) home.setHomeRevisions(botId, hash)
        if (!receipt?.sources.length) return
        confirm(botId, receipt, hash)
        const key = reviewKey(botId, receipt.id)
        const review = learningRecord(botId, key)
        saveLearningRecord(
          botId,
          key,
          'reviewed',
          { ...review?.data, after: hash, verification: { hash, passed } },
          { codeRevision: hash },
        )
      } else if (receipt?.sources.length) {
        const key = batchKey(botId, receipt.sources)
        if (learningRecord(botId, key)?.kind === 'publishing')
          saveLearningRecord(botId, key, 'failed', { id: sessionId })
      }
    })()
  }

  // Only a crash between the Git ref update and the SQLite commit needs reconciliation.
  // A later rollback must never cause the same batch to be sent to a model again.
  async function recover(botId: string, path: string, signal: AbortSignal) {
    const rows = db
      .prepare("SELECT record_id, payload_json FROM bot_learning_records WHERE bot_id=? AND kind='publishing'")
      .all(botId) as Array<{ record_id: string; payload_json: string }>
    if (!rows.length) return
    const deployed = snapshotRevision(await resolveBehaviorRuntimeDir(path, 'custom'))
    signal.throwIfAborted()
    for (const row of rows) {
      const receipt = JSON.parse(row.payload_json) as ReviewReceipt & { hash: string }
      db.transaction(() => {
        if (learningRecord(botId, row.record_id)?.kind !== 'publishing') return
        if (receipt.hash === deployed) {
          recordVerification(botId, receipt.id, deployed, true, receipt)
          return
        }
        // The ref may have been changed manually. Preserve evidence for inspection.
        consume(botId, receipt, true)
        saveLearningRecord(botId, row.record_id, 'unconfirmed', receipt)
        announce(
          botId,
          'failed',
          'Review publication interrupted. Check the deployed version before retrying manually.',
        )
      })()
    }
  }
  return { confirm, recover, recordVerification, announce }
}
