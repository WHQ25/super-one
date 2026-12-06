import { useCallback, useEffect, useRef, type RefObject } from 'react'
import { ChevronDown, GitBranch, GitFork } from 'lucide-react-native'
import { Pressable, View, type ViewInstance } from 'react-native'
import { useMobileLocale } from '../i18n/context'
import type { MobileEnvironmentConnection, MobileEnvironmentKind } from '../multi-device-state'
import { useMobileTheme } from '../theme/context'
import type { LocationChipDisplay } from '../workspace-device-state'
import { EnvironmentKindIcon } from './environment-kind-icon'
import { useMenuHost } from './menu-host'
import type { AnchorRect } from './popover-layout'
import { Text } from './text'

export type MenuAnchor = AnchorRect

export interface WorkspaceDeviceIndicatorProps {
  display: LocationChipDisplay
  environmentKind?: MobileEnvironmentKind
  environmentConnection?: MobileEnvironmentConnection
  activePath?: string | null
  unreachable?: boolean
  multiHostVisible?: boolean
  showEnvironment?: boolean
  compact?: boolean
  disabled?: boolean
  interactive?: boolean
  onPress?: () => void
  buttonRef?: RefObject<ViewInstance | null>
  testID?: string
}

const KNOWN_TRANSLATABLE_LABELS = new Set([
  'Not a Git repo',
  'Local Checkout',
  'Detached',
  'Worktree',
  'This Device',
  'This Mac',
  'This PC',
])

function translateIfKnown(label: string, t: (source: string) => string): string {
  return KNOWN_TRANSLATABLE_LABELS.has(label) ? t(label) : label
}

export function useWorkspaceAnchorPress(
  onPress?: (anchor?: MenuAnchor | null) => void,
) {
  const buttonRef = useRef<ViewInstance | null>(null)
  const host = useMenuHost()
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (timerRef.current != null) {
        clearTimeout(timerRef.current)
        timerRef.current = null
      }
    }
  }, [])

  const handlePress = useCallback(() => {
    if (!onPress) return
    const node = buttonRef.current
    if (!node || typeof node.measureInWindow !== 'function') {
      onPress(null)
      return
    }
    let settled = false
    const finish = (rect: MenuAnchor | null) => {
      if (settled || !mountedRef.current) return
      settled = true
      if (timerRef.current != null) {
        clearTimeout(timerRef.current)
        timerRef.current = null
      }
      onPress(rect)
    }
    timerRef.current = setTimeout(() => finish(null), 60)
    host.measure(buttonRef, (rect) => finish(rect))
  }, [host, onPress])

  return { buttonRef, handlePress }
}

