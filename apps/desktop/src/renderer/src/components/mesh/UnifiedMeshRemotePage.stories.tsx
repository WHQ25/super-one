import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, userEvent, within } from 'storybook/test'
import type { NodeHostController, PairedDevice } from '@superone/shared/agent-types'
import type { MeshDevicesSnapshot, MeshLeavePreview, MeshRemoteGrants } from '@superone/shared/mesh/devices-view'
import { mockIpc } from '../../../../../.storybook/mock-ipc'
import { useAppStore } from '@/stores/app'
import { ENVIRONMENT_ITEMS, mockEnvironmentApi } from '../settings/environments/story-fixtures'
import { STABLE_DOWNLOADS } from '../settings/mobile-app-download-fixtures'
import { UnifiedMeshRemotePage } from './UnifiedMeshRemotePage'

type Params = {
  discoverOnRefresh?: boolean
  mesh?: MeshDevicesSnapshot
  devices?: PairedDevice[]
  controllers?: NodeHostController[]
  enabled?: boolean
  relay?: boolean
  lan?: boolean
  withEnvironments?: boolean
  environments?: typeof ENVIRONMENT_ITEMS
  /** Harnesses this desktop runs, offered as Agent scope. */
  localHarnessIds?: string[]
  /** Opening an invite fails with this message. */
  admitError?: string
  /** What leaving the mesh would do; never resolves when null (loading). */
  leavePreview?: MeshLeavePreview | null
}

const SELF_KEY = 'aa'.repeat(32)
const STUDIO_KEY = 'bb'.repeat(32)
const PHONE_KEY = 'cc'.repeat(32)
const GPU_KEY = 'dd'.repeat(32)
const INVITE_URL = `superone://mesh?channel=room-1&key=${'ab'.repeat(32)}&relay=wss://relay.superone.dev&mesh=${SELF_KEY}&to=${SELF_KEY}&server=${STUDIO_KEY}`

const RICH_MESH: MeshDevicesSnapshot = {
  inMesh: true,
  meshId: SELF_KEY,
  selfKey: SELF_KEY,
  isOwner: true,
  isAdmin: true,
  disabledCapabilities: ['computer'],
  roster: [
    { id: 'env-local', key: SELF_KEY, name: 'Hangqi MacBook Pro', kind: 'desktop', presence: 'online', entry: true, owner: true, admin: true, epoch: 1 },
    { id: 'env-studio', key: STUDIO_KEY, name: 'Mac Studio', kind: 'desktop', presence: 'online', throughEntry: true, admin: true, rosterKey: 'ee'.repeat(32), routePath: 'lan', offeredCapabilities: ['agent', 'browser', 'computer'], epoch: 1 },
    { id: 'env-phone', key: PHONE_KEY, name: 'iPhone 16 Pro', kind: 'phone', presence: 'online', throughEntry: true, routePath: 'relay', epoch: 1 },
    { id: 'env-gpu', key: GPU_KEY, name: 'RTX 5090 Node', kind: 'node', presence: 'online', throughEntry: true, viaKey: STUDIO_KEY, viaName: 'Mac Studio', routePath: 'tailscale', epoch: 1 },
  ],
  grants: [
    { member: 'Mac Studio', memberFingerprint: STUDIO_KEY, capability: 'agent', scope: JSON.stringify({ harness: ['codex', 'claude'] }), fullTrust: true, writtenBy: 'Hangqi MacBook Pro' },
    { member: 'Mac Studio', memberFingerprint: STUDIO_KEY, capability: 'browser', scope: null, writtenBy: 'Hangqi MacBook Pro' },
    { member: 'Mac Studio', memberFingerprint: STUDIO_KEY, capability: 'ai.provider', scope: null, writtenBy: 'Hangqi MacBook Pro', passedOn: { origin: 'RTX 5090 Node', originKey: GPU_KEY, path: 'RTX 5090 Node → Hangqi MacBook Pro → Mac Studio', held: true } },
    { member: 'iPhone 16 Pro', memberFingerprint: PHONE_KEY, capability: '*', scope: null, fullTrust: true, writtenBy: 'Hangqi MacBook Pro' },
  ],
  // The node lets this desktop run Codex sessions and use its AI providers; that is what it can pass on.
  held: [
    { origin: 'RTX 5090 Node', originKey: GPU_KEY, capability: 'agent', scope: JSON.stringify({ harness: 'codex' }), path: ['RTX 5090 Node', 'Hangqi MacBook Pro'], pathKeys: [GPU_KEY, SELF_KEY], reachable: true },
    { origin: 'RTX 5090 Node', originKey: GPU_KEY, capability: 'ai.provider', scope: null, path: ['RTX 5090 Node', 'Hangqi MacBook Pro'], pathKeys: [GPU_KEY, SELF_KEY], reachable: true },
  ],
  dictation: [
    { id: 'local', name: 'Hangqi MacBook Pro', kind: 'local', available: true },
    { id: 'env-gpu', name: 'RTX 5090 Node', kind: 'member', available: true },
  ],
  activity: [
    { id: '1', directCaller: 'Mac Studio', reported: ['iPhone 16 Pro', 'Mac Studio'], capability: 'browser' },
    { id: '2', directCaller: 'iPhone 16 Pro', reported: ['iPhone 16 Pro'], capability: 'agent' },
  ],
}

