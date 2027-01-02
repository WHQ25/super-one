import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { SessionHistoryEntry } from '@superone/shared/agent-types'
import type { BotSessionListEntry, BotSummary } from '@superone/shared/bot'
import type { BotManagementAPI, BotSessionPageResult } from '@superone/shared/bot-management'
import type { useChatStore } from '@/stores/chat'
import { ActiveSessionList } from '../sidebar/ActiveSessionList'
import type { DeleteSessionTarget } from '../sidebar/DeleteSessionDialog'
import type { RenameSessionTarget } from '../sidebar/RenameSessionDialog'
import { SessionRow } from '../sidebar/SessionRow'
import { SettledSection, type SettledSessionEntry } from '../sidebar/SettledSection'
import { SidebarHeightMorph } from '../sidebar/SidebarCollapse'

export const BOT_SESSION_PAGE_SIZE = 20

interface PagedBucketState {
  sessions: BotSessionListEntry[]
  total: number
  hasMore: boolean
}

const EMPTY_BUCKET: PagedBucketState = { sessions: [], total: 0, hasMore: false }

function dedupeEntries(items: BotSessionListEntry[]): BotSessionListEntry[] {
  const seen = new Set<string>()
  const out: BotSessionListEntry[] = []
  for (const item of items) {
    if (seen.has(item.sessionId)) continue
    seen.add(item.sessionId)
    out.push(item)
  }
  return out
}

async function collectBucketPages(
  fetchPage: (limit: number, offset: number) => Promise<BotSessionPageResult>,
  wanted: number,
  isCurrent: () => boolean,
): Promise<PagedBucketState | null> {
  const collected: BotSessionListEntry[] = []
  let offset = 0
  let total = 0
  let hasMore = false
  while (collected.length < wanted) {
    const page = await fetchPage(BOT_SESSION_PAGE_SIZE, offset)
    if (!isCurrent()) return null
    collected.push(...page.sessions)
    total = page.total
    hasMore = page.hasMore
    offset += page.sessions.length
    if (!page.hasMore || page.sessions.length === 0) break
  }
  return { sessions: dedupeEntries(collected), total, hasMore }
}

function useBotSessionBucket(
  api: BotManagementAPI,
  botId: string,
  enabled: boolean,
  fetchPage: ((limit: number, offset: number) => Promise<BotSessionPageResult>) | null,
  refreshNonce: number,
) {
  const [state, setState] = useState<PagedBucketState>(EMPTY_BUCKET)
  const sessionsRef = useRef<BotSessionListEntry[]>([])
  const revisionRef = useRef(0)
  const loadingMoreRef = useRef(false)

  const loadMore = useCallback(async () => {
    if (!enabled || !fetchPage || loadingMoreRef.current) return
    loadingMoreRef.current = true
    const rev = revisionRef.current
    try {
      const page = await fetchPage(BOT_SESSION_PAGE_SIZE, sessionsRef.current.length)
      if (revisionRef.current !== rev) return
      const sessions = dedupeEntries([...sessionsRef.current, ...page.sessions])
      sessionsRef.current = sessions
      setState({ sessions, total: page.total, hasMore: page.hasMore })
    } catch {
      return
    } finally {
      loadingMoreRef.current = false
    }
  }, [enabled, fetchPage])

  useEffect(() => {
    if (!enabled || !fetchPage) return
    sessionsRef.current = []
    const runReload = (reset: boolean) => {
      const rev = ++revisionRef.current
      const wanted = reset
        ? BOT_SESSION_PAGE_SIZE
        : Math.max(BOT_SESSION_PAGE_SIZE, sessionsRef.current.length)
      void collectBucketPages(fetchPage, wanted, () => revisionRef.current === rev)
        .then((next) => {
          if (!next) return
          sessionsRef.current = next.sessions
          setState(next)
        })
        .catch(() => undefined)
    }
    runReload(true)
    const stopBots = api.onChanged(() => { runReload(false) })
    const stopHome = api.onHomeChanged?.((changedBotId) => {
      if (changedBotId === botId) runReload(false)
    })
    return () => {
      revisionRef.current += 1
      stopBots()
      stopHome?.()
    }
  }, [api, botId, enabled, fetchPage])

  useEffect(() => {
    if (!enabled || !fetchPage || refreshNonce === 0) return
    const rev = ++revisionRef.current
    const wanted = Math.max(BOT_SESSION_PAGE_SIZE, sessionsRef.current.length)
    void collectBucketPages(fetchPage, wanted, () => revisionRef.current === rev)
      .then((next) => {
        if (!next) return
        sessionsRef.current = next.sessions
        setState(next)
      })
      .catch(() => undefined)
  }, [enabled, fetchPage, refreshNonce])

  return {
    sessions: state.sessions,
    total: state.total,
    hasMore: state.hasMore,
    loadMore,
  }
}

