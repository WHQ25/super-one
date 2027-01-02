import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, userEvent, waitFor, within } from 'storybook/test'
import type { EnvironmentListItem, EnvironmentUsageSample } from '@superone/shared/environment'
import type { PairedDevice } from '@superone/shared/agent-types'
import type { MeshDevice, MeshDevicesSnapshot, MeshSummaryView } from '@superone/shared/mesh/devices-view'
import { mockIpc } from '../../../../../.storybook/mock-ipc'
import { useAppStore } from '@/stores/app'
import { mockEnvironmentApi } from '../settings/environments/story-fixtures'
import { STABLE_DOWNLOADS } from '../settings/mobile-app-download-fixtures'
import { UnifiedMeshRemotePage } from './UnifiedMeshRemotePage'

const SELF = 'aa'.repeat(32)
const MINI = 'bb'.repeat(32)
const PHONE = 'cc'.repeat(32)
const VPS = 'dd'.repeat(32)
const PC = 'ee'.repeat(32)
const FRIEND = 'ff'.repeat(32)
const HOME_ID = '11'.repeat(32)
const FRIEND_ID = '22'.repeat(32)
const ALL = ['agent', 'browser', 'computer', 'device', 'ai.provider', 'access']

const self: MeshDevice = { id: 'env-self', key: SELF, name: 'MacBook Pro', kind: 'desktop', presence: 'online', entry: true, admin: true, controller: true, worker: true, epoch: 1 }
const HOME_ROSTER: MeshDevice[] = [
  self,
  { id: 'env-mini', key: MINI, name: 'Mac mini', kind: 'desktop', presence: 'online', admin: true, controller: true, worker: true, routePath: 'lan', offeredCapabilities: ALL, epoch: 1 },
  { id: 'env-vps', key: VPS, name: 'Tokyo VPS', kind: 'node', presence: 'online', controller: false, worker: true, viaKey: MINI, viaName: 'Mac mini', routePath: 'tailscale', offeredCapabilities: ['agent', 'browser', 'access'], epoch: 1 },
  { id: 'env-pc', key: PC, name: 'Studio PC', kind: 'desktop', presence: 'offline', admin: true, controller: true, worker: true, epoch: 1 },
  { id: 'env-phone', key: PHONE, name: 'iPhone 16 Pro', kind: 'phone', presence: 'online', admin: true, controller: true, routePath: 'relay', epoch: 1 },
]
const FRIEND_ROSTER: MeshDevice[] = [
  { ...self, controller: false, admin: false },
  { id: 'env-friend', key: FRIEND, name: 'Lin’s Desktop', kind: 'desktop', presence: 'online', admin: true, controller: true, worker: false, routePath: 'relay', epoch: 1 },
]
const MESHES: MeshSummaryView[] = [
  { meshId: HOME_ID, type: 'personal', name: 'My Devices', memberCount: HOME_ROSTER.length, left: false },
  { meshId: FRIEND_ID, type: 'personal', name: 'Render Farm', memberCount: FRIEND_ROSTER.length, left: false },
  { meshId: '33'.repeat(32), type: 'personal', name: 'Old Studio', memberCount: 3, left: true },
]

