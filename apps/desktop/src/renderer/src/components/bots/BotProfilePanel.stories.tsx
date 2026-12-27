import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, fn, userEvent, within } from 'storybook/test'
import { Toaster } from 'sonner'
import { botApiFixture as api } from './bot-api-fixture'
import { BotProfilePanel } from './BotProfilePanel'
import { botFixture, MAIN_BOT_FIXTURE } from '../sidebar/bot-fixtures'

const meta = {
  title: 'Bots/BotProfilePanel',
  component: BotProfilePanel,
  args: { onClose: fn(), onTitleChange: fn() },
  render: (args) => <div className="h-[680px] w-[420px] border border-border bg-card"><BotProfilePanel {...args} /></div>,
} satisfies Meta<typeof BotProfilePanel>

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {
  args: {
    botId: 'bot-ci',
    api: api([MAIN_BOT_FIXTURE, botFixture()], {
      soul: '# CI Watcher\n\nKeep the main branch green.\n',
      checkouts: ['/Users/me/.superone/bots/bot-ci/projects/acme-app/main'],
      routines: [
        { id: 'r1', name: 'Morning CI Check', scheduleSummary: 'Every day at 09:00', runTarget: 'isolated', enabled: true, lastRunStatus: 'completed' },
      ],
      tools: {
        support: 'any-cwd',
        servers: [{ name: 'github', type: 'http', disabled: false }],
        skills: ['triage-ci'],
        apps: [],
      },
    }),
  },
}

export const MainBot: Story = {
  args: {
    botId: MAIN_BOT_FIXTURE.id,
    api: api([MAIN_BOT_FIXTURE]),
  },
}

export const PausedBot: Story = {
  args: {
    botId: 'bot-ci',
    api: api([MAIN_BOT_FIXTURE, botFixture({ state: 'paused', reviewEnabled: false })]),
  },
}

/** Disabled with its harness: the panel says why and still offers the harness switch that lifts it. */
export const HarnessDisabledBot: Story = {
  args: {
    botId: 'bot-ci',
    api: api([MAIN_BOT_FIXTURE, botFixture({ harnessDisabled: true })]),
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await expect(await canvas.findByTestId('bot-harness-disabled-hint')).toHaveTextContent('switch the bot to another harness')
    await expect(canvas.getByText('Harness Disabled')).toBeVisible()
  },
}

export const SandboxBot: Story = {
  args: {
    botId: 'bot-sandbox',
    api: api([
      MAIN_BOT_FIXTURE,
      botFixture({
        id: 'bot-sandbox',
        name: 'Sandbox Runner',
        avatar: { emoji: '📦' },
        spec: {
          ...botFixture().spec,
          name: 'Sandbox Runner',
          computer: { kind: 'sandbox', environmentId: 'env-sandbox-1' },
        },
        sandbox: { state: 'running', backend: 'docker', port: 49200 },
      }),
    ]),
  },
}

export const DeleteConfirm: Story = {
  args: {
    botId: 'bot-ci',
    api: api([MAIN_BOT_FIXTURE, botFixture()]),
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await userEvent.click(await canvas.findByRole('button', { name: 'Delete' }))
    const body = within(canvasElement.ownerDocument.body)
    await expect(await body.findByText('Delete CI Watcher?')).toBeVisible()
  },
}

/** Pausing a bot that is running work sessions stops them, and says how many. */
export const PauseStopsWorkSessions: Story = {
  args: { botId: 'bot-ci', api: api([MAIN_BOT_FIXTURE, botFixture()], { stoppedOnPause: 2 }) },
  render: (args) => (
    <div className="h-[680px] w-[420px] border border-border bg-card">
      <BotProfilePanel {...args} />
      <Toaster />
    </div>
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await userEvent.click(await canvas.findByRole('button', { name: 'Pause' }))
    await expect(await within(canvasElement.ownerDocument.body).findByText(/2 work sessions it was running were stopped/)).toBeVisible()
    await expect(await canvas.findByRole('button', { name: 'Resume' })).toBeVisible()
  },
}

/** The checkbox switches the note and is what `api.delete` receives. */
export const DeleteWithData: Story = {
  args: DeleteConfirm.args,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await userEvent.click(await canvas.findByRole('button', { name: 'Delete' }))
    const body = within(canvasElement.ownerDocument.body)
    await expect(await body.findByTestId('bot-delete-data-note')).toHaveTextContent('is archived, so you can restore it')
    await userEvent.click(body.getByTestId('bot-delete-data'))
    await expect(body.getByTestId('bot-delete-data-note')).toHaveTextContent('permanently deleted')
  },
}

export const NotFound: Story = {
  args: {
    botId: 'missing-bot',
    api: api([MAIN_BOT_FIXTURE]),
  },
}

export const Wide: Story = {
  args: Default.args,
  render: (args) => <div className="h-[680px] w-[720px] border border-border bg-card"><BotProfilePanel {...args} /></div>,
}

export const MultipleRuntimesAndDecisionModels: Story = {
  args: {
    botId: 'bot-multi',
    api: api([
      MAIN_BOT_FIXTURE,
      botFixture({
        id: 'bot-multi',
        harnessId: 'acp-grok',
        spec: {
          ...botFixture().spec,
          runtime: { harnessId: 'acp-grok', model: 'grok-4.7', effort: 'high', permissionMode: 'auto' },
          runtimes: [
            {
              id: 'rt-codex',
              label: 'Codex',
              harnessId: 'codex',
              model: 'gpt-6.3-astra',
              effort: 'persistent',
              options: { fastMode: true },
              serviceTier: 'priority',
              permissionMode: 'auto',
            },
          ],
          decisionModel: { credentialId: 'ts-1', modelId: 'jev-1.14.0' },
          decisionModels: [{ credentialId: 'ts-1', modelId: 'jev-1.15.0' }],
        },
      }),
    ]),
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await expect(await canvas.findByRole('button', { name: 'Add runtime' })).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'Add decision model' })).toBeVisible()
    await expect(canvas.getAllByRole('button', { name: 'Drag to reorder' })).toHaveLength(4)
  },
}
