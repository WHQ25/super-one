import { createContext, useContext, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { useShallow } from 'zustand/react/shallow'
import { toast } from 'sonner'
import { DndContext, closestCenter, PointerSensor, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core'
import { SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { CalendarClock, CircleCheck, CloudOff, Folder, FolderOpen, Pencil, Search, SquarePen, Trash2 } from 'lucide-react'
import type { PinnedSessionEntry, RecentFolder, SessionHistoryEntry } from '@superone/shared/agent-types'
import { IconButton } from '@superone/ui/components/ui/icon-button'
import { ScrollArea } from '@superone/ui/components/ui/scroll-area'
import { cn } from '@superone/ui/lib/utils'
import { AdaptiveContextMenu } from '@/components/AdaptiveContextMenu'
import type { AdaptiveMenuEntry } from '@/lib/native-context-menu'
import { notifyEnvironmentListChanged } from '@/lib/environment-list'
import { checkoutToRecentFolder } from '@/lib/multi-host/checkout-folder'
import { environmentSections, groupCheckoutsByRepo, sortProjectGroups, type EnvironmentSection } from '@/lib/multi-host/group-projects'
import { projectHoverFolders } from '@/lib/multi-host/project-hover'
import { presenterFor } from '@/lib/multi-host/session-hover'
import type { EnvironmentBucket, HostCheckout, SidebarGroupBy, SidebarSort } from '@/lib/multi-host/types'
import { environmentUnreachable } from '@/lib/multi-host/unreachable-error'
import { openCreateAutomation } from '@/lib/automation-composer-actions'
import { ProjectHistoryList } from '@/components/sidebar/ProjectHistoryList'
import { ProjectSidebarRow } from '@/components/sidebar/ProjectSidebarRow'
import { countEnvironmentAttentionSessions, inputProjectPathKey } from '@/components/sidebar/session-state-utils'
import { useChatStore } from '@/stores/chat'
import { useGlobalSearchStore } from '@/stores/global-search'
import { hasFailedFirstSend } from '@/stores/chat-store/helpers/session-liveness'
import { parseRemoteProjectKey } from '@superone/shared/remote-resource-key'
import { CloningProjectRow } from '@/components/sidebar/CloningProjectRow'
import { useBackgroundCloneStore } from '@/stores/background-clones'
import { SidebarCollapse, SidebarHeightMorph } from '@/components/sidebar/SidebarCollapse'
import { SidebarSectionLabel } from '@/components/sidebar/SidebarSectionLabel'
import { foldProjectSettled, useSidebarSectionCollapsed } from '@/components/sidebar/sidebar-section-collapse'
import { ProjectHoverCard } from '@/components/sidebar/multi-host/ProjectHoverCard'
import { SessionHoverCardTrigger, sidebarHoverCardRowClass } from '@/components/sidebar/multi-host/SessionHoverCard'
import { SidebarHoverChevron, sidebarRowActionsClass } from '@/components/sidebar/hover-disclosure'
import { EnvironmentSectionHeader } from './EnvironmentSectionHeader'
import { focusEnvironment } from '@/stores/sidebar-focus'
import { chainSessionListWheel, heightSections, multiHostProjectListMaxHeights, SESSION_LIST_SCROLL_CLASS, type MultiHostHeights, type MultiHostSectionMeasure, type ProjectFocusListMax } from '@/components/sidebar/session-list-scroll'

export const MultiHostListMountContext = createContext<(() => void) | null>(null)

type EnvironmentDragHandle = ReturnType<typeof useSortable>['listeners']

/**
 * The scroll pins a copy of the top header over the real one, which it hides.
 * The copy starts the drag its section owns, and the pin steps aside while one runs.
 */
export interface EnvironmentDragBridge {
  /** Pointer listeners of each sortable section, read when a press lands. */
  handles: Map<string, NonNullable<EnvironmentDragHandle>>
  onDraggingChange: (environmentId: string | null) => void
}
export const EnvironmentDragBridgeContext = createContext<EnvironmentDragBridge | null>(null)

const EMPTY_SESSIONS: SessionHistoryEntry[] = []
const EMPTY_SETTLED_SESSIONS: PinnedSessionEntry[] = []

export interface MultiHostProjectListProps {
  environments: EnvironmentBucket[]
  groupBy: SidebarGroupBy
  sort: SidebarSort
  expandedProjectKeys: Set<string>
  collapsedEnvironmentIds: string[]
  folderSessions: Record<string, SessionHistoryEntry[]>
  /** folder path → the active list has another page below the rows already shown. */
  sessionsHasMore?: Record<string, boolean>
  /** Scroll near the bottom of one project's active list loads its next page. */
  onLoadMoreSessions?: (folderPath: string) => void | Promise<void>
  /** folder path → parent id → children already loaded for that parent. */
  childSessions?: Record<string, Record<string, SessionHistoryEntry[]>>
  /** folder path → parent id → that child list has another page. */
  childSessionsHasMore?: Record<string, Record<string, boolean>>
  onLoadChildSessions?: (folderPath: string, parentSessionId: string) => void | Promise<void>
  onLoadMoreChildSessions?: (folderPath: string, parentSessionId: string) => void | Promise<void>
  /** Finished sessions across the loaded hosts. Each project keeps its own folder. */
  settledSessions?: PinnedSessionEntry[]
  /** folder path → another settled page is waiting below the rows already shown. */
  settledHasMore?: Record<string, boolean>
  /** folder path → settled sessions in that project, including pages not loaded yet. */
  settledCounts?: Record<string, number>
  onLoadMoreSettled?: (folderPath: string) => void | Promise<void>
  loadingFolders: Record<string, boolean>
  openingSession: { folderPath: string; sessionId: string } | null
  onToggleProject: (folderPath: string) => void
  onToggleEnvironment: (environmentId: string) => void
  /** Environment mode: dragging a header moves `activeId` to `overId`'s place. Absent leaves the order fixed. */
  onMoveEnvironment?: (activeId: string, overId: string) => void
  onSwitchSession: (folderPath: string, sessionId: string, options?: { revealProject?: boolean }) => void
  onPinSession: (sessionId: string, pinned: boolean, folderPath: string) => void
  onSettleSession: (sessionId: string, settled: boolean, folderPath: string) => void
  onRenameSession: (target: { sessionId: string; title: string; folderPath: string }) => void
  onDeleteSession: (target: { sessionId: string; title: string; folderPath: string; provider: import('@superone/shared/agent-types').HarnessId }) => void
  onEditProject: (folder: RecentFolder) => void
  onRemoveProject: (folder: RecentFolder) => void
  onNewSession: (folderPath: string) => void
  onSettleAllIdleSessions?: (folderPaths: string | readonly string[]) => void
  onRefreshEnvironment: (connectionId: string) => void
  onToggleConnection: (connectionId: string, connection: EnvironmentBucket['connection']) => void
  onAddProject: (connectionId: string) => void
  connectionBusyId: string | null
  refreshingConnectionId: string | null
  /** connectionId → sentence for the leading spinner while that node's CLI installs. */
  upgradingLabels?: Readonly<Record<string, string>>
  /** In-flow names hidden while the unpainted pin shows them. */
  obscuredEnvironmentIds?: readonly string[]
  /**
   * Measured height of the multi-host scrollport. Unmeasured stays on `max-h-64`.
   * The scroll frame passes this; other callers leave it unset.
   */
  paneHeight?: number
  sectionSizes?: ReadonlyMap<string, MultiHostSectionMeasure>
  environmentHeights?: MultiHostHeights | null
  /** Focus mode: one environment's projects, with no environment header of their own. */
  flat?: boolean
}

function preferredCheckout(checkouts: HostCheckout[]): HostCheckout {
  const local = checkouts.find((checkout) => checkout.connectionId === 'local')
  if (local) return local
  return checkouts.reduce((best, checkout) => (checkout.lastOpened > best.lastOpened ? checkout : best))
}

function ProjectLoadError({
  bucket,
  className,
  showLabel = false,
  onRetry,
}: {
  bucket: EnvironmentBucket
  className: string
  showLabel?: boolean
  onRetry: (connectionId: string) => void
}) {
  const { t } = useTranslation()
  const retry = t('sidebar.environmentSection.loadFailed')
  return (
    <button
      type="button"
      className={className}
      title={bucket.projectsError ?? undefined}
      onClick={() => onRetry(bucket.connectionId)}
    >
      {showLabel ? `${bucket.label}: ${retry}` : retry}
    </button>
  )
}

type EnvironmentHeights = { projectMax?: ProjectFocusListMax; sessionMaxes: Map<string, number> }

/** The heights each environment last had while open, kept while it folds shut. */
class FrozenEnvironmentHeights {
  private readonly byEnvironment = new Map<string, EnvironmentHeights>()

  get(environmentId: string): EnvironmentHeights | undefined {
    return this.byEnvironment.get(environmentId)
  }

  set(environmentId: string, heights: EnvironmentHeights): void {
    this.byEnvironment.set(environmentId, heights)
  }
}

export function MultiHostProjectList(props: MultiHostProjectListProps) {
  const { t } = useTranslation()
  const {
    environments, groupBy, sort, expandedProjectKeys, collapsedEnvironmentIds,
  } = props
  const collapsedIds = new Set(collapsedEnvironmentIds)
  const [frozenEnvironmentHeights] = useState(() => new FrozenEnvironmentHeights())
  // A press that moves 5px drags the environment; anything shorter stays a click.
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }))
  const dragBridge = useContext(EnvironmentDragBridgeContext)
  const backgroundCloneTasks = useBackgroundCloneStore((s) => s.tasks).filter((task) => task.backgrounded)
  const inputPaths = useChatStore((state) => inputProjectPathKey(state.projectSessions))
  const inputPathSet = useMemo(() => new Set(inputPaths ? inputPaths.split('\n') : []), [inputPaths])

  const environmentHeights = props.environmentHeights !== undefined
    ? props.environmentHeights
    : groupBy === 'environment' && !props.flat && props.sectionSizes
      ? multiHostProjectListMaxHeights(
          heightSections(environments, sort, collapsedIds, props.sectionSizes),
          props.paneHeight ?? 0,
        )
      : null

  const checkoutRow = (
    checkout: HostCheckout,
    bucket: EnvironmentBucket,
    name?: string,
    sessionsOnly = false,
    forceCollapsed = false,
    frozenSessionMax?: number,
  ) => {
    const folder = checkoutToRecentFolder(checkout, name)
    return (
      <ProjectSidebarRow
        key={checkout.pathKey}
        folder={folder}
        sessionsOnly={sessionsOnly}
        isExpanded={forceCollapsed ? false : expandedProjectKeys.has(checkout.pathKey)}
        onToggleExpand={forceCollapsed ? () => props.onToggleEnvironment(bucket.environmentId) : props.onToggleProject}
        sessionListMaxHeight={forceCollapsed ? undefined : (frozenSessionMax ?? environmentHeights?.sessions.get(checkout.pathKey))}
        sessions={props.folderSessions[checkout.pathKey] ?? EMPTY_SESSIONS}
        sessionsHasMore={props.sessionsHasMore?.[checkout.pathKey] ?? false}
        onLoadMoreSessions={props.onLoadMoreSessions}
        childSessions={props.childSessions?.[checkout.pathKey]}
        childSessionsHasMore={props.childSessionsHasMore?.[checkout.pathKey]}
        onLoadChildSessions={props.onLoadChildSessions}
        onLoadMoreChildSessions={props.onLoadMoreChildSessions}
        settledSessions={props.settledSessions ?? EMPTY_SETTLED_SESSIONS}
        settledHasMore={props.settledHasMore?.[checkout.pathKey] ?? false}
        settledCount={props.settledCounts?.[checkout.pathKey]}
        onLoadMoreSettled={props.onLoadMoreSettled}
        sessionsLoading={props.loadingFolders[checkout.pathKey] === true}
        openingSessionId={props.openingSession?.folderPath === checkout.pathKey ? props.openingSession.sessionId : null}
        onSwitchSession={props.onSwitchSession}
        onPinSession={props.onPinSession}
        onSettleSession={props.onSettleSession}
        onEditProject={props.onEditProject}
        onRemoveProject={props.onRemoveProject}
        onRenameSession={props.onRenameSession}
        onDeleteSession={props.onDeleteSession}
        onNewSession={props.onNewSession}
        onSettleAllIdleSessions={props.onSettleAllIdleSessions}
        offline={bucket.connection === 'offline'}
        repoIdentity={checkout.repoIdentity}
        sessionPresentation={presenterFor(bucket, folder.name, folder.path, checkout.repoIdentity)}
        focusEnvironmentId={bucket.environmentId}
      />
    )
  }

  // A disconnected node can return an empty project catalog. The failed turn
  // is still held by this window, so keep its session reachable until the
  // ordinary project list can render it again.
  const failedPaths = useChatStore(useShallow(state => Object.keys(state.projectSessions).filter(path =>
    Object.values(state.projectSessions[path]._sessions).some(session => !session._sideChatParentId && hasFailedFirstSend(session)),
  )))
  const unlistedRows = failedPaths.map(path => {
    const remote = parseRemoteProjectKey(path)
    const bucket = remote && props.environments.find(host => host.connectionId === remote.connectionId)
    if (!bucket) return null
    const hiddenHost = bucket.connection === 'offline' && props.groupBy === 'environment' && !props.flat
    if (!hiddenHost && bucket.checkouts.some(checkout => checkout.pathKey === path)) return null
    return <ProjectSidebarRow key={path}
      folder={{ path, name: remote.path, id: '', addedAt: '', lastOpened: '' }}
      isExpanded={false} sessionsOnly offline={bucket.connection === 'offline'} sessions={EMPTY_SESSIONS}
      onSwitchSession={props.onSwitchSession} onPinSession={props.onPinSession}
      onSettleSession={props.onSettleSession} onRenameSession={props.onRenameSession}
      onDeleteSession={props.onDeleteSession} onToggleExpand={props.onToggleProject}
      onEditProject={props.onEditProject} onRemoveProject={props.onRemoveProject} onNewSession={props.onNewSession} />
  }).filter(row => row !== null)

  if (props.flat) {
    const sections = environmentSections(environments, sort)
    return (
      <div className="flex w-0 min-w-full flex-col px-2 pb-1.5 [&>*]:min-w-0">
        {unlistedRows}
        {sections.map(({ bucket, checkouts }) => {
          const cloningTasks = backgroundCloneTasks.filter((task) => task.connectionId === bucket.connectionId)
          return (
          <div key={bucket.environmentId} data-environment-id={bucket.environmentId}>
            {bucket.projectsStatus === 'loading' && checkouts.length === 0 && cloningTasks.length === 0 && (
              <div className="px-2.5 py-2 text-xs text-sidebar-foreground/70">{t('common.loading')}</div>
            )}
            {bucket.projectsStatus === 'error' && checkouts.length === 0 && cloningTasks.length === 0 && !environmentUnreachable(bucket) && (
              <ProjectLoadError
                bucket={bucket}
                className="px-2.5 py-2 text-left text-xs text-sidebar-foreground/70"
                onRetry={props.onRefreshEnvironment}
              />
            )}
            {checkouts.length === 0 && cloningTasks.length === 0 && bucket.projectsStatus !== 'loading' && bucket.projectsStatus !== 'error' && (
              <div className="px-2.5 py-2 text-xs text-sidebar-foreground/70">{t('sidebar.environmentSection.empty')}</div>
            )}
            {cloningTasks.map((task) => (
              <CloningProjectRow key={task.cloneId} name={task.directoryName} progress={task.progress} />
            ))}
            {checkouts.map((checkout) => checkoutRow(checkout, bucket))}
          </div>
          )
        })}
        {sections.length === 0 && unlistedRows.length === 0 && (
          <div className="px-2.5 py-2 text-xs text-sidebar-foreground/70">{t('sidebar.environmentSection.empty')}</div>
        )}
      </div>
    )
  }

  if (groupBy === 'environment') {
    const sections = environmentSections(environments, sort).filter((section) => section.bucket.connection !== 'offline')
    const onMoveEnvironment = props.onMoveEnvironment
    const sortable = !!onMoveEnvironment && sections.length > 1
    const handleDragEnd = ({ active, over }: DragEndEvent) => {
      if (over && active.id !== over.id) onMoveEnvironment?.(String(active.id), String(over.id))
    }
    return (
      <div className="flex w-0 min-w-full flex-col px-2 pb-1.5 [&>*]:min-w-0">
        {unlistedRows}
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragStart={({ active }) => dragBridge?.onDraggingChange(String(active.id))}
          onDragEnd={(event) => {
            dragBridge?.onDraggingChange(null)
            handleDragEnd(event)
          }}
          onDragCancel={() => dragBridge?.onDraggingChange(null)}
        >
        <SortableContext items={sections.map((section) => section.bucket.environmentId)} strategy={verticalListSortingStrategy}>
        {sections.map(({ bucket, checkouts }) => {
          const collapsed = collapsedEnvironmentIds.includes(bucket.environmentId)
          const frozen = collapsed ? frozenEnvironmentHeights.get(bucket.environmentId) : undefined
          const projectMax = collapsed ? frozen?.projectMax : environmentHeights?.projects.get(bucket.environmentId)
          if (!collapsed && environmentHeights) {
            const sessionMaxes = new Map<string, number>()
            for (const checkout of checkouts) {
              const sessionMax = environmentHeights.sessions.get(checkout.pathKey)
              if (sessionMax != null) sessionMaxes.set(checkout.pathKey, sessionMax)
            }
            frozenEnvironmentHeights.set(bucket.environmentId, { projectMax, sessionMaxes })
          }
          const cloningTasks = backgroundCloneTasks.filter((task) => task.connectionId === bucket.connectionId)
          const quiet = environmentUnreachable(bucket)
          const pierced: HostCheckout[] = []
          if (collapsed) {
            for (const checkout of checkouts) {
              if (inputPathSet.has(checkout.pathKey)) pierced.push(checkout)
            }
          }
          return (
            <SortableEnvironmentSection key={bucket.environmentId} environmentId={bucket.environmentId} disabled={!sortable}>
              {(dragHandle) => (<>
              <EnvironmentHeader
                bucket={bucket}
                dragHandle={dragHandle}
                expanded={!collapsed}
                connectionBusy={props.connectionBusyId === bucket.connectionId}
                onToggle={() => props.onToggleEnvironment(bucket.environmentId)}
                onRefresh={() => props.onRefreshEnvironment(bucket.connectionId)}
                onToggleConnection={() => props.onToggleConnection(bucket.connectionId, bucket.connection)}
                onAddProject={() => props.onAddProject(bucket.connectionId)}
                obscured={props.obscuredEnvironmentIds?.includes(bucket.environmentId) ?? false}
                upgradingLabel={props.upgradingLabels?.[bucket.connectionId]}
                folderSessions={props.folderSessions}
                childSessions={props.childSessions}
              />
              {/* A dead socket has nothing to list. Refresh and disconnect stay on the header. */}
              {!quiet && (
              <div className="pl-1">
                {/* Projects sit one step inside their environment. The fold keeps
                    the list mounted until the close eases out, and hides that
                    copy while a prompt is drawn beside it. */}
                <SidebarCollapse open={!collapsed} unmountClosed className={pierced.length > 0 ? 'invisible' : undefined}>
                  <EnvironmentProjectScroll maxHeight={projectMax?.kind === 'px' ? projectMax.maxHeight : undefined}>
                    {bucket.projectsStatus === 'loading' && checkouts.length === 0 && cloningTasks.length === 0 && (
                      <div className="px-2.5 py-2 text-xs text-sidebar-foreground/70">{t('common.loading')}</div>
                    )}
                    {bucket.projectsStatus === 'error' && checkouts.length === 0 && cloningTasks.length === 0 && (
                      <ProjectLoadError
                        bucket={bucket}
                        className="px-2.5 py-2 text-left text-xs text-sidebar-foreground/70"
                        onRetry={props.onRefreshEnvironment}
                      />
                    )}
                    {bucket.projectsStatus === 'ready' && checkouts.length === 0 && cloningTasks.length === 0 && (
                      <div className="px-2.5 py-2 text-xs text-sidebar-foreground/70">{t('sidebar.environmentSection.empty')}</div>
                    )}
                    {cloningTasks.map((task) => (
                      <CloningProjectRow key={task.cloneId} name={task.directoryName} progress={task.progress} />
                    ))}
                    {checkouts.map((checkout) => checkoutRow(
                      checkout,
                      bucket,
                      undefined,
                      false,
                      false,
                      collapsed ? frozen?.sessionMaxes.get(checkout.pathKey) : undefined,
                    ))}
                  </EnvironmentProjectScroll>
                </SidebarCollapse>
                {pierced.map((checkout) => checkoutRow(checkout, bucket, undefined, false, true))}
              </div>
              )}
              </>)}
            </SortableEnvironmentSection>
          )
        })}
        </SortableContext>
        </DndContext>
      </div>
    )
  }

  const groups = sortProjectGroups(
    groupCheckoutsByRepo(environments.flatMap((bucket) => bucket.checkouts)),
    sort,
  )
  const errors = environments.filter((bucket) => bucket.projectsStatus === 'error' && !environmentUnreachable(bucket))
  return (
    <div className="flex w-0 min-w-full flex-col px-2 pb-1.5 [&>*]:min-w-0">
      {unlistedRows}
      {errors.map((bucket) => (
        <ProjectLoadError
          key={bucket.environmentId}
          bucket={bucket}
          className="px-2 py-1 text-left text-[11px] text-sidebar-foreground/70"
          showLabel
          onRetry={props.onRefreshEnvironment}
        />
      ))}
      {backgroundCloneTasks.map((task) => (
        <CloningProjectRow key={task.cloneId} name={task.directoryName} progress={task.progress} />
      ))}
      {groups.map((group) => {
        if (group.checkouts.length === 1) {
          const checkout = group.checkouts[0]!
          const bucket = environments.find((item) => item.environmentId === checkout.environmentId)
          if (!bucket) return null
          return checkoutRow(checkout, bucket)
        }
        const groupKey = `group:${group.key}`
        const allOffline = group.checkouts.every((checkout) => (
          environments.find((item) => item.environmentId === checkout.environmentId)?.connection === 'offline'
        ))
        const open = !allOffline && expandedProjectKeys.has(groupKey)
        const loadingAny = group.checkouts.some((checkout) => props.loadingFolders[checkout.pathKey] === true)
        const settled = props.settledSessions ?? EMPTY_SETTLED_SESSIONS
        const anySessions = group.checkouts.some((checkout) => (props.folderSessions[checkout.pathKey]?.length ?? 0) > 0)
        const anySettled = group.checkouts.some((checkout) => settled.some((session) => session.folderPath === checkout.pathKey))
        const target = preferredCheckout(group.checkouts)
        return (
          <RepoGroupHeader
            key={group.key}
            name={group.name}
            open={open}
            locked={allOffline}
            checkouts={group.checkouts}
            environments={environments}
            onToggle={() => {
              if (allOffline) return
              props.onToggleProject(groupKey)
              if (!open) {
                for (const checkout of group.checkouts) {
                  if (!expandedProjectKeys.has(checkout.pathKey)) props.onToggleProject(checkout.pathKey)
                }
              } else {
                // Checkout rows unmount while their own expand key stays set.
                for (const checkout of group.checkouts) foldProjectSettled(checkout.pathKey)
              }
            }}
            onNewSession={() => props.onNewSession(target.pathKey)}
            onSettleAllIdleSessions={props.onSettleAllIdleSessions}
            onEdit={props.onEditProject}
            onRemove={props.onRemoveProject}
            onSwitchSession={props.onSwitchSession}
            onPinSession={props.onPinSession}
            onSettleSession={props.onSettleSession}
            onRenameSession={props.onRenameSession}
            onDeleteSession={props.onDeleteSession}
            openingSessionId={props.openingSession?.folderPath === target.pathKey ? props.openingSession.sessionId : null}
            initialSessions={props.folderSessions[target.pathKey]}
          >
            {group.checkouts.map((checkout) => {
              const bucket = environments.find((item) => item.environmentId === checkout.environmentId)
              if (!bucket) return null
              return checkoutRow(checkout, bucket, undefined, true)
            })}
            {!loadingAny && !anySessions && !anySettled && (
              <div className="px-2.5 py-1.5 text-[11px] text-sidebar-foreground/70">{t('sidebar.contextMenu.noSessions')}</div>
            )}
          </RepoGroupHeader>
        )
      })}
      {groups.length === 0 && errors.length === 0 && unlistedRows.length === 0 && (
        <div className="flex flex-1 items-center justify-center p-4 text-xs text-sidebar-foreground/70">
          {t('sidebar.empty')}
        </div>
      )}
    </div>
  )
}