const LEGACY_PHONES: PairedDevice[] = [
  { id: 'legacy-iphone', name: 'Work iPhone (Legacy)', pairedAt: new Date(Date.now() - 86_400_000 * 10).toISOString(), lastSeenAt: new Date().toISOString(), online: true, transport: 'relay', enabled: true },
]

const LEGACY_CONTROLLERS: NodeHostController[] = [
  { id: 'ctrl-1', label: 'Office Mac mini', pairedAt: Date.now() - 86_400_000 * 5, lastUsedAt: Date.now(), enabled: true, platform: 'darwin', path: 'lan' },
]

const meta: Meta<typeof UnifiedMeshRemotePage> = {
  title: 'Settings/UnifiedMeshRemotePage',
  component: UnifiedMeshRemotePage,
  parameters: { layout: 'fullscreen' },
  beforeEach: ({ parameters }) => {
    const p = parameters as Params
    let currentMesh = structuredClone(p.mesh ?? RICH_MESH)
    let devices = structuredClone(p.devices ?? [])
    let controllers = structuredClone(p.controllers ?? [])
    mockIpc('app', 'refreshMeshDevices', async (key: unknown) => {
      await new Promise(resolve => setTimeout(resolve, 600))
      if (p.discoverOnRefresh) currentMesh = structuredClone(RICH_MESH)
      return currentMesh.roster.filter(m => !m.entry && m.kind !== 'phone' && (!key || key === m.key))
        .map(m => ({ key: m.key, name: m.name, status: !key && m.key === STUDIO_KEY ? 'noRoute' : 'connected' }))
    })
    mockIpc('app', 'getMeshDevicesView', async () => currentMesh)
    mockIpc('app', 'createMesh', async () => {
      currentMesh = {
        ...RICH_MESH,
        roster: [RICH_MESH.roster[0]!],
        grants: [],
        activity: [],
      }
      return currentMesh
    })
    mockIpc('app', 'previewMeshLeave', () => p.leavePreview === null
      ? new Promise<never>(() => {})
      : Promise.resolve(p.leavePreview ?? { unreachable: [], brought: [], returnsTo: null }))
    mockIpc('app', 'setMeshMemberAdmin', async (fp: unknown, admin: unknown) => {
      currentMesh = { ...currentMesh, roster: currentMesh.roster.map((m) => (m.key === fp ? { ...m, admin: admin === true } : m)) }
      return currentMesh
    })
    mockIpc('app', 'leaveMesh', async () => {
      currentMesh = { inMesh: false, disabledCapabilities: [], roster: [], grants: [], dictation: [] }
      return currentMesh
    })
    mockIpc('app', 'setMeshGrants', async (raw: unknown) => {
      const input = raw as {
        memberFingerprint: string
        originMember?: string
        grants: Array<{ capability: string; scope?: Record<string, unknown> | null }>
      }
      const member = currentMesh.roster.find((m) => m.key === input.memberFingerprint)
      const originKey = input.originMember ?? ''
      const origin = originKey ? currentMesh.roster.find((m) => m.key === originKey) : null
      currentMesh = {
        ...currentMesh,
        grants: [
          ...currentMesh.grants.filter((g) => {
            if (g.memberFingerprint !== input.memberFingerprint) return true
            if (!originKey) return Boolean(g.passedOn)
            return g.passedOn?.originKey !== originKey
          }),
          ...input.grants.map((g) => ({
            member: member?.name ?? input.memberFingerprint,
            memberFingerprint: input.memberFingerprint,
            capability: g.capability,
            scope: g.scope ? JSON.stringify(g.scope) : null,
            writtenBy: 'Hangqi MacBook Pro',
            ...(originKey
              ? {
                  passedOn: {
                    origin: origin?.name ?? originKey.slice(0, 8),
                    originKey,
                    path: `${origin?.name ?? originKey.slice(0, 8)} → Hangqi MacBook Pro → ${member?.name ?? input.memberFingerprint.slice(0, 8)}`,
                    held: true,
                  },
                }
              : {}),
          })),
        ],
      }
      return currentMesh
    })
    mockIpc('app', 'setMeshMemberSuspended', async (fp: unknown, suspended: unknown) => {
      currentMesh = {
        ...currentMesh,
        roster: currentMesh.roster.map((m) =>
          m.key === fp ? { ...m, suspended: suspended === true, presence: suspended === true ? 'suspended' : 'online' } : m,
        ),
      }
      return currentMesh
    })
    mockIpc('app', 'setMeshDisabledCapabilities', async (disabled: unknown) => {
      currentMesh = { ...currentMesh, disabledCapabilities: Array.isArray(disabled) ? disabled.map(String) : [] }
      return currentMesh
    })
    mockIpc('app', 'setMeshMemberBlocks', async (fp: unknown, blocked: unknown) => {
      currentMesh = {
        ...currentMesh,
        memberBlocks: { ...currentMesh.memberBlocks, [String(fp)]: Array.isArray(blocked) ? blocked.map(String) : [] },
      }
      return currentMesh
    })
    mockIpc('app', 'switchMeshProfile', async (meshId: unknown) => {
      // The managed meshes take turns in one slot.
      currentMesh = { ...currentMesh, meshId: String(meshId), meshes: currentMesh.meshes?.map((row) => ({ ...row, left: row.meshId !== meshId })) }
      return currentMesh
    })
    mockIpc('app', 'forgetMeshProfile', async (meshId: unknown) => {
      currentMesh = { ...currentMesh, meshes: currentMesh.meshes?.filter((row) => row.meshId !== meshId) }
      return currentMesh
    })
    mockIpc('app', 'removeMeshMember', async (fp: unknown) => {
      currentMesh = {
        ...currentMesh,
        roster: currentMesh.roster.filter((m) => m.key !== fp),
        grants: currentMesh.grants.filter((g) => g.memberFingerprint !== fp),
      }
      return currentMesh
    })
    mockIpc('app', 'startMeshAdmit', async () => {
      if (p.admitError) throw new Error(p.admitError)
      return {
        qrUrl: `${INVITE_URL}&code=482910`,
        inviteUrl: INVITE_URL,
        code: '482910',
        channelId: 'room-1',
        relayUrl: 'wss://relay.superone.dev',
      }
    })
    mockIpc('app', 'joinSshNodeToMesh', async () => currentMesh)
    // What the Studio grants this desktop, kept on the Studio.
    let remoteGrants: MeshRemoteGrants = {
      grants: [{ member: 'Hangqi MacBook Pro', memberFingerprint: SELF_KEY, capability: 'agent', scope: null, writtenBy: 'Hangqis-Studio' }],
      disabledCapabilities: ['computer'],
    }
    mockIpc('app', 'getMeshRemoteGrants', async () => remoteGrants)
    mockIpc('app', 'setMeshRemoteGrants', async (input: unknown) => {
      const { grants } = input as { grants: Array<{ capability: string; scope?: Record<string, unknown> | null }> }
      remoteGrants = {
        ...remoteGrants,
        grants: grants.map((grant) => ({
          member: 'Hangqi MacBook Pro',
          memberFingerprint: SELF_KEY,
          capability: grant.capability,
          scope: grant.scope ? JSON.stringify(grant.scope) : null,
          writtenBy: 'Hangqi MacBook Pro',
        })),
      }
      return remoteGrants
    })
    mockIpc('app', 'cancelMeshAdmit', async () => undefined)
    mockIpc('app', 'onMeshAdmitEvent', () => () => {})
    mockIpc('app', 'joinMesh', async () => currentMesh)
    mockIpc('app', 'handoverMesh', async () => ({ ...currentMesh, isOwner: false }))
    mockIpc('app', 'listPairedDevices', async () => devices)
    mockIpc('app', 'setPairedDeviceEnabled', async () => undefined)
    mockIpc('app', 'removePairedDevice', async (id: unknown) => { devices = devices.filter((d) => d.id !== id) })
    mockIpc('app', 'listNodeHostControllers', async () => controllers)
    mockIpc('app', 'setNodeHostControllerEnabled', async () => undefined)
    mockIpc('app', 'removeNodeHostController', async (id: unknown) => { controllers = controllers.filter((c) => c.id !== id) })
    mockIpc('app', 'getHostname', async () => 'hangqi-mbp.local')
    mockIpc('app', 'getRelayStatus', async () => p.relay ?? true)
    mockIpc('app', 'getLanStatus', async () => p.lan ?? true)
    mockIpc('app', 'saveRemoteConfig', async () => undefined)
    mockIpc('app', 'getMobileAppDownloads', async () => STABLE_DOWNLOADS)
    mockIpc('app', 'onDeviceStatusChanged', () => () => {})
    mockIpc('app', 'onNodeHostChanged', () => () => {})
    mockIpc('app', 'onPairingCodeReceived', () => () => {})
    mockIpc('app', 'onPairingExpired', () => () => {})
    mockIpc('app', 'onPairingAlreadyPaired', () => () => {})
    const prev = useAppStore.getState()
    useAppStore.setState({
      remoteConfig: { enabled: p.enabled ?? true, masterSecret: 'secret', deviceId: 'dev-1', relayUrl: 'wss://relay.superone.dev' },
      experimentalMeshEnabled: true,
    })
    const environments = p.environments ?? (p.withEnvironments === false ? [] : ENVIRONMENT_ITEMS)
    const local = p.localHarnessIds
      ? [{ connectionId: 'local', environmentId: 'env-local', kind: 'local', label: 'Hangqi MacBook Pro', state: 'connected', capabilities: { harnessIds: p.localHarnessIds } } as unknown as (typeof ENVIRONMENT_ITEMS)[number]]
      : []
    const restoreEnv = mockEnvironmentApi([...local, ...environments])
    return () => {
      restoreEnv()
      useAppStore.setState({ remoteConfig: prev.remoteConfig, experimentalMeshEnabled: prev.experimentalMeshEnabled })
    }
  },
  decorators: [
    (Story) => (
      <div className="h-[820px] w-full bg-background text-foreground">
        <Story />
      </div>
    ),
  ],
}

