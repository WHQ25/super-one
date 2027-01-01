import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, type Dirent } from 'node:fs'
import { join } from 'node:path'
import { BOT_REACTION_SENTIMENTS, type BotNoteChange, type BotReactionEmoji } from '@superone/shared/bot'
import { botMemoryDir } from '@superone/runtime/fs/bot-home'
import { resolveBehaviorRuntimeDir, snapshotRevision } from '@superone/runtime/bot'
import { getDb } from '../db/database'
import { setBotKv } from '../db/db-bot-home'
import { listRecentBotReactionsForReview } from '../db/db-bot-reactions'
import type { BotBehaviorReactionSummary } from './bot-behaviors-service'
import type { BotHomeService } from './bot-home-service'
import { redactText } from './bot-redaction'
import { consumeLearningSamples, learningRecord, reviewKey, saveLearningRecord } from './bot-settled-queue'

export interface ReviewReceipt {
  id: string
  sources: string[]
  extraSources?: string[]
  ack?: { key: string; value: unknown }
  reactions: Array<{ id: string; messageId: string; sessionId: string; emoji: string }>
  withdrawn: string[]
}

interface EvolutionFileSnap {
  hash: string
  deprecated: boolean
}

function isDeprecatedFrontmatter(text: string): boolean {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)
  if (!match?.[1]) return false
  return /^\s*status\s*:\s*deprecated\s*$/im.test(match[1])
}

function hashEvolutionFile(filePath: string, checkDeprecated: boolean): EvolutionFileSnap | null {
  try {
    const buf = readFileSync(filePath)
    return {
      hash: createHash('sha1').update(buf).digest('hex'),
      deprecated: checkDeprecated ? isDeprecatedFrontmatter(buf.toString('utf8')) : false,
    }
  } catch {
    return null
  }
}

function walkEvolutionDir(
  dir: string,
  prefix: string,
  out: Map<string, EvolutionFileSnap>,
  options?: { onlyMarkdown?: boolean; excludeNames?: ReadonlySet<string>; checkDeprecated?: boolean },
): void {
  if (!existsSync(dir)) return
  let entries: Dirent[]
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (entry.name === '.git' || entry.name === 'node_modules' || entry.name === '.DS_Store') continue
    if (options?.excludeNames?.has(entry.name)) continue
    const full = join(dir, entry.name)
    const rel = `${prefix}/${entry.name}`
    if (entry.isDirectory()) {
      walkEvolutionDir(full, rel, out, options)
      continue
    }
    if (!entry.isFile()) continue
    if (options?.onlyMarkdown && !entry.name.endsWith('.md')) continue
    const snap = hashEvolutionFile(full, Boolean(options?.checkDeprecated))
    if (snap) out.set(rel, snap)
  }
}

export function snapshotEvolutionArtifacts(
  homePath: string,
  userPath?: string,
  machinePath?: string,
): Map<string, EvolutionFileSnap> {
  const out = new Map<string, EvolutionFileSnap>()
  const singles: Array<[string, string | undefined]> = [
    ['SOUL.md', join(homePath, 'SOUL.md')],
    ['USER.md', userPath],
    ['MACHINE.md', machinePath],
  ]
  for (const [label, filePath] of singles) {
    if (!filePath || !existsSync(filePath)) continue
    const snap = hashEvolutionFile(filePath, false)
    if (snap) out.set(label, snap)
  }
  walkEvolutionDir(botMemoryDir(homePath), 'memory', out, {
    onlyMarkdown: true,
    excludeNames: new Set(['index.md']),
    checkDeprecated: true,
  })
  walkEvolutionDir(join(homePath, '.agents', 'skills'), '.agents/skills', out)
  walkEvolutionDir(join(homePath, 'behaviors'), 'behaviors', out, {
    excludeNames: new Set([
      '.behaviors-runtime',
      '.action-snapshots',
      '.pipeline-lock.json',
      '.pipeline-declaration.json',
      '.pipeline-release.json',
    ]),
  })
  walkEvolutionDir(join(homePath, 'actions'), 'actions', out, {
    excludeNames: new Set(['.actions-runtime']),
  })
  return out
}

export function diffEvolutionArtifacts(
  before: ReadonlyMap<string, EvolutionFileSnap>,
  after: ReadonlyMap<string, EvolutionFileSnap>,
): Array<{ path: string; change: BotNoteChange }> {
  const out: Array<{ path: string; change: BotNoteChange }> = []
  for (const [path, snap] of after) {
    const prev = before.get(path)
    if (!prev) {
      out.push({ path, change: snap.deprecated ? 'deprecated' : 'added' })
    } else if (prev.hash !== snap.hash) {
      out.push({ path, change: !prev.deprecated && snap.deprecated ? 'deprecated' : 'updated' })
    }
  }
  for (const path of before.keys()) {
    if (!after.has(path)) {
      out.push({ path, change: 'removed' })
    }
  }
  out.sort((a, b) => a.path.localeCompare(b.path))
  return out.slice(0, 50)
}

export function readRecentReactionSummaries(botId: string, sessionId: string, limit = 20): BotBehaviorReactionSummary[] {
  try {
    return listRecentBotReactionsForReview(botId, sessionId, limit).map((reaction) => {
      const sentiment = BOT_REACTION_SENTIMENTS[reaction.emoji as BotReactionEmoji]?.label
      const excerpt = reaction.messageExcerpt?.trim()
      return {
        id: reaction.id,
        messageId: reaction.messageId,
        sessionId: reaction.sessionId,
        emoji: reaction.emoji,
        ...(sentiment ? { sentiment } : {}),
        ...(excerpt ? { messageExcerpt: redactText(excerpt).slice(0, 160) } : {}),
        createdAt: reaction.createdAt,
      }
    })
  } catch {
    return []
  }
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

  function consume(botId: string, { ack, sources, extraSources }: ReviewReceipt, retainEvidence = false) {
    if (typeof ack?.key === 'string' && ack.key.startsWith('evolution.')) setBotKv(db, botId, ack.key, ack.value)
    const allSources = extraSources?.length ? [...new Set([...sources, ...extraSources])] : sources
    consumeLearningSamples(botId, allSources, retainEvidence)
  }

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
