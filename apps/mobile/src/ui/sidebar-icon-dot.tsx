import { View } from 'react-native'
import type { SidebarIconMark } from '../session-activity-state'
import { useMobileTheme } from '../theme/context'

export function SidebarIconDot({
  mark,
  ringColor,
}: {
  mark?: SidebarIconMark | null
  ringColor: string
}) {
  const { tokens: { colors } } = useMobileTheme()
  if (!mark) return null
  return (
    <View
      testID={mark === 'attention' ? 'sidebar-attention-dot' : 'sidebar-running-dot'}
      pointerEvents="none"
      accessible={false}
      style={{
        position: 'absolute',
        right: -3,
        bottom: -3,
        width: 10,
        height: 10,
        borderRadius: 5,
        backgroundColor: mark === 'attention' ? colors.error : colors.success,
        borderWidth: 1.5,
        borderColor: ringColor,
      }}
    />
  )
}
