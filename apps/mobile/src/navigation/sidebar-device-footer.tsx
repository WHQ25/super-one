import { Power, Settings } from 'lucide-react-native'
import { View } from 'react-native'
import type { DeviceStatus, ReconnectInfo } from '../device-status'
import { useMobileTheme } from '../theme/context'
import { ConnectionStatusIndicator } from '../ui/connection-status'
import { IconButton } from '../ui/icon-button'
import { Text } from '../ui/text'

export interface SidebarDeviceFooterProps {
  meshName?: string | null
  deviceName?: string
  deviceStatus?: DeviceStatus
  reconnect?: ReconnectInfo | null
  onDisconnect?: () => void
  onOpenSettings: () => void
}

export function SidebarDeviceFooter(props: SidebarDeviceFooterProps) {
  const { tokens: { colors, spacing } } = useMobileTheme()
  const title = props.meshName?.trim() || props.deviceName?.trim() || ''

  return (
    <View
      testID="sidebar-device-footer"
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: spacing.sm,
        paddingLeft: spacing.md,
        paddingRight: spacing.xs,
        paddingVertical: spacing.xs,
        minHeight: 56,
        borderTopWidth: 1,
        borderTopColor: colors.border,
      }}
    >
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        {title ? (
          <Text numberOfLines={1} style={{ color: colors.foreground, fontSize: 14, fontWeight: '500' }}>
            {title}
          </Text>
        ) : null}
        <ConnectionStatusIndicator
          status={props.deviceStatus ?? 'offline'}
          reconnect={props.reconnect}
          iconSize={12}
          fontSize={11}
        />
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
        {props.onDisconnect ? (
          <IconButton
            icon={Power}
            label="Disconnect"
            onPress={props.onDisconnect}
          />
        ) : null}
        <IconButton
          icon={Settings}
          label="Settings"
          onPress={props.onOpenSettings}
        />
      </View>
    </View>
  )
}
