import { ScrollView, View } from 'react-native'
import { Forward } from 'lucide-react-native'
import type {
  HarnessId,
  RemoteActiveProvider,
  RemoteHarnessOption,
  WorktreeInfo,
} from '@superone/shared/agent-types'
import { useMobileLocale } from '../i18n/context'
import { poweredByHint } from '../provider-state'
import { useMobileTheme } from '../theme/context'
import { HarnessIcon, HarnessTabs, ProjectSelect, ProviderBrand, WorkDirChip } from '../ui'
import { Text } from '../ui/text'
import type { MenuAnchor } from '../ui/workspace-device-indicator'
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
  /** Opens the Local / Worktree menu from the work-directory chip. */
  onWorkDir: (anchor?: MenuAnchor | null) => void
  handoffFrom?: { sessionId: string; title?: string | null } | null
}

export function NewSessionLanding(props: NewSessionLandingProps) {
  const { tokens: { colors } } = useMobileTheme()
  const { t } = useMobileLocale()
  const hint = poweredByHint(props.provider, props.activeProvider)
  const activeHarness = props.harnessOptions.find((option) => option.key === props.activeHarnessKey)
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
      {props.handoffFrom ? (
        <View
          testID="landing-handoff-divider"
          style={{
            flexDirection: 'row', alignItems: 'center', gap: 6,
            paddingHorizontal: 10, paddingVertical: 5,
            borderRadius: 999, borderWidth: 1, borderColor: colors.border,
            marginBottom: 8, maxWidth: '100%',
          }}
        >
          <Forward size={12} color={colors.mutedForeground} />
          <Text numberOfLines={1} style={{ fontSize: 12, color: colors.mutedForeground }}>
            {t('Handed off from')}
          </Text>
          <Text numberOfLines={1} style={{ fontSize: 12, fontWeight: '500', color: colors.foreground, flexShrink: 1 }}>
            {props.handoffFrom.title?.trim() || t('Previous session')}
          </Text>
        </View>
      ) : null}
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
      {/* The device is chosen under the new-session title; below the project sits only its checkout. */}
      <ProjectSelect name={props.projectName} onOpen={props.onOpenProject} />
      {props.projectName ? (
        <WorkDirChip
          selection={props.worktreeSelection}
          worktreeInfo={props.worktreeInfo}
          branch={props.branch}
          dirty={!!props.dirtyFiles}
          onOpen={props.onWorkDir}
        />
      ) : null}
    </ScrollView>
  )
}
