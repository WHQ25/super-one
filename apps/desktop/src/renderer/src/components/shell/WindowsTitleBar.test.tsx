/** @vitest-environment jsdom */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { useAppStore } from '@/stores/app'
import { useActivityPanelStore } from '@/stores/activity-panel'
import { LayoutToggle, WindowLayoutControls } from '../coding/LayoutToggle'
import { ActivityHeaderPrefix } from '../activity/ActivityHeaderPrefix'
import { WindowsTitleBar } from './WindowsTitleBar'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('@/hooks/useWindowChromeSync', () => ({ useWindowChromeSync: () => {} }))
vi.hoisted(() => { Object.assign(window.app, { platform: 'win32' }) })

const originalApp = window.app

function setPlatform(platform: string): void {
  window.app = new Proxy(originalApp, {
    get: (target, key, receiver) => key === 'platform' ? platform
      : key === 'getFullscreen' ? async () => false
      : key === 'onFullscreenChanged' ? () => () => {}
      : key === 'getMaximized' ? async () => false
      : key === 'onMaximizedChanged' ? () => () => {}
      : Reflect.get(target, key, receiver),
  })
}

describe('Windows title bar and layout controls', () => {
  beforeEach(() => {
    setPlatform('win32')
    useAppStore.setState({ showSidebar: true })
    useActivityPanelStore.setState({ showPanel: true, side: 'left', maximized: false })
  })

  afterEach(() => {
    cleanup()
    window.app = originalApp
  })

  it('renders brand and compact caption controls for non-main views', () => {
    const { container } = render(<WindowsTitleBar />)
    const titleBar = container.querySelector('[data-windows-titlebar]') as HTMLElement
    expect(titleBar).not.toBeNull()
    expect(screen.getByAltText('SuperOne')).toBeVisible()
    expect(within(titleBar).getByRole('button', { name: 'tooltips.minimizeWindow' })).toBeVisible()
    expect(within(titleBar).getByRole('button', { name: 'tooltips.maximizeWindow' })).toBeVisible()
    expect(within(titleBar).getByRole('button', { name: 'tooltips.closeWindow' })).toBeVisible()
    expect(within(titleBar).queryByRole('button', { name: 'tooltips.toggleSidebar' })).not.toBeInTheDocument()
  })

  it('hosts sidebar controls in the sidebar when open and in the card overlay when collapsed', () => {
    const { container, rerender } = render(<>
      <LayoutToggle placement="sidebar" />
      <WindowLayoutControls scope="card" onSidebar />
      <ActivityHeaderPrefix />
    </>)
    expect(container.querySelector('[data-window-layout-controls]')).not.toBeInTheDocument()
    expect(container.querySelector('[data-activity-controls-spacer]')).not.toBeInTheDocument()
    const sidebar = screen.getByRole('button', { name: 'tooltips.toggleSidebar' })
    expect(sidebar).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(sidebar)
    expect(useAppStore.getState().showSidebar).toBe(false)

    rerender(<>
      <WindowLayoutControls scope="card" onSidebar={false} />
      <ActivityHeaderPrefix />
    </>)
    expect(container.querySelector('[data-window-layout-controls]')).toBeInTheDocument()
    expect(container.querySelector('[data-activity-controls-spacer]')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'tooltips.moveChatLeft' }))
    expect(useActivityPanelStore.getState().side).toBe('right')
  })

  it.each([
    { showPanel: true, maximized: true },
    { showPanel: false, maximized: false },
  ])('hides the side switch when it has no docked panel: %j', (state) => {
    render(<LayoutToggle placement="sidebar" />)
    act(() => useActivityPanelStore.setState(state))
    expect(screen.getAllByRole('button')).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'tooltips.toggleSidebar' })).toBeVisible()
  })

  it.each(['darwin', 'linux'])('omits WindowsTitleBar on %s while retaining LayoutToggle', (platform) => {
    setPlatform(platform)
    const { container } = render(<><WindowsTitleBar /><LayoutToggle /></>)
    expect(container.querySelector('[data-windows-titlebar]')).not.toBeInTheDocument()
    expect(screen.getAllByRole('button')).toHaveLength(2)
  })
})