/**
 * Offline hosts, anchored under the host scroll. Opening the heading grows
 * the block upward. The host list uses the same `max-h-64` as one project's
 * Settled list outside focus.
 */
export function OfflineEnvironmentGroup({
  sections,
  obscuredEnvironmentIds,
  connectionBusyId,
  upgradingLabels,
  onRefreshEnvironment,
  onToggleConnection,
  onAddProject,
}: {
  sections: readonly EnvironmentSection[]
  sort: SidebarSort
  obscuredEnvironmentIds?: readonly string[]
  refreshingConnectionId: string | null
  connectionBusyId: string | null
  upgradingLabels?: Readonly<Record<string, string>>
  onRefreshEnvironment: (connectionId: string) => void
  onToggleConnection: (connectionId: string, connection: EnvironmentBucket['connection']) => void
  onAddProject: (connectionId: string) => void
}) {
  const { t } = useTranslation()
  const [collapsed, toggle] = useSidebarSectionCollapsed('offline')
  const panelId = useId()
  const viewportRef = useRef<HTMLDivElement>(null)
  return (
    <div data-offline-environment-group="" className="flex shrink-0 flex-col px-2 pb-0.5">
      <SidebarSectionLabel
        section="offline"
        count={sections.length}
        countTone="plain"
        collapsed={collapsed}
        onToggle={toggle}
        controlsId={panelId}
        chevronWhenExpanded
        icon={<CloudOff className="text-sidebar-foreground/45" />}
      >
        {t('sidebar.offlineEnvironments')}
      </SidebarSectionLabel>
      <SidebarCollapse id={panelId} open={!collapsed} unmountClosed>
        <ScrollArea
          type="scroll"
          edgeFade
          data-offline-environment-list=""
          viewportRef={viewportRef}
          className={SESSION_LIST_SCROLL_CLASS}
          onWheel={(event) => {
            if (viewportRef.current) chainSessionListWheel(viewportRef.current, event)
          }}
        >
          {sections.map(({ bucket }) => (
            <div key={bucket.environmentId} data-environment-id={bucket.environmentId}>
              <EnvironmentHeader
                bucket={bucket}
                expanded={false}
                connectionBusy={connectionBusyId === bucket.connectionId}
                onToggle={() => {}}
                onRefresh={() => onRefreshEnvironment(bucket.connectionId)}
                onToggleConnection={() => onToggleConnection(bucket.connectionId, bucket.connection)}
                onAddProject={() => onAddProject(bucket.connectionId)}
                obscured={obscuredEnvironmentIds?.includes(bucket.environmentId) ?? false}
                upgradingLabel={upgradingLabels?.[bucket.connectionId]}
              />
            </div>
          ))}
        </ScrollArea>
      </SidebarCollapse>
    </div>
  )
}

