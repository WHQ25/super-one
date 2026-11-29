/**
 * Self-learning (docs/features/bots.md §Self-learning). After work, a bot
 * reviews what happened in an ephemeral fork of its thread — the side-chat
 * mechanism: full context, never stored, nothing said reaches the thread — and
 * saves facts, playbooks and the user's corrections as notes. The host diffs
 * the bot's notes and USER.md around the review and names what changed in one
 * row of the Home Thread.
 *
 * Reviews never overlap per bot and never start while the thread is busy or
 * waiting on the user.
 */

import { createHash, randomUUID } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import type { AgentEvent, ChatMessage } from '@superone/shared/agent-types'
import { botReviewPrompt, type BotNoteChange } from '@superone/shared/bot'
import { buildBotNoticeMessage } from '@superone/shared/bot'
import { botMemoryDir, botUserFile } from '@superone/runtime/fs/bot-home'
import type { BotRow } from '../db-bots'
import log from '../logger'
import { runHostReaction } from '../session/control-context'
import { closeSideChat, startSideChat } from '../session/side-chat'
import type { SessionManager } from '../session/types'
import type { BotService } from './bot-service'

/** User turns in a Home Thread between reviews (Hermes's cadence). */
export const BOT_REVIEW_TURNS = 10
/** A review that runs longer is stopped; it has the thread's context and only file tools to use. */
export const BOT_REVIEW_TIMEOUT_MS = 15 * 60_000

/** Share of the context window past which an idle thread saves its memory before the harness compacts it. */
export const BOT_COMPACTION_RATIO = 0.8

export type BotReviewReason = 'turns' | 'rotation' | 'run' | 'compaction'

export type ReviewSessions = Pick<SessionManager, 'getSession' | 'createSession' | 'disposeSession' | 'resumeSession' | 'onAny'>

export interface BotReviewerDeps {
  sessions: ReviewSessions
  bots: BotService
  superoneHome: () => string
}

type FileState = Map<string, { hash: string; deprecated: boolean }>

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---/

function fileState(path: string): { hash: string; deprecated: boolean } | null {
  try {
    const text = readFileSync(path, 'utf8')
    const front = FRONTMATTER.exec(text)?.[1] ?? ''
    return { hash: createHash('sha1').update(text).digest('hex'), deprecated: /^(status:\s*deprecated|deprecated:\s*true)\s*$/m.test(front) }
  } catch {
    return null
  }
}

function walk(dir: string, out: string[] = []): string[] {
  let entries: import('node:fs').Dirent[]
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) walk(full, out)
    else if (entry.isFile() && entry.name.endsWith('.md') && entry.name !== 'index.md') out.push(full)
  }
  return out
}

/** Every note under `memory/` (host-written index.md left out) and the shared USER.md. */
export function snapshotBotFiles(homePath: string, userPath: string): FileState {
  const state: FileState = new Map()
  const memory = botMemoryDir(homePath)
  for (const file of walk(memory)) {
    const current = fileState(file)
    if (current) state.set(relative(memory, file).split(sep).join('/'), current)
  }
  if (existsSync(userPath)) {
    const current = fileState(userPath)
    if (current) state.set('USER.md', current)
  }
  return state
}

export function diffBotFiles(before: FileState, after: FileState): Array<{ path: string; change: BotNoteChange }> {
  const changes: Array<{ path: string; change: BotNoteChange }> = []
  for (const [path, now] of after) {
    const was = before.get(path)
    if (!was) changes.push({ path, change: 'added' })
    else if (was.hash !== now.hash) changes.push({ path, change: now.deprecated && !was.deprecated ? 'deprecated' : 'updated' })
  }
  for (const path of before.keys()) if (!after.has(path)) changes.push({ path, change: 'removed' })
  return changes.sort((a, b) => a.path.localeCompare(b.path))
}


function learnedText(notes: Array<{ path: string; change: BotNoteChange }>): string {
  return `Learned: ${notes.map((note) => `${note.path} (${note.change})`).join(', ')}`
}

function userTurns(messages: readonly ChatMessage[]): number {
  // Routine and other host turns are not the user's.
  return messages.filter((message) => message.role === 'user' && message.providerId !== 'system'
    && (!message.metadata?.source || message.metadata.source === 'user')).length
}

/** Waits for the fork's turn to end: idle after it was busy, or an error. */
export function turnEnded(sessions: Pick<SessionManager, 'onAny'>, sessionId: string, timeoutMs: number): { done: Promise<'idle' | 'error' | 'timeout'>; cancel: () => void } {
  let stop = () => {}
  let timer: ReturnType<typeof setTimeout> | undefined
  const done = new Promise<'idle' | 'error' | 'timeout'>((resolve) => {
    let busy = false
    stop = sessions.onAny((id, event: AgentEvent, replay) => {
      if (replay || id !== sessionId) return
      if (event.type === 'message_error') resolve('error')
      if (event.type !== 'status_change') return
      if (event.status === 'idle' && busy) resolve('idle')
      else if (event.status !== 'idle') busy = true
    })
    timer = setTimeout(() => resolve('timeout'), timeoutMs)
  })
  return { done: done.finally(() => { stop(); if (timer) clearTimeout(timer) }), cancel: () => { stop(); if (timer) clearTimeout(timer) } }
}

