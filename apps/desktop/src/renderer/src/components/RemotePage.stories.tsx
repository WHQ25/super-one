import type { Meta, StoryObj } from '@storybook/react-vite'
import i18n from 'i18next'
import { expect, userEvent, within } from 'storybook/test'
import type { NodeHostController, PairedDevice } from '@superone/shared/agent-types'
import { mockIpc } from '../../../../.storybook/mock-ipc'
import { useAppStore } from '@/stores/app'
import { RemotePage } from './RemotePage'
import { ENVIRONMENT_ITEMS, mockEnvironmentApi } from './settings/environments/story-fixtures'
import { STABLE_DOWNLOADS } from './settings/mobile-app-download-fixtures'
import { withWidth } from '@/components/story-helpers'

type Params = {
  devices?: PairedDevice[]
  enabled?: boolean
  relay?: boolean
  lan?: boolean
  expireOnMount?: boolean
  remoteNodes?: boolean
  /** Desktops that run tasks on this computer (needs remoteNodes). */
  controllers?: NodeHostController[]
}

const day = (offset: number) => new Date(Date.now() - offset * 86_400_000).toISOString()

const DEVICES: PairedDevice[] = [
  { id: 'iphone', name: 'Hangqi’s iPhone', pairedAt: day(30), lastSeenAt: day(0), online: true, transport: 'relay', enabled: true },
  { id: 'pixel', name: 'Google Pixel 8', pairedAt: day(60), lastSeenAt: day(9), online: false, enabled: false },
  { id: 'ipad', name: 'iPad Pro with a remarkably long device name that has to truncate', pairedAt: day(90), lastSeenAt: null, online: false, enabled: true },
]

let codeReceived: ((payload: { deviceName: string }) => void) | null = null

const meta: Meta<typeof RemotePage> = {
  title: 'Settings/Remote',
  component: RemotePage,
  parameters: { layout: 'fullscreen' },
  beforeEach: ({ parameters }) => {
    const p = parameters as Params
    let devices = p.devices ?? []
    mockIpc('app', 'listPairedDevices', async () => devices)
    mockIpc('app', 'removePairedDevice', async (id: unknown) => { devices = devices.filter((d) => d.id !== id) })
    mockIpc('app', 'getHostname', async () => 'hangqi-mbp.local')
    mockIpc('app', 'getRelayStatus', async () => p.relay ?? true)
    mockIpc('app', 'getLanStatus', async () => p.lan ?? false)
    mockIpc('app', 'saveRemoteConfig', async () => undefined)
    mockIpc('app', 'startPairing', async () => ({ channelId: 'c0ffee', tempKeyHex: 'ab'.repeat(16), relayUrl: 'wss://relay.superone.dev' }))
    mockIpc('app', 'cancelPairing', async () => undefined)
    mockIpc('app', 'listNodeHostControllers', async () => p.controllers ?? [])
    mockIpc('app', 'getNodeHostStatus', async () => (p.controllers?.length
      ? { running: true, url: 'http://hangqi-mbp.local:7791', environmentId: 'env-1', error: null }
      : { running: false, url: null, environmentId: null, error: null }))
    mockIpc('app', 'confirmPairing', async () => undefined)
    mockIpc('app', 'getMobileAppDownloads', async () => STABLE_DOWNLOADS)
    mockIpc('app', 'onPairingCodeReceived', (cb: unknown) => {
      codeReceived = cb as typeof codeReceived
      return () => { codeReceived = null }
    })
    mockIpc('app', 'onPairingExpired', (cb: unknown) => {
      const timer = p.expireOnMount ? setTimeout(cb as () => void, 0) : undefined
      return () => clearTimeout(timer)
    })
    const previous = useAppStore.getState()
    useAppStore.setState({
      remoteConfig: { enabled: p.enabled ?? true, masterSecret: 'secret', deviceId: 'device-1', relayUrl: 'wss://relay.superone.dev' },
      experimentalRemoteNodesEnabled: p.remoteNodes ?? false,
    })
    const restoreEnvironment = mockEnvironmentApi(ENVIRONMENT_ITEMS)
    return () => {
      restoreEnvironment()
      useAppStore.setState({ remoteConfig: previous.remoteConfig, experimentalRemoteNodesEnabled: previous.experimentalRemoteNodesEnabled })
    }
  },
  decorators: [
    (Story) => (
      <div className="h-[860px] overflow-y-auto bg-background text-foreground">
        <Story />
      </div>
    ),
  ],
}

