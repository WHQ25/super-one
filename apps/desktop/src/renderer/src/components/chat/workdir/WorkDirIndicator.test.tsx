/** @vitest-environment jsdom */

/**
 * Regression: a session working in a detached worktree that commits and then
 * runs `git switch -c feat/x` kept showing "Worktree <sha>" after the turn.
 * The dirty dot refreshed at the turn boundary but the entry list that decides
 * detached-vs-branch was only read on mount / popover open, and the HEAD
 * watcher never fires for a worktree living outside the project folder.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { AgentStatus, GitInfo, WorktreeInfo } from '@superone/shared/agent-types'

import { projectRef } from '@superone/shared/environment'
import { WorkDirIndicator } from './WorkDirIndicator'
import { switchComposerToCheckout } from '@/lib/composer/composer-location'
import { useAppStore } from '@/stores/app'
import { useChatStore } from '@/stores/chat'
import { useMultiHostSidebarStore } from '@/stores/multi-host-sidebar'

vi.mock('@/lib/composer/composer-location', async () => {
  const actual = await vi.importActual<typeof import('@/lib/composer/composer-location')>('@/lib/composer/composer-location')
  return { ...actual, switchComposerToCheckout: vi.fn(actual.switchComposerToCheckout) }
})

const PROJECT = '/proj'
const WT_PATH = '/home/me/.worktrees/proj/1700000000-abc'
const HEAD = 'abc1234deadbeef'

function worktreeInfo(branch: string): WorktreeInfo {
  return {
    isWorktree: false,
    currentBranch: 'main',
    entries: [
      { path: PROJECT, branch: 'main', head: HEAD, isMain: true, isCurrent: true },
      { path: WT_PATH, branch, head: HEAD, isMain: false, isCurrent: false },
    ],
  }
}

function setSessionStatus(status: AgentStatus): void {
  useChatStore.setState((s) => {
    const project = s.projectSessions[PROJECT]
    const sid = project?._activeSessionId
    const session = sid ? project._sessions[sid] : undefined
    if (!project || !sid || !session) return s
    return {
      projectSessions: {
        ...s.projectSessions,
        [PROJECT]: { ...project, _sessions: { ...project._sessions, [sid]: { ...session, status } } },
      },
    }
  })
}

const getWorktreeInfo = vi.fn<(folder: string) => Promise<WorktreeInfo>>()
const getGitBranch = vi.fn<(folder: string) => Promise<string | null>>(() => Promise.resolve(null))
const getGitInfo = vi.fn<(folder: string, options?: { stats?: boolean }) => Promise<GitInfo>>(() => Promise.resolve({ branch: 'HEAD' }))

beforeEach(() => {
  getWorktreeInfo.mockReset()
  getGitBranch.mockReset().mockResolvedValue(null)
  getGitInfo.mockClear()
  Object.assign(window.app, { getWorktreeInfo, getGitBranch, getGitInfo })
  useChatStore.getState().ensureSession(PROJECT)
  useChatStore.setState({ activeProject: PROJECT })
  useChatStore.setState((state) => {
    const project = state.projectSessions[PROJECT]
    const sid = project?._activeSessionId
    const session = sid ? project._sessions[sid] : undefined
    if (!project || !sid || !session) return state
    return {
      projectSessions: {
        ...state.projectSessions,
        [PROJECT]: {
          ...project,
          _sessions: {
            ...project._sessions,
            [sid]: { ...session, messages: [], environmentSelection: null, session: null },
          },
        },
      },
    }
  })
  useAppStore.setState({
    experimentalRemoteNodesEnabled: true,
    experimentalMeshEnabled: false,
    currentFolder: PROJECT,
    _worktrees: {
      [PROJECT]: {
        pendingBaseBranch: null,
        pendingMode: 'branch',
        pendingBranchName: '',
        pendingCarryLocalChanges: false,
        activePath: WT_PATH,
      },
    },
  })
})

afterEach(() => {
  cleanup()
  useMultiHostSidebarStore.setState({ environments: [] })
})

describe('WorkDirIndicator turn-boundary refresh', () => {
  it('re-reads worktree entries when a turn ends so an attached branch replaces the detached label', async () => {
    // Mount: detached. After the turn: the agent attached feat/x.
    getWorktreeInfo
      .mockResolvedValueOnce(worktreeInfo(''))
      .mockResolvedValue(worktreeInfo('feat/x'))

    render(<WorkDirIndicator isGitRepo />)
    await waitFor(() => expect(screen.getByTitle('This PC · abc1234')).toBeTruthy())
    expect(getWorktreeInfo).toHaveBeenCalledTimes(1)

    act(() => setSessionStatus('streaming'))
    act(() => setSessionStatus('idle'))

    await waitFor(() => expect(screen.getByTitle('This PC · feat/x')).toBeTruthy())
    expect(getWorktreeInfo).toHaveBeenCalledTimes(2)
    expect(getWorktreeInfo).toHaveBeenLastCalledWith(PROJECT)
  })

  it('does not re-read entries while the turn is still streaming', async () => {
    getWorktreeInfo.mockResolvedValue(worktreeInfo(''))
    render(<WorkDirIndicator isGitRepo />)
    await waitFor(() => expect(screen.getByTitle('This PC · abc1234')).toBeTruthy())

    act(() => setSessionStatus('streaming'))

    expect(getWorktreeInfo).toHaveBeenCalledTimes(1)
  })

  it('refreshes main checkout branch when a turn ends', async () => {
    useAppStore.setState({
      _worktrees: {
        [PROJECT]: {
          pendingBaseBranch: null,
          pendingMode: 'branch',
          pendingBranchName: '',
          pendingCarryLocalChanges: false,
          activePath: null,
        },
      },
    })
    getWorktreeInfo.mockResolvedValue({
      isWorktree: false,
      currentBranch: 'main',
      entries: [{ path: PROJECT, branch: 'main', head: HEAD, isMain: true, isCurrent: true }],
    })
    getGitInfo
      .mockResolvedValueOnce({ branch: 'main', dirty: { files: 0, insertions: 0, deletions: 0 } })
      .mockResolvedValue({ branch: 'feat/switched', dirty: { files: 0, insertions: 0, deletions: 0 } })

    render(<WorkDirIndicator isGitRepo />)
    await waitFor(() => expect(screen.getByTitle('This PC · main')).toBeTruthy())

    act(() => setSessionStatus('streaming'))
    act(() => setSessionStatus('idle'))

    await waitFor(() => expect(screen.getByTitle('This PC · feat/switched')).toBeTruthy())
  })

  it('starts and stops lightweight git head watch for the active checkout', () => {
    const startGitHeadWatch = vi.fn(() => Promise.resolve())
    const stopGitHeadWatch = vi.fn(() => Promise.resolve())
    Object.assign(window.app, { startGitHeadWatch, stopGitHeadWatch })
    getWorktreeInfo.mockResolvedValue(worktreeInfo('feat/x'))

    const { unmount } = render(<WorkDirIndicator isGitRepo />)
    expect(startGitHeadWatch).toHaveBeenCalledWith(WT_PATH)

    unmount()
    expect(stopGitHeadWatch).toHaveBeenCalledTimes(1)
  })
})

describe('classic chip while remote nodes and device mesh are off', () => {
  it('names the worktree without the environment row or Local and Worktree tabs', async () => {
    useAppStore.setState({ experimentalRemoteNodesEnabled: false, experimentalMeshEnabled: false })
    getWorktreeInfo.mockResolvedValue(worktreeInfo('feat/x'))
    render(<WorkDirIndicator isGitRepo />)
    await waitFor(() => expect(screen.getByTitle('Worktree feat/x')).toBeTruthy())
    expect(screen.queryByTitle(/This PC/)).toBeNull()
    expect(screen.queryByRole('tab', { name: 'Local' })).toBeNull()
    expect(screen.queryByRole('tab', { name: 'Worktree' })).toBeNull()
  })

  it('uses the merged chip when device mesh is on and remote nodes are off', async () => {
    useAppStore.setState({ experimentalRemoteNodesEnabled: false, experimentalMeshEnabled: true })
    getWorktreeInfo.mockResolvedValue(worktreeInfo('feat/x'))
    render(<WorkDirIndicator isGitRepo />)
    await waitFor(() => expect(screen.getByTitle('This PC · feat/x')).toBeTruthy())
    expect(screen.queryByTitle('Worktree feat/x')).toBeNull()
  })
})

describe('merged status chip', () => {
  const localMirror = {
    pendingBaseBranch: null,
    pendingMode: 'branch' as const,
    pendingBranchName: '',
    pendingCarryLocalChanges: false,
    activePath: null,
  }

  beforeEach(() => {
    getWorktreeInfo.mockResolvedValue({
      isWorktree: false,
      currentBranch: 'main',
      entries: [{ path: PROJECT, branch: 'main', head: HEAD, isMain: true, isCurrent: true }],
    })
    useAppStore.setState({
      experimentalRemoteNodesEnabled: true,
      currentFolder: PROJECT,
      _worktrees: { [PROJECT]: localMirror },
    })
  })

  function setActiveGitBranch(branch: string | null) {
    useChatStore.setState((state) => {
      const project = state.projectSessions[PROJECT]
      const sid = project?._activeSessionId
      const session = sid ? project._sessions[sid] : undefined
      if (!project || !sid || !session) return state
      return {
        projectSessions: {
          ...state.projectSessions,
          [PROJECT]: {
            ...project,
            _sessions: { ...project._sessions, [sid]: { ...session, _gitBranch: branch } },
          },
        },
      }
    })
  }

  it('names the checkout branch on the only chip', async () => {
    getGitInfo.mockResolvedValue({ branch: 'main' })
    render(<WorkDirIndicator isGitRepo />)
    await waitFor(() => expect(screen.getByTitle('This PC · main')).toBeTruthy())
    expect(screen.getAllByRole('button')).toHaveLength(1)
  })

  it('keeps the session branch while checkout git info is still loading', async () => {
    getGitInfo.mockReturnValue(new Promise(() => {}))
    getWorktreeInfo.mockReturnValue(new Promise(() => {}))
    setActiveGitBranch('feat/mobile-live-activity')
    render(<WorkDirIndicator isGitRepo />)
    expect(screen.getByTitle('This PC · feat/mobile-live-activity')).toBeTruthy()
    expect(screen.queryByTitle(/Local Checkout/)).toBeNull()
    await act(async () => { await Promise.resolve() })
  })

  it('shows the fast branch before git info finishes and loads stats when opened', async () => {
    let resolveGit: (info: GitInfo) => void = () => {}
    getGitBranch.mockResolvedValue('feat/fast-head')
    getGitInfo.mockImplementation((_folder, options) => {
      if (options?.stats === false) return new Promise((resolve) => { resolveGit = resolve })
      return Promise.resolve({ branch: 'feat/fast-head', dirty: { files: 2, insertions: 7, deletions: 1 } })
    })
    const user = userEvent.setup()
    render(<WorkDirIndicator isGitRepo />)
    await waitFor(() => expect(screen.getByTitle('This PC · feat/fast-head')).toBeTruthy())
    expect(getGitInfo).toHaveBeenCalledWith(PROJECT, { stats: false })
    resolveGit({ branch: 'feat/fast-head', dirty: { files: 1, insertions: 0, deletions: 0 } })
    await user.click(screen.getByRole('button', { name: /feat\/fast-head/ }))
    await waitFor(() => expect(getGitInfo).toHaveBeenCalledWith(PROJECT))
  })

  it('does not paint Local Checkout before the checkout branch arrives', async () => {
    let resolveGit: (info: { branch: string }) => void = () => {}
    getGitInfo.mockReturnValue(new Promise((resolve) => { resolveGit = resolve }))
    render(<WorkDirIndicator isGitRepo />)
    expect(screen.queryByTitle(/Local Checkout/)).toBeNull()
    resolveGit({ branch: 'feat/mobile-live-activity' })
    await waitFor(() => expect(screen.getByTitle('This PC · feat/mobile-live-activity')).toBeTruthy())
    expect(screen.queryByTitle(/Local Checkout/)).toBeNull()
  })

  it('shrinks the environment name before the branch', async () => {
    getGitInfo.mockReturnValue(new Promise(() => {}))
    getWorktreeInfo.mockReturnValue(new Promise(() => {}))
    setActiveGitBranch('feat/mobile-live-activity')
    useMultiHostSidebarStore.setState({
      environments: [{
        environmentId: 'local',
        connectionId: 'local',
        label: '25s-MacBook-Pro.local',
        kind: 'local',
        connection: 'connected',
        projectsStatus: 'ready',
        projectsError: null,
        checkouts: [],
      }],
    })
    render(<WorkDirIndicator isGitRepo />)
    const hostname = screen.getByText('25s-MacBook-Pro.local')
    const branch = screen.getByText('feat/mobile-live-activity')
    expect(hostname.parentElement?.className).toContain('shrink-[9999]')
    expect(branch.className).toContain('shrink')
    expect(branch.className).not.toContain('shrink-[9999]')
    // The trigger's hover color only reaches labels that do not set their own.
    expect(branch.className).not.toContain('text-muted-foreground')
    expect(hostname.className).not.toContain('text-muted-foreground')
    expect(screen.getByTitle('25s-MacBook-Pro.local · feat/mobile-live-activity')).toBeTruthy()
    await act(async () => { await Promise.resolve() })
  })

  it('names a pending worktree on that same chip', async () => {
    useAppStore.setState({
      currentFolder: PROJECT,
      _worktrees: {
        [PROJECT]: { ...localMirror, pendingBaseBranch: 'origin/release/1.8', pendingMode: 'detach' },
      },
    })
    render(<WorkDirIndicator isGitRepo />)
    await waitFor(() => expect(screen.getByTitle('This PC · Create worktree from origin/release/1.8')).toBeTruthy())
    expect(screen.getAllByRole('button')).toHaveLength(1)
  })

  it('says git is not initialized when the folder is not a repository', () => {
    render(<WorkDirIndicator isGitRepo={false} />)
    expect(screen.getByTitle('This PC · Git Not Initialized')).toBeTruthy()
    expect(screen.getAllByRole('button')).toHaveLength(1)
  })

  it('opens on checkout and worktree tabs, and checkout clears a pending worktree', async () => {
    getGitInfo.mockResolvedValue({ branch: 'main' })
    useAppStore.setState({
      currentFolder: PROJECT,
      _worktrees: {
        [PROJECT]: { ...localMirror, pendingBaseBranch: 'origin/release/1.8', pendingMode: 'detach' },
      },
    })
    const user = userEvent.setup()
    render(<WorkDirIndicator isGitRepo />)
    await waitFor(() => expect(screen.getByTitle('This PC · Create worktree from origin/release/1.8')).toBeTruthy())

    await user.click(screen.getByRole('button'))
    const checkout = await screen.findByRole('tab', { name: 'Local' })
    expect(screen.getByRole('tab', { name: 'Worktree' })).toBeTruthy()
    expect(checkout.getAttribute('data-state')).toBe('inactive')

    await user.click(checkout)
    await waitFor(() => expect(screen.getByTitle('This PC · main')).toBeTruthy())
    expect(checkout.getAttribute('data-state')).toBe('active')
  })

  it('keeps the listed branches while a reopen refreshes them, with no loading row', async () => {
    const getGitBranches = vi.fn()
      .mockResolvedValueOnce({ local: ['main', 'develop'] })
      .mockReturnValue(new Promise(() => {}))
    Object.assign(window.app, { getGitBranches, getCheckedOutBranches: vi.fn(() => Promise.resolve(['main'])) })
    getGitInfo.mockResolvedValue({ branch: 'main' })
    const user = userEvent.setup()
    render(<WorkDirIndicator isGitRepo />)

    await user.click(screen.getByRole('button'))
    expect(await screen.findByRole('button', { name: 'develop' })).toBeTruthy()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('button', { name: 'develop' })).toBeNull())

    await user.click(screen.getByRole('button'))
    await waitFor(() => expect(getGitBranches).toHaveBeenCalledTimes(2))
    expect(screen.getByRole('button', { name: 'develop' })).toBeTruthy()
    expect(screen.queryByText(/Loading/)).toBeNull()
  })

  function markSessionStarted(environmentId?: string) {
    useChatStore.setState((state) => {
      const project = state.projectSessions[PROJECT]
      const sid = project?._activeSessionId
      const session = sid ? project._sessions[sid] : undefined
      if (!project || !sid || !session) return state
      return {
        projectSessions: {
          ...state.projectSessions,
          [PROJECT]: {
            ...project,
            _sessions: {
              ...project._sessions,
              [sid]: {
                ...session,
                messages: [{
                  id: 'started',
                  role: 'user',
                  status: 'complete',
                  content: [{ type: 'text', text: 'hi' }],
                  createdAt: '2026-10-24T00:00:00.000Z',
                  providerId: 'claude',
                }],
                ...(environmentId ? { environmentSelection: { environmentId, selection: { kind: 'local' as const } } } : {}),
              },
            },
          },
        },
      }
    })
  }

  it('hides the worktree search once the session has started', async () => {
    const getGitBranches = vi.fn(() => Promise.resolve({ local: ['main', 'develop'] }))
    Object.assign(window.app, { getGitBranches, getCheckedOutBranches: vi.fn(() => Promise.resolve(['main'])) })
    getGitInfo.mockResolvedValue({ branch: 'main' })
    markSessionStarted()
    useMultiHostSidebarStore.setState({
      environments: [{
        environmentId: 'local',
        connectionId: 'local',
        label: '25s-MacBook-Pro.local',
        kind: 'local',
        connection: 'connected',
        projectsStatus: 'ready',
        projectsError: null,
        checkouts: [],
      }],
    })
    const user = userEvent.setup()
    render(<WorkDirIndicator isGitRepo />)
    await user.click(screen.getByRole('button'))

    expect(screen.getByPlaceholderText('Search or create branch…')).toBeTruthy()

    await user.click(screen.getByRole('tab', { name: 'Worktree' }))
    expect(screen.queryByPlaceholderText('Search worktrees…')).toBeNull()
    expect(screen.getByText('Fork to new worktree')).toBeTruthy()
    // The shorter fork panel must stay above the chip. Bottom placement
    // covers the terminal once that panel fits in the space under the bar.
    expect(document.querySelector('[data-slot="popover-content"]')?.getAttribute('data-side')).toBe('top')

    await user.click(screen.getByRole('tab', { name: 'Local' }))
    expect(screen.getByPlaceholderText('Search or create branch…')).toBeTruthy()
    expect(screen.queryByText('Fork to new worktree')).not.toBeVisible()
  })

  it('includes carry local changes in the worktree panel on the tab switch', async () => {
    getGitInfo.mockResolvedValue({ branch: 'main', dirty: { files: 5, insertions: 1182, deletions: 3 } })
    markSessionStarted()
    const user = userEvent.setup()
    render(<WorkDirIndicator isGitRepo />)
    await user.click(screen.getByRole('button'))
    await waitFor(() => expect(getGitInfo).toHaveBeenCalled())

    const branchList = document.querySelector('[data-slot="workdir-branch-list"]') as HTMLElement
    expect(await within(branchList).findByText(/5 files/)).toBeTruthy()
    expect(within(branchList).getByText('+1,182')).toBeTruthy()
    expect(within(branchList).getByText('-3')).toBeTruthy()

    await user.click(screen.getByRole('tab', { name: 'Worktree' }))
    expect(await screen.findByRole('checkbox', { name: /carry local changes/i })).toBeChecked()
    expect(screen.getByText('Fork to new worktree')).toBeTruthy()
  })

  it('still names the machine when a started session is on a remote environment', async () => {
    getGitInfo.mockResolvedValue({ branch: 'main' })
    markSessionStarted('office')
    useMultiHostSidebarStore.setState({
      environments: [{
        environmentId: 'office',
        connectionId: 'office',
        label: 'Office',
        kind: 'cli-node',
        connection: 'connected',
        projectsStatus: 'ready',
        projectsError: null,
        checkouts: [],
      }],
    })
    const user = userEvent.setup()
    render(<WorkDirIndicator isGitRepo />)
    await user.click(screen.getByRole('button'))
    expect(screen.getAllByText('Office').length).toBeGreaterThan(0)
  })

  it('keeps the environment row, search, branch create, and worktree detach', async () => {
    const getGitBranches = vi.fn(() => Promise.resolve({ local: ['main', 'develop'], tracking: ['origin/main'] }))
    const getCheckedOutBranches = vi.fn(() => Promise.resolve(['main']))
    Object.assign(window.app, { getGitBranches, getCheckedOutBranches })
    getGitInfo.mockResolvedValue({ branch: 'main' })
    const user = userEvent.setup()
    render(<WorkDirIndicator isGitRepo />)
    await user.click(screen.getByRole('button'))

    expect(screen.queryByText('Environment')).toBeNull()
    expect(screen.queryByText('Checkout')).toBeNull()
    const search = screen.getByPlaceholderText('Search or create branch…')
    await user.type(search, 'feat/new')
    const create = screen.getByRole('button', { name: 'Create branch: feat/new' })
    expect(create.className).toContain('focus-visible:shadow-none')
    expect(search.closest('form')).toHaveClass('border-b')
    const branchList = document.querySelector('[data-slot="workdir-branch-list"]') as HTMLElement
    expect(within(branchList).queryByText('No matches')).toBeNull()
    expect(screen.queryByRole('button', { name: 'New Branch…' })).toBeNull()
    await user.clear(search)

    await user.click(screen.getByRole('tab', { name: 'Worktree' }))
    expect(screen.getByPlaceholderText('Search worktrees…')).toBeTruthy()
    await user.click(await screen.findByRole('button', { name: 'Base branch: main' }))
    await user.click(await screen.findByRole('button', { name: 'develop' }))
    expect(screen.getByRole('button', { name: 'Detach' })).toBeTruthy()
    expect(screen.getByText('New branch name')).toBeTruthy()

    expect(document.querySelector('[data-slot="dropdown-menu-trigger"]')).toBeNull()
    expect(screen.queryByRole('menuitem')).toBeNull()
    expect(screen.getByRole('tab', { name: 'Local' })).toBeTruthy()
  })

  it('keeps the popover open when the environment switch fails', async () => {
    vi.mocked(switchComposerToCheckout).mockRejectedValueOnce(new Error('node refused'))
    const origin = 'git:https://github.com/acme/app.git'
    const checkout = (environmentId: string, connectionId: string, projectId: string, pathKey: string, hostPath: string) => ({
      ref: projectRef(environmentId, projectId),
      environmentId,
      connectionId,
      projectId,
      name: 'proj',
      pathKey,
      hostPath,
      repoIdentity: origin,
      addedAt: 1,
      lastOpened: 2,
    })
    useMultiHostSidebarStore.setState({
      environments: [
        {
          environmentId: 'local-env',
          connectionId: 'local',
          label: 'This PC',
          kind: 'local',
          connection: 'connected',
          projectsStatus: 'ready',
          projectsError: null,
          checkouts: [checkout('local-env', 'local', 'p1', PROJECT, PROJECT)],
        },
        {
          environmentId: 'office',
          connectionId: 'office',
          label: 'Office',
          kind: 'cli-node',
          connection: 'connected',
          projectsStatus: 'ready',
          projectsError: null,
          checkouts: [checkout('office', 'office', 'p2', 'remote:office:/srv/proj', '/srv/proj')],
        },
      ],
    })
    getGitInfo.mockResolvedValue({ branch: 'main' })
    const user = userEvent.setup()
    render(<WorkDirIndicator isGitRepo />)
    await user.click(screen.getByRole('button'))
    await user.hover(screen.getByRole('button', { name: 'This PC' }))
    await user.click(await screen.findByRole('menuitem', { name: /Office/ }))
    expect(await screen.findByText('node refused')).toBeTruthy()
    expect(screen.getByRole('tab', { name: 'Local' })).toBeTruthy()

    const chip = screen.getByTitle(/This PC ·/)
    await user.click(chip)
    await user.click(chip)
    expect(screen.queryByText('node refused')).toBeNull()
  })
})


describe('worktree creation picker', () => {
  beforeEach(() => {
    getGitInfo.mockResolvedValue({ branch: 'feat/current' })
    const info = worktreeInfo('feat/existing')
    info.entries.push({ path: '/worktrees/other', branch: 'fix/other', head: HEAD, isMain: false, isCurrent: false })
    getWorktreeInfo.mockResolvedValue(info)
    Object.assign(window.app, {
      getGitBranches: vi.fn(async () => ({ local: ['main', 'feat/current', 'develop', 'release/next'] })),
      getCheckedOutBranches: vi.fn(async () => ['feat/current']),
    })
    useAppStore.setState({
      _worktrees: {
        [PROJECT]: { pendingBaseBranch: null, pendingMode: 'branch', pendingBranchName: '', pendingCarryLocalChanges: false, activePath: null },
      },
    })
  })

  async function openWorktree() {
    const user = userEvent.setup()
    render(<WorkDirIndicator isGitRepo />)
    await user.click(screen.getByRole('button'))
    await user.click(screen.getByRole('tab', { name: 'Worktree' }))
    await screen.findByRole('button', { name: 'Base branch: feat/current' })
    return user
  }

  it('preselects the current branch with creation options and keeps branch choices collapsed', async () => {
    await openWorktree()
    const base = screen.getByRole('button', { name: 'Base branch: feat/current' })
    expect(base).toHaveAttribute('aria-expanded', 'false')
    expect(base.parentElement).toHaveClass('border-t')
    expect(base.className).toContain('focus-visible:shadow-none')
    expect(base.className).not.toMatch(/ring/)
    expect(screen.getByRole('button', { name: 'New branch' })).toBeTruthy()
    expect(screen.getByPlaceholderText('e.g. fix/login-bug')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'develop' })).toBeNull()
    expect(screen.getByRole('button', { name: /feat\/existing/ })).toBeTruthy()
    expect(useAppStore.getState()._worktrees[PROJECT].pendingBaseBranch).toBe('feat/current')
  })

  it('filters worktrees, replaces them with filtered branches, and preserves the new branch name on selection', async () => {
    const user = await openWorktree()
    const worktreeSearch = screen.getByPlaceholderText('Search worktrees…')
    await user.type(worktreeSearch, 'OTHER')
    expect(screen.getByRole('button', { name: /fix\/other/ })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /feat\/existing/ })).toBeNull()
    await user.type(screen.getByPlaceholderText('e.g. fix/login-bug'), 'feat/new-work')

    await user.click(screen.getByRole('button', { name: 'Base branch: feat/current' }))
    const branchSearch = screen.getByPlaceholderText('Search branches…')
    expect(branchSearch).toHaveValue('')
    expect(screen.queryByRole('button', { name: /fix\/other/ })).toBeNull()
    // Both tab bodies stay mounted for the height animation; scope to the branch picker.
    const branchList = document.querySelector('[data-slot="workdir-base-list"]') as HTMLElement
    const base = screen.getByRole('button', { name: 'Base branch: feat/current' })
    expect(base.parentElement).not.toHaveClass('border-t')
    expect(branchSearch.closest('form')).toHaveClass('border-b')
    // The same base row precedes the branches, so it moves up as existing worktrees collapse.
    expect(base.compareDocumentPosition(branchList) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    const list = within(branchList)
    await user.type(branchSearch, 'RELEASE')
    expect(list.getByRole('button', { name: 'release/next' })).toBeTruthy()
    expect(list.queryByRole('button', { name: 'develop' })).toBeNull()
    await user.click(list.getByRole('button', { name: 'release/next' }))
    expect(screen.getByRole('button', { name: 'Base branch: release/next' })).toHaveAttribute('aria-expanded', 'false')
    expect(screen.getByPlaceholderText('Search worktrees…')).toHaveValue('')
    expect(screen.getByPlaceholderText('e.g. fix/login-bug')).toHaveValue('feat/new-work')
    expect(useAppStore.getState()._worktrees[PROJECT]).toMatchObject({ pendingBaseBranch: 'release/next', pendingBranchName: 'feat/new-work' })
  })

  it('shows no matches for branch search and can collapse without changing the base', async () => {
    const user = await openWorktree()
    const base = screen.getByRole('button', { name: 'Base branch: feat/current' })
    await user.click(base)
    await user.type(screen.getByPlaceholderText('Search branches…'), 'no-such-branch')
    const list = within(document.querySelector('[data-slot="workdir-base-list"]') as HTMLElement)
    expect(list.getByText('No matches')).toBeTruthy()
    expect(list.queryByRole('button')).toBeNull()
    await user.click(base)
    expect(base).toHaveAttribute('aria-expanded', 'false')
    expect(screen.getByRole('button', { name: /feat\/existing/ })).toBeTruthy()
    expect(screen.getByPlaceholderText('Search worktrees…')).toHaveValue('')
  })

  it('keeps the selected existing worktree while browsing base branches', async () => {
    useAppStore.setState({
      _worktrees: { [PROJECT]: { pendingBaseBranch: null, pendingMode: 'branch', pendingBranchName: '', pendingCarryLocalChanges: false, activePath: WT_PATH } },
    })
    const user = userEvent.setup()
    render(<WorkDirIndicator isGitRepo />)
    await user.click(screen.getByRole('button'))
    const base = await screen.findByRole('button', { name: /Base branch:/ })
    await user.click(base)
    expect(screen.getByPlaceholderText('Search branches…')).toBeTruthy()
    await user.click(base)
    expect(base).toHaveAttribute('aria-expanded', 'false')
    expect(useAppStore.getState()._worktrees[PROJECT]).toMatchObject({ activePath: WT_PATH, pendingBaseBranch: null })
  })

  it('retains the configured base and mode on reopen and resets the branch expansion', async () => {
    useAppStore.setState({
      _worktrees: { [PROJECT]: { pendingBaseBranch: 'develop', pendingMode: 'detach', pendingBranchName: '', pendingCarryLocalChanges: false, activePath: null } },
    })
    const user = userEvent.setup()
    render(<WorkDirIndicator isGitRepo />)
    await user.click(screen.getByRole('button'))
    const base = await screen.findByRole('button', { name: 'Base branch: develop' })
    await user.click(base)
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await user.click(screen.getByRole('button'))
    expect(await screen.findByRole('button', { name: 'Base branch: develop' })).toHaveAttribute('aria-expanded', 'false')
    expect(useAppStore.getState()._worktrees[PROJECT]).toMatchObject({ pendingBaseBranch: 'develop', pendingMode: 'detach' })
  })
})

describe('checkout sources', () => {
  const origin = 'git:https://github.com/acme/app.git'
  const checkout = (environmentId: string, connectionId: string, projectId: string, pathKey: string) => ({
    ref: projectRef(environmentId, projectId),
    environmentId, connectionId, projectId, name: 'proj', pathKey, hostPath: pathKey,
    repoIdentity: origin, addedAt: 1, lastOpened: 2,
  })
  const NODE = { kind: 'node' as const, connectionId: 'office', folderPath: 'remote:office:/srv/proj' }
  const HEAD_X = 'b'.repeat(40)
  let checkoutFromSource: ReturnType<typeof vi.fn>
  let switchGitBranch: ReturnType<typeof vi.fn>

  beforeEach(() => {
    window.localStorage.clear()
    getGitInfo.mockResolvedValue({ branch: 'main' })
    getWorktreeInfo.mockResolvedValue(worktreeInfo('feat/existing'))
    checkoutFromSource = vi.fn(async (request: { localName: string }) => ({
      ok: true, branch: request.localName, head: HEAD_X, status: 'created', snapshot: false,
    }))
    switchGitBranch = vi.fn(async () => ({ ok: true }))
    Object.assign(window.app, {
      getGitBranches: vi.fn(async () => ({ local: ['main', 'develop'] })),
      getCheckedOutBranches: vi.fn(async () => ['main']),
      getCheckoutSources: vi.fn(async () => ({ remotes: [{ name: 'origin', url: 'https://github.com/acme/app.git' }], github: true })),
      getLocalBranchSources: vi.fn(async () => ({
        develop: { source: NODE, ref: 'develop', head: HEAD_X, relation: 'behind', behind: 3 },
      })),
      listCheckoutSourceBranches: vi.fn(async (_folder: string, source: { kind: string }) => {
        if (source.kind === 'pr') {
          return { ok: true, branches: [{ ref: '482', title: '#482 Check out branches', head: HEAD_X, localName: 'feat/pr', relation: 'update', detail: 'vensen' }] }
        }
        if (source.kind === 'remote') {
          return { ok: true, branches: [{ ref: 'release/2.4', title: 'origin/release/2.4', head: HEAD_X, localName: 'release/2.4', relation: 'new' }], fetchedAt: Date.now() }
        }
        return { ok: true, branches: [
          { ref: 'feat/x', title: 'feat/x', head: HEAD_X, localName: 'feat/x', relation: 'new', checkedOut: true },
          { ref: 'fix/sidebar', title: 'fix/sidebar', head: HEAD_X, localName: 'fix/sidebar', relation: 'behind', behind: 2 },
          { ref: 'old', title: 'old', head: HEAD_X, localName: 'old', relation: 'ahead', ahead: 3 },
          { ref: 'wip', title: 'wip', head: HEAD_X, localName: 'wip', relation: 'diverged' },
        ] }
      }),
      checkoutFromSource,
      switchGitBranch,
      cancelCheckout: vi.fn(async () => {}),
      onCheckoutProgress: () => () => {},
    })
    useAppStore.setState({
      _worktrees: {
        [PROJECT]: { pendingBaseBranch: null, pendingMode: 'branch', pendingBranchName: '', pendingCarryLocalChanges: false, activePath: null },
      },
    })
    useMultiHostSidebarStore.setState({
      environments: [
        { environmentId: 'local-env', connectionId: 'local', label: 'This PC', kind: 'local', connection: 'connected',
          projectsStatus: 'ready', projectsError: null, checkouts: [checkout('local-env', 'local', 'p1', PROJECT)] },
        { environmentId: 'office', connectionId: 'office', label: 'Office', kind: 'cli-node', connection: 'connected',
          projectsStatus: 'ready', projectsError: null, checkouts: [checkout('office', 'office', 'p2', NODE.folderPath)] },
      ],
    })
  })

  async function openPopover() {
    const user = userEvent.setup()
    render(<WorkDirIndicator isGitRepo />)
    await user.click(screen.getByRole('button'))
    return user
  }

  it('lists local branches without a source badge', async () => {
    await openPopover()
    const list = document.querySelector('[data-slot="workdir-branch-list"]') as HTMLElement
    expect(list).toHaveClass('max-h-55')
    expect(await within(list).findByRole('button', { name: 'develop' })).toBeTruthy()
    expect(within(list).queryByRole('button', { name: 'Sync from Office' })).toBeNull()
    expect(within(list).queryByText('New')).toBeNull()
  })

  it('checks out a git remote branch and a pull request from the same list', async () => {
    const user = await openPopover()
    await user.click(await screen.findByRole('button', { name: 'origin/release/2.4' }))
    await waitFor(() => expect(switchGitBranch).toHaveBeenCalledWith(PROJECT, 'release/2.4'))
    expect(checkoutFromSource).toHaveBeenCalledWith(expect.objectContaining({
      folderPath: PROJECT,
      source: { kind: 'remote', remote: 'origin' },
      localName: 'release/2.4',
      branch: { ref: 'release/2.4', head: HEAD_X },
    }))
  })

  it('checks out a pull request from the branch list', async () => {
    const user = await openPopover()
    await user.click(await screen.findByRole('button', { name: /#482/ }))
    await waitFor(() => expect(switchGitBranch).toHaveBeenCalledWith(PROJECT, 'feat/pr'))
    expect(checkoutFromSource).toHaveBeenCalledWith(expect.objectContaining({
      folderPath: PROJECT,
      source: { kind: 'pr' },
      localName: 'feat/pr',
      branch: { ref: '482', head: HEAD_X },
    }))
    expect(screen.queryByRole('button', { name: 'Sync and Check Out' })).toBeNull()
  })

  it('creates a new or diverged node branch and fast-forwards a linear one', async () => {
    const user = await openPopover()
    expect(screen.queryByRole('button', { name: /feat\/x/ })).toBeNull()
    await user.click(await screen.findByRole('button', { name: 'Sync Branches' }))
    await user.click(await screen.findByRole('button', { name: /feat\/x/ }))
    expect(checkoutFromSource).not.toHaveBeenCalled()
    const actions = document.querySelector('[data-slot="workdir-sync-actions"]') as HTMLElement
    const branches = document.querySelector('[data-slot="workdir-sync-branches"]') as HTMLElement
    expect(branches.contains(actions)).toBe(false)
    expect(within(actions).getByRole('textbox', { name: 'Local branch name' })).toHaveValue('feat/x')
    await user.click(within(actions).getByRole('button', { name: 'Create Branch' }))
    await waitFor(() => expect(checkoutFromSource).toHaveBeenCalledWith(expect.objectContaining({
      source: NODE, localName: 'feat/x', createOnly: true,
    })))
    expect(checkoutFromSource.mock.calls[0]?.[0]).not.toHaveProperty('includeWorkingTree')
    expect(switchGitBranch).not.toHaveBeenCalled()

    await user.click(await screen.findByRole('button', { name: /fix\/sidebar/ }))
    const forward = document.querySelector('[data-slot="workdir-sync-actions"]') as HTMLElement
    expect(within(forward).queryByRole('textbox')).toBeNull()
    await user.click(within(forward).getByRole('button', { name: 'Fast-forward' }))
    await waitFor(() => {
      const request = checkoutFromSource.mock.calls.at(-1)?.[0]
      expect(request).toEqual(expect.objectContaining({
        folderPath: PROJECT, source: NODE, localName: 'fix/sidebar',
        branch: { ref: 'fix/sidebar', head: HEAD_X },
      }))
      expect(request).not.toHaveProperty('createOnly')
    })

    await user.click(await screen.findByRole('button', { name: /^old/ }))
    const catchUp = document.querySelector('[data-slot="workdir-sync-actions"]') as HTMLElement
    await user.click(within(catchUp).getByRole('button', { name: 'Catch Up' }))
    await waitFor(() => {
      const request = checkoutFromSource.mock.calls.at(-1)?.[0]
      expect(request).toEqual(expect.objectContaining({
        folderPath: NODE.folderPath,
        source: { kind: 'node', connectionId: 'local', folderPath: PROJECT },
        localName: 'old',
        branch: { ref: 'old', head: HEAD_X },
      }))
      expect(request).not.toHaveProperty('createOnly')
    })
    expect(switchGitBranch).not.toHaveBeenCalled()

    await user.click(await screen.findByRole('button', { name: /^wip/ }))
    const diverged = document.querySelector('[data-slot="workdir-sync-actions"]') as HTMLElement
    expect(within(diverged).getByRole('textbox', { name: 'Local branch name' })).toHaveValue('wip-Office')
    expect(within(diverged).getByRole('button', { name: 'Create Branch' })).toBeTruthy()
  })

  it('lists missing branches and pull requests in the checkout branch list', async () => {
    useMultiHostSidebarStore.setState({
      environments: [
        ...useMultiHostSidebarStore.getState().environments,
        { environmentId: 'lab', connectionId: 'lab', label: 'Lab', kind: 'cli-node', connection: 'offline',
          projectsStatus: 'ready', projectsError: null, checkouts: [checkout('lab', 'lab', 'p3', 'remote:lab:/srv/proj')] },
      ],
    })
    const user = await openPopover()
    const list = document.querySelector('[data-slot="workdir-branch-list"]') as HTMLElement
    expect(await within(list).findByRole('button', { name: 'origin/release/2.4' })).toBeTruthy()
    expect(within(list).getByRole('button', { name: /#482/ })).toBeTruthy()
    expect(within(list).queryByRole('button', { name: /feat\/x/ })).toBeNull()
    expect(within(list).queryByText('Lab · Offline')).toBeNull()
    expect(screen.queryByRole('button', { name: /feat\/x/ })).toBeNull()
    const search = screen.getByPlaceholderText('Search or create branch…')
    await user.type(search, 'release')
    await user.click(screen.getByRole('button', { name: 'Sync Branches' }))
    expect(screen.getByPlaceholderText('Search branches to sync…')).toHaveValue('')
    const sync = document.querySelector('[data-slot="workdir-sync-list"]') as HTMLElement
    expect(await within(sync).findByRole('button', { name: /feat\/x/ })).toBeTruthy()
    const feat = within(sync).getByRole('button', { name: /feat\/x/ })
    expect(within(feat).getByText('Office · new branch')).toBeTruthy()
    expect(within(sync).getByRole('button', { name: /fix\/sidebar/ })).toHaveTextContent('2 commits ahead')
    expect(within(sync).getByRole('button', { name: /^old/ })).toHaveTextContent('3 commits behind')
    expect(within(sync).getByText('Lab · Offline')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'origin/release/2.4' })).toBeNull()
    expect(screen.queryByText(/Check Out Branch from/)).toBeNull()
  })

  it('offers this computer and node remotes as sources of a node checkout, without local branch badges', async () => {
    const REMOTE = NODE.folderPath
    useChatStore.getState().ensureSession(REMOTE)
    useChatStore.setState({ activeProject: REMOTE })
    useAppStore.setState({
      currentFolder: REMOTE,
      _worktrees: {
        [REMOTE]: { pendingBaseBranch: null, pendingMode: 'branch', pendingBranchName: '', pendingCarryLocalChanges: false, activePath: null },
      },
    })
    const listCheckoutSourceBranches = vi.mocked(window.app.listCheckoutSourceBranches)
    await openPopover()
    await waitFor(() => expect(listCheckoutSourceBranches).toHaveBeenCalledWith(
      REMOTE, { kind: 'node', connectionId: 'local', folderPath: PROJECT }, undefined,
    ))
    expect(window.app.getCheckoutSources).toHaveBeenCalledWith(REMOTE)
    expect(window.app.getLocalBranchSources).not.toHaveBeenCalled()
  })
})

