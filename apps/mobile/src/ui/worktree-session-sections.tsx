import { useEffect, useState, type ReactNode } from 'react'
import { ArrowDownToLine, Check, GitBranch, GitCommitHorizontal, GitFork } from 'lucide-react-native'
import { Pressable, TextInput, View } from 'react-native'
import type { GitDirtyStatus, WorktreeAssignResult, WorktreeHandoffResult } from '@superone/shared/agent-types'
import { useMobileLocale } from '../i18n/context'
import { useMobileTheme } from '../theme/context'
import { useLatestRef } from '../use-latest-ref'
import { DiffStat } from './diff-stat'
import { Button } from './primitives'
import { Text } from './text'

/** The checkbox row that decides whether uncommitted changes go into a new worktree. */
export function CarryChangesCheckbox(props: { checked: boolean; dirty: GitDirtyStatus; disabled?: boolean; onToggle: () => void }) {
  const { tokens: { colors } } = useMobileTheme()
  const { t } = useMobileLocale()
  return (
    <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: props.checked, disabled: props.disabled }}
      accessibilityLabel={t('Carry local changes')} disabled={props.disabled} onPress={props.onToggle}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 36 }}>
      <View style={{ width: 18, height: 18, alignItems: 'center', justifyContent: 'center', borderRadius: 4,
        borderWidth: 1, borderColor: props.checked ? colors.foreground : colors.mutedForeground,
        backgroundColor: props.checked ? colors.foreground : 'transparent' }}>
        {props.checked ? <Check size={12} color={colors.background} /> : null}
      </View>
      <Text style={{ flex: 1, fontSize: 13, color: colors.foreground }}>{t('Carry local changes')}</Text>
      <Text style={{ fontSize: 12, color: colors.mutedForeground }}><DiffStat dirty={props.dirty} /></Text>
    </Pressable>
  )
}

function Section(props: { icon: ReactNode; heading: string; info: string; children: ReactNode }) {
  const { tokens: { colors, spacing } } = useMobileTheme()
  const { t } = useMobileLocale()
  return (
    <View style={{ gap: spacing.sm, paddingTop: spacing.sm, borderTopWidth: 1, borderTopColor: colors.border }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        {props.icon}
        <Text style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: 0.6, color: colors.mutedForeground }}>{t(props.heading)}</Text>
      </View>
      <Text style={{ fontSize: 13, color: colors.mutedForeground }}>{t(props.info)}</Text>
      {props.children}
    </View>
  )
}

function ErrorText({ message }: { message: string }) {
  const { tokens: { colors } } = useMobileTheme()
  return message ? <Text accessibilityRole="alert" style={{ fontSize: 12, color: colors.destructive }}>{message}</Text> : null
}

const failure = (cause: unknown, fallback: string) => cause instanceof Error && cause.message ? cause.message : fallback

/**
 * A started session on the main checkout cannot move into a worktree; it can
 * fork its conversation into a new session there. Mirrors the desktop
 * `WorktreeForkSection`, including the carry-changes choice.
 */
export function ForkToWorktreeSection(props: { dirty?: GitDirtyStatus | null; onFork: (carryLocalChanges: boolean) => void }) {
  const { tokens: { colors } } = useMobileTheme()
  const [carry, setCarry] = useState(true)
  return (
    <Section icon={<GitFork size={12} color={colors.mutedForeground} />} heading="Fork to new worktree"
      info="Fork this conversation into an independent session running in a new worktree.">
      {props.dirty && props.dirty.files > 0
        ? <CarryChangesCheckbox checked={carry} dirty={props.dirty} onToggle={() => setCarry((value) => !value)} />
        : null}
      <Button label="Fork session" icon={GitFork} onPress={() => props.onFork(carry)} />
    </Section>
  )
}

/** The worktree a started session runs in, and what can be done to it. */
export interface WorktreeSessionInfo {
  worktreePath: string
  /** The worktree's branch, or its short HEAD when detached. */
  label: string
  /** Only a detached worktree can be assigned a branch. */
  detached: boolean
  dirty?: GitDirtyStatus | null
  onAssignBranch: (name: string) => Promise<WorktreeAssignResult>
  loadHandoffPreview: () => Promise<GitDirtyStatus | null>
  onHandoff: () => Promise<WorktreeHandoffResult>
}

type WorktreeSessionProps = WorktreeSessionInfo & {
  /** Repository-wide, so a branch name can be checked before it is sent. */
  branches: string[]
  checkedOutBranches: string[]
  onDone: () => void
}

/**
 * A started worktree session stays in its worktree. Like the desktop popover,
 * the panel shows the checkout and its status, lets a detached worktree take a
 * branch, and hands the worktree's changes off to the main checkout.
 */
