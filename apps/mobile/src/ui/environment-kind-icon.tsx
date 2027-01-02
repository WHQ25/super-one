import { Cloud, CloudOff, Monitor, TriangleAlert, Wifi } from 'lucide-react-native'
import { View } from 'react-native'
import type { MobileEnvironmentConnection, MobileEnvironmentKind } from '../multi-device-state'
import type { SidebarIconMark } from '../session-activity-state'
import { useMobileTheme } from '../theme/context'
import { SidebarIconDot } from './sidebar-icon-dot'

export interface EnvironmentKindIconProps {
  kind: MobileEnvironmentKind
  connection?: MobileEnvironmentConnection
  activePath?: string | null
  unreachable?: boolean
  size?: number
  color?: string
  showUpgradeBadge?: boolean
  mark?: SidebarIconMark | null
  ringColor?: string
}

export function EnvironmentKindIcon({
  kind,
  connection,
  activePath,
  unreachable = false,
  size = 14,
  color,
  showUpgradeBadge = true,
  mark,
  ringColor,
}: EnvironmentKindIconProps) {
  const { tokens: { colors } } = useMobileTheme()
  const iconColor = color ?? colors.mutedForeground
  const isOffline = kind !== 'local' && (connection === 'offline' || unreachable)
  const showWarning = showUpgradeBadge && connection === 'needs-upgrade' && !unreachable

  const primaryTestId = kind === 'local'
    ? 'environment-icon-local'
    : isOffline
      ? 'environment-icon-offline'
      : activePath === 'lan'
        ? 'environment-icon-lan'
        : 'environment-icon-cloud'

  const primary = (
    <View testID={primaryTestId} accessible={false} style={{ overflow: 'visible' }}>
      {kind === 'local'
        ? <Monitor size={size} color={iconColor} />
        : isOffline
          ? <CloudOff size={size} color={colors.error} />
          : activePath === 'lan'
            ? <Wifi size={size} color={iconColor} />
            : <Cloud size={size} color={iconColor} />}
      <SidebarIconDot mark={mark} ringColor={ringColor ?? colors.surface} />
    </View>
  )

  if (!showWarning) return primary

  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 3 }}>
      {primary}
      <View testID="environment-upgrade-badge" accessible={false}>
        <TriangleAlert size={Math.max(11, size - 2)} color={colors.warning} />
      </View>
    </View>
  )
}
