import type { ReactNode } from 'react'
import { ChevronDown, GitBranch, GitCommitHorizontal } from 'lucide-react-native'
import { Platform, Pressable, View } from 'react-native'
import { Text } from './text'
import type { WorktreeInfo } from '@superone/shared/agent-types'
import { useMobileTheme } from '../theme/context'
import { workDirChipState, type NewSessionWorktreeSelection, type WorkDirChipState } from '../worktree-state'
import { useMobileLocale } from '../i18n/context'
import { useWorkspaceAnchorPress, type MenuAnchor } from './workspace-device-indicator'

/**
 * The centred chip under the project field: where the session will run. One
 * chip, like the desktop `WorkDirIndicator`: on the main checkout it names the
 * branch (with the dirty dot), in a worktree context the worktree plan. It
 * opens the Local / Worktree menu (`WorkspaceDevicePanel`), where the branch
 * is switched and a worktree picked, so the two never sit in separate menus.
 */
export function WorkDirChip(props: {
  selection: NewSessionWorktreeSelection
  worktreeInfo?: WorktreeInfo | null
  branch?: string | null
  dirty?: boolean
  /** A started session cannot move; the chip stays a read-only label. */
  locked?: boolean
  onOpen: (anchor?: MenuAnchor | null) => void
}) {
  const { tokens: { colors, radius } } = useMobileTheme()
  const { t } = useMobileLocale()
  const { buttonRef, handlePress } = useWorkspaceAnchorPress(props.onOpen)
  const state = workDirChipState(props.selection, props.worktreeInfo)
  // Android Fabric can measure Typeface.DEFAULT but draw the OEM system font.
  // An explicit family makes both paths agree (react-native#57950).
  const typography = { fontSize: 14, ...(Platform.OS === 'android' ? { fontFamily: 'sans-serif' } : {}) }
  const muted = { ...typography, color: colors.mutedForeground }
  const strong = { ...typography, color: colors.foreground }
  // A wrapping row of two units: an optional lead-in (the sentence plus its
  // branch/commit mark) and the value group (name, chevron). When both fit
  // they share a line; otherwise the value group drops to a second, centred
  // line as a whole, so the sentence and its mark stay readable above. A long
  // name wraps rather than clipping, so the full name is always visible.
  const chip = (label: string, lead: ReactNode, value: ReactNode) => (
    <Pressable ref={buttonRef} accessibilityRole="button" accessibilityLabel={label}
      accessibilityState={{ disabled: props.locked }} disabled={props.locked} onPress={handlePress}
      style={({ pressed }) => ({ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', alignContent: 'center', justifyContent: 'center',
        columnGap: 5, rowGap: 2, minHeight: 36, flexShrink: 1, minWidth: 0, paddingHorizontal: 6, paddingVertical: 4,
        borderRadius: radius.sm, backgroundColor: pressed ? colors.muted : 'transparent' })}>
      {lead}
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5, flexShrink: 1, minWidth: 0 }}>
        {value}
        {props.locked ? null : <ChevronDown size={16} color={colors.mutedForeground} />}
      </View>
    </Pressable>
  )
  // Detached HEAD and a detached-worktree plan are commits; everything else on
  // a worktree is a branch.
  const Mark = state.kind === 'activeDetached' || state.kind === 'createFrom' ? GitCommitHorizontal : GitBranch
  const content = state.kind === 'local'
    ? chip(props.branch ? `${t('Local')}: ${props.branch}` : t('Local'), null, <>
      {/* The checkout, not the device: the device has its own chip under the title. */}
      <GitBranch size={16} color={colors.mutedForeground} />
      <Text style={{ ...muted, flexShrink: 1, textAlign: 'center' }}>{props.branch || t('Local')}</Text>
      {props.branch && props.dirty ? <View accessibilityLabel={t('Uncommitted changes')}
        style={{ width: 7, height: 7, marginLeft: 2, borderRadius: 4, backgroundColor: colors.warning }} /> : null}
    </>)
    : chip(localizedWorkDirChipLabel(state, t),
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
        <Text style={state.kind === 'activeBranch' || state.kind === 'activeDetached' ? muted : { ...muted, fontSize: 13 }}>
          {t(workDirPrefix(state))}
        </Text>
        <Mark size={14} color={colors.mutedForeground} />
      </View>,
      <Text style={{ ...strong, flexShrink: 1, textAlign: 'center' }}>{workDirValue(state)}</Text>)
  return (
    <View style={{ alignSelf: 'stretch', flexDirection: 'row', alignItems: 'center', justifyContent: 'center' }}>
      {content}
    </View>
  )
}

function workDirPrefix(state: WorkDirChipState): string {
  switch (state.kind) {
    case 'activeBranch': case 'activeDetached': return 'Worktree'
    case 'createBranch': return 'Create worktree branch'
    case 'attachTo': return 'Attach worktree to'
    case 'createFrom': return 'Create worktree from'
    case 'local': return 'Local'
  }
}

function workDirValue(state: WorkDirChipState): string {
  switch (state.kind) {
    case 'activeBranch': return state.name
    case 'activeDetached': return state.hash || 'detached'
    case 'createBranch': return state.name || '…'
    case 'attachTo': case 'createFrom': return state.base
    case 'local': return ''
  }
}

/** Matches the desktop `workDirTitle` so screen readers hear the same sentence. */
export function workDirChipLabel(state: WorkDirChipState): string {
  return state.kind === 'local' ? 'Local' : `${workDirPrefix(state)} ${workDirValue(state)}`
}

function localizedWorkDirChipLabel(state: WorkDirChipState, t: (source: string) => string): string {
  return state.kind === 'local' ? t('Local') : `${t(workDirPrefix(state))} ${t(workDirValue(state))}`
}
