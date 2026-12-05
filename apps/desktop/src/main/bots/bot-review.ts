/**
 * Self-learning (docs/features/bots.md §Self-learning). After work, a bot
 * reviews what happened in an ephemeral fork of its thread — the side-chat
 * mechanism: full context, never stored, nothing said reaches the thread — and
 * saves facts, playbooks and the user's corrections as notes. The host diffs
 * the bot's notes and USER.md around the review and names what changed in one
 * row of the Home Thread.
 *
 * Reviews never overlap per bot and never start while the thread is busy or
 * waiting on the user. The reviewer works on a `ReviewThread`: a local Home
 * Thread forks as a side chat here; a node bot's thread forks on its node
 * (`bots/bot-node-review.ts`), so the triggers, prompt and diff stay one.
 */

import { createHash, randomUUID } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import type { AgentEvent, ChatMessage } from '@superone/shared/agent-types'
import { botLearnedNotice, botReviewPrompt, type BotMessageReaction, type BotNoteChange } from '@superone/shared/bot'
import { BOT_MACHINE, botMachineFile, botMemoryDir, botUserFile } from '@superone/runtime/fs/bot-home'
import { listRecentBotReactionsForReview } from '../db/db-bot-reactions'
import type { BotRow } from '../db/db-bots'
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

export type FileState = Map<string, { hash: string; deprecated: boolean }>
export type BotNoteChanges = Array<{ path: string; change: BotNoteChange }>

/** A thread a review forks: where it runs, what it may change, and where the row goes. */
export interface ReviewThread {
  /** Mid-turn or waiting on the user: no review now. */
  busy(): Promise<boolean>
  /** User turns so far (routine and host turns left out). */
  userTurns(): Promise<number>
  memoryPath: string
  userPath: string
  machinePath?: string
  /** The notes and user file the review may change. */
  snapshot(): Promise<FileState>
  /** Fork the thread, run `prompt` as the fork's one turn, close the fork. False when it could not fork. */
  runFork(prompt: string, timeoutMs: number): Promise<boolean>
  /** After the review: carry what it changed to where it lasts (a node's USER.md copy back here). */
  settle?(before: FileState, after: FileState): Promise<void>
  /** The learned row naming `notes` in the bot's current Home Thread. */
  appendNotice(notes: BotNoteChanges): Promise<void>
}

export interface BotReviewerDeps {
  sessions: ReviewSessions
  bots: BotService
  superoneHome: () => string
  /** The thread of a bot that runs elsewhere (a node or sandbox); null for a bot on this machine. */
  remoteThread?: (bot: BotRow, threadSessionId: string) => ReviewThread | null
  /** Where the turn count at a thread's last review is kept. In memory when absent, which a restart forgets. */
  baselines?: BotReviewBaselines
}

export interface BotReviewBaselines {
  get(sessionId: string): number | null
  set(sessionId: string, botId: string, turns: number): void
}

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---/

/** The diff key of one note's text. */
export function noteState(text: string): { hash: string; deprecated: boolean } {
  const front = FRONTMATTER.exec(text)?.[1] ?? ''
  return { hash: createHash('sha1').update(text).digest('hex'), deprecated: /^(status:\s*deprecated|deprecated:\s*true)\s*$/m.test(front) }
}

function fileState(path: string): { hash: string; deprecated: boolean } | null {
  try {
    return noteState(readFileSync(path, 'utf8'))
  } catch {
    return null
  }
}

/** A file under `memory/` the diff counts: Markdown, not hidden, not the host-written index. */
export function isReviewedNote(name: string): boolean {
  return !name.startsWith('.') && name.endsWith('.md') && name !== 'index.md'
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
    else if (entry.isFile() && isReviewedNote(entry.name)) out.push(full)
  }
  return out
}

/** Every note under `memory/` (host-written index.md left out) and the shared USER.md. */
export function snapshotBotFiles(homePath: string, userPath: string, machinePath?: string): FileState {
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
  if (machinePath && existsSync(machinePath)) {
    const current = fileState(machinePath)
    if (current) state.set(BOT_MACHINE, current)
  }
  return state
}

