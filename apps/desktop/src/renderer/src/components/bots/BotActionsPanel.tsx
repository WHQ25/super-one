import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowLeft, Code2, FlaskConical, Loader2, Play, RefreshCw, Search, X } from 'lucide-react'
import { toast } from 'sonner'
import { Alert, AlertDescription } from '@superone/ui/components/ui/alert'
import { Badge } from '@superone/ui/components/ui/badge'
import { Button } from '@superone/ui/components/ui/button'
import { cn } from '@superone/ui/lib/utils'
import type { BotManagementAPI } from '@superone/shared/bot-management'
import type { BotActionItemView, BotBehaviorDryRunResult, BotBehaviorsView } from '@superone/shared/bot-program'
import { BehaviorCodeCard } from './BehaviorCodeCard'
import { BehaviorDryRunTrace } from './BehaviorDryRunTrace'

const P = 'settings.bots.behaviors'

function actionTitle(action: BotActionItemView): string {
  return action.displayName?.trim() || action.name
}

function actionStatusDotClass(lastTestOk: boolean | undefined): string {
  if (lastTestOk === true) return 'bg-emerald-500'
  if (lastTestOk === false) return 'bg-destructive'
  return 'bg-muted-foreground/35'
}

export interface BotActionsPanelProps {
  botId: string
  api?: BotManagementAPI
  initialView?: BotBehaviorsView
  initialSelectedFile?: string
  onTitleChange?: (title: string) => void
}

