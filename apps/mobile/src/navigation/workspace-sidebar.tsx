import { View } from 'react-native'
import { useMobileStyles } from '../theme/context'
import type { DeviceStatus, ReconnectInfo } from '../device-status'
import { SidebarDeviceFooter } from './sidebar-device-footer'
import { WorkspaceList, type WorkspaceListProps } from './workspace-list'

export type WorkspaceSidebarProps = Omit<WorkspaceListProps, 'onLeave' | 'visible'> & {
  meshName?: string | null
  deviceName?: string
  deviceStatus?: DeviceStatus
  reconnect?: ReconnectInfo | null
  onDisconnect?: () => void
  onOpenSettings: () => void
  width?: number
  verticalInset?: number
}

export function WorkspaceSidebar({ width, verticalInset, ...props }: WorkspaceSidebarProps) {
  const styles = useMobileStyles()
  return (
    <View style={[
      styles.tabletSidebar,
      width != null ? { width } : null,
      verticalInset != null ? { paddingTop: verticalInset, paddingBottom: verticalInset } : null,
    ]}>
      <WorkspaceList {...props} visible />
      <SidebarDeviceFooter
        meshName={props.meshName}
        deviceName={props.deviceName}
        deviceStatus={props.deviceStatus}
        reconnect={props.reconnect}
        onDisconnect={props.onDisconnect}
        onOpenSettings={props.onOpenSettings}
      />
    </View>
  )
}
