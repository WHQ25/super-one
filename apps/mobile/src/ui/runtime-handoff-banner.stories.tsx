import { View } from 'react-native'
import { MobileThemeProvider } from '../theme/context'
import { RuntimeHandoffBanner } from './runtime-handoff-banner'

/** Force Quit settles after a moment (or never, or fails) so the busy state is visible. */
function Preview({ width = 390, outcome = 'ok', sending = false }: { width?: number; outcome?: 'ok' | 'busy' | 'error'; sending?: boolean }) {
  const forceQuit = () => outcome === 'busy'
    ? new Promise<void>(() => {})
    : new Promise<void>((resolve, reject) => setTimeout(() => outcome === 'error' ? reject(new Error('offline')) : resolve(), 800))
  return <MobileThemeProvider>
    <View style={{ width, maxWidth: '100%' }}>
      <RuntimeHandoffBanner onStop={sending ? () => {} : undefined} onForceQuit={() => forceQuit().catch(() => {})} />
    </View>
  </MobileThemeProvider>
}

export default {
  title: 'Mobile/RuntimeHandoffBanner',
  component: RuntimeHandoffBanner,
  render: Preview,
}

export const Waiting = { args: {} }
export const Narrow = { args: { width: 320 } }
export const WhileSending = { args: { sending: true } }
export const WhileSendingNarrow = { args: { sending: true, width: 320 } }
export const ForceQuitPending = { args: { outcome: 'busy' } }
export const ForceQuitFails = { args: { outcome: 'error' } }