function sessionEntry(
  item: BotSessionListEntry,
  bot: BotSummary,
  projectSessionsMap: ReturnType<typeof useChatStore.getState>['projectSessions'],
  settled: boolean,
): { folderPath: string; session: SessionHistoryEntry } {
  const folderPath = item.projectPath ?? bot.homePath
  const existing = projectSessionsMap[folderPath]?.sessions?.find((s) => s.sessionId === item.sessionId)
  return {
    folderPath,
    session: existing
      ? {
          ...existing,
          title: item.title || existing.title,
          isSettled: settled || undefined,
          ...(item.isPinned !== undefined ? { isPinned: item.isPinned } : {}),
        }
      : {
          sessionId: item.sessionId,
          title: item.title,
          provider: bot.harnessId,
          acpAgentId: bot.acpAgentId,
          lastActiveAt: '',
          messageCount: 0,
          ...(settled ? { isSettled: true } : {}),
          ...(item.isPinned ? { isPinned: true } : {}),
        },
  }
}

interface RowActionsProps {
  onOpenHomeSession: (projectPath: string, sessionId: string) => void
  onOpenWorkSession: (projectPath: string, sessionId: string) => void
  onPinSession: (sessionId: string, pinned: boolean, folderPath: string) => void
  onSettleSession: (sessionId: string, settled: boolean, folderPath: string) => void
  onRenameSession: (target: RenameSessionTarget) => void
  onDeleteSession: (target: DeleteSessionTarget) => void
}

function PagedParentRow({
  api,
  bot,
  item,
  projectSessionsMap,
  refreshNonce,
  expanded,
  onToggle,
  actions,
}: {
  api: BotManagementAPI
  bot: BotSummary
  item: BotSessionListEntry
  projectSessionsMap: ReturnType<typeof useChatStore.getState>['projectSessions']
  refreshNonce: number
  expanded: boolean
  onToggle: () => void
  actions: RowActionsProps
}) {
  const sessionPage = api.sessionPage
  const hasChildren = (item.childCount ?? 0) > 0
  const fetchChildren = useCallback(
    (limit: number, offset: number) => sessionPage!({
      botId: bot.id,
      role: 'work',
      settled: false,
      parentSessionId: item.sessionId,
      limit,
      offset,
    }),
    [bot.id, item.sessionId, sessionPage],
  )
  const children = useBotSessionBucket(api, bot.id, Boolean(sessionPage) && hasChildren && expanded, sessionPage ? fetchChildren : null, refreshNonce)
  const { folderPath, session } = sessionEntry(item, bot, projectSessionsMap, false)
  const onSwitch = item.role === 'work' ? actions.onOpenWorkSession : actions.onOpenHomeSession

  return (
    <div>
      <SessionRow
        session={session}
        folderPath={folderPath}
        animateTitle={false}
        showHarnessIcon
        hasChildren={hasChildren}
        childrenCollapsed={hasChildren && !expanded}
        onToggleChildren={hasChildren ? onToggle : undefined}
        onSwitchSession={onSwitch}
        onPinSession={actions.onPinSession}
        onSettleSession={actions.onSettleSession}
        onRenameSession={actions.onRenameSession}
        onDeleteSession={actions.onDeleteSession}
      />
      {hasChildren && (
        <SidebarHeightMorph morphKey={expanded}>
          {expanded && children.sessions.length > 0 && (
            <ActiveSessionList kind="child" hasMore={children.hasMore} onLoadMore={children.loadMore}>
              {children.sessions.map((worker) => {
                const row = sessionEntry(worker, bot, projectSessionsMap, false)
                return (
                  <SessionRow
                    key={worker.sessionId}
                    session={row.session}
                    folderPath={row.folderPath}
                    animateTitle={false}
                    showHarnessIcon
                    childSession
                    onSwitchSession={actions.onOpenWorkSession}
                    onPinSession={actions.onPinSession}
                    onSettleSession={actions.onSettleSession}
                    onRenameSession={actions.onRenameSession}
                    onDeleteSession={actions.onDeleteSession}
                  />
                )
              })}
            </ActiveSessionList>
          )}
        </SidebarHeightMorph>
      )}
    </div>
  )
}

