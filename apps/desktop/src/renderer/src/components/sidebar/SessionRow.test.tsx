/** @vitest-environment jsdom */

import { fireEvent, render, renderHook, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import i18n from 'i18next'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionHistoryEntry } from '@superone/shared/agent-types'
import { setExternalLinkHandler } from '@/lib/external-link'
import { clearSessionRefStateCache, type SessionHoverModel } from '@/lib/multi-host/session-hover'
import { createDefaultPerSessionState, createDefaultProjectState, useChatStore } from '@/stores/chat'
import { useRealtimeCallStore } from '@/stores/realtime-call'
import { useScheduledSendsStore } from '@/stores/scheduled-sends'
import { useGlobalSearchStore } from '@/stores/global-search'
import { SessionHoverBody, SessionHoverCard, SessionHoverCardTrigger } from './multi-host/SessionHoverCard'
import { PinnedSessionRow } from './PinnedSessionRow'
import { SessionRow } from './SessionRow'
import { useSidebarFocusStore } from '@/stores/sidebar-focus'
import { clearSessionActionPending, setSessionSettlePending } from '@/lib/session-action-pending'
import { useSessionMenuItems } from './useSessionMenuItems'

const FOLDER = '/proj'

const noop = {
  onSwitchSession: vi.fn(),
  onPinSession: vi.fn(),
  onSettleSession: vi.fn(),
  onRenameSession: vi.fn(),
  onDeleteSession: vi.fn(),
}

function entry(sessionId: string, title: string): SessionHistoryEntry {
  return { sessionId, title, lastActiveAt: '0', messageCount: 1 }
}

const hoverModel: SessionHoverModel = {
  sessionId: 's1',
  title: 'Hydrating the remote transcript',
  projectName: 'transcript-viewer',
  environmentLabel: 'This Mac',
  kind: 'local',
  connection: 'connected',
  worktreeName: null,
  lastActiveAt: '0',
  tags: [],
}

function hoverActionButtons(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll('button')).filter((btn) =>
    btn.className.split(/\s+/).includes('w-0'),
  )
}

function seedStatus(sessionId: string, status: 'idle' | 'streaming' | 'background' | 'error') {
  const project = createDefaultProjectState()
  const live = createDefaultPerSessionState()
  live.status = status
  project._sessions[sessionId] = live
  useChatStore.setState({ activeProject: FOLDER, projectSessions: { [FOLDER]: project } })
}

function menuIds(session: SessionHistoryEntry): string[] {
  const { result } = renderHook(() => useSessionMenuItems(session, FOLDER, noop))
  return result.current.flatMap((entry) => (entry.kind === 'item' ? [entry.id] : []))
}

beforeEach(() => {
  vi.clearAllMocks()
  clearSessionActionPending()
  useScheduledSendsStore.setState({ bySession: {} })
  useChatStore.setState({ projectSessions: {}, activeProject: null })
  useRealtimeCallStore.setState({ sessionId: null, state: 'idle' })
  useSidebarFocusStore.setState({ target: null })
})

describe('session focus drill', () => {
  it('opens a parent session on double click and leaves a leaf row alone', () => {
    const session = entry('parent', 'Opening workflow')
    const { rerender } = render(
      <SessionRow
        session={session}
        folderPath={FOLDER}
        hasChildren
        focusEnvironmentId="env-1"
        animateTitle={false}
        {...noop}
      />,
    )
    fireEvent.click(screen.getByText('Opening workflow'))
    expect(noop.onSwitchSession).toHaveBeenCalledWith(FOLDER, 'parent')
    expect(useSidebarFocusStore.getState().target).toBeNull()
    fireEvent.doubleClick(screen.getByText('Opening workflow'))
    expect(useSidebarFocusStore.getState().target).toEqual({
      kind: 'session',
      folderPath: FOLDER,
      sessionId: 'parent',
      environmentId: 'env-1',
    })

    useSidebarFocusStore.setState({ target: null })
    fireEvent.doubleClick(screen.getByRole('button', { name: 'Pin Session' }))
    expect(useSidebarFocusStore.getState().target).toBeNull()

    useSidebarFocusStore.setState({ target: null })
    rerender(
      <SessionRow
        session={entry('leaf', 'Leaf note')}
        folderPath={FOLDER}
        animateTitle={false}
        {...noop}
      />,
    )
    fireEvent.doubleClick(screen.getByText('Leaf note'))
    expect(useSidebarFocusStore.getState().target).toBeNull()
  })
})

