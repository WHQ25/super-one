import type { AgentEvent, ChatMessage } from '@superone/shared/agent-types'
import type {
  ReviewDiffSource,
  ReviewFileDiff,
  ReviewSessionData,
  ReviewSelection,
  ReviewTurnDiff,
} from '@superone/shared/review-types'
import { parseRemoteProjectKey } from '@superone/shared/remote-resource-key'
import { loadSessionState, projectPathOfSession, sessionExists } from '../db/db-sessions'
import log from '../logger'
import type { SessionManagerImpl } from '../session/session-manager'
import {
  canonicalDirectory,
  capturePrivateTreeSnapshot,
  diffPrivateTrees,
  resolveGitRepoInfo,
} from './git-private-snapshot'
import { WorktreeIndex, includeBinaryChanges, type BinaryIndex } from './worktree-index'
import { storeVersions } from './review-versions'
import { nextSessionNet } from './session-net'
import { sumFileDiffTotals } from './patch-utils'
import {
  removeLegacySnapshot,
  sweepSnapshotDirectories,
} from './snapshot-storage'
import {
  buildTurnsFromTranscript,
  extractTurnToolDiffs,
  extractTurnToolTouchedPaths,
  mergeFileDiffLists,
} from './tool-diff-extract'
import {
  deleteSessionReviewData,
  lastReviewTurnIndex,
  listTurnDiffs,
  loadSessionNetDiff,
  saveReviewTurn,
} from './turn-diff-repo'

interface ActiveTurnState {
  sessionId: string
  turnIndex: number
  userMessageId: string
  promptPreview: string
  cwd: string
  canonicalCwd: string
  index?: WorktreeIndex
  earlyStart?: boolean
  baselineReady?: boolean
  beforeBinary: BinaryIndex
  beforeTreePromise: Promise<string | null>
  concurrent: boolean
  peerSessionIds: Set<string>
  startMessageCount: number
}

interface SessionSnapshotBook {
  sessionId: string
  indexes: Set<WorktreeIndex>
  finalizing: Promise<void>
  discarded: boolean
  idleTimer?: NodeJS.Timeout
  pending: number
  releaseWhenIdle: boolean
  nextTurnIndex: number
}

function promptPreviewFromMessage(msg: ChatMessage): string {
  for (const block of msg.content ?? []) {
    if (block.type === 'text' && block.text.trim()) {
      const compact = block.text.trim().replace(/\s+/g, ' ')
      return compact.length > 80 ? `${compact.slice(0, 79)}…` : compact
    }
  }
  return ''
}

export class TurnDiffTracker {
  private worktrees = new Map<string, WorktreeIndex>()
  private activeTurns = new Map<string, ActiveTurnState>()
  private activeByCwd = new Map<string, Set<string>>()
  private sessionBooks = new Map<string, SessionSnapshotBook>()
  private pending = new Set<Promise<unknown>>()
  private closing?: Promise<void>
  private closed = false
  private unsub: (() => void) | null = null

  constructor(private readonly sessionManager: SessionManagerImpl) {}

  attach(): void {
    if (this.unsub || this.closing) return
    // The old layout can survive deletion of the session row.
    this.track(sweepSnapshotDirectories((id) =>
      !this.closed && (sessionExists(id) || lastReviewTurnIndex(id) > 0),
    ))
    this.unsub = this.sessionManager.onAny((sessionId, event, replay) => {
      if (!replay) this.handleEvent(sessionId, event)
    })
  }

  private track(work: Promise<unknown>, book?: SessionSnapshotBook): void {
    if (book) book.pending++
    const done = work.catch((err) => {
      log.warn('[TurnDiffTracker] snapshot task failed sid=%s:', book?.sessionId, err)
    }).finally(() => {
      this.pending.delete(done)
      if (!book) return
      book.pending--
      if (book.releaseWhenIdle) this.releaseSession(book.sessionId)
      else if (!book.pending && !this.activeTurns.has(book.sessionId)) {
        // Share hot indexes briefly, including across read-only turns. The last
        // owner tears down the watcher and all private objects even if the
        // host keeps the conversation loaded indefinitely.
        book.idleTimer = setTimeout(() => this.releaseSession(book.sessionId), 60_000)
        book.idleTimer.unref()
        this.compactIdleIndexes(book)
      }
    })
    this.pending.add(done)
  }

