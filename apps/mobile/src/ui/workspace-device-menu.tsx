import { useMemo, useState } from 'react'
import { ActivityIndicator, View } from 'react-native'
import { useMobileLocale } from '../i18n/context'
import type { MobileEnvironmentBucket, MobileEnvironmentProject, ProjectSummary } from '../multi-device-state'
import { useMobileTheme } from '../theme/context'
import { computeWorkspaceDeviceOptions, type WorkspaceDeviceOption } from '../workspace-device-state'
import { AnchoredMenu, MenuRow } from './anchored-menu'
import { EnvironmentKindIcon } from './environment-kind-icon'
import type { AnchorRect } from './popover-layout'
import { Text } from './text'

export interface WorkspaceDeviceMenuProps {
  /** The device chip under the new-session title; `null` keeps the menu closed. */
  anchor: AnchorRect | null
  onDismiss: () => void
  buckets: readonly MobileEnvironmentBucket[]
  currentEnvironmentId: string | null
  currentProject?: MobileEnvironmentProject | ProjectSummary | null
  isGitRepo?: boolean | null
  onSelectEnvironmentCheckout?: (bucket: MobileEnvironmentBucket, matchedProject: MobileEnvironmentProject) => void | Promise<void>
  onCloneToEnvironment?: (bucket: MobileEnvironmentBucket, originUrl: string) => void | Promise<void>
  onBrowseEnvironmentProjects?: (bucket: MobileEnvironmentBucket) => void
}

const DETAIL: Partial<Record<WorkspaceDeviceOption['status'], string>> = {
  'offline': 'Offline',
  'needs-upgrade': 'Needs upgrade',
}

/**
 * Picks the device a new session runs on. A device that holds the same repo
 * switches straight to that checkout, one that can clone it offers Clone Here,
 * and any other online device opens its project list — the project list only
 * ever shows the device chosen here.
 */
export function WorkspaceDeviceMenu(props: WorkspaceDeviceMenuProps) {
  const { tokens: { colors } } = useMobileTheme()
  const { t } = useMobileLocale()
  const [busyId, setBusyId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const options = useMemo(
    () => computeWorkspaceDeviceOptions(props.buckets, props.currentEnvironmentId, props.currentProject, { isGitRepo: props.isGitRepo }),
    [props.buckets, props.currentEnvironmentId, props.currentProject, props.isGitRepo],
  )

  const run = async (option: WorkspaceDeviceOption, action: () => void | Promise<void>, failure: string) => {
    setBusyId(option.environmentId)
    setError(null)
    try {
      await action()
      props.onDismiss()
    } catch (cause) {
      setError(cause instanceof Error && cause.message ? cause.message : t(failure))
    } finally {
      setBusyId(null)
    }
  }

  const select = (option: WorkspaceDeviceOption) => {
    if (busyId) return
    if (option.status === 'current') return props.onDismiss()
    if (option.status === 'clone-here' && option.originUrl && props.onCloneToEnvironment) {
      const originUrl = option.originUrl
      return void run(option, () => props.onCloneToEnvironment!(option.bucket, originUrl), 'Could not clone repository. Please try again.')
    }
    if (option.matchedProject && props.onSelectEnvironmentCheckout) {
      const matched = option.matchedProject
      return void run(option, () => props.onSelectEnvironmentCheckout!(option.bucket, matched), 'Could not switch device. Please try again.')
    }
    if (props.onBrowseEnvironmentProjects) {
      props.onDismiss()
      props.onBrowseEnvironmentProjects(option.bucket)
    }
  }

  return (
    <AnchoredMenu anchor={props.anchor} title="Switch Working Device" onDismiss={props.onDismiss} width={280}>
      {error ? (
        <Text testID="workspace-device-menu-error" accessibilityRole="alert" style={{ color: colors.destructive, fontSize: 12, paddingHorizontal: 8, paddingBottom: 6 }}>
          {error}
        </Text>
      ) : null}
      {options.length === 0 ? (
        <Text style={{ color: colors.mutedForeground, fontSize: 13, padding: 8 }}>{t('No devices available.')}</Text>
      ) : options.map((option) => {
        const busy = busyId === option.environmentId
        const detail = DETAIL[option.status]
        return (
          <MenuRow
            key={option.environmentId}
            label={option.label}
            description={detail}
            selected={option.status === 'current'}
            disabled={option.status === 'offline' || (busyId !== null && !busy)}
            leading={<EnvironmentKindIcon kind={option.kind} connection={option.connection} activePath={option.activePath}
              unreachable={option.unreachable} size={15} color={colors.mutedForeground} showUpgradeBadge={false} />}
            accessory={busy ? (
              <ActivityIndicator size="small" color={colors.primary} />
            ) : option.status === 'clone-here' ? (
              <View style={{ paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4, backgroundColor: colors.muted }}>
                <Text style={{ fontSize: 11, fontWeight: '500', color: colors.primary }}>{t('Clone Here')}</Text>
              </View>
            ) : null}
            onPress={() => select(option)}
          />
        )
      })}
    </AnchoredMenu>
  )
}
