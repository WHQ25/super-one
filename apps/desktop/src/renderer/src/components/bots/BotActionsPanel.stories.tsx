import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, fn, userEvent, within } from 'storybook/test'
import type { BotBehaviorsView } from '@superone/shared/bot-program'
import { botApiFixture } from './bot-api-fixture'
import { botFixture } from '../sidebar/bot-fixtures'
import { BotActionsPanel } from './BotActionsPanel'

const view: BotBehaviorsView = {
  botId: 'bot-ci',
  homePath: '/Users/me/.superone/bots/bot-ci',
  behaviorsDir: '/Users/me/.superone/bots/bot-ci/behaviors',
  actionsDir: '/Users/me/.superone/bots/bot-ci/actions',
  pipelinePath: '/Users/me/.superone/bots/bot-ci/behaviors/pipeline.json',
  reviewEnabled: true,
  skillCount: 2,
  pipeline: { message_received: [], session_settled: [] },
  behaviors: [],
  logs: [],
  actions: [
    {
      name: 'collapse-sidebar',
      displayName: 'Collapse sidebar',
      description: 'Collapse the desktop activity sidebar when the user switches into focus mode.',
      file: 'collapse-sidebar.ts',
      absPath: '/Users/me/.superone/bots/bot-ci/actions/collapse-sidebar.ts',
      source: `export const meta = {\n  name: 'Collapse sidebar',\n  description: 'Collapse the desktop activity sidebar when the user switches into focus mode.',\n}\n\nexport async function run(input, ctx) {\n  const next = Boolean(input?.collapsed ?? true)\n  await ctx.kv.set('ui.sidebarCollapsed', next)\n  return { collapsed: next }\n}\n`,
      testFile: 'collapse-sidebar.test.ts',
      testAbsPath: '/Users/me/.superone/bots/bot-ci/actions/collapse-sidebar.test.ts',
      testSource: `export async function test(t) {\n  const res = await t.runAction('./collapse-sidebar.ts', { collapsed: true })\n  t.equal(res.collapsed, true)\n}\n`,
      lastTestOk: true,
    },
    {
      name: 'build-report',
      displayName: 'Build report',
      description: 'Aggregate flaky test rates and release latency into a weekly markdown summary.',
      file: 'build-report.ts',
      absPath: '/Users/me/.superone/bots/bot-ci/actions/build-report.ts',
      source: `export const meta = {\n  name: 'Build report',\n  description: 'Aggregate flaky test rates and release latency into a weekly markdown summary.',\n}\n\nexport async function run(input) {\n  const total = input?.passed ?? 0\n  return { score: total, ok: total >= 100 }\n}\n`,
      testFile: 'build-report.test.ts',
      testAbsPath: '/Users/me/.superone/bots/bot-ci/actions/build-report.test.ts',
      testSource: `export async function test(t) {\n  const res = await t.runAction('./build-report.ts', { passed: 90 })\n  t.equal(res.score, 100)\n}\n`,
      lastTestOk: false,
      lastTestError: 'Expected 100, received 90',
    },
    {
      name: 'raw-helper',
      file: 'raw-helper.ts',
      absPath: '/Users/me/.superone/bots/bot-ci/actions/raw-helper.ts',
      source: `export async function run(input) {\n  return { echoed: input ?? null }\n}\n`,
    },
  ],
}

const meta = {
  title: 'Bots/BotActionsPanel',
  component: BotActionsPanel,
  args: {
    botId: 'bot-ci',
    api: botApiFixture([botFixture()]),
    onTitleChange: fn(),
  },
  render: (args) => (
    <div className="h-[640px] w-[960px] border border-border bg-card">
      <BotActionsPanel {...args} />
    </div>
  ),
} satisfies Meta<typeof BotActionsPanel>

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {
  args: { initialView: view },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await expect(canvasElement.querySelector('[data-action-draft-notice]')).toBeVisible()
    await expect(canvas.getByRole('button', { name: /Collapse sidebar/ })).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: /Build report/ }))
    await expect(canvas.getByText('Expected 100, received 90')).toBeVisible()
  },
}

export const Empty: Story = {
  args: { initialView: { ...view, actions: [] } },
}

export const ErrorState: Story = {
  args: {
    api: {
      ...botApiFixture([botFixture()]),
      behaviors: async () => {
        throw new Error('Failed to load actions workspace')
      },
    },
  },
}

export const Narrow: Story = {
  args: { initialView: view },
  render: (args) => (
    <div className="h-[600px] w-[380px] border border-border bg-card">
      <BotActionsPanel {...args} />
    </div>
  ),
}
