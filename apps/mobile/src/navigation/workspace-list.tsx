import { useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { Pressable, ScrollView, View } from 'react-native'
import { FolderPlus, Search, SquarePen } from 'lucide-react-native'
import type { RelayClient } from '@superone/relay-client'
import { deviceListMaxHeights, type DeviceListLayout } from '../device-list-room'
import { useMobileLocale } from '../i18n/context'
import {
  canLoadBucketProjects,
  environmentProjectKey,
  multiHostChromeVisible,
  parseEnvironmentProjectKey,
  partitionEnvironmentBuckets,
  type MobileEnvironmentBucket,
  type MobileEnvironmentProject,
} from '../multi-device-state'
import type { Project } from '../project-types'
import type { SessionListRow } from '../session-list-state'
import {
  focusEnvironment,
  focusProject,
  focusSession,
  inputPathsFromActivity,
  type SidebarFocus,
} from '../sidebar-focus-state'
import { useMobileTheme } from '../theme/context'
import { IconButton, SwipeSessionRow } from '../ui'
import { SessionRowContent } from '../ui/session-row-content'
import { Text } from '../ui/text'
import { CollapsiblePanel, WorkspaceSectionHeading } from '../ui/workspace-section-heading'
import type { WorkspaceListCache } from '../workspace-list-cache'
import { SidebarFocusView } from './sidebar-focus-view'
import { SidebarMeshBar, type SidebarMeshBarProps } from './sidebar-mesh-bar'
import { SessionActivityContext } from './use-session-activity'
import { WorkspaceBots } from './workspace-bots'
import { readPinnedSessions } from './workspace-data'
import { WorkspaceDrafts, type WorkspaceDraftsProps } from './workspace-drafts'
import { useDepsChanged } from '../use-deps-changed'
import { OfflineEnvironmentsSection, WorkspaceEnvironmentSection } from './workspace-environment-section'
import { WorkspaceProjectRow } from './workspace-project-row'

const EMPTY_ENVIRONMENTS: MobileEnvironmentBucket[] = []
const LIST_PADDING_BOTTOM = 16

export type WorkspaceListProps = Partial<WorkspaceDraftsProps> & {
  client: RelayClient | null
  projects: Project[]
  activeProject: Project | null
  activeSessionId: string | null
  sessions: SessionListRow[]
  cache: WorkspaceListCache
  visible: boolean
  listRevision: number
  onNewSession: (project: Project) => void | Promise<void>
  onOpenSession: (project: Project, session: SessionListRow) => void | Promise<void>
  onPinSession: (project: Project, session: SessionListRow, pinned: boolean) => Promise<boolean>
  onSettleSession: (project: Project, session: SessionListRow, settled: boolean) => Promise<boolean>
  onDeleteSession: (project: Project, session: SessionListRow) => Promise<boolean>
  onSearch: () => void
  onAddProject: () => void
  onLeave?: () => void
  /** The mesh this list belongs to; absent outside a mesh. */
  mesh?: SidebarMeshBarProps | null
  environments?: MobileEnvironmentBucket[]
  activeEnvironmentId?: string | null
  inputPathSet?: ReadonlySet<string>
  focusTarget?: SidebarFocus | null
  onFocusChange?: (target: SidebarFocus | null) => void
  onRetryEnvironment?: (environmentId: string) => void | Promise<void>
  onSearchEnvironment?: (environment: MobileEnvironmentBucket) => void
  onSearchProject?: (project: Project, environmentId?: string | null) => void
  onNewSessionOnEnvironment?: (environment: MobileEnvironmentBucket) => void | Promise<void>
  onNewSessionInEnvironment?: (project: Project, environmentId?: string | null) => void | Promise<void>
  onOpenSessionInEnvironment?: (project: Project, session: SessionListRow, environmentId?: string | null) => void | Promise<void>
  onPinSessionInEnvironment?: (project: Project, session: SessionListRow, pinned: boolean, environmentId?: string | null) => Promise<boolean>
  onSettleSessionInEnvironment?: (project: Project, session: SessionListRow, settled: boolean, environmentId?: string | null) => Promise<boolean>
  onDeleteSessionInEnvironment?: (project: Project, session: SessionListRow, environmentId?: string | null) => Promise<boolean>
  onAddProjectForEnvironment?: (environmentId: string) => void
  /** Phone-only: stop or resume following a remote host. */
  onSetEnvironmentMuted?: (environmentId: string, muted: boolean) => void
}

export function WorkspaceList(props: WorkspaceListProps) {
  const { tokens: { colors, radius } } = useMobileTheme()
  const { t } = useMobileLocale()
  const activity = useContext(SessionActivityContext)
  const environments = useMemo(() => props.environments ?? EMPTY_ENVIRONMENTS, [props.environments])
  const multiHostVisible = multiHostChromeVisible(environments)
  const { live: liveEnvironments, offline: offlineEnvironments } = useMemo(
    () => partitionEnvironmentBuckets(environments),
    [environments],
  )

  const activeProjectKey = useMemo(() => {
    const path = props.activeProject?.path
    if (!path) return undefined
    const parsed = parseEnvironmentProjectKey(path)
    if (!parsed.isLocalHost) return path
    if (props.activeEnvironmentId) {
      const bucket = environments.find((env) => env.environmentId === props.activeEnvironmentId)
      if (bucket) return environmentProjectKey(bucket.connectionId, parsed.path, bucket.isLocalHost)
    }
    return path
  }, [props.activeProject?.path, props.activeEnvironmentId, environments])

  const newSessionProject = props.activeProject ?? props.projects[0] ?? liveEnvironments[0]?.projects[0]?.project
  const { visible, cache, client, onLeave, onFocusChange } = props

  const [expandedPaths, setExpandedPaths] = useState<ReadonlySet<string>>(
    () => new Set(visible && activeProjectKey ? [...cache.expandedPaths, activeProjectKey] : cache.expandedPaths),
  )
  useEffect(() => { cache.rememberFolds({ expandedPaths }) }, [cache, expandedPaths])
  // Showing the panel or switching projects unfolds the active one.
  const activeShown = useDepsChanged([visible, activeProjectKey])
  if (activeShown && visible && activeProjectKey && !expandedPaths.has(activeProjectKey)) {
    setExpandedPaths(new Set([...expandedPaths, activeProjectKey]))
  }

  const [collapsedEnvironments, setCollapsedEnvironments] = useState<ReadonlySet<string>>(
    () => new Set(cache.collapsedEnvironmentIds),
  )
  useEffect(() => { cache.rememberFolds({ collapsedEnvironmentIds: collapsedEnvironments }) }, [cache, collapsedEnvironments])
  const toggleEnvironment = (environmentId: string) => {
    setCollapsedEnvironments((current) => {
      const next = new Set(current)
      if (!next.delete(environmentId)) next.add(environmentId)
      return next
    })
  }

  // Each device's projects scroll in their own list. The drawer measures the
  // pane and what surrounds those lists, and the lists share the room left.
  const [deviceLayout, setDeviceLayout] = useState(cache.deviceListLayout)
  useEffect(() => { cache.rememberFolds({ deviceListLayout: deviceLayout }) }, [cache, deviceLayout])
  const measureDeviceList = (key: Exclude<keyof DeviceListLayout, 'contentHeights'>, value: number) => {
    const next = Math.round(value)
    setDeviceLayout((current) => current[key] === next ? current : { ...current, [key]: next })
  }
  const measureDeviceContent = (environmentId: string, height: number) => {
    setDeviceLayout((current) => current.contentHeights[environmentId] === height
      ? current
      : { ...current, contentHeights: { ...current.contentHeights, [environmentId]: height } })
  }
  const deviceListMaxes = deviceListMaxHeights(
    deviceLayout,
    liveEnvironments.map((bucket) => bucket.environmentId),
    liveEnvironments.flatMap((bucket) => collapsedEnvironments.has(bucket.environmentId) ? [] : [bucket.environmentId]),
    LIST_PADDING_BOTTOM,
  )

  const [offlineCollapsed, setOfflineCollapsed] = useState(cache.offlineEnvironmentsCollapsed)
  const toggleOffline = () => {
    const next = !offlineCollapsed
    cache.rememberFolds({ offlineEnvironmentsCollapsed: next })
    setOfflineCollapsed(next)
  }

  const [internalFocus, setInternalFocus] = useState<SidebarFocus | null>(() => cache.focusTarget)
  const currentFocus = props.focusTarget !== undefined ? props.focusTarget : internalFocus
  const setFocus = useCallback((next: SidebarFocus | null) => {
    cache.rememberFolds({ focusTarget: next })
    if (onFocusChange) onFocusChange(next)
    else setInternalFocus(next)
  }, [cache, onFocusChange])

  const [pinned, setPinned] = useState<SessionListRow[]>(() => cache.pinned?.rows ?? [])
  const [remotePinnedByEnv, setRemotePinnedByEnv] = useState<Readonly<Record<string, SessionListRow[]>>>(() => {
    const initial: Record<string, SessionListRow[]> = {}
    for (const env of environments) {
      if (env.isLocalHost) continue
      const held = cache.getEnvironmentPinned(env.environmentId)
      if (held) initial[env.environmentId] = held.rows
    }
    return initial
  })
  const [pinnedCollapsed, setPinnedCollapsed] = useState(cache.pinnedCollapsed)
  const [draftsCollapsed, setDraftsCollapsed] = useState(cache.draftsCollapsed)
  const togglePinned = () => {
    const next = !pinnedCollapsed
    cache.rememberFolds({ pinnedCollapsed: next })
    setPinnedCollapsed(next)
  }
  const toggleDrafts = () => {
    const next = !draftsCollapsed
    cache.rememberFolds({ draftsCollapsed: next })
    setDraftsCollapsed(next)
  }

  const remoteEnvIdsKey = useMemo(
    () => liveEnvironments.filter((env) => !env.isLocalHost && canLoadBucketProjects(env)).map((env) => env.environmentId).join(','),
    [liveEnvironments],
  )

  const refreshPinned = useCallback((force = false) => {
    if (!client) return
    const revision = cache.pinnedRevision
    if (force || cache.pinned?.revision !== revision) {
      readPinnedSessions(client)
        .then((rows) => {
          if (revision < (cache.pinned?.revision ?? -1)) return
          cache.pinned = { rows, revision }
          setPinned(rows)
        })
        .catch(() => {})
    }
    if (!multiHostVisible || !remoteEnvIdsKey) return
    for (const envId of remoteEnvIdsKey.split(',')) {
      if (!envId) continue
      if (!force && cache.getEnvironmentPinned(envId)?.revision === revision) continue
      readPinnedSessions(client, envId)
        .then((rows) => {
          const prev = cache.getEnvironmentPinned(envId)
          if (revision < (prev?.revision ?? -1)) return
          cache.storeEnvironmentPinned(envId, { rows, revision })
          setRemotePinnedByEnv((current) => ({ ...current, [envId]: rows }))
        })
        .catch(() => {})
    }
  }, [client, cache, multiHostVisible, remoteEnvIdsKey])

  useEffect(() => {
    if (!visible) return
    const revision = cache.pinnedRevision
    const localStale = cache.pinned?.revision !== revision
    const remoteStale = multiHostVisible && Boolean(remoteEnvIdsKey)
      && remoteEnvIdsKey.split(',').some((envId) => Boolean(envId) && cache.getEnvironmentPinned(envId)?.revision !== revision)
    if (!localStale && !remoteStale) return
    refreshPinned()
  }, [visible, props.listRevision, cache, multiHostVisible, remoteEnvIdsKey, refreshPinned])

  const { allPinned, pinnedEnvBySession } = useMemo(() => {
    const map = new Map<string, string | null>()
    const localEnvId = environments.find((env) => env.isLocalHost)?.environmentId ?? null
    const merged: SessionListRow[] = []
    const seen = new Set<string>()
    for (const row of pinned) {
      seen.add(row.sessionId)
      map.set(row.sessionId, localEnvId)
      merged.push(row)
    }
    if (multiHostVisible) {
      for (const env of liveEnvironments) {
        if (env.isLocalHost) continue
        const rows = remotePinnedByEnv[env.environmentId] ?? []
        for (const row of rows) {
          const id = `${env.environmentId}:${row.sessionId}`
          if (seen.has(id)) continue
          seen.add(id)
          map.set(row.sessionId, env.environmentId)
          merged.push({
            ...row,
            projectPath: row.projectPath
              ? environmentProjectKey(env.connectionId, parseEnvironmentProjectKey(row.projectPath).path, false)
              : row.projectPath,
          })
        }
      }
    }
    return { allPinned: merged, pinnedEnvBySession: map }
  }, [pinned, remotePinnedByEnv, multiHostVisible, environments, liveEnvironments])

  const combinedInputPaths = useMemo(() => {
    const derived = inputPathsFromActivity(activity)
    if (!props.inputPathSet || props.inputPathSet.size === 0) return derived
    if (derived.size === 0) return props.inputPathSet
    return new Set<string>([...props.inputPathSet, ...derived])
  }, [activity, props.inputPathSet])

  const leave = <T,>(run: () => T): T => {
    onLeave?.()
    return run()
  }

  const toggleProjectPath = (pathKey: string) => {
    setExpandedPaths((current) => {
      const next = new Set(current)
      if (!next.delete(pathKey)) next.add(pathKey)
      return next
    })
  }

  const openSession = (project: Project, session: SessionListRow, envId?: string | null) =>
    leave(() => void (props.onOpenSessionInEnvironment
      ? props.onOpenSessionInEnvironment(project, session, envId)
      : props.onOpenSession(project, session)))

  const newSession = (project: Project, envId?: string | null) =>
    leave(() => void (props.onNewSessionInEnvironment
      ? props.onNewSessionInEnvironment(project, envId)
      : props.onNewSession(project)))

  const pinSession = (project: Project, session: SessionListRow, next: boolean, envId?: string | null) =>
    (props.onPinSessionInEnvironment
      ? props.onPinSessionInEnvironment(project, session, next, envId)
      : props.onPinSession(project, session, next)).then((ok) => { if (ok) refreshPinned(true); return ok })

  const settleSession = (project: Project, session: SessionListRow, settled: boolean, envId?: string | null) =>
    (props.onSettleSessionInEnvironment
      ? props.onSettleSessionInEnvironment(project, session, settled, envId)
      : props.onSettleSession(project, session, settled)).then((ok) => { if (ok) refreshPinned(true); return ok })

  const deleteSession = (project: Project, session: SessionListRow, envId?: string | null) =>
    (props.onDeleteSessionInEnvironment
      ? props.onDeleteSessionInEnvironment(project, session, envId)
      : props.onDeleteSession(project, session)).then((ok) => { if (ok) refreshPinned(true); return ok })

  const listActionsFor = (project: Project, envId?: string | null) => ({
    onOpenSession: (session: SessionListRow) => openSession(project, session, envId),
    onPinSession: (session: SessionListRow, next: boolean) => pinSession(project, session, next, envId),
    onSettleSession: (session: SessionListRow, settled: boolean) => settleSession(project, session, settled, envId),
    onDeleteSession: (session: SessionListRow) => deleteSession(project, session, envId),
  })

  const pinnedProject = (session: SessionListRow): Project | null => {
    const path = session.projectPath
    if (!path) return null
    for (const env of environments) {
      const match = env.projects.find((item) => item.key === path || item.project.path === path)
      if (match) return match.project
    }
    return props.projects.find((item) => item.path === path)
      ?? { path, name: session.projectName ?? path }
  }

  const handleSearchEnvironment = (env: MobileEnvironmentBucket) => {
    leave(() => {
      if (props.onSearchEnvironment) props.onSearchEnvironment(env)
      else props.onSearch()
    })
  }

  const searchProject = (project: Project, envId?: string | null) => leave(() => {
    if (props.onSearchProject) props.onSearchProject(project, envId)
    else props.onSearch()
  })

  const addProjectFor = (envId?: string | null) => leave(() => {
    if (envId && props.onAddProjectForEnvironment) props.onAddProjectForEnvironment(envId)
    else props.onAddProject()
  })

  const envIdOf = (envProject: MobileEnvironmentProject) => (envProject.isLocalHost ? null : envProject.environmentId)

  const handleNewSessionOnEnvironment = (env: MobileEnvironmentBucket) => {
    if (props.onNewSessionOnEnvironment) {
      leave(() => void props.onNewSessionOnEnvironment!(env))
      return
    }
    const target = env.projects[0]?.project
    if (target) newSession(target, env.isLocalHost ? null : env.environmentId)
  }

  const handleEnvProjectActions = (envProject: MobileEnvironmentProject) =>
    listActionsFor(envProject.project, envIdOf(envProject))

  if (currentFocus) {
    return (
      <SidebarFocusView
        target={currentFocus}
        environments={environments}
        projects={props.projects}
        client={client}
        cache={cache}
        visible={visible}
        listRevision={props.listRevision}
        activeProjectKey={activeProjectKey}
        activeSessionId={props.activeSessionId}
        seedSessions={props.sessions}
        expandedPaths={expandedPaths}
        onToggleProject={toggleProjectPath}
        pinnedSessions={allPinned}
        environmentIdOfPinned={(session) => pinnedEnvBySession.get(session.sessionId) ?? null}
        drafts={props.drafts}
        activeDraftId={props.activeDraftId}
        onOpenDraft={props.onOpenDraft ? (draft) => leave(() => props.onOpenDraft!(draft)) : undefined}
        onDeleteDraft={props.onDeleteDraft}
        onFocusChange={setFocus}
        onOpenSession={openSession}
        onNewSession={newSession}
        onPinSession={pinSession}
        onSettleSession={settleSession}
        onDeleteSession={deleteSession}
        onSearchEnvironment={handleSearchEnvironment}
        onSearchProject={searchProject}
        onNewSessionOnEnvironment={handleNewSessionOnEnvironment}
        onAddProject={addProjectFor}
        onRetryEnvironment={props.onRetryEnvironment}
      />
    )
  }

  const mesh = props.mesh
  return <>
    {mesh ? <SidebarMeshBar {...mesh} onSelect={(meshId) => leave(() => mesh.onSelect(meshId))} /> : null}
    <View testID="workspace-session-actions" style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 16, paddingTop: 8, paddingBottom: 12,
      borderBottomWidth: 1, borderBottomColor: colors.border }}>
      <Pressable accessibilityRole="button" accessibilityLabel={t('Search')}
        onPress={() => leave(props.onSearch)}
        style={({ pressed }) => ({ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 40,
          paddingHorizontal: 12, borderRadius: radius.md, backgroundColor: colors.muted, opacity: pressed ? 0.7 : 1 })}>
        <Search size={15} color={colors.mutedForeground} />
        <Text style={{ color: colors.mutedForeground, fontSize: 14 }}>{t('Search')}</Text>
      </Pressable>
      {newSessionProject ? <IconButton icon={SquarePen} label="New session"
        onPress={() => newSession(newSessionProject, props.activeEnvironmentId)} chrome="plain" color={colors.foreground} /> : null}
    </View>

    <ScrollView
      testID="workspace-list-scroll"
      style={{ flex: 1 }}
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={{ paddingHorizontal: 8, paddingTop: 8, paddingBottom: LIST_PADDING_BOTTOM }}
      onLayout={(event) => measureDeviceList('paneHeight', event.nativeEvent.layout.height)}
    >
      <WorkspaceBots
        client={client}
        visible={visible}
        listRevision={props.listRevision}
        activeSessionId={props.activeSessionId}
        onOpen={(bot, home) => leave(() => void props.onOpenSession({ path: home.projectPath, name: bot.name }, { sessionId: home.sessionId, title: bot.name }))}
      />
      {allPinned.length ? <View style={{ paddingBottom: 6 }}>
        <WorkspaceSectionHeading section="pinned" title={t('Pinned')} count={allPinned.length} collapsed={pinnedCollapsed} onToggle={togglePinned} />
        <CollapsiblePanel open={!pinnedCollapsed} testID="workspace-pinned-panel">
          {allPinned.map((session) => {
            const project = pinnedProject(session)
            if (!project) return null
            const envId = pinnedEnvBySession.get(session.sessionId) ?? null
            const actions = listActionsFor(project, envId)
            return <SwipeSessionRow
              key={`${envId ?? 'local'}:${session.sessionId}`}
              sessionId={session.sessionId}
              title={session.title}
              pinned={session.isPinned ?? true}
              onPress={() => actions.onOpenSession(session)}
              onPin={() => { void actions.onPinSession(session, false) }}
              onSettle={() => { void actions.onSettleSession(session, true) }}
              onDelete={() => { void actions.onDeleteSession(session) }}
            >
              {({ revealed }) => <SessionRowContent
                item={{ session: { ...session, isPinned: true }, child: false, hasChildren: false, collapsed: false }}
                selected={session.sessionId === props.activeSessionId}
                surface="panel"
                revealed={revealed}
                branded
              />}
            </SwipeSessionRow>
          })}
        </CollapsiblePanel>
      </View> : null}

      {props.onOpenDraft && props.onDeleteDraft ? <WorkspaceDrafts
        drafts={props.drafts ?? []}
        activeDraftId={props.activeDraftId}
        collapsed={draftsCollapsed}
        onToggleCollapsed={toggleDrafts}
        onOpenDraft={(draft) => leave(() => props.onOpenDraft!(draft))}
        onDeleteDraft={props.onDeleteDraft}
      /> : null}

      {multiHostVisible ? (
        <View testID="workspace-multi-device-list" onLayout={(event) => measureDeviceList('listTop', event.nativeEvent.layout.y)}>
          {liveEnvironments.map((bucket) => (
            <WorkspaceEnvironmentSection
              key={bucket.environmentId}
              bucket={bucket}
              client={client}
              cache={cache}
              expanded={!collapsedEnvironments.has(bucket.environmentId)}
              onToggle={() => toggleEnvironment(bucket.environmentId)}
              expandedPaths={expandedPaths}
              onToggleProject={toggleProjectPath}
              activeProjectKey={activeProjectKey}
              activeSessionId={props.activeSessionId}
              seedSessions={props.sessions}
              visible={visible}
              listRevision={props.listRevision}
              inputPathSet={combinedInputPaths}
              projectListMaxHeight={deviceListMaxes.get(bucket.environmentId)}
              projectListContentHeight={deviceLayout.contentHeights[bucket.environmentId]}
              onProjectListContentHeight={(height) => measureDeviceContent(bucket.environmentId, height)}
              onRetry={props.onRetryEnvironment ? () => { void props.onRetryEnvironment!(bucket.environmentId) } : undefined}
              onAddProject={() => addProjectFor(bucket.environmentId)}
              onNewSession={() => handleNewSessionOnEnvironment(bucket)}
              onSearch={() => handleSearchEnvironment(bucket)}
              onSetMuted={props.onSetEnvironmentMuted ? (muted) => props.onSetEnvironmentMuted!(bucket.environmentId, muted) : undefined}
              onNewSessionInProject={(envProject) => newSession(envProject.project, envIdOf(envProject))}
              onSearchProject={(envProject) => searchProject(envProject.project, envIdOf(envProject))}
              onFocusEnvironment={() => setFocus(focusEnvironment(bucket.environmentId))}
              onFocusProject={(envProject) => setFocus(focusProject(null, envProject.project.path, bucket.environmentId, envProject.key))}
              onFocusSession={(envProject, session) => setFocus(focusSession(null, envProject.project.path, session.sessionId, bucket.environmentId, envProject.key))}
              listActionsFor={handleEnvProjectActions}
            />
          ))}
          <View testID="workspace-offline-devices" onLayout={(event) => measureDeviceList('offlineHeight', event.nativeEvent.layout.height)}>
            <OfflineEnvironmentsSection
              buckets={offlineEnvironments}
              collapsed={offlineCollapsed}
              onToggle={toggleOffline}
              onFocusEnvironment={(bucket) => setFocus(focusEnvironment(bucket.environmentId))}
              onSetMuted={props.onSetEnvironmentMuted ? (bucket, muted) => props.onSetEnvironmentMuted!(bucket.environmentId, muted) : undefined}
            />
          </View>
        </View>
      ) : (
        <>
          <View style={{ flexDirection: 'row', alignItems: 'center', paddingLeft: 12, paddingRight: 2, paddingBottom: 2 }}>
            <Text style={{ flex: 1, color: colors.mutedForeground, fontSize: 12 }}>{t('Projects')}</Text>
            <IconButton icon={FolderPlus} label="Add project" onPress={() => leave(props.onAddProject)} chrome="plain" color={colors.mutedForeground} />
          </View>
          {!props.projects.length ? <Text style={{ color: colors.mutedForeground, fontSize: 13, padding: 12 }}>{t('No projects yet. Add one to start a session.')}</Text> : null}
          {props.projects.map((project) => <WorkspaceProjectRow
            key={project.path}
            client={client}
            cache={cache}
            project={project}
            expanded={expandedPaths.has(project.path)}
            onToggle={() => toggleProjectPath(project.path)}
            seed={project.path === activeProjectKey ? props.sessions : undefined}
            activeSessionId={props.activeSessionId}
            visible={visible}
            listRevision={props.listRevision}
            onNewSession={() => newSession(project)}
            onSearch={() => searchProject(project)}
            onFocusProject={(targetProject) => setFocus(focusProject(null, targetProject.path, null, targetProject.path))}
            onFocusSession={(session) => setFocus(focusSession(null, project.path, session.sessionId, null, project.path))}
            {...listActionsFor(project)}
          />)}
        </>
      )}
    </ScrollView>
  </>
}
