import { useEffect, useRef, useState } from 'react'
import { Pressable, View } from 'react-native'
import { DeletingSessionsContext } from '../navigation/use-session-activity'
import type { SessionListItem } from '../session-list-state'
import { useMobileTheme } from '../theme/context'
import { SessionRowContent } from '../ui/session-row-content'
import { SwipeSessionRow } from '../ui/swipe-session-row'
import { Text } from '../ui/text'

const HOST_DELAY_MS = 1_200
const TITLES = ['Fix relay reconnect loop', 'Delete this remote session', 'Review PR 412 settle flow']

function GalleryButton({ label, onPress }: { label: string; onPress: () => void }) {
  const { tokens: { colors, radius } } = useMobileTheme()
  return <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress}
    style={{ padding: 10, borderWidth: 1, borderColor: colors.border, borderRadius: radius.md }}>
    <Text style={{ color: colors.foreground, fontSize: 13 }}>{label}</Text>
  </Pressable>
}

function item(title: string): SessionListItem {
  return { session: { sessionId: title, title, provider: 'codex' }, child: false, hasChildren: false, collapsed: false }
}

/**
 * Real swipe rows under the same context the app provides. The buttons stand in
 * for the host: a success drops the row the way the next list update does, a
 * failure clears the mark the way the app does.
 */
export function SessionDeletingGallery({ width = 280 }: { width?: number }) {
  const { tokens: { colors } } = useMobileTheme()
  const [titles, setTitles] = useState(TITLES)
  const [deleting, setDeleting] = useState<ReadonlySet<string>>(() => new Set(['Pinned session being deleted', 'Selected session being deleted']))
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current) }, [])
  const target = TITLES[1]!
  const run = (fail: boolean) => {
    setDeleting((current) => new Set(current).add(target))
    timer.current = setTimeout(() => {
      if (fail) setDeleting((current) => { const next = new Set(current); next.delete(target); return next })
      else setTitles((current) => current.filter((title) => title !== target))
    }, HOST_DELAY_MS)
  }
  return <DeletingSessionsContext.Provider value={deleting}>
    <View style={{ width, maxWidth: '100%', gap: 8 }}>
      <Text accessibilityRole="header" style={{ color: colors.foreground }}>Deleting sessions</Text>
      <SessionRowContent branded subtitle="super-one" item={item('Pinned session being deleted')} />
      <SessionRowContent selected item={item('Selected session being deleted')} />
      {titles.map((title) => <SwipeSessionRow key={title} sessionId={title} title={title}
        onPress={() => {}} onPin={() => {}} onSettle={() => {}} onDelete={() => {}}>
        {({ revealed }) => <SessionRowContent item={item(title)} revealed={revealed} />}
      </SwipeSessionRow>)}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        <GalleryButton label="Delete (succeeds)" onPress={() => run(false)} />
        <GalleryButton label="Delete (fails)" onPress={() => run(true)} />
        <GalleryButton label="Reset" onPress={() => { setTitles(TITLES); setDeleting((current) => { const next = new Set(current); next.delete(target); return next }) }} />
      </View>
    </View>
  </DeletingSessionsContext.Provider>
}
