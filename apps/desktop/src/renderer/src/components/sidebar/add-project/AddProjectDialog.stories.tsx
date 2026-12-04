import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, userEvent, waitFor, within } from 'storybook/test'
import { mockIpc } from '../../../../../../.storybook/mock-ipc'
import { AddProjectDialog } from './AddProjectDialog'

const sampleRepos = [
  {
    owner: 'superone',
    name: 'super-one',
    fullName: 'superone/super-one',
    description: 'Desktop and mobile workspace for AI coding agents',
    private: false,
    stars: 4280,
  },
  {
    owner: 'superone',
    name: 'agent-runtime',
    fullName: 'superone/agent-runtime',
    description: null,
    private: true,
    stars: 18,
  },
]

function installDefaultMocks() {
  mockIpc('app', 'getAppSettings', async () => ({
    defaultClonePaths: { local: '/Users/dev/Projects' },
  }))
  mockIpc('app', 'saveAppSettings', async (patch: unknown) => patch)
  mockIpc('app', 'selectFolder', async () => null)
  mockIpc('app', 'listMyGithubRepos', async () => ({
    repos: sampleRepos,
    hasMore: false,
    unavailable: false,
  }))
  mockIpc('app', 'searchGithubRepos', async () => sampleRepos)
  mockIpc('app', 'queryGithubRepos', async () => [])
  mockIpc('environment', 'browsePath', async (_conn: unknown, path: unknown) => ({
    path: path === '~/' ? '/Users/dev/Projects' : String(path),
    entries: [
      { name: 'super-one', path: '/Users/dev/Projects/super-one', type: 'directory' },
      { name: 'design-system', path: '/Users/dev/Projects/design-system', type: 'directory' },
      { name: 'playground', path: '/Users/dev/Projects/playground', type: 'directory' },
    ],
  }))
  mockIpc('environment', 'inspectCloneDestination', async () => 'available')
  mockIpc('environment', 'openProject', async (_conn: unknown, path: unknown) => ({
    projectId: 'p-story',
    path: String(path),
    name: String(path).split('/').filter(Boolean).pop() ?? 'project',
  }))
}

const meta = {
  title: 'Sidebar/Add Project/AddProjectDialog',
  component: AddProjectDialog,
  parameters: { layout: 'fullscreen' },
  beforeEach: () => {
    installDefaultMocks()
  },
  args: {
    open: true,
    onOpenChange: () => {},
    connectionId: 'local',
    hostLabel: 'This Mac',
    onOpened: () => {},
  },
} satisfies Meta<typeof AddProjectDialog>

export default meta
type Story = StoryObj<typeof meta>

export const SourcePicker: Story = {}

export const BrowseDirectories: Story = {
  play: async () => {
    const body = within(document.body)
    const input = await body.findByRole('textbox')
    await userEvent.type(input, '~/')
    await waitFor(() => expect(body.getByText('super-one')).toBeInTheDocument())
  },
}

export const CreateMissingDirectory: Story = {
  beforeEach: () => {
    installDefaultMocks()
    mockIpc('environment', 'browsePath', async () => ({
      path: '/Users/dev/Projects',
      entries: [],
    }))
  },
  play: async () => {
    const body = within(document.body)
    const input = await body.findByRole('textbox')
    await userEvent.type(input, '~/new-workspace')
    await waitFor(() => expect(body.getByText('/Users/dev/Projects/new-workspace')).toBeInTheDocument())
  },
}

export const GithubRepositories: Story = {
  play: async () => {
    const body = within(document.body)
    await userEvent.click(await body.findByText('GitHub Repository'))
    await waitFor(() => expect(body.getByText('superone/super-one')).toBeInTheDocument())
  },
}

export const GithubLoading: Story = {
  beforeEach: () => {
    installDefaultMocks()
    mockIpc('app', 'listMyGithubRepos', () => new Promise(() => {}))
  },
  play: async () => {
    const body = within(document.body)
    await userEvent.click(await body.findByText('GitHub Repository'))
    await waitFor(() => expect(body.getByText('Loading...')).toBeInTheDocument())
  },
}

export const GithubError: Story = {
  beforeEach: () => {
    installDefaultMocks()
    mockIpc('app', 'listMyGithubRepos', async () => {
      throw new Error('Failed to reach GitHub API')
    })
  },
  play: async () => {
    const body = within(document.body)
    await userEvent.click(await body.findByText('GitHub Repository'))
    await waitFor(() => expect(body.getByText('Failed to reach GitHub API')).toBeInTheDocument())
  },
}

export const GitUrlResolved: Story = {
  play: async () => {
    const body = within(document.body)
    await userEvent.click(await body.findByText('Git URL'))
    const input = await body.findByRole('textbox')
    await userEvent.type(input, 'https://github.com/superone/super-one.git')
    await waitFor(() =>
      expect(body.getByText('https://github.com/superone/super-one.git')).toBeInTheDocument(),
    )
  },
}

export const CloneDestination: Story = {
  play: async () => {
    const body = within(document.body)
    await userEvent.click(await body.findByText('GitHub Repository'))
    await waitFor(() => expect(body.getByText('superone/super-one')).toBeInTheDocument())
    await userEvent.click(body.getByText('superone/super-one'))
    await waitFor(() =>
      expect(body.getByText('Clones into /Users/dev/Projects/super-one')).toBeInTheDocument(),
    )
  },
}

export const CloneDestinationConflict: Story = {
  beforeEach: () => {
    installDefaultMocks()
    mockIpc('environment', 'inspectCloneDestination', async () => 'conflict')
  },
  play: async () => {
    const body = within(document.body)
    await userEvent.click(await body.findByText('GitHub Repository'))
    await waitFor(() => expect(body.getByText('superone/super-one')).toBeInTheDocument())
    await userEvent.click(body.getByText('superone/super-one'))
    await waitFor(() =>
      expect(
        body.getByText('Clone name conflict: a different folder already exists here.'),
      ).toBeInTheDocument(),
    )
  },
}