function EnvironmentProjectScroll({ children, maxHeight }: { children: ReactNode; maxHeight?: number }) {
  const viewportRef = useRef<HTMLDivElement>(null)
  const onMount = useContext(MultiHostListMountContext)
  const onMountRef = useRef(onMount)
  // Declared first so the mount callback below already sees the latest value.
  useLayoutEffect(() => {
    onMountRef.current = onMount
  })
  useLayoutEffect(() => {
    onMountRef.current?.()
  }, [])
  return (
    <ScrollArea
      type="scroll"
      edgeFade
      data-environment-project-list=""
      className={SESSION_LIST_SCROLL_CLASS}
      style={maxHeight != null ? { maxHeight } : undefined}
      viewportRef={viewportRef}
      onWheel={(event) => {
        if (viewportRef.current) chainSessionListWheel(viewportRef.current, event)
      }}
    >
      {children}
    </ScrollArea>
  )
}

/** One environment in environment mode. Its header row is the drag handle. */
function SortableEnvironmentSection({ environmentId, disabled, children }: {
  environmentId: string
  disabled: boolean
  children: (dragHandle: EnvironmentDragHandle) => ReactNode
}) {
  const { listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: environmentId, disabled })
  const bridge = useContext(EnvironmentDragBridgeContext)
  useLayoutEffect(() => {
    if (!bridge || disabled || !listeners) return
    bridge.handles.set(environmentId, listeners)
    return () => {
      if (bridge.handles.get(environmentId) === listeners) bridge.handles.delete(environmentId)
    }
  }, [bridge, disabled, environmentId, listeners])
  return (
    <div
      ref={setNodeRef}
      data-environment-id={environmentId}
      data-dragging={isDragging || undefined}
      style={{ transform: CSS.Transform.toString(transform ? { ...transform, x: 0 } : null), transition }}
      className={cn(isDragging && 'relative z-10 opacity-80')}
    >
      {children(disabled ? undefined : listeners)}
    </div>
  )
}

