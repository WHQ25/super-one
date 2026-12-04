// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { GlobalSearchDialogView } from './GlobalSearchDialog'
import type { GlobalSearchResults } from '@/lib/global-search/use-global-search'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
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
      folderPath: '/work/app',
      folderName: 'app',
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
      projectPath: '/work/app',
      projectName: 'app',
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

describe('GlobalSearchDialogView', () => {
  it('supports keyboard navigation, Enter activation, Tab scope switching, and gates Bots tab', () => {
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
        projects={[{ pathKey: '/work/app', hostPath: '/work/app', name: 'app', connectionId: 'local', environmentLabel: 'This Mac' }]}
        currentProject={null}
        results={baseResults}
        onActivate={onActivate}
      />,
    )

    expect(screen.queryByRole('tab', { name: 'globalSearch.scopes.bots' })).toBeNull()
    expect(screen.queryByText('CI Watcher')).toBeNull()

    const input = screen.getByRole('textbox')
    fireEvent.keyDown(input, { key: 'ArrowDown' })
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
        environments={[
          { connectionId: 'local', label: 'This Mac', kind: 'local', connected: true },
          { connectionId: 'node-1', label: 'build-box', kind: 'cli-node', connected: true },
        ]}
        projects={[{ pathKey: '/work/app', hostPath: '/work/app', name: 'app', connectionId: 'local', environmentLabel: 'This Mac' }]}
        currentProject={null}
        results={baseResults}
        onActivate={onActivate}
      />,
    )

    expect(screen.getByRole('tab', { name: 'globalSearch.scopes.bots' })).toBeInTheDocument()
    expect(screen.getByText('CI Watcher')).toBeInTheDocument()
    expect(screen.getByTestId('global-search-env-filter')).toBeInTheDocument()
    expect(screen.getByTestId('global-search-project-filter')).toBeInTheDocument()
  })
})