function environment(id: string, label: string, os: string, harnessIds: string[], machine?: EnvironmentListItem['machine'], local = false): EnvironmentListItem {
  return {
    connectionId: local ? 'local' : `mesh-${id}`, environmentId: id, label, kind: local ? 'local' : 'remote', state: 'connected',
    endpointProfiles: [], platform: { os, arch: 'arm64' }, capabilities: { harnessIds }, ...(local ? {} : { meshOnly: true }), ...(machine ? { machine } : {}),
  } as unknown as EnvironmentListItem
}
const GB = 1024 ** 3
const ENVIRONMENTS = [
  environment('env-self', 'MacBook Pro', 'darwin', ['claude', 'codex', 'opencode'], { os: 'macOS 26.1', cpuModel: 'Apple M4 Max', cpuCores: 14, memoryBytes: 48 * GB, gpus: ['Apple M4 Max'], gpuDetails: [{ name: 'Apple M4 Max', cores: 32 }] } as never, true),
  environment('env-mini', 'Mac mini', 'darwin', ['claude', 'codex'], { os: 'macOS 26.1', cpuModel: 'Apple M4', cpuCores: 10, memoryBytes: 32 * GB, gpus: ['Apple M4'], gpuDetails: [{ name: 'Apple M4', cores: 10 }] } as never),
  environment('env-vps', 'Tokyo VPS', 'linux', ['codex'], { os: 'Ubuntu 24.04', cpuCores: 4, memoryBytes: 8 * GB } as never),
]
const PAIRED: PairedDevice[] = [
  { id: 'old-phone', name: 'Work iPhone', pairedAt: '2026-10-01T00:00:00Z', lastSeenAt: '2026-12-01T00:00:00Z', online: true, transport: 'relay', enabled: true },
]

interface Params {
  rosters?: Record<string, MeshDevice[]>
  meshes?: MeshSummaryView[]
  devices?: PairedDevice[]
  /** Allow Control, which covers only devices paired before the meshes. */
  enabled?: boolean
  /** Harnesses of the Mac mini. */
  harnessIds?: string[]
  /** The devices are too old to report their load. */
  noUsage?: boolean
  /** Hardware and load of the Mac mini, for a computer with other parts. */
  machine?: EnvironmentListItem['machine']
  usage?: Partial<EnvironmentUsageSample>
  /** Creating a mesh fails with this message. */
  createError?: string
}