export default meta
type Story = StoryObj<typeof UnifiedMeshRemotePage>

export const RadialGraphPure: Story = {
  parameters: { devices: LEGACY_PHONES, controllers: LEGACY_CONTROLLERS },
}

export const CenterNodeDrawerOpen: Story = {
  parameters: { devices: LEGACY_PHONES },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await userEvent.click(await canvas.findByText('Hangqi MacBook Pro'))
    await expect(await canvas.findByText('Offered Capabilities')).toBeInTheDocument()
  },
}

/** The Studio is matched to its environment, so the graph shows the environment's label. */
async function openStudio(canvasElement: HTMLElement, name = 'Hangqis-Studio') {
  const canvas = within(canvasElement)
  await userEvent.click(await canvas.findByText(name))
  return canvas
}

async function openGrants(canvasElement: HTMLElement, name?: string) {
  const canvas = await openStudio(canvasElement, name)
  await userEvent.click(await canvas.findByRole('tab', { name: 'It Controls Me' }))
  return canvas
}

/** I Control It: one action for the connection, what the Studio offers, and what it lets this desktop use. */
export const MemberControlTab: Story = {
  parameters: { devices: LEGACY_PHONES },
  play: async ({ canvasElement }) => {
    const canvas = await openStudio(canvasElement)
    await expect(await canvas.findByRole('button', { name: 'Disconnect' })).toBeInTheDocument()
    await expect(await canvas.findByText('What Hangqis-Studio Lets Me Use')).toBeInTheDocument()
  },
}