  private compactIdleIndexes(book: SessionSnapshotBook) {
    for (const index of book.indexes) {
      const busy = [...this.sessionBooks.values()].some(owner =>
        owner.indexes.has(index) && (owner.pending || this.activeTurns.has(owner.sessionId)))
      if (!busy && index.needsCollection()) this.track(index.collect())
    }
  }

  dispose(): Promise<void> {
    return this.closing ??= this.shutdown()
  }

  private async shutdown(): Promise<void> {
    this.unsub?.()
    this.unsub = null
    for (const id of this.sessionBooks.keys()) this.cleanupSession(id)
    // Leave headroom under the signal handler's 3s exit deadline. The next
    // startup reclaims leftovers. No late result may reopen the database.
    let timer: NodeJS.Timeout | undefined
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, 2500)
    })
    try {
      await Promise.race([this.drain(), timeout])
    } finally {
      clearTimeout(timer)
      this.closed = true
    }
  }

  private async drain(): Promise<void> {
    // Finishing a turn may enqueue the final directory removal.
    while (this.pending.size) await Promise.allSettled(this.pending)
  }

  releaseSession(sessionId: string): void {
    const book = this.sessionBooks.get(sessionId)
    if (!book) return
    clearTimeout(book.idleTimer)
    book.releaseWhenIdle = true
    if (book.pending || this.activeTurns.has(sessionId)) return
    this.sessionBooks.delete(sessionId)
    for (const index of book.indexes) {
      if (--index.owners) continue
      this.worktrees.delete(index.repo.repoRoot)
      this.track(index.dispose())
    }
  }

  private takeActiveTurn(sessionId: string): ActiveTurnState | undefined {
    const active = this.activeTurns.get(sessionId)
    if (active) {
      this.removeActiveCwd(active.canonicalCwd, sessionId)
      this.activeTurns.delete(sessionId)
    }
    return active
  }

  cleanupSession(sessionId: string): void {
    this.takeActiveTurn(sessionId)
    this.releaseSession(sessionId)
  }

  deleteSession(sessionId: string): void {
    const book = this.sessionBooks.get(sessionId)
    if (book) book.discarded = true
    this.cleanupSession(sessionId)
    this.track(removeLegacySnapshot(sessionId))
    if (!this.closed) {
      try { deleteSessionReviewData(sessionId) }
      catch (err) { log.warn('[review] history cleanup failed sid=%s:', sessionId, err) }
    }
  }

  private addActiveCwd(canonicalCwd: string, sessionId: string): Set<string> {
    let set = this.activeByCwd.get(canonicalCwd)
    if (!set) {
      set = new Set()
      this.activeByCwd.set(canonicalCwd, set)
    }
    const peers = new Set<string>()
    for (const existingId of set) {
      if (existingId === sessionId) continue
      peers.add(existingId)
      const peerTurn = this.activeTurns.get(existingId)
      if (peerTurn) {
        peerTurn.concurrent = true
        peerTurn.peerSessionIds.add(sessionId)
      }
    }
    set.add(sessionId)
    return peers
  }

  private removeActiveCwd(canonicalCwd: string, sessionId: string): void {
    const set = this.activeByCwd.get(canonicalCwd)
    if (!set) return
    set.delete(sessionId)
    if (set.size === 0) this.activeByCwd.delete(canonicalCwd)
  }

  private getOrCreateBook(sessionId: string): SessionSnapshotBook {
    const existing = this.sessionBooks.get(sessionId)
    if (existing) return existing
    const book: SessionSnapshotBook = {
      sessionId,
      indexes: new Set(),
      finalizing: Promise.resolve(),
      discarded: false,
      pending: 0,
      releaseWhenIdle: false,
      nextTurnIndex: lastReviewTurnIndex(sessionId) + 1,
    }
    this.sessionBooks.set(sessionId, book)
    return book
  }

  private handleEvent(sessionId: string, event: AgentEvent): void {
    if (event.type === 'user_message_send_failed') {
      if (this.activeTurns.get(sessionId)?.userMessageId === event.clientMessageId) this.cleanupSession(sessionId)
      return
    }
    if (event.type === 'user_message_send_retried') {
      const message = this.sessionManager.getSession(sessionId)?.snapshot.messages.find(m => m.id === event.clientMessageId)
      if (message) this.onTurnStart(sessionId, message)
      return
    }
    if (event.type === 'message_start') {
      const active = this.activeTurns.get(sessionId)
      if (active && !active.baselineReady) active.earlyStart = true
      return
    }
    if (event.type === 'user_message_appended') {
      if (event.message.role !== 'user') return
      if (event.message.metadata?.transcriptBoundary && this.activeTurns.has(sessionId)) return
      this.onTurnStart(sessionId, event.message)
      return
    }
    if (
      event.type === 'message_complete' ||
      event.type === 'message_interrupted' ||
      event.type === 'message_error'
    ) {
      const assistantMessageId = 'messageId' in event && typeof event.messageId === 'string'
        ? event.messageId
        : null
      const book = this.sessionBooks.get(sessionId)
      if (book && this.activeTurns.has(sessionId)) {
        const finish = this.onTurnEnd(assistantMessageId, book, book.finalizing)
        book.finalizing = finish.catch(() => {})
        this.track(finish, book)
      }
    }
  }

  private onTurnStart(sessionId: string, userMessage: ChatMessage): void {
    const session = this.sessionManager.getSession(sessionId)
    if (!session) return
    const snapshot = session.snapshot
    const cwd = snapshot.cwd || snapshot.projectPath
    if (!cwd || parseRemoteProjectKey(cwd)) return

    this.takeActiveTurn(sessionId)

    const book = this.getOrCreateBook(sessionId)
    clearTimeout(book.idleTimer)
    book.releaseWhenIdle = false
    // Register before the first await so a fast terminal event or disposal cannot
    // leave a late capture running without an owner.
    const active: ActiveTurnState = {
      sessionId,
      turnIndex: book.nextTurnIndex++,
      userMessageId: userMessage.id,
      promptPreview: promptPreviewFromMessage(userMessage),
      cwd,
      canonicalCwd: cwd,
      beforeBinary: new Map(),
      beforeTreePromise: Promise.resolve(null),
      concurrent: false,
      peerSessionIds: new Set(),
      startMessageCount: snapshot.messages.length,
    }
    this.activeTurns.set(sessionId, active)
    active.beforeTreePromise = this.captureBefore(active, book)
    this.track(active.beforeTreePromise, book)
  }

  private async captureBefore(active: ActiveTurnState, book: SessionSnapshotBook): Promise<string | null> {
    const { sessionId } = active
    const canonicalCwd = await canonicalDirectory(active.cwd)
    if (this.activeTurns.get(sessionId) !== active) return null
    active.canonicalCwd = canonicalCwd
    const repo = await resolveGitRepoInfo(canonicalCwd)
    if (this.activeTurns.get(sessionId) !== active) return null
    active.canonicalCwd = repo?.repoRoot ?? canonicalCwd
    active.peerSessionIds = this.addActiveCwd(active.canonicalCwd, sessionId)
    active.concurrent = active.peerSessionIds.size > 0
    if (!repo) return null
    const index = this.worktrees.get(repo.repoRoot) ?? new WorktreeIndex(repo)
    this.worktrees.set(repo.repoRoot, index)
    if (!book.indexes.has(index)) {
      book.indexes.add(index)
      index.owners++
    }
    active.index = index
    return index.run(async () => {
      const tree = await capturePrivateTreeSnapshot(repo, index.dir, index.state)
      active.beforeBinary = index.state.binary
      active.baselineReady = true
      return tree
    })
  }

  async awaitBaseline(sessionId: string): Promise<void> {
    await this.activeTurns.get(sessionId)?.beforeTreePromise.catch(() => null)
  }

  private collectPeerTouchedPaths(peerIds: ReadonlySet<string>, rootDir: string): Set<string> {
    const touched = new Set<string>()
    for (const peerId of peerIds) {
      const peerSession = this.sessionManager.getSession(peerId)
      if (!peerSession) continue
      const peerActive = this.activeTurns.get(peerId)
      const msgs = peerActive
        ? peerSession.snapshot.messages.slice(Math.max(0, peerActive.startMessageCount - 1))
        : peerSession.snapshot.messages.slice(-4)
      for (const p of extractTurnToolTouchedPaths(msgs, rootDir)) {
        touched.add(p)
      }
    }
    return touched
  }

  private async onTurnEnd(assistantMessageId: string | null, book: SessionSnapshotBook, previous: Promise<void>): Promise<void> {
    const { sessionId } = book
    const active = this.takeActiveTurn(sessionId)
    if (!active) return

    const session = this.sessionManager.getSession(sessionId)
    const allMessages = session?.snapshot.messages ?? []
    const turnMessages = allMessages.slice(Math.max(0, active.startMessageCount - 1))
    const rootDir = active.canonicalCwd
    const cancelled = () => book.discarded || this.closed
    const before = await active.beforeTreePromise.catch(() => null)
    if (cancelled()) return
    const index = active.index
    let files: ReviewFileDiff[] = []
    let source: ReviewDiffSource = 'tool-fallback'
    let snapshotFiles: ReviewFileDiff[] | null = null
    if (index && before) {
      try {
        const { after, binary } = await index.run(async () => ({
          after: await capturePrivateTreeSnapshot(index.repo, index.dir, index.state),
          binary: index.state.binary,
        }))
        if (after && !cancelled()) {
          const delta = await diffPrivateTrees(index.repo, index.dir, before, after)
          snapshotFiles = includeBinaryChanges(delta, active.beforeBinary, binary)
        }
      } catch (error) {
        log.warn('[review] snapshot failed sid=%s:', sessionId, error)
      }
    }

    // Capture promptly, then publish in order even when the previous diff is slow.
    await previous
    if (cancelled()) return
    if (snapshotFiles) {
      if (!active.concurrent) {
        files = snapshotFiles
        source = 'git-snapshot'
      } else {
        source = 'git-filtered'
        const ownTouched = extractTurnToolTouchedPaths(turnMessages, rootDir)
        const peerTouched = this.collectPeerTouchedPaths(active.peerSessionIds, rootDir)
        const ownToolDiffs = new Map(
          extractTurnToolDiffs(turnMessages, rootDir).map((f) => [f.path, f]),
        )
        const filtered: ReviewFileDiff[] = []
        for (const file of snapshotFiles) {
          const touchedByPeer = peerTouched.has(file.path)
          const touchedBySelf = ownTouched.has(file.path)
          if (touchedByPeer && !touchedBySelf) continue
          if (touchedByPeer && touchedBySelf) {
            const fallback = ownToolDiffs.get(file.path)
            if (fallback) {
              filtered.push({ ...fallback, source: 'git-filtered' })
              continue
            }
          }
          filtered.push({ ...file, source: 'git-filtered' })
        }
        for (const [path, toolFile] of ownToolDiffs) {
          if (!filtered.some((f) => f.path === path)) {
            filtered.push({ ...toolFile, source: 'git-filtered' })
          }
        }
        filtered.sort((a, b) => a.path.localeCompare(b.path))
        files = filtered
      }
    } else {
      files = extractTurnToolDiffs(turnMessages, rootDir)
      source = 'tool-fallback'
    }

    if (cancelled()) return
    if (snapshotFiles && index) {
      try {
        await storeVersions(sessionId, index.repo, index.dir, files, cancelled)
        if (active.earlyStart) {
          // An internally queued backend may start before the host sees the turn.
          // Preserve known tool edits even if the baseline already included them.
          const known = new Set(files.map(file => file.path))
          files.push(...extractTurnToolDiffs(turnMessages, rootDir).filter(file => !known.has(file.path)))
          source = 'tool-fallback'
        }
      } catch (error) {
        log.warn('[review] version storage failed sid=%s:', sessionId, error)
        files = extractTurnToolDiffs(turnMessages, rootDir)
        source = 'tool-fallback'
      }
    }
    if (cancelled()) return
    const totals = sumFileDiffTotals(files)
    const turnRecord: ReviewTurnDiff = {
      turnIndex: active.turnIndex,
      userMessageId: active.userMessageId,
      assistantMessageId,
      promptPreview: active.promptPreview,
      cwd: rootDir,
      source,
      concurrent: active.concurrent,
      createdAt: Date.now(),
      files,
      totalAdditions: totals.additions,
      totalDeletions: totals.deletions,
    }

    const net = await nextSessionNet(sessionId, turnRecord, cancelled)
    if (net && !cancelled()) saveReviewTurn(sessionId, turnRecord, net)
  }

  getSessionReviewData(sessionId: string, fallbackCwd: string, selection?: ReviewSelection): ReviewSessionData {
    const selected = selection?.scope === 'turn'
      ? selection.turnIndex ?? lastReviewTurnIndex(sessionId) : selection ? null : undefined
    const persistedNet = !selection || selection.scope === 'session' ? loadSessionNetDiff(sessionId) : null
    const persistedTurns = listTurnDiffs(sessionId, selection?.scope === 'session' && !persistedNet ? undefined : selected)
    const pending = !!this.sessionBooks.get(sessionId)?.pending

    const liveSession = !persistedTurns.length && !pending ? this.sessionManager.getSession(sessionId) : null
    const storedState = !liveSession && !persistedTurns.length && !pending ? loadSessionState(sessionId) : null
    const messages = liveSession?.snapshot.messages ?? storedState?.messages ?? []
    const cwd = liveSession?.snapshot.cwd
      ?? storedState?.worktreePath
      ?? persistedTurns.at(-1)?.cwd
      ?? (pending ? fallbackCwd : projectPathOfSession(sessionId))
      ?? persistedNet?.cwd
      ?? fallbackCwd

    if (!pending && persistedTurns.length === 0 && messages.length > 0) {
      const synthesizedTurns = buildTurnsFromTranscript(messages, cwd)
      const mergedFiles = mergeFileDiffLists(synthesizedTurns.map((t) => t.files))
      const totals = sumFileDiffTotals(mergedFiles)
      return {
        sessionId,
        cwd,
        pending,
        turns: synthesizedTurns,
        sessionFiles: mergedFiles,
        sessionAdditions: totals.additions,
        sessionDeletions: totals.deletions,
        sessionSource: 'tool-fallback',
        hasConcurrentTurns: false,
      }
    }

    const sessionFiles = selection && selection.scope !== 'session' ? [] : persistedNet
      ? persistedNet.files
      : mergeFileDiffLists(persistedTurns.map((t) => t.files))
    const totals = persistedNet
      ? { additions: persistedNet.totalAdditions, deletions: persistedNet.totalDeletions }
      : sumFileDiffTotals(sessionFiles)

    return {
      sessionId,
      cwd: persistedNet?.cwd || cwd,
      pending,
      turns: selection?.scope === 'session' && !persistedNet
        ? persistedTurns.map(turn => ({ ...turn, files: [] })) : persistedTurns,
      sessionFiles,
      sessionAdditions: totals.additions,
      sessionDeletions: totals.deletions,
      sessionSource: persistedNet?.source ?? persistedTurns.at(-1)?.source ?? (pending ? 'git-snapshot' : 'tool-fallback'),
      hasConcurrentTurns: persistedNet?.hasConcurrentTurns ?? persistedTurns.some((t) => t.concurrent),
    }
  }
}