export default meta
type Story = StoryObj<typeof RemotePage>

/** Remote control on, nothing paired yet: the Mobile App install codes start open. */
export const Unpaired: Story = {
  play: async ({ canvasElement }) => {
    const copy = await within(canvasElement).findAllByRole('button', { name: i18n.t('settings.remote.thisDevice.mobileApp.copyLink') })
    await expect(copy).toHaveLength(2)
  },
}

/** Remote control off: pairing is disabled. */
export const Disabled: Story = { parameters: { enabled: false, relay: false } }

/** Phones: online, last seen, never connected, long name. Mobile App starts collapsed. */
export const PairedWithDevices: Story = {
  parameters: { devices: DEVICES, lan: true },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await canvas.findByText(DEVICES[0]!.name)
    const header = canvas.getByRole('button', { name: new RegExp(i18n.t('settings.remote.thisDevice.mobileApp.title')) })
    await expect(header).toHaveAttribute('aria-expanded', 'false')
  },
}

/** Phones paired before per-device channel keys: they show Re-pair Required instead of a last-seen date. */
export const NeedsRepair: Story = {
  parameters: {
    devices: [
      DEVICES[0]!,
      { id: 'old-iphone', name: 'Old iPhone paired before the update', pairedAt: day(200), lastSeenAt: day(3), online: false, enabled: true, needsRepair: true },
      { id: 'old-pixel', name: 'Pixel 6', pairedAt: day(400), lastSeenAt: null, online: false, enabled: true, needsRepair: true },
    ],
  },
  play: async ({ canvasElement }) => {
    const labels = await within(canvasElement).findAllByText(i18n.t('resources.remote.needsRepair'))
    await expect(labels).toHaveLength(2)
    await expect(labels[0]).toHaveAttribute('title', i18n.t('resources.remote.needsRepairHint'))
  },
}

/** Scanning step: Pair New Phone (+) opens the QR in a dialog. */
export const WaitingForScan: Story = {
  play: async ({ canvasElement }) => {
    await userEvent.click(await within(canvasElement).findByRole('button', { name: i18n.t('resources.remote.pairNewPhone') }))
    await expect(
      await within(canvasElement.ownerDocument.body).findByRole('dialog', { name: i18n.t('resources.remote.pairNewPhone') }),
    ).toBeInTheDocument()
  },
}

/** The phone scanned and sent its name: the dialog asks for the 6-digit code. */
export const WaitingForCode: Story = {
  play: async ({ canvasElement }) => {
    await userEvent.click(await within(canvasElement).findByRole('button', { name: i18n.t('resources.remote.pairNewPhone') }))
    const dialog = within(await within(canvasElement.ownerDocument.body).findByRole('dialog'))
    await dialog.findByRole('button', { name: i18n.t('common.cancel') })
    codeReceived?.({ deviceName: 'iPhone' })
    await expect(await dialog.findByLabelText(i18n.t('resources.remote.stepCode'))).toBeInTheDocument()
  },
}

/** The pairing session expired: the error sits in the Mobile card. */
export const PairingExpired: Story = {
  parameters: { devices: DEVICES.slice(0, 1), expireOnMount: true },
  play: async ({ canvasElement }) => {
    await expect(await within(canvasElement).findByText(i18n.t('resources.remote.sessionExpired'))).toBeInTheDocument()
  },
}

/** Experimental remote nodes on: the header switches to "Control other devices". */
export const OtherDevices: Story = {
  parameters: { remoteNodes: true },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await userEvent.click(await canvas.findByRole('tab', { name: i18n.t('settings.remote.tabs.otherDevices') }))
    await expect(await canvas.findByText('build-box')).toBeInTheDocument()
  },
}

/** Experimental remote nodes on: the desktops that run tasks on this computer. */
export const DesktopControllers: Story = {
  parameters: {
    remoteNodes: true,
    devices: DEVICES,
    controllers: [{ id: 'c1', label: 'Studio MacBook Pro', pairedAt: Date.now() - 12 * 86_400_000, lastUsedAt: Date.now(), enabled: true, platform: 'darwin', path: 'lan' }],
  },
}

export const Narrow: Story = {
  parameters: { devices: DEVICES, remoteNodes: true },
  decorators: [withWidth(520)],
}
