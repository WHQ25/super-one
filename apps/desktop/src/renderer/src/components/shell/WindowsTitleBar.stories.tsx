import type { Meta, StoryObj } from '@storybook/react-vite'
import { useLayoutEffect } from 'react'
import { useAppStore } from '@/stores/app'
import { WindowsTitleBar } from './WindowsTitleBar'
import { MountAfterSeed } from '../chat/__fixtures__/mount-after-seed'

interface PreviewProps {
  glass?: boolean
  width?: number
}

function Preview({ glass = false, width = 800 }: PreviewProps) {

  useLayoutEffect(() => {
    const original = window.app
    const root = document.documentElement
    const originalPlatform = root.dataset.platform
    const originalGlass = root.classList.contains('liquid-glass')
    const originalGlassSetting = useAppStore.getState().liquidGlass
    window.app = new Proxy(original, {
      get: (target, key, receiver) => {
        if (key === 'platform') return 'win32'
        if (key === 'getFullscreen') return async () => false
        if (key === 'onFullscreenChanged') return () => () => {}
        if (key === 'getMaximized') return async () => false
        if (key === 'onMaximizedChanged') return () => () => {}
        if (key === 'minimizeWindow' || key === 'toggleMaximizeWindow' || key === 'closeWindow') return async () => {}
        return Reflect.get(target, key, receiver)
      },
    })
    root.dataset.platform = 'win32'
    root.classList.toggle('liquid-glass', glass)
    useAppStore.setState({ liquidGlass: glass })
    return () => {
      window.app = original
      if (originalPlatform === undefined) delete root.dataset.platform
      else root.dataset.platform = originalPlatform
      root.classList.toggle('liquid-glass', originalGlass)
      useAppStore.setState({ liquidGlass: originalGlassSetting })
    }
  }, [glass])

  return (
    <MountAfterSeed>
      <div data-windows-titlebar-preview className="flex h-64 w-full flex-col overflow-hidden rounded-lg border border-border bg-background" style={{ maxWidth: width }}>
        <WindowsTitleBar />
        <div className="flex-1 p-4 text-sm text-muted-foreground">Settings / Startup view</div>
      </div>
    </MountAfterSeed>
  )
}

const meta = {
  title: 'Shell/WindowsTitleBar',
  component: Preview,
  parameters: { layout: 'padded' },
} satisfies Meta<typeof Preview>
export default meta
type Story = StoryObj<typeof meta>

export const Settings: Story = {}
export const Glass: Story = { args: { glass: true } }
export const Narrow: Story = { args: { width: 360 } }
