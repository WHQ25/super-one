import { Square } from 'lucide-react-native'
import { StyleSheet, View } from 'react-native'
import Svg, { Circle } from 'react-native-svg'
import { IconButton } from './icon-button'
import { Spinning } from './spinning-icon'
import { useMobileTheme } from '../theme/context'
import { useMobileLocale } from '../i18n/context'

const RING = 26
const RING_RADIUS = RING / 2 - 1
// Sixteen dashes, as the desktop stop button draws while its stop is in flight.
const DASH = (2 * Math.PI * RING_RADIUS) / 16

/**
 * The composer's Stop. Once tapped it stays in place as a filled square inside a
 * turning dashed ring until the host reports the turn ended, so a stop that takes
 * a while is visibly under way rather than looking ignored.
 */
export function StopButton(props: { stopping: boolean; tablet: boolean; onStop: () => void }) {
  const { tokens: { colors } } = useMobileTheme()
  const { t } = useMobileLocale()
  if (!props.stopping) {
    return <IconButton icon={Square} label="Stop" tone="danger" chrome={props.tablet ? 'circle' : 'plain'}
      iconSize={props.tablet ? 13 : 22} onPress={props.onStop} />
  }
  return (
    <View testID="composer-stopping" accessible accessibilityRole="button" accessibilityLabel={t('Stopping…')}
      accessibilityState={{ disabled: true, busy: true }}
      style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}>
      <Spinning durationMs={850} style={[StyleSheet.absoluteFill, { alignItems: 'center', justifyContent: 'center' }]}>
        <Svg width={RING} height={RING}>
          <Circle cx={RING / 2} cy={RING / 2} r={RING_RADIUS} fill="none" stroke={colors.error} strokeWidth={1.5}
            strokeLinecap="round" strokeDasharray={`${DASH} ${DASH}`} />
        </Svg>
      </Spinning>
      <Square size={13} strokeWidth={2} color={colors.error} fill={colors.error} />
    </View>
  )
}
