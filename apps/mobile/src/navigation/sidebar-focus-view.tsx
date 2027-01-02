import { useCallback, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { ActivityIndicator, ScrollView, View, type PanResponderGestureState, type ViewInstance } from 'react-native'
import { CloudOff, Folder, FolderOpen, FolderX, LogOut, MessageSquare, Pin, PinOff, Search, SquarePen, Undo2 } from 'lucide-react-native'
import type { RelayClient } from '@superone/relay-client'
import type { DraftListEntry } from '@superone/shared/environment/draft-rpc'
import { EMPTY_FOCUS_LIST_LAYOUT, focusListMaxHeights, type FocusListLayout } from '../device-list-room'
import { useMobileLocale } from '../i18n/context'
import { isBucketUnreachable, type MobileEnvironmentBucket, type MobileEnvironmentProject } from '../multi-device-state'
import type { Project } from '../project-types'
import type { SessionListRow } from '../session-list-state'
import {
  claimsSwipeBack,
  commitsSwipeBack,
  draftsForFocus,
  focusBack,
  focusContextKey,
  focusEnvironment,
  focusProject,
  focusSession,
  groupCheckoutsByEnvironment,
  isEnvironmentBucketOffline,
  pinnedSessionsForFocus,
  projectBasename,
  resolveFocusedProjectCheckouts,
  sidebarFocusAncestorCrumbs,
  sidebarFocusCrumbs,
  type SidebarFocus,
} from '../sidebar-focus-state'
import { useMobileTheme } from '../theme/context'
import { IconButton, SwipeSessionRow, type SessionListActions } from '../ui'
import { EnvironmentKindIcon } from '../ui/environment-kind-icon'
import { SessionRowContent } from '../ui/session-row-content'
import { useSurroundingSwipeReveal } from '../ui/swipe-reveal-scope'
import { usePanResponder } from '../ui/use-pan-responder'
import { Text } from '../ui/text'
import { CollapsiblePanel, WorkspaceSectionHeading } from '../ui/workspace-section-heading'
import { resolveWorkspaceCacheKey, type WorkspaceListCache } from '../workspace-list-cache'
import { FocusSettledSection } from './focus-settled-section'
import { FocusEnvironmentGroup, FocusStatusNotice, SidebarFocusBar, triggerFocusHaptic, type FocusSwitchItem } from './sidebar-focus-bar'
import { useProjectSessions } from './use-project-sessions'
import { WorkspaceDrafts } from './workspace-drafts'
import { WorkspaceProjectRow } from './workspace-project-row'

export interface SidebarFocusViewProps {
  target: SidebarFocus
  environments: readonly MobileEnvironmentBucket[]
  projects: readonly Project[]
  client: RelayClient | null
  cache: WorkspaceListCache
  visible: boolean
  listRevision: number
  activeProjectKey?: string | null
  activeSessionId: string | null
  seedSessions?: SessionListRow[]
  expandedPaths: ReadonlySet<string>
  onToggleProject: (projectKey: string) => void
  pinnedSessions: readonly SessionListRow[]
  environmentIdOfPinned?: (session: SessionListRow) => string | null
  drafts?: DraftListEntry[]
  activeDraftId?: string | null
  onOpenDraft?: (draft: DraftListEntry) => void | Promise<unknown>
  onDeleteDraft?: (draft: DraftListEntry) => void
  onFocusChange: (target: SidebarFocus | null) => void
  onOpenSession: (project: Project, session: SessionListRow, environmentId?: string | null) => void | Promise<void>
  onNewSession: (project: Project, environmentId?: string | null) => void | Promise<void>
  onPinSession: (project: Project, session: SessionListRow, pinned: boolean, environmentId?: string | null) => Promise<boolean>
  onSettleSession: (project: Project, session: SessionListRow, settled: boolean, environmentId?: string | null) => Promise<boolean>
  onDeleteSession: (project: Project, session: SessionListRow, environmentId?: string | null) => Promise<boolean>
  onSearchEnvironment?: (environment: MobileEnvironmentBucket) => void
  onSearchProject?: (project: Project, environmentId?: string | null) => void
  onNewSessionOnEnvironment?: (environment: MobileEnvironmentBucket) => void | Promise<void>
  onAddProject?: (environmentId?: string) => void
  onRetryEnvironment?: (environmentId: string) => void | Promise<void>
}

/** Rightward swipe up one focus level; `claimsSwipeBack` decides which drags count. */
function useSwipeBack(rootRef: RefObject<ViewInstance | null>, onBack: () => void) {
  const reveal = useSurroundingSwipeReveal()
  const panelLeft = useRef(0)
  // `x0` is only set once a responder is granted, so the start of a drag still
  // being decided is where it is now less how far it has come.
  const claims = (gesture: PanResponderGestureState, phase: 'capture' | 'bubble') => claimsSwipeBack({
    dx: gesture.dx, dy: gesture.dy, startX: gesture.moveX - gesture.dx - panelLeft.current, rowRevealed: reveal?.anyRevealed() ?? false, phase,
  })
  const responder = usePanResponder({
    // Measured as each touch starts: the drawer can mount this view while its
    // panel is still sliding in, so a layout-time reading would be off-screen.
    onStartShouldSetPanResponderCapture: () => {
      rootRef.current?.measureInWindow((x: number) => { panelLeft.current = x })
      return false
    },
    onMoveShouldSetPanResponderCapture: (_, gesture) => claims(gesture, 'capture'),
    onMoveShouldSetPanResponder: (_, gesture) => claims(gesture, 'bubble'),
    onPanResponderRelease: (_, gesture) => {
      if (!commitsSwipeBack(gesture)) return
      triggerFocusHaptic()
      onBack()
    },
  })
  return responder
}

function useFocusContextCollapsed(key: string | null) {
  const [state, setState] = useState({ key, pinned: true, drafts: true })
  if (state.key !== key) setState({ key, pinned: true, drafts: true })
  const togglePinned = useCallback(() => {
    setState((current) => ({ ...current, pinned: !current.pinned }))
  }, [])
  const toggleDrafts = useCallback(() => {
    setState((current) => ({ ...current, drafts: !current.drafts }))
  }, [])
  return { pinned: state.pinned, drafts: state.drafts, togglePinned, toggleDrafts }
}

/** The focus scroll's bottom padding. */
const FOCUS_SCROLL_PADDING_BOTTOM = 16

/** Measurements project focus sizes its checkout lists from. */
function useFocusListLayout() {
  const [layout, setLayout] = useState<FocusListLayout>(EMPTY_FOCUS_LIST_LAYOUT)
  const measure = useCallback((field: 'paneHeight' | 'listTop', value: number) => {
    const next = Math.round(value)
    setLayout((current) => (current[field] === next ? current : { ...current, [field]: next }))
  }, [])
  const measureEntry = useCallback((field: 'staticHeights' | 'contentHeights', key: string, value: number) => {
    const next = Math.round(value)
    setLayout((current) => (current[field][key] === next ? current : { ...current, [field]: { ...current[field], [key]: next } }))
  }, [])
  return { layout, measure, measureEntry }
}

export function SidebarFocusView(props: SidebarFocusViewProps) {
  const { target, environments, projects, cache, onFocusChange } = props
  const { tokens: { colors } } = useMobileTheme()
  const { t } = useMobileLocale()
  const contextCollapsed = useFocusContextCollapsed(focusContextKey(target))
  const swipeBackRoot = useRef<ViewInstance | null>(null)
  const swipeBack = useSwipeBack(swipeBackRoot, () => onFocusChange(focusBack(target)))

  const bucket = target.environmentId
    ? environments.find((item) => item.environmentId === target.environmentId)
    : undefined
  const bucketOffline = isEnvironmentBucketOffline(bucket)
  const targetProjectKey = target.kind === 'environment'
    ? null
    : (target.projectKey ?? resolveWorkspaceCacheKey(target.folderPath, bucket && !bucket.isLocalHost ? bucket.connectionId : undefined))

  const matchedCheckouts = target.kind === 'environment'
    ? []
    : resolveFocusedProjectCheckouts(target, environments, targetProjectKey)
  const projectGroups = target.kind === 'project' ? groupCheckoutsByEnvironment(matchedCheckouts, environments) : []
  let resolvedProject: Project | null = null
  if (target.kind !== 'environment') {
    const fromMatch = matchedCheckouts.find((item) =>
      (!target.environmentId || item.environmentId === target.environmentId)
      && (item.key === targetProjectKey || item.project.path === target.folderPath),
    ) ?? matchedCheckouts[0]
    resolvedProject = fromMatch
      ? fromMatch.project
      : projects.find((item) => item.path === target.folderPath) ?? { path: target.folderPath, name: projectBasename(target.folderPath) }
  }

  const listRoom = useFocusListLayout()
  const [foldedGroups, setFoldedGroups] = useState<ReadonlySet<string>>(() => new Set())
  const setGroupFolded = (environmentId: string, folded: boolean) => setFoldedGroups((current) => {
    if (current.has(environmentId) === folded) return current
    const next = new Set(current)
    if (folded) next.add(environmentId)
    else next.delete(environmentId)
    return next
  })
  // Lists exist only in online, unfolded hosts. Any other host keeps just its
  // measured height, which does not move when the lists are re-sized.
  const groupHasLists = (groupBucket: MobileEnvironmentBucket | undefined) =>
    !isEnvironmentBucketOffline(groupBucket) && !(projectGroups.length > 1 && groupBucket && foldedGroups.has(groupBucket.environmentId))
  const listGroups = projectGroups.filter((group) => groupHasLists(group.bucket))
  const staticGroupIds = projectGroups.length > 1
    ? projectGroups.flatMap((group) => (group.bucket && !groupHasLists(group.bucket) ? [group.bucket.environmentId] : []))
    : []
  // The fallback row without a matched checkout keeps its Settled group in
  // flow, so its list stays at the cap rather than pushing that group away.
  const listMaxes = projectGroups.length > 0
    ? focusListMaxHeights(
        {
          ...listRoom.layout,
          staticHeights: Object.fromEntries(staticGroupIds.map((id) => [id, listRoom.layout.staticHeights[id] ?? 0])),
        },
        listGroups.flatMap((group) => group.checkouts.map((checkout) => checkout.key)),
        projectGroups.length > 1 ? listGroups.length : 0,
        FOCUS_SCROLL_PADDING_BOTTOM,
      )
    : null

  const cachedProjectRows = target.kind === 'environment'
    ? []
    : cache.get(targetProjectKey ?? target.folderPath)?.rows ?? cache.get(target.folderPath)?.rows ?? []
  const cachedSettledRows = target.kind === 'environment'
    ? []
    : cache.getSettled(targetProjectKey ?? target.folderPath)?.rows ?? cache.getSettled(target.folderPath)?.rows ?? []
  const focusedSessionEntry = target.kind !== 'session'
    ? undefined
    : cachedProjectRows.find((row) => row.sessionId === target.sessionId)
      ?? cachedSettledRows.find((row) => row.sessionId === target.sessionId)
      ?? props.pinnedSessions.find((row) => row.sessionId === target.sessionId)
      ?? props.seedSessions?.find((row) => row.sessionId === target.sessionId)

  const sessionTitle = focusedSessionEntry?.title || (target.kind === 'session' ? target.sessionId : '')
  const projectName = resolvedProject?.name ?? (target.kind !== 'environment' ? projectBasename(target.folderPath) : '')
  const crumbs = sidebarFocusCrumbs(target, { root: t('Exit focus'), environment: bucket?.label, project: projectName, session: sessionTitle })
  const title = crumbs.find((crumb) => crumb.current)?.label ?? ''
  const parentCrumb = crumbs[crumbs.length - 2]

  const levels: FocusSwitchItem[] = sidebarFocusAncestorCrumbs(crumbs).map((crumb) => ({
    id: crumb.id,
    label: crumb.label,
    icon: crumb.id === 'root'
      ? <LogOut size={15} color={colors.mutedForeground} />
      : crumb.id === 'environment'
        ? bucket
          ? <EnvironmentKindIcon kind={bucket.kind} connection={bucket.connection} activePath={bucket.activePath} unreachable={isBucketUnreachable(bucket)} size={15} />
          : <CloudOff size={15} color={colors.error} />
        : crumb.id === 'project'
          ? <Folder size={15} color={colors.mutedForeground} />
          : <MessageSquare size={15} color={colors.mutedForeground} />,
    onSelect: () => props.onFocusChange(crumb.target),
  }))

  const siblings: FocusSwitchItem[] = (() => {
    if (target.kind === 'environment') {
      const reachable = environments.filter((env) => env.environmentId === target.environmentId || !isEnvironmentBucketOffline(env))
      return reachable.map((env) => ({
        id: env.environmentId,
        label: env.label,
        current: env.environmentId === target.environmentId,
        icon: <EnvironmentKindIcon kind={env.kind} connection={env.connection} activePath={env.activePath} unreachable={isBucketUnreachable(env)} size={15} />,
        onSelect: () => onFocusChange(focusEnvironment(env.environmentId)),
      }))
    }
    if (target.kind === 'project') {
      const items = bucket
        ? bucket.projects.map((item) => ({ id: item.key, label: item.project.name, path: item.project.path, key: item.key, missing: item.project.missing === true }))
        : projects.map((item) => ({ id: item.path, label: item.name, path: item.path, key: item.path, missing: false }))
      return items.map((item) => {
        const current = item.key === (targetProjectKey ?? target.folderPath) || item.path === target.folderPath
        return {
          id: item.id,
          label: item.label,
          current,
          icon: item.missing
            ? <FolderX size={15} color={colors.destructive} />
            : current ? <FolderOpen size={15} color={colors.foreground} /> : <Folder size={15} color={colors.mutedForeground} />,
          onSelect: () => onFocusChange(focusProject(target, item.path, target.environmentId, item.key)),
        }
      })
    }
    const parentIds = new Set(cachedProjectRows.map((row) => row.parentSessionId).filter((id): id is string => Boolean(id)))
    const parents = cachedProjectRows.filter((row) => parentIds.has(row.sessionId) || row.sessionId === target.sessionId)
    if (!parents.some((row) => row.sessionId === target.sessionId)) {
      parents.unshift(focusedSessionEntry ?? { sessionId: target.sessionId, title: sessionTitle })
    }
    return parents.map((row) => ({
      id: row.sessionId,
      label: row.title || row.sessionId,
      current: row.sessionId === target.sessionId,
      icon: <MessageSquare size={15} color={colors.mutedForeground} />,
      onSelect: () => onFocusChange(focusSession(target, target.folderPath, row.sessionId, target.environmentId, target.projectKey)),
    }))
  })()

  const titleIcon = target.kind === 'environment'
    ? bucket
      ? <EnvironmentKindIcon kind={bucket.kind} connection={bucket.connection} activePath={bucket.activePath} unreachable={isBucketUnreachable(bucket)} size={16} />
      : <CloudOff size={16} color={colors.error} />
    : target.kind === 'project'
      ? <FolderOpen size={16} color={colors.foreground} />
      : <MessageSquare size={16} color={colors.mutedForeground} />

  const actionsForProject = (project: Project, envId?: string | null): SessionListActions => ({
    onOpenSession: (session) => { void props.onOpenSession(project, session, envId) },
    onPinSession: (session, pinned) => props.onPinSession(project, session, pinned, envId),
    onSettleSession: (session, settled) => props.onSettleSession(project, session, settled, envId),
    onDeleteSession: (session) => props.onDeleteSession(project, session, envId),
  })

  const filteredPinned = useMemo(
    () => target.kind === 'session' ? [] : pinnedSessionsForFocus(props.pinnedSessions, target, environments, props.environmentIdOfPinned),
    [props.pinnedSessions, target, environments, props.environmentIdOfPinned],
  )
  const filteredDrafts = useMemo(
    () => target.kind === 'session' ? [] : draftsForFocus(props.drafts ?? [], target, environments),
    [props.drafts, target, environments],
  )

  const renderResidentActions = (): ReactNode => {
    const compact = { width: 34, height: 34 }
    if (target.kind === 'environment') {
      if (!bucket || bucketOffline) return null
      const defaultProject = bucket.projects[0]?.project
      return <>
        {props.onSearchEnvironment ? <IconButton icon={Search} iconSize={16} label="Search environment" chrome="plain" color={colors.mutedForeground} style={compact} hitSlop={6} onPress={() => props.onSearchEnvironment!(bucket)} /> : null}
        {props.onNewSessionOnEnvironment || defaultProject ? <IconButton icon={SquarePen} iconSize={16} label="New session" chrome="plain" color={colors.foreground} style={compact} hitSlop={6} onPress={() => {
          if (props.onNewSessionOnEnvironment) void props.onNewSessionOnEnvironment(bucket)
          else if (defaultProject) void props.onNewSession(defaultProject, bucket.isLocalHost ? null : bucket.environmentId)
        }} /> : null}
      </>
    }
    if (target.kind === 'project') {
      if (!resolvedProject || bucketOffline) return null
      return <>
        {props.onSearchProject ? <IconButton icon={Search} iconSize={16} label="Search project" chrome="plain" color={colors.mutedForeground} style={compact} hitSlop={6} onPress={() => props.onSearchProject!(resolvedProject, target.environmentId)} /> : null}
        <IconButton icon={SquarePen} iconSize={16} label="New session" chrome="plain" color={colors.foreground} style={compact} hitSlop={6} onPress={() => { void props.onNewSession(resolvedProject, target.environmentId) }} />
      </>
    }
    if (!focusedSessionEntry || !resolvedProject || bucketOffline) return null
    if (focusedSessionEntry.isSettled) {
      return <IconButton icon={Undo2} iconSize={16} label="Unsettle session" chrome="plain" color={colors.foreground} style={compact} hitSlop={6} onPress={() => { void props.onSettleSession(resolvedProject, focusedSessionEntry, false, target.environmentId) }} />
    }
    const isPinned = Boolean(focusedSessionEntry.isPinned)
    return <IconButton icon={isPinned ? PinOff : Pin} iconSize={16} label={isPinned ? 'Unpin session' : 'Pin session'} chrome="plain" color={isPinned ? colors.primary : colors.foreground} style={compact} hitSlop={6} onPress={() => { void props.onPinSession(resolvedProject, focusedSessionEntry, !isPinned, target.environmentId) }} />
  }

  const pinnedProjectFor = (session: SessionListRow): Project | null => {
    const path = session.projectPath
    if (!path) return null
    for (const env of environments) {
      const found = env.projects.find((item) => item.key === path || item.project.path === path)
      if (found) return found.project
    }
    return projects.find((item) => item.path === path) ?? { path, name: session.projectName ?? projectBasename(path) }
  }

  return (
    <View testID="sidebar-focus-view" style={{ flex: 1 }} ref={swipeBackRoot} {...swipeBack.panHandlers}>
      <SidebarFocusBar
        title={title}
        titleIcon={titleIcon}
        siblings={siblings}
        levels={levels}
        onBack={() => props.onFocusChange(focusBack(target))}
        backLabel={parentCrumb ? parentCrumb.label : t('Exit focus')}
        menuLabel={target.kind === 'environment' ? t('Switch environment') : target.kind === 'project' ? t('Switch project') : t('Switch session')}
        onAddProject={target.kind === 'project' && props.onAddProject && !bucketOffline ? () => props.onAddProject!(bucket?.environmentId) : undefined}
        onOpenCurrent={target.kind === 'session' && resolvedProject && !bucketOffline ? () => {
          void props.onOpenSession(resolvedProject, focusedSessionEntry ?? { sessionId: target.sessionId, title: sessionTitle }, target.environmentId)
        } : undefined}
        actions={renderResidentActions()}
      />

      <ScrollView testID="focus-scroll" style={{ flex: 1 }} keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingHorizontal: 8, paddingTop: 8, paddingBottom: FOCUS_SCROLL_PADDING_BOTTOM }}
        onLayout={(event) => listRoom.measure('paneHeight', event.nativeEvent.layout.height)}>
        {target.kind !== 'session' && filteredPinned.length > 0 ? (
          <View testID="focus-pinned-section" style={{ paddingBottom: 6 }}>
            <WorkspaceSectionHeading section="pinned" title={t('Pinned')} count={filteredPinned.length} collapsed={contextCollapsed.pinned} onToggle={contextCollapsed.togglePinned} />
            <CollapsiblePanel open={!contextCollapsed.pinned} testID="focus-pinned-panel">
              {filteredPinned.map((session) => {
                const project = pinnedProjectFor(session)
                if (!project) return null
                const actions = actionsForProject(project, props.environmentIdOfPinned?.(session) ?? target.environmentId)
                return (
                  <SwipeSessionRow key={session.sessionId} sessionId={session.sessionId} title={session.title} pinned={session.isPinned ?? true}
                    onPress={() => actions.onOpenSession(session)} onPin={() => { void actions.onPinSession(session, false) }}
                    onSettle={() => { void actions.onSettleSession(session, true) }} onDelete={() => { void actions.onDeleteSession(session) }}>
                    {({ revealed }) => (
                      <SessionRowContent item={{ session: { ...session, isPinned: true }, child: false, hasChildren: false, collapsed: false }}
                        selected={session.sessionId === props.activeSessionId} surface="panel" revealed={revealed} branded />
                    )}
                  </SwipeSessionRow>
                )
              })}
            </CollapsiblePanel>
          </View>
        ) : null}

        {target.kind !== 'session' && props.onOpenDraft && props.onDeleteDraft && filteredDrafts.length > 0 ? (
          <WorkspaceDrafts drafts={filteredDrafts} activeDraftId={props.activeDraftId} collapsed={contextCollapsed.drafts}
            onToggleCollapsed={contextCollapsed.toggleDrafts} onOpenDraft={props.onOpenDraft} onDeleteDraft={props.onDeleteDraft} />
        ) : null}

        {target.kind === 'environment' ? (
          !bucket ? (
            <FocusStatusNotice kind="empty" testID="focus-environment-missing" message={t('No projects on this environment.')} />
          ) : bucketOffline ? (
            <FocusStatusNotice kind="offline" testID="focus-environment-offline" subtitle={t('No projects on this environment.')} />
          ) : bucket.projectsStatus === 'loading' && bucket.projects.length === 0 ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, padding: 12 }}>
              <ActivityIndicator size="small" color={colors.mutedForeground} />
              <Text style={{ color: colors.mutedForeground, fontSize: 13 }}>{t('Loading…')}</Text>
            </View>
          ) : bucket.projectsStatus === 'error' && bucket.projects.length === 0 ? (
            <FocusStatusNotice kind="error" testID="focus-environment-error" message={bucket.projectsError || t('Could not load projects.')}
              onRetry={props.onRetryEnvironment ? () => { void props.onRetryEnvironment!(bucket.environmentId) } : undefined} />
          ) : bucket.projects.length === 0 ? (
            <FocusStatusNotice kind="empty" testID="focus-environment-empty" message={t('No projects on this environment.')} />
          ) : (
            <View testID="focus-environment-projects">
              {bucket.projects.map((envProject) => (
                <WorkspaceProjectRow key={envProject.key} client={props.client} cache={cache} project={envProject.project}
                  environmentId={bucket.isLocalHost ? undefined : bucket.environmentId} cacheKey={envProject.key}
                  expanded={props.expandedPaths.has(envProject.key)} onToggle={() => props.onToggleProject(envProject.key)}
                  seed={envProject.key === props.activeProjectKey ? props.seedSessions : undefined} activeSessionId={props.activeSessionId}
                  visible={props.visible} listRevision={props.listRevision}
                  onNewSession={() => { void props.onNewSession(envProject.project, bucket.isLocalHost ? null : bucket.environmentId) }}
                  onSearch={props.onSearchProject ? () => props.onSearchProject!(envProject.project, bucket.isLocalHost ? null : bucket.environmentId) : undefined}
                  onFocusProject={() => props.onFocusChange(focusProject(target, envProject.project.path, bucket.environmentId, envProject.key))}
                  onFocusSession={(session) => props.onFocusChange(focusSession(target, envProject.project.path, session.sessionId, bucket.environmentId, envProject.key))}
                  {...actionsForProject(envProject.project, bucket.isLocalHost ? null : bucket.environmentId)} />
              ))}
            </View>
          )
        ) : target.kind === 'project' ? (
          projectGroups.length > 0 ? (
            <View testID="focus-project-groups" onLayout={(event) => listRoom.measure('listTop', event.nativeEvent.layout.y)}>
              {projectGroups.map(({ bucket: groupBucket, checkouts }) => {
                const body = isEnvironmentBucketOffline(groupBucket) ? (
                  <FocusStatusNotice kind="offline" testID={`focus-project-offline-${groupBucket?.environmentId ?? 'unknown'}`} />
                ) : (
                  <>
                    {checkouts.map((checkout) => (
                      <WorkspaceProjectRow key={checkout.key} client={props.client} cache={cache} project={checkout.project}
                        environmentId={checkout.isLocalHost ? undefined : checkout.environmentId} cacheKey={checkout.key}
                        expanded hideHeader hideSettled onToggle={() => {}} seed={checkout.key === props.activeProjectKey ? props.seedSessions : undefined}
                        activeSessionId={props.activeSessionId} visible={props.visible} listRevision={props.listRevision}
                        listMaxHeight={listMaxes?.get(checkout.key)}
                        onListContentHeight={(height) => listRoom.measureEntry('contentHeights', checkout.key, height)}
                        onFocusSession={(session) => props.onFocusChange(focusSession(target, checkout.project.path, session.sessionId, checkout.environmentId, checkout.key))}
                        {...actionsForProject(checkout.project, checkout.isLocalHost ? null : checkout.environmentId)} />
                    ))}
                  </>
                )
                return projectGroups.length > 1 && groupBucket ? (
                  <View key={groupBucket.environmentId} onLayout={groupHasLists(groupBucket)
                    ? undefined
                    : (event) => listRoom.measureEntry('staticHeights', groupBucket.environmentId, event.nativeEvent.layout.height)}>
                    <FocusEnvironmentGroup bucket={groupBucket} onExpandedChange={(expanded) => setGroupFolded(groupBucket.environmentId, !expanded)}>{body}</FocusEnvironmentGroup>
                  </View>
                ) : (
                  <View key={groupBucket?.environmentId ?? checkouts[0]?.key ?? 'project'}>{body}</View>
                )
              })}
            </View>
          ) : bucketOffline ? (
            <FocusStatusNotice kind="offline" testID="focus-project-offline" />
          ) : resolvedProject ? (
            <WorkspaceProjectRow client={props.client} cache={cache} project={resolvedProject}
              environmentId={bucket && !bucket.isLocalHost ? bucket.environmentId : undefined} cacheKey={targetProjectKey ?? resolvedProject.path}
              expanded hideHeader onToggle={() => {}} seed={(targetProjectKey ?? resolvedProject.path) === props.activeProjectKey ? props.seedSessions : undefined}
              activeSessionId={props.activeSessionId} visible={props.visible} listRevision={props.listRevision}
              onFocusSession={(session) => props.onFocusChange(focusSession(target, resolvedProject.path, session.sessionId, target.environmentId, target.projectKey))}
              {...actionsForProject(resolvedProject, target.environmentId)} />
          ) : (
            <FocusStatusNotice kind="empty" message={t('No sessions yet')} />
          )
        ) : (
          <SessionFocusBody target={target} bucket={bucket} bucketOffline={bucketOffline} resolvedProject={resolvedProject}
            matchedCheckouts={matchedCheckouts} environments={environments} client={props.client} cache={cache}
            visible={props.visible} listRevision={props.listRevision} activeSessionId={props.activeSessionId}
            seedSessions={props.seedSessions} actionsForProject={actionsForProject} />
        )}
      </ScrollView>
      {target.kind === 'project' && projectGroups.length > 0 ? (
        <FocusSettledSection
          foldKey={`focus:${targetProjectKey ?? target.folderPath}`}
          entries={projectGroups.flatMap(({ bucket: groupBucket, checkouts }) => (
            isEnvironmentBucketOffline(groupBucket) ? [] : checkouts.map((checkout) => ({ checkout, bucket: groupBucket }))
          ))}
          client={props.client} cache={cache} visible={props.visible} listRevision={props.listRevision}
          activeSessionId={props.activeSessionId}
          actionsFor={(checkout) => actionsForProject(checkout.project, checkout.isLocalHost ? null : checkout.environmentId)}
        />
      ) : null}
    </View>
  )
}

