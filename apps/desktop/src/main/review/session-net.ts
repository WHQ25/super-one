import type { ReviewTurnDiff } from '@superone/shared/review-types'
import { sumFileDiffTotals } from './patch-utils'
import { mergeFileDiffLists } from './tool-diff-extract'
import { listTurnDiffs, loadSessionNetDiff, type StoredSessionNetDiff } from './turn-diff-repo'
import { versionTotals } from './review-versions'

// Carry forward the first source and the last destination for each path.
// Comparing the entire worktree here would include unrelated edits between sends.
export async function nextSessionNet(
  sessionId: string, turn: ReviewTurnDiff, cancelled: () => boolean,
): Promise<StoredSessionNetDiff | null> {
  const previous = loadSessionNetDiff(sessionId)
  const files = new Map((previous?.files ?? (turn.turnIndex > 1
    ? mergeFileDiffLists(listTurnDiffs(sessionId).map((item) => item.files)) : []))
    .map((file) => [file.path, file]))
  const prior = new Map(files)
  let partial = turn.source === 'tool-fallback' || previous?.source === 'tool-fallback'
  for (const file of turn.files) if (file.oldPath) files.delete(file.oldPath)
  for (const file of turn.files) {
    const old = prior.get(file.oldPath ?? file.path)
    if (!old) {
      files.set(file.path, file)
      continue
    }
    if (!old.versions || !file.versions) {
      if (old.status === 'added' && file.status === 'deleted') files.delete(file.path)
      else if (old.versions || file.versions || file.isBinary || old.isBinary) {
        // A legacy/tool patch cannot be composed with an object pair. Never
        // present the older object's patch as the latest file.
        if (!file.isBinary || !old.isBinary) partial = true
        files.set(file.path, { ...file, status: old.status === 'added' ? 'added' : file.status })
      } else files.set(file.path, mergeFileDiffLists([[old], [file]])[0])
      continue
    }
    const versions = {
      before: old.versions.before, oldMode: old.versions.oldMode,
      after: file.versions.after, newMode: file.versions.newMode,
    }
    const origin = old.oldPath ?? old.path
    const target = !versions.after ? origin : file.path
    if (target !== file.path) files.delete(file.path)
    if (origin === target && versions.before === versions.after && versions.oldMode === versions.newMode) {
      files.delete(target)
      continue
    }
    if (cancelled()) return null
    const continuous = old.versions.after === file.versions.before
    const totals = versions.before === versions.after ? { additions: 0, deletions: 0 }
      : continuous && !versions.before ? { additions: old.additions + file.additions - file.deletions, deletions: 0 }
      : continuous && !versions.after ? { additions: 0, deletions: file.deletions - old.additions + old.deletions }
      : await versionTotals(sessionId, versions)
    const renamed = Boolean(versions.before && versions.after && origin !== target)
    files.set(target, {
      ...file, ...totals, path: target, oldPath: renamed ? origin : undefined, versions,
      status: !versions.before ? 'added' : !versions.after ? 'deleted' : renamed ? 'renamed' : 'modified',
    })
  }
  const net = [...files.values()].sort((a, b) => a.path.localeCompare(b.path))
  const totals = sumFileDiffTotals(net)
  const hasConcurrentTurns = turn.concurrent || !!previous?.hasConcurrentTurns
  return {
    sessionId, cwd: turn.cwd, hasConcurrentTurns, files: net, updatedAt: Date.now(),
    source: partial ? 'tool-fallback' : hasConcurrentTurns ? 'git-filtered' : 'git-snapshot',
    totalAdditions: totals.additions, totalDeletions: totals.deletions,
  }
}
