import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, fn, userEvent, within } from 'storybook/test'
import type { BotActiveSessionActivity } from '@superone/shared/bot-home'
import { BotWorkingStatusLine } from './BotWorkingStatusLine'

const BOT = {
  name: 'SuperBot',
  isMain: true,
  avatar: { preset: 'visor' as const, color: '#6366f1' },
}

const NOW = Date.now()

const SINGLE_TODO: BotActiveSessionActivity[] = [
  {
    sessionId: 'sess-auth',
    environmentId: 'local',
    projectPath: '/workspace/app',
    harnessId: 'claude',
    title: '修复登录超时',
    startedAt: new Date(NOW - 84_000).toISOString(),
    updatedAt: new Date(NOW).toISOString(),
    signal: {
      source: 'todo',
      kind: 'custom',
      text: '正在修改登录超时重试逻辑',
      todoStep: { current: 2, total: 5 },
    },
  },
]

const MULTI_SESSIONS: BotActiveSessionActivity[] = [
  ...SINGLE_TODO,
  {
    sessionId: 'sess-pricing',
    environmentId: 'local',
    projectPath: '/workspace/research',
    harnessId: 'codex',
    title: '调研竞品定价',
    startedAt: new Date(NOW - 42_000).toISOString(),
    updatedAt: new Date(NOW).toISOString(),
    signal: {
      source: 'tool',
      kind: 'browse_web',
      target: 'linear.app',
    },
  },
  {
    sessionId: 'sess-ci',
    environmentId: 'local',
    projectPath: '/workspace/app',
    harnessId: 'cursor',
    title: '每日构建巡检',
    startedAt: new Date(NOW - 128_000).toISOString(),
    updatedAt: new Date(NOW).toISOString(),
    signal: {
      source: 'tool',
      kind: 'run_tests',
    },
  },
]

const LONG_CONTENT: BotActiveSessionActivity[] = [
  {
    sessionId: 'sess-long',
    environmentId: 'local',
    projectPath: '/workspace/app',
    harnessId: 'claude',
    title: '重构跨宿主会话同步、移动端草稿恢复与多标签并发队列调度逻辑',
    startedAt: new Date(NOW - 320_000).toISOString(),
    updatedAt: new Date(NOW).toISOString(),
    signal: {
      source: 'todo',
      kind: 'custom',
      text: '正在核对桌面端与移动端在断线重连后对并发活跃会话状态的合并与去重策略',
      todoStep: { current: 4, total: 6 },
    },
  },
]

const meta = {
  title: 'Chat/BotWorkingStatusLine',
  component: BotWorkingStatusLine,
  parameters: { layout: 'padded' },
  args: {
    bot: BOT,
    onOpenSession: fn(),
  },
  decorators: [(Story) => <div className="w-[34rem] max-w-full"><Story /></div>],
} satisfies Meta<typeof BotWorkingStatusLine>

export default meta
type Story = StoryObj<typeof meta>

export const SingleCollapsed: Story = {
  args: { activities: SINGLE_TODO },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    const toggle = canvas.getByRole('button')
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await expect(toggle.textContent).not.toContain('(2/5)')
    await userEvent.click(toggle)
    await expect(toggle).toHaveAttribute('aria-expanded', 'true')
    await expect(canvas.getByText(/\(2\/5\)/)).toBeVisible()
  },
}

export const MultiCollapsedTicker: Story = {
  args: { activities: MULTI_SESSIONS },
}

export const MultiExpandedWide: Story = {
  args: { activities: MULTI_SESSIONS, defaultExpanded: true },
  play: async ({ canvasElement, args }) => {
    const chip = canvasElement.querySelector('[data-bot-activity-chip]') as HTMLButtonElement
    await userEvent.click(chip)
    await expect(args.onOpenSession).toHaveBeenCalledWith(MULTI_SESSIONS[0])
  },
}

export const MultiExpandedNarrow: Story = {
  args: { activities: MULTI_SESSIONS, defaultExpanded: true },
  decorators: [(Story) => <div className="w-[320px]"><Story /></div>],
}

export const LongContent: Story = {
  args: { activities: LONG_CONTENT, defaultExpanded: true },
}

export const Empty: Story = {
  args: { activities: [] },
}
