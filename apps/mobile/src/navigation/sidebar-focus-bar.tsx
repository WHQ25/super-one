import { useState, type ReactNode } from 'react'
import { Pressable, View } from 'react-native'
import * as Haptics from 'expo-haptics'
import { ArrowLeft, ChevronDown, ChevronLeft, ChevronRight, CloudOff, FolderPlus, List, LogOut, RotateCw } from 'lucide-react-native'
import { useMobileLocale } from '../i18n/context'
import { isBucketUnreachable, type MobileEnvironmentBucket } from '../multi-device-state'
import { useMobileTheme } from '../theme/context'
import { AnchoredMenu, MenuRow, MenuSeparator, useMenuAnchor } from '../ui/anchored-menu'
import { EnvironmentKindIcon } from '../ui/environment-kind-icon'
import { Text } from '../ui/text'

export function triggerFocusHaptic(): void {
  try {
    void Promise.resolve(Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium)).catch(() => {})
  } catch {
    return
  }
}

export interface FocusSwitchItem {
  id: string
  label: string
  current?: boolean
  disabled?: boolean
  onSelect: () => void
  icon?: ReactNode
}

export interface SidebarFocusBarProps {
  title: string
  titleIcon?: ReactNode
  siblings: FocusSwitchItem[]
  levels: FocusSwitchItem[]
  actions?: ReactNode
  menuLabel?: string
  onBack?: () => void
  backLabel?: string
  onAddProject?: () => void
  onOpenCurrent?: () => void
  /** Off where the row below draws the line itself. */
  divider?: boolean
}