describe('SessionRow opening icon', () => {
  it('replaces the leading glyph without adding a row', () => {
    const { container } = render(
      <SessionRow
        session={entry('open', 'Hydrating the remote transcript')}
        folderPath={FOLDER}
        animateTitle={false}
        opening
        {...noop}
      />,
    )

    const spinner = screen.getByLabelText('Loading...')
    const row = spinner.closest('.group\\/session')
    expect(row).not.toBeNull()
    expect(row?.querySelector('.session-row-title')).toHaveTextContent('Hydrating the remote transcript')
    expect(container.querySelectorAll('.group\\/session')).toHaveLength(1)
  })

  it.each([
    ['a remote node', 'remote:lab:/work', true],
    ['this machine', FOLDER, false],
  ])('shows a sending spinner before %s starts the turn: %s', (_where, folderPath, spins) => {
    const project = createDefaultProjectState()
    const live = createDefaultPerSessionState()
    live.awaitingAssistantReply = true
    project._sessions.send = live
    useChatStore.setState({ activeProject: folderPath, projectSessions: { [folderPath]: project } })
    const pinned = { ...entry('send', 'Pinned send'), folderPath, folderName: 'work' }
    const { container } = render(
      <div>
        <SessionRow session={entry('send', 'Sending a turn')} folderPath={folderPath} animateTitle={false} {...noop} />
        <PinnedSessionRow session={pinned} isActive={false} status="idle" isUnseen={false} {...noop} />
      </div>,
    )
    expect(screen.queryAllByLabelText('Sending…')).toHaveLength(spins ? 2 : 0)
    expect(container.querySelector('.group\\/session .lucide-message-square') === null).toBe(spins)
  })

  it('keeps the opening spinner in front of the settle control', () => {
    render(
      <div>
        <SessionRow
          session={entry('open', 'Hydrating the remote transcript')}
          folderPath={FOLDER}
          animateTitle={false}
          opening
          {...noop}
        />
        <SessionRow
          session={entry('idle', 'Idle session')}
          folderPath={FOLDER}
          animateTitle={false}
          {...noop}
        />
      </div>,
    )

    const spinner = screen.getByLabelText('Loading...')
    expect(spinner.parentElement?.className ?? '').not.toContain('group-hover/session:opacity-0')
    const openingRow = spinner.closest('.group\\/session')
    expect(openingRow?.querySelector('.lucide-circle-check')).toBeNull()

    const idleRow = screen.getByText('Idle session').closest('.group\\/session')
    expect(idleRow?.querySelector('.lucide-circle-check')).not.toBeNull()
    const idleGlyph = idleRow?.querySelector('.lucide-message-square')
    expect(idleGlyph?.parentElement?.className ?? '').toContain('group-hover/session:opacity-0')
  })
})