const meta: Meta<typeof UnifiedMeshRemotePage> = {
  title: 'Settings/PersonalMesh',
  component: UnifiedMeshRemotePage,
  parameters: { layout: 'fullscreen' },
  beforeEach: ({ parameters }) => {
    const p = parameters as Params
    let meshes = structuredClone(p.meshes ?? MESHES)
    const rosters = structuredClone(p.rosters ?? { [HOME_ID]: HOME_ROSTER, [FRIEND_ID]: FRIEND_ROSTER })
    let shown = meshes.find((mesh) => !mesh.left)?.meshId
    const snapshot = (): MeshDevicesSnapshot => {
      const mesh = meshes.find((row) => row.meshId === shown && !row.left) ?? meshes.find((row) => !row.left)
      if (!mesh) return { inMesh: false, meshes, roster: [], grants: [], dictation: [] }
      shown = mesh.meshId
      const roster = rosters[mesh.meshId] ?? [self]
      return {
        inMesh: true, meshId: mesh.meshId, meshType: 'personal', meshName: mesh.name, meshes, selfKey: SELF,
        isOwner: false, isAdmin: roster.find((row) => row.entry)?.controller === true, roster, grants: [], dictation: [],
      }
    }
    const patch = (key: unknown, change: Partial<MeshDevice>) => {
      rosters[shown!] = rosters[shown!]!.map((row) => (row.key === key ? { ...row, ...change } : row))
      return snapshot()
    }
    const setLeft = (meshId: unknown, left: boolean) => {
      meshes = meshes.map((row) => (row.meshId === meshId ? { ...row, left } : row))
      if (!left) shown = String(meshId)
      return snapshot()
    }
    mockIpc('app', 'getMeshDevicesView', async () => snapshot())
    mockIpc('app', 'selectMesh', async (meshId: unknown) => { shown = String(meshId); return snapshot() })
    mockIpc('app', 'createMesh', async (name: unknown) => {
      if (p.createError) throw new Error(p.createError)
      shown = '44'.repeat(32)
      meshes = [...meshes, { meshId: shown, type: 'personal', name: String(name), memberCount: 1, left: false }]
      return snapshot()
    })
    mockIpc('app', 'switchMeshProfile', async (meshId: unknown) => setLeft(meshId, false))
    mockIpc('app', 'leaveMesh', async () => setLeft(shown, true))
    mockIpc('app', 'forgetMeshProfile', async (meshId: unknown) => { meshes = meshes.filter((row) => row.meshId !== meshId); return snapshot() })
    mockIpc('app', 'setMeshWorker', async (worker: unknown) => patch(SELF, { worker: worker === true }))
    mockIpc('app', 'setMeshMemberController', async (key: unknown, controller: unknown) => patch(key, { controller: controller === true, admin: controller === true && rosters[shown!]!.find((row) => row.key === key)?.kind !== 'node' }))
    mockIpc('app', 'removeMeshMember', async (key: unknown) => {
      rosters[shown!] = rosters[shown!]!.filter((row) => row.key !== key)
      return snapshot()
    })
    mockIpc('app', 'refreshMeshDevices', async () => [])
    mockIpc('app', 'startMeshAdmit', async () => ({
      qrUrl: 'superone://mesh?channel=room&type=personal&code=482910', inviteUrl: 'superone://mesh?channel=room&type=personal', code: '482910', channelId: 'room', relayUrl: 'wss://relay.example',
    }))
    mockIpc('app', 'setMeshAdmitController', async () => undefined)
    mockIpc('app', 'cancelMeshAdmit', async () => undefined)
    mockIpc('app', 'joinMesh', async () => snapshot())
    mockIpc('app', 'joinSshNodeToMesh', async () => snapshot())
    mockIpc('app', 'listPairedDevices', async () => p.devices ?? [])
    mockIpc('app', 'listNodeHostControllers', async () => [])
    mockIpc('app', 'getHostname', async () => 'macbook-pro.local')
    mockIpc('app', 'getRelayStatus', async () => true)
    mockIpc('app', 'getLanStatus', async () => true)
    mockIpc('app', 'saveRemoteConfig', async () => undefined)
    mockIpc('app', 'getMobileAppDownloads', async () => STABLE_DOWNLOADS)
    for (const event of ['onMeshAdmitEvent', 'onDeviceStatusChanged', 'onNodeHostChanged', 'onPairingCodeReceived', 'onPairingExpired', 'onPairingAlreadyPaired'] as const) {
      mockIpc('app', event, () => () => {})
    }
    const prev = useAppStore.getState()
    useAppStore.setState({
      remoteConfig: { enabled: p.enabled ?? true, masterSecret: 'secret', deviceId: 'dev-1', relayUrl: 'wss://relay.example' },
      experimentalMeshEnabled: true,
    })
    const environments = ENVIRONMENTS.map((item) => (item.environmentId !== 'env-mini' ? item : {
      ...item,
      ...(p.harnessIds ? { capabilities: { ...item.capabilities!, harnessIds: p.harnessIds as never } } : {}),
      ...(p.machine ? { machine: p.machine } : {}),
    }))
    const restore = mockEnvironmentApi(environments)
    window.environment.memory = async (connectionId) => {
      const machine = environments.find((item) => item.connectionId === connectionId)?.machine
      const totalBytes = machine?.memoryBytes ?? null
      if (p.noUsage || totalBytes === null) return { totalBytes, freeBytes: null, cpuPercent: null }
      return { totalBytes, freeBytes: Math.round(totalBytes * 0.64), cpuPercent: 18, gpus: machine?.gpus?.map((name) => ({ name, percent: 7 })), ...p.usage }
    }
    return () => {
      restore()
      useAppStore.setState({ remoteConfig: prev.remoteConfig, experimentalMeshEnabled: prev.experimentalMeshEnabled })
    }
  },
  decorators: [(Story) => <div className="h-[820px] w-full bg-background text-foreground"><Story /></div>],
}

export default meta
type Story = StoryObj<typeof UnifiedMeshRemotePage>

async function open(canvasElement: HTMLElement, name: string) {
  const canvas = within(canvasElement)
  const card = await waitFor(() => {
    const found = canvasElement.querySelectorAll<HTMLElement>('[data-graph-node]')
    const match = [...found].find((node) => node.textContent?.includes(name))
    if (!match) throw new Error(`no device named ${name}`)
    return match
  })
  await userEvent.click(card)
  await waitFor(() => expect(canvasElement.querySelector('[data-mesh-personal]')).not.toBeNull())
  return canvas
}

