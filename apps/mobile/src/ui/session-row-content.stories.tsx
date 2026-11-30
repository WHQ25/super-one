import { View } from 'react-native'
import { MobileThemeProvider } from '../theme/context'
import { Text } from './text'
import { SessionRowContent } from './session-row-content'
import { SessionScheduledSendGallery } from '../preview/SessionScheduledSendGallery'
import { SendingSessionContext } from '../navigation/use-session-activity'

const idle = {
  session: { sessionId: 'one', title: 'Review the composer loading state', isPinned: true, provider: 'codex' as const },
  child: false, hasChildren: false, collapsed: false,
}
const ended = { ...idle, session: { ...idle.session, sessionId: 'two', title: 'Ended Claude session', provider: 'claude' as const, status: 'ended' } }

function Preview() {
  return <MobileThemeProvider>
    <View style={{ width: 300, padding: 12, gap: 16 }}>
      <View style={{ gap: 4 }}>
        <Text style={{ fontSize: 12, opacity: 0.6 }}>Pinned section</Text>
        <SessionRowContent branded item={idle} subtitle="super-one" />
      </View>
      <View style={{ gap: 4 }}>
        <Text style={{ fontSize: 12, opacity: 0.6 }}>Project list · same session</Text>
        <SessionRowContent item={idle} />
      </View>
      <View style={{ gap: 4 }}>
        <Text style={{ fontSize: 12, opacity: 0.6 }}>Pinned · ended (dimmed icon, uniform color)</Text>
        <SessionRowContent branded item={ended} subtitle="super-one" />
      </View>
    </View>
  </MobileThemeProvider>
}

export default {
  title: 'Mobile/SessionRow',
  component: SessionRowContent,
  render: Preview,
}

export const PinnedSectionVsProjectList = {}

export const ScheduledSends = {
  render: () => <MobileThemeProvider><SessionScheduledSendGallery /></MobileThemeProvider>,
}

/** The open session's sent turn before the host starts it; the other row keeps its glyph. */
export const Sending = {
  render: () => <MobileThemeProvider>
    <SendingSessionContext.Provider value="one">
      <View style={{ width: 300, padding: 12, gap: 4 }}>
        <SessionRowContent item={idle} />
        <SessionRowContent branded item={idle} subtitle="super-one" />
        <SessionRowContent item={ended} />
      </View>
    </SendingSessionContext.Provider>
  </MobileThemeProvider>,
}

export const ScheduledSendsNarrow = {
  render: () => <MobileThemeProvider><SessionScheduledSendGallery width={240} /></MobileThemeProvider>,
}

const antigravity = {
  ...idle,
  session: { ...idle.session, sessionId: 'agy', title: 'Antigravity session', provider: 'acp-antigravity' as const, acpAgentId: 'antigravity' },
}

/** The mark is a Chromium raster of the desktop color logo, including unread and automation chrome. */
export const Antigravity = {
  render: () => <MobileThemeProvider>
    <View style={{ width: 300, padding: 12, gap: 4 }}>
      <SessionRowContent branded item={antigravity} subtitle="super-one" />
      <SessionRowContent branded item={{ ...antigravity, session: { ...antigravity.session, status: 'streaming' } }} />
      <SessionRowContent branded item={{ ...antigravity, session: { ...antigravity.session, isUnseen: true } }} />
      <SessionRowContent branded item={{ ...antigravity, session: { ...antigravity.session, isAutomation: true } }} />
    </View>
  </MobileThemeProvider>,
}

const automation = { ...idle, session: { ...idle.session, sessionId: 'auto', title: 'Nightly dependency audit', isPinned: false, isAutomation: true } }

/** Desktop precedence: running and unseen outrank the automation mark, which outranks the idle glyph. */
export const AutomationIcon = {
  render: () => <MobileThemeProvider>
    <View style={{ width: 300, padding: 12, gap: 4 }}>
      <SessionRowContent item={automation} />
      <SessionRowContent item={{ ...automation, session: { ...automation.session, isUnseen: true } }} />
      <SessionRowContent item={{ ...automation, session: { ...automation.session, status: 'streaming' } }} />
      <SessionRowContent item={{ ...automation, session: { ...automation.session, isAutomation: false } }} />
    </View>
  </MobileThemeProvider>,
}
