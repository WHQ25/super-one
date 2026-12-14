import { useContext, useEffect, useRef, useState } from 'react'
import { Pressable, View } from 'react-native'
import { ChevronRight, Folder, LoaderCircle, Search, SquarePen } from 'lucide-react-native'
import Animated, { Easing, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated'
import type { RelayClient } from '@superone/relay-client'
import { useMobileLocale } from '../i18n/context'
import type { Project } from '../project-types'
import { projectHasAttention } from '../session-activity-state'
import { listActivityPaths, type SessionListItem, type SessionListRow } from '../session-list-state'
import { useMobileTheme } from '../theme/context'
import { SessionListBody, SwipeSessionRow, type SessionListActions } from '../ui'
import { sessionListSlots } from '../ui/session-list-body'
import { SessionRowContent } from '../ui/session-row-content'
import { SESSION_UNFOLD } from '../ui/session-unfold'
import { sessionListLayout, sessionRowEntering, sessionRowExiting } from '../ui/session-unfold-motion'
import { SettledSessionSection } from '../ui/settled-session-section'
import { SpinningIcon } from '../ui/spinning-icon'
import { HeaderSwipeRow, type SwipeAction } from '../ui/swipe-row'
import { Text } from '../ui/text'
import { useIconMotion } from '../ui/use-icon-motion'
import { SESSION_CHILD_LIST_MAX_HEIGHT, VirtualSessionList } from '../ui/virtual-session-list'
import { resolveWorkspaceCacheKey, type WorkspaceListCache } from '../workspace-list-cache'
import { triggerFocusHaptic } from './sidebar-focus-bar'
import { useProjectSessions, type ProjectSessions } from './use-project-sessions'
import { SessionActivityContext } from './use-session-activity'
import { settledRowActions, useSettledFold, useSettledSessions } from './use-settled-sessions'

export type WorkspaceProjectRowProps = SessionListActions & {
  client: RelayClient | null
  project: Project
  cache: WorkspaceListCache
  expanded: boolean
  onToggle: () => void
  seed?: SessionListRow[]
  activeSessionId: string | null
  visible: boolean
  listRevision: number
  environmentId?: string
  cacheKey?: string
  onFocusProject?: (project: Project) => void
  onFocusSession?: (session: SessionListRow) => void
  /** Swipe actions on the project heading. */
  onNewSession?: () => void
  onSearch?: () => void
  hideHeader?: boolean
  hideSettled?: boolean
  /** Project focus: the room this checkout's list gets. Defaults to the shared cap. */
  listMaxHeight?: number
  /** Project focus: the full height the list would take, notices included. */
  onListContentHeight?: (height: number) => void
}

export function WorkspaceProjectRow(props: WorkspaceProjectRowProps) {
  const { tokens: { colors, radius } } = useMobileTheme()
  const activity = useContext(SessionActivityContext)
  const storageKey = props.cacheKey ?? resolveWorkspaceCacheKey(props.project.path, props.environmentId)
  const needsAttention = listActivityPaths(storageKey, props.project.path, props.environmentId)
    .some((path) => projectHasAttention(activity, path))
  const expanded = props.hideHeader ? true : props.expanded
  // Read the first time this project is expanded, and kept after. Collapsing
  // hides the ordinary list instead of dropping it, so re-expanding costs no
  // request. Live work is the desktop exception: a collapsed project still
  // shows running, unseen, and pending sessions, so those rows arm the list
  // too. Without the gate every project would fetch the moment the drawer
  // opened. A list already in the cache arms for free — it is not a request.
  const [armed, setArmed] = useState(expanded || needsAttention || props.cache.get(storageKey) !== undefined)
  if ((expanded || needsAttention) && !armed) setArmed(true)
  // Only a tap on this row plays the unfold. The list opens the active project
  // on its own every time the drawer mounts, and rows sliding in on an
  // expansion nobody asked for read as the list being re-fetched.
  const [tapped, setTapped] = useState(false)
  const animate = useIconMotion() && tapped

  const sessions = useProjectSessions({
    client: props.client,
    project: props.project,
    cache: props.cache,
    seed: props.seed,
    activeSessionId: props.activeSessionId,
    listExpanded: expanded,
    armed,
    visible: props.visible,
    listRevision: props.listRevision,
    environmentId: props.environmentId,
    cacheKey: storageKey,
  })
  const settled = useSettledSessions({
    client: props.client,
    path: props.project.path,
    cache: props.cache,
    enabled: expanded && !props.hideSettled,
    visible: props.visible,
    listRevision: props.listRevision,
    environmentId: props.environmentId,
    cacheKey: storageKey,
  })
  const settledFold = useSettledFold(props.cache, storageKey)

  const loading = expanded && (sessions.busy || !sessions.loaded)
  const toggle = () => { setTapped(true); props.onToggle() }
  const headerActions: SwipeAction[] = [
    ...(props.onNewSession ? [{ key: 'new-session', label: 'New session', icon: SquarePen, onPress: props.onNewSession }] : []),
    ...(props.onSearch ? [{ key: 'search', label: 'Search', icon: Search, onPress: props.onSearch }] : []),
  ]
  const showList = expanded || sessions.items.length > 0
  return <View>
    {!props.hideHeader ? (
      <HeaderSwipeRow
        subject={props.project.name}
        actions={headerActions}
        accessibilityState={{ expanded, busy: loading }}
        onPress={toggle}
        onLongPress={props.onFocusProject ? () => {
          triggerFocusHaptic()
          props.onFocusProject!(props.project)
        } : undefined}
        contentStyle={({ revealed }) => ({ minHeight: 38, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12,
          borderRadius: radius.md, backgroundColor: revealed ? colors.background : colors.surface })}
      >
        {() => <>
          <View testID={loading ? 'project-list-loading' : 'project-list-icon'} accessible={false} style={{ width: 18, height: 18 }}>
            {loading
              ? <SpinningIcon icon={LoaderCircle} size={18} color={colors.mutedForeground} />
              : <Folder size={18} color={colors.mutedForeground} />}
          </View>
          <Text numberOfLines={1} style={{ color: colors.foreground, fontSize: 15, flex: 1 }}>{props.project.name}</Text>
          <ProjectChevron expanded={expanded} animate={animate} color={colors.mutedForeground} />
        </>}
      </HeaderSwipeRow>
    ) : null}
    {armed ? <View style={{ paddingLeft: props.hideHeader ? 0 : 8, paddingBottom: showList ? 4 : 0 }}>
      {props.onFocusSession ? (
        <FocusableSessionList
          sessions={sessions}
          surface="panel"
          collapsed={!expanded}
          animate={animate}
          activeSessionId={props.activeSessionId}
          onOpenSession={props.onOpenSession}
          onPinSession={props.onPinSession}
          onSettleSession={props.onSettleSession}
          onDeleteSession={props.onDeleteSession}
          onFocusSession={props.onFocusSession}
          maxHeight={props.listMaxHeight}
          onContentHeight={props.onListContentHeight}
        />
      ) : (
        <SessionListBody
          sessions={sessions}
          surface="panel"
          collapsed={!expanded}
          animate={animate}
          activeSessionId={props.activeSessionId}
          onOpenSession={props.onOpenSession}
          onPinSession={props.onPinSession}
          onSettleSession={props.onSettleSession}
          onDeleteSession={props.onDeleteSession}
        />
      )}
      {expanded && !props.hideSettled ? <SettledSessionSection
        rows={settled.rows}
        total={settled.total}
        open={settledFold.open}
        onToggle={settledFold.toggle}
        busy={settled.busy}
        loadingMore={settled.loadingMore}
        error={settled.error && settled.error !== sessions.error ? settled.error : undefined}
        hasMore={settled.hasMore}
        onLoadMore={settled.loadMore}
        activeSessionId={props.activeSessionId}
        surface="panel"
        {...settledRowActions(settled, props)}
      /> : null}
    </View> : null}
  </View>
}

export function FocusableSessionList(props: SessionListActions & {
  sessions: ProjectSessions
  activeSessionId?: string | null
  surface?: 'panel' | 'page'
  collapsed?: boolean
  animate?: boolean
  onFocusSession: (session: SessionListRow) => void
  maxHeight?: number
  onContentHeight?: (height: number) => void
}) {
  const { tokens: { colors } } = useMobileTheme()
  const { t } = useMobileLocale()
  const motion = useIconMotion() && props.animate !== false
  const { sessions, collapsed, onContentHeight } = props
  // Error and empty notices sit above the rows and do not scroll with them.
  const [noticeHeight, setNoticeHeight] = useState(0)
  const [rowsHeight, setRowsHeight] = useState(0)

  const applyIfConfirmed = (op: Promise<boolean>, apply: () => void) => {
    void op.then((confirmed) => { if (confirmed) apply() })
  }

  const renderRow = (item: SessionListItem) => (
    <SwipeSessionRow
      sessionId={item.session.sessionId}
      title={item.session.title}
      pinned={item.session.isPinned}
      onPress={() => props.onOpenSession(item.session)}
      onPin={() => applyIfConfirmed(
        props.onPinSession(item.session, !item.session.isPinned),
        () => sessions.patch(item.session.sessionId, { isPinned: !item.session.isPinned }),
      )}
      onSettle={() => applyIfConfirmed(
        props.onSettleSession(item.session, true),
        () => sessions.forget(item.session.sessionId),
      )}
      onDelete={() => applyIfConfirmed(
        props.onDeleteSession(item.session),
        () => sessions.forget(item.session.sessionId),
      )}
    >
      {({ revealed }) => (
        <Pressable
          disabled={revealed}
          onPress={() => props.onOpenSession(item.session)}
          onLongPress={item.hasChildren ? () => {
            triggerFocusHaptic()
            props.onFocusSession(item.session)
          } : undefined}
        >
          <SessionRowContent
            item={item}
            surface={props.surface}
            revealed={revealed}
            selected={item.session.sessionId === props.activeSessionId}
            onToggleChildren={() => sessions.toggleChildren(item.session.sessionId)}
          />
        </Pressable>
      )}
    </SwipeSessionRow>
  )

  const slots = sessionListSlots(sessions.items)
  const contentHeight = noticeHeight + (slots.length > 0 ? rowsHeight : 0)
  useEffect(() => { onContentHeight?.(contentHeight) }, [onContentHeight, contentHeight])
  return (
    <Animated.View
      style={{ overflow: 'hidden' }}
      layout={motion ? sessionListLayout(!!collapsed) : undefined}
    >
      {!collapsed ? <View onLayout={(event) => setNoticeHeight(Math.round(event.nativeEvent.layout.height))}>
      {sessions.error ? (
        <View style={{ paddingHorizontal: 12, paddingVertical: 8, gap: 6 }}>
          <Text style={{ color: colors.error, fontSize: 13 }}>{sessions.error}</Text>
          {sessions.retry ? (
            <Pressable accessibilityRole="button" onPress={sessions.retry}>
              <Text style={{ color: colors.primary, fontSize: 13, fontWeight: '500' }}>{t('Retry')}</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
      {sessions.loaded && !sessions.busy && !sessions.error && !sessions.items.length
        ? <Text style={{ color: colors.mutedForeground, fontSize: 13, padding: 12 }}>{t('No sessions yet')}</Text>
        : null}
      </View> : null}

      {collapsed ? sessions.items.map((item, index) => (
        <Animated.View
          key={item.session.sessionId}
          entering={motion ? sessionRowEntering(index) : undefined}
          exiting={motion ? sessionRowExiting : undefined}
        >
          {renderRow(item)}
        </Animated.View>
      )) : slots.length > 0 ? (
        <VirtualSessionList
          testID="active-session-list"
          maxHeight={props.maxHeight != null ? Math.max(0, props.maxHeight - noticeHeight) : undefined}
          onContentHeight={setRowsHeight}
          count={slots.length}
          getKey={(index) => slots[index]?.key ?? index}
          hasMore={sessions.hasMore}
          loadToken={sessions.loadedCount}
          loadingMore={sessions.loadingMore}
          onLoadMore={sessions.loadMore}
          animate={motion}
          renderItem={(index) => {
            const slot = slots[index]
            if (!slot) return null
            if (slot.kind === 'row') return renderRow(slot.item)
            return (
              <VirtualSessionList
                testID={`child-session-list-${slot.parentId}`}
                maxHeight={SESSION_CHILD_LIST_MAX_HEIGHT}
                count={slot.items.length}
                getKey={(childIndex) => slot.items[childIndex]?.session.sessionId ?? childIndex}
                hasMore={sessions.hasMore}
                loadToken={sessions.loadedCount}
                loadingMore={sessions.loadingMore}
                onLoadMore={sessions.loadMore}
                animate={motion}
                renderItem={(childIndex) => {
                  const child = slot.items[childIndex]
                  return child ? renderRow(child) : null
                }}
              />
            )
          }}
        />
      ) : null}
    </Animated.View>
  )
}

function ProjectChevron({ expanded, animate, color }: { expanded: boolean; animate: boolean; color: string }) {
  const rotation = useSharedValue(expanded ? 90 : 0)
  const previous = useRef(expanded)
  useEffect(() => {
    if (previous.current === expanded) return
    previous.current = expanded
    rotation.value = animate
      ? withTiming(expanded ? 90 : 0, {
        duration: SESSION_UNFOLD.chevronMs,
        easing: Easing.bezier(...SESSION_UNFOLD.easing),
      })
      : expanded ? 90 : 0
  }, [expanded, animate, rotation])
  const style = useAnimatedStyle(() => ({ transform: [{ rotate: `${rotation.value}deg` }] }))
  return <Animated.View style={style}>
    <ChevronRight size={15} color={color} />
  </Animated.View>
}
