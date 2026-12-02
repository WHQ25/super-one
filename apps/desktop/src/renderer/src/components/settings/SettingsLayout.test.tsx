/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/stores/app'
import { SettingsLayout } from './SettingsLayout'

vi.mock('@/lib/analytics', () => ({ shutdownAnalytics: vi.fn(), startAnalytics: vi.fn() }))
vi.mock('./pages/ProvidersPage', () => ({ ProvidersPage: () => null }))
vi.mock('./pages/RemotePage', () => ({ RemotePage: () => <div>Remote Control Content</div> }))
vi.mock('./pages/AppsSettingsPage', () => ({ AppsSettingsPage: () => null }))
vi.mock('./pages/AppearancePage', () => ({ AppearancePage: () => null }))
vi.mock('./pages/BrowserSettingsPage', () => ({ BrowserSettingsPage: () => null }))
vi.mock('./pages/ComputerUseSettingsPage', () => ({ ComputerUseSettingsPage: () => null }))
vi.mock('./pages/HarnessesSettingsPage', () => ({ HarnessesSettingsPage: () => null }))
vi.mock('./pages/TerminalSettingsPage', () => ({ TerminalSettingsPage: () => null }))
vi.mock('./providers/DefaultProviderRow', () => ({ DefaultProviderRow: () => null }))
vi.mock('./NotificationSettingsSection', () => ({ NotificationSettingsSection: () => null }))
vi.mock('./JevFastLoopSetting', () => ({ JevFastLoopSetting: () => null }))
vi.mock('./DoubaoVoiceSetting', () => ({ DoubaoVoiceSetting: () => null }))

beforeEach(() => {
  useAppStore.setState({ settingsTab: 'app-settings', defaultLaunchPreapprovalEnabled: false })
  Object.assign(window.app, { getAppSettings: vi.fn().mockResolvedValue({ analyticsEnabled: true, powerMode: 'system' }), saveAppSettings: vi.fn() })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); Reflect.deleteProperty(window.app, 'getAppSettings'); Reflect.deleteProperty(window.app, 'saveAppSettings') })

describe('default launch pre-approval setting', () => {
  it('persists the switch', async () => {
    const save = vi.mocked(window.app.saveAppSettings).mockResolvedValue({ defaultLaunchPreapprovalEnabled: true } as never)
    render(<SettingsLayout />)
    const toggle = await screen.findByRole('switch', { name: 'Pre-approve default launches' })
    await waitFor(() => expect(toggle).not.toBeDisabled())
    fireEvent.click(toggle)
    await waitFor(() => expect(useAppStore.getState().defaultLaunchPreapprovalEnabled).toBe(true))
    expect(save).toHaveBeenCalledWith({ defaultLaunchPreapprovalEnabled: true })
  })

  it('routes stale devices tab into unified Remote Control', async () => {
    useAppStore.setState({ settingsTab: 'devices' as never, experimentalMeshEnabled: true })
    render(<SettingsLayout />)
    expect(screen.queryByRole('button', { name: 'Devices' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Remote Control' })).toBeInTheDocument()
    await screen.findByText('Remote Control Content')
  })

  it('keeps the setting off when saving the switch fails', async () => {
    vi.mocked(window.app.saveAppSettings).mockRejectedValue(new Error('Cannot save'))
    render(<SettingsLayout />)
    const toggle = await screen.findByRole('switch', { name: 'Pre-approve default launches' })
    await waitFor(() => expect(toggle).not.toBeDisabled())
    fireEvent.click(toggle)
    await waitFor(() => expect(window.app.saveAppSettings).toHaveBeenCalled())
    expect(useAppStore.getState().defaultLaunchPreapprovalEnabled).toBe(false)
  })

  it('falls back to General for a stale Agent Profiles tab', async () => {
    useAppStore.setState({ settingsTab: 'agent-profiles' as never })
    render(<SettingsLayout />)
    expect(await screen.findByRole('switch', { name: 'Pre-approve default launches' })).toBeInTheDocument()
  })
})
