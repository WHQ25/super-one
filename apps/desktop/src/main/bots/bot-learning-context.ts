import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, type Dirent } from 'node:fs'
import { join } from 'node:path'
import { BOT_REACTION_SENTIMENTS, type BotNoteChange, type BotReactionEmoji } from '@superone/shared/bot'
import { botMemoryDir } from '@superone/runtime/fs/bot-home'
import { listRecentBotReactionsForReview } from '../db/db-bot-reactions'
import type { BotBehaviorReactionSummary } from './bot-behaviors-service'

const SECRET_PATTERNS = [
  /sk-[A-Za-z0-9_-]{12,}/g,
  /ghp_[A-Za-z0-9]{16,}/g,
  /Bearer\s+[A-Za-z0-9._-]{12,}/gi,
  /(?:api[_-]?key|token|secret|password)\s*[:=]\s*['"]?[A-Za-z0-9._-]{8,}['"]?/gi,
]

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
    excludeNames: new Set(['.behaviors-runtime', '.action-snapshots']),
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

export function redactSecrets(input: string): string {
  let out = input
  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern, '[REDACTED]')
  }
  return out
}

export function redactText(input: string): string {
  return redactSecrets(input).slice(0, 2000)
}
