/** @vitest-environment jsdom */
import type { ComponentProps } from 'react'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { projectRef } from '@superone/shared/environment'
import { MULTI_HOST_REBALANCE_DELAY_MS } from '@/components/sidebar/session-list-scroll'
import { createDefaultPerSessionState, createDefaultProjectState, useChatStore } from '@/stores/chat'
import type { EnvironmentBucket, HostCheckout } from '@/lib/multi-host/types'
import { MultiHostEnvironmentScroll } from './MultiHostEnvironmentScroll'
import { MultiHostProjectList } from './MultiHostProjectList'

function checkout(partial: Partial<HostCheckout> & Pick<HostCheckout, 'environmentId' | 'projectId' | 'name'>): HostCheckout {
  return {
    ref: projectRef(partial.environmentId, partial.projectId),
    connectionId: partial.connectionId ?? 'local',
    pathKey: partial.pathKey ?? `/p/${partial.projectId}`,
    hostPath: partial.hostPath ?? `/p/${partial.projectId}`,
    repoIdentity: null,
    addedAt: 1,
    lastOpened: 2,
    ...partial,
  }
}

function bucket(partial: Partial<EnvironmentBucket> & Pick<EnvironmentBucket, 'environmentId' | 'connectionId' | 'label'>): EnvironmentBucket {
  return {
    kind: partial.connectionId === 'local' ? 'local' : 'cli-node',
    connection: 'connected',
    projectsStatus: 'ready',
    projectsError: null,
    checkouts: [],
    ...partial,
  }
}

const local = checkout({
  environmentId: 'desktop',
  connectionId: 'local',
  projectId: 'p1',
  name: 'app',
  pathKey: '/src/app',
  hostPath: '/src/app',
})
const remote = checkout({
  environmentId: 'node-1',
  connectionId: 'cli-1',
  projectId: 'p2',
  name: 'remote-app',
  pathKey: 'remote:cli-1:/srv/app',
  hostPath: '/srv/app',
})

const callbacks = {
  onToggleProject: vi.fn(),
  onToggleEnvironment: vi.fn(),
  onSwitchSession: vi.fn(),
  onPinSession: vi.fn(),
  onSettleSession: vi.fn(),
  onRenameSession: vi.fn(),
  onDeleteSession: vi.fn(),
  onEditProject: vi.fn(),
  onRemoveProject: vi.fn(),
  onNewSession: vi.fn(),
  onSettleAllIdleSessions: vi.fn(),
  onRefreshEnvironment: vi.fn(),
  onToggleConnection: vi.fn(),
  onAddProject: vi.fn(),
  connectionBusyId: null,
  refreshingConnectionId: null,
}

function renderList(extra?: Partial<ComponentProps<typeof MultiHostProjectList>>) {
  return render(
    <MultiHostProjectList
      environments={[
        bucket({ environmentId: 'desktop', connectionId: 'local', label: 'This Mac', kind: 'local', checkouts: [local] }),
        bucket({ environmentId: 'node-1', connectionId: 'cli-1', label: 'build', checkouts: [remote] }),
      ]}
      groupBy="environment"
      sort="recent"
      expandedProjectKeys={new Set()}
      collapsedEnvironmentIds={[]}
      folderSessions={{}}
      loadingFolders={{}}
      openingSession={null}
      {...callbacks}
      {...extra}
    />,
  )
}