describe('SessionRow settle in flight', () => {
  it('replaces the settle check with a spinner that stays visible', () => {
    setSessionSettlePending(FOLDER, 'idle', true)
    render(<SessionRow session={entry('idle', 'Idle session')} folderPath={FOLDER} animateTitle={false} {...noop} />)

    const spinner = screen.getByRole('button', { name: 'Settling…' })
    expect(spinner.querySelector('.lucide-loader-circle')).not.toBeNull()
    expect(spinner.className).toContain('opacity-100')
    expect(spinner.className).not.toContain('group-hover/session:opacity-100')
    const row = spinner.closest('.group\\/session')
    expect(row?.querySelector('.lucide-circle-check')).toBeNull()
    const glyph = row?.querySelector('.lucide-message-square')
    expect(glyph?.parentElement?.className ?? '').toContain('opacity-0')
    expect(glyph?.parentElement?.className ?? '').not.toContain('group-hover/session:opacity-0')
    fireEvent.click(spinner)
    expect(noop.onSettleSession).not.toHaveBeenCalled()
    expect(noop.onSwitchSession).not.toHaveBeenCalled()
  })

  it('replaces unsettle with a spinner that stays visible', () => {
    setSessionSettlePending(FOLDER, 'set', true)
    render(
      <SessionRow
        session={{ ...entry('set', 'Settled session'), isSettled: true }}
        folderPath={FOLDER}
        animateTitle={false}
        {...noop}
      />,
    )

    const spinner = screen.getByRole('button', { name: 'Unsettling…' })
    expect(spinner.querySelector('.lucide-loader-circle')).not.toBeNull()
    expect(spinner.className).toContain('opacity-100')
    expect(spinner.className.split(/\s+/)).not.toContain('w-0')
    expect(spinner.closest('.group\\/session')?.querySelector('.lucide-undo-2')).toBeNull()
    fireEvent.click(spinner)
    expect(noop.onSettleSession).not.toHaveBeenCalled()
    expect(noop.onSwitchSession).not.toHaveBeenCalled()
  })

  it('replaces a pinned row glyph with the settle spinner', () => {
    setSessionSettlePending(FOLDER, 'pin', true)
    render(
      <PinnedSessionRow
        session={{ ...entry('pin', 'Pinned title'), provider: 'claude', folderPath: FOLDER, folderName: 'super-one' }}
        isActive={false}
        status="idle"
        isUnseen={false}
        {...noop}
      />,
    )

    const spinner = screen.getByLabelText('Settling…')
    expect(spinner).toHaveClass('animate-spin')
    const row = screen.getByText('Pinned title').closest('.group\\/pin')
    expect(row?.querySelector('.session-icon-ground')).toBeNull()
    expect(row?.querySelector('.lucide-message-square')).toBeNull()
  })
})