async function renameEnvironment(connectionId: string, name: string): Promise<void> {
  try {
    await window.environment.rename(connectionId, name)
    notifyEnvironmentListChanged(connectionId)
  } catch (err) {
    toast.error(err instanceof Error ? err.message : String(err))
    throw err
  }
}

export function EnvironmentHeader({
  bucket, expanded, connectionBusy, onToggle, onRefresh, onToggleConnection, onAddProject, obscured = false, upgradingLabel, folderSessions, childSessions, dragHandle,
}: {
  bucket: EnvironmentBucket
  /** Pointer listeners that let the header row drag its environment to a new place. */
  dragHandle?: EnvironmentDragHandle
  expanded: boolean
  connectionBusy: boolean
  onToggle: () => void
  onRefresh: () => void
  onToggleConnection: () => void
  onAddProject: () => void
  obscured?: boolean
  /** Sentence announced by the leading spinner while this node's CLI installs. */
  upgradingLabel?: string
  folderSessions?: Record<string, SessionHistoryEntry[]>
  childSessions?: Record<string, Record<string, SessionHistoryEntry[]>>
}) {
  const attentionCount = useChatStore((state) =>
    expanded
      ? 0
      : countEnvironmentAttentionSessions(
          state.projectSessions,
          bucket.checkouts,
          folderSessions,
          childSessions,
        ),
  )
  return (
    <EnvironmentSectionHeader
      label={bucket.label}
      kind={bucket.kind}
      connection={bucket.connection}
      path={bucket.path}
      expanded={expanded}
      projectsStatus={bucket.projectsStatus}
      projectsError={bucket.projectsError}
      connectionBusy={connectionBusy}
      onToggle={onToggle}
      onRefresh={bucket.kind === 'local' ? undefined : onRefresh}
      onToggleConnection={bucket.kind === 'local' ? undefined : onToggleConnection}
      onAddProject={onAddProject}
      onSearch={() => useGlobalSearchStore.getState().openSearch({
        scope: 'all',
        environmentId: bucket.connectionId,
        projectPath: 'all',
      })}
      obscured={obscured}
      connectionId={bucket.connectionId}
      projectCount={bucket.projectsStatus === 'ready' ? bucket.checkouts.length : null}
      onRename={(name) => renameEnvironment(bucket.connectionId, name)}
      onEnterFocus={() => focusEnvironment(bucket.environmentId)}
      upgradingLabel={upgradingLabel}
      attentionCount={attentionCount}
      dragHandle={dragHandle}
    />
  )
}