export function diffBotFiles(before: FileState, after: FileState): BotNoteChanges {
  const changes: BotNoteChanges = []
  for (const [path, now] of after) {
    const was = before.get(path)
    if (!was) changes.push({ path, change: 'added' })
    else if (was.hash !== now.hash) changes.push({ path, change: now.deprecated && !was.deprecated ? 'deprecated' : 'updated' })
  }
  for (const path of before.keys()) if (!after.has(path)) changes.push({ path, change: 'removed' })
  return changes.sort((a, b) => a.path.localeCompare(b.path))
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
  /** User turns counted at the last review (or when the thread was first seen), per Home Thread: read through to `deps.baselines`. */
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
    if (!this.dueByTurns(owner.bot.id, sessionId, userTurns(live.snapshot.messages))) return
    void this.review(owner.bot, sessionId, 'turns')
  }

  /**
   * Whether enough user turns passed since the thread's last review. A thread
   * counted for the first time starts from where it is, and so does one whose
   * count shrank (a compaction, a windowed transcript): a baseline above the
   * count would never be reached.
   */
  private dueByTurns(botId: string, sessionId: string, turns: number): boolean {
    let base = this.baseline.get(sessionId)
    if (base === undefined) {
      const stored = this.deps.baselines?.get(sessionId) ?? null
      if (stored !== null) this.baseline.set(sessionId, base = stored)
    }
    if (base === undefined || base > turns) {
      this.setBaseline(botId, sessionId, turns)
      return false
    }
    return turns - base >= (this.options.turns ?? BOT_REVIEW_TURNS)
  }

  private setBaseline(botId: string, sessionId: string, turns: number): void {
    this.baseline.set(sessionId, turns)
    try {
      this.deps.baselines?.set(sessionId, botId, turns)
    } catch (err) {
      log.warn('[bots] review count of %s not saved: %s', sessionId, err instanceof Error ? err.message : String(err))
    }
  }

  /**
   * A reply finished in the Home Thread of a bot that runs elsewhere (its
   * node's session activity): reviewed once enough user turns have passed,
   * like a local one.
   */
  async observeRemoteTurn(bot: BotRow, sessionId: string): Promise<void> {
    const thread = this.deps.remoteThread?.(bot, sessionId)
    if (!thread) return
    const turns = await thread.userTurns().catch(() => null)
    if (turns === null) return
    if (!this.dueByTurns(bot.id, sessionId, turns)) return
    await this.review(bot, sessionId, 'turns')
  }

  /**
   * Review `threadSessionId` in a fork. Null when it did not run (switched off,
   * one already running, the thread busy or waiting, nothing to fork).
   */
  async review(bot: BotRow, threadSessionId: string, reason: BotReviewReason): Promise<{ changes: BotNoteChanges } | null> {
    if (!this.deps.bots.isEnabled() || !bot.reviewEnabled || !this.deps.bots.canRun(bot) || !bot.homePath) return null
    if (this.running.has(bot.id)) return null
    const thread = this.deps.remoteThread?.(bot, threadSessionId) ?? this.localThread(bot, threadSessionId)
    this.running.add(bot.id)
    try {
      if (await thread.busy()) return null
      this.setBaseline(bot.id, threadSessionId, await thread.userTurns())
      const before = await thread.snapshot()
      let reactions: BotMessageReaction[] = []
      try {
        reactions = listRecentBotReactionsForReview(bot.id, threadSessionId)
      } catch {
        // best effort: review without reactions when they cannot be read
      }
      const prompt = botReviewPrompt({
        memoryPath: thread.memoryPath,
        userPath: thread.userPath,
        machinePath: thread.machinePath,
        reason,
        reactions,
      })
      if (!await thread.runFork(prompt, this.options.timeoutMs ?? BOT_REVIEW_TIMEOUT_MS)) return null
      const after = await thread.snapshot()
      await thread.settle?.(before, after)
      const changes = diffBotFiles(before, after)
      if (changes.length) await thread.appendNotice(changes)
      log.info('[bots] review of %s (%s) changed %d file(s)', threadSessionId, reason, changes.length)
      return { changes }
    } catch (err) {
      log.warn('[bots] review of %s failed: %s', threadSessionId, err instanceof Error ? err.message : String(err))
      return null
    } finally {
      this.running.delete(bot.id)
    }
  }

  /** A Home Thread on this machine: forked as a side chat, its row appended to the current Home Thread. */
  private localThread(bot: BotRow, threadSessionId: string): ReviewThread {
    const { sessions, bots } = this.deps
    const home = bot.homePath!
    const userPath = botUserFile(this.deps.superoneHome())
    const machinePath = botMachineFile(this.deps.superoneHome(), bot.spec?.computer)
    const live = () => sessions.getSession(threadSessionId)
    return {
      memoryPath: botMemoryDir(home),
      userPath,
      machinePath,
      busy: async () => {
        const thread = live()
        return !!thread && (thread.isStreaming() || thread.getPendingInteractions().length > 0)
      },
      userTurns: async () => userTurns(live()?.snapshot.messages ?? []),
      snapshot: async () => snapshotBotFiles(home, userPath, machinePath),
      runFork: async (prompt, timeoutMs) => {
        const forkId = randomUUID()
        bots.markReviewSession(forkId, true)
        try {
          const started = await startSideChat(sessions, { parentSessionId: threadSessionId }, () => {}, { sessionId: forkId, instructions: '' })
          if (!started.ok) {
            log.info('[bots] review of %s skipped: %s', threadSessionId, started.error)
            return false
          }
          const fork = sessions.getSession(forkId)
          if (!fork) return false
          const ended = turnEnded(sessions, forkId, timeoutMs)
          try {
            await runHostReaction(() => fork.send({ content: prompt, clientMessageId: `bot-review-${forkId}` } as Parameters<typeof fork.send>[0]))
          } catch (err) {
            ended.cancel()
            throw err
          }
          if (await ended.done === 'timeout') {
            log.warn('[bots] review of %s timed out', threadSessionId)
            await fork.interrupt?.().catch(() => {})
          }
          return true
        } finally {
          await closeSideChat(sessions, forkId).catch(() => false)
          bots.markReviewSession(forkId, false)
        }
      },
      appendNotice: async (notes) => {
        const target = bots.ensureHomeThread(bot.id).sessionId ?? threadSessionId
        const session = sessions.getSession(target) ?? sessions.resumeSession(target, { passive: true })
        session.appendTranscriptMessage(botLearnedNotice(bot.id, notes))
      },
    }
  }
}