describe('SessionRow settle only while idle', () => {
  function rowFor(title: string): Element | null {
    return screen.getByText(title).closest('.group\\/session')
  }

  it('hides the hover control and the context menu while a turn is streaming', () => {
    seedStatus('run', 'streaming')
    render(<SessionRow session={entry('run', 'Streaming')} folderPath={FOLDER} animateTitle={false} {...noop} />)
    const row = rowFor('Streaming')
    expect(row?.querySelector('.lucide-circle-check')).toBeNull()
    expect(row?.querySelector('.relative > span')?.className ?? '').not.toContain('group-hover/session:opacity-0')
    expect(menuIds(entry('run', 'Streaming'))).not.toContain('settle')
  })

  it('hides settle while a background task is running', () => {
    seedStatus('bg', 'background')
    render(<SessionRow session={entry('bg', 'Background')} folderPath={FOLDER} animateTitle={false} {...noop} />)
    expect(rowFor('Background')?.querySelector('.lucide-circle-check')).toBeNull()
    expect(menuIds(entry('bg', 'Background'))).not.toContain('settle')
  })

  it('hides settle during a live voice call', () => {
    useRealtimeCallStore.setState({ sessionId: 'voice', state: 'active' })
    const session = { ...entry('voice', 'Voice'), provider: 'codex' as const }
    render(<SessionRow session={session} folderPath={FOLDER} animateTitle={false} {...noop} />)
    expect(rowFor('Voice')?.querySelector('.lucide-circle-check')).toBeNull()
    expect(menuIds(session)).not.toContain('settle')
  })

  it('hides settle while a spawn child still has an open turn', () => {
    const project = createDefaultProjectState()
    const child = createDefaultPerSessionState()
    child.status = 'streaming'
    child._parentSessionId = 'parent'
    project._sessions.child = child
    useChatStore.setState({ activeProject: FOLDER, projectSessions: { [FOLDER]: project } })
    const session = entry('parent', 'Parent')
    render(<SessionRow session={session} folderPath={FOLDER} animateTitle={false} {...noop} />)
    expect(rowFor('Parent')?.querySelector('.lucide-circle-check')).toBeNull()
    expect(menuIds(session)).not.toContain('settle')
  })

  it('keeps unsettle when a settled parent still has a running child', () => {
    const project = createDefaultProjectState()
    const child = createDefaultPerSessionState()
    child.status = 'streaming'
    child._parentSessionId = 'parent'
    project._sessions.child = child
    useChatStore.setState({ activeProject: FOLDER, projectSessions: { [FOLDER]: project } })
    const session = { ...entry('parent', 'Settled parent'), isSettled: true }
    render(<SessionRow session={session} folderPath={FOLDER} animateTitle={false} {...noop} />)
    expect(menuIds(session)).toContain('settle')
  })

  it('offers settle when the last turn ended in an error', () => {
    seedStatus('err', 'error')
    render(<SessionRow session={entry('err', 'Errored')} folderPath={FOLDER} animateTitle={false} {...noop} />)
    expect(rowFor('Errored')?.querySelector('.lucide-circle-check')).not.toBeNull()
    expect(menuIds(entry('err', 'Errored'))).toContain('settle')
  })

  it('keeps unsettle on a settled row that is still streaming', () => {
    seedStatus('set', 'streaming')
    const session = { ...entry('set', 'Settled busy'), isSettled: true }
    render(<SessionRow session={session} folderPath={FOLDER} animateTitle={false} {...noop} />)
    const row = rowFor('Settled busy')
    const undo = row?.querySelector('.lucide-undo-2')
    expect(undo).not.toBeNull()
    expect(undo?.closest('button')?.className).toContain('w-0')
    expect(row?.querySelector('.lucide-pin')).toBeNull()
    expect(row?.querySelector('.lucide-circle-check')).toBeNull()
    expect(row?.querySelector('.relative > span')?.className ?? '').not.toContain('group-hover/session:opacity-0')
    expect(menuIds(session)).toContain('settle')
    expect(menuIds(session)).not.toContain('pin')
    fireEvent.click(undo?.closest('button') as HTMLButtonElement)
    expect(noop.onSettleSession).toHaveBeenCalledWith('set', false, FOLDER)
  })
})