/** The selector is rendered outside the canvas, so its items are read from the page. */
async function openSelector(canvasElement: HTMLElement) {
  await waitFor(() => expect(canvasElement.querySelector('[data-mesh-option], [data-graph-node="mesh:' + MINI + '"]')).not.toBeNull())
  await userEvent.click(canvasElement.querySelector<HTMLElement>('[data-mesh-selector]')!)
  return within(canvasElement.ownerDocument.body)
}

/** Every device, with the VPS reached through the Mac mini and arrows from controllers to workers. */
export const Graph: Story = {}

export const ThisDevice: Story = {
  play: async ({ canvasElement }) => { await open(canvasElement, 'MacBook Pro') },
}

const controllerBox = { name: /Controller|指挥端/ }

/** Giving up its own Controller role is asked first, since only another controller can give it back. */
export const GiveUpControllerConfirm: Story = {
  play: async ({ canvasElement }) => {
    const canvas = await open(canvasElement, 'MacBook Pro')
    await userEvent.click(canvas.getByRole('checkbox', controllerBox))
    await expect(canvas.getByRole('alertdialog')).toBeInTheDocument()
    await expect(canvas.getByRole('checkbox', controllerBox)).toBeChecked()
  },
}

/** After that it is locked here, and Worker is the one role left. */
export const GaveUpController: Story = {
  play: async (context) => {
    await GiveUpControllerConfirm.play!(context)
    const canvas = within(context.canvasElement)
    await userEvent.click(canvas.getByRole('button', { name: /^(Turn Off Controller|关闭指挥端)$/ }))
    await waitFor(() => expect(canvas.getByRole('checkbox', controllerBox)).not.toBeChecked())
    await expect(canvas.getByRole('checkbox', controllerBox)).toBeDisabled()
    await expect(canvas.getByRole('checkbox', { name: /Worker|工作端/ })).toBeDisabled()
    await expect(canvas.queryByRole('alertdialog')).toBeNull()
  },
}

/** The only device that manages the mesh has to stay a controller. */
export const OnlyController: Story = {
  parameters: { rosters: { [HOME_ID]: [self, HOME_ROSTER[2]!] } },
  play: async ({ canvasElement }) => {
    const canvas = await open(canvasElement, 'MacBook Pro')
    await expect(canvas.getByRole('checkbox', controllerBox)).toBeDisabled()
    await expect(canvas.getByRole('checkbox', { name: /Worker|工作端/ })).toBeEnabled()
  },
}

/** Worker turned off: the computer controls the others and none can use it. */
export const ThisDeviceControllerOnly: Story = {
  parameters: { rosters: { [HOME_ID]: [{ ...self, worker: false }, ...HOME_ROSTER.slice(1)] } },
  play: async ({ canvasElement }) => {
    await open(canvasElement, 'MacBook Pro')
    await expect(canvasElement.querySelector('[data-mesh-roles]')?.querySelectorAll('[role="checkbox"][data-state="checked"]')).toHaveLength(1)
  },
}

export const Computer: Story = {
  play: async ({ canvasElement }) => {
    await open(canvasElement, 'Mac mini')
    await expect(canvasElement.querySelector('[data-mesh-roles]')).toHaveTextContent(/(允许其他设备控制|Lets others control it)$/)
    await expect(canvasElement.querySelectorAll('[data-mesh-resources] li')).toHaveLength(6)
    await waitFor(() => expect(canvasElement.querySelectorAll('[data-mesh-machine] [role="meter"]')).toHaveLength(3))
    await expect(canvasElement.querySelector('[data-mesh-machine]')).toHaveTextContent(/36%11.5GB(统一内存|Unified Memory)7%(显卡|GPU)(系统|System)/)
  },
}

