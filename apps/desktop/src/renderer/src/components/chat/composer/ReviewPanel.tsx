import { useState, useEffect, useCallback, useRef, useMemo } from 'react'
import { cn } from '@superone/ui/lib/utils'
import { useActiveSession, useChatStore } from '@/stores/chat'
import { X, GitCommitHorizontal, GitBranch, FileDiff, Search, Loader2 } from 'lucide-react'
import type { CodexReviewTarget } from '@superone/shared/agent-types'
import { remoteActiveFileRoot } from '@superone/shared/remote-resource-key'
import { fuzzyMatch } from '@superone/shared/fuzzy-match'
import { readBranchLists } from '../workdir/git-branch-lists'

type ReviewMode = 'uncommitted' | 'branch' | 'commit'
type ReviewCommit = { sha: string; message: string }

function HighlightText({ text, indices }: { text: string; indices: number[] }) {
  if (indices.length === 0) return <>{text}</>
  const set = new Set(indices)
  const parts: React.ReactNode[] = []
  let run = ''
  let inHighlight = false
  for (let i = 0; i < text.length; i++) {
    const isMatch = set.has(i)
    if (isMatch !== inHighlight) {
      if (run) parts.push(inHighlight ? <mark key={i} className="bg-transparent text-primary font-semibold">{run}</mark> : run)
      run = ''
      inHighlight = isMatch
    }
    run += text[i]
  }
  if (run) parts.push(inHighlight ? <mark key="end" className="bg-transparent text-primary font-semibold">{run}</mark> : run)
  return <>{parts}</>
}

