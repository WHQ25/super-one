import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { GlobalSearchDialogView, type GlobalSearchDialogViewProps } from './GlobalSearchDialog'
import type {
  EnvironmentFilterValue,
  GlobalSearchEnvironmentOption,
  GlobalSearchProjectOption,
  GlobalSearchScope,
  ProjectFilterValue,
} from '@/lib/global-search/types'
import type { GlobalSearchResults } from '@/lib/global-search/use-global-search'

const sampleEnvironments: GlobalSearchEnvironmentOption[] = [
  { connectionId: 'local', label: 'This Mac', kind: 'local', connected: true },
  { connectionId: 'node-prod', label: 'build-box', kind: 'cli-node', connected: true },
  { connectionId: 'node-offline', label: 'lab-mini', kind: 'remote-desktop', connected: false },
]

const sampleProjects: GlobalSearchProjectOption[] = [
  {
    pathKey: '/work/super-one',
    hostPath: '/work/super-one',
    name: 'super-one',
    connectionId: 'local',
    environmentLabel: 'This Mac',
  },
  {
    pathKey: 'remote:node-prod:/srv/api-gateway',
    hostPath: '/srv/api-gateway',
    name: 'api-gateway',
    connectionId: 'node-prod',
    environmentLabel: 'build-box',
    projectId: 'p-remote-1',
  },
]

const emptyResults: GlobalSearchResults = {
  settings: [],
  sessionTitles: [],
  sessionContents: [],
  files: [],
  bots: [],
  botMessages: [],
  loadingSessions: false,
  loadingSessionContent: false,
  loadingFiles: false,
  loadingBotMessages: false,
}

const mixedResults: GlobalSearchResults = {
  settings: [
    {
      kind: 'setting',
      key: 'setting:section-theme',
      tab: 'appearance',
      sectionId: 'theme',
      title: 'Theme',
      parentLabel: 'Appearance',
      iconKey: 'appearance',
    },
    {
      kind: 'setting',
      key: 'setting:section-experimental',
      tab: 'app-settings',
      sectionId: 'experimental',
      title: 'Experimental',
      parentLabel: 'General',
      iconKey: 'general',
    },
  ],
  sessionTitles: [
    {
      kind: 'session-title',
      key: 'st-1',
      sessionId: 'sid-1',
      title: 'Implement global search palette and unify sidebar header',
      folderPath: '/work/super-one',
      folderName: 'super-one',
      connectionId: 'local',
      environmentLabel: 'This Mac',
      provider: 'claude',
      lastActiveAt: new Date(Date.now() - 8 * 60_000).toISOString(),
    },
    {
      kind: 'session-title',
      key: 'st-2',
      sessionId: 'sid-2',
      title: 'Debug remote search RPC latency on build-box',
      folderPath: 'remote:node-prod:/srv/api-gateway',
      folderName: 'api-gateway',
      connectionId: 'node-prod',
      environmentLabel: 'build-box',
      provider: 'codex',
      lastActiveAt: new Date(Date.now() - 95 * 60_000).toISOString(),
    },
  ],
  sessionContents: [
    {
      kind: 'session-content',
      key: 'sc-1',
      sessionId: 'sid-1',
      title: 'Implement global search palette and unify sidebar header',
      folderPath: '/work/super-one',
      folderName: 'super-one',
      connectionId: 'local',
      environmentLabel: 'This Mac',
      provider: 'claude',
      messageId: 'msg-1',
      role: 'assistant',
      snippet: '…wired Cmd+K global search across sessions, files, settings, and bots…',
      createdAt: new Date(Date.now() - 12 * 60_000).toISOString(),
    },
  ],
  files: [
    {
      kind: 'file',
      key: 'f-1',
      path: 'apps/desktop/src/renderer/src/components/search',
      name: 'search',
      parentDir: 'apps/desktop/src/renderer/src/components',
      isDirectory: true,
      matchIndices: [0, 1, 2, 3, 4, 5],
      projectPath: '/work/super-one',
      projectName: 'super-one',
      connectionId: 'local',
      environmentLabel: 'This Mac',
    },
    {
      kind: 'file',
      key: 'f-2',
      path: 'apps/desktop/src/renderer/src/components/search/GlobalSearchDialog.tsx',
      name: 'GlobalSearchDialog.tsx',
      parentDir: 'apps/desktop/src/renderer/src/components/search',
      isDirectory: false,
      matchIndices: [6, 7, 8, 9, 10, 11],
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
      botId: 'bot-ci',
      name: 'CI Watcher',
      description: 'Tracks nightly test runs and build health',
      avatar: { emoji: '🔍' },
      state: 'idle',
    },
    {
      kind: 'bot-room',
      key: 'br-1',
      roomId: 'room-1',
      name: 'Release Crew',
      memberNames: ['SuperBot', 'CI Watcher'],
    },
  ],
  botMessages: [
    {
      kind: 'bot-message',
      key: 'bm-1',
      targetKind: 'bot',
      botId: 'bot-ci',
      botName: 'CI Watcher',
      botAvatar: { emoji: '🔍' },
      sessionId: 'home-bot-ci',
      projectPath: '/bots/bot-ci',
      snippet: '…search integration tests passed on macOS and Linux runners…',
      createdAt: new Date(Date.now() - 25 * 60_000).toISOString(),
    },
  ],
  loadingSessions: false,
  loadingSessionContent: false,
  loadingFiles: false,
  loadingBotMessages: false,
}