/** Why a role cannot be changed here is a tooltip, which a click keeps open. */
export const LockedRole: Story = {
  play: async ({ canvasElement }) => {
    await open(canvasElement, 'Mac mini')
    const page = within(canvasElement.ownerDocument.body)
    const worker = within(canvasElement).getByText(/^(Worker|工作端)$/)
    await userEvent.hover(worker)
    const reason = /^(Change on Mac mini|需在 Mac mini 上更改)$/
    await waitFor(() => expect(page.getByRole('tooltip')).toHaveTextContent(reason))
    await userEvent.click(worker)
    await expect(page.getByRole('tooltip')).toHaveTextContent(reason)
  },
}

/** Without a reported load only the machine is named. */
export const ComputerWithoutUsage: Story = {
  parameters: { noUsage: true },
  play: async ({ canvasElement }) => {
    await open(canvasElement, 'Mac mini')
    await waitFor(() => expect(canvasElement.querySelector('[data-mesh-machine]')).toHaveTextContent(/^(系统|System)macOS 26.1CPUApple M4 · 10 (核|cores)(统一内存|Unified Memory)32GB(显卡|GPU)Apple M4 · 10 (核|cores)$/))
    await waitFor(() => expect(canvasElement.querySelector('[data-mesh-machine] [role="meter"]')).toBeNull())
  },
}

/** A busy workstation: two equal NVIDIA cards share their dials, and a display chip that reports no load. */
export const ComputerWithGpus: Story = {
  parameters: {
    machine: {
      os: 'Ubuntu 24.04.1 LTS', cpuModel: 'AMD Ryzen Threadripper PRO 7975WX 32-Cores', cpuCores: 64, memoryBytes: 192 * GB,
      gpuDetails: [
        { name: 'NVIDIA GeForce RTX 4090', memoryBytes: 24 * GB }, { name: 'NVIDIA GeForce RTX 4090', memoryBytes: 24 * GB },
        { name: 'ASPEED Technology, Inc. ASPEED Graphics Family' },
      ],
    },
    usage: {
      cpuPercent: 78,
      freeBytes: 63.5 * GB,
      gpus: [{ name: 'NVIDIA GeForce RTX 4090', percent: 97, usedMemoryBytes: 21 * GB }, { name: 'NVIDIA GeForce RTX 4090', percent: 91, usedMemoryBytes: 20 * GB }],
    },
  },
  play: async ({ canvasElement }) => {
    await open(canvasElement, 'Mac mini')
    await waitFor(() => expect(canvasElement.querySelector('[data-mesh-machine]')).toHaveTextContent(/94%(显卡|GPU)85%41GB(显存|VRAM).*RTX 4090 × 2 · .*48GB/))
    await expect(canvasElement.querySelectorAll('[data-mesh-machine] [role="meter"]')).toHaveLength(4)
  },
}

/** Two models: each has its own box, so its load and memory stay together. */
export const ComputerWithTwoGpuModels: Story = {
  parameters: {
    machine: {
      os: 'Microsoft Windows 11 Pro 10.0.26100', cpuModel: 'Intel(R) Core(TM) i9-14900K', cpuCores: 32, memoryBytes: 64 * GB,
      gpuDetails: [{ name: 'NVIDIA GeForce RTX 4090', memoryBytes: 24 * GB }, { name: 'NVIDIA RTX 6000 Ada Generation', memoryBytes: 48 * GB }],
    },
    usage: {
      gpus: [{ name: 'NVIDIA GeForce RTX 4090', percent: 0, usedMemoryBytes: 0.5 * GB }, { name: 'NVIDIA RTX 6000 Ada Generation', percent: 100, usedMemoryBytes: 47 * GB }],
    },
  },
  play: async ({ canvasElement }) => {
    await open(canvasElement, 'Mac mini')
    await waitFor(() => expect(canvasElement.querySelectorAll('[data-mesh-machine] [role="meter"]')).toHaveLength(6))
    const boxes = [...canvasElement.querySelectorAll('[data-mesh-gpu]')].map((box) => box.textContent)
    await expect(boxes[0]).toMatch(/^RTX 40900%(显卡|GPU)2%512MB(显存|VRAM)$/)
    await expect(boxes[1]).toMatch(/^RTX 6000 Ada Generation100%(显卡|GPU)98%47GB(显存|VRAM)$/)
  },
}