describe('SessionRow hover card', () => {
  it('anchors the card to the session row and keeps the title a direct flex item', () => {
    const { container } = render(
      <SessionRow
        session={entry('open', 'Hydrating the remote transcript')}
        folderPath={FOLDER}
        hover={hoverModel}
        {...noop}
      />,
    )

    const trigger = container.querySelector('[data-slot="hover-card-trigger"]')
    expect(trigger).not.toBeNull()
    expect(trigger?.className).toContain('group/session')
    expect(trigger?.className).toContain('flex')
    expect(trigger?.className).toContain('items-center')
    expect(trigger?.className).toContain('py-1.5')
    const title = trigger?.querySelector('.animated-title-wrap')
    expect(title).not.toBeNull()
    expect(title?.parentElement).toBe(trigger)
    // flex-basis 0 so a nowrap title ellipsizes inside the row instead of
    // stretching the row's layout box past the sidebar.
    expect(title).toHaveClass('min-w-0', 'flex-1')
  })

  it('anchors a pinned card to the whole pinned row', () => {
    const { container } = render(
      <PinnedSessionRow
        session={{ ...entry('pin', 'Pinned title'), provider: 'claude', folderPath: FOLDER, folderName: 'super-one' }}
        isActive={false}
        status="idle"
        isUnseen={false}
        hover={hoverModel}
        {...noop}
      />,
    )

    const trigger = container.querySelector('[data-slot="hover-card-trigger"]')
    expect(trigger?.className).toContain('group/pin')
    expect(trigger?.className).toContain('flex')
    expect(trigger?.className).toContain('items-center')
    expect(trigger?.className).toContain('py-1.5')
    expect(trigger?.className.split(/\s+/)).not.toContain('flex-1')
    const title = trigger?.querySelector('.animated-title-wrap')
    expect(title?.parentElement).toBe(trigger)
    expect(title).toHaveClass('text-sm')
    expect(screen.queryByText('super-one')).toBeNull()
    expect(trigger?.querySelector('.inline-flex')).toHaveStyle({ width: '20px', height: '20px' })
  })

  it('shows a detached worktree commit instead of its folder name', async () => {
    const previous = window.app.getWorktreeInfo
    const getWorktreeInfo = vi.fn().mockResolvedValue({
      isWorktree: true,
      currentBranch: 'abc1234',
      entries: [{
        path: '/repo/.worktrees/m1abc-abc1234',
        branch: '',
        head: 'abc1234deadbeef',
        isMain: false,
        isCurrent: true,
      }],
    })
    Object.assign(window.app, { getWorktreeInfo })
    try {
      render(
        <SessionHoverCard
          open
          model={{
            ...hoverModel,
            worktreeName: null,
            worktreePath: '/repo/.worktrees/m1abc-abc1234',
            projectPath: '/repo',
          }}
        >
          <SessionHoverCardTrigger>
            <button type="button">row</button>
          </SessionHoverCardTrigger>
        </SessionHoverCard>,
      )

      expect(await screen.findByText('abc1234')).toBeInTheDocument()
      expect(screen.queryByText('m1abc-abc1234')).toBeNull()
      expect(getWorktreeInfo).toHaveBeenCalledWith('/repo/.worktrees/m1abc-abc1234')
    } finally {
      Object.assign(window.app, { getWorktreeInfo: previous })
    }
  })

  it('clamps the card title to three lines', () => {
    render(
      <SessionHoverBody
        model={{
          ...hoverModel,
          title: 'Investigate the nightly CI failure that only reproduces on the remote desktop checkout',
        }}
      />,
    )

    expect(screen.getByText(/Investigate the nightly CI failure/)).toHaveClass('line-clamp-3')
  })

  it('still opens the session menu from a right-click on the hovered row', () => {
    const { container } = render(
      <SessionRow
        session={entry('open', 'Hydrating the remote transcript')}
        folderPath={FOLDER}
        hover={hoverModel}
        {...noop}
      />,
    )

    fireEvent.contextMenu(container.querySelector('[data-slot="hover-card-trigger"]')!)
    expect(screen.getByText('Pin Session')).toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: 'Tags' })).toBeNull()
  })

  it('still opens the pinned session menu from a right-click', () => {
    const { container } = render(
      <PinnedSessionRow
        session={{ ...entry('pin', 'Pinned title'), folderPath: FOLDER, folderName: 'super-one' }}
        isActive={false}
        status="idle"
        isUnseen={false}
        hover={hoverModel}
        {...noop}
      />,
    )

    fireEvent.contextMenu(container.querySelector('[data-slot="hover-card-trigger"]')!)
    expect(screen.getByText('Pin Session')).toBeInTheDocument()
  })

  it('opens on the right of the row, top-aligned, outside the row', () => {
    render(
      <SessionHoverCard model={hoverModel} open>
        <SessionHoverCardTrigger>
          <div className="group/session">Hydrating the remote transcript</div>
        </SessionHoverCardTrigger>
      </SessionHoverCard>,
    )

    const content = document.querySelector('[data-slot="hover-card-content"]')
    expect(content).not.toBeNull()
    expect(content?.getAttribute('data-side')).toBe('right')
    expect(content?.getAttribute('data-align')).toBe('start')
    const trigger = document.querySelector('[data-slot="hover-card-trigger"]')
    expect(trigger?.contains(content)).toBe(false)
  })

  it('puts open tab counts on one row and hides the row when nothing is open', async () => {
    const { rerender } = render(
      <SessionHoverBody
        model={hoverModel}
        tabs={[
          { kind: 'terminal', count: 2 },
          { kind: 'browser', count: 3 },
          { kind: 'device', count: 1 },
        ]}
      />,
    )
    const row = document.querySelector('[data-session-hover-tabs]')
    expect(row?.childElementCount).toBe(3)
    expect(row?.textContent).toBe('231')
    expect(row?.className).toContain('flex-wrap')
    expect(row?.querySelector('[data-tab-kind="terminal"]')?.getAttribute('aria-label')).toContain(i18n.t('activity.tabs.hint.terminal'))

    await userEvent.hover(row!.querySelector('[data-tab-kind="browser"]')!)
    expect(await screen.findByRole('tooltip')).toHaveTextContent(i18n.t('activity.tabs.hint.browser'))

    rerender(<SessionHoverBody model={hoverModel} tabs={[]} />)
    expect(document.querySelector('[data-session-hover-tabs]')).toBeNull()
  })

  it('opens global search for a label tag clicked in the hover card', () => {
    useGlobalSearchStore.setState({ open: false, initialQuery: '' })
    render(<SessionHoverBody model={{ ...hoverModel, tags: ['remote-node', 'pr-9'] }} />)
    fireEvent.click(screen.getByRole('button', { name: 'remote-node' }))
    expect(useGlobalSearchStore.getState()).toMatchObject({
      open: true,
      scope: 'sessions',
      projectPath: 'all',
      initialQuery: 'remote-node',
    })
    useGlobalSearchStore.setState({ open: false, initialQuery: '' })
  })

  it('extracts issue and pr ref tags into separate rows with state styling and clickable links', async () => {
    const opened: string[] = []
    const cleanup = setExternalLinkHandler((url) => opened.push(url))
    clearSessionRefStateCache()
    try {
      const { rerender } = render(
        <SessionHoverBody
          model={{
            ...hoverModel,
            tags: ['issue-123', 'issue-124', 'sidebar', 'pr-456', 'pr-457'],
            repoIdentity: 'git:https://github.com/acme/super-one.git',
          }}
          refStates={{
            'issue-123': 'open',
            'issue-124': 'closed',
            'pr-456': 'merged',
            'pr-457': 'closed',
          }}
        />,
      )
      const issuesRow = document.querySelector('[data-session-hover-issues]')
      const prsRow = document.querySelector('[data-session-hover-prs]')
      const tagsRow = document.querySelector('[data-session-hover-tags]')
      expect(issuesRow).not.toBeNull()
      expect(prsRow).not.toBeNull()
      expect(issuesRow?.contains(screen.getByRole('button', { name: '#123' }))).toBe(true)
      expect(prsRow?.contains(screen.getByRole('button', { name: '#456' }))).toBe(true)
      expect(tagsRow?.textContent).toBe('sidebar')

      const issueBtn = screen.getByRole('button', { name: '#123' })
      const closedIssueBtn = screen.getByRole('button', { name: '#124' })
      const mergedPrBtn = screen.getByRole('button', { name: '#456' })
      const closedPrBtn = screen.getByRole('button', { name: '#457' })
      expect(issueBtn.getAttribute('data-ref-state')).toBe('open')
      expect(issueBtn.querySelector('svg')?.getAttribute('class')).toContain('text-success')
      expect(closedIssueBtn.getAttribute('data-ref-state')).toBe('closed')
      expect(closedIssueBtn.querySelector('svg')?.getAttribute('class')).toContain('text-violet-600')
      expect(mergedPrBtn.getAttribute('data-ref-state')).toBe('merged')
      expect(mergedPrBtn.querySelector('svg')?.getAttribute('class')).toContain('text-violet-600')
      expect(closedPrBtn.getAttribute('data-ref-state')).toBe('closed')
      expect(closedPrBtn.querySelector('svg')?.getAttribute('class')).toContain('text-destructive')
      expect(issueBtn.querySelector('span')?.className).toContain('group-hover/ref:underline')

      fireEvent.click(issueBtn)
      fireEvent.click(mergedPrBtn)
      expect(opened).toEqual([
        'https://github.com/acme/super-one/issues/123',
        'https://github.com/acme/super-one/pull/456',
      ])

      rerender(
        <SessionHoverBody
          model={{
            ...hoverModel,
            tags: ['issue-42'],
            repoIdentity: null,
          }}
        />,
      )
      expect(document.querySelector('[data-session-hover-prs]')).toBeNull()
      expect(document.querySelector('[data-session-hover-tags]')).toBeNull()
      expect(screen.queryByRole('button', { name: '#42' })).toBeNull()
      expect(screen.getByText('#42')).toBeInTheDocument()

      const previousGetStates = window.app.getGitHubRefStates
      const getGitHubRefStates = vi.fn(async () => ({ 'pr-99': 'merged' as const }))
      Object.assign(window.app, { getGitHubRefStates })
      try {
        render(
          <SessionHoverCard
            open
            model={{
              ...hoverModel,
              projectPath: '/repo',
              tags: ['pr-99'],
              repoIdentity: 'git:https://github.com/acme/super-one.git',
            }}
          >
            <SessionHoverCardTrigger>
              <button type="button">row</button>
            </SessionHoverCardTrigger>
          </SessionHoverCard>,
        )
        const livePr = await screen.findByRole('button', { name: '#99' })
        expect(getGitHubRefStates).toHaveBeenCalledWith(
          '/repo',
          'git:https://github.com/acme/super-one.git',
          [{ kind: 'pr', number: '99' }],
        )
        await vi.waitFor(() => expect(livePr.getAttribute('data-ref-state')).toBe('merged'))
      } finally {
        Object.assign(window.app, { getGitHubRefStates: previousGetStates })
      }
    } finally {
      cleanup()
    }
  })
})