export function WorkspaceDeviceIndicator({
  display,
  environmentKind = 'local',
  environmentConnection = 'connected',
  activePath = null,
  unreachable = false,
  multiHostVisible = false,
  showEnvironment,
  compact = false,
  disabled = false,
  interactive = true,
  onPress,
  buttonRef,
  testID = 'workspace-device-indicator',
}: WorkspaceDeviceIndicatorProps) {
  const { tokens: { colors, radius } } = useMobileTheme()
  const { t } = useMobileLocale()

  const envName = translateIfKnown(display.environmentName, t)
  const locationText = display.locationLabel ? translateIfKnown(display.locationLabel, t) : ''
  const showDevicePrefix = (showEnvironment ?? (multiHostVisible || envName.length > 0)) && envName.length > 0
  const showLocation = locationText.length > 0
  const LocationIcon = display.isWorktree && !display.isNonGit ? GitFork : GitBranch
  const canPress = interactive && !disabled && Boolean(onPress)
  const fontSize = compact ? 11 : 13
  const iconSize = compact ? 12 : 14
  const dotSize = compact ? 5 : 6

  const accessibilityParts = [
    showDevicePrefix ? envName : '',
    showLocation ? locationText : '',
    display.isDetached && !display.isNonGit ? t('Detached') : '',
    display.dirtyDotTone === 'dirty'
      ? t('Uncommitted changes')
      : display.dirtyDotTone === 'clean'
        ? t('Clean worktree')
        : '',
  ].filter(Boolean)
  const accessibilityLabel = accessibilityParts.join(' · ') || t('Workspace & Device')

  const content = (
    <>
      {showDevicePrefix ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: compact ? 3 : 5, flexShrink: 1, minWidth: 0 }}>
          <EnvironmentKindIcon
            kind={environmentKind}
            connection={environmentConnection}
            activePath={activePath}
            unreachable={unreachable}
            size={iconSize}
            color={colors.mutedForeground}
            showUpgradeBadge={!compact}
          />
          <Text
            testID={`${testID}-env-name`}
            numberOfLines={1}
            ellipsizeMode="tail"
            style={{
              fontSize,
              fontWeight: '500',
              color: unreachable || environmentConnection === 'offline' ? colors.error : colors.foreground,
              flexShrink: 1,
              minWidth: 0,
            }}
          >
            {envName}
          </Text>
        </View>
      ) : null}

      {showDevicePrefix && showLocation ? (
        <Text style={{ fontSize, color: colors.mutedForeground, flexShrink: 0 }}>·</Text>
      ) : null}

      {showLocation ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: compact ? 3 : 4, flexShrink: 1, minWidth: 0 }}>
          <View testID={display.isWorktree && !display.isNonGit ? `${testID}-icon-worktree` : `${testID}-icon-branch`}>
            <LocationIcon size={iconSize} color={colors.mutedForeground} />
          </View>
          <Text
            testID={`${testID}-location`}
            numberOfLines={1}
            ellipsizeMode="tail"
            style={{
              fontSize,
              color: colors.mutedForeground,
              flexShrink: 1,
              minWidth: 0,
            }}
          >
            {locationText}
          </Text>
        </View>
      ) : null}

      {display.isDetached && !display.isNonGit ? (
        <View
          testID={`${testID}-detached-badge`}
          style={{
            backgroundColor: colors.muted,
            borderRadius: radius.sm,
            paddingHorizontal: compact ? 4 : 5,
            paddingVertical: 1,
            flexShrink: 0,
          }}
        >
          <Text numberOfLines={1} style={{ fontSize: compact ? 9 : 10, fontWeight: '500', color: colors.mutedForeground }}>
            {t('Detached')}
          </Text>
        </View>
      ) : null}

      {display.dirtyDotTone === 'dirty' ? (
        <View
          testID={`${testID}-dirty-dot`}
          accessibilityLabel={t('Uncommitted changes')}
          style={{
            width: dotSize,
            height: dotSize,
            borderRadius: dotSize / 2,
            backgroundColor: colors.warning,
            flexShrink: 0,
          }}
        />
      ) : display.dirtyDotTone === 'clean' ? (
        <View
          testID={`${testID}-clean-dot`}
          accessibilityLabel={t('Clean worktree')}
          style={{
            width: dotSize,
            height: dotSize,
            borderRadius: dotSize / 2,
            backgroundColor: colors.mutedForeground,
            opacity: 0.45,
            flexShrink: 0,
          }}
        />
      ) : null}

      {canPress ? (
        <View testID={`${testID}-chevron`} style={{ flexShrink: 0 }}>
          <ChevronDown size={compact ? 12 : 14} color={colors.mutedForeground} />
        </View>
      ) : null}
    </>
  )

  const containerStyle = {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: compact ? 4 : 6,
    maxWidth: '100%' as const,
    minWidth: 0,
    flexShrink: 1,
    minHeight: compact ? 22 : 32,
    paddingHorizontal: compact ? 5 : 6,
    paddingVertical: compact ? 2 : 4,
    borderRadius: compact ? radius.sm : radius.md,
    borderWidth: 0,
  }

  if (!canPress) {
    return (
      <View
        ref={buttonRef}
        testID={testID}
        accessibilityLabel={accessibilityLabel}
        style={[containerStyle, { backgroundColor: 'transparent' }, disabled ? { opacity: 0.5 } : null]}
      >
        {content}
      </View>
    )
  }

  return (
    <Pressable
      ref={buttonRef}
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled }}
      hitSlop={compact ? 6 : 4}
      onPress={onPress}
      style={({ pressed }) => [
        containerStyle,
        { backgroundColor: pressed ? colors.muted : 'transparent' },
      ]}
    >
      {content}
    </Pressable>
  )
}
