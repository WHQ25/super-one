/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MeshDevicesSnapshot } from '@superone/shared/mesh/devices-view'
import { useAppStore } from '@/stores/app'
import { UnifiedMeshRemotePage } from './UnifiedMeshRemotePage'

vi.mock('../settings/MobileAppDownloadSection', () => ({ MobileAppDownloadSection: () => null }))
vi.mock('../settings/environments/AddEnvironmentDialog', () => ({ AddEnvironmentDialog: () => null }))
vi.mock('../settings/environments/PairDesktopDialog', () => ({ PairDesktopDialog: () => null }))
vi.mock('@/lib/environment-list', () => ({
  invalidateEnvironmentList: vi.fn(),
  loadEnvironmentItems: vi.fn().mockResolvedValue([]),
  subscribeEnvironmentList: vi.fn(() => () => {}),
}))

const SELF_KEY = 'aa'.repeat(32)
const STUDIO_KEY = 'bb'.repeat(32)
const NODE_KEY = 'dd'.repeat(32)
const PHONE_KEY = 'ee'.repeat(32)

const BASE_MESH: MeshDevicesSnapshot = {
  inMesh: true,
  meshId: SELF_KEY,
  selfKey: SELF_KEY,
  isOwner: true,
  isAdmin: true,
  disabledCapabilities: [],
  roster: [
    { id: 'env-self', key: SELF_KEY, name: 'My Mac', kind: 'desktop', presence: 'online', entry: true, owner: true, admin: true, epoch: 1 },
    { id: 'env-studio', key: STUDIO_KEY, name: 'Mac Studio', kind: 'desktop', presence: 'online', throughEntry: true, admin: true, rosterKey: 'cc'.repeat(32), epoch: 1 },
    { id: 'env-node', key: NODE_KEY, name: 'GPU Node', kind: 'node', presence: 'online', throughEntry: true, epoch: 1 },
    { id: 'env-phone', key: PHONE_KEY, name: 'Mesh iPhone', kind: 'phone', presence: 'online', throughEntry: true, epoch: 1 },
  ],
  grants: [
    { member: 'Mac Studio', memberFingerprint: STUDIO_KEY, capability: 'browser', scope: null, writtenBy: 'My Mac' },
  ],
  dictation: [{ id: 'local', name: 'My Mac', kind: 'local', available: true }],
}

