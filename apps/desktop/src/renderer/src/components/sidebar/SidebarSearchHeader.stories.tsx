import type { Meta, StoryObj } from '@storybook/react-vite'
import { Plus, SquarePen } from 'lucide-react'
import { Button } from '@superone/ui/components/ui/button'
import { SIDEBAR_HEADER_BUTTON_CLASS, SidebarSearchHeader } from './SidebarSearchHeader'

const meta = {
  title: 'Sidebar/SidebarSearchHeader',
  component: SidebarSearchHeader,
  decorators: [
    (Story) => (
      <div className="w-72 bg-sidebar p-3 text-sidebar-foreground">
        <Story />
      </div>
    ),
  ],
  args: {
    label: 'Search',
    shortcutHint: '⌘K',
    onSearchClick: () => {},
  },
} satisfies Meta<typeof SidebarSearchHeader>

export default meta
type Story = StoryObj<typeof meta>

export const SessionMode: Story = {
  args: {
    label: 'Search',
    action: (
      <Button
        type="button"
        variant="outline"
        size="icon-sm"
        aria-label="New Session"
        className={SIDEBAR_HEADER_BUTTON_CLASS}
      >
        <SquarePen className="size-3.5" />
      </Button>
    ),
  },
}

export const BotMode: Story = {
  args: {
    label: 'Search',
    ariaLabel: 'Search bots & messages…',
    action: (
      <Button
        type="button"
        variant="outline"
        size="icon-sm"
        aria-label="New Bot or Group"
        className={SIDEBAR_HEADER_BUTTON_CLASS}
      >
        <Plus className="size-4" />
      </Button>
    ),
  },
}

export const NarrowLayout: Story = {
  decorators: [
    (Story) => (
      <div className="w-48 bg-sidebar p-2 text-sidebar-foreground">
        <Story />
      </div>
    ),
  ],
  args: SessionMode.args,
}