/** A desktop connected only through Mesh has no paired environment or harness list. */
export const MeshOnlyDesktopControl: Story = {
  parameters: {
    withEnvironments: false,
    mesh: {
      ...RICH_MESH,
      roster: RICH_MESH.roster.map((m) => m.key === STUDIO_KEY
        ? { ...m, name: 'Windows PC', offeredCapabilities: ['agent', 'browser'] }
        : m),
      grants: [],
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = await openStudio(canvasElement, 'Windows PC')
    await expect(await canvas.findByText('Agent & Workspace')).toBeInTheDocument()
    await expect(canvas.getByText('Browser Control')).toBeInTheDocument()
    await expect(canvas.queryByText('Computer Use')).not.toBeInTheDocument()
  },
}

/** A live Agent grant exposes a desktop without granting access to its administration. */
export const MeshDesktopEnvironment: Story = {
  parameters: {
    ...MeshOnlyDesktopControl.parameters,
    environments: [{
      connectionId: `mesh-${STUDIO_KEY}`, environmentId: 'env-studio', label: 'Windows PC',
      kind: 'remote', state: 'connected', meshOnly: true, endpointProfiles: [],
      platform: { os: 'windows', arch: 'x64' }, capabilities: { harnessIds: ['codex'] },
    }],
  },
  play: async ({ canvasElement }) => {
    const canvas = await openStudio(canvasElement, 'Windows PC')
    await expect(await canvas.findByRole('button', { name: 'Disconnect' })).toBeInTheDocument()
    await expect(canvas.getByText('codex')).toBeInTheDocument()
    await expect(canvas.queryByText('What Windows PC Lets Me Use')).not.toBeInTheDocument()
  },
}

/** It Controls Me with Full Control off: six switches, Agent narrowed to two harnesses. */
export const MemberGrantsDrawerOpen: Story = {
  parameters: { devices: LEGACY_PHONES },
  play: async ({ canvasElement }) => {
    const canvas = await openGrants(canvasElement)
    await expect(await canvas.findByRole('switch', { name: 'Full Control' })).not.toBeChecked()
    await expect(canvas.getByRole('switch', { name: 'Browser Control' })).toBeChecked()
  },
}

/** A member this device gives nothing: capabilities can be granted, and no block is offered for it. */
export const MemberGivenNothing: Story = {
  parameters: { devices: LEGACY_PHONES },
  play: async ({ canvasElement }) => {
    const canvas = await openGrants(canvasElement, 'RTX 5090 Node')
    await expect(await canvas.findByRole('switch', { name: 'Browser Control' })).not.toBeChecked()
    await expect(canvas.queryByRole('button', { name: /^Block / })).not.toBeInTheDocument()
  },
}

/** Local limits: Computer off on this device, Browser blocked for Mac Studio, admin access from its role. */
export const MemberLockedByDevice: Story = {
  parameters: { devices: LEGACY_PHONES, mesh: { ...RICH_MESH, memberBlocks: { [STUDIO_KEY]: ['browser'] } } },
  play: async ({ canvasElement }) => {
    const canvas = await openGrants(canvasElement)
    await expect(canvas.getByRole('switch', { name: 'Browser Control' })).toBeDisabled()
    await expect(canvas.getByText('Switched off on this device')).toBeInTheDocument()
    await expect(canvas.getByText('Held as mesh admin')).toBeInTheDocument()
  },
}

/** Full Control on: only the separate admin switch stays visible. */
export const MemberFullControl: Story = {
  parameters: {
    mesh: {
      ...RICH_MESH,
      grants: [{ member: 'Mac Studio', memberFingerprint: STUDIO_KEY, capability: '*', scope: null, writtenBy: 'Hangqi MacBook Pro' }],
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = await openGrants(canvasElement)
    await expect(await canvas.findByRole('switch', { name: 'Full Control' })).toBeChecked()
    await expect(canvas.queryByRole('switch', { name: 'Browser Control' })).not.toBeInTheDocument()
  },
}

/** Agent narrowed to this desktop's harnesses; the picker is open. */
export const MemberHarnessScope: Story = {
  parameters: { localHarnessIds: ['claude', 'codex', 'opencode', 'acp-grok'] },
  play: async ({ canvasElement }) => {
    const canvas = await openGrants(canvasElement)
    await userEvent.click(await canvas.findByRole('button', { name: /Harnesses:/ }))
    await expect(await canvas.findByRole('button', { name: 'opencode' })).toHaveAttribute('aria-pressed', 'false')
  },
}

/** Pause, hand over, copy fingerprint and remove live in the drawer's menu. */
export const MemberActionsMenu: Story = {
  parameters: { devices: LEGACY_PHONES },
  play: async ({ canvasElement }) => {
    const canvas = await openStudio(canvasElement)
    await userEvent.click(await canvas.findByRole('button', { name: 'More Actions' }))
    const body = within(canvasElement.ownerDocument.body)
    await expect(await body.findByRole('menuitem', { name: 'Remove from Mesh' })).toBeInTheDocument()
  },
}

/** A paused phone reads as paused in the header, and the menu offers Resume. */
export const SuspendedPhoneDrawer: Story = {
  parameters: {
    withEnvironments: false,
    mesh: {
      ...RICH_MESH,
      roster: RICH_MESH.roster.map((m) => m.key === PHONE_KEY ? { ...m, presence: 'suspended', suspended: true } : m),
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = await openStudio(canvasElement, 'iPhone 16 Pro')
    await userEvent.click(await canvas.findByRole('button', { name: 'More Actions' }))
    const body = within(canvasElement.ownerDocument.body)
    await expect(await body.findByRole('menuitem', { name: 'Resume Access' })).toBeInTheDocument()
  },
}

export const NarrowDrawer: Story = {
  parameters: { devices: LEGACY_PHONES },
  decorators: [(Story) => <div className="h-[820px] w-[420px]"><Story /></div>],
  play: async ({ canvasElement }) => {
    await openGrants(canvasElement)
  },
}

export const EmptyAutoCreatedMesh: Story = {
  parameters: {
    withEnvironments: false,
    mesh: {
      inMesh: true,
      meshId: SELF_KEY,
      selfKey: SELF_KEY,
      isOwner: true,
      isAdmin: true,
      disabledCapabilities: [],
      roster: [RICH_MESH.roster[0]!],
      grants: [],
      dictation: [{ id: 'local', name: 'Hangqi MacBook Pro', kind: 'local', available: true }],
    },
  },
}

export const NotInMesh: Story = {
  parameters: {
    withEnvironments: false,
    mesh: { inMesh: false, disabledCapabilities: [], roster: [], grants: [], dictation: [] },
  },
}

export const FrozenAndSuspendedStates: Story = {
  parameters: {
    withEnvironments: false,
    mesh: {
      ...RICH_MESH,
      frozen: true,
      warning: 'The roster key is a file.',
      roster: RICH_MESH.roster.map((m) =>
        m.key === PHONE_KEY ? { ...m, presence: 'suspended', suspended: true } : m,
      ),
    },
  },
}

async function openAddMenu(canvasElement: HTMLElement) {
  const canvas = within(canvasElement)
  await userEvent.click((await canvas.findAllByRole('button', { name: 'Add Device' }))[0]!)
  return within(canvasElement.ownerDocument.body)
}

/** Two groups: add to this mesh (phone, SSH host, desktop), then join another mesh. */
export const AddDeviceMenu: Story = {
  parameters: { withEnvironments: false },
  play: async ({ canvasElement }) => {
    const body = await openAddMenu(canvasElement)
    await expect(await body.findByRole('menuitem', { name: 'Add Phone' })).not.toHaveAttribute('data-disabled')
    await expect(body.getByRole('menuitem', { name: 'Join Another Mesh' })).toBeInTheDocument()
  },
}

/** A plain member cannot add devices; joining another mesh stays available. */
export const AddDeviceMenuMemberOnly: Story = {
  parameters: { withEnvironments: false, mesh: { ...RICH_MESH, isOwner: false, isAdmin: false } },
  play: async ({ canvasElement }) => {
    const body = await openAddMenu(canvasElement)
    await expect(await body.findByText('Only the mesh owner or an admin can add devices.')).toBeInTheDocument()
    await expect(body.getByRole('menuitem', { name: 'Add Desktop' })).toHaveAttribute('data-disabled')
    await expect(body.getByRole('menuitem', { name: 'Join Another Mesh' })).not.toHaveAttribute('data-disabled')
  },
}

/** Add Phone: a QR carrying the room and the code. */
export const AddPhoneDialog: Story = {
  parameters: { withEnvironments: false },
  play: async ({ canvasElement }) => {
    const body = await openAddMenu(canvasElement)
    await userEvent.click(await body.findByRole('menuitem', { name: 'Add Phone' }))
    await expect(await body.findByText('Scan with SuperOne on your phone.')).toBeInTheDocument()
    await expect(body.getByText('482910')).toBeInTheDocument()
  },
}

/** Add Desktop: a shareable link without the code, and the code shown apart. */
export const AddDesktopDialog: Story = {
  parameters: { withEnvironments: false },
  play: async ({ canvasElement }) => {
    const body = await openAddMenu(canvasElement)
    await userEvent.click(await body.findByRole('menuitem', { name: 'Add Desktop' }))
    await expect(await body.findByLabelText('Invite Link')).toHaveValue(INVITE_URL)
    await expect(body.getByText('482910')).toBeInTheDocument()
  },
}

export const AddDesktopFailed: Story = {
  parameters: { withEnvironments: false, admitError: 'Relay is unreachable' },
  play: async ({ canvasElement }) => {
    const body = await openAddMenu(canvasElement)
    await userEvent.click(await body.findByRole('menuitem', { name: 'Add Desktop' }))
    await expect(await body.findByText('Relay is unreachable')).toBeInTheDocument()
    await expect(body.getByRole('button', { name: 'Generate New Code' })).toBeInTheDocument()
  },
}

/** Add SSH Host: the SSH dialog, which joins the host to this mesh after adding it. */
export const AddSshHostDialog: Story = {
  parameters: { withEnvironments: false },
  play: async ({ canvasElement }) => {
    const body = await openAddMenu(canvasElement)
    await userEvent.click(await body.findByRole('menuitem', { name: 'Add SSH Host' }))
    await expect(await body.findByRole('heading', { name: 'Add SSH Host' })).toBeInTheDocument()
  },
}

/** Join Another Mesh: the code is required unless the link carries one. */
export const JoinAnotherMeshDialog: Story = {
  parameters: { withEnvironments: false },
  play: async ({ canvasElement }) => {
    const body = await openAddMenu(canvasElement)
    await userEvent.click(await body.findByRole('menuitem', { name: 'Join Another Mesh' }))
    await userEvent.type(await body.findByLabelText('Invite Link'), INVITE_URL)
    await expect(body.getByRole('button', { name: 'Join Mesh' })).toBeDisabled()
    await userEvent.type(body.getByLabelText('6-Digit Code'), '482910')
    await expect(body.getByRole('button', { name: 'Join Mesh' })).toBeEnabled()
  },
}

async function openLeave(canvasElement: HTMLElement) {
  await openStudio(canvasElement, 'Hangqi MacBook Pro')
  const body = within(canvasElement.ownerDocument.body)
  await userEvent.click(await body.findByRole('button', { name: 'Leave Mesh' }))
  return body
}

/** Leaving names who the rest of the mesh then cannot reach, and offers taking the brought members along. */
export const LeaveMeshDialog: Story = {
  parameters: {
    withEnvironments: false,
    leavePreview: { unreachable: ['RTX 5090 Node'], brought: ['Mac Studio', 'RTX 5090 Node'], returnsTo: 'Office iMac' },
  },
  play: async ({ canvasElement }) => {
    const body = await openLeave(canvasElement)
    await expect(await body.findByText('The rest of the mesh then cannot reach: RTX 5090 Node')).toBeInTheDocument()
    await expect(body.getByRole('radio', { name: /Leave Alone/ })).toBeChecked()
  },
}

/** Nothing depends on this desktop and it brought no one: only Leave Alone. */
export const LeaveMeshAloneOnly: Story = {
  parameters: { withEnvironments: false, leavePreview: { unreachable: [], brought: [], returnsTo: null } },
  play: async ({ canvasElement }) => {
    const body = await openLeave(canvasElement)
    await expect(await body.findByRole('radio', { name: /Leave Alone/ })).toBeChecked()
    await expect(body.queryByRole('radio', { name: /Leave With/ })).not.toBeInTheDocument()
  },
}

export const LeaveMeshLoading: Story = {
  parameters: { withEnvironments: false, leavePreview: null },
  play: async ({ canvasElement }) => {
    const body = await openLeave(canvasElement)
    await expect(await body.findByText('Loading...')).toBeInTheDocument()
  },
}

/** Join Another Mesh offers the connected members to bring along, all selected. */
export const JoinAnotherMeshBringAlong: Story = {
  play: async ({ canvasElement }) => {
    const body = await openAddMenu(canvasElement)
    await userEvent.click(await body.findByRole('menuitem', { name: 'Join Another Mesh' }))
    await expect(await body.findByText('Bring Along')).toBeInTheDocument()
    await expect(body.getByRole('checkbox', { name: 'Mac Studio' })).toBeChecked()
  },
}

/** With an admin phone in the mesh, Add Desktop also shows a QR for that phone. */
export const AddDesktopAdminPhoneQr: Story = {
  parameters: {
    withEnvironments: false,
    mesh: {
      ...RICH_MESH,
      roster: RICH_MESH.roster.map((m) => (m.key === PHONE_KEY ? { ...m, admin: true, rosterKey: '12'.repeat(32) } : m)),
    },
  },
  play: async ({ canvasElement }) => {
    const body = await openAddMenu(canvasElement)
    await userEvent.click(await body.findByRole('menuitem', { name: 'Add Desktop' }))
    await expect(await body.findByText(/An admin phone of the joining desktop/)).toBeInTheDocument()
  },
}

/** The owner makes a member that offered a roster key an admin. */
export const MakeAdminMenu: Story = {
  parameters: {
    withEnvironments: false,
    mesh: {
      ...RICH_MESH,
      roster: RICH_MESH.roster.map((m) => (m.key === PHONE_KEY ? { ...m, rosterKey: '12'.repeat(32) } : m)),
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = await openStudio(canvasElement, 'iPhone 16 Pro')
    await userEvent.click(await canvas.findByRole('button', { name: 'More Actions' }))
    const body = within(canvasElement.ownerDocument.body)
    await expect(await body.findByRole('menuitem', { name: 'Make Admin' })).toBeInTheDocument()
  },
}

export const NarrowLayout: Story = {
  parameters: { devices: LEGACY_PHONES, controllers: LEGACY_CONTROLLERS },
  decorators: [(Story) => <div className="h-[820px] w-[520px]"><Story /></div>],
}

const MULTI_OS_MESH: MeshDevicesSnapshot = {
  ...RICH_MESH,
  roster: [
    { id: 'env-local', key: SELF_KEY, name: 'Hangqi MacBook Pro', kind: 'desktop', presence: 'online', entry: true, owner: true, admin: true, epoch: 1 },
    { id: 'env-win', key: '11'.repeat(32), name: 'Windows 11 PC', kind: 'desktop', presence: 'online', throughEntry: true, routePath: 'lan', epoch: 1 },
    { id: 'env-iphone', key: '22'.repeat(32), name: 'iPhone 16 Pro', kind: 'phone', presence: 'online', throughEntry: true, routePath: 'relay', epoch: 1 },
    { id: 'env-android', key: '33'.repeat(32), name: 'Pixel 9 Android', kind: 'phone', presence: 'online', throughEntry: true, routePath: 'relay', epoch: 1 },
    { id: 'env-ubuntu', key: '44'.repeat(32), name: 'Ubuntu GPU Server', kind: 'node', presence: 'online', throughEntry: true, routePath: 'tailscale', epoch: 1 },
    { id: 'env-debian', key: '55'.repeat(32), name: 'Debian NAS', kind: 'node', presence: 'online', throughEntry: true, routePath: 'lan', epoch: 1 },
    { id: 'env-arch', key: '66'.repeat(32), name: 'Arch Linux Box', kind: 'node', presence: 'online', throughEntry: true, routePath: 'ssh', epoch: 1 },
    { id: 'env-tux', key: '77'.repeat(32), name: 'Linux Edge Node', kind: 'node', presence: 'online', throughEntry: true, routePath: 'direct', epoch: 1 },
  ],
  grants: [],
  activity: [],
}

const MULTI_OS_CONTROLLERS: NodeHostController[] = [
  { id: 'ctrl-win', label: 'Office Windows PC', pairedAt: Date.now() - 86_400_000, lastUsedAt: Date.now(), enabled: true, platform: 'win32', path: 'lan' },
]

export const MultiOsIconsShowcase: Story = {
  parameters: {
    withEnvironments: false,
    mesh: MULTI_OS_MESH,
    controllers: MULTI_OS_CONTROLLERS,
  },
}

const LARGE_OS_NAMES = [
  'MacBook Pro',
  'Mac Studio',
  'Mac mini',
  'Windows 11 Workstation',
  'Windows Build PC',
  'iPhone 16 Pro',
  'iPad Pro',
  'Pixel 9 Android',
  'Galaxy Android',
  'Ubuntu GPU Node',
  'Debian Storage',
  'Fedora Dev Box',
  'Arch Linux Rig',
  'CentOS Gateway',
  'Red Hat Enterprise',
  'Rocky Linux Worker',
  'Linux Mint Desktop',
  'Kali Security Box',
  'AlmaLinux Server',
  'Linux Edge Sensor',
]

function buildLargeMeshSnapshot(): MeshDevicesSnapshot {
  const routes: Array<'lan' | 'tailscale' | 'relay' | 'ssh' | 'direct'> = ['lan', 'tailscale', 'relay', 'ssh', 'direct']
  const presences: Array<'online' | 'offline' | 'needs-upgrade' | 'suspended'> = [
    'online',
    'online',
    'online',
    'online',
    'offline',
    'needs-upgrade',
    'suspended',
  ]
  const roster: MeshDevicesSnapshot['roster'] = [
    { id: 'env-local', key: SELF_KEY, name: 'Hangqi MacBook Pro', kind: 'desktop', presence: 'online', entry: true, owner: true, admin: true, epoch: 1 },
  ]
  const ring1Keys: string[] = []
  for (let i = 0; i < 48; i += 1) {
    const hex = (i + 10).toString(16).padStart(2, '0')
    const key = hex.repeat(32)
    const osName = LARGE_OS_NAMES[i % LARGE_OS_NAMES.length]!
    const isPhone = /iPhone|iPad|Android/.test(osName)
    const isLinuxNode = /Ubuntu|Debian|Fedora|Arch|CentOS|Red Hat|Rocky|Mint|Kali|Alma|Linux/.test(osName)
    const kind: 'desktop' | 'phone' | 'node' = isPhone ? 'phone' : isLinuxNode ? 'node' : 'desktop'
    const presence = presences[i % presences.length]!
    const parentIdx = i < 36 ? i % 12 : 12 + (i % 12)
    const parentKey = i >= 12 ? (i < 36 ? ring1Keys[parentIdx] : roster[1 + parentIdx]?.key) : undefined
    const parentName = i >= 12 ? roster[1 + parentIdx]?.name : undefined
    if (i < 12) ring1Keys.push(key)
    roster.push({
      id: `env-large-${i + 1}`,
      key,
      name: `${osName} #${i + 1}`,
      kind,
      presence,
      suspended: presence === 'suspended',
      throughEntry: true,
      admin: i < 2,
      routePath: routes[i % routes.length]!,
      epoch: 1,
      ...(parentKey ? { viaKey: parentKey, viaName: parentName } : {}),
    })
  }
  const grants: MeshDevicesSnapshot['grants'] = [
    { member: roster[1]!.name, memberFingerprint: roster[1]!.key, capability: 'ai.provider', scope: null, writtenBy: 'Hangqi MacBook Pro', passedOn: { origin: 'Ubuntu Whisper Box', originKey: 'fa'.repeat(32), path: 'Ubuntu Whisper Box → Hub' } },
    { member: roster[2]!.name, memberFingerprint: roster[2]!.key, capability: 'browser', scope: null, writtenBy: 'Hangqi MacBook Pro', passedOn: { origin: 'Debian Scraper', originKey: 'fb'.repeat(32), path: 'Debian Scraper → Hub' } },
  ]
  return {
    inMesh: true,
    meshId: SELF_KEY,
    selfKey: SELF_KEY,
    isOwner: true,
    isAdmin: true,
    disabledCapabilities: [],
    roster,
    grants,
    dictation: [{ id: 'local', name: 'Hangqi MacBook Pro', kind: 'local', available: true }],
  }
}

const LARGE_LEGACY_PHONES: PairedDevice[] = [
  { id: 'lg-p1', name: 'Legacy iPhone', pairedAt: new Date().toISOString(), lastSeenAt: new Date().toISOString(), online: true, transport: 'relay', enabled: true },
  { id: 'lg-p2', name: 'Legacy Android', pairedAt: new Date().toISOString(), lastSeenAt: new Date().toISOString(), online: false, transport: 'lan', enabled: true },
]

const LARGE_LEGACY_CONTROLLERS: NodeHostController[] = [
  { id: 'lg-c1', label: 'Legacy Mac mini', pairedAt: Date.now(), lastUsedAt: Date.now(), enabled: true, platform: 'darwin', path: 'lan' },
  { id: 'lg-c2', label: 'Legacy Windows Server', pairedAt: Date.now(), lastUsedAt: Date.now(), enabled: true, platform: 'win32', path: 'lan' },
  { id: 'lg-c3', label: 'Legacy Linux Controller', pairedAt: Date.now(), lastUsedAt: Date.now(), enabled: true, platform: 'linux', path: null },
]

export const LargeMesh50Plus: Story = {
  parameters: {
    withEnvironments: false,
    mesh: buildLargeMeshSnapshot(),
    devices: LARGE_LEGACY_PHONES,
    controllers: LARGE_LEGACY_CONTROLLERS,
  },
}

export const SelfDesktopHubInspector: Story = {
  parameters: { withEnvironments: false },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await userEvent.click(await canvas.findByText('Hangqi MacBook Pro'))
    await expect(await canvas.findByText('Mesh & Connections')).toBeInTheDocument()
    await expect(await canvas.findByText('Capabilities Shared With This Device')).toBeInTheDocument()
  },
}

export const PeerDesktopWithDownstreamNodes: Story = {
  parameters: { withEnvironments: false },
  play: async ({ canvasElement }) => {
    const canvas = await openGrants(canvasElement, 'Mac Studio')
    await userEvent.click(await canvas.findByRole('button', { name: 'Advanced' }))
    await expect(await canvas.findByText('Pass On From Other Devices')).toBeInTheDocument()
    await expect(await canvas.findByText('Path: RTX 5090 Node → Hangqi MacBook Pro → Mac Studio')).toBeInTheDocument()
  },
}

export const RemoteNodeInspector: Story = {
  parameters: { withEnvironments: true },
  play: async ({ canvasElement }) => {
    const canvas = await openStudio(canvasElement, 'gpu-workstation')
    await expect(await canvas.findByRole('tab', { name: 'I Control It' })).toBeInTheDocument()
  },
}

export const PhoneInspector: Story = {
  parameters: { withEnvironments: false },
  play: async ({ canvasElement }) => {
    const canvas = await openStudio(canvasElement, 'iPhone 16 Pro')
    await expect(await canvas.findByRole('switch', { name: 'Full Control' })).toBeChecked()
  },
}

/** Archived managed meshes in the mesh selector, to return to or forget. */
export const ArchivedMeshProfiles: Story = {
  parameters: {
    withEnvironments: false,
    mesh: {
      ...RICH_MESH,
      meshes: [
        { meshId: RICH_MESH.meshId!, type: 'managed', name: 'Hangqi MacBook Pro', memberCount: RICH_MESH.roster.length, left: false },
        { meshId: 'ab'.repeat(32), type: 'managed', name: 'Office Mac mini', memberCount: 4, left: true },
        { meshId: 'cd'.repeat(32), type: 'managed', memberCount: 1, left: true },
      ],
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await userEvent.click(await canvas.findByRole('button', { name: "Mesh: Hangqi MacBook Pro's mesh" }))
    const menu = within(document.body)
    await expect(await menu.findByText("Office Mac mini's mesh")).toBeInTheDocument()
    await expect(menu.getAllByRole('menuitem', { name: /^Return to/ })).toHaveLength(2)
  },
}

export const RefreshAfterRejoin: Story = {
  parameters: {
    discoverOnRefresh: true,
    withEnvironments: false,
    mesh: { ...RICH_MESH, roster: RICH_MESH.roster.slice(0, 1), grants: [], held: [] },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await userEvent.click(await canvas.findByRole('button', { name: 'Refresh Devices' }))
    await expect(await canvas.findByRole('button', { name: 'Refreshing devices…' })).toBeDisabled()
    await userEvent.click(await canvas.findByText('Mac Studio'))
    await userEvent.click(await canvas.findByRole('button', { name: 'Reconnect' }))
  },
}