export function SidebarFocusBar({
  title,
  titleIcon,
  siblings,
  levels,
  actions,
  menuLabel,
  onBack,
  backLabel,
  onAddProject,
  onOpenCurrent,
  divider = true,
}: SidebarFocusBarProps) {
  const { tokens: { colors, radius } } = useMobileTheme()
  const { t } = useMobileLocale()
  const { ref: levelsRef, ...levelsMenu } = useMenuAnchor()
  const { ref: siblingRef, ...siblingMenu } = useMenuAnchor()

  const canSwitch = siblings.length > 1 || Boolean(onAddProject)
  const currentIcon = titleIcon ?? siblings.find((item) => item.current)?.icon
  const ancestorLevels = levels.filter((level) => level.id !== 'root')
  const exitLevel = levels.find((level) => level.id === 'root')
  const hasLevels = ancestorLevels.length > 0 || Boolean(exitLevel)
  const BackIcon = onBack ? ChevronLeft : List

  return (
    <View
      testID="sidebar-focus-bar"
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        minHeight: 44,
        paddingHorizontal: 8,
        paddingVertical: 4,
        borderBottomWidth: divider ? 1 : 0,
        borderBottomColor: colors.border,
      }}
    >
      {hasLevels || onBack ? (
        <Pressable
          ref={levelsRef}
          testID="sidebar-focus-back"
          accessibilityRole="button"
          accessibilityLabel={onBack ? (backLabel ?? t('Back to parent')) : t('Focus levels')}
          accessibilityHint={hasLevels ? t('Focus levels') : undefined}
          hitSlop={6}
          onPress={() => {
            if (onBack) onBack()
            else if (hasLevels) levelsMenu.open()
          }}
          onLongPress={hasLevels ? () => {
            triggerFocusHaptic()
            levelsMenu.open()
          } : undefined}
          style={({ pressed }) => ({
            width: 34,
            height: 34,
            alignItems: 'center',
            justifyContent: 'center',
            borderRadius: radius.md,
            backgroundColor: pressed ? colors.muted : 'transparent',
          })}
        >
          <BackIcon size={18} color={colors.foreground} />
        </Pressable>
      ) : null}

      {canSwitch && !onOpenCurrent ? (
        <Pressable
          ref={siblingRef}
          testID="sidebar-focus-title"
          accessibilityRole="button"
          accessibilityLabel={menuLabel ? `${title}, ${menuLabel}` : title}
          onPress={siblingMenu.open}
          style={({ pressed }) => ({
            flex: 1,
            minWidth: 0,
            minHeight: 34,
            flexDirection: 'row',
            alignItems: 'center',
            gap: 6,
            paddingHorizontal: 6,
            borderRadius: radius.md,
            backgroundColor: pressed ? colors.muted : 'transparent',
          })}
        >
          {currentIcon ? <View style={{ flexShrink: 0 }}>{currentIcon}</View> : null}
          <Text numberOfLines={1} style={{ flexShrink: 1, color: colors.foreground, fontSize: 14, fontWeight: '600' }}>
            {title}
          </Text>
          <ChevronDown size={14} color={colors.mutedForeground} />
        </Pressable>
      ) : onOpenCurrent ? (
        <View style={{ flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 2 }}>
          <Pressable
            testID="sidebar-focus-title"
            accessibilityRole="button"
            accessibilityLabel={title}
            onPress={onOpenCurrent}
            style={({ pressed }) => ({
              flex: 1,
              minWidth: 0,
              minHeight: 34,
              flexDirection: 'row',
              alignItems: 'center',
              gap: 6,
              paddingHorizontal: 6,
              borderRadius: radius.md,
              backgroundColor: pressed ? colors.muted : 'transparent',
            })}
          >
            {currentIcon ? <View style={{ flexShrink: 0 }}>{currentIcon}</View> : null}
            <Text numberOfLines={1} style={{ flex: 1, color: colors.foreground, fontSize: 14, fontWeight: '600' }}>
              {title}
            </Text>
          </Pressable>
          {canSwitch ? (
            <Pressable
              ref={siblingRef}
              testID="sidebar-focus-switch"
              accessibilityRole="button"
              accessibilityLabel={menuLabel ?? t('Switch session')}
              hitSlop={6}
              onPress={siblingMenu.open}
              style={({ pressed }) => ({
                width: 28,
                height: 34,
                alignItems: 'center',
                justifyContent: 'center',
                borderRadius: radius.md,
                backgroundColor: pressed ? colors.muted : 'transparent',
              })}
            >
              <ChevronDown size={14} color={colors.mutedForeground} />
            </Pressable>
          ) : null}
        </View>
      ) : (
        <View
          testID="sidebar-focus-title"
          style={{
            flex: 1,
            minWidth: 0,
            minHeight: 34,
            flexDirection: 'row',
            alignItems: 'center',
            gap: 6,
            paddingHorizontal: 6,
          }}
        >
          {currentIcon ? <View style={{ flexShrink: 0 }}>{currentIcon}</View> : null}
          <Text numberOfLines={1} style={{ flex: 1, color: colors.foreground, fontSize: 14, fontWeight: '600' }}>
            {title}
          </Text>
        </View>
      )}

      {actions ? (
        <View testID="sidebar-focus-actions" style={{ flexDirection: 'row', alignItems: 'center', gap: 2, flexShrink: 0 }}>
          {actions}
        </View>
      ) : null}

      <AnchoredMenu
        anchor={levelsMenu.anchor}
        title={t('Focus levels')}
        onDismiss={levelsMenu.close}
        width={240}
      >
        {ancestorLevels.map((level, index) => (
          <MenuRow
            key={level.id}
            label={level.label}
            leading={level.icon}
            accessory={onBack && index === 0 ? <ArrowLeft size={14} color={colors.mutedForeground} /> : undefined}
            onPress={() => {
              levelsMenu.close()
              level.onSelect()
            }}
          />
        ))}
        {ancestorLevels.length > 0 && exitLevel ? <MenuSeparator /> : null}
        {exitLevel ? (
          <MenuRow
            key={exitLevel.id}
            label={exitLevel.label}
            leading={exitLevel.icon ?? <LogOut size={15} color={colors.mutedForeground} />}
            onPress={() => {
              levelsMenu.close()
              exitLevel.onSelect()
            }}
          />
        ) : null}
      </AnchoredMenu>

      <AnchoredMenu
        anchor={siblingMenu.anchor}
        title={menuLabel ?? t('Switch project')}
        onDismiss={siblingMenu.close}
        width={260}
      >
        {siblings.map((item) => (
          <MenuRow
            key={item.id}
            label={item.label}
            leading={item.icon}
            selected={item.current}
            disabled={item.disabled}
            onPress={() => {
              siblingMenu.close()
              if (!item.current) item.onSelect()
            }}
          />
        ))}
        {onAddProject ? (
          <>
            {siblings.length > 0 ? <MenuSeparator /> : null}
            <MenuRow
              label={t('Add project')}
              leading={<FolderPlus size={15} color={colors.mutedForeground} />}
              onPress={() => {
                siblingMenu.close()
                onAddProject()
              }}
            />
          </>
        ) : null}
      </AnchoredMenu>
    </View>
  )
}

