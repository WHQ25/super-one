import { useEffect, useRef } from 'react'
import { ActivityIndicator, Pressable, View } from 'react-native'
import Animated, { Easing, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated'
import { ChevronRight, CloudOff, Plus, RotateCw } from 'lucide-react-native'
import type { RelayClient } from '@superone/relay-client'
import { useMobileLocale } from '../i18n/context'
import {
  isBucketUnreachable,
  type MobileEnvironmentBucket,
  type MobileEnvironmentProject,
} from '../multi-device-state'
import type { SessionListRow } from '../session-list-state'
import { environmentInputAttentionCount, projectHasInputAttention } from '../sidebar-focus-state'
import { useMobileTheme } from '../theme/context'
import type { SessionListActions } from '../ui'
import { EnvironmentKindIcon } from '../ui/environment-kind-icon'
import { IconButton } from '../ui/icon-button'
import { SESSION_UNFOLD } from '../ui/session-unfold'
import { Text } from '../ui/text'
import { useIconMotion } from '../ui/use-icon-motion'
import { CollapsiblePanel } from '../ui/workspace-section-heading'
import type { WorkspaceListCache } from '../workspace-list-cache'
import { triggerFocusHaptic } from './sidebar-focus-bar'
import { WorkspaceProjectRow } from './workspace-project-row'

export interface WorkspaceEnvironmentSectionProps {
  bucket: MobileEnvironmentBucket
  client: RelayClient | null
  cache: WorkspaceListCache
  expanded: boolean
  onToggle: () => void
  expandedPaths: ReadonlySet<string>
  onToggleProject: (projectKey: string) => void
  activeProjectKey?: string | null
  activeSessionId: string | null
  seedSessions?: SessionListRow[]
  visible: boolean
  listRevision: number
  inputPathSet?: ReadonlySet<string>
  onRetry?: () => void
  onAddProject?: () => void
  onFocusEnvironment?: () => void
  onFocusProject?: (envProject: MobileEnvironmentProject) => void
  onFocusSession?: (envProject: MobileEnvironmentProject, session: SessionListRow) => void
  listActionsFor: (envProject: MobileEnvironmentProject) => SessionListActions
}

export function WorkspaceEnvironmentSection({
  bucket,
  client,
  cache,
  expanded,
  onToggle,
  expandedPaths,
  onToggleProject,
  activeProjectKey,
  activeSessionId,
  seedSessions,
  visible,
  listRevision,
  inputPathSet,
  onRetry,
  onAddProject,
  onFocusEnvironment,
  onFocusProject,
  onFocusSession,
  listActionsFor,
}: WorkspaceEnvironmentSectionProps) {
  const { tokens: { colors, radius } } = useMobileTheme()
  const { t } = useMobileLocale()
  const unreachable = isBucketUnreachable(bucket)
  const offline = bucket.connection === 'offline' || unreachable
  const open = expanded && !offline
  const attentionCount = environmentInputAttentionCount(bucket, inputPathSet)
  const piercedProjects = !open && !offline
    ? bucket.projects.filter((item) => projectHasInputAttention(item, inputPathSet))
    : []

  const renderProjectRow = (envProject: MobileEnvironmentProject, rowExpanded: boolean) => (
    <WorkspaceProjectRow
      key={envProject.key}
      client={client}
      cache={cache}
      project={envProject.project}
      environmentId={bucket.isLocalHost ? undefined : bucket.environmentId}
      cacheKey={envProject.key}
      expanded={rowExpanded}
      onToggle={() => onToggleProject(envProject.key)}
      seed={envProject.key === activeProjectKey ? seedSessions : undefined}
      activeSessionId={activeSessionId}
      visible={visible}
      listRevision={listRevision}
      onFocusProject={onFocusProject ? () => onFocusProject(envProject) : undefined}
      onFocusSession={onFocusSession ? (session) => onFocusSession(envProject, session) : undefined}
      {...listActionsFor(envProject)}
    />
  )

  return (
    <View testID={`environment-section-${bucket.environmentId}`} style={{ paddingBottom: 4, opacity: offline ? 0.65 : 1 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', minHeight: 38, paddingHorizontal: 4 }}>
        <Pressable
          testID={`environment-header-${bucket.environmentId}`}
          accessibilityRole="button"
          accessibilityLabel={bucket.label}
          accessibilityState={offline ? { disabled: true } : { expanded: open }}
          onPress={offline ? undefined : onToggle}
          onLongPress={onFocusEnvironment ? () => {
            triggerFocusHaptic()
            onFocusEnvironment()
          } : undefined}
          style={({ pressed }) => ({
            flex: 1,
            minWidth: 0,
            minHeight: 36,
            flexDirection: 'row',
            alignItems: 'center',
            gap: 8,
            paddingHorizontal: 8,
            borderRadius: radius.md,
            backgroundColor: !offline && pressed ? colors.muted : 'transparent',
          })}
        >
          <EnvironmentKindIcon
            kind={bucket.kind}
            connection={bucket.connection}
            activePath={bucket.activePath}
            unreachable={unreachable}
            size={15}
          />
          <Text numberOfLines={1} style={{ flex: 1, color: colors.foreground, fontSize: 13, fontWeight: '600' }}>
            {bucket.label}
          </Text>
          {!open && !offline && attentionCount > 0 ? (
            <View
              testID={`environment-attention-${bucket.environmentId}`}
              style={{
                minWidth: 18,
                height: 18,
                paddingHorizontal: 5,
                borderRadius: radius.pill,
                backgroundColor: colors.error,
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Text style={{ color: colors.destructiveForeground, fontSize: 11, fontWeight: '600', fontVariant: ['tabular-nums'] }}>
                {attentionCount}
              </Text>
            </View>
          ) : null}
        </Pressable>

        {!offline && onAddProject ? (
          <IconButton
            icon={Plus}
            iconSize={15}
            label="Add project"
            chrome="plain"
            color={colors.mutedForeground}
            style={{ width: 32, height: 32 }}
            hitSlop={6}
            onPress={onAddProject}
          />
        ) : null}
      </View>

      {open ? (
        <View testID={`environment-projects-${bucket.environmentId}`} style={{ paddingLeft: 4 }}>
          {bucket.projectsStatus === 'loading' && bucket.projects.length === 0 ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 16, paddingVertical: 8 }}>
              <ActivityIndicator size="small" color={colors.mutedForeground} />
              <Text style={{ color: colors.mutedForeground, fontSize: 13 }}>{t('Loading…')}</Text>
            </View>
          ) : bucket.projectsStatus === 'error' && bucket.projects.length === 0 ? (
            <View style={{ paddingHorizontal: 16, paddingVertical: 8, gap: 6 }}>
              <Text style={{ color: colors.error, fontSize: 13 }}>
                {bucket.projectsError || t('Could not load projects.')}
              </Text>
              {onRetry ? (
                <Pressable
                  testID={`environment-retry-${bucket.environmentId}`}
                  accessibilityRole="button"
                  accessibilityLabel={t('Retry')}
                  onPress={onRetry}
                  style={({ pressed }) => ({
                    alignSelf: 'flex-start',
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 6,
                    paddingHorizontal: 10,
                    paddingVertical: 6,
                    borderRadius: radius.sm,
                    backgroundColor: pressed ? colors.secondary : colors.muted,
                  })}
                >
                  <RotateCw size={13} color={colors.foreground} />
                  <Text style={{ color: colors.foreground, fontSize: 12, fontWeight: '500' }}>{t('Retry')}</Text>
                </Pressable>
              ) : null}
            </View>
          ) : bucket.projects.length === 0 ? (
            <Text style={{ color: colors.mutedForeground, fontSize: 13, paddingHorizontal: 16, paddingVertical: 8 }}>
              {t('No projects on this environment.')}
            </Text>
          ) : (
            <>
              {bucket.projectsStatus === 'error' && onRetry ? (
                <Pressable
                  testID={`environment-retry-${bucket.environmentId}`}
                  accessibilityRole="button"
                  accessibilityLabel={t('Retry')}
                  onPress={onRetry}
                  style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 16, paddingBottom: 6 }}
                >
                  <RotateCw size={12} color={colors.error} />
                  <Text style={{ color: colors.error, fontSize: 12 }}>
                    {bucket.projectsError || t('Could not load projects.')} · {t('Retry')}
                  </Text>
                </Pressable>
              ) : null}
              {bucket.projects.map((envProject) => renderProjectRow(envProject, expandedPaths.has(envProject.key)))}
            </>
          )}
        </View>
      ) : null}

      {piercedProjects.length > 0 ? (
        <View testID={`environment-pierced-${bucket.environmentId}`} style={{ paddingLeft: 4 }}>
          {piercedProjects.map((envProject) => renderProjectRow(envProject, false))}
        </View>
      ) : null}
    </View>
  )
}

