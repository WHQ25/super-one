import type { Meta, StoryObj } from '@storybook/react-vite'
import type { IDockviewPanelHeaderProps } from 'dockview-core'
import { RoomHomeTab } from '@/components/activity/ActivityTab'
import { fakeTabApi } from '@/components/activity/activity-tab-story-api'

/** A Bot Group's Home tab: closable like a bot's Home; hover the icon for the close button. */

function Tab({ title, active = true }: { title: string; active?: boolean }) {
  return <RoomHomeTab {...({ api: fakeTabApi(title, active), params: { roomId: 'room-release' } } as unknown as IDockviewPanelHeaderProps<{ roomId: string }>)} />
}

const meta: Meta = {
  title: 'Activity/Group Home Tab',
  decorators: [
    (Story) => (
      <div className="flex h-9 items-center gap-1 bg-background px-2">
        <Story />
      </div>
    ),
  ],
}

export default meta
type Story = StoryObj

export const Active: Story = { render: () => <Tab title="Release 2.4" /> }

export const Inactive: Story = { render: () => <Tab title="Release 2.4" active={false} /> }

export const LongTitleNarrow: Story = {
  render: () => (
    <div className="w-40">
      <Tab title="A group whose name is far longer than the tab" />
    </div>
  ),
}