function SessionFocusBody({
  target, bucket, bucketOffline, resolvedProject, matchedCheckouts, environments, client, cache, visible, listRevision, activeSessionId, seedSessions, actionsForProject,
}: {
  target: Extract<SidebarFocus, { kind: 'session' }>
  bucket?: MobileEnvironmentBucket
  bucketOffline: boolean
  resolvedProject: Project | null
  matchedCheckouts: readonly MobileEnvironmentProject[]
  environments: readonly MobileEnvironmentBucket[]
  client: RelayClient | null
  cache: WorkspaceListCache
  visible: boolean
  listRevision: number
  activeSessionId: string | null
  seedSessions?: SessionListRow[]
  actionsForProject: (project: Project, envId?: string | null) => SessionListActions
}) {
  const { t } = useMobileLocale()
  const targets = useMemo(() => {
    if (matchedCheckouts.length > 0) {
      return matchedCheckouts.map((checkout) => ({ checkout, bucket: environments.find((env) => env.environmentId === checkout.environmentId) }))
    }
    if (!resolvedProject) return []
    return [{
      checkout: {
        project: resolvedProject,
        key: target.projectKey ?? resolvedProject.path,
        environmentId: bucket?.environmentId ?? target.environmentId ?? 'local',
        connectionId: bucket?.connectionId ?? 'local',
        isLocalHost: bucket?.isLocalHost ?? true,
      },
      bucket,
    }]
  }, [matchedCheckouts, environments, resolvedProject, target, bucket])

  if (bucketOffline && targets.length <= 1) return <FocusStatusNotice kind="offline" testID="focus-session-offline" />
  if (targets.length === 0) return <FocusStatusNotice kind="empty" message={t('No sessions yet')} />
  const grouped = targets.length > 1
  return (
    <View testID="focus-session-children">
      {targets.map(({ checkout, bucket: itemBucket }) => {
        const content = isEnvironmentBucketOffline(itemBucket) ? (
          <FocusStatusNotice kind="offline" testID={`focus-session-offline-${checkout.environmentId}`} />
        ) : (
          <CheckoutChildSessions parentSessionId={target.sessionId} checkout={checkout} client={client} cache={cache}
            visible={visible} listRevision={listRevision} activeSessionId={activeSessionId} seedSessions={seedSessions}
            actions={actionsForProject(checkout.project, checkout.isLocalHost ? null : checkout.environmentId)} />
        )
        return grouped && itemBucket ? (
          <FocusEnvironmentGroup key={checkout.key} bucket={itemBucket}>{content}</FocusEnvironmentGroup>
        ) : (
          <View key={checkout.key}>{content}</View>
        )
      })}
    </View>
  )
}

