import type { Meta, StoryObj } from '@storybook/react-vite'
import { ImageCompare } from './ImageCompare'

const scene = (sign: string, moon: string) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 640" width="960" height="640"><rect width="960" height="640" fill="#1e293b"/><circle cx="800" cy="110" r="46" fill="${moon}"/><rect x="340" y="120" width="280" height="520" fill="#475569"/><rect x="380" y="170" width="90" height="230" rx="8" fill="${sign}"/><rect y="560" width="960" height="80" fill="#0f172a"/></svg>`)}`

const meta = {
  title: 'Chat/ImageAIEditor/ImageCompare',
  component: ImageCompare,
  parameters: { layout: 'fullscreen' },
  decorators: [(Story) => <div className="h-screen w-full bg-background p-10"><Story /></div>],
  args: { before: scene('#a855f7', '#fde68a'), after: scene('#22d3ee', '#f472b6'), beforeLabel: 'Source', afterLabel: 'Result', label: 'Compare with Source' },
} satisfies Meta<typeof ImageCompare>
export default meta

type Story = StoryObj<typeof meta>
/** Drag the divider, or focus it and use the arrow keys. */
export const Default: Story = {}
export const Narrow: Story = { decorators: [(Story) => <div className="h-screen w-[420px] max-w-full"><Story /></div>] }
