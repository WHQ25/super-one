import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, userEvent, within } from 'storybook/test'
import type { GitFileContent } from '@superone/shared/agent-types'
import { toLocalFileUrl } from '@/lib/path-utils'
import sample from '../../../assets/computer-use-baseplate.png'
import { mockIpc } from '../../../../../../.storybook/mock-ipc'
import { BeforeAfterBlock } from './BeforeAfterBlock'

const root = 'remote:story-node:/home/node/project'
const beforePath = '/home/node/project/captures/before.png'
const afterPath = '/home/node/project/captures/after.png'

type Args = React.ComponentProps<typeof BeforeAfterBlock> & {
  state: 'ready' | 'loading' | 'missing'
  narrow: boolean
}

const meta = {
  title: 'Chat/ToolBlocks/BeforeAfterBlock',
  args: {
    projectPath: root,
    title: 'Header Redesign',
    spec: {
      before: { savedPath: beforePath, label: 'Before' },
      after: { savedPath: afterPath, label: 'After' },
      note: 'Reduced header height by 12px and aligned action buttons.',
      initialPosition: 50,
    },
    state: 'ready',
    narrow: false,
  },
  render: ({ state, narrow, ...props }) => {
    mockIpc('app', 'getMediaServerPort', async () => Number(window.location.port))
    mockIpc('app', 'readProjectFile', async (_projectPath, requestedPath) => {
      const path = typeof requestedPath === 'string' ? requestedPath : beforePath
      if (state === 'loading') return new Promise<GitFileContent>(() => {})
      if (state === 'missing') return { path, content: '', language: 'text', error: 'missing' }
      return {
        path,
        content: toLocalFileUrl(new URL(sample, window.location.href).pathname),
        language: 'image',
      }
    })
    return (
      <div style={{ width: narrow ? 320 : 640 }}>
        <BeforeAfterBlock {...props} />
      </div>
    )
  },
} satisfies Meta<Args>
export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {}

export const CustomLabelsAndOffset: Story = {
  args: {
    title: 'Image Generation Iteration',
    spec: {
      before: { savedPath: beforePath, label: 'Draft v1' },
      after: { savedPath: afterPath, label: 'Final v2' },
      note: 'Warmer lighting and cleaner edge detail around the foreground subject.',
      initialPosition: 35,
    },
  },
}

export const Loading: Story = {
  args: { state: 'loading' },
}

export const Unavailable: Story = {
  args: { state: 'missing' },
}

export const Narrow: Story = {
  args: { narrow: true },
}

export const Expanded: Story = {
  play: async ({ canvasElement }) => {
    await userEvent.click(await within(canvasElement).findByRole('button', { name: 'Full Screen Comparison' }))
    await expect(within(document.body).getByRole('dialog')).toBeVisible()
  },
}
