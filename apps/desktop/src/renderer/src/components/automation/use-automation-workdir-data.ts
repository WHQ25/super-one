import { useCallback, useEffect, useState } from 'react'
import type { GitDirtyStatus, GitInfoResult, WorktreeInfo } from '@superone/shared/agent-types'
import { remoteActiveFileRoot } from '@superone/shared/remote-resource-key'
import { EMPTY_BRANCH_LISTS, readBranchLists, type GitBranchLists } from '@/components/chat/workdir/git-branch-lists'
import type { WtMeta } from '@/components/chat/workdir/WorktreeDraftControls'

const knownDirty = (info: GitInfoResult | null | undefined): GitDirtyStatus | undefined =>
  info && info.branch !== null ? (info.dirty ?? { files: 0, insertions: 0, deletions: 0 }) : undefined

export function useAutomationWorkDirData(projectPath: string | null, selectedExistingPath: string | null) {
  const [isGitRepo, setIsGitRepo] = useState<boolean | null>(null)
  const [mainBranch, setMainBranch] = useState<string | null>(null)
  const [mainDirty, setMainDirty] = useState<GitDirtyStatus | undefined>(undefined)
  const [activeDirty, setActiveDirty] = useState<GitDirtyStatus | undefined>(undefined)
  // Without git (no project, or a host without the API) the folder resolves to itself.
  const [resolvedFolder, setResolvedFolder] = useState<string | null>(() => (
    !projectPath || typeof window.app?.getGitInfo !== 'function' ? projectPath : null
  ))
  const [worktreeInfo, setWorktreeInfo] = useState<WorktreeInfo | null>(null)
  const [wtMetas, setWtMetas] = useState<Record<string, WtMeta>>({})
  const [branchLists, setBranchLists] = useState<GitBranchLists>(EMPTY_BRANCH_LISTS)
  const [branchesLoading, setBranchesLoading] = useState(false)

  // Another project drops the last project's git state during render, before it paints.
  const [gitStateFor, setGitStateFor] = useState(projectPath)
  if (gitStateFor !== projectPath) {
    setGitStateFor(projectPath)
    setWorktreeInfo(null)
    setWtMetas({})
    setBranchLists(EMPTY_BRANCH_LISTS)
    if (!projectPath || typeof window.app?.getGitInfo !== 'function') {
      setIsGitRepo(null)
      setMainBranch(null)
      setMainDirty(undefined)
      setResolvedFolder(projectPath)
    }
  }

  useEffect(() => {
    if (!projectPath || typeof window.app?.getGitInfo !== 'function') return
    let cancelled = false
    void window.app.getGitInfo(projectPath).then((info) => {
      if (cancelled) return
      const repo = info != null && info.branch !== null
      setIsGitRepo(repo)
      setMainBranch(info?.branch ?? null)
      setMainDirty(knownDirty(info))
      setResolvedFolder(projectPath)
    }, () => {
      if (cancelled) return
      setIsGitRepo(false)
      setMainBranch(null)
      setMainDirty(undefined)
      setResolvedFolder(projectPath)
    })
    return () => {
      cancelled = true
    }
  }, [projectPath])

  // No checkout to inspect drops the last dirty state during render.
  const [dirtyFor, setDirtyFor] = useState({ projectPath, selectedExistingPath })
  if (dirtyFor.projectPath !== projectPath || dirtyFor.selectedExistingPath !== selectedExistingPath) {
    setDirtyFor({ projectPath, selectedExistingPath })
    if (!projectPath || !selectedExistingPath || typeof window.app?.getGitInfo !== 'function') setActiveDirty(undefined)
  }

  useEffect(() => {
    if (!projectPath || !selectedExistingPath || typeof window.app?.getGitInfo !== 'function') return
    let cancelled = false
    const gitPath = remoteActiveFileRoot(projectPath, selectedExistingPath)
    void window.app.getGitInfo(gitPath).then((info) => {
      if (!cancelled) setActiveDirty(knownDirty(info))
    }, () => {
      if (!cancelled) setActiveDirty(undefined)
    })
    return () => {
      cancelled = true
    }
  }, [projectPath, selectedExistingPath])

  const loadPopoverData = useCallback(async () => {
    if (!projectPath) return
    setBranchesLoading(true)
    try {
      const [info, wtInfo, rawBranches] = await Promise.all([
        typeof window.app?.getGitInfo === 'function' ? window.app.getGitInfo(projectPath).catch(() => null) : Promise.resolve(null),
        typeof window.app?.getWorktreeInfo === 'function' ? window.app.getWorktreeInfo(projectPath).catch(() => null) : Promise.resolve(null),
        typeof window.app?.getGitBranches === 'function' ? window.app.getGitBranches(projectPath).catch(() => EMPTY_BRANCH_LISTS) : Promise.resolve(EMPTY_BRANCH_LISTS),
      ])
      const repo = info != null && info.branch !== null
      setIsGitRepo(repo)
      setMainBranch(info?.branch ?? null)
      setMainDirty(knownDirty(info))
      setResolvedFolder(projectPath)
      setWorktreeInfo(wtInfo)
      setBranchLists(readBranchLists(rawBranches))

      if (wtInfo?.entries?.length) {
        const nonMain = wtInfo.entries.filter((entry) => !entry.isMain)
        const metas: Record<string, WtMeta> = {}
        await Promise.all(nonMain.map(async (entry) => {
          const gitPath = remoteActiveFileRoot(projectPath, entry.path)
          const entryGitInfo = typeof window.app?.getGitInfo === 'function'
            ? await window.app.getGitInfo(gitPath).catch(() => null)
            : null
          metas[entry.path] = {
            dirty: knownDirty(entryGitInfo),
            shortHead: entry.head ? entry.head.slice(0, 7) : '',
            isDetached: !entry.branch,
          }
        }))
        setWtMetas(metas)
      } else {
        setWtMetas({})
      }
    } finally {
      setBranchesLoading(false)
    }
  }, [projectPath])

  return {
    isGitRepo,
    mainBranch,
    mainDirty,
    activeDirty,
    resolvedFolder,
    worktreeInfo,
    wtMetas,
    branchLists,
    branchesLoading,
    loadPopoverData,
  }
}
