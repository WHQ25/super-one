import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Bot, CalendarClock, ChevronDown, Code2, ListTodo, MessageSquare, Settings, Sparkles, Waypoints } from 'lucide-react'
import { toast } from 'sonner'
import { isTodoFinished } from '@superone/chat-core'
import { Alert, AlertDescription, AlertTitle } from '@superone/ui/components/ui/alert'
import { Badge } from '@superone/ui/components/ui/badge'
import { Button } from '@superone/ui/components/ui/button'
import { IconButton } from '@superone/ui/components/ui/icon-button'
import { Skeleton } from '@superone/ui/components/ui/skeleton'
import { cn } from '@superone/ui/lib/utils'
import type { SessionHistoryEntry } from '@superone/shared/agent-types'
import type { BotSummary } from '@superone/shared/bot'
import type { BotManagementAPI, BotSessionDebugRow } from '@superone/shared/bot-management'
import type { BotBehaviorsSummary } from '@superone/shared/bot-program'
import { openBotActionsTab, openBotBehaviorsTab, openBotSessionTab } from '@/lib/activity/activity-panel-api'
import { HARNESS_CAPABILITIES } from '@superone/shared/harness/harness-capabilities'
import { projectSessionKey } from '@superone/shared/remote-resource-key'
import { closeSessionBoundTabs } from '@/lib/session-bound-tabs'
import { isRunningChildSettleError, setSessionFlags, setSessionRead } from '@/lib/session-client'
import { withSessionSettlePending } from '@/lib/session-action-pending'
import { useAppStore } from '@/stores/app'
import { useChatStore } from '@/stores/chat'
import { setUnseenCompleted } from '@/stores/chat-store/helpers/unseen-completed'
import { TodoListPanel, type TodoListPanelItem } from '../chat/TodoListPanel'
import { toTodoListPanelItems } from '../chat/todo-panel-items'
import { SessionRow } from '../sidebar/SessionRow'
import { BotMascotAvatar } from '@superone/chat-view/presenters/BotMascotAvatar'
import { botHomeIdFor } from '@superone/shared/bot-home'
import { BotHarnessIcon } from './BotHarnessSelect'
import { BotRoutinesPanel } from './BotRoutinesPanel'

const message = (error: unknown) => error instanceof Error ? error.message : String(error)

export interface BotHomePanelProps {
  botId: string
  api?: BotManagementAPI
  todoItems?: TodoListPanelItem[]
  activeSessionId?: string | null
  onOpenSettings?: (bot: BotSummary) => void
  onOpenSession?: (projectPath: string, sessionId: string) => void | Promise<void>
  onTitleChange?: (name: string) => void
  /** Shown in place of the stored Home Thread failure. Stories and tests pass this. */
  threadStartError?: string | null
}

function CollapsibleListSection({
  icon,
  title,
  trailing,
  dataAttr,
  defaultOpen = true,
  open: controlledOpen,
  onOpenChange,
  children,
}: {
  icon: ReactNode
  title: string
  trailing?: ReactNode
  dataAttr: Record<string, string | boolean>
  defaultOpen?: boolean
  open?: boolean
  onOpenChange?: (next: boolean) => void
  children: ReactNode
}) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen)
  const open = controlledOpen ?? uncontrolledOpen
  const toggle = () => {
    const next = !open
    if (controlledOpen === undefined) setUncontrolledOpen(next)
    onOpenChange?.(next)
  }
  return (
    <section className="space-y-1" {...dataAttr}>
      <div className="flex items-center gap-1">
        <button
          type="button"
          aria-expanded={open}
          onClick={toggle}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground"
        >
          {icon}
          <span className="min-w-0 flex-1 truncate">{title}</span>
          <ChevronDown className={cn('size-3.5 shrink-0 text-muted-foreground/80 transition-transform', !open && '-rotate-90')} />
        </button>
        {trailing}
      </div>
      {open && children}
    </section>
  )
}