export function FocusEnvironmentGroup({ bucket, onExpandedChange, children }: {
  bucket: MobileEnvironmentBucket
  /** Project focus re-sizes the other lists when a host folds. */
  onExpandedChange?: (expanded: boolean) => void
  children: ReactNode
}) {
  const [expanded, setExpanded] = useState(true)
  const toggle = () => {
    setExpanded(!expanded)
    onExpandedChange?.(!expanded)
  }
  return (
    <View testID={`focus-env-group-${bucket.environmentId}`} style={{ paddingBottom: 6 }}>
      <FocusEnvironmentHeading bucket={bucket} expanded={expanded} onToggle={toggle} />
      {expanded ? <View style={{ paddingLeft: 4 }}>{children}</View> : null}
    </View>
  )
}

/** A host's name over its rows in focus; pressing it folds them. `count` is shown while folded. */
export function FocusEnvironmentHeading({ bucket, expanded, count, onToggle }: {
  bucket: MobileEnvironmentBucket
  expanded: boolean
  count?: number
  onToggle: () => void
}) {
  const { tokens: { colors, radius } } = useMobileTheme()
  return (
    <Pressable
      testID={`focus-env-heading-${bucket.environmentId}`}
      accessibilityRole="button"
      accessibilityState={{ expanded }}
      accessibilityLabel={count != null && !expanded ? `${bucket.label}, ${count}` : bucket.label}
      onPress={onToggle}
      style={({ pressed }) => ({
        minHeight: 32,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        paddingHorizontal: 10,
        borderRadius: radius.md,
        backgroundColor: pressed ? colors.muted : 'transparent',
      })}
    >
      <EnvironmentKindIcon
        kind={bucket.kind}
        connection={bucket.connection}
        activePath={bucket.activePath}
        unreachable={isBucketUnreachable(bucket)}
        size={13}
      />
      <Text numberOfLines={1} style={{ flex: 1, color: colors.mutedForeground, fontSize: 12, fontWeight: '600' }}>
        {bucket.label}
      </Text>
      {count != null && !expanded ? (
        <Text style={{ color: colors.mutedForeground, fontSize: 11, fontVariant: ['tabular-nums'] }}>{count}</Text>
      ) : null}
      {expanded ? <ChevronDown size={13} color={colors.mutedForeground} /> : <ChevronRight size={13} color={colors.mutedForeground} />}
    </Pressable>
  )
}

export function FocusStatusNotice({
  kind,
  message,
  subtitle,
  onRetry,
  testID,
}: {
  kind: 'empty' | 'offline' | 'error'
  message?: string
  subtitle?: string
  onRetry?: () => void
  testID?: string
}) {
  const { tokens: { colors, radius } } = useMobileTheme()
  const { t } = useMobileLocale()
  if (kind === 'empty') {
    return (
      <Text testID={testID} style={{ color: colors.mutedForeground, fontSize: 13, padding: 12 }}>
        {message}
      </Text>
    )
  }
  if (kind === 'offline') {
    return (
      <View testID={testID} style={{ padding: 12, gap: 6 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <CloudOff size={14} color={colors.error} />
          <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: '500' }}>{t('Environment offline')}</Text>
        </View>
        {subtitle ? <Text style={{ color: colors.mutedForeground, fontSize: 12 }}>{subtitle}</Text> : null}
      </View>
    )
  }
  return (
    <View testID={testID} style={{ padding: 12, gap: 8 }}>
      <Text style={{ color: colors.error, fontSize: 13 }}>{message}</Text>
      {onRetry ? (
        <Pressable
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
  )
}
