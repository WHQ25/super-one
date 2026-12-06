import { ChevronDown, Folder } from 'lucide-react-native'
import { Pressable, View } from 'react-native'
import type { MobileEnvironmentConnection, MobileEnvironmentKind } from '../multi-device-state'
import { useMobileTheme } from '../theme/context'
import { EnvironmentKindIcon } from './environment-kind-icon'
import { Text } from './text'

const MAX_WIDTH = 320

export function ProjectSelect(props: {
  name?: string
  onOpen: () => void
  disabled?: boolean
  environmentLabel?: string
  environmentKind?: MobileEnvironmentKind
  environmentConnection?: MobileEnvironmentConnection
  environmentActivePath?: string | null
  environmentUnreachable?: boolean
  showEnvironmentBadge?: boolean
}) {
  const { tokens: { colors, radius } } = useMobileTheme()
  const showDevice = Boolean(props.showEnvironmentBadge && props.environmentLabel)
  const accessibilityLabel = showDevice
    ? `Project: ${props.name ?? 'none'}, ${props.environmentLabel}`
    : `Project: ${props.name ?? 'none'}`

  return (
    <View style={{ maxWidth: MAX_WIDTH }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        accessibilityState={{ disabled: props.disabled }}
        disabled={props.disabled}
        onPress={props.onOpen}
        hitSlop={{ top: 4, bottom: 4 }}
        style={({ pressed }) => ({
          flexDirection: 'row',
          alignItems: 'center',
          gap: 8,
          minHeight: 36,
          maxWidth: '100%',
          paddingHorizontal: 14,
          borderWidth: 1,
          borderColor: colors.border,
          borderRadius: radius.md,
          opacity: props.disabled ? 0.45 : 1,
          backgroundColor: pressed ? colors.muted : 'transparent',
        })}
      >
        <Folder size={18} color={colors.mutedForeground} />
        <Text
          numberOfLines={1}
          ellipsizeMode="tail"
          style={{
            flexShrink: 1,
            minWidth: 0,
            fontSize: 14,
            fontWeight: '500',
            color: colors.foreground,
          }}
        >
          {props.name ?? 'No project'}
        </Text>
        {showDevice ? (
          <View
            testID="project-select-device-badge"
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: 4,
              maxWidth: 120,
              paddingHorizontal: 6,
              paddingVertical: 2,
              borderRadius: radius.pill,
              backgroundColor: colors.muted,
              flexShrink: 1,
            }}
          >
            <EnvironmentKindIcon
              kind={props.environmentKind ?? 'local'}
              connection={props.environmentConnection}
              activePath={props.environmentActivePath}
              unreachable={props.environmentUnreachable}
              size={11}
              color={colors.mutedForeground}
              showUpgradeBadge={false}
            />
            <Text
              numberOfLines={1}
              ellipsizeMode="tail"
              style={{ fontSize: 11, color: colors.mutedForeground, flexShrink: 1 }}
            >
              {props.environmentLabel}
            </Text>
          </View>
        ) : null}
        <ChevronDown size={18} color={colors.mutedForeground} />
      </Pressable>
    </View>
  )
}