function DevBotSessionsSection({
  botId,
  api,
}: {
  botId: string
  api: BotManagementAPI
}) {
  const [rows, setRows] = useState<BotSessionDebugRow[]>([])
  const [open, setOpen] = useState(false)

  useEffect(() => {
    if (!api.sessions) return
    let alive = true
    const load = () => {
      void api.sessions!(botId)
        .then((next) => { if (alive) setRows(next) })
        .catch(() => { if (alive) setRows([]) })
    }
    load()
    const stopBots = api.onChanged(load)
    const stopHome = api.onHomeChanged?.((changedBotId) => {
      if (changedBotId === botId) load()
    })
    return () => {
      alive = false
      stopBots()
      stopHome?.()
    }
  }, [api, botId])

  if (!api.sessions) return null

  return (
    <CollapsibleListSection
      icon={<MessageSquare className="size-3.5 shrink-0" />}
      title={`Dev Sessions (${rows.length})`}
      dataAttr={{ 'data-bot-home-dev-sessions': '' }}
      open={open}
      onOpenChange={setOpen}
    >
      {rows.length > 0 ? (
        <ul className="space-y-0.5 px-1">
          {rows.map((row) => (
            <li key={row.sessionId}>
              <button
                type="button"
                data-dev-session-row={row.sessionId}
                onClick={() => openBotSessionTab(row.projectPath, row.sessionId, row.title || row.sessionId)}
                className="flex w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-left text-xs transition-colors hover:bg-muted/60"
              >
                <Badge variant="outline" className="h-4 shrink-0 px-1 text-[10px] font-normal">
                  {row.role}
                </Badge>
                <span className="min-w-0 flex-1 truncate text-foreground">{row.title}</span>
                <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
                  {row.providerId}
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="px-2 py-1 text-xs text-muted-foreground/70">No sessions recorded.</p>
      )}
    </CollapsibleListSection>
  )
}

export function BotHomePanel({
  botId,
  api = window.app.bots,
  todoItems: providedTodoItems,
  activeSessionId: providedActiveSessionId,
  onOpenSettings,
  onOpenSession,
  onTitleChange,
  threadStartError,
}: BotHomePanelProps) {
  const { t } = useTranslation()
  const storedThreadError = useAppStore((s) => s.botHomeThreadErrors?.[botId] ?? null)
  const threadError = threadStartError === undefined ? storedThreadError : threadStartError
  const [bots, setBots] = useState<BotSummary[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [introExpanded, setIntroExpanded] = useState(false)
  const revision = useRef(0)

  const fetchBots = useCallback(async () => {
    const current = ++revision.current
    try {
      const rows = await api.list()
      if (revision.current !== current) return
      setBots(rows)
    } catch (err) {
      if (revision.current === current) setError(message(err))
    } finally {
      if (revision.current === current) setLoading(false)
    }
  }, [api])
  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true)
    setError('')
    await fetchBots()
  }, [fetchBots])

  // Another API starts over in the loading state during render; the effect then fetches.
  const [listFor, setListFor] = useState(api)
  if (listFor !== api) {
    setListFor(api)
    setLoading(true)
    setError('')
  }
  useEffect(() => {
    const revisions = revision
    // eslint-disable-next-line react-hooks/set-state-in-effect -- fetchBots sets state only after awaiting the list
    void fetchBots()
    const stop = api.onChanged(() => { void load(true) })
    return () => { ++revisions.current; stop() }
  }, [api, fetchBots, load])

  // Another bot starts with its intro collapsed, set during render.
  const [introFor, setIntroFor] = useState(botId)
  if (introFor !== botId) {
    setIntroFor(botId)
    setIntroExpanded(false)
  }

  const bot = bots.find((row) => row.id === botId) ?? null

  useEffect(() => {
    if (bot?.name) onTitleChange?.(bot.name)
  }, [bot?.name, onTitleChange])

  const storeActiveSessionId = useChatStore((s) => (
    bot ? s.projectSessions[bot.homePath]?._activeSessionId ?? null : null
  ))
  const resolvedActiveSessionId = providedActiveSessionId !== undefined
    ? providedActiveSessionId
    : storeActiveSessionId
  const todosRecord = useChatStore((s) => {
    if (!bot) return undefined
    const project = s.projectSessions[bot.homePath]
    const sid = resolvedActiveSessionId ?? bot.homeSessionId
    return sid ? project?._sessions[sid]?.todos : undefined
  })
  const todoItems = useMemo(
    () => providedTodoItems ?? (todosRecord ? toTodoListPanelItems(todosRecord) : []),
    [providedTodoItems, todosRecord],
  )
  const completedTodos = useMemo(
    () => todoItems.filter((item) => isTodoFinished(item.status)).length,
    [todoItems],
  )
  const hasIncompleteTodos = useMemo(
    () => todoItems.some((item) => item.status !== 'completed'),
    [todoItems],
  )
  const defaultTodosOpen = todoItems.length === 0 || hasIncompleteTodos
  const [todosOpen, setTodosOpen] = useState(defaultTodosOpen)
  const [behaviorsSummary, setBehaviorsSummary] = useState<BotBehaviorsSummary | null>(null)
  const prevDefaultTodosOpen = useRef(defaultTodosOpen)
  useEffect(() => {
    if (prevDefaultTodosOpen.current !== defaultTodosOpen) {
      prevDefaultTodosOpen.current = defaultTodosOpen
      setTodosOpen(defaultTodosOpen)
    }
  }, [defaultTodosOpen])
  useEffect(() => {
    if (!api.behaviorsSummary) return
    let alive = true
    const loadSummary = () => {
      void api.behaviorsSummary!(botId)
        .then((next) => { if (alive) setBehaviorsSummary(next) })
        .catch(() => {})
    }
    loadSummary()
    const stopBots = api.onChanged(loadSummary)
    const stopHome = api.onHomeChanged?.((changedBotId) => {
      if (changedBotId === botId) loadSummary()
    })
    return () => {
      alive = false
      stopBots()
      stopHome?.()
    }
  }, [api, botId])

  const projectSessionsMap = useChatStore((s) => s.projectSessions)

  const botHomeSessionId = bot ? botHomeIdFor(bot.id) : null
  const viewingWorkSession = Boolean(
    bot
    && resolvedActiveSessionId
    && resolvedActiveSessionId !== botHomeSessionId
    && resolvedActiveSessionId !== bot.homeSessionId,
  )

  const handleSettleSession = useCallback((sessionId: string, settled: boolean, folderPath: string) => {
    void withSessionSettlePending(folderPath, sessionId, async () => {
      try {
        await setSessionFlags(folderPath, sessionId, { isSettled: settled })
        if (settled) {
          closeSessionBoundTabs(projectSessionKey(folderPath, sessionId))
          useChatStore.setState((state) => setUnseenCompleted(state, folderPath, sessionId, false))
          try {
            await setSessionRead(folderPath, sessionId, true)
          } catch (err) {
            console.warn('[bot-home] setSessionRead failed:', err)
          }
        }
        await load(true)
      } catch (err) {
        console.warn('[bot-home] settle failed:', err)
        toast.error(isRunningChildSettleError(err) ? t('sidebar.contextMenu.settleBlocked') : message(err))
      }
    })
  }, [load, t])

  return (
    <div className="@container h-full overflow-y-auto" data-bot-home={botId}>
      <div className="mx-auto max-w-2xl space-y-5 p-4">
        {threadError && (
          <Alert variant="destructive" data-bot-home-thread-error="">
            <AlertTitle>{t('bots.home.threadStartFailed')}</AlertTitle>
            <AlertDescription className="break-words">{threadError}</AlertDescription>
          </Alert>
        )}
        {error ? (
          <Alert variant="destructive">
            <AlertDescription>
              {error}
              <Button variant="link" onClick={() => void load()}>{t('common.retry')}</Button>
            </AlertDescription>
          </Alert>
        ) : loading ? (
          <div className="space-y-3" aria-label={t('common.loading')}>
            <Skeleton className="h-20 w-full" />
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-16 w-full" />
          </div>
        ) : !bot ? (
          <div className="flex flex-col items-center gap-3 py-12 text-center text-sm text-muted-foreground">
            <Bot className="size-8" />
            <p>{t('bots.panel.notFound')}</p>
          </div>
        ) : (
          <>
            <header className="grid grid-cols-[2.75rem_minmax(0,1fr)] gap-x-3 gap-y-2.5 rounded-xl border border-border/60 bg-muted/20 p-3.5">
              <BotMascotAvatar bot={bot} size="lg" state={bot.state} />
              <div className="flex min-w-0 items-start justify-between gap-2">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="break-words text-base font-semibold leading-tight text-foreground">{bot.name}</h2>
                    <Badge variant="outline" className="h-5 px-2 text-[11px] font-normal">{t(`bots.state.${bot.harnessDisabled ? 'harnessDisabled' : bot.state}`)}</Badge>
                  </div>
                  <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <BotHarnessIcon harnessId={bot.harnessId} acpAgentId={bot.acpAgentId} size={14} />
                    <span className="truncate">{HARNESS_CAPABILITIES[bot.harnessId]?.displayName ?? bot.harnessId}</span>
                  </div>
                </div>
                {onOpenSettings && (
                  <IconButton
                    size="sm"
                    tooltip={t('bots.panel.settings')}
                    aria-label={t('bots.panel.settings')}
                    onClick={() => onOpenSettings(bot)}
                  >
                    <Settings className="size-4" />
                  </IconButton>
                )}
              </div>
              {bot.description && (
                <>
                  <span className="pt-0.5 text-right text-xs leading-relaxed text-muted-foreground/70">
                    {t('bots.home.intro')}
                  </span>
                  <button
                    type="button"
                    aria-expanded={introExpanded}
                    onClick={() => setIntroExpanded((current) => !current)}
                    className={cn(
                      'min-w-0 cursor-pointer text-left text-xs leading-relaxed text-muted-foreground transition-colors hover:text-foreground',
                      !introExpanded && 'line-clamp-2',
                    )}
                  >
                    {bot.description}
                  </button>
                </>
              )}
              {behaviorsSummary && (
                <div className="col-span-2 flex flex-wrap items-center gap-1.5 border-t border-border/50 pt-2">
                  <button
                    type="button"
                    data-bot-home-open-behaviors=""
                    onClick={() => openBotBehaviorsTab(bot.id, t('settings.bots.behaviors.tabTitle'))}
                    className={cn(
                      'inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-0.5 text-xs transition-colors hover:bg-muted/70',
                      behaviorsSummary.hasError ? 'text-destructive' : 'text-muted-foreground hover:text-foreground',
                    )}
                  >
                    <Waypoints className="size-3.5 shrink-0" />
                    <span>{t('settings.bots.behaviors.summaryBehaviors', { count: behaviorsSummary.enabledBehaviors })}</span>
                  </button>
                  <span className="text-muted-foreground/40">·</span>
                  <button
                    type="button"
                    data-bot-home-open-actions=""
                    onClick={() => openBotActionsTab(bot.id, t('settings.bots.behaviors.actionsTabTitle'))}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground"
                  >
                    <Code2 className="size-3.5 shrink-0" />
                    <span>{t('settings.bots.behaviors.summaryActions', { count: behaviorsSummary.actions })}</span>
                  </button>
                  <span className="text-muted-foreground/40">·</span>
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 text-xs text-muted-foreground">
                    <Sparkles className="size-3.5 shrink-0" />
                    <span>{t('settings.bots.behaviors.summarySkills', { count: behaviorsSummary.skills })}</span>
                  </span>
                </div>
              )}
            </header>

            <CollapsibleListSection
              icon={<ListTodo className="size-3.5 shrink-0" />}
              title={todoItems.length > 0 ? `${t('bots.home.tasksTitle')} (${completedTodos}/${todoItems.length})` : t('bots.home.tasksTitle')}
              dataAttr={{ 'data-bot-home-todos': '' }}
              open={todosOpen}
              onOpenChange={setTodosOpen}
            >
              {todoItems.length > 0 ? (
                <TodoListPanel items={todoItems} expanded hideHeader listClassName="max-h-64 border-t-0 px-2" />
              ) : (
                <p className="px-2 py-1 text-xs text-muted-foreground/70">{t('bots.home.tasksEmpty')}</p>
              )}
            </CollapsibleListSection>

            <CollapsibleListSection
              icon={<MessageSquare className="size-3.5 shrink-0" />}
              title={t('bots.home.sessionsTitle')}
              dataAttr={{ 'data-bot-home-sessions': '' }}
              trailing={viewingWorkSession && onOpenSession ? (
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-6 shrink-0 px-2 text-[11px]"
                  onClick={() => void onOpenSession(bot.homePath, api.homeOpen ? botHomeIdFor(bot.id) : (bot.homeSessionId ?? botHomeIdFor(bot.id)))}
                >
                  <MessageSquare className="size-3" />
                  {t('bots.home.backToHome')}
                </Button>
              ) : undefined}
            >
              {bot.workSessions?.length ? (
                <ul className="space-y-0.5">
                  {bot.workSessions.map((work) => {
                    const workFolderPath = work.projectPath ?? bot.homePath
                    const existing = projectSessionsMap[workFolderPath]?.sessions?.find((s) => s.sessionId === work.sessionId)
                    const session: SessionHistoryEntry = existing ?? {
                      sessionId: work.sessionId,
                      title: work.title,
                      provider: bot.harnessId,
                      acpAgentId: bot.acpAgentId,
                      lastActiveAt: '',
                      messageCount: 0,
                    }
                    return (
                      <li key={work.sessionId}>
                        <SessionRow
                          session={session}
                          folderPath={workFolderPath}
                          animateTitle={false}
                          showHarnessIcon
                          onSwitchSession={(folderPath, sessionId) => {
                            void onOpenSession?.(folderPath, sessionId)
                          }}
                          onPinSession={() => {}}
                          onSettleSession={handleSettleSession}
                          onRenameSession={() => {}}
                          onDeleteSession={() => {}}
                        />
                      </li>
                    )
                  })}
                </ul>
              ) : (
                <p className="px-2 py-1 text-xs text-muted-foreground/70">{t('bots.home.sessionsEmpty')}</p>
              )}
            </CollapsibleListSection>

            <CollapsibleListSection
              icon={<CalendarClock className="size-3.5 shrink-0" />}
              title={t('settings.bots.routines.title')}
              dataAttr={{ 'data-bot-home-routines': '' }}
            >
              <BotRoutinesPanel key={bot.id} botId={bot.id} api={api} flat />
            </CollapsibleListSection>

            {import.meta.env.DEV && (
              <DevBotSessionsSection botId={bot.id} api={api} />
            )}
          </>
        )}
      </div>
    </div>
  )
}
