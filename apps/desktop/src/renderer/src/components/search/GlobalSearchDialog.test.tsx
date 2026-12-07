// @vitest-environment jsdom
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { GlobalSearchDialogView } from './GlobalSearchDialog'
import type {
  EnvironmentFilterValue,
  GlobalSearchEnvironmentOption,
  GlobalSearchProjectOption,
  GlobalSearchScope,
  ProjectFilterValue,
} from '@/lib/global-search/types'
import type { GlobalSearchResults } from '@/lib/global-search/use-global-search'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) => (
      key === 'globalSearch.filters.selectedCount' && params?.count !== undefined
        ? `${params.count} selected`
        : key
    ),
    i18n: { language: 'en' },
  }),
}))

const baseResults: GlobalSearchResults = {
  settings: [
    {
      kind: 'setting',
      key: 'setting:theme',
      tab: 'appearance',
      sectionId: 'theme',
      title: 'Theme',
      parentLabel: 'Appearance',
      iconKey: 'appearance',
    },
  ],
  sessionTitles: [
    {
      kind: 'session-title',
      key: 'st-1',
      sessionId: 'sid-1',
      title: 'Fix search keyboard navigation',
      folderPath: '/work/super-one',
      folderName: 'super-one',
      connectionId: 'local',
      environmentLabel: 'This Mac',
      provider: 'claude',
      lastActiveAt: '2026-12-04T00:00:00.000Z',
    },
  ],
  sessionContents: [],
  files: [
    {
      kind: 'file',
      key: 'f-1',
      path: 'src/search.ts',
      name: 'search.ts',
      parentDir: 'src',
      isDirectory: false,
      matchIndices: [0, 1, 2, 3, 4, 5],
      projectPath: '/work/super-one',
      projectName: 'super-one',
      connectionId: 'local',
      environmentLabel: 'This Mac',
    },
  ],
  bots: [
    {
      kind: 'bot',
      key: 'b-1',
      botId: 'bot-1',
      name: 'CI Watcher',
      description: 'Monitors tests',
    },
  ],
  botMessages: [],
  loadingSessions: false,
  loadingSessionContent: false,
  loadingFiles: false,
  loadingBotMessages: false,
}

const multiEnvironments: GlobalSearchEnvironmentOption[] = [
  { connectionId: 'local', label: 'This Mac', kind: 'local', connected: true },
  { connectionId: 'env1', label: 'env1', kind: 'cli-node', connected: true },
  { connectionId: 'env2', label: 'env2', kind: 'remote-desktop', connected: true },
]

const multiProjects: GlobalSearchProjectOption[] = [
  {
    pathKey: '/work/super-one',
    hostPath: '/work/super-one',
    name: 'super-one',
    connectionId: 'local',
    environmentLabel: 'This Mac',
  },
  {
    pathKey: '/work/super-one-test',
    hostPath: '/work/super-one-test',
    name: 'super-one-test',
    connectionId: 'local',
    environmentLabel: 'This Mac',
  },
  {
    pathKey: 'remote:env1:/srv/api-gateway',
    hostPath: '/srv/api-gateway',
    name: 'api-gateway',
    connectionId: 'env1',
    environmentLabel: 'env1',
  },
]

function StatefulDialog({
  initialQuery = '',
  onOpenChange = vi.fn(),
}: {
  initialQuery?: string
  onOpenChange?: (open: boolean) => void
}) {
  const [query, setQuery] = useState(initialQuery)
  const [scope, setScope] = useState<GlobalSearchScope>('all')
  const [environmentId, setEnvironmentId] = useState<EnvironmentFilterValue>('all')
  const [projectPath, setProjectPath] = useState<ProjectFilterValue>('default')

  return (
    <GlobalSearchDialogView
      open
      onOpenChange={onOpenChange}
      query={query}
      onQueryChange={setQuery}
      scope={scope}
      onScopeChange={setScope}
      environmentId={environmentId}
      onEnvironmentChange={setEnvironmentId}
      projectPath={projectPath}
      onProjectChange={setProjectPath}
      botsEnabled
      environments={multiEnvironments}
      projects={multiProjects}
      currentProject={multiProjects[0]!}
      results={baseResults}
      onActivate={vi.fn()}
    />
  )
}

