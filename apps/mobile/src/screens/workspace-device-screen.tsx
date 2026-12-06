import { ScrollView } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useMobileStyles, useMobileTheme } from '../theme/context'
import { SCROLL_INDICATOR_GUTTER } from '../ui/scroll-gutter'
import { WorkspaceDevicePanel, type WorkspaceDevicePanelProps } from '../ui/workspace-device-panel'

export type WorkspaceDeviceScreenProps = Omit<WorkspaceDevicePanelProps, 'layout'>

export function WorkspaceDeviceScreen(props: WorkspaceDeviceScreenProps) {
  const styles = useMobileStyles()
  const { tokens: { spacing } } = useMobileTheme()
  const insets = useSafeAreaInsets()

  return (
    <ScrollView
      testID="workspace-device-screen-scroll"
      keyboardShouldPersistTaps="handled"
      style={styles.flex}
      contentContainerStyle={{
        flexGrow: 1,
        paddingLeft: spacing.md,
        paddingRight: Math.max(spacing.md, SCROLL_INDICATOR_GUTTER),
        paddingTop: spacing.sm,
        paddingBottom: Math.max(spacing.lg, insets.bottom + spacing.md),
      }}
    >
      <WorkspaceDevicePanel {...props} layout="screen" />
    </ScrollView>
  )
}
