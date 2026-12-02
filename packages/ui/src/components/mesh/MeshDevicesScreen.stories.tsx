import type { Meta, StoryObj } from '@storybook/react-vite'
import { meshDevicesEn } from '@superone/shared/i18n/mesh-devices'
import type { MeshDevice, WorkspaceSession } from '@superone/shared/mesh/devices-view'
import { MeshDevicesScreen, type MeshDevicesScreenProps } from './MeshDevicesScreen'

const copy = meshDevicesEn

function device(id: string, name: string, kind: MeshDevice['kind'], presence: MeshDevice['presence'], extra: Partial<MeshDevice> = {}): MeshDevice {
  return { id, name, kind, presence, ...extra }
}

const one = [device('desk', 'Studio', 'desktop', 'online', { entry: true })]
const long = Array.from({ length: 12 }, (_, index) => device(`d${index}`, `Device ${index + 1}`, index % 3 === 0 ? 'node' : 'desktop', index % 4 === 0 ? 'offline' : 'online', index === 0 ? { entry: true } : { throughEntry: true }))

const sessions: WorkspaceSession[] = [
  { id: 's1', title: 'Roster', repoIdentity: 'git@github.com:superone/app.git', projectName: 'app', deviceId: 'desk', deviceName: 'Studio', deviceOnline: true },
  { id: 's2', title: 'Notes', repoIdentity: 'git@github.com:superone/app.git', projectName: 'app', deviceId: 'laptop', deviceName: 'Laptop', deviceOnline: false },
  { id: 's3', title: 'Node log', repoIdentity: 'git@github.com:superone/node.git', projectName: 'node', deviceId: 'box', deviceName: 'Box', deviceOnline: true },
]

const meta: Meta<MeshDevicesScreenProps> = {
  title: 'Mesh/MeshDevicesScreen',
  component: MeshDevicesScreen,
  args: { copy, layout: 'desktop' },
}

export default meta
type Story = StoryObj<MeshDevicesScreenProps>

function dark(story: Story): Story {
  return { ...story, globals: { theme: 'dark' } }
}

export const RosterEmpty: Story = { args: { roster: [] } }
export const RosterEmptyDark: Story = dark(RosterEmpty)
export const RosterOne: Story = { args: { roster: one } }
export const RosterOneDark: Story = dark(RosterOne)
export const RosterLong: Story = { args: { roster: long } }
export const RosterLongDark: Story = dark(RosterLong)
export const RosterPhone: Story = { args: { layout: 'phone', roster: long } }
export const RosterPhoneDark: Story = dark(RosterPhone)

export const DetailOnline: Story = { args: { detail: device('desk', 'Studio', 'desktop', 'online'), detailAccess: true } }
export const DetailOnlineDark: Story = dark(DetailOnline)
export const DetailOffline: Story = { args: { detail: device('desk', 'Studio', 'desktop', 'offline'), detailAccess: true } }
export const DetailOfflineDark: Story = dark(DetailOffline)
export const DetailNeedsUpgrade: Story = { args: { detail: device('desk', 'Studio', 'desktop', 'needs-upgrade'), detailAccess: true } }
export const DetailNeedsUpgradeDark: Story = dark(DetailNeedsUpgrade)
export const DetailNoAccess: Story = { args: { detail: device('desk', 'Studio', 'desktop', 'online'), detailAccess: false } }
export const DetailNoAccessDark: Story = dark(DetailNoAccess)
export const DetailSuspended: Story = { args: { detail: device('desk', 'Studio', 'desktop', 'suspended'), detailAccess: true } }
export const DetailSuspendedDark: Story = dark(DetailSuspended)

