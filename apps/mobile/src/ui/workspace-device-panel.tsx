import { useMemo, useState, type ReactNode } from 'react'
import { GitBranch, GitFork } from 'lucide-react-native'
import { Pressable, StyleSheet, View } from 'react-native'
import type { GitDirtyStatus, WorktreeInfo } from '@superone/shared/agent-types'
import { useMobileLocale } from '../i18n/context'
import type { ShellGitInfo } from '../project-types'
import { useMobileTheme } from '../theme/context'
import { LOCAL_WORKTREE_SELECTION, type NewSessionWorktreeSelection } from '../worktree-state'
import { BranchPicker } from './branch-picker'
import { Button } from './primitives'
import { Text } from './text'
import { WorktreePicker } from './worktree-picker'
import { ForkToWorktreeSection, WorktreeSessionBody, type WorktreeSessionInfo } from './worktree-session-sections'

export type WorkspaceDevicePanelTab = 'local' | 'worktree'
export type WorkspaceDevicePanelLayout = 'screen' | 'popover'

export interface WorkspaceDevicePanelProps {
  layout?: WorkspaceDevicePanelLayout
  onClose: () => void
  isGitRepo?: boolean | null
  initialTab?: WorkspaceDevicePanelTab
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
  /**
   * A started session cannot move to another worktree. As on the desktop, its
   * Worktree tab only forks the conversation into a new one; `onForkToWorktree`
   * is absent when the harness cannot fork.
   */
  sessionStarted?: boolean
  onForkToWorktree?: (carryLocalChanges: boolean) => void
  /** A started session in a worktree: the panel is that worktree's status and actions, with no tabs. */
  worktreeSession?: WorktreeSessionInfo | null
}

function usePanelStyles(layout: WorkspaceDevicePanelLayout) {
  const { tokens } = useMobileTheme()
  const compact = layout === 'popover'
  return useMemo(() => {
    const { colors, radius, spacing } = tokens
    return StyleSheet.create({
      stack: { gap: compact ? spacing.sm : spacing.md },
      listStack: { gap: spacing.sm },
      tabsBar: { flexDirection: 'row', gap: 2, padding: 2, borderRadius: radius.md, backgroundColor: colors.muted },
      tabBtn: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, minHeight: compact ? 32 : 36, borderRadius: radius.sm },
      tabLabel: { fontSize: 13, fontWeight: '500' },
      emptyNote: { paddingVertical: 12, fontSize: 13, color: colors.mutedForeground },
    })
  }, [compact, tokens])
}

type PanelStyles = ReturnType<typeof usePanelStyles>

/**
 * Where a session works on its device: the local checkout's branch or a
 * worktree. The device itself is picked under the new-session title
 * (`WorkspaceDeviceMenu`), so it is not repeated here.
 */
export function WorkspaceDevicePanel(props: WorkspaceDevicePanelProps) {
  const layout = props.layout ?? 'screen'
  const { tokens: { colors } } = useMobileTheme()
  const styles = usePanelStyles(layout)
  const { t } = useMobileLocale()

  const nonGit = props.isGitRepo === false
  const [tab, setTab] = useState<WorkspaceDevicePanelTab>(nonGit ? 'local' : (props.initialTab ?? 'local'))
  const [followedNonGit, setFollowedNonGit] = useState(nonGit)
  if (followedNonGit !== nonGit) {
    setFollowedNonGit(nonGit)
    if (nonGit) setTab('local')
  }

  if (props.worktreeSession) {
    return (
      <WorktreeSessionBody key={props.worktreeSession.worktreePath} {...props.worktreeSession}
        branches={props.branches ?? []} checkedOutBranches={props.checkedOutBranches ?? []} onDone={props.onClose} />
    )
  }

  return (
    <View testID="workspace-panel-main" style={styles.stack}>
      <View style={styles.tabsBar}>
        <TabButton
          styles={styles}
          testID="workspace-panel-tab-local"
          label={t('Local')}
          selected={tab === 'local'}
          disabled={false}
          icon={<GitBranch size={14} color={tab === 'local' ? colors.foreground : colors.mutedForeground} />}
          onPress={() => {
            setTab('local')
            // As on the desktop, Local is a choice, not only a view: it drops a worktree plan.
            if (!props.sessionStarted && props.worktreeSelection && props.worktreeSelection.kind !== 'local') props.onWorktreeSelectionChange?.(LOCAL_WORKTREE_SELECTION)
          }}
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
          sessionStarted={props.sessionStarted}
          onForkToWorktree={props.onForkToWorktree}
          mainDirty={props.dirty}
        />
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

function WorktreeTabBody(props: { styles: PanelStyles; nonGit: boolean; selection?: NewSessionWorktreeSelection; onSelectionChange?: (selection: NewSessionWorktreeSelection) => void; gitInfo?: ShellGitInfo | null; worktreeInfo?: WorktreeInfo | null; worktreeDirty?: Record<string, GitDirtyStatus>; branches?: string[]; checkedOutBranches?: string[]; onOpenFullWorktreePicker?: () => void; sessionStarted?: boolean; onForkToWorktree?: (carryLocalChanges: boolean) => void; mainDirty?: GitDirtyStatus | null }) {
  const { t } = useMobileLocale()
  if (props.nonGit) return <Text style={props.styles.emptyNote}>{t('Worktrees require a Git repository.')}</Text>
  if (props.sessionStarted) {
    if (!props.onForkToWorktree) return <Text style={props.styles.emptyNote}>{t('This session cannot fork to a worktree.')}</Text>
    return <ForkToWorktreeSection dirty={props.mainDirty} onFork={props.onForkToWorktree} />
  }
  if (props.selection && props.onSelectionChange) {
    return <WorktreePicker selection={props.selection} onSelectionChange={props.onSelectionChange} gitInfo={props.gitInfo ?? null} worktreeInfo={props.worktreeInfo ?? null} worktreeDirty={props.worktreeDirty} branches={props.branches ?? []} checkedOutBranches={props.checkedOutBranches ?? []} />
  }
  if (props.onOpenFullWorktreePicker) {
    return <Button label="Worktree" variant="secondary" icon={GitFork} onPress={() => { props.onOpenFullWorktreePicker?.() }} />
  }
  return <Text style={props.styles.emptyNote}>{t('Worktree actions unavailable')}</Text>
}
