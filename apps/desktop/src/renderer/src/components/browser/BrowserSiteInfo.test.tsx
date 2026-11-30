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

import { SiteInfoMenu, useSiteInfo } from './BrowserSiteInfo'

function SiteInfo({ url }: { url: string }) {
  const info = useSiteInfo('tab-1', url, false)
  return info ? <SiteInfoMenu {...info} /> : null
}

const node = (connectionId: string, label: string, state = 'connected'): EnvironmentListItem => ({
  connectionId,
  environmentId: `env-${connectionId}`,
  label,
  kind: 'remote',
  state,
  endpointProfiles: [],
  capabilities: { loopbackTunnelV1: true },
} as unknown as EnvironmentListItem)

async function renderIcon(url: string) {
  const view = render(<SiteInfo url={url} />)
  // The option list settles after the first read.
  await act(async () => {})
  return view
}

function triggerButton() {
  return screen.getByRole('button', { name: /chat\.browser\.loopbackTarget/ })
}

describe('site-info icon', () => {
  beforeEach(() => {
    environments.items = [node('node-1', 'gcp-dev'), node('node-2', 'Studio Mac', 'disconnected')]
    useBrowserStore.setState({ tabs: {}, insecureHosts: {} })
    useBrowserStore.getState().ensure('tab-1', 'http://localhost:3000', null)
  })

  afterEach(cleanup)

  it('stays out of the address bar for a page that is not on localhost', async () => {
    const { container } = await renderIcon('https://example.com/')
    expect(container.firstChild).toBeNull()
  })

  it('stays out of the address bar when no node offers the tunnel', async () => {
    environments.items = []
    const { container } = await renderIcon('http://localhost:3000/')
    expect(container.firstChild).toBeNull()
  })

  it('shows this computer icon for a local loopback page and moves the tab to a node on select', async () => {
    await renderIcon('http://localhost:3000/')
    expect(triggerButton().getAttribute('aria-label')).toContain('chat.browser.loopbackThisComputer')

    fireEvent.click(triggerButton())
    expect(screen.getByText('chat.browser.loopbackHint')).toBeTruthy()
    expect(screen.getByText('Studio Mac').parentElement?.textContent).toContain('chat.browser.loopbackOffline')
    fireEvent.click(screen.getByRole('button', { name: /gcp-dev/ }))

    expect(useBrowserStore.getState().tabs['tab-1']?.loopbackConnectionId).toBe('node-1')
    expect(triggerButton().getAttribute('aria-label')).toContain('gcp-dev')
  })

  it('keeps showing the node on a public page, and moves the tab back to this computer', async () => {
    useBrowserStore.getState().setLoopbackTarget('tab-1', 'node-1')
    await renderIcon('https://example.com/')
    expect(triggerButton().getAttribute('aria-label')).toContain('gcp-dev')

    fireEvent.click(triggerButton())
    fireEvent.click(screen.getByRole('button', { name: /loopbackThisComputer/ }))
    expect(useBrowserStore.getState().tabs['tab-1']?.loopbackConnectionId).toBeNull()
  })

  it('still shows a target that is no longer offered, so the tab can be moved', async () => {
    useBrowserStore.getState().setLoopbackTarget('tab-1', 'node-gone')
    await renderIcon('http://localhost:3000/')
    expect(triggerButton().getAttribute('aria-label')).toContain('chat.browser.loopbackUnavailable')
  })

  it('puts a certificate warning and the localhost target behind the one icon', async () => {
    useBrowserStore.setState({ insecureHosts: { 'localhost:5898': 'net::ERR_CERT_AUTHORITY_INVALID' } })
    await renderIcon('https://localhost:5898/')
    expect(screen.getAllByRole('button')).toHaveLength(1)
    const label = triggerButton().getAttribute('aria-label')
    expect(label).toContain('chat.browser.insecureTitle')
    expect(label).toContain('chat.browser.loopbackThisComputer')

    fireEvent.click(triggerButton())
    expect(screen.getByText('chat.browser.insecureReasonAuthority')).toBeTruthy()
    expect(screen.getByText('chat.browser.loopbackHint')).toBeTruthy()
  })

  it('shows a certificate warning alone where there is no localhost target', async () => {
    environments.items = []
    useBrowserStore.setState({ insecureHosts: { 'example.com': 'net::ERR_CERT_DATE_INVALID' } })
    await renderIcon('https://example.com/')
    const trigger = screen.getByRole('button', { name: /chat\.browser\.insecureTitle/ })
    expect(trigger.getAttribute('aria-label')).not.toContain('loopbackTarget')

    fireEvent.click(trigger)
    expect(screen.getByText('chat.browser.insecureReasonExpired')).toBeTruthy()
    expect(screen.queryByText('chat.browser.loopbackHint')).toBeNull()
  })
})
