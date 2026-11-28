import type { Meta, StoryObj } from '@storybook/react-vite'
import { fn } from 'storybook/test'
import { BotImportDialog } from './BotImportDialog'

const spec = {
  version: 1 as const,
  name: 'CI Watcher',
  description: 'Watches CI and reports failures.',
  avatar: { emoji: '🛠️' },
  runtime: { harnessId: 'claude' as const, permissionMode: 'auto' as const },
  computer: { kind: 'host' as const },
  projects: [
    { remote: 'git@github.com:acme/app.git', path: '/Users/old-mac/src/app' },
    { remote: 'git@github.com:acme/infra.git', path: '/Users/old-mac/src/infra' },
  ],
}

const meta = {
  title: 'Settings/Bots/BotImportDialog',
  component: BotImportDialog,
  args: { onImport: fn(async () => {}), onCancel: fn() },
} satisfies Meta<typeof BotImportDialog>

export default meta
type Story = StoryObj<typeof meta>

export const WithRepositories: Story = { args: { preview: { token: 't', spec } } }
export const NoRepositories: Story = { args: { preview: { token: 't', spec: { ...spec, projects: undefined } } } }
export const NotABotArchive: Story = { args: { preview: { token: 't', error: 'runtime.harnessId must be one of: claude, codex.' } } }