/** Every harness a computer can host. */
export const ManyAgents: Story = {
  parameters: { harnessIds: ['claude', 'codex', 'acp-grok', 'acp-antigravity', 'opencode', 'cursor', 'dsh'] },
  play: async ({ canvasElement }) => { await open(canvasElement, 'Mac mini') },
}

/** A host added over SSH only works for the others; its route names the computer in between. */
export const SshHost: Story = {
  play: async ({ canvasElement }) => {
    await open(canvasElement, 'Tokyo VPS')
    await expect(canvasElement.querySelector('[data-mesh-connection]')).toHaveTextContent('MacBook ProMac miniTokyo VPS')
  },
}

export const OfflineComputer: Story = {
  play: async ({ canvasElement }) => { await open(canvasElement, 'Studio PC') },
}

export const Phone: Story = {
  play: async ({ canvasElement }) => {
    await open(canvasElement, 'iPhone 16 Pro')
    await expect(canvasElement.querySelector('[data-mesh-connection]')).toHaveTextContent('iPhone 16 ProMacBook Pro')
  },
}

export const RemoveConfirm: Story = {
  play: async ({ canvasElement }) => {
    const canvas = await open(canvasElement, 'Tokyo VPS')
    await userEvent.click(canvas.getByRole('button', { name: /Remove Device|移除设备/ }))
    await expect(canvas.getByRole('alertdialog')).toBeInTheDocument()
  },
}

/** Online meshes to switch between, and one this computer left. */
export const SelectorOpen: Story = {
  play: async ({ canvasElement }) => {
    const page = await openSelector(canvasElement)
    await expect(await page.findByText('Render Farm')).toBeVisible()
  },
}

/** Picking another mesh shows its devices; both stay online. */
export const SwitchMesh: Story = {
  play: async ({ canvasElement }) => {
    const page = await openSelector(canvasElement)
    await userEvent.click(await page.findByText('Render Farm'))
    await waitFor(() => expect(canvasElement.querySelector('[data-mesh-selector]')).toHaveTextContent('Render Farm'))
    await waitFor(() => expect(canvasElement.querySelector(`[data-graph-node="mesh:${FRIEND}"]`)).not.toBeNull())
    // Devices of the mesh that is not shown stay off this map.
    await expect(canvasElement.querySelectorAll('[data-graph-node]')).toHaveLength(2)
  },
}

/** Making the VPS a controller too: the last role cannot be taken away until it has another. */
export const ChangeRole: Story = {
  play: async ({ canvasElement }) => {
    const canvas = await open(canvasElement, 'Tokyo VPS')
    await userEvent.click(canvas.getByRole('checkbox', { name: /Controller|指挥端/ }))
    await waitFor(() => expect(canvas.getByRole('checkbox', { name: /Controller|指挥端/ })).toBeChecked())
    await expect(canvas.getByRole('checkbox', { name: /Worker|工作端/ })).toBeDisabled()
  },
}

/** A friend's mesh: this computer only works there, so it can neither use nor manage the others. */
export const WorkerInAnotherMesh: Story = {
  parameters: { meshes: [MESHES[1]!, MESHES[0]!] },
  play: async ({ canvasElement }) => { await open(canvasElement, 'Lin’s Desktop') },
}

export const CreateDialog: Story = {
  play: async ({ canvasElement }) => {
    const page = await openSelector(canvasElement)
    await userEvent.click(await page.findByRole('menuitem', { name: /New Mesh|新建设备网络/ }))
    await expect(await page.findByRole('dialog')).toBeVisible()
  },
}

export const CreateError: Story = {
  parameters: { createError: 'The device network could not be saved' },
  play: async (context) => {
    await CreateDialog.play!(context)
    const page = within(context.canvasElement.ownerDocument.body)
    await userEvent.click(page.getByRole('button', { name: /^(Create|创建)$/ }))
    await expect(await page.findByText('The device network could not be saved')).toBeVisible()
  },
}

