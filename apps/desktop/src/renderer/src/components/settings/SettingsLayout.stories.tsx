import type { Meta, StoryObj } from '@storybook/react-vite'
import type { ReactElement } from 'react'
import { DEFAULT_NOTIFICATION_SETTINGS } from '@superone/shared/notifications'
import { mockIpc } from '../../../../../.storybook/mock-ipc'
import { useAppStore } from '@/stores/app'
import { SettingsLayout } from './SettingsLayout'

const GB = 1024 ** 3

let appSettings: Record<string, unknown> = {
  analyticsEnabled: true,
  powerMode: 'system',
  notifications: DEFAULT_NOTIFICATION_SETTINGS,
  jevFastLoopEnabled: false,
}

/** Mocks every story in this file uses; registered per story because the preview resets them. */
function mockStoryIpc(): void {
  mockIpc('app', 'getAppSettings', async () => ({ ...appSettings }))
  mockIpc('app', 'saveAppSettings', async (patch: unknown) => {
    appSettings = { ...appSettings, ...(patch as Record<string, unknown>) }
    return { ...appSettings }
  })
  mockIpc('app', 'getJevApiKeyStatus', async () => ({ configured: false, masked: '' }))
  mockIpc('app', 'getSyncZoneUsage', async () => ({
    root: '/Users/dev/Library/Application Support/SuperOne/sync',
    totalBytes: 3.2 * GB,
    sessionCount: 42,
    adhocBytes: 0,
    pendingBytes: 0,
    reclaimable: { sessions: 0, bytes: 0 },
    failedHandoffs: { files: 0, bytes: 0, lastError: null },
    needsRedelivery: { files: 0, bytes: 0 },
  }))
  mockIpc('app', 'getStorageInventory', async () => ({
    nodeEvents: { rows: 0, retentionFloor: '0', lastCompactAt: null, lastFreedBytes: null },
    categories: [
      { id: 'chat-database', bytes: 5 * GB, path: '/Users/dev/Library/Application Support/SuperOne/superone.db', actions: ['reveal'] },
      { id: 'browser-http-cache', bytes: 0, actions: ['clear-browser-http-cache'] },
      { id: 'browser-code-cache', bytes: 0, actions: ['clear-browser-code-cache'] },
      { id: 'browser-site-data', bytes: 0, actions: ['clear-browser-site-data'] },
      { id: 'node-event-log', bytes: 0, actions: ['compact-node-events'] },
      { id: 'sync-attachments', bytes: 0, actions: ['clear-sync-attachments'] },
      { id: 'sync-media', bytes: 0, actions: ['clear-sync-media'] },
      { id: 'app-cache', bytes: 0, actions: ['clear-app-cache'] },
      { id: 'logs', bytes: 0, actions: ['clear-logs'] },
    ],
  }))
  mockIpc('app', 'applyStorageAction', async (action: unknown) => ({ action, removedBytes: 0 }))
  mockIpc('app', 'revealFile', async () => undefined)
  mockIpc('app', 'checkForUpdates', async () => undefined)
  mockIpc('app', 'listPlatforms', async () => [])
  mockIpc('app', 'listCredentials', async () => [])
  mockIpc('app', 'listBindings', async () => [])
  mockIpc('app', 'getMediaServerPort', async () => 18080)
  mockIpc('app', 'getMeshDevicesView', async () => ({
    inMesh: true,
    meshId: 'mesh-owner-key-0001',
    selfKey: 'self-key',
    isOwner: true,
    isAdmin: true,
    disabledCapabilities: [],
    roster: [{ id: 'desk', key: 'self-key', name: 'Studio', kind: 'desktop', presence: 'online', entry: true, owner: true, admin: true }],
    grants: [],
    dictation: [
      { id: 'local', name: 'Studio', kind: 'local', available: true },
      { id: 'phone', name: 'Phone', kind: 'member', available: false, reason: 'grant removed' },
    ],
  }))
  mockIpc('app', 'listPairedDevices', async () => [])
  mockIpc('app', 'listNodeHostControllers', async () => [])
  mockIpc('app', 'getHostname', async () => 'studio.local')
  mockIpc('app', 'getRelayStatus', async () => true)
  mockIpc('app', 'getLanStatus', async () => true)
}

function seed(patch: Partial<ReturnType<typeof useAppStore.getState>>) {
  return (Story: () => ReactElement) => {
    useAppStore.setState({
      settingsTab: 'app-settings',
      defaultLaunchPreapprovalEnabled: false,
      experimentalMeshEnabled: false,
      appVersion: '0.71.2',
      appVariant: 'stable',
      alphaDownloadUrl: 'https://example.com/alpha',
      updateStatus: 'idle',
      ...patch,
    })
    return <Story />
  }
}

const meta: Meta<typeof SettingsLayout> = {
  title: 'Settings/Layout',
  beforeEach: mockStoryIpc,
  component: SettingsLayout,
  parameters: { layout: 'fullscreen' },
  decorators: [
    (Story) => (
      <div className="flex h-[860px] bg-background text-foreground">
        <Story />
      </div>
    ),
  ],
}

export default meta
type Story = StoryObj<typeof SettingsLayout>

/** Grouped sidebar with the General page: every group is one tinted card with inset dividers. */
export const General: Story = { decorators: [seed({})] }

/** Experimental section with default launch pre-approval on. */
export const DefaultLaunchPreapprovalOn: Story = { decorators: [seed({ defaultLaunchPreapprovalEnabled: true })] }

/** An update mid-download puts a progress bar under the update row. */
export const UpdateDownloading: Story = {
  decorators: [seed({ updateStatus: 'downloading', updateVersion: '0.72.0', updateProgress: 42 })],
}

/** The sidebar keeps its width and the content column shrinks. */
export const Narrow: Story = {
  decorators: [seed({}), (Story) => <div className="flex w-[720px]"><Story /></div>],
}

export const Devices: Story = { decorators: [seed({ settingsTab: 'remote', experimentalMeshEnabled: true })] }
