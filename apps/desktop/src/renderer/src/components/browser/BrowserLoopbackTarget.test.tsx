/** @vitest-environment jsdom */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { EnvironmentListItem } from '@superone/shared/environment'
import { useBrowserStore } from '@/stores/browser'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}))

const environments = vi.hoisted(() => ({ items: [] as unknown[] }))
vi.mock('@/lib/environment-list', () => ({
  getCachedEnvironmentItems: () => environments.items,
  loadEnvironmentItems: async () => environments.items,
  subscribeEnvironmentList: () => () => {},
}))

import { BrowserLoopbackTarget } from './BrowserLoopbackTarget'

const node = (connectionId: string, label: string, state = 'connected'): EnvironmentListItem => ({
  connectionId,
  environmentId: `env-${connectionId}`,
  label,
  kind: 'remote',
  state,
  endpointProfiles: [],
  capabilities: { loopbackTunnelV1: true },
} as unknown as EnvironmentListItem)

async function renderChip(url: string) {
  const view = render(<BrowserLoopbackTarget browserId="tab-1" url={url} />)
  // The option list settles after the first read.
  await act(async () => {})
  return view
}

/** Radix opens the menu from the keyboard without pointer capture, which jsdom lacks. */
function openMenu() {
  fireEvent.keyDown(screen.getByRole('button'), { key: 'Enter' })
}

describe('BrowserLoopbackTarget', () => {
  beforeEach(() => {
    environments.items = [node('node-1', 'gcp-dev'), node('node-2', 'Studio Mac', 'disconnected')]
    useBrowserStore.setState({ tabs: {} })
    useBrowserStore.getState().ensure('tab-1', 'http://localhost:3000', null)
  })

  afterEach(cleanup)

  it('stays out of the address bar for a page that is not on localhost', async () => {
    const { container } = await renderChip('https://example.com/')
    expect(container.firstChild).toBeNull()
  })

  it('stays out of the address bar when no node offers the tunnel', async () => {
    environments.items = []
    const { container } = await renderChip('http://localhost:3000/')
    expect(container.firstChild).toBeNull()
  })

  it('shows this computer for a local loopback page and moves the tab to a node on select', async () => {
    await renderChip('http://localhost:3000/')
    expect(screen.getByRole('button').textContent).toContain('chat.browser.loopbackThisComputer')

    openMenu()
    expect(screen.getByText('Studio Mac').parentElement?.textContent).toContain('chat.browser.loopbackOffline')
    fireEvent.click(screen.getByText('gcp-dev'))

    expect(useBrowserStore.getState().tabs['tab-1']?.loopbackConnectionId).toBe('node-1')
    expect(screen.getByRole('button').textContent).toContain('gcp-dev')
  })

  it('keeps showing the node on a public page, and moves the tab back to this computer', async () => {
    useBrowserStore.getState().setLoopbackTarget('tab-1', 'node-1')
    await renderChip('https://example.com/')
    expect(screen.getByRole('button').textContent).toContain('gcp-dev')

    openMenu()
    fireEvent.click(screen.getByRole('menuitem', { name: /loopbackThisComputer/ }))
    expect(useBrowserStore.getState().tabs['tab-1']?.loopbackConnectionId).toBeNull()
  })

  it('still shows a target that is no longer offered, so the tab can be moved', async () => {
    useBrowserStore.getState().setLoopbackTarget('tab-1', 'node-gone')
    await renderChip('http://localhost:3000/')
    expect(screen.getByRole('button').textContent).toContain('chat.browser.loopbackUnavailable')
  })
})