export const AddComputer: Story = {
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(canvasElement.querySelector('[data-mesh-selector]')).not.toBeNull())
    await waitFor(() => expect(canvasElement.querySelectorAll('[data-graph-node]').length).toBeGreaterThan(3))
    const page = within(canvasElement.ownerDocument.body)
    await userEvent.click(within(canvasElement).getByRole('button', { name: /^(Add Device|添加设备)$/ }))
    await userEvent.click(await page.findByRole('menuitem', { name: /Add Desktop|添加桌面端/ }))
    await expect(await page.findByRole('checkbox', { name: /Controller|指挥端/ })).toBeChecked()
  },
}

export const AddSshHost: Story = {
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(canvasElement.querySelectorAll('[data-graph-node]').length).toBeGreaterThan(3))
    const page = within(canvasElement.ownerDocument.body)
    await userEvent.click(within(canvasElement).getByRole('button', { name: /^(Add Device|添加设备)$/ }))
    await userEvent.click(await page.findByRole('menuitem', { name: /Add SSH Host|添加 SSH 主机/ }))
    await expect(await page.findByRole('checkbox', { name: /Controller|指挥端/ })).not.toBeChecked()
  },
}

export const JoinWithRole: Story = {
  play: async ({ canvasElement }) => {
    const page = await openSelector(canvasElement)
    await userEvent.click(await page.findByRole('menuitem', { name: /Join Mesh|加入设备网络/ }))
    await userEvent.type(await page.findByPlaceholderText(/superone:\/\/mesh/), 'superone://mesh?channel=room&type=personal')
    await expect(await page.findByRole('checkbox', { name: /Worker|工作端/ })).toBeChecked()
  },
}

/** In no mesh, with one left before. */
export const NoMesh: Story = {
  parameters: { meshes: [MESHES[2]!] },
}

/** A device paired before the meshes keeps its own panel, with Allow Control over all such devices. */
export const WithPairedDevice: Story = {
  parameters: { devices: PAIRED },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await userEvent.click(await waitFor(() => canvasElement.querySelector<HTMLElement>('[data-graph-node="legacy-phone:old-phone"]')!))
    const allow = await canvas.findByRole('switch', { name: /^(Allow Control|允许控制)$/ })
    const own = canvas.getByRole('switch', { name: /Work iPhone/ })
    await expect(own).toBeChecked()
    await userEvent.click(allow)
    await expect(allow).not.toBeChecked()
    await expect(own).toBeDisabled()
  },
}

/** With it off this computer still works in its meshes, and its own panel has no such switch. */
export const PairedDevicesOff: Story = {
  parameters: { devices: PAIRED, enabled: false },
  play: async ({ canvasElement }) => {
    const canvas = await open(canvasElement, 'MacBook Pro')
    await expect(canvas.getByRole('checkbox', { name: /Worker|工作端/ })).toBeChecked()
    await expect(canvas.queryByRole('switch', { name: /Allow Control|允许控制/ })).toBeNull()
  },
}

export const LongNames: Story = {
  parameters: {
    meshes: [{ ...MESHES[0]!, name: 'The Devices of Everyone in the Shared Studio on the Third Floor' }, MESHES[1]!],
    rosters: { [HOME_ID]: [self, { ...HOME_ROSTER[1]!, id: 'env-long', name: 'Rendering and Transcoding Workstation by the Window' }, { ...HOME_ROSTER[2]!, viaName: 'Rendering and Transcoding Workstation by the Window' }] },
  },
  play: async ({ canvasElement }) => { await open(canvasElement, 'Tokyo VPS') },
}

export const Narrow: Story = {
  decorators: [(Story) => <div className="h-[820px] w-[420px] overflow-hidden"><Story /></div>],
  play: async ({ canvasElement }) => { await open(canvasElement, 'Mac mini') },
}