export interface OfflineEnvironmentsSectionProps {
  buckets: readonly MobileEnvironmentBucket[]
  collapsed: boolean
  onToggle: () => void
  onFocusEnvironment?: (bucket: MobileEnvironmentBucket) => void
}

export function OfflineEnvironmentsSection({
  buckets,
  collapsed,
  onToggle,
  onFocusEnvironment,
}: OfflineEnvironmentsSectionProps) {
  const { tokens: { colors, radius } } = useMobileTheme()
  const { t } = useMobileLocale()
  if (buckets.length === 0) return null

  const title = t('Offline environments')
  const label = collapsed ? `${title}, ${buckets.length}` : title

  return (
    <View
      testID="offline-environments-section"
      style={{
        marginTop: 8,
        paddingTop: 8,
        borderTopWidth: 1,
        borderTopColor: colors.border,
      }}
    >
      <Pressable
        testID="offline-environments-heading"
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ expanded: !collapsed }}
        onPress={onToggle}
        style={({ pressed }) => ({
          minHeight: 34,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 8,
          paddingHorizontal: 12,
          borderRadius: radius.md,
          backgroundColor: pressed ? colors.muted : 'transparent',
        })}
      >
        <CloudOff size={14} color={colors.mutedForeground} />
        <Text numberOfLines={1} style={{ flexShrink: 1, color: colors.mutedForeground, fontSize: 12, fontWeight: '500' }}>
          {title}
        </Text>
        <View
          testID="offline-environments-count"
          style={{
            marginLeft: 'auto',
            minWidth: 18,
            height: 18,
            paddingHorizontal: 5,
            borderRadius: radius.pill,
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: colors.muted,
          }}
        >
          <Text style={{ fontSize: 11, fontWeight: '500', color: colors.mutedForeground, fontVariant: ['tabular-nums'] }}>
            {buckets.length}
          </Text>
        </View>
        <SectionChevron expanded={!collapsed} color={colors.mutedForeground} />
      </Pressable>

      <CollapsiblePanel open={!collapsed} testID="offline-environments-panel">
        <View style={{ paddingTop: 2 }}>
          {buckets.map((bucket) => (
            <Pressable
              key={bucket.environmentId}
              testID={`offline-environment-row-${bucket.environmentId}`}
              accessibilityRole="button"
              accessibilityLabel={`${bucket.label}, ${t('Offline')}`}
              accessibilityState={{ disabled: !onFocusEnvironment }}
              onLongPress={onFocusEnvironment ? () => {
                triggerFocusHaptic()
                onFocusEnvironment(bucket)
              } : undefined}
              style={{
                minHeight: 36,
                flexDirection: 'row',
                alignItems: 'center',
                gap: 8,
                paddingHorizontal: 12,
                opacity: 0.65,
              }}
            >
              <EnvironmentKindIcon
                kind={bucket.kind}
                connection={bucket.connection}
                activePath={bucket.activePath}
                unreachable={isBucketUnreachable(bucket)}
                size={15}
              />
              <Text numberOfLines={1} style={{ flex: 1, color: colors.foreground, fontSize: 13 }}>
                {bucket.label}
              </Text>
            </Pressable>
          ))}
        </View>
      </CollapsiblePanel>
    </View>
  )
}

function SectionChevron({ expanded, color }: { expanded: boolean; color: string }) {
  const motion = useIconMotion()
  const rotation = useSharedValue(expanded ? 90 : 0)
  const previous = useRef(expanded)
  useEffect(() => {
    if (previous.current === expanded) return
    previous.current = expanded
    rotation.value = motion
      ? withTiming(expanded ? 90 : 0, {
        duration: SESSION_UNFOLD.chevronMs,
        easing: Easing.bezier(...SESSION_UNFOLD.easing),
      })
      : expanded ? 90 : 0
  }, [expanded, motion, rotation])
  const style = useAnimatedStyle(() => ({ transform: [{ rotate: `${rotation.value}deg` }] }))
  return (
    <Animated.View accessible={false} style={style}>
      <ChevronRight size={14} color={color} />
    </Animated.View>
  )
}