function InteractiveStory(props: Partial<GlobalSearchDialogViewProps>) {
  const [query, setQuery] = useState(props.query ?? 'search')
  const [scope, setScope] = useState<GlobalSearchScope>(props.scope ?? 'all')
  const [environmentId, setEnvironmentId] = useState<EnvironmentFilterValue>(props.environmentId ?? 'all')
  const [projectPath, setProjectPath] = useState<ProjectFilterValue>(props.projectPath ?? 'default')

  return (
    <GlobalSearchDialogView
      open
      onOpenChange={() => {}}
      query={query}
      onQueryChange={setQuery}
      scope={scope}
      onScopeChange={setScope}
      environmentId={environmentId}
      onEnvironmentChange={setEnvironmentId}
      projectPath={projectPath}
      onProjectChange={setProjectPath}
      botsEnabled={props.botsEnabled ?? true}
      environments={props.environments ?? sampleEnvironments}
      projects={props.projects ?? sampleProjects}
      currentProject={sampleProjects[0]!}
      results={props.results ?? mixedResults}
      onActivate={() => {}}
    />
  )
}

const meta = {
  title: 'Search/GlobalSearchDialog',
  component: InteractiveStory,
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof InteractiveStory>

export default meta
type Story = StoryObj<typeof meta>

export const MixedResultsWithBots: Story = {
  render: () => <InteractiveStory botsEnabled results={mixedResults} />,
}

export const BotsDisabled: Story = {
  render: () => <InteractiveStory botsEnabled={false} results={{ ...mixedResults, bots: [], botMessages: [] }} />,
}

export const ScopedToProjectAndRemoteEnv: Story = {
  render: () => (
    <InteractiveStory
      environmentId={['node-prod']}
      projectPath={['remote:node-prod:/srv/api-gateway']}
      results={{
        ...emptyResults,
        sessionTitles: [mixedResults.sessionTitles[1]!],
      }}
    />
  ),
}

export const MultiSelectFlags: Story = {
  render: () => (
    <InteractiveStory
      query="search"
      environmentId={['local', 'node-prod']}
      projectPath={['/work/super-one', 'remote:node-prod:/srv/api-gateway']}
      results={mixedResults}
    />
  ),
}

export const EnvironmentCompletion: Story = {
  render: () => (
    <InteractiveStory
      query="-e "
      results={mixedResults}
    />
  ),
}

export const ProjectCompletion: Story = {
  render: () => (
    <InteractiveStory
      query="-p super"
      results={mixedResults}
    />
  ),
}

export const Loading: Story = {
  render: () => (
    <InteractiveStory
      query="auth"
      results={{
        ...emptyResults,
        loadingSessions: true,
        loadingSessionContent: true,
        loadingFiles: true,
        loadingBotMessages: true,
      }}
    />
  ),
}

export const NoResults: Story = {
  render: () => <InteractiveStory query="nonexistent-xyz" results={emptyResults} />,
}

export const EmptyInitial: Story = {
  render: () => (
    <InteractiveStory
      query=""
      results={{
        ...emptyResults,
        sessionTitles: mixedResults.sessionTitles,
        settings: mixedResults.settings,
      }}
    />
  ),
}