beforeEach(() => {
  useAppStore.setState({
    remoteConfig: { enabled: true, masterSecret: 's', deviceId: 'dev-1', relayUrl: 'wss://relay.superone.dev' },
    experimentalMeshEnabled: true,
  })
  Object.assign(window.app, {
    platform: 'darwin',
    getMeshDevicesView: vi.fn().mockResolvedValue(BASE_MESH),
    createMesh: vi.fn().mockResolvedValue(BASE_MESH),
    leaveMesh: vi.fn().mockResolvedValue({ inMesh: false, roster: [], grants: [], dictation: [] }),
    setMeshGrants: vi.fn().mockResolvedValue(BASE_MESH),
    removeMeshMember: vi.fn().mockResolvedValue(BASE_MESH),
    setMeshMemberSuspended: vi.fn().mockResolvedValue(BASE_MESH),
    setMeshDisabledCapabilities: vi.fn().mockResolvedValue(BASE_MESH),
    startMeshAdmit: vi.fn().mockResolvedValue({
      qrUrl: `superone://mesh?channel=c1&key=${'ab'.repeat(32)}&relay=wss://r&mesh=${SELF_KEY}&to=${SELF_KEY}&server=${STUDIO_KEY}&code=123456`,
      code: '123456',
      cliCommand: `superone mesh join --relay wss://r --room c1 --temp-key ${'ab'.repeat(32)} --mesh-id ${SELF_KEY} --code 123456`,
      channelId: 'c1',
      relayUrl: 'wss://r',
    }),
    cancelMeshAdmit: vi.fn().mockResolvedValue(undefined),
    onMeshAdmitEvent: vi.fn(() => () => {}),
    joinMesh: vi.fn().mockResolvedValue(BASE_MESH),
    handoverMesh: vi.fn().mockResolvedValue(BASE_MESH),
    upgradeLegacyDeviceToMesh: vi.fn().mockResolvedValue({ mode: 'converted', snapshot: BASE_MESH }),
    listPairedDevices: vi.fn().mockResolvedValue([
      { id: 'phone-1', name: 'Online iPhone', pairedAt: '2026-01-01', lastSeenAt: '2026-01-02', online: true, transport: 'relay', enabled: true },
    ]),
    listNodeHostControllers: vi.fn().mockResolvedValue([]),
    getHostname: vi.fn().mockResolvedValue('my-mac.local'),
    getRelayStatus: vi.fn().mockResolvedValue(true),
    getLanStatus: vi.fn().mockResolvedValue(true),
    saveRemoteConfig: vi.fn().mockResolvedValue(undefined),
    onDeviceStatusChanged: vi.fn(() => () => {}),
    onNodeHostChanged: vi.fn(() => () => {}),
    onPairingCodeReceived: vi.fn(() => () => {}),
    onPairingExpired: vi.fn(() => () => {}),
    onPairingAlreadyPaired: vi.fn(() => () => {}),
    onRelayStatusChanged: vi.fn(() => () => {}),
    onLanStatusChanged: vi.fn(() => () => {}),
  })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('UnifiedMeshRemotePage', () => {
  it('starts as a pure radial graph and opens the floating drawer when a node is clicked', async () => {
    render(<UnifiedMeshRemotePage />)
    await screen.findByText('My Mac')
    expect(screen.getByText('Mac Studio')).toBeInTheDocument()
    expect(document.querySelector('[data-graph-node="legacy-phone:phone-1"]')).toBeInTheDocument()
    expect(screen.queryByRole('tab', { name: 'Grants' })).not.toBeInTheDocument()

    fireEvent.click(screen.getByText('Mac Studio'))
    await screen.findByRole('tab', { name: 'Grants' })

    const pauseSwitch = screen.getByRole('switch', { name: 'Pause Access' })
    fireEvent.click(pauseSwitch)
    await waitFor(() => {
      expect(window.app.setMeshMemberSuspended).toHaveBeenCalledWith(STUDIO_KEY, true)
    })

    fireEvent.click(screen.getByRole('button', { name: 'Sessions Only' }))
    await waitFor(() => {
      expect(window.app.setMeshGrants).toHaveBeenCalledWith({
        memberFingerprint: STUDIO_KEY,
        grants: [
          { capability: 'agent', scope: null },
        ],
      })
    })

    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => {
      expect(screen.queryByRole('tab', { name: 'Grants' })).not.toBeInTheDocument()
    })
  })

  it('triggers seamless legacy upgrade from the floating banner', async () => {
    render(<UnifiedMeshRemotePage />)
    const upgradeButton = await screen.findByRole('button', { name: 'Upgrade Now' })
    fireEvent.click(upgradeButton)
    await waitFor(() => {
      expect(window.app.upgradeLegacyDeviceToMesh).toHaveBeenCalledWith({
        source: 'phone',
        id: 'phone-1',
        name: 'Online iPhone',
      })
    })
  })

  it('centers self desktop view on mesh hub and incoming capability summary', async () => {
    render(<UnifiedMeshRemotePage />)
    fireEvent.click(await screen.findByText('My Mac'))

    expect(await screen.findByText('Mesh & Connections')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Invite Device' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Link Desktop Mesh' })).toBeInTheDocument()
    expect(screen.getByText('Capabilities Shared With This Device')).toBeInTheDocument()
    expect(document.querySelector('[data-mesh-incoming-summary]')).toHaveTextContent('GPU Node')
  })

  it('renders unified category views for desktop, node, and phone with controlled vs sharing tabs', async () => {
    render(<UnifiedMeshRemotePage />)
    fireEvent.click(await screen.findByText('GPU Node'))
    expect(document.querySelector('[data-mesh-category="node"]')).toBeInTheDocument()
    expect(screen.getByText('Remote Node')).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Controlled' })).toHaveAttribute('data-state', 'active')
    expect(screen.getByRole('tab', { name: 'Grants' })).toBeInTheDocument()

    fireEvent.click(screen.getByText('Mesh iPhone'))
    expect(document.querySelector('[data-mesh-category="phone"]')).toBeInTheDocument()
    expect(screen.getByText('Phone')).toBeInTheDocument()
    expect(screen.getByRole('switch', { name: 'Pause Access' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Hand Over Ownership' })).not.toBeInTheDocument()
  })

  it('allows sharing specific downstream nodes to a controlling desktop or phone', async () => {
    render(<UnifiedMeshRemotePage />)
    fireEvent.click(await screen.findByText('Mac Studio'))

    const detailsToggle = await screen.findByRole('button', { name: /Custom Permissions & Downstream/i })
    expect(detailsToggle).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(detailsToggle)

    expect(await screen.findByText('Shared Downstream Devices')).toBeInTheDocument()
    const nodeSwitch = screen.getByRole('switch', { name: 'GPU Node' })
    fireEvent.click(nodeSwitch)

    await waitFor(() => {
      expect(window.app.setMeshGrants).toHaveBeenCalledWith({
        memberFingerprint: STUDIO_KEY,
        originMember: NODE_KEY,
        grants: [
          { capability: 'agent', scope: null },
          { capability: 'ai.provider', scope: null },
        ],
      })
    })
  })
})
