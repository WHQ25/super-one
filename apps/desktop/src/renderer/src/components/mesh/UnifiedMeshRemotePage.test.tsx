/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MeshDevicesSnapshot } from '@superone/shared/mesh/devices-view'
import { loadEnvironmentItems } from '@/lib/environment-list'
import { useAppStore } from '@/stores/app'
import { UnifiedMeshRemotePage } from './UnifiedMeshRemotePage'

vi.mock('../settings/MobileAppDownloadSection', () => ({ MobileAppDownloadSection: () => null }))
vi.mock('../settings/environments/AddEnvironmentDialog', () => ({
  AddEnvironmentDialog: (props: { open: boolean; title?: string; afterAdd?: { run: (id: string) => Promise<void> } }) =>
    props.open ? <button type="button" onClick={() => void props.afterAdd?.run('conn-ssh')}>{props.title}</button> : null,
}))
vi.mock('@/lib/environment-list', () => ({
  invalidateEnvironmentList: vi.fn(),
  loadEnvironmentItems: vi.fn().mockResolvedValue([]),
  subscribeEnvironmentList: vi.fn(() => () => {}),
}))

const SELF_KEY = 'aa'.repeat(32)
const STUDIO_KEY = 'bb'.repeat(32)
const NODE_KEY = 'dd'.repeat(32)
const PHONE_KEY = 'ee'.repeat(32)
const INVITE_URL = `superone://mesh?channel=c1&key=${'ab'.repeat(32)}&relay=wss://r&mesh=${SELF_KEY}&to=${SELF_KEY}&server=${STUDIO_KEY}`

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
  // The node lets this desktop run Codex sessions and use its AI providers.
  held: [
    { origin: 'GPU Node', originKey: NODE_KEY, capability: 'agent', scope: JSON.stringify({ harness: 'codex' }), path: ['GPU Node', 'My Mac'], pathKeys: [NODE_KEY, SELF_KEY], reachable: true },
    { origin: 'GPU Node', originKey: NODE_KEY, capability: 'ai.provider', scope: null, path: ['GPU Node', 'My Mac'], pathKeys: [NODE_KEY, SELF_KEY], reachable: true },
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
    refreshMeshDevices: vi.fn().mockResolvedValue([]),
    getMeshDevicesView: vi.fn().mockResolvedValue(BASE_MESH),
    createMesh: vi.fn().mockResolvedValue(BASE_MESH),
    leaveMesh: vi.fn().mockResolvedValue({ inMesh: false, roster: [], grants: [], dictation: [] }),
    setMeshGrants: vi.fn().mockResolvedValue(BASE_MESH),
    getMeshRemoteGrants: vi.fn().mockResolvedValue({ grants: [], disabledCapabilities: [] }),
    setMeshRemoteGrants: vi.fn().mockResolvedValue({ grants: [], disabledCapabilities: [] }),
    removeMeshMember: vi.fn().mockResolvedValue(BASE_MESH),
    setMeshMemberSuspended: vi.fn().mockResolvedValue(BASE_MESH),
    setMeshDisabledCapabilities: vi.fn().mockResolvedValue(BASE_MESH),
    setMeshMemberBlocks: vi.fn().mockResolvedValue(BASE_MESH),
    switchMeshProfile: vi.fn().mockResolvedValue(BASE_MESH),
    forgetMeshProfile: vi.fn().mockResolvedValue(BASE_MESH),
    previewMeshLeave: vi.fn().mockResolvedValue({ unreachable: ['GPU Node'], brought: ['GPU Node'], returnsTo: 'Office Mac' }),
    setMeshMemberAdmin: vi.fn().mockResolvedValue(BASE_MESH),
    startMeshAdmit: vi.fn().mockResolvedValue({
      qrUrl: `${INVITE_URL}&code=123456`,
      inviteUrl: INVITE_URL,
      code: '123456',
      channelId: 'c1',
      relayUrl: 'wss://r',
    }),
    joinSshNodeToMesh: vi.fn().mockResolvedValue(BASE_MESH),
    cancelMeshAdmit: vi.fn().mockResolvedValue(undefined),
    onMeshAdmitEvent: vi.fn(() => () => {}),
    joinMesh: vi.fn().mockResolvedValue(BASE_MESH),
    handoverMesh: vi.fn().mockResolvedValue(BASE_MESH),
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
  it('disables refresh during a request and allows another attempt after an error', async () => {
    const user = userEvent.setup()
    let reject!: (err: Error) => void
    vi.mocked(window.app.refreshMeshDevices).mockReturnValueOnce(new Promise((_, fail) => { reject = fail }))
    render(<UnifiedMeshRemotePage />)
    await user.click(await screen.findByRole('button', { name: 'Refresh Devices' }))
    expect(await screen.findByRole('button', { name: 'Refreshing devices…' })).toBeDisabled()
    reject(new Error('Unavailable'))
    await user.click(await screen.findByRole('button', { name: 'Refresh Devices' }))
    expect(window.app.refreshMeshDevices).toHaveBeenCalledTimes(2)
  })

  it('refreshes even with no other device visible and can retry a single discovered member', async () => {
    const user = userEvent.setup()
    vi.mocked(window.app.getMeshDevicesView).mockResolvedValueOnce({ ...BASE_MESH, roster: BASE_MESH.roster.slice(0, 1) })
    render(<UnifiedMeshRemotePage />)
    await screen.findByText('My Mac')
    expect(screen.queryByText('Mac Studio')).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Refresh Devices' }))
    expect(window.app.refreshMeshDevices).toHaveBeenCalledWith(undefined)
    await user.click(await screen.findByText('Mac Studio'))
    await user.click(await screen.findByRole('button', { name: 'Reconnect' }))
    expect(window.app.refreshMeshDevices).toHaveBeenLastCalledWith(STUDIO_KEY)
  })

  it('adds a desktop with a shareable link and the code shown apart', async () => {
    const user = userEvent.setup()
    render(<UnifiedMeshRemotePage />)
    await screen.findByText('My Mac')
    await user.click(screen.getByRole('button', { name: 'Add Device' }))
    expect(await screen.findByRole('menuitem', { name: 'Add Phone' })).toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: /Legacy|Controller/ })).not.toBeInTheDocument()
    await user.click(screen.getByRole('menuitem', { name: 'Add Desktop' }))

    expect(await screen.findByLabelText('Invite Link')).toHaveValue(INVITE_URL)
    expect(screen.getByText('123456')).toBeInTheDocument()
  })

  it('adds a phone with a QR code and without showing the confirmation code', async () => {
    const user = userEvent.setup()
    render(<UnifiedMeshRemotePage />)
    await screen.findByText('My Mac')
    await user.click(screen.getByRole('button', { name: 'Add Device' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Add Phone' }))

    await waitFor(() => expect(window.app.startMeshAdmit).toHaveBeenCalledWith('phone'))
    expect(screen.queryByText('123456')).not.toBeInTheDocument()
  })

  it('joins an SSH host to the mesh after adding it', async () => {
    const user = userEvent.setup()
    render(<UnifiedMeshRemotePage />)
    await screen.findByText('My Mac')
    await user.click(screen.getByRole('button', { name: 'Add Device' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Add SSH Host' }))
    await user.click(await screen.findByRole('button', { name: 'Add SSH Host' }))
    await waitFor(() => expect(window.app.joinSshNodeToMesh).toHaveBeenCalledWith('conn-ssh'))
  })

  it('lets a plain member only join another mesh', async () => {
    const user = userEvent.setup()
    vi.mocked(window.app.getMeshDevicesView).mockResolvedValue({ ...BASE_MESH, isOwner: false, isAdmin: false })
    render(<UnifiedMeshRemotePage />)
    await screen.findByText('My Mac')
    await user.click(screen.getByRole('button', { name: 'Add Device' }))
    expect(await screen.findByRole('menuitem', { name: 'Add Phone' })).toHaveAttribute('data-disabled')
    expect(screen.getByRole('menuitem', { name: 'Join Another Mesh' })).not.toHaveAttribute('data-disabled')
  })

  it('starts as a pure radial graph and opens the floating drawer when a node is clicked', async () => {
    const user = userEvent.setup()
    render(<UnifiedMeshRemotePage />)
    await screen.findByText('My Mac')
    expect(screen.getByText('Mac Studio')).toBeInTheDocument()
    expect(document.querySelector('[data-graph-node="legacy-phone:phone-1"]')).toBeInTheDocument()
    expect(screen.queryByRole('tab', { name: 'It Controls Me' })).not.toBeInTheDocument()

    await user.click(screen.getByText('Mac Studio'))
    expect(await screen.findByRole('tab', { name: 'I Control It' })).toHaveAttribute('data-state', 'active')

    await user.click(screen.getByRole('button', { name: 'More Actions' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Pause Access' }))
    await waitFor(() => {
      expect(window.app.setMeshMemberSuspended).toHaveBeenCalledWith(STUDIO_KEY, true)
    })

    await user.click(screen.getByRole('tab', { name: 'It Controls Me' }))
    expect(screen.getByRole('switch', { name: 'Full Control' })).not.toBeChecked()
    await user.click(screen.getByRole('switch', { name: 'Agent & Workspace' }))
    await waitFor(() => {
      expect(window.app.setMeshGrants).toHaveBeenCalledWith({
        memberFingerprint: STUDIO_KEY,
        grants: [
          { capability: 'agent', scope: null },
          { capability: 'browser', scope: null },
        ],
      })
    })

    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => {
      expect(screen.queryByRole('tab', { name: 'It Controls Me' })).not.toBeInTheDocument()
    })
  })

  it('grants everything but admin with Full Control and hides the capability rows', async () => {
    const user = userEvent.setup()
    vi.mocked(window.app.getMeshDevicesView).mockResolvedValue({
      ...BASE_MESH,
      grants: [{ member: 'Mac Studio', memberFingerprint: STUDIO_KEY, capability: '*', scope: null, writtenBy: 'My Mac' }],
    })
    render(<UnifiedMeshRemotePage />)
    await user.click(await screen.findByText('Mac Studio'))
    await user.click(await screen.findByRole('tab', { name: 'It Controls Me' }))

    const full = screen.getByRole('switch', { name: 'Full Control' })
    expect(full).toBeChecked()
    expect(screen.queryByRole('switch', { name: 'Browser Control' })).not.toBeInTheDocument()
    // Mac Studio is an admin: it holds access from its role, outside Full Control.
    expect(screen.getByRole('switch', { name: 'Device & Access Admin' })).toBeChecked()

    // Switching off reveals the rows without changing what is granted.
    await user.click(full)
    expect(screen.getByRole('switch', { name: 'Browser Control' })).toBeChecked()
    expect(window.app.setMeshGrants).not.toHaveBeenCalled()

    await user.click(screen.getByRole('switch', { name: 'Full Control' }))
    await waitFor(() => {
      expect(window.app.setMeshGrants).toHaveBeenCalledWith({
        memberFingerprint: STUDIO_KEY,
        grants: ['agent', 'ai.provider', 'browser', 'computer', 'device'].map((capability) => ({ capability, scope: null })),
      })
    })
  })

  it('narrows Agent to the harnesses picked on this desktop', async () => {
    const user = userEvent.setup()
    vi.mocked(loadEnvironmentItems).mockResolvedValue([
      { connectionId: 'local', environmentId: 'env-self', kind: 'local', label: 'My Mac', state: 'connected', capabilities: { harnessIds: ['claude', 'codex'] } },
    ] as never)
    vi.mocked(window.app.getMeshDevicesView).mockResolvedValue({
      ...BASE_MESH,
      grants: [{ member: 'Mac Studio', memberFingerprint: STUDIO_KEY, capability: 'agent', scope: null, writtenBy: 'My Mac' }],
    })
    render(<UnifiedMeshRemotePage />)
    await user.click(await screen.findByText('Mac Studio'))
    await user.click(await screen.findByRole('tab', { name: 'It Controls Me' }))
    await user.click(screen.getByRole('button', { name: /Harnesses: All/ }))
    await user.click(screen.getByRole('button', { name: 'codex' }))
    await waitFor(() => {
      expect(window.app.setMeshGrants).toHaveBeenCalledWith({
        memberFingerprint: STUDIO_KEY,
        grants: [{ capability: 'agent', scope: { harness: ['codex'] } }],
      })
    })
    vi.mocked(loadEnvironmentItems).mockResolvedValue([])
  })

  it('updates the open control tab for a mesh-only desktop when grants change', async () => {
    const snapshot = (offeredCapabilities: string[]) => ({
      ...BASE_MESH,
      roster: BASE_MESH.roster.map((m) => m.key === STUDIO_KEY ? { ...m, offeredCapabilities } : m),
    })
    const getView = vi.mocked(window.app.getMeshDevicesView)
    getView.mockResolvedValue(snapshot([]))
    render(<UnifiedMeshRemotePage />)
    fireEvent.click(await screen.findByText('Mac Studio'))
    const empty = 'This device has not offered anything to you yet.'
    expect(await screen.findByText(empty)).toBeInTheDocument()

    const changed = vi.mocked(window.app.onNodeHostChanged).mock.calls[0]![0]
    getView.mockResolvedValue(snapshot(['agent']))
    changed()
    expect(await screen.findByText('Agent & Workspace')).toBeInTheDocument()
    expect(screen.queryByText(empty)).not.toBeInTheDocument()
    // This device grants the Studio browser control in the other direction.
    expect(screen.queryByText('Browser Control')).not.toBeInTheDocument()

    getView.mockResolvedValue(snapshot([]))
    changed()
    expect(await screen.findByText(empty)).toBeInTheDocument()
    expect(screen.queryByText('Agent & Workspace')).not.toBeInTheDocument()
  })

  it('shows a Mesh desktop once and never requests grant administration for Agent alone', async () => {
    vi.mocked(window.app.getMeshDevicesView).mockResolvedValue({
      ...BASE_MESH,
      roster: BASE_MESH.roster.map(m => m.key === STUDIO_KEY ? { ...m, offeredCapabilities: ['agent'] } : m),
    })
    vi.mocked(loadEnvironmentItems).mockResolvedValueOnce([{
      connectionId: `mesh-${STUDIO_KEY}`, environmentId: 'env-studio', label: 'Windows PC',
      kind: 'remote', state: 'connected', meshOnly: true, endpointProfiles: [],
      platform: { os: 'windows', arch: 'x64' },
    }])
    render(<UnifiedMeshRemotePage />)
    fireEvent.click(await screen.findByText('Windows PC'))
    expect(await screen.findByRole('button', { name: 'Disconnect' })).toBeInTheDocument()
    expect(screen.getByText('Agent & Workspace')).toBeInTheDocument()
    expect(window.app.getMeshRemoteGrants).not.toHaveBeenCalled()
  })

  it('respects an empty set of grants in the incoming summary even for a node', async () => {
    vi.mocked(window.app.getMeshDevicesView).mockResolvedValue({
      ...BASE_MESH,
      roster: BASE_MESH.roster.map((m) => m.key === NODE_KEY ? { ...m, offeredCapabilities: [] } : m),
      held: [],
    })
    render(<UnifiedMeshRemotePage />)
    fireEvent.click(await screen.findByText('My Mac'))
    expect(await screen.findByText('Capabilities Shared With This Device')).toBeInTheDocument()
    expect(document.querySelector('[data-mesh-incoming-summary]')).not.toHaveTextContent('Agent & Workspace')
  })

  it('centers self desktop view on mesh hub and incoming capability summary', async () => {
    render(<UnifiedMeshRemotePage />)
    fireEvent.click(await screen.findByText('My Mac'))

    expect(await screen.findByText('Mesh & Connections')).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'Add Device' })).toHaveLength(2)
    expect(screen.getByRole('button', { name: 'Link Desktop Mesh' })).toBeInTheDocument()
    expect(screen.getByText('Capabilities Shared With This Device')).toBeInTheDocument()
    expect(document.querySelector('[data-mesh-incoming-summary]')).toHaveTextContent('GPU Node')
    expect(document.querySelector('[data-mesh-node-drawer] .overflow-y-auto')).toHaveClass('[scrollbar-gutter:stable]')
  })

  it('renders unified category views for desktop, node, and phone', async () => {
    const user = userEvent.setup()
    render(<UnifiedMeshRemotePage />)
    await user.click(await screen.findByText('GPU Node'))
    expect(document.querySelector('[data-mesh-category="node"]')).toBeInTheDocument()
    expect(document.querySelector('[data-mesh-node-status]')).toHaveTextContent('Remote Node')
    expect(screen.getByRole('tab', { name: 'I Control It' })).toHaveAttribute('data-state', 'active')
    expect(screen.getByRole('tab', { name: 'It Controls Me' })).toBeInTheDocument()

    await user.click(screen.getByText('Mesh iPhone'))
    expect(document.querySelector('[data-mesh-category="phone"]')).toBeInTheDocument()
    expect(screen.queryByRole('tab', { name: 'I Control It' })).not.toBeInTheDocument()
    expect(screen.getByRole('switch', { name: 'Full Control' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'More Actions' }))
    expect(await screen.findByRole('menuitem', { name: 'Pause Access' })).toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: 'Hand Over Ownership' })).not.toBeInTheDocument()
  })

  it('passes on what this device holds from another member, at the scope it holds it', async () => {
    const user = userEvent.setup()
    render(<UnifiedMeshRemotePage />)
    await user.click(await screen.findByText('Mac Studio'))
    await user.click(await screen.findByRole('tab', { name: 'It Controls Me' }))

    const advanced = screen.getByRole('button', { name: 'Advanced' })
    expect(advanced).toHaveAttribute('aria-expanded', 'false')
    await user.click(advanced)

    expect(await screen.findByText('Pass On From Other Devices')).toBeInTheDocument()
    expect(screen.getByText('Path: GPU Node → My Mac → Mac Studio')).toBeInTheDocument()
    // Only a member this device holds something from is listed.
    expect(screen.queryByRole('switch', { name: 'Mesh iPhone' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('switch', { name: 'GPU Node' }))

    await waitFor(() => {
      expect(window.app.setMeshGrants).toHaveBeenCalledWith({
        memberFingerprint: STUDIO_KEY,
        originMember: NODE_KEY,
        grants: [
          { capability: 'agent', scope: { harness: 'codex' } },
          { capability: 'ai.provider', scope: null },
        ],
      })
    })
  })

  it('shows an admin\'s access from its role and lets this device block it', async () => {
    const user = userEvent.setup()
    render(<UnifiedMeshRemotePage />)
    await user.click(await screen.findByText('Mac Studio'))
    await user.click(await screen.findByRole('tab', { name: 'It Controls Me' }))

    expect(screen.getByRole('switch', { name: 'Device & Access Admin' })).toBeChecked()
    expect(screen.getByText('Held as mesh admin')).toBeInTheDocument()
    await user.click(screen.getByRole('switch', { name: 'Device & Access Admin' }))
    await waitFor(() => expect(window.app.setMeshMemberBlocks).toHaveBeenCalledWith(STUDIO_KEY, ['access']))
    expect(window.app.setMeshGrants).not.toHaveBeenCalled()
  })

  it('locks capabilities limited on this device', async () => {
    const user = userEvent.setup()
    vi.mocked(window.app.getMeshDevicesView).mockResolvedValue({
      ...BASE_MESH,
      disabledCapabilities: ['browser'],
      memberBlocks: { [STUDIO_KEY]: ['agent'] },
    })
    render(<UnifiedMeshRemotePage />)
    await user.click(await screen.findByText('Mac Studio'))
    await user.click(await screen.findByRole('tab', { name: 'It Controls Me' }))

    expect(screen.getByRole('switch', { name: 'Browser Control' })).toBeDisabled()
    expect(screen.getByRole('switch', { name: 'Browser Control' })).not.toBeChecked()
    expect(screen.getByText('Switched off on this device')).toBeInTheDocument()
    expect(screen.getByRole('switch', { name: 'Agent & Workspace' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Unblock Agent & Workspace' }))
    await waitFor(() => expect(window.app.setMeshMemberBlocks).toHaveBeenCalledWith(STUDIO_KEY, []))
  })

  it('offers a block only for a member this device gives something itself', async () => {
    const user = userEvent.setup()
    render(<UnifiedMeshRemotePage />)
    // The Studio holds a grant of this device, and access as an admin: each capability can be blocked for it.
    await user.click(await screen.findByText('Mac Studio'))
    await user.click(await screen.findByRole('tab', { name: 'It Controls Me' }))
    expect(screen.getByRole('button', { name: 'Block Browser Control on this device' })).toBeInTheDocument()

    // The node is given nothing by this device: it reaches it only through others, and no block is offered.
    await user.click(await screen.findByText('GPU Node'))
    await user.click(await screen.findByRole('tab', { name: 'It Controls Me' }))
    expect(await screen.findByRole('switch', { name: 'Browser Control' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Block / })).not.toBeInTheDocument()
  })

  it('still lets a block set earlier be lifted for a member this device gives nothing', async () => {
    const user = userEvent.setup()
    vi.mocked(window.app.getMeshDevicesView).mockResolvedValue({ ...BASE_MESH, memberBlocks: { [NODE_KEY]: ['agent'] } })
    render(<UnifiedMeshRemotePage />)
    await user.click(await screen.findByText('GPU Node'))
    await user.click(await screen.findByRole('tab', { name: 'It Controls Me' }))
    await user.click(await screen.findByRole('button', { name: 'Unblock Agent & Workspace' }))
    await waitFor(() => expect(window.app.setMeshMemberBlocks).toHaveBeenCalledWith(NODE_KEY, []))
  })

  it('returns to and forgets an archived mesh from the selector', async () => {
    const user = userEvent.setup()
    const archived = 'ff'.repeat(32)
    const withArchived: MeshDevicesSnapshot = { ...BASE_MESH, meshes: [
      { meshId: SELF_KEY, type: 'managed', name: 'My Mac', memberCount: 4, left: false },
      { meshId: archived, type: 'managed', name: 'Office Mac', memberCount: 3, left: true },
    ] }
    vi.mocked(window.app.getMeshDevicesView).mockResolvedValue(withArchived)
    vi.mocked(window.app.switchMeshProfile).mockResolvedValue(withArchived)
    render(<UnifiedMeshRemotePage />)
    const open = async () => user.click(await screen.findByRole('button', { name: "Mesh: My Mac's mesh" }))
    await open()
    await user.click(await screen.findByRole('menuitem', { name: /^Return to Office Mac's mesh/ }))
    await waitFor(() => expect(window.app.switchMeshProfile).toHaveBeenCalledWith(archived))

    await open()
    await user.click(await screen.findByRole('menuitem', { name: /^Forget Office Mac's mesh/ }))
    await user.click(await screen.findByRole('button', { name: 'Forget' }))
    await waitFor(() => expect(window.app.forgetMeshProfile).toHaveBeenCalledWith(archived))
  })

  it('leaves alone or with the members this desktop brought, naming who becomes unreachable', async () => {
    const user = userEvent.setup()
    render(<UnifiedMeshRemotePage />)
    fireEvent.click(await screen.findByText('My Mac'))
    await user.click(await screen.findByRole('button', { name: 'Leave Mesh' }))
    expect(await screen.findByText('The rest of the mesh then cannot reach: GPU Node')).toBeInTheDocument()
    expect(screen.getByText("This device returns to Office Mac's mesh.")).toBeInTheDocument()
    await user.click(screen.getByRole('radio', { name: /Leave With the Member I Brought/ }))
    await user.click(screen.getAllByRole('button', { name: 'Leave Mesh' }).at(-1)!)
    await waitFor(() => expect(window.app.leaveMesh).toHaveBeenCalledWith('with-brought'))
  })

  it('carries the members it reaches into another mesh, all selected by default', async () => {
    const user = userEvent.setup()
    vi.mocked(loadEnvironmentItems).mockResolvedValue([
      { connectionId: 'c-node', environmentId: 'env-node', kind: 'remote', label: 'GPU Node', state: 'connected' },
    ] as never)
    render(<UnifiedMeshRemotePage />)
    await screen.findByText('My Mac')
    await user.click(screen.getByRole('button', { name: 'Add Device' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Join Another Mesh' }))
    expect(await screen.findByText('Bring Along')).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: 'GPU Node' })).toBeChecked()
    fireEvent.change(screen.getByLabelText('Invite Link'), { target: { value: `${INVITE_URL}&code=123456` } })
    await user.click(screen.getByRole('button', { name: 'Join Mesh' }))
    await waitFor(() => expect(window.app.joinMesh).toHaveBeenCalledWith(expect.objectContaining({ carry: [NODE_KEY] })))
    vi.mocked(loadEnvironmentItems).mockResolvedValue([])
  })

  it('lets the owner make a member that offered a roster key an admin', async () => {
    const user = userEvent.setup()
    vi.mocked(window.app.getMeshDevicesView).mockResolvedValue({
      ...BASE_MESH,
      roster: BASE_MESH.roster.map((member) => (member.key === PHONE_KEY ? { ...member, rosterKey: '12'.repeat(32) } : member)),
    })
    render(<UnifiedMeshRemotePage />)
    await user.click(await screen.findByText('Mesh iPhone'))
    await user.click(screen.getByRole('button', { name: 'More Actions' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Make Admin' }))
    await waitFor(() => expect(window.app.setMeshMemberAdmin).toHaveBeenCalledWith(PHONE_KEY, true))
  })

  it('shows a QR for an admin phone when adding a desktop', async () => {
    const user = userEvent.setup()
    vi.mocked(window.app.getMeshDevicesView).mockResolvedValue({
      ...BASE_MESH,
      roster: BASE_MESH.roster.map((member) => (member.key === PHONE_KEY ? { ...member, admin: true, rosterKey: '12'.repeat(32) } : member)),
    })
    render(<UnifiedMeshRemotePage />)
    await screen.findByText('My Mac')
    await user.click(screen.getByRole('button', { name: 'Add Device' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Add Desktop' }))
    expect(await screen.findByText(/An admin phone of the joining desktop/)).toBeInTheDocument()
    expect(document.querySelector('[data-mesh-admin-phone-qr] svg')).toBeInTheDocument()
  })

  it('lets an admin join an existing legacy SSH node to the mesh from its drawer and menu', async () => {
    const user = userEvent.setup()
    vi.mocked(loadEnvironmentItems).mockResolvedValue([
      {
        connectionId: 'conn-legacy-ssh',
        environmentId: 'env-legacy-ssh',
        label: 'Legacy SSH',
        kind: 'remote',
        state: 'connected',
        activePath: 'ssh',
        endpointProfiles: [{ id: 'ep-ssh', kind: 'ssh-forward', host: '10.0.0.2', port: 22 }],
      },
    ] as never)
    render(<UnifiedMeshRemotePage />)
    await user.click(await screen.findByText('Legacy SSH'))
    await user.click(await screen.findByRole('button', { name: 'Join Mesh' }))
    await waitFor(() => expect(window.app.joinSshNodeToMesh).toHaveBeenCalledWith('conn-legacy-ssh'))

    await user.click(screen.getByRole('button', { name: 'More Actions' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Join Mesh' }))
    await waitFor(() => expect(window.app.joinSshNodeToMesh).toHaveBeenCalledTimes(2))
    vi.mocked(loadEnvironmentItems).mockResolvedValue([])
  })
})