export function ReviewPanel() {
  const setShowReviewPanel = useChatStore((s) => s.setShowReviewPanel)
  const startCodexReview = useChatStore((s) => s.startCodexReview)
  const activeProject = useChatStore((s) => s.activeProject)
  const initialMode = useChatStore((s) => {
    if (!s.activeProject) return 'uncommitted' as const
    return s.projectSessions[s.activeProject]?.reviewPanelInitialMode ?? 'uncommitted'
  })
  const sessionCwd = useActiveSession((s) => s._worktreePath ?? s.cwd)
  const reviewPath = activeProject ? remoteActiveFileRoot(activeProject, sessionCwd) : sessionCwd

  const [mode, setMode] = useState<ReviewMode>(initialMode)
  const [branches, setBranches] = useState<string[]>([])
  const [commits, setCommits] = useState<ReviewCommit[]>([])
  const [loading, setLoading] = useState(false)
  const [query, setQuery] = useState('')
  const [selectedBranchIndex, setSelectedBranchIndex] = useState(0)
  const [selectedCommitIndex, setSelectedCommitIndex] = useState(0)
  const panelRef = useRef<HTMLDivElement>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const resultListRef = useRef<HTMLDivElement>(null)

  // A branch or commit listing starts loading during render; the effects fetch it.
  const [listingFor, setListingFor] = useState<unknown[] | null>(null)
  if (!listingFor || listingFor[0] !== mode || listingFor[1] !== reviewPath) {
    setListingFor([mode, reviewPath])
    if ((mode === 'branch' || mode === 'commit') && reviewPath) setLoading(true)
  }

  useEffect(() => {
    if (mode !== 'branch' || !reviewPath) return
    let cancelled = false
    void Promise.all([
      window.app.getGitBranches(reviewPath),
      window.app.getGitInfo(reviewPath).catch(() => null),
    ]).then(([entries, gitInfo]) => {
      if (cancelled) return
      setBranches(readBranchLists(entries).local.filter((branch) => branch !== gitInfo?.branch))
      setSelectedBranchIndex(0)
      setLoading(false)
    }).catch(() => {
      if (cancelled) return
      setBranches([])
      setSelectedBranchIndex(0)
      setLoading(false)
    })
    return () => { cancelled = true }
  }, [mode, reviewPath])

  useEffect(() => {
    if (mode !== 'commit' || !reviewPath) return
    let cancelled = false
    // The shared ref lookup routes local folders and node worktrees alike.
    void window.app.listGitMentionRefs(reviewPath, 'commit', '').then((result) => {
      if (cancelled) return
      setCommits(result.ok ? result.refs.map((ref) => ({ sha: ref.id, message: ref.detail })) : [])
      setSelectedCommitIndex(0)
      setLoading(false)
    }).catch(() => {
      if (cancelled) return
      setCommits([])
      setSelectedCommitIndex(0)
      setLoading(false)
    })
    return () => { cancelled = true }
  }, [mode, reviewPath])

  useEffect(() => {
    const target = mode === 'branch' || mode === 'commit' ? searchInputRef : panelRef
    const id = setTimeout(() => target.current?.focus(), 50)
    return () => clearTimeout(id)
  }, [mode])

  type ScoredBranch = { name: string; indices: number[]; score: number }
  type ScoredCommit = ReviewCommit & { msgIndices: number[]; shaIndices: number[] }

  const filteredBranches: ScoredBranch[] = useMemo(() => {
    const q = query.trim()
    if (!q) return branches.map((name) => ({ name, indices: [], score: 0 }))
    return branches
      .map((name) => {
        const result = fuzzyMatch(q, name)
        return { name, indices: result.indices, score: result.score, match: result.match }
      })
      .filter((entry) => entry.match)
      .sort((a, b) => b.score - a.score)
  }, [branches, query])

  const filteredCommits: ScoredCommit[] = useMemo(() => {
    const q = query.trim()
    if (!q) return commits.map((c) => ({ ...c, msgIndices: [], shaIndices: [] }))
    return commits
      .map((c) => {
        const msgResult = fuzzyMatch(q, c.message)
        const shaResult = fuzzyMatch(q, c.sha)
        const score = Math.max(msgResult.score, shaResult.score)
        return { ...c, msgIndices: msgResult.indices, shaIndices: shaResult.indices, match: msgResult.match || shaResult.match, score }
      })
      .filter((x) => x.match)
      .sort((a, b) => b.score - a.score)
  }, [commits, query])

  // A new query selects the top match; another mode starts with an empty query.
  const [indexFor, setIndexFor] = useState(query)
  if (indexFor !== query) {
    setIndexFor(query)
    setSelectedBranchIndex(0)
    setSelectedCommitIndex(0)
  }
  const [queryFor, setQueryFor] = useState(mode)
  if (queryFor !== mode) {
    setQueryFor(mode)
    setQuery('')
  }

  const confirm = useCallback((target: CodexReviewTarget) => {
    startCodexReview(target)
  }, [startCodexReview])

  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return
    if (e.key === 'Escape') {
      e.preventDefault()
      setShowReviewPanel(false)
      return
    }

    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      const modes: ReviewMode[] = ['uncommitted', 'branch', 'commit']
      const idx = modes.indexOf(mode)
      const nextIndex = e.key === 'ArrowLeft' ? Math.max(0, idx - 1) : Math.min(modes.length - 1, idx + 1)
      if (nextIndex !== idx) {
        e.preventDefault()
        setMode(modes[nextIndex])
      }
      return
    }

    if (mode === 'uncommitted') {
      if (e.key === 'Enter') {
        e.preventDefault()
        confirm({ type: 'uncommittedChanges' })
      } else if (e.key === 'ArrowDown') {
        e.preventDefault()
        setMode('branch')
      }
      return
    }

    if (mode === 'branch') {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        setSelectedBranchIndex((i) => filteredBranches.length > 0
          ? Math.min(i + 1, filteredBranches.length - 1)
          : 0)
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        setSelectedBranchIndex((i) => Math.max(0, i - 1))
        return
      }
      if (e.key === 'Enter') {
        e.preventDefault()
        const branch = filteredBranches[selectedBranchIndex]?.name
        if (branch) confirm({ type: 'baseBranch', branch })
      }
      return
    }

    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setSelectedCommitIndex((i) => Math.min(i + 1, filteredCommits.length - 1))
      return
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault()
      setSelectedCommitIndex((i) => {
        if (i <= 0) {
          setMode('branch')
          return 0
        }
        return i - 1
      })
      return
    }
    if (e.key === 'Enter') {
      e.preventDefault()
      const commit = filteredCommits[selectedCommitIndex]
      if (commit) confirm({ type: 'commit', sha: commit.sha, title: commit.message })
      return
    }
  }, [mode, filteredBranches, filteredCommits, selectedBranchIndex, selectedCommitIndex, confirm, setShowReviewPanel])

  useEffect(() => {
    const el = resultListRef.current?.querySelector('[data-selected="true"]')
    el?.scrollIntoView({ block: 'nearest' })
  }, [selectedBranchIndex, selectedCommitIndex])

  const modeOptions: { key: ReviewMode; icon: typeof FileDiff; label: string }[] = [
    { key: 'uncommitted', icon: FileDiff, label: 'Uncommitted Changes' },
    { key: 'branch', icon: GitBranch, label: 'Base Branch' },
    { key: 'commit', icon: GitCommitHorizontal, label: 'Specific Commit' },
  ]

  return (
    <div
      ref={panelRef}
      tabIndex={-1}
      className="absolute bottom-full left-0 right-0 z-10 mb-1 flex max-h-80 flex-col overflow-hidden rounded-xl border border-border bg-popover outline-none"
      onKeyDown={handleKeyDown}
    >
      <div className="flex items-center justify-between px-3 py-1.5">
        <span className="text-xs font-medium text-muted-foreground">/review</span>
        <button
          onMouseDown={(e) => { e.preventDefault(); setShowReviewPanel(false) }}
          className="rounded p-0.5 text-muted-foreground transition-colors hover:text-foreground"
        >
          <X className="size-3" />
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto border-t border-border px-3 py-2 space-y-1">
        {modeOptions.map(({ key, icon: Icon, label }) => (
          <button
            key={key}
            onMouseDown={(e) => {
              e.preventDefault()
              if (key === 'uncommitted') confirm({ type: 'uncommittedChanges' })
              else setMode(key)
            }}
            className={cn(
              'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-xs transition-colors',
              mode === key
                ? 'bg-muted text-foreground'
                : 'text-muted-foreground hover:bg-muted/50 hover:text-foreground'
            )}
          >
            <Icon className="size-3.5" />
            <span>{label}</span>
          </button>
        ))}

        {(mode === 'branch' || mode === 'commit') && (
          <div className="mt-1.5 space-y-1">
            <div className="relative">
              <Search className="absolute left-2 top-1/2 size-3 -translate-y-1/2 text-muted-foreground" />
              <input
                ref={searchInputRef}
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={mode === 'branch' ? 'Search branches...' : 'Search commits...'}
                className="w-full rounded-md border border-border bg-background py-1 pl-7 pr-2 text-xs text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-1 focus:ring-ring"
              />
            </div>

            <div ref={resultListRef} className="max-h-40 overflow-y-auto rounded-md border border-border">
              {loading ? (
                <div className="flex items-center justify-center gap-1.5 py-4 text-xs text-muted-foreground">
                  <Loader2 className="size-3 animate-spin" />
                  <span>{mode === 'branch' ? 'Loading branches...' : 'Loading commits...'}</span>
                </div>
              ) : mode === 'branch' ? filteredBranches.length === 0 ? (
                <div className="py-4 text-center text-xs text-muted-foreground/60">No other branches found</div>
              ) : (
                filteredBranches.map((branch, i) => (
                  <button
                    key={branch.name}
                    data-selected={i === selectedBranchIndex}
                    onMouseDown={(e) => {
                      e.preventDefault()
                      confirm({ type: 'baseBranch', branch: branch.name })
                    }}
                    onMouseEnter={() => setSelectedBranchIndex(i)}
                    className={cn(
                      'flex w-full items-center gap-2 px-2 py-1.5 text-left text-xs transition-colors',
                      i === selectedBranchIndex ? 'bg-muted' : 'hover:bg-muted/50'
                    )}
                  >
                    <GitBranch className="size-3.5 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 truncate font-mono text-foreground">
                      <HighlightText text={branch.name} indices={branch.indices} />
                    </span>
                  </button>
                ))
              ) : filteredCommits.length === 0 ? (
                <div className="py-4 text-center text-xs text-muted-foreground/60">No commits found</div>
              ) : (
                filteredCommits.map((commit, i) => (
                  <button
                    key={commit.sha}
                    data-selected={i === selectedCommitIndex}
                    onMouseDown={(e) => {
                      e.preventDefault()
                      confirm({ type: 'commit', sha: commit.sha, title: commit.message })
                    }}
                    onMouseEnter={() => setSelectedCommitIndex(i)}
                    className={cn(
                      'flex w-full items-start gap-2 px-2 py-1.5 text-left text-xs transition-colors',
                      i === selectedCommitIndex ? 'bg-muted' : 'hover:bg-muted/50'
                    )}
                  >
                    <code className="shrink-0 font-mono text-primary"><HighlightText text={commit.sha.slice(0, 7)} indices={commit.shaIndices.filter((i) => i < 7)} /></code>
                    <span className="min-w-0 truncate text-foreground"><HighlightText text={commit.message} indices={commit.msgIndices} /></span>
                  </button>
                ))
              )}
            </div>
          </div>
        )}
      </div>

      <div className="flex items-center gap-3 border-t border-border px-3 py-1 text-xs text-muted-foreground/60">
        <span><kbd className="rounded border border-border px-1">↵</kbd> confirm</span>
        <span><kbd className="rounded border border-border px-1">↑↓</kbd> navigate</span>
        <span><kbd className="rounded border border-border px-1">esc</kbd> close</span>
      </div>
    </div>
  )
}
