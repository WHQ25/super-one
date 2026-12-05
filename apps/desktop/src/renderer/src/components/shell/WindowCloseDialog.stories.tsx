import type { Meta, StoryObj } from '@storybook/react-vite'
import { fn } from 'storybook/test'
import { WindowCloseDialogView } from './WindowCloseDialog'

const meta: Meta<typeof WindowCloseDialogView> = {
  title: 'Shell/WindowCloseDialog',
  component: WindowCloseDialogView,
  args: {
    onRespond: fn(),
  },
}

export default meta

type Story = StoryObj<typeof WindowCloseDialogView>

export const CloseActionPrompt: Story = {
  args: {
    request: { requestId: 'story-close', kind: 'close-action' },
  },
}

export const QuitConfirmIdle: Story = {
  args: {
    request: { requestId: 'story-quit-idle', kind: 'quit-confirm', hasRunningWork: false },
  },
}

export const QuitConfirmRunning: Story = {
  args: {
    request: { requestId: 'story-quit-running', kind: 'quit-confirm', hasRunningWork: true },
  },
}
