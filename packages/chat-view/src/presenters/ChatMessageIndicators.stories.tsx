import type { Meta, StoryObj } from '@storybook/react-vite'
import { SleepingIndicator } from './ChatMessageIndicators'

const meta = {
  title: 'Chat/SleepingIndicator',
  component: SleepingIndicator,
  parameters: { layout: 'padded' },
} satisfies Meta<typeof SleepingIndicator>

export default meta

export const Sleeping: StoryObj<typeof meta> = {}
