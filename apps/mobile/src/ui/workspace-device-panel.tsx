import { useMemo, useState, type ReactNode } from 'react'
import { Check, ChevronDown, ChevronUp, FolderOpen, GitBranch, GitFork } from 'lucide-react-native'
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native'
import type { GitDirtyStatus, WorktreeInfo } from '@superone/shared/agent-types'
import { useMobileLocale } from '../i18n/context'
import type { MobileEnvironmentBucket, MobileEnvironmentProject, ProjectSummary } from '../multi-device-state'
import type { ShellGitInfo } from '../project-types'
import { useMobileTheme } from '../theme/context'
import {
  computeWorkspaceDeviceOptions,
  defaultLocalEnvironmentLabel,
  isDeviceSwitchReadOnly,
  isWorkspaceDeviceOptionDisabled,
  resolveBucketForEnvironment,
  type WorkspaceDeviceOption,
} from '../workspace-device-state'
import type { NewSessionWorktreeSelection } from '../worktree-state'
import { BranchPicker } from './branch-picker'
import { EnvironmentKindIcon } from './environment-kind-icon'
import { Button } from './primitives'
import { Text } from './text'
import { WorktreePicker } from './worktree-picker'

export type WorkspaceDevicePanelViewMode = 'main' | 'devices'
export type WorkspaceDevicePanelTab = 'local' | 'worktree'
export type WorkspaceDevicePanelLayout = 'screen' | 'popover'

export interface WorkspaceDevicePanelProps {
  layout?: WorkspaceDevicePanelLayout
  visible?: boolean
  onClose: () => void
  onViewChange?: (view: WorkspaceDevicePanelViewMode) => void
  buckets: readonly MobileEnvironmentBucket[]
  currentEnvironmentId: string | null
  currentProject?: MobileEnvironmentProject | ProjectSummary | null
  isGitRepo?: boolean | null
  hasStartedSession?: boolean
  initialView?: WorkspaceDevicePanelViewMode
  initialTab?: WorkspaceDevicePanelTab
  onSelectEnvironmentCheckout?: (bucket: MobileEnvironmentBucket, matchedProject: MobileEnvironmentProject) => void | Promise<void>
  onCloneToEnvironment?: (bucket: MobileEnvironmentBucket, originUrl: string) => void | Promise<void>
  onBrowseEnvironmentProjects?: (bucket: MobileEnvironmentBucket) => void
  branches?: string[]
  currentBranch?: string | null
  dirty?: ShellGitInfo['dirty']
  onSwitchBranch?: (branch: string) => Promise<void>
  onCreateBranch?: (branch: string) => Promise<void>
  worktreeSelection?: NewSessionWorktreeSelection
  onWorktreeSelectionChange?: (selection: NewSessionWorktreeSelection) => void
  gitInfo?: ShellGitInfo | null
  worktreeInfo?: WorktreeInfo | null
  worktreeDirty?: Record<string, GitDirtyStatus>
  checkedOutBranches?: string[]
  onOpenFullBranchPicker?: () => void
  onOpenFullWorktreePicker?: () => void
}

function usePanelStyles(layout: WorkspaceDevicePanelLayout) {
  const { tokens } = useMobileTheme()
  const compact = layout === 'popover'
  return useMemo(() => {
    const { colors, radius, spacing } = tokens
    return StyleSheet.create({
      stack: { gap: compact ? spacing.sm : spacing.md },
      envSection: { gap: spacing.xs },
      listStack: { gap: spacing.sm },
      envRow: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: compact ? 42 : 48, paddingHorizontal: compact ? 10 : 12, paddingVertical: compact ? 8 : 10, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border },
      envText: { flex: 1, minWidth: 0 },
      envTitle: { fontSize: compact ? 13 : 14, fontWeight: '500', color: colors.foreground },
      envSub: { fontSize: 12 },
      errorText: { fontSize: 12, color: colors.destructive },
      tabsBar: { flexDirection: 'row', gap: 2, padding: 2, borderRadius: radius.md, backgroundColor: colors.muted },
      tabBtn: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, minHeight: compact ? 32 : 36, borderRadius: radius.sm },
      tabLabel: { fontSize: 13, fontWeight: '500' },
      dropdownMenu: { borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface, paddingVertical: spacing.xs, overflow: 'hidden' },
      dropdownErrorWrap: { paddingHorizontal: compact ? 10 : 12, paddingVertical: spacing.xs, borderBottomWidth: 1, borderBottomColor: colors.border },
      optionDivider: { borderTopWidth: 1, borderTopColor: colors.border },
      optionMain: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: compact ? 42 : 48, paddingHorizontal: compact ? 10 : 12, paddingVertical: compact ? 8 : 10 },
      cloningRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
      cloningLabel: { fontSize: 12, color: colors.mutedForeground },
      cloneBadge: { paddingHorizontal: 8, paddingVertical: 4, borderRadius: radius.sm, backgroundColor: colors.muted },
      cloneLabel: { fontSize: 12, fontWeight: '500', color: colors.primary },
      browseBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingLeft: compact ? 36 : 38, paddingRight: compact ? 10 : 12, paddingTop: 2, paddingBottom: compact ? 8 : 10 },
      browseLabel: { fontSize: 12, fontWeight: '500', color: colors.mutedForeground },
      emptyNote: { paddingVertical: 12, fontSize: 13, color: colors.mutedForeground },
      centeredNote: { paddingVertical: 14, paddingHorizontal: compact ? 10 : 12, textAlign: 'center', fontSize: 13, color: colors.mutedForeground },
    })
  }, [compact, tokens])
}