describe('GlobalSearchDialogView', () => {
  it('supports keyboard navigation, Enter activation, Tab scope switching, result count in tab bar, and gates Bots tab', () => {
    const onActivate = vi.fn()
    const onScopeChange = vi.fn()

    const { rerender } = render(
      <GlobalSearchDialogView
        open
        onOpenChange={vi.fn()}
        query="search"
        onQueryChange={vi.fn()}
        scope="all"
        onScopeChange={onScopeChange}
        environmentId="all"
        onEnvironmentChange={vi.fn()}
        projectPath="default"
        onProjectChange={vi.fn()}
        botsEnabled={false}
        environments={[{ connectionId: 'local', label: 'This Mac', kind: 'local', connected: true }]}
        projects={[multiProjects[0]!]}
        currentProject={null}
        results={baseResults}
        onActivate={onActivate}
      />,
    )

    expect(screen.queryByRole('tab', { name: 'globalSearch.scopes.bots' })).toBeNull()
    expect(screen.queryByText('CI Watcher')).toBeNull()
    expect(screen.getByTestId('global-search-result-count')).toHaveTextContent('1 / 3')

    const input = screen.getByRole('textbox')
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    expect(screen.getByTestId('global-search-result-count')).toHaveTextContent('2 / 3')
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onActivate).toHaveBeenCalledWith(baseResults.files[0])

    fireEvent.keyDown(input, { key: 'Tab' })
    expect(onScopeChange).toHaveBeenCalledWith('sessions')

    rerender(
      <GlobalSearchDialogView
        open
        onOpenChange={vi.fn()}
        query="search"
        onQueryChange={vi.fn()}
        scope="all"
        onScopeChange={onScopeChange}
        environmentId="all"
        onEnvironmentChange={vi.fn()}
        projectPath="default"
        onProjectChange={vi.fn()}
        botsEnabled
        environments={multiEnvironments}
        projects={multiProjects}
        currentProject={null}
        results={baseResults}
        onActivate={onActivate}
      />,
    )

    expect(screen.getByRole('tab', { name: 'globalSearch.scopes.bots' })).toBeInTheDocument()
    expect(screen.getByText('CI Watcher')).toBeInTheDocument()
    expect(screen.getByTestId('global-search-filter-trigger')).toBeInTheDocument()
    expect(screen.getByTestId('global-search-result-count')).toHaveTextContent('2 / 4')
  })

  it('shows Linux help guide on empty query, defaults filter popover to Selected group, and switches 3 groups with Tab', () => {
    const onOpenChange = vi.fn()
    render(<StatefulDialog onOpenChange={onOpenChange} />)
    const input = screen.getByRole('textbox') as HTMLInputElement

    expect(screen.getByTestId('global-search-help')).toBeInTheDocument()
    expect(screen.getByTestId('global-search-help')).toHaveTextContent('Usage: <query> [options]')
    expect(screen.getByTestId('global-search-help')).toHaveTextContent('-e, --env')
    expect(screen.getByTestId('global-search-help')).toHaveTextContent('-p, --project')
    expect(screen.queryByTestId('global-search-result-count')).toBeNull()
    expect(screen.getByTestId('global-search-footer')).toHaveAttribute('data-mode', 'search')
    expect(screen.getByTestId('global-search-footer')).not.toHaveTextContent('globalSearch.hints.open')
    expect(screen.getByTestId('global-search-footer')).toHaveTextContent('globalSearch.hints.enterFilter')

    fireEvent.change(input, { target: { value: '-e ', selectionStart: 3 } })
    expect(screen.getByTestId('global-search-completion')).toBeInTheDocument()
    expect(screen.queryByTestId('global-search-help')).toBeNull()
    expect(screen.getByTestId('global-search-footer')).toHaveAttribute('data-mode', 'completion')
    fireEvent.keyDown(input, { key: 'Tab' })
    expect(input.value).toBe('')
    expect(screen.queryByTestId('global-search-completion')).toBeNull()
    expect(screen.getByTestId('global-search-filter-trigger')).toHaveTextContent('1')

    fireEvent.change(input, { target: { value: '-e env2 ', selectionStart: 8 } })
    expect(input.value).toBe('')
    expect(screen.getByTestId('global-search-filter-trigger')).toHaveTextContent('2')

    fireEvent.change(input, { target: { value: 'auth', selectionStart: 4 } })
    expect(screen.queryByTestId('global-search-help')).toBeNull()
    expect(screen.getByTestId('global-search-result-count')).toHaveTextContent('1 / 4')

    input.setSelectionRange(4, 4)
    fireEvent.keyDown(input, { key: 'ArrowRight' })

    expect(screen.getByTestId('global-search-filter-popover')).toHaveAttribute('data-group', 'selected')
    expect(screen.getByTestId('global-search-footer')).toHaveAttribute('data-mode', 'filter')
    expect(screen.getByTestId('global-search-footer')).toHaveTextContent('globalSearch.hints.switchFilterGroup')
    expect(screen.getByTestId('global-search-footer')).toHaveTextContent('globalSearch.hints.removeFilter')

    let options = screen.getAllByTestId('global-search-filter-option')
    expect(options.map((o) => o.textContent)).toEqual(['env1', 'env2'])
    expect(options[0]).toHaveAttribute('data-active', 'true')

    fireEvent.keyDown(input, { key: 'Backspace' })
    expect(input.value).toBe('auth')
    expect(screen.getByTestId('global-search-filter-trigger')).toHaveTextContent('1')
    options = screen.getAllByTestId('global-search-filter-option')
    expect(options.map((o) => o.textContent)).toEqual(['env2'])

    fireEvent.keyDown(input, { key: 'ArrowRight' })
    expect(screen.getByTestId('global-search-filter-popover')).toHaveAttribute('data-group', 'environments')
    options = screen.getAllByTestId('global-search-filter-option')
    expect(options.map((o) => o.textContent)).toEqual(['This Mac', 'env1', 'env2'])

    fireEvent.keyDown(input, { key: 'Enter' })
    expect(screen.getByTestId('global-search-filter-trigger')).toHaveTextContent('2')

    fireEvent.keyDown(input, { key: 'ArrowRight' })
    expect(screen.getByTestId('global-search-filter-popover')).toHaveAttribute('data-group', 'projects')
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(screen.getByTestId('global-search-filter-trigger')).toHaveTextContent('3')
    expect(screen.getByTestId('global-search-footer')).toHaveTextContent('globalSearch.filters.clear')

    fireEvent.keyDown(input, { key: 'Backspace', metaKey: true })
    expect(screen.getByTestId('global-search-filter-trigger')).toHaveTextContent('2')

    fireEvent.keyDown(input, { key: 'ArrowRight' })
    expect(screen.getByTestId('global-search-filter-popover')).toHaveAttribute('data-group', 'selected')
    expect(screen.getByTestId('global-search-footer')).toHaveTextContent('globalSearch.filters.clearAll')

    fireEvent.keyDown(input, { key: 'ArrowRight' })
    expect(screen.getByTestId('global-search-filter-popover')).toHaveAttribute('data-group', 'environments')
    fireEvent.keyDown(input, { key: 'ArrowLeft' })
    expect(screen.getByTestId('global-search-filter-popover')).toHaveAttribute('data-group', 'selected')

    fireEvent.keyDown(input, { key: 'Backspace', metaKey: true })
    expect(input.value).toBe('auth')
    expect(screen.getByTestId('global-search-filter-trigger')).not.toHaveTextContent('2')
    expect(screen.getByTestId('global-search-filter-empty')).toBeInTheDocument()

    fireEvent.keyDown(input, { key: 'ArrowLeft' })
    expect(screen.queryByTestId('global-search-filter-popover')).toBeNull()
    expect(screen.getByTestId('global-search-footer')).toHaveAttribute('data-mode', 'search')
    expect(onOpenChange).not.toHaveBeenCalledWith(false)
  })

  it('highlights all matched whitespace-separated terms and repeated occurrences in message snippets', () => {
    const contentResults: GlobalSearchResults = {
      ...baseResults,
      settings: [],
      sessionTitles: [],
      files: [],
      bots: [],
      sessionContents: [
        {
          kind: 'session-content',
          key: 'sc-1',
          sessionId: 'sid-1',
          title: '实现全局搜索',
          folderPath: '/work/super-one',
          folderName: 'super-one',
          connectionId: 'local',
          environmentLabel: 'This Mac',
          provider: 'claude',
          messageId: 'm-1',
          role: 'assistant',
          snippet: '实现跳转后平滑滚动与临时高亮，并再次实现高亮校验',
          createdAt: '2026-12-04T00:00:00.000Z',
        },
      ],
    }

    render(
      <GlobalSearchDialogView
        open
        onOpenChange={vi.fn()}
        query="实现 高亮"
        onQueryChange={vi.fn()}
        scope="all"
        onScopeChange={vi.fn()}
        environmentId="all"
        onEnvironmentChange={vi.fn()}
        projectPath="default"
        onProjectChange={vi.fn()}
        botsEnabled={false}
        environments={multiEnvironments}
        projects={multiProjects}
        currentProject={multiProjects[0]!}
        results={contentResults}
        onActivate={vi.fn()}
      />,
    )

    const highlightedNodes = Array.from(document.body.querySelectorAll('span.font-semibold.text-primary'))
    expect(highlightedNodes.map((node) => node.textContent)).toEqual(['实现', '高亮', '实现高亮'])
  })

  it('highlights exact spaced query phrases continuously alongside individual occurrences', () => {
    const contentResults: GlobalSearchResults = {
      ...baseResults,
      settings: [],
      sessionTitles: [],
      files: [],
      bots: [],
      sessionContents: [
        {
          kind: 'session-content',
          key: 'sc-phrase',
          sessionId: 'sid-1',
          title: 'Git workflow',
          folderPath: '/work/super-one',
          folderName: 'super-one',
          connectionId: 'local',
          environmentLabel: 'This Mac',
          provider: 'claude',
          messageId: 'm-phrase',
          role: 'assistant',
          snippet: 'Run git push safely after git check',
          createdAt: '2026-12-04T00:00:00.000Z',
        },
      ],
    }

    render(
      <GlobalSearchDialogView
        open
        onOpenChange={vi.fn()}
        query="git push"
        onQueryChange={vi.fn()}
        scope="all"
        onScopeChange={vi.fn()}
        environmentId="all"
        onEnvironmentChange={vi.fn()}
        projectPath="default"
        onProjectChange={vi.fn()}
        botsEnabled={false}
        environments={multiEnvironments}
        projects={multiProjects}
        currentProject={multiProjects[0]!}
        results={contentResults}
        onActivate={vi.fn()}
      />,
    )

    const highlightedNodes = Array.from(document.body.querySelectorAll('span.font-semibold.text-primary'))
    expect(highlightedNodes.map((node) => node.textContent)).toEqual(['git push', 'git'])
  })

  it('shows session tags after project and environment, hit tags first with only the hit highlighted', () => {
    const tagResults: GlobalSearchResults = {
      ...baseResults,
      settings: [],
      files: [],
      bots: [],
      sessionTitles: [
        {
          ...baseResults.sessionTitles[0]!,
          title: 'Fix loopback reconnect',
          tags: ['bugfix', 'tunnel', 'remote-node', 'networking', 'pr-296'],
        },
      ],
    }

    const view = (query: string) => (
      <GlobalSearchDialogView
        open
        onOpenChange={vi.fn()}
        query={query}
        onQueryChange={vi.fn()}
        scope="all"
        onScopeChange={vi.fn()}
        environmentId="all"
        onEnvironmentChange={vi.fn()}
        projectPath="default"
        onProjectChange={vi.fn()}
        botsEnabled={false}
        environments={multiEnvironments}
        projects={multiProjects}
        currentProject={multiProjects[0]!}
        results={tagResults}
        onActivate={vi.fn()}
      />
    )
    const { rerender } = render(view('-e local remote'))

    const meta = document.body.querySelector('[data-global-search-session-project]')?.parentElement
    expect(Array.from(meta?.children ?? []).map((node) => node.getAttribute('data-global-search-session-project') !== null
      ? 'project'
      : node.getAttribute('data-global-search-session-environment') !== null ? 'environment' : 'tags')).toEqual(['project', 'environment', 'tags'])
    const chips = document.body.querySelector('[data-global-search-session-tags]')
    const labels = Array.from(chips?.children ?? []).map((node) => node.textContent)
    expect(labels).toEqual(['remote-node', 'bugfix', 'tunnel', '+2'])
    expect(Array.from(chips?.querySelectorAll('.font-semibold') ?? []).map((node) => node.textContent)).toEqual(['remote'])
    expect(chips?.querySelector('.bg-primary\\/12')).toBeNull()
    expect(chips?.lastElementChild).toHaveAttribute('title', 'networking, pr-296')

    rerender(view('remote-node'))
    const whole = document.body.querySelector('[data-global-search-session-tags]')?.firstElementChild
    expect(whole?.textContent).toBe('remote-node')
    expect(whole?.className).toContain('bg-primary/12')
  })
})
