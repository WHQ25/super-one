import { ScrollView, View } from 'react-native'
import type {
  HarnessId,
  RemoteActiveProvider,
  RemoteHarnessOption,
  WorktreeInfo,
} from '@superone/shared/agent-types'
import { useMobileLocale } from '../i18n/context'
import { isBucketUnreachable, type MobileEnvironmentBucket } from '../multi-device-state'
import { poweredByHint } from '../provider-state'
import { useMobileTheme } from '../theme/context'
import { GitChips, HarnessIcon, HarnessTabs, ProjectSelect, ProviderBrand } from '../ui'
import { Text } from '../ui/text'
import {
  useWorkspaceAnchorPress,
  WorkspaceDeviceIndicator,
  type MenuAnchor,
} from '../ui/workspace-device-indicator'
import { computeLocationChipDisplay } from '../workspace-device-state'
import type { NewSessionWorktreeSelection } from '../worktree-state'

export type NewSessionLandingProps = {
  provider: HarnessId
  harnessOptions: readonly RemoteHarnessOption[]
  activeHarnessKey: string
  onHarness: (option: RemoteHarnessOption) => void
  activeProvider?: RemoteActiveProvider | null
  projectName?: string
  onOpenProject: () => void
  worktreeSelection: NewSessionWorktreeSelection
  worktreeInfo?: WorktreeInfo | null
  branch?: string | null
  dirtyFiles?: number
  onWorktree: () => void
  onBranch: () => void
  multiHostVisible?: boolean
  activeEnvironment?: MobileEnvironmentBucket | null
  isGitRepo?: boolean | null
  onOpenWorkspaceDevice?: (anchor?: MenuAnchor | null) => void
}

export function NewSessionLanding(props: NewSessionLandingProps) {
  const { tokens: { colors } } = useMobileTheme()
  const { t } = useMobileLocale()
  const { buttonRef, handlePress } = useWorkspaceAnchorPress(props.onOpenWorkspaceDevice)
  const hint = poweredByHint(props.provider, props.activeProvider)
  const activeHarness = props.harnessOptions.find((option) => option.key === props.activeHarnessKey)
  const activeEnvironment = props.activeEnvironment ?? null
  const showWorkspaceIndicator = Boolean(
    activeEnvironment && (props.multiHostVisible || props.onOpenWorkspaceDevice),
  )
  const indicatorDisplay = showWorkspaceIndicator && activeEnvironment
    ? (() => {
        const display = computeLocationChipDisplay({
          bucket: activeEnvironment,
          isGitRepo: props.isGitRepo,
          selection: props.worktreeSelection,
          worktreeInfo: props.worktreeInfo,
          branch: props.branch,
          dirtyFiles: props.dirtyFiles,
        })
        return props.projectName ? display : { ...display, locationLabel: '' }
      })()
    : null

  return (
    <ScrollView
      testID="new-session-landing-scroll"
      keyboardShouldPersistTaps="handled"
      style={{ flex: 1 }}
      contentContainerStyle={{
        flexGrow: 1,
        alignItems: 'center',
        justifyContent: 'center',
        paddingHorizontal: 24,
        paddingTop: 24,
        paddingBottom: 72,
        gap: 8,
      }}
    >
      <View style={{ alignItems: 'center', gap: 0 }}>
        <HarnessIcon
          provider={props.provider}
          acpAgentId={activeHarness?.acpAgentId}
          size={80}
          renderLevel="rich"
        />
        <View style={{ height: 18, flexDirection: 'row', alignItems: 'center', gap: 5 }}>
          {hint ? (
            <>
              <Text style={{ fontSize: 11, color: colors.mutedForeground }}>{t('Powered by')}</Text>
              <ProviderBrand brandKey={hint.brandKey} name={hint.name} size={14} />
            </>
          ) : null}
        </View>
        <HarnessTabs
          options={props.harnessOptions}
          activeKey={props.activeHarnessKey}
          onChange={props.onHarness}
        />
      </View>
      <ProjectSelect
        name={props.projectName}
        onOpen={props.onOpenProject}
        environmentLabel={activeEnvironment?.label}
        environmentKind={activeEnvironment?.kind}
        environmentConnection={activeEnvironment?.connection}
        environmentActivePath={activeEnvironment?.activePath}
        environmentUnreachable={activeEnvironment ? isBucketUnreachable(activeEnvironment) : false}
        showEnvironmentBadge={false}
      />
      {showWorkspaceIndicator && activeEnvironment && indicatorDisplay ? (
        <WorkspaceDeviceIndicator
          buttonRef={buttonRef}
          display={indicatorDisplay}
          environmentKind={activeEnvironment.kind}
          environmentConnection={activeEnvironment.connection}
          activePath={activeEnvironment.activePath}
          unreachable={isBucketUnreachable(activeEnvironment)}
          multiHostVisible={props.multiHostVisible}
          showEnvironment
          onPress={props.onOpenWorkspaceDevice ? handlePress : props.onWorktree}
          testID="landing-workspace-device-indicator"
        />
      ) : props.projectName ? (
        <GitChips
          selection={props.worktreeSelection}
          worktreeInfo={props.worktreeInfo}
          branch={props.branch}
          dirty={!!props.dirtyFiles}
          onWorktree={props.onWorktree}
          onBranch={props.onBranch}
        />
      ) : null}
    </ScrollView>
  )
}
