import type { Meta, StoryObj } from '@storybook/react-vite'
import { useEffect, type ReactNode } from 'react'
import { useAppStore } from '@/stores/app'
import { FileChip } from './FileChip'
import { mockIpc } from '../../../../../.storybook/mock-ipc'
import { MountAfterSeed } from './__fixtures__/mount-after-seed'

const PHOTO = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 100"><rect width="160" height="100" fill="#34d399"/><circle cx="116" cy="32" r="14" fill="#fde047"/><path d="M0 100 50 45l40 40 20-20 50 35" fill="#15803d"/></svg>')

/** Exercise the production remote-media path without a node or local filesystem. */
function Fixture({ children }: { children: ReactNode }) {
  useEffect(() => {
    const folder = useAppStore.getState().currentFolder
    mockIpc('app', 'readProjectFile', async (_root, path) => ({ path, language: 'image', content: String(path).includes('missing') ? '' : PHOTO }))
    useAppStore.setState({ currentFolder: 'remote:storybook:/project' })
    return () => { useAppStore.setState({ currentFolder: folder }) }
  }, [])
  return <MountAfterSeed>{children}</MountAfterSeed>
}

const meta: Meta<typeof FileChip> = {
  title: 'Chat/FileChip/Image Preview', component: FileChip,
  parameters: { layout: 'padded' },
  decorators: [(Story) => <Fixture><Story /></Fixture>],
  args: { name: 'landscape.png', title: 'landscape.png', filePath: 'landscape.png' },
}
export default meta
type Story = StoryObj<typeof FileChip>
export const Image: Story = {}
export const MissingImage: Story = { args: { name: 'missing.png', filePath: '/missing-image.png' } }
export const NonImage: Story = { args: { name: 'README.md', filePath: '/README.md' } }
export const NarrowLongName: Story = { args: { name: 'a-very-long-image-file-name-for-narrow-layout.png', className: 'max-w-40' } }