function RepoGroupHeader({
  name, open, locked = false, checkouts, environments,
  onToggle, onNewSession, onSettleAllIdleSessions, onEdit, onRemove,
  onSwitchSession, onPinSession, onSettleSession, onRenameSession, onDeleteSession,
  openingSessionId, initialSessions, children,
}: {
  name: string
  open: boolean
  /** Every checkout's environment is offline, so the group has nothing to open. */
  locked?: boolean
  checkouts: HostCheckout[]
  environments: EnvironmentBucket[]
  onToggle: () => void
  onNewSession: () => void
  onSettleAllIdleSessions?: MultiHostProjectListProps['onSettleAllIdleSessions']
  onEdit: (folder: RecentFolder) => void
  onRemove: (folder: RecentFolder) => void
  onSwitchSession: MultiHostProjectListProps['onSwitchSession']
  onPinSession: MultiHostProjectListProps['onPinSession']
  onSettleSession: MultiHostProjectListProps['onSettleSession']
  onRenameSession: MultiHostProjectListProps['onRenameSession']
  onDeleteSession: MultiHostProjectListProps['onDeleteSession']
  openingSessionId: string | null
  initialSessions: SessionHistoryEntry[] | undefined
  children: ReactNode
}) {
  const { t } = useTranslation()
  const [history, setHistory] = useState(false)
  const target = preferredCheckout(checkouts)
  const targetLabel = (checkout: HostCheckout) => {
    const bucket = environments.find((item) => item.environmentId === checkout.environmentId)
    return t('sidebar.actionTarget', { environment: bucket?.label ?? checkout.connectionId, path: checkout.hostPath })
  }
  const localCheckouts = checkouts.filter((checkout) => checkout.connectionId === 'local' && !checkout.missing)
  const onlineCheckoutPaths = checkouts
    .filter((checkout) => {
      if (checkout.missing) return false
      const bucket = environments.find((item) => item.environmentId === checkout.environmentId)
      return bucket?.connection !== 'offline'
    })
    .map((checkout) => checkout.pathKey)
  const openCheckout = (checkout: HostCheckout) => window.app.showInFolder(checkout.hostPath, '')
  const items: AdaptiveMenuEntry[] = [
    ...(!locked && onSettleAllIdleSessions && onlineCheckoutPaths.length > 0
      ? [{
          kind: 'item' as const,
          id: 'settle-all-idle',
          label: t('sidebar.contextMenu.settleAllIdleSessions'),
          icon: CircleCheck,
          onSelect: () => onSettleAllIdleSessions(onlineCheckoutPaths),
        }]
      : []),
    {
      kind: 'submenu',
      id: 'edit-project',
      label: t('sidebar.contextMenu.editProject'),
      icon: Pencil,
      items: checkouts.map((checkout) => ({
        kind: 'item' as const,
        id: `edit-${checkout.environmentId}-${checkout.projectId}`,
        label: targetLabel(checkout),
        onSelect: () => onEdit(checkoutToRecentFolder(checkout)),
      })),
    },
    ...(localCheckouts.length === 1
      ? [{
          kind: 'item' as const,
          id: 'open-folder',
          label: t('sidebar.contextMenu.openFolder'),
          icon: FolderOpen,
          onSelect: () => openCheckout(localCheckouts[0]!),
        }]
      : localCheckouts.length > 1
        ? [{
            kind: 'submenu' as const,
            id: 'open-folder',
            label: t('sidebar.contextMenu.openFolder'),
            icon: FolderOpen,
            items: localCheckouts.map((checkout) => ({
              kind: 'item' as const,
              id: `open-${checkout.environmentId}-${checkout.projectId}`,
              label: targetLabel(checkout),
              onSelect: () => openCheckout(checkout),
            })),
          }]
        : []),
    {
      kind: 'submenu',
      id: 'remove-project',
      label: t('sidebar.contextMenu.removeProject'),
      icon: Trash2,
      items: checkouts.map((checkout) => ({
        kind: 'item' as const,
        id: `remove-${checkout.environmentId}-${checkout.projectId}`,
        label: targetLabel(checkout),
        destructive: true,
        onSelect: () => onRemove(checkoutToRecentFolder(checkout)),
      })),
    },
  ]
  const localFolderPaths = new Set(
    localCheckouts.flatMap((checkout) => [checkout.hostPath, ...(checkout.extraDirs ?? [])]),
  )
  const hoverFolders = projectHoverFolders(
    target.hostPath,
    checkouts.flatMap((checkout) => [checkout.hostPath, ...(checkout.extraDirs ?? [])].filter((path) => path !== target.hostPath)),
  ).map((folder) => ({ ...folder, openable: localFolderPaths.has(folder.path) }))
  return (
    <div>
      <ProjectHoverCard
        name={name}
        repoIdentity={target.repoIdentity}
        folders={hoverFolders}
        sessionPaths={checkouts.map((checkout) => checkout.pathKey)}
        offline={locked}
        onEdit={checkouts.length === 1 ? () => onEdit(checkoutToRecentFolder(target)) : undefined}
        edits={checkouts.length > 1 ? checkouts.map((checkout) => ({
          id: `${checkout.environmentId}-${checkout.projectId}`,
          label: targetLabel(checkout),
          onSelect: () => onEdit(checkoutToRecentFolder(checkout)),
        })) : undefined}
      >
      <AdaptiveContextMenu items={items} contentClassName="w-56">
        <SessionHoverCardTrigger>
        <div className={cn('group flex h-9 w-full items-center overflow-hidden rounded-md pl-2.5 pr-1.5 transition-colors', locked ? 'cursor-default opacity-60' : sidebarHoverCardRowClass)}>
          {locked ? (
            <div className="flex min-w-0 flex-1 items-center text-left">
              <SidebarHoverChevron
                expanded={false}
                locked
                glyph={<Folder className="size-4 shrink-0 text-sidebar-foreground/70" />}
              />
              <span className="ml-2 min-w-0 truncate text-md">{name}</span>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => {
                if (history) setHistory(false)
                onToggle()
              }}
              className="flex min-w-0 flex-1 items-center text-left"
            >
              <SidebarHoverChevron
                expanded={open}
                glyph={open
                  ? <FolderOpen className="size-4 shrink-0 text-sidebar-foreground/70" />
                  : <Folder className="size-4 shrink-0 text-sidebar-foreground/70" />}
              />
              <span className="ml-2 min-w-0 truncate text-md">{name}</span>
            </button>
          )}
          {!locked && (
          <div
            data-slot="project-row-actions"
            className={sidebarRowActionsClass}
          >
            <IconButton
              size="sm"
              variant="nested"
              aria-label={t('sidebar.contextMenu.searchSessions')}
              onClick={(event) => {
                event.stopPropagation()
                useGlobalSearchStore.getState().openSearch({
                  scope: 'all',
                  environmentId: target.connectionId,
                  projectPath: target.pathKey,
                })
              }}
            >
              <Search />
            </IconButton>
            <IconButton
              size="sm"
              variant="nested"
              aria-label={t('tooltips.newAutomation')}
              onClick={(event) => {
                event.stopPropagation()
                void openCreateAutomation({ projectPath: target.pathKey })
              }}
            >
              <CalendarClock />
            </IconButton>
            <IconButton
              size="sm"
              variant="nested"
              aria-label={t('tooltips.newSession')}
              onClick={(event) => {
                event.stopPropagation()
                onNewSession()
              }}
            >
              <SquarePen />
            </IconButton>
          </div>
          )}
        </div>
        </SessionHoverCardTrigger>
      </AdaptiveContextMenu>
      </ProjectHoverCard>
      <div className="pl-1">
        <SidebarHeightMorph morphKey={history}>
        {!locked && history ? (
          <ProjectHistoryList
            folderPath={target.pathKey}
            initialSessions={initialSessions}
            openingSessionId={openingSessionId}
            onClose={() => setHistory(false)}
            onSwitchSession={onSwitchSession}
            onPinSession={onPinSession}
            onSettleSession={onSettleSession}
            onRenameSession={onRenameSession}
            onDeleteSession={onDeleteSession}
          />
        ) : (
          <SidebarCollapse open={open && !locked} unmountClosed>
            {children}
          </SidebarCollapse>
        )}
        </SidebarHeightMorph>
      </div>
    </div>
  )
}
