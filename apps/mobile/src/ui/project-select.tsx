import { ChevronDown, Folder } from 'lucide-react-native'
import { Pressable, View } from 'react-native'
import { useMobileTheme } from '../theme/context'
import { Text } from './text'

const MAX_WIDTH = 320

export function ProjectSelect(props: {
  name?: string
  onOpen: () => void
  disabled?: boolean
}) {
  const { tokens: { colors, radius } } = useMobileTheme()
  const accessibilityLabel = `Project: ${props.name ?? 'none'}`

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
        <ChevronDown size={18} color={colors.mutedForeground} />
      </Pressable>
    </View>
  )
}