export class BotReviewer {
  /** User turns counted at the last review (or when the thread was first seen), per Home Thread. */
  private readonly baseline = new Map<string, number>()
  private readonly running = new Set<string>()
  /** Threads near a full context window, and those already reviewed for it since the last compaction. */
  private readonly nearFull = new Set<string>()
  private readonly savedForCompaction = new Set<string>()

  constructor(private readonly deps: BotReviewerDeps, private readonly options: { turns?: number; timeoutMs?: number } = {}) {}

  /**
   * Session events: an idle Home Thread with enough new user turns is
   * reviewed, and so is one near a full context window, once before each
   * compaction, so what it learned is written down before it is summarized.
   */
  observe(sessionId: string, event: AgentEvent): void {
    if (event.type === 'compact_boundary') {
      this.nearFull.delete(sessionId)
      this.savedForCompaction.delete(sessionId)
      return
    }
    if (event.type === 'message_usage') {
      if (event.contextTokens && event.contextWindow && event.contextTokens / event.contextWindow >= BOT_COMPACTION_RATIO) this.nearFull.add(sessionId)
      return
    }
    if (event.type !== 'status_change' || event.status !== 'idle') return
    const owner = this.deps.bots.sessionBot(sessionId)
    if (!owner || owner.review || owner.role !== 'home') return
    const live = this.deps.sessions.getSession(sessionId)
    if (!live) return
    if (this.nearFull.has(sessionId) && !this.savedForCompaction.has(sessionId)) {
      this.savedForCompaction.add(sessionId)
      void this.review(owner.bot, sessionId, 'compaction')
      return
    }
    const turns = userTurns(live.snapshot.messages)
    const base = this.baseline.get(sessionId)
    if (base === undefined) {
      this.baseline.set(sessionId, turns)
      return
    }
    if (turns - base < (this.options.turns ?? BOT_REVIEW_TURNS)) return
    void this.review(owner.bot, sessionId, 'turns')
  }

  /**
   * Review `threadSessionId` in a fork. Null when it did not run (switched off,
   * one already running, the thread busy or waiting, nothing to fork).
   */
  async review(bot: BotRow, threadSessionId: string, reason: BotReviewReason): Promise<{ changes: Array<{ path: string; change: BotNoteChange }> } | null> {
    if (!this.deps.bots.isEnabled() || !bot.reviewEnabled || bot.pausedAt || !bot.homePath) return null
    if (this.running.has(bot.id)) return null
    const thread = this.deps.sessions.getSession(threadSessionId)
    if (thread && (thread.isStreaming() || thread.getPendingInteractions().length > 0)) return null
    this.running.add(bot.id)
    const forkId = randomUUID()
    const home = bot.homePath
    const userPath = botUserFile(this.deps.superoneHome())
    try {
      if (thread) this.baseline.set(threadSessionId, userTurns(thread.snapshot.messages))
      const before = snapshotBotFiles(home, userPath)
      this.deps.bots.markReviewSession(forkId, true)
      const started = await startSideChat(this.deps.sessions, { parentSessionId: threadSessionId }, () => {}, { sessionId: forkId, instructions: '' })
      if (!started.ok) {
        log.info('[bots] review of %s skipped: %s', threadSessionId, started.error)
        return null
      }
      const fork = this.deps.sessions.getSession(forkId)
      if (!fork) return null
      const ended = turnEnded(this.deps.sessions, forkId, this.options.timeoutMs ?? BOT_REVIEW_TIMEOUT_MS)
      try {
        await runHostReaction(() => fork.send({
          content: botReviewPrompt({ memoryPath: botMemoryDir(home), userPath, reason }),
          clientMessageId: `bot-review-${forkId}`,
        } as Parameters<typeof fork.send>[0]))
      } catch (err) {
        ended.cancel()
        throw err
      }
      const outcome = await ended.done
      if (outcome === 'timeout') {
        log.warn('[bots] review of %s timed out', threadSessionId)
        await fork.interrupt?.().catch(() => {})
      }
      const changes = diffBotFiles(before, snapshotBotFiles(home, userPath))
      if (changes.length) this.appendLearned(bot, threadSessionId, changes)
      log.info('[bots] review of %s (%s) changed %d file(s)', threadSessionId, reason, changes.length)
      return { changes }
    } catch (err) {
      log.warn('[bots] review of %s failed: %s', threadSessionId, err instanceof Error ? err.message : String(err))
      return null
    } finally {
      await closeSideChat(this.deps.sessions, forkId).catch(() => false)
      this.deps.bots.markReviewSession(forkId, false)
      this.running.delete(bot.id)
    }
  }

  /** One compact row in the bot's current Home Thread naming the notes that changed. */
  private appendLearned(bot: BotRow, threadSessionId: string, notes: Array<{ path: string; change: BotNoteChange }>): void {
    const target = this.deps.bots.ensureHomeThread(bot.id).sessionId ?? threadSessionId
    const session = this.deps.sessions.getSession(target) ?? this.deps.sessions.resumeSession(target, { passive: true })
    session.appendTranscriptMessage(buildBotNoticeMessage({ kind: 'learned', botId: bot.id, notes }, learnedText(notes)))
  }
}
