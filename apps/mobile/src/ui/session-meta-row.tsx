import { View } from 'react-native'
import type { DeviceStatus, ReconnectInfo } from '../device-status'
import { isBucketUnreachable, type MobileEnvironmentBucket } from '../multi-device-state'
import type { SessionGitView } from '../session-git-status'
import { useMobileStyles } from '../theme/context'
import { computeLocationChipDisplay, defaultLocalEnvironmentLabel } from '../workspace-device-state'
import {
  useWorkspaceAnchorPress,
  WorkspaceDeviceIndicator,
  type MenuAnchor,
} from './workspace-device-indicator'

export type { MenuAnchor }

export type SessionMetaEnvironment = Pick<
  MobileEnvironmentBucket,
  'label' | 'kind' | 'connection' | 'activePath' | 'isLocalHost' | 'platform' | 'projectsStatus' | 'projectsError'
>

export function SessionMetaRow(props: {
  deviceStatus?: DeviceStatus
  reconnect?: ReconnectInfo | null
  subtitle?: string
  git?: SessionGitView | null
  onOpenBranch?: () => void
  showConnectionStatus?: boolean
  environment?: SessionMetaEnvironment | null
  multiHostVisible?: boolean
  onPressWorkspaceIndicator?: (anchor?: MenuAnchor | null) => void
}) {
  const styles = useMobileStyles()
  const { buttonRef, handlePress } = useWorkspaceAnchorPress(props.onPressWorkspaceIndicator)

  if (!props.environment && !props.git) return null

  const computed = computeLocationChipDisplay({
    bucket: props.environment ?? null,
    fallbackEnvironmentName: props.environment?.label || defaultLocalEnvironmentLabel(props.environment?.platform),
    gitView: props.git ?? null,
  })
  const indicatorDisplay = props.git && props.git.kind !== 'worktreeMissing'
    ? computed
    : { ...computed, locationLabel: '' }

  const indicatorPress = props.onPressWorkspaceIndicator
    ? handlePress
    : props.git?.kind === 'branch'
      ? props.onOpenBranch
      : undefined

  return (
    <View style={[styles.headerMetaRow, { maxWidth: '100%' }]}>
      <WorkspaceDeviceIndicator
        buttonRef={buttonRef}
        display={indicatorDisplay}
        environmentKind={props.environment?.kind ?? 'local'}
        environmentConnection={props.environment?.connection ?? 'connected'}
        activePath={props.environment?.activePath ?? null}
        unreachable={props.environment ? isBucketUnreachable(props.environment) : false}
        multiHostVisible={props.multiHostVisible}
        showEnvironment
        compact
        interactive={Boolean(indicatorPress)}
        onPress={indicatorPress}
        testID="session-meta-workspace-indicator"
      />
    </View>
  )
}