export function BotHomeSessionsList({
  api,
  bot,
  projectSessionsMap,
  refreshNonce,
  ...actions
}: RowActionsProps & {
  api: BotManagementAPI
  bot: BotSummary
  projectSessionsMap: ReturnType<typeof useChatStore.getState>['projectSessions']
  refreshNonce: number
}) {
  const { t } = useTranslation()
  const sessionPage = api.sessionPage
  const [expandedParents, setExpandedParents] = useState<ReadonlySet<string>>(() => new Set())
  const [settledCollapsed, setSettledCollapsed] = useState(true)

  const toggleParent = (sessionId: string) => {
    setExpandedParents((current) => {
      const next = new Set(current)
      if (next.has(sessionId)) next.delete(sessionId)
      else next.add(sessionId)
      return next
    })
  }

  const fetchActive = useCallback(
    (limit: number, offset: number) => sessionPage!({
      botId: bot.id,
      role: 'all',
      settled: false,
      limit,
      offset,
    }),
    [bot.id, sessionPage],
  )
  const fetchSettled = useCallback(
    (limit: number, offset: number) => sessionPage!({
      botId: bot.id,
      role: 'all',
      settled: true,
      limit,
      offset,
    }),
    [bot.id, sessionPage],
  )

  const active = useBotSessionBucket(api, bot.id, Boolean(sessionPage), sessionPage ? fetchActive : null, refreshNonce)
  const settled = useBotSessionBucket(api, bot.id, Boolean(sessionPage), sessionPage ? fetchSettled : null, refreshNonce)

  const settledRoles = useMemo(
    () => new Map(settled.sessions.map((item) => [item.sessionId, item.role])),
    [settled.sessions],
  )
  const settledEntries = useMemo<SettledSessionEntry[]>(
    () => settled.sessions.map((item) => {
      const row = sessionEntry(item, bot, projectSessionsMap, true)
      return { ...row.session, folderPath: row.folderPath }
    }),
    [bot, projectSessionsMap, settled.sessions],
  )
  const handleSwitchSettled = useCallback((folderPath: string, sessionId: string) => {
    if (settledRoles.get(sessionId) === 'work') actions.onOpenWorkSession(folderPath, sessionId)
    else actions.onOpenHomeSession(folderPath, sessionId)
  }, [actions, settledRoles])

  const hasActive = active.sessions.length > 0
  const hasSettled = settledEntries.length > 0

  if (!hasActive && !hasSettled) {
    return <p className="px-2 py-1 text-xs text-muted-foreground/70">{t('bots.home.sessionsEmpty')}</p>
  }

  return (
    <div className="space-y-1" data-bot-home-session-tree="">
      {hasActive && (
        <ActiveSessionList hasMore={active.hasMore} onLoadMore={active.loadMore}>
          {active.sessions.map((item) => (
            <PagedParentRow
              key={item.sessionId}
              api={api}
              bot={bot}
              item={item}
              projectSessionsMap={projectSessionsMap}
              refreshNonce={refreshNonce}
              expanded={expandedParents.has(item.sessionId)}
              onToggle={() => toggleParent(item.sessionId)}
              actions={actions}
            />
          ))}
        </ActiveSessionList>
      )}
      {hasSettled && (
        <div data-bot-settled-section="">
          <SettledSection
            folderPath={`bot-home:${bot.id}`}
            sessions={settledEntries}
            count={settled.total || settledEntries.length}
            hasMore={settled.hasMore}
            onLoadMore={settled.loadMore}
            animateTitle={false}
            showHarnessIcon
            collapsed={settledCollapsed}
            onToggleCollapsed={() => setSettledCollapsed((prev) => !prev)}
            onSwitchSession={handleSwitchSettled}
            onPinSession={actions.onPinSession}
            onSettleSession={actions.onSettleSession}
            onRenameSession={actions.onRenameSession}
            onDeleteSession={actions.onDeleteSession}
          />
        </div>
      )}
    </div>
  )
}
