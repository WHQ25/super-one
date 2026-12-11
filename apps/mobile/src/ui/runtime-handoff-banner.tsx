import { useState } from 'react'
import { ActivityIndicator, Pressable, View } from 'react-native'
import { useMobileLocale } from '../i18n/context'
import { useMobileTheme } from '../theme/context'
import { Text } from './text'

/**
 * Replaces the composer while the session waits for its previous runtime
 * process to exit (`runtime_handoff`), matching desktop. The wait ends on its
 * own; Stop gives up a waiting send and Force Quit ends that process now.
 */
export function RuntimeHandoffBanner({ onStop, onForceQuit }: { onStop?: () => void; onForceQuit: () => Promise<unknown> }) {
  const { t } = useMobileLocale()
  const { tokens: { colors } } = useMobileTheme()
  const [busy, setBusy] = useState(false)
  return <View testID="runtime-handoff-banner" accessibilityRole="alert"
    style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'center', columnGap: 8, rowGap: 4,
      paddingHorizontal: 16, paddingVertical: 12, backgroundColor: colors.background }}>
    <ActivityIndicator size="small" color={colors.mutedForeground} />
    <Text style={{ flexShrink: 1, color: colors.mutedForeground, fontSize: 11, textAlign: 'center' }}>
      {t('The previous agent process is still writing to this session. It continues once that process exits.')}
    </Text>
    {onStop ? <Pressable testID="runtime-handoff-stop" accessibilityRole="button" onPress={onStop}>
      <Text style={{ color: colors.foreground, fontSize: 11, textDecorationLine: 'underline' }}>{t('Stop')}</Text>
    </Pressable> : null}
    <Pressable testID="runtime-handoff-force-quit" accessibilityRole="button" disabled={busy}
      accessibilityHint={t('Ends that process now. Anything it has not written yet is lost.')}
      onPress={() => {
        setBusy(true)
        void onForceQuit().finally(() => setBusy(false))
      }}>
      <Text style={{ color: colors.foreground, fontSize: 11, textDecorationLine: 'underline', opacity: busy ? 0.5 : 1 }}>
        {t('Force Quit')}
      </Text>
    </Pressable>
  </View>
}
