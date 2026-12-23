import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, fn, userEvent, within } from 'storybook/test'
import type { SessionAgentProfile } from '@superone/shared/agent-types'
import { botApiFixture } from './bot-api-fixture'
import { MAIN_BOT_FIXTURE } from '../sidebar/bot-fixtures'
import { BotCreateDialog } from './BotCreateDialog'

const sampleProfiles: SessionAgentProfile[] = [
  {
    id: 'claude-base',
    name: 'Claude Code',
    harnessId: 'claude',
    followsDefaults: true,
    defaultConfig: { model: 'claude-sonnet-4-6', effort: 'high' },
    models: [
      { id: 'claude-sonnet-4-6', name: 'Claude Sonnet 4.6', supportedEffortLevels: ['low', 'medium', 'high'] },
      { id: 'claude-opus-4-6', name: 'Claude Opus 4.6', supportedEffortLevels: ['low', 'medium', 'high', 'max'] },
    ],
    efforts: ['low', 'medium', 'high', 'max'],
    apiProviders: [],
  },
  {
    id: 'codex-base',
    name: 'Codex',
    harnessId: 'codex',
    followsDefaults: true,
    defaultConfig: { model: 'gpt-5.4', effort: 'medium' },
    models: [
      { id: 'gpt-5.4', name: 'GPT-5.4', supportedEffortLevels: ['low', 'medium', 'high', 'xhigh'] },
    ],
    efforts: ['low', 'medium', 'high', 'xhigh'],
    apiProviders: [],
  },
]

const sampleEnvironments = [
  { environmentId: 'env-studio', label: 'Mac Studio', connected: true, harnessIds: ['claude', 'codex'] },
  { environmentId: 'env-linux', label: 'Build Server', connected: false, harnessIds: ['codex'] },
]

const meta = {
  title: 'Settings/Bots/BotCreateDialog',
  component: BotCreateDialog,
  args: {
    open: true,
    existingNames: ['SuperBot', 'CI Watcher'],
    environments: sampleEnvironments,
    api: botApiFixture([MAIN_BOT_FIXTURE], { agentProfiles: sampleProfiles }),
    onClose: fn(),
    onCreated: fn(),
  },
} satisfies Meta<typeof BotCreateDialog>

export default meta
type Story = StoryObj<typeof meta>

export const StepIdentity: Story = {}

export const StepRuntime: Story = {
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body)
    const input = await body.findByLabelText('Name')
    await userEvent.type(input, 'Reviewer')
    await userEvent.click(body.getByRole('button', { name: 'Next' }))
    await expect(body.getByText('Harness & Model')).toBeVisible()
  },
}

export const StepComputer: Story = {
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body)
    const input = await body.findByLabelText('Name')
    await userEvent.type(input, 'Reviewer')
    await userEvent.click(body.getByRole('button', { name: 'Next' }))
    await userEvent.click(await body.findByRole('button', { name: 'Next' }))
    await expect(body.getByText('Mac Studio')).toBeVisible()
    const sandbox = body.getByRole('radio', { name: /^Sandbox(?! \(GUI\))/ })
    const sandboxGui = body.getByRole('radio', { name: /Sandbox \(GUI\)/ })
    await expect(sandbox).toBeDisabled()
    await expect(sandboxGui).toBeDisabled()
    await expect(sandbox).toHaveTextContent('Coming soon')
    await expect(sandboxGui).toHaveTextContent('Coming soon')
  },
}

export const DuplicateNameError: Story = {
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body)
    const input = await body.findByLabelText('Name')
    await userEvent.type(input, 'CI Watcher')
    await expect(body.getByRole('alert')).toBeVisible()
    await expect(body.getByRole('button', { name: 'Next' })).toBeDisabled()
  },
}

export const EmptyLocalHarnesses: Story = {
  args: {
    api: botApiFixture([MAIN_BOT_FIXTURE], { agentProfiles: [] }),
  },
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body)
    const input = await body.findByLabelText('Name')
    await userEvent.type(input, 'Sandbox Bot')
    await userEvent.click(body.getByRole('button', { name: 'Next' }))
    await expect(body.getByText(/No local harness is ready yet/)).toBeVisible()
  },
}

export const NarrowLayout: Story = {
  parameters: { viewport: { defaultViewport: 'mobile1' } },
}
