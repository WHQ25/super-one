import { sessionActivityIconStatus } from '../session-activity-state'
import { useSessionActivity, useSessionDeleting, useSessionSending } from '../navigation/use-session-activity'
import { useMobileLocale } from '../i18n/context'
import { Bot, ChevronDown, ChevronRight, Clock, CornerDownRight, Forward, MessageSquare, Trash2 } from 'lucide-react-native'
import { ActivityIndicator, Pressable, View } from 'react-native'
import { Text } from './text'
import type { SessionListItem } from '../session-list-state'
import { useMobileTheme } from '../theme/context'
import { AnimatedSessionTitle } from './animated-session-title'
import { HarnessIcon, sessionIconState } from './harness-icon'
import { formatScheduledSendTime } from '../scheduled-send-time'
import { Pulse } from './pulse'

/**
 * One session row: icon, title, and — on a collaboration parent — the expand
 * toggle. Deliberately single-line and free of model/branch/tag detail, matching
 * the desktop sidebar.
 *
 * Icon chrome matches desktop too: the cross-project Pinned section (`branded`)
 * shows the larger harness mark (`PinnedSessionRow`). The project list
 * uses a message glyph when idle — even if the same session is pinned above —
 * and only swaps to the harness mark for running / background / unseen /
 * automation. An armed scheduled send replaces the leading glyph with a clock,
 * and a turn this phone sent shows a spinner until the host starts it. A delete
 * this phone asked for outranks both: a breathing red trash and a dimmed title,
 * so it cannot be mistaken for the send spinner.
 *
 * A child carries no extra padding either: like the desktop sidebar, the corner
 * arrow is the whole nesting cue, and it already shifts the row by its own width.
 */
export function SessionRowContent({ item, selected, revealed, subtitle, surface = 'panel', branded, onToggleChildren }: {
  item: SessionListItem
  selected?: boolean
  /**
   * Which neutral the list sits on. A swiped row slides across its actions, so
   * it has to be opaque; it swaps to the *other* neutral while it does, which is
   * also what marks it as the row being handled.
   */
  surface?: 'panel' | 'page'
  /**
   * Swipe actions are showing.
   */
  revealed?: boolean
  /** Second line for cross-project lists (pinned, search): which project it is in. */
  subtitle?: string
  /**
   * Cross-project Pinned section: larger harness brand, like desktop
   * `PinnedSessionRow`. Project lists omit this and follow session-list rules.
   */
  branded?: boolean
  onToggleChildren?: () => void
}) {
  const { tokens: { colors, radius } } = useMobileTheme()
  const activity = useSessionActivity(item.session.sessionId)
  const { locale, t } = useMobileLocale()
  const session = { ...item.session, ...activity }
  const iconStatus = sessionActivityIconStatus(session)
  const sending = useSessionSending(item.session.sessionId) && sessionIconState(iconStatus) !== 'running'
  const deleting = useSessionDeleting(item.session.sessionId)
  const iconSize = branded ? 22 : 18
  const pendingReason = activity?.pendingReason?.[locale]
  const Chevron = item.collapsed ? ChevronRight : ChevronDown
  const onPanel = surface === 'panel'
  const ink = colors.foreground
  const dim = colors.mutedForeground
  const fill = revealed
    ? onPanel ? colors.background : colors.surface
    : selected ? colors.muted : onPanel ? colors.surface : colors.background
  return <View style={{ backgroundColor: fill, borderRadius: radius.md }}><View style={{
    flexDirection: 'row', alignItems: 'center', gap: 10,
    // A cross-project row carries a second line and sets its own height; a
    // single-line row is sized to the text plus a touchable margin, not to the
    // 44pt a standalone control would need.
    minHeight: subtitle ? 44 : 38,
    backgroundColor: fill,
    borderRadius: radius.md, paddingVertical: 6, paddingHorizontal: 12,
  }}>
    {item.child ? <CornerDownRight size={13} color={dim} /> : null}
    {deleting ? <View
      accessible accessibilityRole="progressbar" accessibilityLabel={t('Deleting')}
      testID="session-deleting"
      style={{ width: iconSize, height: iconSize, flexShrink: 0, alignItems: 'center', justifyContent: 'center' }}
    >
      <Pulse active><Trash2 size={iconSize - 2} color={colors.destructive} /></Pulse>
    </View> : session.scheduledSendAt != null ? <View
      accessible accessibilityRole="image"
      accessibilityLabel={`${t('Scheduled send')}: ${formatScheduledSendTime(session.scheduledSendAt, locale)}`}
      testID="session-scheduled-send"
      style={{ width: iconSize, height: iconSize, flexShrink: 0 }}
    >
      <Clock size={iconSize} color={colors.warning} />
    </View> : sending ? <View
      accessible accessibilityRole="progressbar" accessibilityLabel={t('Sending')}
      testID="session-sending"
      style={{ width: iconSize, height: iconSize, flexShrink: 0, alignItems: 'center', justifyContent: 'center' }}
    >
      <ActivityIndicator size="small" color={dim} />
    </View> : branded || sessionIconState(iconStatus) !== 'default'
      ? <HarnessIcon provider={session.provider ?? 'claude'} acpAgentId={session.acpAgentId} status={iconStatus} size={iconSize} />
      : <View testID="session-list-icon" accessible={false} style={{ width: 18, height: 18 }}>
          <MessageSquare size={18} color={dim} />
        </View>}
    <View style={{ flex: 1, minWidth: 0, opacity: deleting ? 0.5 : 1 }}>
      <AnimatedSessionTitle key={session.sessionId} title={session.title || 'Untitled'} style={{ color: ink, fontSize: 15, fontWeight: selected ? '500' : '400' }} />
      {subtitle ? <Text numberOfLines={1} style={{ color: dim, fontSize: 12, marginTop: 2 }}>{subtitle}</Text> : null}
    </View>
    {/* No pin glyph: the drawer carries a Pinned section of its own, so a badge
        on the row would state twice what the section above already says. */}
    {session.continuedFrom ? <View
      testID="session-handoff-badge"
      accessible accessibilityRole="image"
      accessibilityLabel={t('Handed off')}
      style={{
        flexShrink: 0, alignItems: 'center', justifyContent: 'center',
        borderRadius: radius.sm, borderWidth: 1,
        borderColor: `${colors.primary}40`,
        backgroundColor: `${colors.primary}1a`,
        paddingHorizontal: 5, paddingVertical: 2,
      }}
    >
      <Forward size={10} color={colors.primary} />
    </View> : null}
    {item.hasChildren && onToggleChildren ? <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${item.collapsed ? 'Show' : 'Hide'} sessions started by ${session.title || 'Untitled'}`}
      accessibilityState={{ expanded: !item.collapsed }}
      hitSlop={10}
      onPress={onToggleChildren}
      style={({ pressed }) => ({ padding: 4, opacity: pressed ? 0.6 : 1 })}
    >
      <Chevron size={15} color={dim} />
    </Pressable> : null}
  </View>
    {pendingReason ? <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4,
      marginLeft: item.child ? 35 : 12, marginRight: 4, marginTop: 2, marginBottom: 4,
      paddingHorizontal: 8, paddingVertical: 4, borderRadius: radius.sm,
      backgroundColor: `${colors.success}26`,
    }}>
      <Bot size={12} color={colors.success} />
      <Text numberOfLines={1} style={{ flex: 1, fontSize: 11, color: colors.success }}>{pendingReason}</Text>
    </View> : null}
  </View>
}
