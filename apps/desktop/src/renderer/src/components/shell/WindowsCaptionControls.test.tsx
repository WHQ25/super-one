/** @vitest-environment jsdom */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { WindowsCaptionControls } from './WindowsCaptionControls'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.hoisted(() => { Object.assign(window.app, { platform: 'win32' }) })

const originalApp = window.app

function mockWindowApp(overrides: Record<string, unknown>): void {
  window.app = new Proxy(originalApp, {
    get: (target, key, receiver) => key in overrides ? overrides[key as string] : Reflect.get(target, key, receiver),
  })
}

describe('WindowsCaptionControls', () => {
  const minimizeWindow = vi.fn(async () => {})
  const toggleMaximizeWindow = vi.fn(async () => {})
  const closeWindow = vi.fn(async () => {})
  let maximizedListener: ((maximized: boolean) => void) | null = null

  beforeEach(() => {
    minimizeWindow.mockClear()
    toggleMaximizeWindow.mockClear()
    closeWindow.mockClear()
    maximizedListener = null
    mockWindowApp({
      platform: 'win32',
      getFullscreen: async () => false,
      onFullscreenChanged: () => () => {},
      getMaximized: async () => false,
      onMaximizedChanged: (cb: (maximized: boolean) => void) => {
        maximizedListener = cb
        return () => { maximizedListener = null }
      },
      minimizeWindow,
      toggleMaximizeWindow,
      closeWindow,
    })
  })

  afterEach(() => {
    cleanup()
    window.app = originalApp
  })

  it('renders minimize, maximize, and close buttons on win32 and invokes window IPCs', () => {
    render(<WindowsCaptionControls showDivider />)
    fireEvent.click(screen.getByRole('button', { name: 'tooltips.minimizeWindow' }))
    fireEvent.click(screen.getByRole('button', { name: 'tooltips.maximizeWindow' }))
    fireEvent.click(screen.getByRole('button', { name: 'tooltips.closeWindow' }))
    expect(minimizeWindow).toHaveBeenCalledOnce()
    expect(toggleMaximizeWindow).toHaveBeenCalledOnce()
    expect(closeWindow).toHaveBeenCalledOnce()
  })

  it('switches maximize button label to restore when window is maximized', () => {
    render(<WindowsCaptionControls />)
    expect(screen.getByRole('button', { name: 'tooltips.maximizeWindow' })).toBeVisible()
    act(() => { maximizedListener?.(true) })
    expect(screen.getByRole('button', { name: 'tooltips.restoreWindow' })).toBeVisible()
    act(() => { maximizedListener?.(false) })
    expect(screen.getByRole('button', { name: 'tooltips.maximizeWindow' })).toBeVisible()
  })

  it.each(['darwin', 'linux'])('renders nothing on %s', (platform) => {
    mockWindowApp({ platform })
    const { container } = render(<WindowsCaptionControls />)
    expect(container.querySelector('[data-windows-caption-controls]')).not.toBeInTheDocument()
  })
})
