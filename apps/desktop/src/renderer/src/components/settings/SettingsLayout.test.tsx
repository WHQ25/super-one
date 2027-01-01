/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/stores/app'
import { SettingsLayout } from './SettingsLayout'
import { SettingsProjectSelector } from './SettingsTargetMenu'

vi.mock('@/lib/analytics', () => ({ shutdownAnalytics: vi.fn(), startAnalytics: vi.fn() }))
vi.mock('./pages/ProvidersPage', () => ({ ProvidersPage: () => null }))
vi.mock('./pages/RemotePage', () => ({ RemotePage: () => <div>Remote Control Content</div> }))
vi.mock('./pages/AppsSettingsPage', () => ({ AppsSettingsPage: () => null }))
vi.mock('./pages/AppearancePage', () => ({ AppearancePage: () => null }))
vi.mock('./pages/BrowserSettingsPage', () => ({ BrowserSettingsPage: () => null }))
vi.mock('./pages/ComputerUseSettingsPage', () => ({ ComputerUseSettingsPage: () => null }))
vi.mock('./pages/HarnessesSettingsPage', () => ({ HarnessesSettingsPage: () => <div>Harness Content</div> }))
vi.mock('./pages/TerminalSettingsPage', () => ({ TerminalSettingsPage: () => null }))
vi.mock('./providers/DefaultProviderRow', () => ({ DefaultProviderRow: () => null }))
vi.mock('./NotificationSettingsSection', () => ({ NotificationSettingsSection: () => null }))
vi.mock('./JevFastLoopSetting', () => ({ JevFastLoopSetting: () => null }))
vi.mock('./DoubaoVoiceSetting', () => ({ DoubaoVoiceSetting: () => null }))
vi.mock('@/hooks/useProviderScopeSync', () => ({ useProviderScopeSync: () => {} }))
vi.mock('@/lib/environment-list', () => ({
  getCachedEnvironmentItems: () => null,
  loadEnvironmentItems: () => Promise.resolve([
    { connectionId: 'local', environmentId: 'local', label: 'This Mac', kind: 'local', state: 'connected' },
    { connectionId: 'node-1', environmentId: 'env-1', label: 'Build Box', kind: 'remote', state: 'connected' },
    { connectionId: 'desk-2', environmentId: 'env-2', label: 'Studio', kind: 'remote', state: 'connected', installationProfile: 'local-electron' },
    { connectionId: 'mesh-a', environmentId: 'env-3', label: 'Shared ← Studio', kind: 'remote', state: 'connected', meshOnly: true, manageable: false },
    { connectionId: 'mesh-b', environmentId: 'env-4', label: 'Managed ← Studio', kind: 'remote', state: 'connected', meshOnly: true, manageable: true },
  ]),
  subscribeEnvironmentList: () => () => {},
}))
vi.mock('@/hooks/use-host-projects', () => ({
  useHostProjects: ({ connectionId }: { connectionId: string }) => ({
    connectionId,
    isLocal: connectionId === 'local',
    projects: connectionId === 'local' ? [] : [{ id: 'p1', path: 'remote:node-1:/work/app', name: 'app', addedAt: '', lastOpened: '' }],
    loading: false,
    error: null,
    refresh: () => {},
  }),
}))

beforeEach(() => {
  useAppStore.setState({
    settingsTab: 'app-settings',
    defaultLaunchPreapprovalEnabled: false,
    experimentalRemoteNodesEnabled: false,
    experimentalMeshEnabled: false,
    settingsTarget: { connectionId: 'local', projectPath: null },
  })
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

describe('settings target', () => {
  it('shows only remote-capable pages for a remote machine', async () => {
    useAppStore.setState({ experimentalRemoteNodesEnabled: true, settingsTab: 'app-settings' })
    render(<SettingsLayout />)
    fireEvent.pointerDown(await screen.findByRole('button', { name: 'Machine' }), { button: 0, ctrlKey: false })
    // Another desktop is configured in its own window, not from here.
    expect(await screen.findByRole('menuitem', { name: 'Build Box' })).toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: 'Studio' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Build Box' }))

    await waitFor(() => expect(useAppStore.getState().settingsTarget.connectionId).toBe('node-1'))
    expect(screen.getByRole('button', { name: 'AI Provider' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Harnesses' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'General' })).not.toBeInTheDocument()
    expect(screen.queryByRole('switch', { name: 'Pre-approve default launches' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Project' })).not.toBeInTheDocument()
  })

  it('hides the machine menu until remote nodes are on', async () => {
    render(<SettingsLayout />)
    expect(await screen.findByRole('switch', { name: 'Pre-approve default launches' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Machine' })).not.toBeInTheDocument()
  })

  it('says why a machine shared without admin access shows no settings, and opens one shared with it', async () => {
    useAppStore.setState({ experimentalMeshEnabled: true, settingsTab: 'harnesses', settingsTarget: { connectionId: 'mesh-a', projectPath: null } })
    render(<SettingsLayout />)
    expect(await screen.findByText('This computer cannot manage the settings of Shared ← Studio')).toBeInTheDocument()
    expect(screen.getByText(/Device & Access Admin/)).toBeInTheDocument()
    expect(screen.queryByText('Harness Content')).not.toBeInTheDocument()

    act(() => useAppStore.getState().setSettingsHost('mesh-b'))
    expect(await screen.findByText('Harness Content')).toBeInTheDocument()
    expect(useAppStore.getState().settingsTarget.connectionId).toBe('mesh-b')
  })

  it('picks a project on the target machine without switching the open project', async () => {
    useAppStore.setState({ currentFolder: '/Users/dev/open', settingsTarget: { connectionId: 'node-1', projectPath: null } })
    render(<SettingsProjectSelector />)
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Project' }), { button: 0, ctrlKey: false })
    fireEvent.click(await screen.findByRole('menuitem', { name: 'app' }))
    expect(useAppStore.getState().settingsTarget).toEqual({ connectionId: 'node-1', projectPath: 'remote:node-1:/work/app' })
    expect(useAppStore.getState().currentFolder).toBe('/Users/dev/open')
  })

  it('returns to this machine when the targeted node goes away', async () => {
    useAppStore.setState({ experimentalRemoteNodesEnabled: false, settingsTarget: { connectionId: 'node-1', projectPath: null } })
    render(<SettingsLayout />)
    await waitFor(() => expect(useAppStore.getState().settingsTarget.connectionId).toBe('local'))
  })
})
