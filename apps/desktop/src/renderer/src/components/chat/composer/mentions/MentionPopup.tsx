import { forwardRef, memo, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { cn } from '@superone/ui/lib/utils'
import { useActiveSession } from '@/stores/chat'
import { useAppStore } from '@/stores/app'
import { parseRemoteProjectKey } from '@superone/shared/remote-resource-key'
import { shouldDirectSearch } from '@superone/shared/mention-direct-search'
import { sortByMentionMatch } from '@superone/shared/mention-match-tier'
import { desktopMentionScope } from '@superone/shared/chrome-browser-apps'
import { mcpMentionGroupKey, mcpMentionHasStatus } from '@superone/shared/mcp-app-mentions'
import { parseEnvironmentMentionQuery } from '@superone/shared/environment-mention'
import { isAgentEnvironmentMentionQuery, parseAgentEnvironmentMentionQuery } from '@superone/shared/agent-environment-mention'
import { useMentionContext } from './use-mention-context'
import { connectionIdForProjectKey } from '@/lib/session-list-ops'
import { useMentionCatalog } from '@/lib/mention-catalog'
import { useAgentMentionTargets } from '@/lib/agent-mention-targets'
import { useAgentMentionEnvironments } from '@/lib/agent-mention-environments'
import {
  SESSION_MENTION_NAV_PREFIX,
  listSessionProjectCompletions,
  parseSessionMentionQuery,
  sessionProjectsOnHost,
} from './session-mention-query'
import { listGitRefKindChoices } from './git-mention-query'
import { useGitMention } from './use-git-mention'
import { useMcpMentionSearch } from '@/components/mcp-apps/mention-search'
import { McpMentionStatus, mcpMentionFlatItems } from './McpMentionRows'
import {
  matchBotMentionItems,
  matchDirectBotMentions,
  parseBotMentionQuery,
  useBotMentionData,
} from '@/components/bots/bot-mentions'
import {
  MENTION_GROUP_ORDER,
  buildMentionGroups,
  isDirItem,
  type FlatItem,
  type MentionPopupHandle,
  type MentionPopupProps,
} from './mention-popup-types'
import {
  assembleFlatMentionItems,
  dispatchMentionItemSelect,
  matchAgentTargets,
  matchCapabilities,
  matchDesktopApps,
  matchMiniApps,
  matchRoomDirectBots,
  resolveMentionGroupLabel,
  isNavigateOnlyItem,
  toAgentEnvironmentFlatItems,
  toEnvironmentFlatItems,
  toGitRefItems,
  toSessionFlatItems,
} from './mention-popup-matchers'
import { useMentionFileSearch, useMentionSessionSearch } from './use-mention-popup-search'
import {
  MentionPopupEmptyState,
  MentionPopupFooter,
  MentionPopupHeader,
  MentionPopupLoadingRows,
} from './MentionPopupChrome'
import { MentionPopupList } from './MentionPopupList'

export { SESSION_MENTION_NAV_PREFIX, MENTION_GROUP_ORDER }
export type { MentionPopupHandle }

export const MentionPopup = memo(
  forwardRef<MentionPopupHandle, MentionPopupProps>(function MentionPopup(
    {
      query,
      selectedIndex: controlledSelectedIndex,
      onSelect,
      onSetSelectedIndex,
      onResultState,
      showAgents = true,
      mcpRoute = null,
      activeBot = null,
      roomMembers,
      roomBots,
    },
    ref,
  ) {
    const { t } = useTranslation()
    const { projectPath: contextProject, fileRoot } = useMentionContext()
    const isRoomMode = roomMembers !== undefined
    const activeProject = isRoomMode ? (contextProject ?? roomBots?.[0]?.homePath ?? '~') : contextProject
    const isRemoteHost = Boolean(parseRemoteProjectKey(fileRoot || activeProject || ''))
    const isLocalProject = !parseRemoteProjectKey(activeProject || '')
    // The machine `searchSessionMentions` reads; session chips keep it.
    const sessionHost = connectionIdForProjectKey(activeProject || '')
    const recentFolders = useAppStore((s) => s.recentFolders)
    const agents = useActiveSession((s) => s.agents)
    const additionalDirs = useActiveSession((s) => s.additionalDirs)

    const isControlledSelection = controlledSelectedIndex !== undefined
    const [internalSelectedIndex, setInternalSelectedIndex] = useState(0)
    const selectedIndex = isControlledSelection ? controlledSelectedIndex : internalSelectedIndex
    const selectionSourceRef = useRef<'keyboard' | 'pointer'>('keyboard')
    const ignoreHoverUntilRef = useRef(0)
    const itemRefs = useRef<Map<number, HTMLButtonElement>>(new Map())
    const listScrollRef = useRef<HTMLDivElement>(null)

    const updateSelection = useCallback(
      (next: number, source: 'keyboard' | 'pointer') => {
        selectionSourceRef.current = source
        if (source === 'keyboard') ignoreHoverUntilRef.current = performance.now() + 120
        if (isControlledSelection) {
          onSetSelectedIndex?.(next)
        } else {
          setInternalSelectedIndex(next)
          onSetSelectedIndex?.(next)
        }
      },
      [isControlledSelection, onSetSelectedIndex],
    )

    const handleHoverIndex = useCallback(
      (index: number) => {
        if (performance.now() < ignoreHoverUntilRef.current) return
        updateSelection(index, 'pointer')
      },
      [updateSelection],
    )

    const registerItemRef = useCallback((index: number, el: HTMLButtonElement | null) => {
      if (el) itemRefs.current.set(index, el)
      else itemRefs.current.delete(index)
    }, [])

    const agentEntries = useMemo(
      () => (showAgents ? agents.map((a) => ({ name: a.name, model: a.model || '' })) : []),
      [agents, showAgents],
    )
    const projectOptions = useMemo(() => sessionProjectsOnHost(recentFolders, activeProject), [recentFolders, activeProject])
    const parsedSessionQuery = useMemo(() => parseSessionMentionQuery(query, { projects: projectOptions }), [query, projectOptions])
    const isSessionMode = parsedSessionQuery !== null
    const parsedEnvironmentQuery = useMemo(() => parseEnvironmentMentionQuery(query), [query])
    const isEnvironmentMode = parsedEnvironmentQuery !== null
    const agentPortalOpen = !activeBot && !isRoomMode && isAgentEnvironmentMentionQuery(query)
    const agentEnvironments = useAgentMentionEnvironments(activeProject, agentPortalOpen)
    const parsedAgentEnvironmentQuery = useMemo(
      () => (agentPortalOpen ? parseAgentEnvironmentMentionQuery(query, agentEnvironments.environments) : null),
      [agentPortalOpen, query, agentEnvironments.environments],
    )
    const isAgentEnvironmentMode = parsedAgentEnvironmentQuery !== null
    const agentEnvironmentChrome = useMemo(
      () => (parsedAgentEnvironmentQuery
        ? { parsed: parsedAgentEnvironmentQuery, loading: agentEnvironments.loading, failed: agentEnvironments.failed, environmentCount: agentEnvironments.environments.length }
        : null),
      [parsedAgentEnvironmentQuery, agentEnvironments],
    )
    const botData = useBotMentionData(activeBot)
    const parsedBotQuery = useMemo(() => (activeBot ? parseBotMentionQuery(query) : null), [activeBot, query])
    const isBotPortalMode = parsedBotQuery !== null
    const git = useGitMention(activeBot || isRoomMode ? '' : query, activeBot || isRoomMode ? null : fileRoot)
    const isGitMode = !activeBot && !isRoomMode && git.isGitMode
    const isPortalMode = isSessionMode || isEnvironmentMode || isAgentEnvironmentMode || isGitMode || isBotPortalMode
    const directSearch = !isPortalMode && shouldDirectSearch(query, activeBot || isRoomMode ? [] : git.portals)

    const isBrowseMode = !isPortalMode && (!query || query.endsWith('/'))
    const browseDir = isBrowseMode ? query : ''
    const lastSlash = query.lastIndexOf('/')
    const scopeDir = !isPortalMode && !isBrowseMode && lastSlash >= 0 ? query.slice(0, lastSlash + 1) : undefined

    const { sessionRows, sessionLoading, sessionSettledFor } = useMentionSessionSearch({
      parsedSessionQuery,
      directSearch,
      query,
      activeProject,
      isRemoteHost,
    })
    const directPending = directSearch && (sessionSettledFor !== query || (!activeBot && !isRoomMode && !git.settled))

    const { dirEntries, searchResults, fileFallback, searchCompleted, completedQuery } = useMentionFileSearch({
      query,
      fileRoot,
      additionalDirs,
      agentEntries,
      isBrowseMode,
      scopeDir,
      isPortalMode,
      skipFiles: Boolean(activeBot) || isRoomMode,
      isRemoteHost,
    })

    const mcp = useMcpMentionSearch(mcpRoute, query, !isPortalMode && !(isBrowseMode && query))
    const mcpItems = useMemo(() => mcpMentionFlatItems(mcp.sources, query), [mcp.sources, query])
    const mcpShowsStatus = mcpMentionHasStatus(mcp)

    const { catalog, ready: catalogReady } = useMentionCatalog(activeProject)
    const environmentRows = useMemo(() => catalog.environments ?? [], [catalog.environments])
    const agentTargets = useAgentMentionTargets(activeProject)

    const portalId = parsedBotQuery
      ? `bot:${parsedBotQuery.portal}`
      : isEnvironmentMode
        ? 'environment'
        : parsedAgentEnvironmentQuery
          ? `agent:${parsedAgentEnvironmentQuery.phase === 'agent' ? parsedAgentEnvironmentQuery.environment.environmentId : ''}`
        : isSessionMode
          ? `session:${parsedSessionQuery?.phase ?? ''}`
          : isGitMode
            ? `git:${git.parsed?.portal ?? ''}:${git.parsed?.phase ?? ''}`
            : ''
    useEffect(() => {
      if (portalId) updateSelection(0, 'keyboard')
    }, [portalId, updateSelection])

    const capabilityEnabled = useMemo(() => ({
      computer: catalog.capabilityIds.includes('computer'),
      browser: catalog.capabilityIds.includes('browser'),
      widget: catalog.capabilityIds.includes('widget'),
    }), [catalog])
    const connectedBrowsers = catalog.connectedBrowsers
    const desktopScope = desktopMentionScope(capabilityEnabled.computer, connectedBrowsers ?? catalog.chromeBridgeConnected === true)
    const miniApps = useMemo(() => catalog.apps.filter((app) => app.kind === 'miniapp'), [catalog])
    const installedDesktopApps = useMemo(() => catalog.apps.filter((app) => app.kind === 'desktop-app'), [catalog])

    const matchedMiniApps = useMemo(
      () => (!miniApps.length || (isBrowseMode && query) ? [] : matchMiniApps(miniApps, query)),
      [miniApps, query, isBrowseMode],
    )
    const matchedAgentTargets = useMemo(
      () => (isPortalMode || (isBrowseMode && query) ? [] : matchAgentTargets(agentTargets, query)),
      [agentTargets, query, isBrowseMode, isPortalMode],
    )
    const matchedCapabilities = useMemo(
      () => (isPortalMode || (isBrowseMode && query)
        ? []
        : matchCapabilities({
            query,
            t,
            catalogReady,
            capabilityEnabled,
            activeBot,
            isRoomMode,
            gitAvailability: git.availability,
            gitGithubAvailable: git.githubAvailable,
          })),
      [activeBot, isRoomMode, query, isBrowseMode, isPortalMode, capabilityEnabled, catalogReady, git.availability, git.githubAvailable, t],
    )
    const matchedSessionProjects = useMemo<FlatItem[]>(() => {
      if (!parsedSessionQuery?.projectToken) return []
      return listSessionProjectCompletions(projectOptions, parsedSessionQuery.projectToken, activeProject).map((choice) => ({
        kind: 'session-project' as const,
        token: choice.token,
        label: choice.label,
        hint: choice.hint,
        matchIndices: choice.matchIndices,
      }))
    }, [parsedSessionQuery, projectOptions, activeProject])
    const matchedSessions = useMemo(
      () => (parsedSessionQuery ? toSessionFlatItems(sessionRows, parsedSessionQuery.titleQuery, parsedSessionQuery.projects == null, sessionHost) : []),
      [parsedSessionQuery, sessionRows, sessionHost],
    )
    const matchedEnvironments = useMemo(
      () => (parsedEnvironmentQuery ? toEnvironmentFlatItems(environmentRows, parsedEnvironmentQuery.nameQuery) : []),
      [parsedEnvironmentQuery, environmentRows],
    )
    const matchedAgentEnvironmentItems = useMemo(
      () => (parsedAgentEnvironmentQuery ? toAgentEnvironmentFlatItems(parsedAgentEnvironmentQuery, agentEnvironments.environments) : []),
      [parsedAgentEnvironmentQuery, agentEnvironments.environments],
    )
    const plainEnvironments = useMemo(
      () => (!directSearch || (isBrowseMode && query) ? [] : toEnvironmentFlatItems(environmentRows, query.trim())),
      [directSearch, isBrowseMode, query, environmentRows],
    )
    const plainSessions = useMemo(() => {
      if (!directSearch) return []
      const titleQ = query.trim()
      const ranked = sortByMentionMatch(sessionRows, titleQ, (row) => (row.title || 'Untitled').trim() || 'Untitled')
      return toSessionFlatItems(ranked, titleQ, true, sessionHost)
    }, [directSearch, sessionRows, query, sessionHost])

    const gitPortalUnavailable = useMemo<'not-repo' | 'unsupported' | 'gh-unavailable' | null>(() => {
      const parsed = git.parsed
      if (!parsed) return null
      if (git.availability === 'not-repo' || git.availability === 'unsupported') return git.availability
      if (parsed.portal === 'gh' && git.availability === 'ready' && !git.githubAvailable) return 'gh-unavailable'
      return null
    }, [git.parsed, git.availability, git.githubAvailable])

    const matchedGitItems = useMemo<FlatItem[]>(() => {
      const parsed = git.parsed
      if (!parsed || gitPortalUnavailable) return []
      const kindRows: FlatItem[] = parsed.phase === 'pick-kind'
        || (parsed.phase === 'search' && parsed.refKind == null && parsed.kindToken)
        ? listGitRefKindChoices(parsed.portal, parsed.kindToken).map((choice) => ({
            kind: 'git-kind' as const,
            portal: parsed.portal,
            refKind: choice.kind,
            matchIndices: choice.matchIndices,
          }))
        : []
      return parsed.phase === 'pick-kind' ? kindRows : [...kindRows, ...toGitRefItems(git.refs, parsed.refQuery)]
    }, [git.parsed, git.refs, gitPortalUnavailable])

    const plainGitItems = useMemo(
      () => (activeBot || !directSearch ? [] : toGitRefItems(git.refs, query.trim())),
      [activeBot, directSearch, git.refs, query],
    )
    const matchedBotPortalItems = useMemo(
      () => (parsedBotQuery ? matchBotMentionItems(parsedBotQuery.portal, parsedBotQuery.query, botData) : []),
      [parsedBotQuery, botData],
    )
    const directBotItems = useMemo(() => {
      if (isPortalMode) return []
      if (activeBot) return matchDirectBotMentions(query, botData)
      if (!isRoomMode || !roomMembers) return []
      return matchRoomDirectBots(roomMembers, roomBots, query, t)
    }, [activeBot, isRoomMode, roomMembers, roomBots, isPortalMode, query, botData, t])

    const matchedDesktopApps = useMemo(
      () => (desktopScope === 'none' || isPortalMode || (isBrowseMode && query) || !query.trim()
        ? []
        : matchDesktopApps(installedDesktopApps, query, desktopScope, connectedBrowsers)),
      [connectedBrowsers, desktopScope, installedDesktopApps, query, isBrowseMode, isPortalMode],
    )

    const flatItems: FlatItem[] = useMemo(
      () => assembleFlatMentionItems({
        isBotPortalMode, matchedBotPortalItems, directBotItems, isEnvironmentMode, matchedEnvironments, plainEnvironments,
        isAgentEnvironmentMode, matchedAgentEnvironmentItems, isGitMode, matchedGitItems, isSessionMode, matchedSessionProjects, matchedSessions, plainSessions, plainGitItems,
        isBrowseMode, browseDir, query, searchResults, dirEntries, agentEntries, scopeDir, fileFallback, directSearch,
        matchedCapabilities, matchedDesktopApps, matchedMiniApps, matchedAgentTargets, mcpItems,
      }),
      [
        isBotPortalMode, matchedBotPortalItems, directBotItems, isEnvironmentMode, matchedEnvironments, plainEnvironments,
        isAgentEnvironmentMode, matchedAgentEnvironmentItems, isGitMode, matchedGitItems, isSessionMode, matchedSessionProjects, matchedSessions, plainSessions, plainGitItems,
        isBrowseMode, browseDir, query, searchResults, dirEntries, agentEntries, scopeDir, fileFallback, directSearch,
        matchedCapabilities, matchedDesktopApps, matchedMiniApps, matchedAgentTargets, mcpItems,
      ],
    )

    const mcpGroupKeys = useMemo(() => mcp.sources.map(mcpMentionGroupKey), [mcp.sources])
    const mentionGroups = useMemo(
      () => buildMentionGroups(flatItems, isRoomMode, mcpGroupKeys, query),
      [flatItems, isRoomMode, mcpGroupKeys, query],
    )
    const orderedItems = useMemo(() => mentionGroups.flatMap((g) => g.items), [mentionGroups])

    useEffect(() => {
      if (orderedItems.length > 0 && selectedIndex >= orderedItems.length) {
        updateSelection(orderedItems.length - 1, 'keyboard')
      }
    }, [orderedItems.length, selectedIndex, updateSelection])

    useEffect(() => {
      if (!searchCompleted || completedQuery !== query) return
      if (isPortalMode) { onResultState?.(query, false); return }
      if (directPending) return
      if (!(isBrowseMode && query) && query.trim() && (!catalogReady || (activeBot && !botData.settled))) return
      if (!catalogReady || mcp.loading) return
      onResultState?.(query, orderedItems.length === 0 && !mcpShowsStatus)
    }, [
      searchCompleted, completedQuery, orderedItems.length, query, onResultState, catalogReady,
      isPortalMode, isBrowseMode, activeBot, botData.settled, directPending, mcp.loading, mcpShowsStatus,
    ])

    const handleItemClick = useCallback(
      (item: FlatItem, action: 'navigate' | 'select') => dispatchMentionItemSelect(item, action, onSelect),
      [onSelect],
    )

    const getSelectedItem = useCallback(() => {
      if (orderedItems.length === 0) return null
      return orderedItems[Math.max(0, Math.min(selectedIndex, orderedItems.length - 1))]
    }, [orderedItems, selectedIndex])

    const handleNavigatePrefix = useCallback((prefix: string) => onSelect(prefix, 'navigate'), [onSelect])

    useImperativeHandle(
      ref,
      () => ({
        confirmTab: () => {
          const item = getSelectedItem()
          if (!item) return
          if (isNavigateOnlyItem(item)) {
            handleItemClick(item, 'navigate')
            return
          }
          handleItemClick(item, isDirItem(item) ? 'navigate' : 'select')
        },
        confirmEnter: () => {
          const item = getSelectedItem()
          if (!item) return
          if (isNavigateOnlyItem(item)) {
            handleItemClick(item, 'navigate')
            return
          }
          handleItemClick(item, 'select')
        },
        getItemCount: () => orderedItems.length,
        moveSelection: (delta: number) => {
          const count = orderedItems.length
          if (count <= 0) return
          selectionSourceRef.current = 'keyboard'
          ignoreHoverUntilRef.current = performance.now() + 120
          if (isControlledSelection) {
            onSetSelectedIndex?.(((selectedIndex + delta) % count + count) % count)
          } else {
            setInternalSelectedIndex((prev) => ((prev + delta) % count + count) % count)
          }
        },
        resetSelection: () => updateSelection(0, 'keyboard'),
      }),
      [getSelectedItem, handleItemClick, orderedItems.length, isControlledSelection, selectedIndex, onSetSelectedIndex, updateSelection],
    )

    const activeScopeDir = isBrowseMode ? browseDir : scopeDir
    const breadcrumbs = useMemo(() => (activeScopeDir ? activeScopeDir.split('/').filter(Boolean) : []), [activeScopeDir])
    const projectName = activeProject?.split('/').pop() || ''

    const groupLabel = useCallback(
      (key: string): string => resolveMentionGroupLabel(key, t, parsedSessionQuery?.phase, mcp.sources),
      [t, parsedSessionQuery?.phase, mcp.sources],
    )

    if (!isPortalMode && !directPending && !(activeBot && !botData.settled) && searchCompleted && completedQuery === query && orderedItems.length === 0 && !mcpShowsStatus) {
      return null
    }

    const mcpStatus = isPortalMode ? null : <McpMentionStatus state={mcp} />
    const fileGroupIndex = mentionGroups.findIndex((group) => group.key === 'file')
    const showPortalEmpty = orderedItems.length === 0 && Boolean(parsedBotQuery || git.parsed || isEnvironmentMode || isAgentEnvironmentMode || isSessionMode)

    return (
      <div
        className={cn(
          'absolute bottom-full left-0 right-0 z-10 mb-1 max-h-72 overflow-hidden rounded-xl border border-border bg-popover flex flex-col',
          isPortalMode && 'animate-in fade-in-0 duration-150',
        )}
      >
        <div
          ref={listScrollRef}
          role={isRoomMode ? 'listbox' : undefined}
          aria-label={isRoomMode ? t('rooms.members') : undefined}
          className="@container overflow-y-auto p-1 flex-1 min-h-0"
        >
          <MentionPopupHeader
            parsedBotQuery={parsedBotQuery}
            gitParsed={git.parsed}
            isEnvironmentMode={isEnvironmentMode}
            parsedEnvironmentQuery={parsedEnvironmentQuery}
            agentEnvironment={agentEnvironmentChrome}
            isSessionMode={isSessionMode}
            sessionScopeLabel={parsedSessionQuery?.projects?.[0]?.label ?? ''}
            sessionTitleQ={parsedSessionQuery?.titleQuery ?? ''}
            showBreadcrumbs={!activeBot && !isRoomMode && (breadcrumbs.length > 0 || (isBrowseMode && Boolean(projectName)))}
            projectName={projectName}
            breadcrumbs={breadcrumbs}
            onNavigate={handleNavigatePrefix}
          />

          {showPortalEmpty ? (
            <MentionPopupEmptyState
              parsedBotQuery={parsedBotQuery}
              gitParsed={git.parsed}
              gitLoading={git.loading && !gitPortalUnavailable}
              gitUnavailable={gitPortalUnavailable ?? git.unavailable}
              isEnvironmentMode={isEnvironmentMode}
              environmentLoading={!catalogReady}
              environmentCount={environmentRows.length}
              agentEnvironment={agentEnvironmentChrome}
              isSessionMode={isSessionMode}
              sessionLoading={sessionLoading}
              sessionPhase={parsedSessionQuery?.phase}
            />
          ) : (
            <MentionPopupList
              mentionGroups={mentionGroups}
              totalItemCount={orderedItems.length}
              selectedIndex={selectedIndex}
              selectionSourceRef={selectionSourceRef}
              isLocal={isLocalProject}
              isRoomMode={isRoomMode}
              mcpStatus={mcpStatus}
              fileGroupIndex={fileGroupIndex}
              groupLabel={groupLabel}
              gitRecheck={git.recheck}
              gitRechecking={git.rechecking}
              scrollRef={listScrollRef}
              itemRefs={itemRefs}
              onRegisterRef={registerItemRef}
              onHoverIndex={handleHoverIndex}
              onSelectItem={handleItemClick}
              onSelectRaw={onSelect}
            />
          )}

          <MentionPopupLoadingRows
            isEnvironmentMode={isEnvironmentMode}
            environmentLoading={!catalogReady}
            agentEnvironmentLoading={Boolean(agentEnvironmentChrome?.loading)}
            isSessionMode={isSessionMode}
            sessionLoading={sessionLoading}
            isGitMode={isGitMode}
            gitLoading={git.loading}
            itemCount={orderedItems.length}
          />
        </div>

        <MentionPopupFooter
          parsedBotQuery={parsedBotQuery}
          gitParsed={git.parsed}
          isEnvironmentMode={isEnvironmentMode}
          parsedEnvironmentQuery={parsedEnvironmentQuery}
          agentEnvironment={agentEnvironmentChrome}
          isSessionMode={isSessionMode}
          parsedSessionQuery={parsedSessionQuery}
        />
      </div>
    )
  }),
)