export function WorktreeSessionBody(props: WorktreeSessionProps) {
  const { tokens: { colors, spacing } } = useMobileTheme()
  const { t } = useMobileLocale()
  const Icon = props.detached ? GitCommitHorizontal : GitBranch
  return (
    <View testID="worktree-session-body" style={{ gap: spacing.md }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <Icon size={14} color={colors.mutedForeground} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text numberOfLines={1} style={{ fontSize: 14, color: colors.foreground }}>{props.label}</Text>
          {props.dirty ? (
            <Text style={{ fontSize: 12, color: colors.mutedForeground }}>
              {props.dirty.files > 0 ? <>{t('uncommitted:')} <DiffStat dirty={props.dirty} /></> : t('Clean worktree')}
            </Text>
          ) : null}
        </View>
      </View>
      {props.detached ? (
        <AssignBranchSection branches={props.branches} checkedOutBranches={props.checkedOutBranches}
          onAssign={props.onAssignBranch} onDone={props.onDone} />
      ) : null}
      <HandoffSection dirty={props.dirty} load={props.loadHandoffPreview}
        onHandoff={props.onHandoff} onDone={props.onDone} />
    </View>
  )
}

const ASSIGN_ERROR: Record<Extract<WorktreeAssignResult, { ok: false }>['reason'], string> = {
  'name-required': 'Could not assign branch',
  'not-detached': 'Could not assign branch',
  'exists': 'That branch already exists',
  'checked-out': 'That branch is checked out in another worktree',
  'error': 'Could not assign branch',
}

function AssignBranchSection(props: { branches: string[]; checkedOutBranches: string[]; onAssign: WorktreeSessionProps['onAssignBranch']; onDone: () => void }) {
  const { tokens: { colors, radius } } = useMobileTheme()
  const { t } = useMobileLocale()
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const trimmed = name.trim()
  const conflict = props.checkedOutBranches.includes(trimmed)
    ? 'That branch is checked out in another worktree'
    : props.branches.includes(trimmed) ? 'That branch already exists' : ''
  const message = conflict ? t(conflict) : error
  const submit = async () => {
    if (!trimmed || conflict || busy) return
    setBusy(true)
    setError('')
    try {
      const result = await props.onAssign(trimmed)
      if (result.ok) props.onDone()
      else setError(t(ASSIGN_ERROR[result.reason]))
    } catch (cause) {
      setError(failure(cause, t('Could not assign branch')))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Section icon={<GitBranch size={12} color={colors.mutedForeground} />} heading="Assign to a branch"
      info="Name this detached worktree's commits as a branch. It stays here, ready to commit and push.">
      <TextInput value={name} onChangeText={setName} onSubmitEditing={() => { void submit() }}
        accessibilityLabel={t('Branch name')} placeholder="e.g. feat/login" placeholderTextColor={colors.mutedForeground}
        autoCapitalize="none" autoCorrect={false} editable={!busy}
        style={{ minHeight: 44, paddingHorizontal: 10, fontSize: 14, color: colors.foreground,
          borderWidth: 1, borderRadius: radius.md, borderColor: conflict ? colors.destructive : colors.border }} />
      <ErrorText message={message} />
      <Button label="Assign branch" variant="secondary" icon={GitBranch} disabled={!trimmed || !!conflict || busy}
        onPress={() => { void submit() }} />
    </Section>
  )
}

const HANDOFF_ERROR: Record<Extract<WorktreeHandoffResult, { ok: false }>['reason'], string> = {
  'no-changes': 'Nothing to hand off',
  'local-dirty': 'The main checkout has uncommitted changes. Commit or stash them first.',
  'conflict': 'Changes conflict with the main checkout. Nothing was handed off.',
  'not-worktree': 'Not running in a worktree',
  'error': 'Handoff failed',
}

const sameDirty = (a: GitDirtyStatus, b?: GitDirtyStatus | null) =>
  !!b && a.files === b.files && a.insertions === b.insertions && a.deletions === b.deletions

function HandoffSection(props: { dirty?: GitDirtyStatus | null; load: () => Promise<GitDirtyStatus | null>; onHandoff: WorktreeSessionProps['onHandoff']; onDone: () => void }) {
  const { tokens: { colors } } = useMobileTheme()
  const { t } = useMobileLocale()
  const [stat, setStat] = useState<GitDirtyStatus | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // The parent's callbacks are rebuilt every render; the preview is read once per worktree (the body is keyed by it).
  const loadRef = useLatestRef(props.load)
  useEffect(() => {
    let cancelled = false
    loadRef.current().then((next) => { if (!cancelled) setStat(next) }, () => {})
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [loadRef])
  const hasChanges = !!stat && stat.files > 0
  const scope = stat && stat.files > 0 && !sameDirty(stat, props.dirty) ? stat : null
  const submit = async () => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const result = await props.onHandoff()
      if (result.ok) props.onDone()
      else setError(t(HANDOFF_ERROR[result.reason]))
    } catch (cause) {
      setError(failure(cause, t('Handoff failed')))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Section icon={<ArrowDownToLine size={12} color={colors.mutedForeground} />} heading="Hand off changes to main checkout"
      info="Copy this worktree's changes into the main checkout.">
      {/* On a branch the handoff carries only uncommitted work, which the header already shows.
          Detached, it also carries the worktree's commits, so the wider scope is spelled out. */}
      {scope ? <Text style={{ fontSize: 12, color: colors.mutedForeground }}>{t('Will carry')} <DiffStat dirty={scope} /></Text> : null}
      <ErrorText message={error} />
      <Button label="Hand off" variant="secondary" icon={ArrowDownToLine} disabled={busy || loading || !hasChanges}
        onPress={() => { void submit() }} />
    </Section>
  )
}
