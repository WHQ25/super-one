import { useMemo } from 'react'
import { ChevronRight, Laptop, Orbit, PencilLine, Trash2, type LucideIcon } from 'lucide-react-native'
import { StyleSheet, View } from 'react-native'
import type { SavedPairing } from '@superone/relay-client'
import { Text } from './text'
import { SwipeRow } from './swipe-row'
import { ConnectionStatusIndicator } from './connection-status'
import { SettingsCard, settingsRowStyle } from './settings-section'
import { useMobileTheme } from '../theme/context'
import { useMobileLocale } from '../i18n/context'
import type { DeviceStatus, ReconnectInfo } from '../device-status'

export function deviceLabel(pairing: SavedPairing): string {
  return pairing.name || pairing.hostName || pairing.relayUrl
}

function ConnectionCardRow(props: {
  label: string
  icon: LucideIcon
  status: DeviceStatus
  reconnect?: ReconnectInfo | null
  disabled?: boolean
  forgetTitle: string
  forgetMessage: string
  onPress: () => void
  onRename: () => void
  onForget: () => void
}) {
  const styles = useStyles()
  const { tokens } = useMobileTheme()
  const Icon = props.icon
  return (
    <SwipeRow
      subject={props.label}
      onPress={() => { if (!props.disabled) props.onPress() }}
      actions={[
        { key: 'rename', label: 'Rename', icon: PencilLine, onPress: props.onRename },
        {
          key: 'forget',
          label: 'Forget',
          icon: Trash2,
          tone: 'destructive',
          onPress: props.onForget,
          confirm: {
            title: props.forgetTitle,
            message: props.forgetMessage,
            confirmLabel: 'Remove',
          },
        },
      ]}
    >
      {({ revealed }) => (
      <SettingsCard style={[styles.card, revealed && styles.abutting, props.disabled && styles.disabled]}>
        <View style={styles.iconBox}>
          <Icon color={tokens.colors.mutedForeground} size={18} />
        </View>
        <View style={styles.text}>
          <Text numberOfLines={1} style={styles.title}>{props.label}</Text>
          <ConnectionStatusIndicator status={props.status} reconnect={props.reconnect} />
        </View>
        <ChevronRight color={tokens.colors.mutedForeground} size={16} />
      </SettingsCard>
      )}
    </SwipeRow>
  )
}

export function DeviceRow(props: {
  pairing: SavedPairing
  status: DeviceStatus
  reconnect?: ReconnectInfo | null
  disabled?: boolean
  onPress: () => void
  onRename: () => void
  onForget: () => void
}) {
  const { locale } = useMobileLocale()
  const label = deviceLabel(props.pairing)
  return (
    <ConnectionCardRow
      label={label}
      icon={Laptop}
      status={props.status}
      reconnect={props.reconnect}
      disabled={props.disabled}
      forgetTitle="Forget device?"
      forgetMessage={locale === 'zh' ? `要从已配对设备中移除“${label}”吗？` : `Remove “${label}” from your paired devices?`}
      onPress={props.onPress}
      onRename={props.onRename}
      onForget={props.onForget}
    />
  )
}

export function MeshRow(props: {
  label: string
  status: DeviceStatus
  reconnect?: ReconnectInfo | null
  disabled?: boolean
  onPress: () => void
  onRename: () => void
  onForget: () => void
}) {
  const { locale } = useMobileLocale()
  return (
    <ConnectionCardRow
      label={props.label}
      icon={Orbit}
      status={props.status}
      reconnect={props.reconnect}
      disabled={props.disabled}
      forgetTitle="Forget mesh?"
      forgetMessage={locale === 'zh' ? `要从我的 Mesh 中移除“${props.label}”吗？` : `Remove “${props.label}” from your meshes?`}
      onPress={props.onPress}
      onRename={props.onRename}
      onForget={props.onForget}
    />
  )
}

function useStyles() {
  const { tokens } = useMobileTheme()
  return useMemo(() => StyleSheet.create({
    card: {
      ...settingsRowStyle,
      alignItems: 'center',
      borderRadius: tokens.radius.lg,
      flexDirection: 'row',
      gap: tokens.spacing.md,
    },
    abutting: { borderBottomLeftRadius: 0, borderTopLeftRadius: 0 },
    disabled: { opacity: 0.5 },
    iconBox: {
      alignItems: 'center',
      backgroundColor: tokens.colors.muted,
      borderRadius: tokens.radius.sm,
      height: 32,
      justifyContent: 'center',
      width: 32,
    },
    text: { flex: 1, gap: 3, minWidth: 0 },
    title: { color: tokens.colors.foreground, fontSize: 14, fontWeight: '500' },
  }), [tokens])
}