function CheckoutChildSessions({
  parentSessionId, checkout, client, cache, visible, listRevision, activeSessionId, seedSessions, actions,
}: {
  parentSessionId: string
  checkout: MobileEnvironmentProject
  client: RelayClient | null
  cache: WorkspaceListCache
  visible: boolean
  listRevision: number
  activeSessionId: string | null
  seedSessions?: SessionListRow[]
  actions: SessionListActions
}) {
  const { tokens: { colors } } = useMobileTheme()
  const { t } = useMobileLocale()
  const sessions = useProjectSessions({
    client, project: checkout.project, cache, seed: seedSessions, activeSessionId, listExpanded: true,
    armed: true, visible, listRevision, environmentId: checkout.isLocalHost ? undefined : checkout.environmentId, cacheKey: checkout.key,
  })
  const children = useMemo(() => (sessions.rows ?? []).filter((row) => row.parentSessionId === parentSessionId), [sessions.rows, parentSessionId])
  if (sessions.busy && !sessions.loaded && children.length === 0) {
    return <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, padding: 12 }}>
      <ActivityIndicator size="small" color={colors.mutedForeground} />
      <Text style={{ color: colors.mutedForeground, fontSize: 13 }}>{t('Loading…')}</Text>
    </View>
  }
  if (sessions.error && children.length === 0) {
    return <FocusStatusNotice kind="error" testID={`focus-children-error-${checkout.environmentId}`} message={sessions.error || t('Could not load child sessions.')} onRetry={sessions.retry} />
  }
  if (sessions.loaded && children.length === 0) return <FocusStatusNotice kind="empty" message={t('No sessions yet')} />
  return <>
    {children.map((child) => (
      <SwipeSessionRow key={child.sessionId} sessionId={child.sessionId} title={child.title} pinned={child.isPinned}
        onPress={() => actions.onOpenSession(child)}
        onPin={() => { void actions.onPinSession(child, !child.isPinned).then((ok) => { if (ok) sessions.patch(child.sessionId, { isPinned: !child.isPinned }) }) }}
        onSettle={() => { void actions.onSettleSession(child, true).then((ok) => { if (ok) sessions.forget(child.sessionId) }) }}
        onDelete={() => { void actions.onDeleteSession(child).then((ok) => { if (ok) sessions.forget(child.sessionId) }) }}>
        {({ revealed }) => (
          <SessionRowContent item={{ session: child, child: true, hasChildren: false, collapsed: false }}
            selected={child.sessionId === activeSessionId} surface="panel" revealed={revealed} />
        )}
      </SwipeSessionRow>
    ))}
  </>
}
