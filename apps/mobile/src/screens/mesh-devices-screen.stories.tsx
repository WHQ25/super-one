import { View } from 'react-native'
import { meshDevicesEn } from '@superone/shared/i18n/mesh-devices'
import type { MeshDevice, WorkspaceSession } from '@superone/shared/mesh/devices-view'
import { MobileThemeProvider } from '../theme/context'
import { MeshDevicesScreen, type MeshDevicesScreenProps } from './mesh-devices-screen'

const copy = meshDevicesEn

function device(id: string, name: string, kind: MeshDevice['kind'], presence: MeshDevice['presence'], extra: Partial<MeshDevice> = {}): MeshDevice {
  return { id, name, kind, presence, ...extra }
}

const long = Array.from({ length: 8 }, (_, index) => device(`d${index}`, `Device ${index + 1}`, index % 2 ? 'node' : 'desktop', 'online', index === 0 ? { entry: true } : {}))
const sessions: WorkspaceSession[] = [
  { id: 's1', title: 'Roster', repoIdentity: 'git@github.com:superone/app.git', projectName: 'app', deviceId: 'desk', deviceName: 'Studio', deviceOnline: true },
  { id: 's2', title: 'Notes', repoIdentity: 'git@github.com:superone/app.git', projectName: 'app', deviceId: 'laptop', deviceName: 'Laptop', deviceOnline: false },
]

function Frame(props: MeshDevicesScreenProps & { colorScheme?: 'light' | 'dark' }) {
  const { colorScheme = 'light', ...screen } = props
  return (
    <MobileThemeProvider colorScheme={colorScheme}>
      <View style={{ width: 390, height: 760 }}>
        <MeshDevicesScreen {...screen} />
      </View>
    </MobileThemeProvider>
  )
}

function dark<T extends { args: object }>(story: T) {
  return { ...story, render: (props: MeshDevicesScreenProps) => <Frame {...props} colorScheme="dark" /> }
}

export default {
  title: 'Mobile/MeshDevices',
  component: MeshDevicesScreen,
  render: Frame,
  args: { copy } satisfies MeshDevicesScreenProps,
}