describe('environment sections', () => {
  beforeEach(() => {
    window.app.listAutomations = vi.fn(async () => [])
    useChatStore.setState({ activeProject: null, projectSessions: {}, agentTitles: {} })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it.each(['environment', 'project'] as const)('opens a failed first send when the offline catalog loses its project (%s)', groupBy => {
    const project = createDefaultProjectState()
    project._sessions.failed = {
      ...createDefaultPerSessionState(),
      messages: [{ id: 'first', role: 'user', providerId: 'local', status: 'complete', createdAt: '',
        content: [{ type: 'text', text: 'Recover this turn' }], metadata: { sendFailure: { error: 'Disconnected' } } }],
    }
    useChatStore.setState({ projectSessions: { [remote.pathKey]: project } })
    renderList({ groupBy, environments: [
      bucket({ environmentId: 'node-1', connectionId: 'cli-1', label: 'build', connection: 'offline' }),
    ] })
    fireEvent.click(screen.getByText('Recover this turn'))
    expect(callbacks.onSwitchSession).toHaveBeenCalledWith(remote.pathKey, 'failed', { revealProject: false })
  })

  it.each(['environment', 'project'] as const)('drops the socket error and keeps refresh with disconnect (%s)', (groupBy) => {
    const projectsError = "Error invoking remote method 'environment:listProjects': Error: not connected"
    renderList({
      groupBy,
      environments: [
        bucket({
          environmentId: 'node-1',
          connectionId: 'cli-1',
          label: 'VensenA',
          projectsStatus: 'error',
          projectsError,
          checkouts: [],
        }),
      ],
    })
    expect(screen.queryByText(/Could not load projects/)).toBeNull()
    expect(screen.queryByText(/listProjects/)).toBeNull()
    expect(screen.queryByText(/not connected/i)).toBeNull()
    if (groupBy === 'environment') {
      expect(document.querySelector('.lucide-cloud-off')?.getAttribute('class')).toContain('text-error')
      expect(screen.queryByRole('button', { name: 'Refresh', hidden: true })).toBeNull()
      expect(screen.getByRole('button', { name: 'Disconnect', hidden: true })).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Add Project', hidden: true })).toBeNull()
    }
  })
  it('lists each device without a painted name bar', () => {
    renderList()

    expect(screen.queryByText('Projects')).toBeNull()
    const header = document.querySelector('[data-environment-id="desktop"] > [data-slot="environment-section-header"]')
    expect(header?.className ?? '').not.toContain('sticky')
    expect(header?.className ?? '').not.toContain('bg-')
    const row = screen.getByText('This Mac').closest('.group')
    expect(row).toBeInstanceOf(HTMLElement)
    expect(row?.className).toContain('hover:bg-sidebar-hover')
    expect(row?.className).toContain('data-[sidebar-hover-open=true]:bg-sidebar-hover')
    expect(row?.className).toContain('h-9')
    expect(row?.className).toContain('px-1.5')
    expect(header).toContainElement(row as HTMLElement)
    const localSection = document.querySelector('[data-environment-id="desktop"]')
    expect(localSection?.querySelector(':scope > .pl-1')?.textContent).toContain('app')
    // List inset matches New Session (mx-2). The hover fill shares that edge; projects indent one step (pl-1).
    const list = localSection?.parentElement
    expect(list?.className.split(/\s+/)).toContain('px-2')
    expect(list?.className.split(/\s+/)).not.toContain('px-1.5')
  })

  it('folds a collapsed environment\'s projects away', () => {
    renderList({ collapsedEnvironmentIds: ['desktop'] })

    expect(screen.queryByText('app')).toBeNull()
    expect(screen.getByText('remote-app')).toBeInTheDocument()
  })

  it('keeps a session that needs input visible when its environment is collapsed', () => {
    const project = createDefaultProjectState()
    project._sessions = {
      ask: {
        ...createDefaultPerSessionState(),
        pendingQuestion: {
          requestId: 'q',
          questions: [{ question: 'Continue?', header: '', options: [], multiSelect: false }],
        },
      },
      run: { ...createDefaultPerSessionState(), status: 'streaming', sessionProvider: 'claude' },
    }
    useChatStore.setState({ projectSessions: { '/src/app': project } })
    renderList({
      collapsedEnvironmentIds: ['desktop'],
      folderSessions: {
        '/src/app': [
          { sessionId: 'ask', title: 'Needs a decision', lastActiveAt: '2026-10-09T00:00:00.000Z', messageCount: 1 },
          { sessionId: 'run', title: 'Still working', lastActiveAt: '2026-10-09T00:00:00.000Z', messageCount: 1 },
        ],
      },
    })

    expect(screen.getByText('app')).toBeInTheDocument()
    expect(screen.getByText('Needs a decision')).toBeInTheDocument()
    expect(screen.queryByText('Still working')).toBeNull()
    expect(screen.getByText('remote-app')).toBeInTheDocument()
  })

  it('shows bell attention count on collapsed environment for pending and non-child unseen sessions', () => {
    const project = createDefaultProjectState()
    project._sessions = {
      ask: {
        ...createDefaultPerSessionState(),
        pendingQuestion: {
          requestId: 'q',
          questions: [{ question: 'Continue?', header: '', options: [], multiSelect: false }],
        },
      },
      run: { ...createDefaultPerSessionState(), status: 'streaming', sessionProvider: 'claude' },
      'child-unseen': { ...createDefaultPerSessionState(), _parentSessionId: 'ask' },
    }
    project.unseenCompletedSessions = new Set(['unread', 'child-unseen'])
    useChatStore.setState({ projectSessions: { '/src/app': project } })
    renderList({
      collapsedEnvironmentIds: ['desktop'],
      folderSessions: {
        '/src/app': [
          { sessionId: 'ask', title: 'Needs a decision', lastActiveAt: '2026-10-09T00:00:00.000Z', messageCount: 1 },
          { sessionId: 'unread', title: 'Unseen session', lastActiveAt: '2026-10-09T00:00:00.000Z', messageCount: 1 },
          { sessionId: 'run', title: 'Still working', lastActiveAt: '2026-10-09T00:00:00.000Z', messageCount: 1 },
        ],
      },
    })

    const desktopHeader = document.querySelector('[data-environment-id="desktop"] > [data-slot="environment-section-header"]')
    const dot = desktopHeader?.querySelector('[data-slot="sidebar-attention-dot"]')
    expect(dot).toBeInTheDocument()
  })

  it('shows a green running dot on a collapsed environment when only running turns exist', () => {
    const project = createDefaultProjectState()
    project._sessions = {
      run: { ...createDefaultPerSessionState(), status: 'streaming', sessionProvider: 'claude' },
    }
    useChatStore.setState({ projectSessions: { '/src/app': project } })
    renderList({
      collapsedEnvironmentIds: ['desktop'],
      folderSessions: {
        '/src/app': [
          { sessionId: 'run', title: 'Still working', lastActiveAt: '2026-10-09T00:00:00.000Z', messageCount: 1 },
        ],
      },
    })

    const desktopHeader = document.querySelector('[data-environment-id="desktop"] > [data-slot="environment-section-header"]')
    expect(desktopHeader?.querySelector('[data-slot="sidebar-running-dot"]')).toBeInTheDocument()
    expect(desktopHeader?.querySelector('[data-slot="sidebar-attention-dot"]')).toBeNull()
    expect(screen.queryByText('app')).toBeNull()
    expect(screen.queryByText('Still working')).toBeNull()
  })

  it('gives a long device the leftover pane and grows its sessions', () => {
    const sessions = Array.from({ length: 20 }, (_, index) => ({
      sessionId: `s${index}`,
      title: `Session ${index}`,
      lastActiveAt: '2026-10-09T00:00:00.000Z',
      messageCount: 1,
    }))
    renderList({
      paneHeight: 640,
      sectionSizes: new Map([
        ['desktop', { fixedPx: 36, sessions: [{ key: local.pathKey, contentPx: 640 }] }],
        ['node-1', { fixedPx: 36, sessions: [] }],
      ]),
      expandedProjectKeys: new Set([local.pathKey]),
      folderSessions: { [local.pathKey]: sessions },
    })

    const localList = document.querySelector<HTMLElement>('[data-environment-id="desktop"] [data-environment-project-list]')
    const sessionList = document.querySelector<HTMLElement>('[data-active-session-list]')
    expect(localList).toHaveClass('max-h-64')
    expect(localList?.style.maxHeight).toBe(`${640 - 36 * 2 - 36}px`)
    expect(sessionList).toHaveClass('max-h-64')
    expect(sessionList?.style.maxHeight).toBe(`${640 - 36 * 2 - 36 - 36}px`)
  })

  it('stays on the shared cap until device contents are measured', () => {
    const projects = (environmentId: string, count: number) => Array.from({ length: count }, (_, index) => checkout({
      environmentId,
      connectionId: environmentId === 'desktop' ? 'local' : 'cli-1',
      projectId: `${environmentId}-${index}`,
      name: `${environmentId}-${index}`,
      pathKey: `/${environmentId}/${index}`,
      hostPath: `/${environmentId}/${index}`,
    }))
    renderList({
      paneHeight: 900,
      environments: [
        bucket({ environmentId: 'desktop', connectionId: 'local', label: 'This Mac', kind: 'local', checkouts: projects('desktop', 14) }),
        bucket({ environmentId: 'node-1', connectionId: 'cli-1', label: 'build', checkouts: projects('node-1', 10) }),
      ],
    })

    for (const id of ['desktop', 'node-1']) {
      const list = document.querySelector<HTMLElement>(`[data-environment-id="${id}"] [data-environment-project-list]`)
      expect(list).toHaveClass('max-h-64')
      expect(list?.style.maxHeight ?? '').toBe('')
    }
  })

  it('hides an offline environment\'s projects', () => {
    localStorage.clear()
    renderList({
      environments: [
        bucket({
          environmentId: 'node-1',
          connectionId: 'cli-1',
          label: 'build',
          connection: 'offline',
          projectsStatus: 'idle',
          checkouts: [remote],
        }),
      ],
    })

    expect(screen.queryByText('remote-app')).toBeNull()
    expect(screen.queryByRole('button', { name: /Offline/ })).toBeNull()
  })

  it('leaves offline hosts out of the pane so the open device can use it', () => {
    localStorage.clear()
    const projects = Array.from({ length: 14 }, (_, index) => checkout({
      environmentId: 'desktop',
      connectionId: 'local',
      projectId: `desktop-${index}`,
      name: `desktop-${index}`,
      pathKey: `/desktop/${index}`,
      hostPath: `/desktop/${index}`,
    }))
    renderList({
      paneHeight: 640,
      sectionSizes: new Map([['desktop', { fixedPx: 14 * 36, sessions: [] }]]),
      environments: [
        bucket({ environmentId: 'desktop', connectionId: 'local', label: 'This Mac', kind: 'local', checkouts: projects }),
        ...['alpha', 'beta', 'gamma', 'delta'].map((label) => bucket({
          environmentId: label,
          connectionId: label,
          label,
          connection: 'offline',
          projectsStatus: 'idle',
        })),
      ],
    })

    expect(screen.queryByText('alpha')).toBeNull()
    const list = document.querySelector<HTMLElement>('[data-environment-id="desktop"] [data-environment-project-list]')
    expect(list?.style.maxHeight).toBe(`${640 - 36}px`)
  })

  it('anchors the offline group under the host scroll', () => {
    localStorage.clear()
    const { container } = render(
      <MultiHostEnvironmentScroll
        environments={[
          bucket({ environmentId: 'desktop', connectionId: 'local', label: 'This Mac', kind: 'local', checkouts: [local] }),
          bucket({ environmentId: 'alpha', connectionId: 'alpha', label: 'alpha', connection: 'offline', projectsStatus: 'idle' }),
          bucket({ environmentId: 'beta', connectionId: 'beta', label: 'beta', connection: 'offline', projectsStatus: 'idle' }),
        ]}
        groupBy="environment"
        sort="recent"
        expandedProjectKeys={new Set()}
        collapsedEnvironmentIds={[]}
        folderSessions={{}}
        loadingFolders={{}}
        openingSession={null}
        {...callbacks}
      />,
    )

    const viewport = container.querySelector('[data-slot="scroll-area-viewport"]')
    const group = container.querySelector('[data-offline-environment-group]')
    expect(group).not.toBeNull()
    expect(group).toHaveClass('shrink-0')
    expect(group).not.toHaveClass('max-h-[50%]')
    expect(viewport?.contains(group)).toBe(false)
    expect(viewport!.compareDocumentPosition(group!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    const heading = screen.getByRole('button', { name: /Offline/ })
    expect(heading).toHaveAttribute('aria-expanded', 'false')
    expect(heading.querySelector('[data-slot="section-count"]')).toHaveTextContent('2')
    fireEvent.click(heading)
    expect(group?.querySelector('[data-offline-environment-list]')).toHaveClass('max-h-64')
    expect(screen.getByText('alpha')).toBeTruthy()
    expect(screen.getByText('beta')).toBeTruthy()
    expect(viewport?.contains(screen.getByText('alpha'))).toBe(false)
  })

  it('freezes a collapsing environment maxHeight while SidebarCollapse folds out', () => {
    const projects = Array.from({ length: 14 }, (_, index) => checkout({
      environmentId: 'desktop',
      connectionId: 'local',
      projectId: `desktop-${index}`,
      name: `desktop-${index}`,
      pathKey: `/desktop/${index}`,
      hostPath: `/desktop/${index}`,
    }))
    const baseProps = {
      paneHeight: 640,
      sectionSizes: new Map([
        ['desktop', { fixedPx: 14 * 36, sessions: [] }],
        ['node-1', { fixedPx: 36, sessions: [] }],
      ]),
      environments: [
        bucket({ environmentId: 'desktop', connectionId: 'local', label: 'This Mac', kind: 'local', checkouts: projects }),
        bucket({ environmentId: 'node-1', connectionId: 'cli-1', label: 'build', checkouts: [remote] }),
      ],
      groupBy: 'environment' as const,
      sort: 'recent' as const,
      expandedProjectKeys: new Set<string>(),
      folderSessions: {},
      loadingFolders: {},
      openingSession: null,
      ...callbacks,
    }
    const { rerender } = render(<MultiHostProjectList {...baseProps} collapsedEnvironmentIds={[]} />)

    const list = document.querySelector<HTMLElement>('[data-environment-id="desktop"] [data-environment-project-list]')!
    expect(list.style.maxHeight).toBe(`${640 - 36 * 2 - 36}px`)

    rerender(<MultiHostProjectList {...baseProps} collapsedEnvironmentIds={['desktop']} />)

    expect(list.style.maxHeight).toBe(`${640 - 36 * 2 - 36}px`)
  })

  interface TwoHostPane {
    rerender: (collapsedEnvironmentIds: string[], expandedProjectKeys?: string[]) => void
    /** Changes a host's measured content and lets the resize observers report it. */
    resizeContent: (environmentId: string, contentPx: number) => void
  }

  /** Two open hosts in a 640px pane: desktop wants 14 rows, node-1 wants 10, so each gets 284px. */
  function withTwoHostPane(run: (pane: TwoHostPane) => void) {
    vi.useFakeTimers()
    const OriginalResizeObserver = globalThis.ResizeObserver
    const resizeCallbacks: ResizeObserverCallback[] = []
    globalThis.ResizeObserver = class {
      constructor(callback: ResizeObserverCallback) {
        resizeCallbacks.push(callback)
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver
    const contentPx = new Map([['desktop', 14 * 36], ['node-1', 10 * 36]])

    try {
      const desktopProjects = Array.from({ length: 14 }, (_, index) => checkout({
        environmentId: 'desktop',
        connectionId: 'local',
        projectId: `desktop-${index}`,
        name: `desktop-${index}`,
        pathKey: `/desktop/${index}`,
        hostPath: `/desktop/${index}`,
      }))
      const nodeProjects = Array.from({ length: 10 }, (_, index) => checkout({
        environmentId: 'node-1',
        connectionId: 'cli-1',
        projectId: `node-${index}`,
        name: `node-${index}`,
        pathKey: `remote:cli-1:/node/${index}`,
        hostPath: `/node/${index}`,
      }))
      const mockRect = (height: number): DOMRect => ({
        x: 0, y: 0, width: 240, height, top: 0, right: 240, bottom: height, left: 0,
        toJSON: () => ({}),
      })
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        if (this.getAttribute('data-slot') === 'scroll-area-viewport') {
          if (this.parentElement?.hasAttribute('data-environment-project-list')) return mockRect(256)
          return mockRect(640)
        }
        const envList = this.parentElement?.parentElement
        if (envList?.hasAttribute('data-environment-project-list')) {
          const envId = envList.closest('[data-environment-id]')?.getAttribute('data-environment-id')
          return mockRect(contentPx.get(envId ?? '') ?? 0)
        }
        return mockRect(0)
      })

      const baseProps = {
        environments: [
          bucket({ environmentId: 'desktop', connectionId: 'local', label: 'This Mac', kind: 'local', checkouts: desktopProjects }),
          bucket({ environmentId: 'node-1', connectionId: 'cli-1', label: 'build', checkouts: nodeProjects }),
        ],
        groupBy: 'environment' as const,
        sort: 'recent' as const,
        expandedProjectKeys: new Set<string>(),
        folderSessions: {},
        loadingFolders: {},
        openingSession: null,
        ...callbacks,
      }

      const { rerender } = render(<MultiHostEnvironmentScroll {...baseProps} collapsedEnvironmentIds={[]} />)
      run({
        rerender: (collapsedEnvironmentIds, expandedProjectKeys = []) => {
          rerender(
            <MultiHostEnvironmentScroll
              {...baseProps}
              collapsedEnvironmentIds={collapsedEnvironmentIds}
              expandedProjectKeys={new Set(expandedProjectKeys)}
            />,
          )
        },
        resizeContent: (environmentId, px) => {
          contentPx.set(environmentId, px)
          act(() => {
            for (const callback of resizeCallbacks) callback([], {} as ResizeObserver)
          })
        },
      })
    } finally {
      globalThis.ResizeObserver = OriginalResizeObserver
    }
  }

  const environmentList = (environmentId: string) => document.querySelector<HTMLElement>(
    `[data-environment-id="${environmentId}"] [data-environment-project-list]`,
  )!

  it('holds the lists above a toggled host through the double-click window and rebalances them after', () => {
    withTwoHostPane(({ rerender }) => {
      const desktopList = environmentList('desktop')
      expect(desktopList.style.maxHeight).toBe('284px')

      rerender(['node-1'])
      expect(desktopList.style.maxHeight).toBe('284px')

      act(() => {
        vi.advanceTimersByTime(MULTI_HOST_REBALANCE_DELAY_MS - 50)
      })
      expect(desktopList.style.maxHeight).toBe('284px')

      act(() => {
        vi.advanceTimersByTime(50)
      })
      expect(desktopList.style.maxHeight).toBe(`${640 - 36 * 2}px`)
    })
  })

  it('gives the lists below a toggled host their new height with the fold', () => {
    withTwoHostPane(({ rerender }) => {
      const nodeList = environmentList('node-1')
      expect(nodeList.style.maxHeight).toBe('284px')

      rerender(['desktop'])
      expect(nodeList.style.maxHeight).toBe(`${640 - 36 * 2}px`)

      act(() => {
        vi.advanceTimersByTime(MULTI_HOST_REBALANCE_DELAY_MS)
      })
      expect(nodeList.style.maxHeight).toBe(`${640 - 36 * 2}px`)
    })
  })

  it('lets the lists below a toggled project follow its content while the ones above hold', () => {
    withTwoHostPane(({ rerender, resizeContent }) => {
      const desktopList = environmentList('desktop')
      const nodeList = environmentList('node-1')

      rerender([], ['remote:cli-1:/node/0'])
      // Desktop shrinking would hand node-1 room, but desktop sits above the clicked row.
      resizeContent('desktop', 100)
      expect(desktopList.style.maxHeight).toBe('284px')
      expect(nodeList.style.maxHeight).toBe(`${640 - 36 * 2 - 100}px`)

      act(() => {
        vi.advanceTimersByTime(MULTI_HOST_REBALANCE_DELAY_MS)
      })
      expect(desktopList.style.maxHeight).not.toBe('284px')
      expect(nodeList.style.maxHeight).toBe(`${640 - 36 * 2 - 100}px`)
    })
  })

  it('offers Settle All Idle Sessions on a repo group menu with only online checkouts', () => {
    callbacks.onSettleAllIdleSessions.mockClear()
    const repo = 'git:https://github.com/acme/repo.git'
    renderList({
      groupBy: 'project',
      environments: [
        bucket({
          environmentId: 'desktop',
          connectionId: 'local',
          label: 'This Mac',
          kind: 'local',
          checkouts: [checkout({ environmentId: 'desktop', connectionId: 'local', projectId: 'p1', name: 'repo', pathKey: '/src/repo', hostPath: '/src/repo', repoIdentity: repo })],
        }),
        bucket({
          environmentId: 'node-1',
          connectionId: 'cli-1',
          label: 'build',
          connection: 'offline',
          checkouts: [checkout({ environmentId: 'node-1', connectionId: 'cli-1', projectId: 'p2', name: 'repo', pathKey: 'remote:cli-1:/srv/repo', hostPath: '/srv/repo', repoIdentity: repo })],
        }),
      ],
    })
    fireEvent.contextMenu(screen.getByText('repo'))
    fireEvent.click(screen.getByText('Settle All Idle Sessions'))
    expect(callbacks.onSettleAllIdleSessions).toHaveBeenCalledWith(['/src/repo'])
  })
})
