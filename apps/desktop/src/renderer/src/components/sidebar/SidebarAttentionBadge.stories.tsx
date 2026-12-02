import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect } from 'storybook/test'
import { ArrowLeftRight, Bot, MessageSquare } from 'lucide-react'
import { SidebarAttentionBadge } from './SidebarAttentionBadge'

const meta = {
  title: 'Sidebar/SidebarAttentionBadge',
  component: SidebarAttentionBadge,
  decorators: [
    (Story) => (
      <div className="flex w-72 items-center gap-2 bg-sidebar p-3 text-sidebar-foreground">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof SidebarAttentionBadge>

export default meta
type Story = StoryObj<typeof meta>

export const HiddenWhenZero: Story = {
  args: { count: 0 },
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector('[data-slot="environment-attention-count"]')).toBeNull()
  },
}

export const SingleCount: Story = {
  args: { count: 2 },
  play: async ({ canvasElement }) => {
    const badge = canvasElement.querySelector('[data-slot="environment-attention-count"]')
    await expect(badge).toBeInTheDocument()
    await expect(badge).toHaveTextContent('2')
  },
}

export const SessionsTabWithBotAttention: Story = {
  args: { count: 4, slot: 'workspace-attention-count' },
  render: (args) => (
    <div className="inline-flex items-center gap-1.5 rounded-md bg-card px-3 py-1.5 text-sm font-medium text-foreground shadow-xs">
      <MessageSquare className="size-3.5 shrink-0" />
      <span>Sessions</span>
      {args.count > 0 ? <SidebarAttentionBadge {...args} /> : <ArrowLeftRight className="size-3 shrink-0 opacity-50" />}
    </div>
  ),
}

export const BotsTabWithSessionAttention: Story = {
  args: { count: 3, slot: 'workspace-attention-count' },
  render: (args) => (
    <div className="inline-flex items-center gap-1.5 rounded-md bg-card px-3 py-1.5 text-sm font-medium text-foreground shadow-xs">
      <Bot className="size-3.5 shrink-0" />
      <span>Bots</span>
      {args.count > 0 ? <SidebarAttentionBadge {...args} /> : <ArrowLeftRight className="size-3 shrink-0 opacity-50" />}
    </div>
  ),
}