export const RosterEmpty = { args: { roster: [] } }
export const RosterEmptyDark = dark(RosterEmpty)
export const RosterOne = { args: { roster: [device('desk', 'Studio', 'desktop', 'online', { entry: true })] } }
export const RosterOneDark = dark(RosterOne)
export const RosterLong = { args: { roster: long } }
export const RosterLongDark = dark(RosterLong)
export const DetailOnline = { args: { detail: device('desk', 'Studio', 'desktop', 'online'), detailAccess: true } }
export const DetailOnlineDark = dark(DetailOnline)
export const DetailOffline = { args: { detail: device('desk', 'Studio', 'desktop', 'offline'), detailAccess: true } }
export const DetailOfflineDark = dark(DetailOffline)
export const DetailNeedsUpgrade = { args: { detail: device('desk', 'Studio', 'desktop', 'needs-upgrade'), detailAccess: true } }
export const DetailNeedsUpgradeDark = dark(DetailNeedsUpgrade)
export const DetailNoAccess = { args: { detail: device('desk', 'Studio', 'desktop', 'online'), detailAccess: false } }
export const DetailNoAccessDark = dark(DetailNoAccess)
export const DetailSuspended = { args: { detail: device('desk', 'Studio', 'desktop', 'suspended'), detailAccess: true } }
export const DetailSuspendedDark = dark(DetailSuspended)
export const GrantsNarrow = {
  args: { grants: [{ member: 'Phone', capability: 'session', scope: 'codex', fullTrust: false, writtenBy: 'Studio' }] },
}
export const GrantsNarrowDark = dark(GrantsNarrow)
export const GrantsMany = {
  args: {
    grants: ['Phone', 'Laptop', 'Box', 'Pad', 'Office', 'Travel'].map((member) => ({
      member, capability: 'session', scope: null, writtenBy: 'Studio',
    })),
  },
}
export const GrantsManyDark = dark(GrantsMany)
export const GrantsFullTrust = {
  args: { grants: [{ member: 'Laptop', capability: 'terminal', scope: null, fullTrust: true, writtenBy: 'Studio' }] },
}
export const GrantsFullTrustDark = dark(GrantsFullTrust)
export const GrantsPassedOn = {
  args: {
    grants: [{ member: 'Phone', capability: 'session', scope: 'codex', fullTrust: true, writtenBy: 'Studio', passedOn: { origin: 'Box', path: 'Box → Studio' } }],
  },
}
export const GrantsPassedOnDark = dark(GrantsPassedOn)
export const AdminRemoval = { args: { adminRemoval: { admin: 'Office', admitted: ['Pad'], removed: ['Travel'] } } }
export const AdminRemovalDark = dark(AdminRemoval)
export const Handover = { args: { handover: { from: 'Studio', to: 'Office' } } }
export const HandoverDark = dark(Handover)
export const PendingRemoval = { args: { pendingRemoval: { device: 'Travel', confirmed: ['Studio'], waiting: ['Office'] } } }
export const PendingRemovalDark = dark(PendingRemoval)
export const GroupedWorkspace = { args: { workspace: sessions, workspaceMode: 'project' as const } }
export const GroupedWorkspaceDark = dark(GroupedWorkspace)
export const DevicePicker = { args: { picker: long.slice(0, 3) } }
export const DevicePickerDark = dark(DevicePicker)
export const DeniedCapability = { args: { denied: { capability: 'computer', provider: 'Studio', reason: 'not granted' } } }
export const DeniedCapabilityDark = dark(DeniedCapability)
export const ActivityLog = {
  args: {
    activity: [
      { directCaller: 'Studio', reported: ['Phone'] },
      { directCaller: 'Build Node', reported: ['Phone'], verified: ['Studio', 'Laptop'] },
      { directCaller: 'Phone', reported: [] },
      { directCaller: 'Research Lab Linux Workstation (GPU rack 2)', reported: ['Hangqi iPhone 16 Pro Max'], verified: ['Mac Studio in the Shanghai Office', 'Hangqi MacBook Pro 16-inch', 'Build Node'] },
    ],
  },
}
export const ActivityLogDark = dark(ActivityLog)
export const DictationUnavailable = {
  args: {
    dictation: [
      { id: 'local', name: 'This Device', kind: 'local' as const, available: true },
      { id: 'studio', name: 'Studio', kind: 'member' as const, available: false, reason: 'grant removed' },
    ],
  },
}
export const DictationUnavailableDark = dark(DictationUnavailable)
export const AdmissionCreate = { args: { admission: { step: 'create' as const, state: 'ready' as const } } }
export const AdmissionCreateDark = dark(AdmissionCreate)
export const AdmissionJoin = { args: { admission: { step: 'join' as const, state: 'ready' as const, code: '482913' } } }
export const AdmissionJoinDark = dark(AdmissionJoin)
export const AdmissionConfirm = { args: { admission: { step: 'confirm' as const, state: 'ready' as const, code: '482913' } } }
export const AdmissionConfirmDark = dark(AdmissionConfirm)
export const AdmissionError = { args: { admission: { step: 'join' as const, state: 'error' as const, message: 'Join signature failed' } } }
export const AdmissionErrorDark = dark(AdmissionError)
export const AdmissionExpiredCode = { args: { admission: { step: 'confirm' as const, state: 'expired-code' as const, code: '482913' } } }
export const AdmissionExpiredCodeDark = dark(AdmissionExpiredCode)
export const ToolFiles = {
  args: {
    toolFiles: [
      { id: 'shot', deviceName: 'Phone', fileName: 'screenshot.png', state: 'deferred' as const },
      { id: 'log', deviceName: 'Box', fileName: 'build.log', state: 'stopped' as const },
      { id: 'clip', deviceName: 'Studio', fileName: 'clip.mp4', state: 'retry-required' as const },
    ],
  },
}
export const ToolFilesDark = dark(ToolFiles)
