import type { ComponentProps } from 'react'
import { View } from 'react-native'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import type { Locale } from '@superone/shared/agent-types'
import type { SavedPairing } from '@superone/relay-client'
import type { DeviceStatus } from '../device-status'
import type { StoredPhoneMesh } from '../mesh-channel'
import { MobileLocaleProvider } from '../i18n/context'
import { MobileThemeProvider } from '../theme/context'
import { PairingsScreen } from './pairings-screen'

type PairingsProps = ComponentProps<typeof PairingsScreen>

function pairing(id: string, hostName: string, mesh = true): SavedPairing {
  return {
    id,
    hostName,
    relayUrl: 'wss://relay.example',
    secret: mesh ? '' : 'a'.repeat(64),
    keyId: mesh ? `mesh:${id}` : `pair:${id}`,
    roomId: id,
    desktopDeviceId: id,
  }
}

const samplePairings: SavedPairing[] = [
  pairing('desk-home-1', 'Mac Studio'),
  pairing('desk-home-2', 'MacBook Pro'),
  pairing('desk-work-1', 'Office Workstation'),
  pairing('desk-lab-1', 'GPU Box'),
]

const sampleMeshes: StoredPhoneMesh[] = [
  { meshId: 'mesh-home', meshName: 'Home', primaryTargetId: 'desk-home-1', targetIds: ['desk-home-1', 'desk-home-2'] },
  { meshId: 'mesh-work', ownerName: 'Office', primaryTargetId: 'desk-work-1', targetIds: ['desk-work-1'] },
  { meshId: 'mesh-lab', name: 'Deep Research Cluster Production Mesh Name', primaryTargetId: 'desk-lab-1', targetIds: ['desk-lab-1'] },
]

const noop = () => {}

const baseArgs: PairingsProps = {
  scannerOpen: false,
  paste: '',
  lan: '',
  code: null,
  pairings: samplePairings,
  meshEnabled: true,
  meshes: sampleMeshes,
  statusOf: (row): DeviceStatus => {
    if (row.id === 'desk-home-1') return 'connectedLan'
    if (row.id === 'desk-work-1') return 'onlineCloud'
    return 'offline'
  },
  reconnect: null,
  activePairingId: 'desk-home-1',
  activeMeshId: 'mesh-home',
  connectingPairingId: null,
  refreshing: false,
  onRefresh: noop,
  onBarcodeScanned: noop,
  onCancelScanner: noop,
  onPasteChange: noop,
  onLanChange: noop,
  onPair: noop,
  onOpenScanner: noop,
  onCancelPairing: noop,
  onOpenSettings: noop,
  onConnect: noop,
  onRename: noop,
  onForget: noop,
  onConnectMesh: noop,
  onRenameMesh: noop,
  onForgetMesh: noop,
}

function Frame(props: PairingsProps & { colorScheme?: 'light' | 'dark'; locale?: Locale; width?: number }) {
  const { colorScheme = 'light', locale = 'en', width = 390, ...screen } = props
  return (
    <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width, height: 760 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } }}>
      <MobileThemeProvider colorScheme={colorScheme}>
        <MobileLocaleProvider initialLocale={locale}>
          <View style={{ width, height: 760, padding: 16 }}>
            <PairingsScreen {...screen} />
          </View>
        </MobileLocaleProvider>
      </MobileThemeProvider>
    </SafeAreaProvider>
  )
}

function dark<T extends { args?: Partial<PairingsProps> }>(story: T) {
  return { ...story, render: (props: PairingsProps) => <Frame {...props} colorScheme="dark" /> }
}

export default {
  title: 'Mobile/PairingsScreen',
  component: PairingsScreen,
  render: Frame,
  args: baseArgs,
}

export const MeshPopulated = {}
export const MeshPopulatedDark = dark(MeshPopulated)
export const MeshEmpty = { args: { meshes: [] } }
export const MeshEmptyDark = dark(MeshEmpty)
export const MeshConnecting = {
  args: {
    connectingPairingId: 'desk-work-1',
    connectingMeshId: 'mesh-work',
    statusOf: (row: SavedPairing): DeviceStatus => (row.id === 'desk-work-1' ? 'connecting' : 'onlineLan'),
  },
}
/** Both meshes have the desktop being dialed; only the one tapped is connecting. */
export const MeshConnectingSharedDesktop = {
  args: {
    meshes: [
      sampleMeshes[0],
      { meshId: 'mesh-work', ownerName: 'Office', primaryTargetId: 'desk-home-1', targetIds: ['desk-home-1'] },
    ],
    connectingPairingId: 'desk-home-1',
    connectingMeshId: 'mesh-work',
    statusOf: (_row: SavedPairing, live?: { connecting: boolean }): DeviceStatus => (live?.connecting ? 'connecting' : 'connectedLan'),
  },
}
export const MeshNarrowChinese = {
  render: (props: PairingsProps) => <Frame {...props} colorScheme="dark" locale="zh" width={320} />,
}
export const LegacyDevices = { args: { meshEnabled: false } }
export const LegacyDevicesDark = dark(LegacyDevices)
