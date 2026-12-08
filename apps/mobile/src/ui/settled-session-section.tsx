import { ActivityIndicator, View } from 'react-native'
import { Text } from './text'
import type { SessionListRow } from '../session-list-state'
import { useMobileTheme } from '../theme/context'
import { useMobileLocale } from '../i18n/context'
import { SessionRowContent } from './session-row-content'
import { SwipeSessionRow } from './swipe-session-row'
import { VirtualSessionList } from './virtual-session-list'
import { WorkspaceSectionHeading } from './workspace-section-heading'

type SettledRowsProps = {
  rows: SessionListRow[]
  busy?: boolean
  loadingMore?: boolean
  hasMore?: boolean
  onLoadMore?: () => void
  activeSessionId?: string | null
  surface?: 'panel' | 'page'
  onOpenSession: (session: SessionListRow) => void
  onSettleSession: (session: SessionListRow) => void
  onDeleteSession: (session: SessionListRow) => void
}

/**
 * Finished sessions under one expanded project. Absent when the project has
 * none, so the group does not ask for attention. Folded until opened; the
 * count is the project's total, not just the page already loaded.
 */
export function SettledSessionSection(props: SettledRowsProps & {
  total: number
  open: boolean
  onToggle: () => void
  error?: string
}) {
  const { tokens: { colors } } = useMobileTheme()
  if (!props.error && props.total <= 0 && props.rows.length === 0) return null
  return <View testID="settled-session-section" style={{ paddingTop: 2 }}>
    <SettledHeading total={props.total} open={props.open} onToggle={props.onToggle} />
    {props.error ? <Text style={{ color: colors.error, paddingHorizontal: 12, paddingBottom: 8, fontSize: 13 }}>{props.error}</Text> : null}
    {props.open ? <SettledRows {...props} /> : null}
  </View>
}

/** The Settled heading, shared with the other foldable sidebar groups. */
export function SettledHeading(props: { total: number; open: boolean; onToggle: () => void }) {
  const { t } = useMobileLocale()
  return <WorkspaceSectionHeading section="settled" title={t('Settled')} count={props.total} collapsed={!props.open} onToggle={props.onToggle} />
}

/** One checkout's settled rows: swipe to Unsettle or Delete, paged like the active list. */
export function SettledRows(props: SettledRowsProps) {
  const { tokens: { colors } } = useMobileTheme()
  return <>
    {props.rows.length > 0 ? <VirtualSessionList
      testID="settled-session-list"
      count={props.rows.length}
      getKey={(index) => props.rows[index]?.sessionId ?? index}
      hasMore={props.hasMore}
      loadingMore={props.loadingMore}
      onLoadMore={props.onLoadMore}
      renderItem={(index) => {
        const session = props.rows[index]
        if (!session) return null
        return <SwipeSessionRow
          sessionId={session.sessionId}
          title={session.title}
          settled
          onPress={() => props.onOpenSession(session)}
          onPin={() => {}}
          onSettle={() => props.onSettleSession(session)}
          onDelete={() => props.onDeleteSession(session)}
        >
          {({ revealed }) => <SessionRowContent
            item={{ session, child: false, hasChildren: false, collapsed: false }}
            surface={props.surface}
            revealed={revealed}
            selected={session.sessionId === props.activeSessionId}
          />}
        </SwipeSessionRow>
      }}
    /> : null}
    {props.busy && props.rows.length === 0 ? <ActivityIndicator style={{ padding: 12 }} color={colors.mutedForeground} /> : null}
  </>
}