export function BotActionsPanel({
  botId,
  api = window.app?.bots,
  initialView,
  initialSelectedFile,
  onTitleChange,
}: BotActionsPanelProps) {
  const { t } = useTranslation()
  const [view, setView] = useState<BotBehaviorsView | null>(initialView ?? null)
  const [loading, setLoading] = useState(!initialView)
  const [error, setError] = useState<string | null>(null)
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [selectedFile, setSelectedFile] = useState<string | null>(initialSelectedFile ?? null)
  const [dryRuns, setDryRuns] = useState<Record<string, BotBehaviorDryRunResult>>({})

  const load = useCallback(async (quiet = false) => {
    if (!api?.behaviors) {
      setLoading(false)
      return
    }
    if (!quiet) setLoading(true)
    setError(null)
    try {
      setView(await api.behaviors(botId))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }, [api, botId])

  useEffect(() => {
    if (initialView) return
    const controller = new AbortController()
    queueMicrotask(() => { if (!controller.signal.aborted) void load(false) })
    const stopBots = api?.onChanged?.(() => { void load(true) })
    const stopHome = api?.onHomeChanged?.((changedBotId) => {
      if (changedBotId === botId) void load(true)
    })
    return () => {
      controller.abort()
      stopBots?.()
      stopHome?.()
    }
  }, [api, botId, initialView, load])

  useEffect(() => {
    onTitleChange?.(t(`${P}.actionsTabTitle`))
  }, [onTitleChange, t])

  const actions = useMemo<BotActionItemView[]>(() => view?.actions ?? [], [view])

  const filteredActions = useMemo(() => {
    const keyword = query.trim().toLowerCase()
    if (!keyword) return actions
    return actions.filter((action) => (
      action.name.toLowerCase().includes(keyword)
      || (action.displayName?.toLowerCase().includes(keyword) ?? false)
      || action.file.toLowerCase().includes(keyword)
      || (action.description?.toLowerCase().includes(keyword) ?? false)
    ))
  }, [actions, query])

  const explicitAction = useMemo(
    () => (selectedFile ? actions.find((item) => item.file === selectedFile) ?? null : null),
    [actions, selectedFile],
  )
  const activeAction = explicitAction ?? filteredActions[0] ?? null
  const detailVisibleNarrow = Boolean(explicitAction)

  const handleRunTest = async (file?: string) => {
    if (!api?.runBehaviorTests) return
    setBusyKey(`test:${file ?? 'all'}`)
    try {
      const result = await api.runBehaviorTests(botId, 'actions', file)
      if (result.ok) toast.success(t(`${P}.testsPassed`, { count: result.files.length }))
      else toast.error(result.files.find((item) => !item.ok)?.error || t(`${P}.testsFailed`))
      await load(true)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    } finally {
      setBusyKey(null)
    }
  }

  const handleDryRun = async (file: string) => {
    if (!api?.dryRunBehavior) return
    setBusyKey(`dry:${file}`)
    try {
      const result = await api.dryRunBehavior(botId, { scope: 'actions', file, event: {} })
      setDryRuns((prev) => ({ ...prev, [file]: result }))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    } finally {
      setBusyKey(null)
    }
  }

  if (loading) {
    return (
      <div className="flex h-full items-center justify-center gap-2 text-xs text-muted-foreground">
        <Loader2 className="size-4 animate-spin" />
        {t('common.loading')}
      </div>
    )
  }

  if (error && !view) {
    return (
      <div className="p-4">
        <Alert variant="destructive">
          <AlertDescription className="flex items-center justify-between gap-2">
            <span>{error}</span>
            <Button size="sm" variant="outline" onClick={() => void load(false)}>{t('common.retry')}</Button>
          </AlertDescription>
        </Alert>
      </div>
    )
  }

  return (
    <div className="flex h-full flex-col overflow-hidden" data-bot-actions-panel={botId}>
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border/60 px-4 py-2.5">
        <div className="flex items-center gap-2">
          <Code2 className="size-4 text-foreground" />
          <h2 className="text-sm font-semibold text-foreground">{t(`${P}.actionsTitle`)}</h2>
          <Badge variant="outline" className="h-5 px-1.5 text-[11px] font-normal">{actions.length}</Badge>
        </div>
        <div className="flex items-center gap-1.5">
          <Button
            size="sm"
            variant="outline"
            className="h-7 px-2 text-xs"
            disabled={busyKey !== null || actions.length === 0}
            onClick={() => void handleRunTest()}
          >
            <FlaskConical className="size-3.5" />
            {t(`${P}.runActionTests`)}
          </Button>
          <Button size="sm" variant="ghost" className="size-7 px-0" aria-label={t('common.refresh')} onClick={() => void load(true)}>
            <RefreshCw className="size-3.5" />
          </Button>
        </div>
      </header>
      <p className="border-b border-border/60 px-4 py-2 text-xs text-muted-foreground" data-action-draft-notice="">
        {t(`${P}.actionsDraftNotice`)}
      </p>

      {actions.length === 0 ? (
        <div className="flex flex-1 items-center justify-center p-6">
          <div className="max-w-sm rounded-lg border border-dashed border-border/70 px-6 py-10 text-center text-xs text-muted-foreground">
            {t(`${P}.noActions`)}
          </div>
        </div>
      ) : (
        <div className="@container relative flex min-h-0 flex-1 overflow-hidden">
          <aside className="flex min-h-0 w-full flex-col @2xl:w-72 @2xl:shrink-0 @2xl:border-r @2xl:border-border/60">
            <div className="shrink-0 border-b border-border/50 px-3 py-2">
              <div className="flex h-7 items-center gap-1.5 rounded-md border border-border/70 bg-muted/25 px-2 focus-within:border-foreground/30">
                <Search className="size-3.5 shrink-0 text-muted-foreground" />
                <input
                  type="text"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder={t(`${P}.searchActions`)}
                  aria-label={t(`${P}.searchActions`)}
                  className="min-w-0 flex-1 bg-transparent text-xs text-foreground placeholder:text-muted-foreground focus:outline-none"
                />
                {query && (
                  <button
                    type="button"
                    aria-label={t('common.close')}
                    onClick={() => setQuery('')}
                    className="cursor-pointer text-muted-foreground hover:text-foreground"
                  >
                    <X className="size-3" />
                  </button>
                )}
              </div>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto p-2">
              {filteredActions.length === 0 ? (
                <p className="px-2 py-6 text-center text-xs text-muted-foreground">
                  {t(`${P}.noMatchingActions`)}
                </p>
              ) : (
                <ul className="space-y-1">
                  {filteredActions.map((action) => {
                    const isSelected = activeAction?.file === action.file
                    const title = actionTitle(action)
                    return (
                      <li key={action.file}>
                        <button
                          type="button"
                          data-action-card={action.name}
                          aria-pressed={isSelected}
                          onClick={() => setSelectedFile(action.file)}
                          className={cn(
                            'flex w-full cursor-pointer flex-col gap-1 rounded-lg border px-2.5 py-2 text-left transition-colors',
                            isSelected
                              ? 'border-primary/40 bg-accent/70 text-foreground'
                              : 'border-transparent hover:border-border/60 hover:bg-muted/40',
                          )}
                        >
                          <span className="truncate text-xs font-medium text-foreground">{title}</span>
                          {action.description && (
                            <p className="line-clamp-2 text-[11px] leading-[1.35] text-muted-foreground">
                              {action.description}
                            </p>
                          )}
                          <span className="truncate font-mono text-[10px] text-muted-foreground/80">
                            {action.file}
                          </span>
                        </button>
                      </li>
                    )
                  })}
                </ul>
              )}
            </div>
          </aside>

          <section
            data-action-detail={activeAction?.name ?? ''}
            className={cn(
              'min-h-0 flex-1 flex-col overflow-hidden bg-background',
              detailVisibleNarrow
                ? 'absolute inset-0 z-10 flex @2xl:static @2xl:z-auto'
                : 'hidden @2xl:flex',
            )}
          >
            {!activeAction ? (
              <div className="flex flex-1 items-center justify-center p-6 text-xs text-muted-foreground">
                {query.trim() ? t(`${P}.noMatchingActions`) : t(`${P}.selectAction`)}
              </div>
            ) : (
              <>
                <div className="flex shrink-0 items-start justify-between gap-2 border-b border-border/60 px-4 py-2.5">
                  <div className="flex min-w-0 items-start gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="size-6 shrink-0 px-0 @2xl:hidden"
                      aria-label={t('common.back')}
                      onClick={() => setSelectedFile(null)}
                    >
                      <ArrowLeft className="size-3.5" />
                    </Button>
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex min-w-0 items-center gap-2">
                        <span className={cn('size-2 shrink-0 rounded-full', actionStatusDotClass(activeAction.lastTestOk))} />
                        <span className="truncate text-xs font-semibold text-foreground">{actionTitle(activeAction)}</span>
                      </div>
                      <p
                        data-action-description=""
                        className="line-clamp-2 pl-4 text-[11px] leading-[1.35] text-muted-foreground"
                      >
                        {activeAction.description || t(`${P}.actionNoDescription`)}
                      </p>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {activeAction.testFile && (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className={cn(
                          'h-7 gap-1 px-2 text-xs',
                          activeAction.lastTestOk === true && 'text-emerald-600 dark:text-emerald-400',
                          activeAction.lastTestOk === false && 'text-destructive',
                        )}
                        disabled={busyKey !== null}
                        onClick={() => void handleRunTest(activeAction.testFile)}
                      >
                        <FlaskConical className="size-3.5" />
                        {activeAction.lastTestOk === true ? '✓' : activeAction.lastTestOk === false ? '✕' : ''}
                      </Button>
                    )}
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-7 gap-1 px-2 text-xs"
                      aria-label={t(`${P}.dryRun`)}
                      title={t(`${P}.dryRun`)}
                      disabled={busyKey !== null}
                      onClick={() => void handleDryRun(activeAction.file)}
                    >
                      {busyKey === `dry:${activeAction.file}` ? <Loader2 className="size-3 animate-spin" /> : <Play className="size-3" />}
                      {t(`${P}.dryRun`)}
                    </Button>
                  </div>
                </div>

                <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4 text-xs">
                  {activeAction.lastTestError && (
                    <p className="break-words rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-2 font-mono text-[11px] text-destructive">
                      {activeAction.lastTestError}
                    </p>
                  )}

                  <BehaviorCodeCard
                    key={activeAction.file}
                    fileName={activeAction.file}
                    filePath={activeAction.absPath}
                    isLocal
                    value={activeAction.source ?? ''}
                    editorClassName="h-[420px] w-full overflow-hidden border-t border-border/50 bg-muted/20"
                  />

                  {dryRuns[activeAction.file] && <BehaviorDryRunTrace result={dryRuns[activeAction.file]!} />}

                  {activeAction.testFile && (
                    <BehaviorCodeCard
                      key={activeAction.testFile}
                      fileName={activeAction.testFile}
                      filePath={activeAction.testAbsPath}
                      isLocal
                      value={activeAction.testSource ?? ''}
                      defaultOpen={false}
                    />
                  )}
                </div>
              </>
            )}
          </section>
        </div>
      )}
    </div>
  )
}
