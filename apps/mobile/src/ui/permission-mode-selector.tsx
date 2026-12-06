import { Fragment } from 'react'
import { AlertTriangle, Bot, Eye, FastForward, ListTodo, Lock, MessageCircle, PenLine, Shield, ShieldCheck, ShieldOff, Unlock, Zap, type LucideIcon } from 'lucide-react-native'
import { Pressable, View } from 'react-native'
import { Text } from './text'
import type { HarnessId } from '@superone/shared/agent-types'
import { useMobileTheme } from '../theme/context'
import { AnchoredMenu, MenuSeparator, useMenuAnchor } from './anchored-menu'
import { orderedPermissionModes, permissionPresentation } from './permission-mode-data'
import { CHIP_HEIGHT, CHIP_HIT_SLOP, chipTriggerBackground } from './chip-metrics'
import { useMobileLocale } from '../i18n/context'

export { permissionModeLabel } from './permission-mode-data'
const icons: Record<string, LucideIcon> = { AlertTriangle, Bot, Eye, FastForward, ListTodo, Lock, MessageCircle, PenLine, Shield, ShieldCheck, ShieldOff, Unlock, Zap }

export function PermissionModeSelector({ harness, modes, value, onChange, disabled = false }: {
  harness: HarnessId; modes: string[]; value: string; onChange: (mode: string) => void; disabled?: boolean
}) {
  const { ref: menuRef, ...menu } = useMenuAnchor()
  const { tokens } = useMobileTheme()
  const { t } = useMobileLocale()
  const { colors } = tokens
  const tone = (entry: ReturnType<typeof permissionPresentation>) => {
    const value = entry[tokens.scheme]
    return value.startsWith('$') ? colors[value.slice(1) as keyof typeof colors] ?? colors.foreground : value
  }
  const selected = permissionPresentation(harness, value)
  const TriggerIcon = icons[selected.triggerIcon] ?? Shield
  const available = orderedPermissionModes(harness, modes)
  if (modes.length === 0) return null
  return <>
    <Pressable ref={menuRef} disabled={disabled || !modes.length} accessibilityRole="button" accessibilityLabel={`${t('Permission mode')}: ${t(selected.label)}`}
      accessibilityState={{ disabled: disabled || !modes.length, expanded: !!menu.anchor }} onPress={menu.open}
      hitSlop={CHIP_HIT_SLOP}
      style={({ pressed }) => ({ minHeight: CHIP_HEIGHT, paddingHorizontal: 8, flexDirection: 'row', alignItems: 'center', gap: 4,
        borderRadius: 8, opacity: disabled ? 0.45 : 1,
        backgroundColor: chipTriggerBackground({ pressed, open: !!menu.anchor }, colors.muted) })}>
      <TriggerIcon color={tone(selected)} size={14} />
      <Text style={{ color: tone(selected), fontSize: 12 }}>{t(selected.label)}</Text>
    </Pressable>
    <AnchoredMenu anchor={menu.anchor} title="Permission mode" onDismiss={menu.close} width={300}>
      {available.map((mode) => {
        const entry = permissionPresentation(harness, mode)
        const Icon = icons[entry.icon] ?? Shield
        const color = tone(entry)
        const active = mode === value
        return <Fragment key={mode}>
          {mode === 'dontAsk' ? <MenuSeparator /> : null}
          <Pressable accessibilityRole="radio" accessibilityState={{ checked: active }} onPress={() => { onChange(mode); menu.close() }}
            style={({ pressed }) => ({ minHeight: 44, padding: 8, gap: 4, borderRadius: 6, backgroundColor: active || pressed ? `${color}20` : 'transparent' })}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <Icon color={color} size={14} />
              <Text style={{ color, fontSize: 13, fontWeight: '500' }}>{t(entry.label)}</Text>
            </View>
            <Text style={{ color: colors.mutedForeground, fontSize: 12, lineHeight: 18 }}>{t(entry.description)}</Text>
          </Pressable>
        </Fragment>
      })}
    </AnchoredMenu>
  </>
}
