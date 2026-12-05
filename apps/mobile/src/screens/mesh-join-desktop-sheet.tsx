import { useState } from 'react'
import { View } from 'react-native'
import { Monitor } from 'lucide-react-native'
import { PromptSheet } from '../prompts/PromptSheet'
import { PromptActions, PromptChoice, PromptInput } from '../prompts/PromptControls'
import { Text } from '../ui/text'
import { useMobileLocale } from '../i18n/context'
import { useMobileTheme } from '../theme/context'

export interface MeshJoinDesktopChoice {
  key: string
  name: string
}

export interface MeshJoinDesktopSheetProps {
  /** Desktops of this phone's mesh it may move; null hides the sheet. */
  desktops: MeshJoinDesktopChoice[] | null
  busy?: boolean
  error?: string
  onSubmit(desktopKey: string, code: string): void
  onDismiss(): void
}

/**
 * An admin phone scanned another mesh's Add Desktop QR: pick the desktop of
 * this phone's mesh that joins it, and enter the code shown beside the QR.
 * Contract: docs/proposals/device-mesh.md §5.2.
 */
export function MeshJoinDesktopSheet(props: MeshJoinDesktopSheetProps) {
  const { t } = useMobileLocale()
  const { tokens: { colors, spacing } } = useMobileTheme()
  const [picked, setPicked] = useState<string | null>(null)
  const [code, setCode] = useState('')
  if (!props.desktops) return null
  const selected = picked ?? (props.desktops.length === 1 ? props.desktops[0]!.key : null)
  return <PromptSheet title="Join a Desktop to Another Mesh" icon={Monitor} onDismiss={props.onDismiss}
    footer={<PromptActions tone="submit" approveLabel={props.busy ? 'Sending…' : 'Join'} rejectLabel="Cancel"
      disabled={props.busy || !selected || !/^\d{6}$/.test(code)} onApprove={() => selected && props.onSubmit(selected, code)} onReject={props.onDismiss} />}>
    <View style={{ gap: spacing.md }}>
      <Text style={{ color: colors.mutedForeground, fontSize: 13, lineHeight: 20 }}>{t('The desktop you pick joins that mesh by itself. This phone stays in its mesh.')}</Text>
      {props.desktops.length === 0
        ? <Text style={{ color: colors.foreground, fontSize: 14 }}>{t('No other desktop in this mesh.')}</Text>
        : props.desktops.map((desktop) => <PromptChoice key={desktop.key} label={desktop.name} selected={selected === desktop.key} onPress={() => setPicked(desktop.key)} />)}
      <PromptInput testID="mesh-join-desktop-code" accessibilityLabel="Confirmation Code" placeholder="Six-digit code" keyboardType="number-pad" maxLength={6}
        value={code} editable={!props.busy} onChangeText={(value) => setCode(value.replace(/\D/g, '').slice(0, 6))} />
      {props.error ? <Text accessibilityRole="alert" style={{ color: colors.destructive, fontSize: 13, lineHeight: 20 }}>{t(props.error)}</Text> : null}
    </View>
  </PromptSheet>
}