export const GrantsNarrow: Story = {
  args: {
    grants: [{ member: 'Phone', capability: 'session', scope: 'codex', fullTrust: false, writtenBy: 'Studio' }],
  },
}
export const GrantsNarrowDark: Story = dark(GrantsNarrow)
export const GrantsMany: Story = {
  args: {
    grants: ['Phone', 'Laptop', 'Box', 'Pad', 'Office', 'Travel'].map((member) => ({
      member, capability: 'session', scope: null, writtenBy: 'Studio',
    })),
  },
}
export const GrantsManyDark: Story = dark(GrantsMany)
export const GrantsFullTrust: Story = {
  args: { grants: [{ member: 'Laptop', capability: 'terminal', scope: null, fullTrust: true, writtenBy: 'Studio' }] },
}
export const GrantsFullTrustDark: Story = dark(GrantsFullTrust)
export const GrantsPassedOn: Story = {
  args: {
    grants: [{
      member: 'Phone',
      capability: 'session',
      scope: 'codex',
      writtenBy: 'Studio',
      passedOn: { origin: 'Box', path: 'Box → Studio → Phone' },
    }],
  },
}
export const GrantsPassedOnDark: Story = dark(GrantsPassedOn)

export const AdminRemoval: Story = {
  args: { adminRemoval: { admin: 'Office', admitted: ['Pad'], removed: ['Travel'] } },
}
export const AdminRemovalDark: Story = dark(AdminRemoval)
export const Handover: Story = { args: { handover: { from: 'Studio', to: 'Office' } } }
export const HandoverDark: Story = dark(Handover)
export const PendingRemoval: Story = {
  args: { pendingRemoval: { device: 'Travel', confirmed: ['Studio'], waiting: ['Office'] } },
}
export const PendingRemovalDark: Story = dark(PendingRemoval)

export const GroupedWorkspace: Story = { args: { workspace: sessions, workspaceMode: 'project' } }
export const GroupedWorkspaceDark: Story = dark(GroupedWorkspace)
export const GroupedWorkspacePhone: Story = { args: { layout: 'phone', workspace: sessions, workspaceMode: 'device' } }
export const GroupedWorkspacePhoneDark: Story = dark(GroupedWorkspacePhone)

export const DevicePicker: Story = { args: { picker: long.slice(0, 4) } }
export const DevicePickerDark: Story = dark(DevicePicker)
export const DeniedCapability: Story = {
  args: { denied: { capability: 'computer', provider: 'Studio', reason: 'not granted' } },
}
export const DeniedCapabilityDark: Story = dark(DeniedCapability)
export const ActivityLog: Story = {
  args: { activity: [{ directCaller: 'Studio', reported: ['Phone'] }] },
}
export const ActivityLogDark: Story = dark(ActivityLog)
export const DictationUnavailable: Story = {
  args: {
    dictation: [
      { id: 'local', name: 'This Device', kind: 'local', available: true },
      { id: 'studio', name: 'Studio', kind: 'member', available: false, reason: 'grant removed' },
    ],
  },
}
export const DictationUnavailableDark: Story = dark(DictationUnavailable)

const toolFiles = [
  { id: 'shot', deviceName: 'Phone', fileName: 'screenshot.png', state: 'deferred' as const },
  { id: 'log', deviceName: 'Box', fileName: 'build.log', state: 'stopped' as const },
  { id: 'clip', deviceName: 'Studio', fileName: 'clip.mp4', state: 'retry-required' as const },
]

export const AdmissionCreate: Story = { args: { admission: { step: 'create', state: 'ready' } } }
export const AdmissionCreateDark: Story = dark(AdmissionCreate)
export const AdmissionJoin: Story = { args: { admission: { step: 'join', state: 'ready', code: '482913' } } }
export const AdmissionJoinDark: Story = dark(AdmissionJoin)
export const AdmissionOffer: Story = { args: { admission: { step: 'offer', state: 'ready' } } }
export const AdmissionOfferDark: Story = dark(AdmissionOffer)
export const AdmissionConfirm: Story = { args: { admission: { step: 'confirm', state: 'ready', code: '482913' } } }
export const AdmissionConfirmDark: Story = dark(AdmissionConfirm)
export const AdmissionError: Story = { args: { admission: { step: 'join', state: 'error', message: 'Join signature failed' } } }
export const AdmissionErrorDark: Story = dark(AdmissionError)
export const AdmissionExpiredCode: Story = { args: { admission: { step: 'confirm', state: 'expired-code', code: '482913' } } }
export const AdmissionExpiredCodeDark: Story = dark(AdmissionExpiredCode)
export const ToolFiles: Story = { args: { toolFiles } }
export const ToolFilesDark: Story = dark(ToolFiles)
