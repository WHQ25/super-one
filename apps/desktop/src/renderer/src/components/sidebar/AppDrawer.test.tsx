/** @vitest-environment jsdom */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { MiniAppEntry } from '@superone/shared/miniapp-types'

const { openWebhooksTab, openAutomationsTab, maximizeActivityPanel, openAppInPanel, getAppSettings, saveAppSettings, appsState } = vi.hoisted(() => ({
  openWebhooksTab: vi.fn(),
  openAutomationsTab: vi.fn(),
  maximizeActivityPanel: vi.fn(),
  openAppInPanel: vi.fn(),
  getAppSettings: vi.fn(async () => ({ miniAppOrder: {} as Record<string, string[]> })),
  saveAppSettings: vi.fn(async () => ({})),
  appsState: {
    apps: [] as MiniAppEntry[],
  },
}))

vi.mock('@/lib/activity/activity-panel-api', () => ({
  AUTOMATIONS_PANEL_ID: 'system-app:automations',
  WEBHOOKS_PANEL_ID: 'system-app:webhooks',
  openWebhooksTab,
  openAutomationsTab,
  maximizeActivityPanel,
}))

vi.mock('@/stores/app', () => ({
  useAppStore: (selector: (s: { currentFolder: string; currentProjectId: string }) => unknown) =>
    selector({ currentFolder: '/tmp/repo', currentProjectId: 'proj-1' }),
}))

vi.mock('@/stores/miniapp', () => ({
  useMiniAppStore: (selector: (s: {
    apps: MiniAppEntry[]
    originHosts: Record<string, string>
    _iconRev: number
    refreshApps: () => void
    openAppInPanel: typeof openAppInPanel
    previewInstall: () => Promise<void>
  }) => unknown) => selector({
    apps: appsState.apps,
    originHosts: { 'notes-app': 'notes-app.0123456789abcdef' },
    _iconRev: 0,
    refreshApps: vi.fn(),
    openAppInPanel,
    previewInstall: vi.fn(async () => {}),
  }),
}))

vi.mock('@/stores/chat', () => ({
  useChatStore: (selector: (s: { setDraftText: () => void }) => unknown) => selector({ setDraftText: vi.fn() }),
}))

vi.mock('@/components/miniapp/InstallPermissionDialog', () => ({
  InstallPermissionDialog: () => null,
}))

vi.mock('./GlobalMcpAppsSection', () => ({
  GlobalMcpAppsSection: () => null,
}))

vi.mock('@/components/mcp-apps/entrypoint-apps', () => ({
  loadGlobalMcpAppEntrypoints: vi.fn(async () => {}),
  useVisibleMcpAppEntrypoints: () => ({ entrypoints: [] }),
}))

import { AppDrawer } from './AppDrawer'

const SAMPLE_MINI_APP: MiniAppEntry = {
  id: 'notes-app',
  installDir: '/tmp/notes-app',
  manifest: {
    name: 'Notes',
    version: '1.0.0',
    entry: 'index.html',
    logo: 'icon.png',
    description: 'Quick notes',
  },
} as unknown as MiniAppEntry

describe('AppDrawer built-in apps', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    appsState.apps = [SAMPLE_MINI_APP]
    getAppSettings.mockResolvedValue({ miniAppOrder: { 'proj-1': ['notes-app', 'system-app:automations', 'system-app:webhooks'] } })
    const win = window as unknown as { app: Record<string, unknown> }
    win.app = {
      ...(win.app ?? {}),
      getAppSettings,
      saveAppSettings,
    }
  })

  afterEach(() => {
    cleanup()
  })

  it('shows built-in image icons in the collapsed stack and respects miniAppOrder', async () => {
    const { container } = render(<AppDrawer />)
    await waitFor(() => {
      const imgs = [...container.querySelectorAll('img')]
      expect(imgs).toHaveLength(3)
      expect(imgs[0]?.getAttribute('src')).toBe('superone-app://notes-app.0123456789abcdef/icon.png')
      expect(imgs[1]?.getAttribute('src')).toContain('automations-app-icon')
      expect(imgs[2]?.getAttribute('src')).toContain('webhooks-app-icon')
    })
    expect(screen.getByText('3 Apps')).toBeInTheDocument()
  })

  it('renders built-in and installed apps in one sortable ordered list and opens them', async () => {
    render(<AppDrawer />)
    await waitFor(() => expect(getAppSettings).toHaveBeenCalled())
    fireEvent.click(screen.getByText('3 Apps'))

    const notes = await screen.findByText('Notes')
    const automations = screen.getByText('Automations')
    const webhooks = screen.getByText('Webhooks')

    expect(notes.compareDocumentPosition(automations) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(automations.compareDocumentPosition(webhooks) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    fireEvent.click(webhooks)
    expect(openWebhooksTab).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByText('3 Apps'))
    fireEvent.click(await screen.findByText('Automations'))
    expect(openAutomationsTab).toHaveBeenCalledTimes(1)
  })
})