describe('SessionRow scheduled icon', () => {
  it('replaces the leading message glyph and leaves hover actions collapsed at rest', () => {
    const sendAt = Date.now() + 3_600_000
    useScheduledSendsStore.setState({
      bySession: {
        short: { sessionId: 'short', sendAt, message: 'Continue', armed: true, source: 'manual' },
        nested: { sessionId: 'nested', sendAt, message: 'Continue', armed: true, source: 'manual' },
      },
    })

    const { container } = render(
      <div>
        <SessionRow
          session={entry('short', 'Short title')}
          folderPath={FOLDER}
          animateTitle={false}
          {...noop}
        />
        <SessionRow
          session={entry('nested', 'Parent with collab children')}
          folderPath={FOLDER}
          animateTitle={false}
          hasChildren
          childrenCollapsed
          onToggleChildren={vi.fn()}
          {...noop}
        />
      </div>,
    )

    expect(screen.getAllByLabelText(/Scheduled for/i)).toHaveLength(2)

    const actions = hoverActionButtons(container)
    // One pin on the short row; expand + pin on the nested row.
    expect(actions).toHaveLength(3)
    for (const btn of actions) {
      const tokens = btn.className.split(/\s+/)
      expect(tokens).toContain('w-0')
      expect(tokens).toContain('p-0')
      expect(tokens).not.toContain('p-0.5')
      expect(tokens).toContain('group-hover/session:w-3')
      expect(tokens).toContain('group-hover/session:p-0.5')
    }

    for (const clock of screen.getAllByLabelText(/Scheduled for/i)) {
      const row = clock.closest('.group\\/session')!
      const title = row.querySelector('.session-row-title')!
      expect(clock.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      expect(row.querySelector('.lucide-message-square')).toBeNull()
    }
  })

  it('does not render bot source badge on work sessions or pinned sessions', () => {
    const botSession: SessionHistoryEntry = {
      ...entry('work-1', 'Fix CI'),
      botSource: { botId: 'b1', name: 'CI Bot', avatar: { preset: 'orb', color: '#10b981' } },
      botControl: 'bot',
    }
    render(
      <div>
        <SessionRow session={botSession} folderPath={FOLDER} animateTitle={false} {...noop} />
        <PinnedSessionRow
          session={{ ...botSession, sessionId: 'work-pinned', title: 'Fix CI Pinned', folderPath: FOLDER, folderName: 'proj' }}
          isActive={false}
          status="idle"
          isUnseen={false}
          {...noop}
        />
      </div>,
    )
    expect(screen.getByText('Fix CI')).toBeInTheDocument()
    expect(screen.getByText('Fix CI Pinned')).toBeInTheDocument()
    expect(screen.queryByText('CI Bot')).toBeNull()
    expect(screen.queryByLabelText('Created by CI Bot')).toBeNull()
  })

  it('suppresses unseen glyph for bot-controlled sessions and restores it after user takeover', () => {
    useChatStore.setState({
      projectSessions: {
        [FOLDER]: {
          ...createDefaultProjectState(),
          unseenCompletedSessions: new Set(['work-1', 'work-pinned']),
        },
      },
    })
    const botSession: SessionHistoryEntry = {
      ...entry('work-1', 'Fix CI'),
      provider: 'claude',
      botSource: { botId: 'b1', name: 'CI Bot' },
      botControl: 'bot',
    }
    const { container, rerender } = render(
      <div>
        <SessionRow session={botSession} folderPath={FOLDER} animateTitle={false} {...noop} />
        <PinnedSessionRow
          session={{ ...botSession, sessionId: 'work-pinned', title: 'Fix CI Pinned', folderPath: FOLDER, folderName: 'proj' }}
          isActive={false}
          status="idle"
          isUnseen
          {...noop}
        />
      </div>,
    )
    expect(container.querySelector('.claude-session-bob-motion')).toBeNull()

    const userSession: SessionHistoryEntry = { ...botSession, botControl: 'user' }
    rerender(
      <div>
        <SessionRow session={userSession} folderPath={FOLDER} animateTitle={false} {...noop} />
        <PinnedSessionRow
          session={{ ...userSession, sessionId: 'work-pinned', title: 'Fix CI Pinned', folderPath: FOLDER, folderName: 'proj' }}
          isActive={false}
          status="idle"
          isUnseen
          {...noop}
        />
      </div>,
    )
    expect(container.querySelectorAll('.claude-session-bob-motion')).toHaveLength(2)
  })

  it('suspends stall warnings for SessionRow and PinnedSessionRow while the session is sleeping', () => {
    const project = createDefaultProjectState()
    const sleeping = createDefaultPerSessionState()
    sleeping.status = 'streaming'
    sleeping.isSleeping = true
    sleeping.lastEventAt = Date.now() - 150_000
    project._sessions['sleep-1'] = sleeping
    useChatStore.setState({ activeProject: FOLDER, projectSessions: { [FOLDER]: project } })

    const item = entry('sleep-1', 'Sleeping task')
    const { container } = render(
      <div>
        <SessionRow session={item} folderPath={FOLDER} animateTitle={false} {...noop} />
        <PinnedSessionRow
          session={{ ...item, folderPath: FOLDER, folderName: 'proj' }}
          isActive={false}
          status="streaming"
          isUnseen={false}
          {...noop}
        />
      </div>,
    )
    expect(container.querySelector('.text-red-500, .text-amber-500')).toBeNull()
  })

  it('says what a remote session waits on before its transcript loads', () => {
    const folder = 'remote:conn-b:/work/app'
    const project = createDefaultProjectState()
    project._sessions.r1 = {
      ...createDefaultPerSessionState(),
      _historyHydrated: false,
      activityPendingCount: 1,
      activityPendingReason: { en: 'Allow Bash?', zh: '允许 Bash？' },
    }
    useChatStore.setState({ projectSessions: { [folder]: project } })
    render(<SessionRow session={entry('r1', 'Remote task')} folderPath={folder} animateTitle={false} {...noop} />)
    expect(screen.getByText('Allow Bash?')).toBeInTheDocument()
  })
})
