import type { AgentEvent, ChatMessage } from '@superone/shared/agent-types'
import type {
  ReviewDiffSource,
  ReviewFileDiff,
  ReviewSessionData,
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
  type GitRepoInfo,
} from './git-private-snapshot'
import { sumFileDiffTotals } from './patch-utils'
import {
  newSnapshotDirectory,
  removeLegacySnapshot,
  removeSnapshotDirectory,
  sweepSnapshotDirectories,
} from './snapshot-storage'
import {
  buildTurnsFromTranscript,
  extractTurnToolDiffs,
  extractTurnToolTouchedPaths,
  mergeFileDiffLists,
} from './tool-diff-extract'
import {
  lastReviewTurnIndex,
  listTurnDiffs,
  loadSessionNetDiff,
  saveSessionNetDiff,
  saveTurnDiff,
} from './turn-diff-repo'

interface ActiveTurnState {
  sessionId: string
  turnIndex: number
  userMessageId: string
  promptPreview: string
  cwd: string
  canonicalCwd: string
  repo: GitRepoInfo | null
  beforeTreePromise: Promise<string | null>
  concurrent: boolean
  peerSessionIds: Set<string>
  startMessageCount: number
}

interface SessionSnapshotBook {
  sessionId: string
  snapshotDir: string
  discarded: boolean
  pending: number
  releaseWhenIdle: boolean
  firstBeforeTree: string | null
  hasConcurrentTurns: boolean
  nextTurnIndex: number
  netRevision: number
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
    })
    this.pending.add(done)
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
    book.releaseWhenIdle = true
    if (book.pending || this.activeTurns.has(sessionId)) return
    this.sessionBooks.delete(sessionId)
    this.track(removeSnapshotDirectory(book.snapshotDir))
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
      const peerBook = this.sessionBooks.get(existingId)
      if (peerBook) peerBook.hasConcurrentTurns = true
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
      snapshotDir: newSnapshotDirectory(),
      discarded: false,
      pending: 0,
      releaseWhenIdle: false,
      firstBeforeTree: null,
      hasConcurrentTurns: false,
      nextTurnIndex: lastReviewTurnIndex(sessionId) + 1,
      netRevision: 0,
    }
    this.sessionBooks.set(sessionId, book)
    return book
  }

  private handleEvent(sessionId: string, event: AgentEvent): void {
    if (event.type === 'user_message_appended') {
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
      if (book) this.track(this.onTurnEnd(assistantMessageId, book), book)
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
      repo: null,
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
    active.peerSessionIds = this.addActiveCwd(canonicalCwd, sessionId)
    active.concurrent = active.peerSessionIds.size > 0
    if (active.concurrent) book.hasConcurrentTurns = true

    const repo = await resolveGitRepoInfo(canonicalCwd)
    if (!repo || this.activeTurns.get(sessionId) !== active) return null
    active.repo = repo
    const tree = await capturePrivateTreeSnapshot(repo, book.snapshotDir)
    // A later before-tree would omit every edit before a restart or failed capture.
    if (active.turnIndex === 1) book.firstBeforeTree = tree
    return tree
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

  private async onTurnEnd(assistantMessageId: string | null, book: SessionSnapshotBook): Promise<void> {
    const { sessionId } = book
    const active = this.takeActiveTurn(sessionId)
    if (!active) return

    const session = this.sessionManager.getSession(sessionId)
    const allMessages = session?.snapshot.messages ?? []
    const turnMessages = allMessages.slice(Math.max(0, active.startMessageCount - 1))
    const rootDir = active.repo?.repoRoot ?? active.canonicalCwd

    const beforeTree = await active.beforeTreePromise.catch(() => null)
    if (book.discarded || this.closed) return
    const afterTree = active.repo
      ? await capturePrivateTreeSnapshot(active.repo, book.snapshotDir).catch(() => null)
      : null

    let files: ReviewFileDiff[] = []
    let source: ReviewDiffSource = 'tool-fallback'

    if (active.repo && beforeTree && afterTree) {
      const snapshotFiles = await diffPrivateTrees(active.repo, book.snapshotDir, beforeTree, afterTree)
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

    if (book.discarded || this.closed) return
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

    try {
      saveTurnDiff(sessionId, turnRecord)
    } catch (err) {
      log.warn('[TurnDiffTracker] failed to persist turn diff sid=%s:', sessionId, err)
    }

    await this.updateSessionNetDiff(turnRecord, active.repo, book, afterTree)
  }

  private async updateSessionNetDiff(
    turn: ReviewTurnDiff,
    repo: GitRepoInfo | null,
    book: SessionSnapshotBook,
    latestAfterTree: string | null,
  ): Promise<void> {
    const { sessionId } = book
    // Another turn can finish while Git is still comparing this turn's trees.
    const revision = ++book.netRevision
    const turns = listTurnDiffs(sessionId)
    const hasConcurrentTurns = book.hasConcurrentTurns || turns.some((t) => t.concurrent)

    let netFiles: ReviewFileDiff[] = []
    let netSource: ReviewDiffSource = 'tool-fallback'

    const latest = turns.at(-1)
    const isLatest = turn.turnIndex === latest?.turnIndex
    if (isLatest && repo && book.firstBeforeTree && latestAfterTree && !hasConcurrentTurns) {
      netFiles = await diffPrivateTrees(repo, book.snapshotDir, book.firstBeforeTree, latestAfterTree)
      netSource = 'git-snapshot'
    } else {
      netFiles = mergeFileDiffLists(turns.map((t) => t.files))
      netSource = hasConcurrentTurns ? 'git-filtered' : latest?.source ?? 'tool-fallback'
    }

    if (book.discarded || this.closed || revision !== book.netRevision) return
    const totals = sumFileDiffTotals(netFiles)
    try {
      saveSessionNetDiff({
        sessionId,
        cwd: latest?.cwd ?? turn.cwd,
        source: netSource,
        hasConcurrentTurns,
        files: netFiles,
        totalAdditions: totals.additions,
        totalDeletions: totals.deletions,
        updatedAt: Date.now(),
      })
    } catch (err) {
      log.warn('[TurnDiffTracker] failed to persist session net diff sid=%s:', sessionId, err)
    }
  }

  getSessionReviewData(sessionId: string, fallbackCwd: string): ReviewSessionData {
    const persistedTurns = listTurnDiffs(sessionId)
    const persistedNet = loadSessionNetDiff(sessionId)

    const liveSession = this.sessionManager.getSession(sessionId)
    const storedState = !liveSession ? loadSessionState(sessionId) : null
    const messages = liveSession?.snapshot.messages ?? storedState?.messages ?? []
    const cwd = liveSession?.snapshot.cwd
      ?? storedState?.worktreePath
      ?? projectPathOfSession(sessionId)
      ?? persistedNet?.cwd
      ?? fallbackCwd

    if (persistedTurns.length === 0 && messages.length > 0) {
      const synthesizedTurns = buildTurnsFromTranscript(messages, cwd)
      const mergedFiles = mergeFileDiffLists(synthesizedTurns.map((t) => t.files))
      const totals = sumFileDiffTotals(mergedFiles)
      return {
        sessionId,
        cwd,
        turns: synthesizedTurns,
        sessionFiles: mergedFiles,
        sessionAdditions: totals.additions,
        sessionDeletions: totals.deletions,
        sessionSource: 'tool-fallback',
        hasConcurrentTurns: false,
      }
    }

    const sessionFiles = persistedNet
      ? persistedNet.files
      : mergeFileDiffLists(persistedTurns.map((t) => t.files))
    const totals = persistedNet
      ? { additions: persistedNet.totalAdditions, deletions: persistedNet.totalDeletions }
      : sumFileDiffTotals(sessionFiles)

    return {
      sessionId,
      cwd: persistedNet?.cwd || cwd,
      turns: persistedTurns,
      sessionFiles,
      sessionAdditions: totals.additions,
      sessionDeletions: totals.deletions,
      sessionSource: persistedNet?.source ?? persistedTurns[persistedTurns.length - 1]?.source ?? 'tool-fallback',
      hasConcurrentTurns: persistedNet?.hasConcurrentTurns ?? persistedTurns.some((t) => t.concurrent),
    }
  }
}