type PanelStyles = ReturnType<typeof usePanelStyles>

export function WorkspaceDevicePanel(props: WorkspaceDevicePanelProps) {
  const layout = props.layout ?? 'screen'
  const { tokens: { colors } } = useMobileTheme()
  const styles = usePanelStyles(layout)
  const { t } = useMobileLocale()

  const nonGit = props.isGitRepo === false
  const [devicesOpen, setDevicesOpen] = useState<boolean>(props.initialView === 'devices')
  const [tab, setTab] = useState<WorkspaceDevicePanelTab>(nonGit ? 'local' : (props.initialTab ?? 'local'))
  const [cloningEnvId, setCloningEnvId] = useState<string | null>(null)
  const [switchingEnvId, setSwitchingEnvId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [followedNonGit, setFollowedNonGit] = useState(nonGit)
  if (followedNonGit !== nonGit) {
    setFollowedNonGit(nonGit)
    if (nonGit) setTab('local')
  }
  const [followedView, setFollowedView] = useState({ visible: props.visible, initialView: props.initialView })
  if (followedView.visible !== props.visible || followedView.initialView !== props.initialView) {
    setFollowedView({ visible: props.visible, initialView: props.initialView })
    setDevicesOpen(props.initialView === 'devices')
    setError(null)
  }

  const options = useMemo(
    () => computeWorkspaceDeviceOptions(props.buckets, props.currentEnvironmentId, props.currentProject, { isGitRepo: props.isGitRepo }),
    [props.buckets, props.currentEnvironmentId, props.currentProject, props.isGitRepo],
  )

  const currentBucket = resolveBucketForEnvironment(props.buckets, props.currentEnvironmentId)
  const currentOption = options.find((item) => item.status === 'current') ?? options[0]
  const readOnly = isDeviceSwitchReadOnly(Boolean(props.hasStartedSession), options.length)
  const [followedReadOnly, setFollowedReadOnly] = useState(readOnly)
  if (followedReadOnly !== readOnly) {
    setFollowedReadOnly(readOnly)
    if (readOnly) setDevicesOpen(false)
  }
  const dropdownOpen = devicesOpen && !readOnly
  const busy = cloningEnvId !== null || switchingEnvId !== null
  const currentLabel = currentOption?.label || currentBucket?.label || t(defaultLocalEnvironmentLabel(currentBucket?.platform))

  const setDropdownOpen = (next: boolean) => {
    setDevicesOpen(next)
    props.onViewChange?.(next ? 'devices' : 'main')
  }

  const handleSelectOption = async (option: WorkspaceDeviceOption) => {
    if (busy) return
    setError(null)
    if (option.status === 'current') {
      setDropdownOpen(false)
      return
    }
    if (option.status === 'clone-here') {
      if (!option.originUrl || !props.onCloneToEnvironment) return
      setCloningEnvId(option.environmentId)
      try {
        await props.onCloneToEnvironment(option.bucket, option.originUrl)
        setDropdownOpen(false)
        props.onClose()
      } catch (cause) {
        setError(cause instanceof Error && cause.message ? cause.message : t('Could not clone repository. Please try again.'))
      } finally {
        setCloningEnvId(null)
      }
      return
    }
    if ((option.status === 'selectable' || option.status === 'needs-upgrade') && option.matchedProject && props.onSelectEnvironmentCheckout) {
      setSwitchingEnvId(option.environmentId)
      try {
        await props.onSelectEnvironmentCheckout(option.bucket, option.matchedProject)
        setDropdownOpen(false)
        props.onClose()
      } catch (cause) {
        setError(cause instanceof Error && cause.message ? cause.message : t('Could not switch device. Please try again.'))
      } finally {
        setSwitchingEnvId(null)
      }
    }
  }

  const handleBrowseProjects = (option: WorkspaceDeviceOption) => {
    if (busy || option.status === 'offline' || !props.onBrowseEnvironmentProjects) return
    props.onBrowseEnvironmentProjects(option.bucket)
  }

  const environmentStatusText = currentOption?.unreachable || currentOption?.connection === 'offline'
    ? t('Offline')
    : currentOption?.needsUpgrade
      ? t('Needs upgrade')
      : readOnly && options.length > 1 && props.hasStartedSession
        ? t('Device locked for active session.')
        : null

  return (
    <View testID="workspace-panel-main" style={styles.stack}>
      <View style={styles.envSection}>
        <EnvironmentHeaderRow
          styles={styles}
          label={currentLabel}
          option={currentOption}
          statusText={environmentStatusText}
          readOnly={readOnly}
          expanded={dropdownOpen}
          onPress={() => {
            setError(null)
            setDropdownOpen(!dropdownOpen)
          }}
        />
        {dropdownOpen ? (
          <DeviceDropdownMenu
            styles={styles}
            options={options}
            cloningEnvId={cloningEnvId}
            switchingEnvId={switchingEnvId}
            error={error}
            canBrowseProjects={Boolean(props.onBrowseEnvironmentProjects)}
            onSelect={(option) => { void handleSelectOption(option) }}
            onBrowse={handleBrowseProjects}
          />
        ) : null}
      </View>
      <View style={styles.tabsBar}>
        <TabButton
          styles={styles}
          testID="workspace-panel-tab-local"
          label={t('Local')}
          selected={tab === 'local'}
          disabled={false}
          icon={<GitBranch size={14} color={tab === 'local' ? colors.foreground : colors.mutedForeground} />}
          onPress={() => setTab('local')}
        />
        <TabButton
          styles={styles}
          testID="workspace-panel-tab-worktree"
          label={t('Worktree')}
          selected={tab === 'worktree'}
          disabled={nonGit}
          icon={<GitFork size={14} color={tab === 'worktree' ? colors.foreground : colors.mutedForeground} />}
          onPress={() => { if (!nonGit) setTab('worktree') }}
        />
      </View>
      {tab === 'local' ? (
        <LocalTabBody
          styles={styles}
          nonGit={nonGit}
          branches={props.branches}
          currentBranch={props.currentBranch}
          dirty={props.dirty}
          onSwitchBranch={props.onSwitchBranch}
          onCreateBranch={props.onCreateBranch}
          onDone={props.onClose}
          onOpenFullBranchPicker={props.onOpenFullBranchPicker}
        />
      ) : (
        <WorktreeTabBody
          styles={styles}
          nonGit={nonGit}
          selection={props.worktreeSelection}
          onSelectionChange={props.onWorktreeSelectionChange}
          gitInfo={props.gitInfo}
          worktreeInfo={props.worktreeInfo}
          worktreeDirty={props.worktreeDirty}
          branches={props.branches}
          checkedOutBranches={props.checkedOutBranches}
          onOpenFullWorktreePicker={props.onOpenFullWorktreePicker}
        />
      )}
    </View>
  )
}

function EnvironmentHeaderRow(props: {
  styles: PanelStyles
  label: string
  option?: WorkspaceDeviceOption
  statusText: string | null
  readOnly: boolean
  expanded: boolean
  onPress: () => void
}) {
  const { tokens: { colors } } = useMobileTheme()
  const { t } = useMobileLocale()
  const { styles } = props
  const statusColor = props.option?.unreachable || props.option?.connection === 'offline'
    ? colors.error
    : props.option?.needsUpgrade ? colors.warning : colors.mutedForeground
  const content = (
    <>
      <EnvironmentKindIcon
        kind={props.option?.kind ?? 'local'}
        connection={props.option?.connection ?? 'connected'}
        activePath={props.option?.activePath ?? null}
        unreachable={props.option?.unreachable ?? false}
        size={16}
        color={colors.mutedForeground}
      />
      <View style={styles.envText}>
        <Text testID="workspace-panel-current-env" numberOfLines={1} ellipsizeMode="tail" style={styles.envTitle}>{props.label}</Text>
        {props.statusText ? <Text testID="workspace-panel-env-status" numberOfLines={1} style={[styles.envSub, { color: statusColor }]}>{props.statusText}</Text> : null}
      </View>
      {props.readOnly ? null : (
        <View testID="workspace-panel-env-chevron">
          {props.expanded ? (
            <ChevronUp size={16} color={colors.mutedForeground} />
          ) : (
            <ChevronDown size={16} color={colors.mutedForeground} />
          )}
        </View>
      )}
    </>
  )
  if (props.readOnly) {
    return <View testID="workspace-panel-env-row-readonly" style={[styles.envRow, { backgroundColor: colors.surface }]}>{content}</View>
  }
  return (
    <Pressable
      testID="workspace-panel-env-row"
      accessibilityRole="button"
      accessibilityLabel={`${t('Switch Working Device')}: ${props.label}`}
      accessibilityState={{ expanded: props.expanded }}
      onPress={props.onPress}
      style={({ pressed }) => [styles.envRow, { backgroundColor: pressed ? colors.muted : colors.surface }]}
    >
      {content}
    </Pressable>
  )
}

function DeviceDropdownMenu(props: {
  styles: PanelStyles
  options: readonly WorkspaceDeviceOption[]
  cloningEnvId: string | null
  switchingEnvId: string | null
  error: string | null
  canBrowseProjects: boolean
  onSelect: (option: WorkspaceDeviceOption) => void
  onBrowse: (option: WorkspaceDeviceOption) => void
}) {
  const { tokens: { colors } } = useMobileTheme()
  const { t } = useMobileLocale()
  const { styles } = props
  const anyBusy = props.cloningEnvId !== null || props.switchingEnvId !== null

  return (
    <View testID="workspace-panel-device-list" style={styles.dropdownMenu}>
      {props.error ? (
        <View style={styles.dropdownErrorWrap}>
          <Text testID="workspace-panel-device-error" accessibilityRole="alert" style={styles.errorText}>{props.error}</Text>
        </View>
      ) : null}
      {props.options.length === 0 ? (
        <Text style={styles.centeredNote}>{t('No devices available.')}</Text>
      ) : (
        props.options.map((option, index) => {
          const disabled = isWorkspaceDeviceOptionDisabled(option.status)
          const isCloning = props.cloningEnvId === option.environmentId
          const isSwitching = props.switchingEnvId === option.environmentId
          const detailText = option.status === 'offline' ? t('Offline')
            : option.status === 'not-a-git-repo' ? t('Not a Git repo')
              : option.status === 'no-origin' ? t('No origin')
                : option.status === 'needs-upgrade' ? t('Needs upgrade') : null
          const detailColor = option.status === 'offline' ? colors.error
            : option.status === 'needs-upgrade' ? colors.warning : colors.mutedForeground
          const showBrowse = props.canBrowseProjects && option.status !== 'offline' && option.status !== 'current'

          return (
            <View key={option.environmentId} style={index > 0 ? styles.optionDivider : undefined}>
              <Pressable
                testID={`workspace-device-option-${option.environmentId}`}
                accessibilityRole="button"
                accessibilityLabel={option.label}
                accessibilityState={{ disabled: disabled || anyBusy, selected: option.status === 'current' }}
                disabled={disabled || anyBusy}
                onPress={() => props.onSelect(option)}
                style={({ pressed }) => [styles.optionMain, { opacity: disabled ? 0.5 : anyBusy && !isCloning && !isSwitching ? 0.6 : 1, backgroundColor: pressed && !disabled ? colors.muted : 'transparent' }]}
              >
                <EnvironmentKindIcon kind={option.kind} connection={option.connection} activePath={option.activePath} unreachable={option.unreachable} size={16} color={colors.mutedForeground} showUpgradeBadge={false} />
                <View style={styles.envText}>
                  <Text numberOfLines={1} ellipsizeMode="tail" style={styles.envTitle}>{option.label}</Text>
                  {detailText ? <Text numberOfLines={1} style={[styles.envSub, { color: detailColor }]}>{detailText}</Text> : null}
                </View>
                {option.status === 'current' ? (
                  <View testID={`workspace-device-check-${option.environmentId}`}><Check size={16} color={colors.primary} /></View>
                ) : isCloning ? (
                  <View testID={`workspace-device-cloning-${option.environmentId}`} style={styles.cloningRow}>
                    <ActivityIndicator size="small" color={colors.primary} />
                    <Text style={styles.cloningLabel}>{t('Cloning…')}</Text>
                  </View>
                ) : isSwitching ? (
                  <ActivityIndicator size="small" color={colors.primary} />
                ) : option.status === 'clone-here' ? (
                  <View testID={`workspace-device-clone-badge-${option.environmentId}`} style={styles.cloneBadge}>
                    <Text style={styles.cloneLabel}>{t('Clone Here')}</Text>
                  </View>
                ) : null}
              </Pressable>
              {showBrowse ? (
                <Pressable
                  testID={`workspace-device-browse-${option.environmentId}`}
                  accessibilityRole="button"
                  accessibilityLabel={`${t('Browse Projects')}: ${option.label}`}
                  disabled={anyBusy}
                  onPress={() => props.onBrowse(option)}
                  style={({ pressed }) => [styles.browseBtn, { backgroundColor: pressed ? colors.muted : 'transparent' }]}
                >
                  <FolderOpen size={13} color={colors.mutedForeground} />
                  <Text style={styles.browseLabel}>{t('Browse Projects')}</Text>
                </Pressable>
              ) : null}
            </View>
          )
        })
      )}
    </View>
  )
}

function TabButton(props: { styles: PanelStyles; testID: string; label: string; selected: boolean; disabled: boolean; icon: ReactNode; onPress: () => void }) {
  const { tokens: { colors } } = useMobileTheme()
  return (
    <Pressable
      testID={props.testID}
      accessibilityRole="tab"
      accessibilityState={{ selected: props.selected, disabled: props.disabled }}
      accessibilityLabel={props.label}
      disabled={props.disabled}
      onPress={props.onPress}
      style={[props.styles.tabBtn, { opacity: props.disabled ? 0.45 : 1, backgroundColor: props.selected ? colors.background : 'transparent' }]}
    >
      {props.icon}
      <Text style={[props.styles.tabLabel, { color: props.selected ? colors.foreground : colors.mutedForeground }]}>{props.label}</Text>
    </Pressable>
  )
}

function LocalTabBody(props: { styles: PanelStyles; nonGit: boolean; branches?: string[]; currentBranch?: string | null; dirty?: ShellGitInfo['dirty']; onSwitchBranch?: (branch: string) => Promise<void>; onCreateBranch?: (branch: string) => Promise<void>; onDone: () => void; onOpenFullBranchPicker?: () => void }) {
  const { t } = useMobileLocale()
  if (props.nonGit) return <Text testID="workspace-panel-non-git" style={props.styles.emptyNote}>{t('Not a Git repo')}</Text>
  if (props.onSwitchBranch && props.onCreateBranch) {
    return <BranchPicker branches={props.branches ?? []} currentBranch={props.currentBranch} dirty={props.dirty} onSwitch={props.onSwitchBranch} onCreate={props.onCreateBranch} onDone={props.onDone} />
  }
  if (props.onOpenFullBranchPicker) {
    return (
      <View style={props.styles.listStack}>
        {props.currentBranch ? <Text style={props.styles.emptyNote}>{props.currentBranch}</Text> : null}
        <Button label="Branch" variant="secondary" icon={GitBranch} onPress={() => { props.onOpenFullBranchPicker?.() }} />
      </View>
    )
  }
  return <Text style={props.styles.emptyNote}>{props.currentBranch || t('Branch actions unavailable')}</Text>
}

function WorktreeTabBody(props: { styles: PanelStyles; nonGit: boolean; selection?: NewSessionWorktreeSelection; onSelectionChange?: (selection: NewSessionWorktreeSelection) => void; gitInfo?: ShellGitInfo | null; worktreeInfo?: WorktreeInfo | null; worktreeDirty?: Record<string, GitDirtyStatus>; branches?: string[]; checkedOutBranches?: string[]; onOpenFullWorktreePicker?: () => void }) {
  const { t } = useMobileLocale()
  if (props.nonGit) return <Text style={props.styles.emptyNote}>{t('Worktrees require a Git repository.')}</Text>
  if (props.selection && props.onSelectionChange) {
    return <WorktreePicker selection={props.selection} onSelectionChange={props.onSelectionChange} gitInfo={props.gitInfo ?? null} worktreeInfo={props.worktreeInfo ?? null} worktreeDirty={props.worktreeDirty} branches={props.branches ?? []} checkedOutBranches={props.checkedOutBranches ?? []} />
  }
  if (props.onOpenFullWorktreePicker) {
    return <Button label="Worktree" variant="secondary" icon={GitFork} onPress={() => { props.onOpenFullWorktreePicker?.() }} />
  }
  return <Text style={props.styles.emptyNote}>{t('Worktree actions unavailable')}</Text>
}
