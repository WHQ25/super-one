import type { Meta, StoryObj } from '@storybook/react-vite'
import { useLayoutEffect, useState } from 'react'
import { cn } from '@superone/ui/lib/utils'
import { useAppStore } from '@/stores/app'
import { useActivityPanelStore } from '@/stores/activity-panel'
import { LayoutToggle, WindowLayoutControls } from '../coding/LayoutToggle'
import { WindowsTitlebarBrand } from './WindowsTitleBar'
import { WindowsCaptionControls } from './WindowsCaptionControls'
import { MountAfterSeed } from '../chat/__fixtures__/mount-after-seed'

interface PreviewProps {
  panel?: 'left' | 'right' | 'closed' | 'maximized'
  sidebarOpen?: boolean
  maximizedWindow?: boolean
  glass?: boolean
  width?: number
}

function Preview({ panel = 'closed', sidebarOpen = true, maximizedWindow = false, glass = false, width = 820 }: PreviewProps) {
  const [winMaximized, setWinMaximized] = useState(maximizedWindow)
  const showSidebar = useAppStore((s) => s.showSidebar)
  const side = useActivityPanelStore((s) => s.side)
  const showPanel = useActivityPanelStore((s) => s.showPanel)
  const panelMaximized = useActivityPanelStore((s) => s.maximized)

  // New args restart the fake window un-toggled, set during render.
  const [argsFor, setArgsFor] = useState({ panel, sidebarOpen, maximizedWindow, glass })
  if (argsFor.panel !== panel || argsFor.sidebarOpen !== sidebarOpen || argsFor.maximizedWindow !== maximizedWindow || argsFor.glass !== glass) {
    setArgsFor({ panel, sidebarOpen, maximizedWindow, glass })
    setWinMaximized(maximizedWindow)
  }

  useLayoutEffect(() => {
    const original = window.app
    const root = document.documentElement
    const originalPlatform = root.dataset.platform
    const originalGlass = root.classList.contains('liquid-glass')
    const originalGlassSetting = useAppStore.getState().liquidGlass
    const listeners = new Set<(val: boolean) => void>()
    let currentMax = maximizedWindow
    window.app = new Proxy(original, {
      get: (target, key, receiver) => {
        if (key === 'platform') return 'win32'
        if (key === 'getFullscreen') return async () => false
        if (key === 'onFullscreenChanged') return () => () => {}
        if (key === 'getMaximized') return async () => currentMax
        if (key === 'onMaximizedChanged') {
          return (cb: (val: boolean) => void) => {
            listeners.add(cb)
            return () => { listeners.delete(cb) }
          }
        }
        if (key === 'toggleMaximizeWindow') {
          return async () => {
            currentMax = !currentMax
            setWinMaximized(currentMax)
            listeners.forEach((cb) => cb(currentMax))
          }
        }
        if (key === 'minimizeWindow' || key === 'closeWindow') return async () => {}
        return Reflect.get(target, key, receiver)
      },
    })
    root.dataset.platform = 'win32'
    root.classList.toggle('liquid-glass', glass)
    useAppStore.setState({ showSidebar: sidebarOpen, liquidGlass: glass })
    useActivityPanelStore.setState({ showPanel: panel !== 'closed', side: panel === 'right' ? 'right' : 'left', maximized: panel === 'maximized' })
    return () => {
      window.app = original
      if (originalPlatform === undefined) delete root.dataset.platform
      else root.dataset.platform = originalPlatform
      root.classList.toggle('liquid-glass', originalGlass)
      useAppStore.setState({ liquidGlass: originalGlassSetting })
    }
  }, [panel, sidebarOpen, maximizedWindow, glass])

  const panelOnRight = showPanel && (panelMaximized || side === 'right')
  return (
    <MountAfterSeed>
      <div data-windows-shell-preview data-maximized={winMaximized ? 'true' : 'false'} className="flex h-72 w-full overflow-hidden rounded-lg border border-border bg-sidebar" style={{ maxWidth: width }}>
        {showSidebar && (
          <aside className="flex w-44 shrink-0 flex-col text-xs text-sidebar-foreground">
            <div className="flex h-11 items-center gap-3 pl-3 pr-2">
              <WindowsTitlebarBrand showLayoutControls />
              <LayoutToggle placement="sidebar" />
            </div>
            <div className="p-3 pt-1 text-muted-foreground">Sidebar</div>
          </aside>
        )}
        <div className={cn('relative m-[5px] flex min-w-0 flex-1 overflow-hidden rounded-xl bg-card text-card-foreground', showSidebar && 'ml-0')}>
          {!panelMaximized && (
            <section className="flex min-w-0 flex-1 flex-col text-xs" style={{ order: 1 }}>
              <div className={cn('flex h-10 shrink-0 items-center justify-between border-b border-border px-3 text-muted-foreground', !showSidebar && !(showPanel && side === 'left') && 'pl-12')}>
                <span className="truncate">Open Blender MCP session with a long title for narrow layouts</span>
                {!panelOnRight && <WindowsCaptionControls showDivider />}
              </div>
              <div className="min-h-0 flex-1 p-3">Chat content</div>
            </section>
          )}
          {showPanel && (
            <section className={cn('flex flex-col border-border text-xs', panelMaximized ? 'flex-1' : 'w-2/5', side === 'left' ? 'border-r' : 'border-l')} style={{ order: side === 'left' ? 0 : 2 }}>
              <div className={cn('flex h-10 shrink-0 items-center justify-between border-b border-border px-2 text-muted-foreground', !showSidebar && (panelMaximized || side === 'left') && 'pl-12')}>
                <span>Activity panel</span>
                {panelOnRight && <WindowsCaptionControls showDivider />}
              </div>
              <div className="min-h-0 flex-1 bg-muted/30 p-3">{panelMaximized ? 'Maximized panel' : 'Panel content'}</div>
            </section>
          )}
          <WindowLayoutControls scope="card" onSidebar={showSidebar} />
        </div>
      </div>
    </MountAfterSeed>
  )
}

const meta = {
  title: 'Shell/WindowsCaptionControls',
  component: Preview,
  parameters: { layout: 'padded' },
} satisfies Meta<typeof Preview>
export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {}
export const Maximized: Story = { args: { maximizedWindow: true } }
export const SidebarCollapsed: Story = { args: { sidebarOpen: false } }
export const PanelOnLeft: Story = { args: { panel: 'left' } }
export const PanelOnRight: Story = { args: { panel: 'right' } }
export const PanelMaximized: Story = { args: { panel: 'maximized' } }
export const Glass: Story = { args: { glass: true } }
export const Narrow: Story = { args: { width: 380, sidebarOpen: false } }
