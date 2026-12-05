import { useTranscriptState } from '@superone/ui/lib/chat/transcript-state'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  type ReactNode,
} from 'react'
import { useTranslation } from 'react-i18next'
import { Ban, ChevronRight, FileDiff, TriangleAlert } from 'lucide-react'
import type { BashEditDiff } from '@superone/shared/agent-types'
import { bashEditToolUses, summarizeBashEditDiff, type BashEditToolUse } from '@superone/shared/bash-edit-diff'
import { cn } from '@superone/ui/lib/utils'
import { TerminalCommandOutput } from './TerminalCommandOutput'
import { extractToolError } from './tool-block-utils'
import { ToolIcon } from './ToolIcon'
import { ToolName } from './ToolRow'
import { ToolOperationDetails } from './ToolOperationDetails'
import { useRunningSeconds } from '../use-working-duration'
import { useLatestRef } from '../use-latest-ref'

const BASH_LOAD_CHUNK = 50

export interface BashOutputSnapshot {
  content: string
  finished: boolean
  outputPath?: string
}

export interface BashTaskSnapshot {
  completed?: boolean
  status?: 'completed' | 'failed' | 'stopped'
}

export interface BashTerminalPresenterProps {
  toolUseId: string
  /** When the call opened (`tool_use.startedAt`); anchors the running timer. */
  startedAt?: number
  command: string
  description?: string
  fallbackResult?: string
  isStreaming: boolean
  isDenied?: boolean
  isError?: boolean
  timeoutMs?: number
  isTimedOut?: boolean
  resultOutputPath?: string
  runInBackground?: boolean
  autoExpand?: boolean
  allowExpand?: boolean
  backgroundActivity?: boolean
  trailingAction?: ReactNode
  bashOutput?: BashOutputSnapshot
  taskProgress?: BashTaskSnapshot
  isPendingPermission?: boolean
  onExpandedChange?: (expanded: boolean) => void
  detailStatus?: string
  onDetailRetry?: () => void
  readOutputFile: (path: string, lines: number) => Promise<string>
  readOutputMore: (toolUseId: string, lines: number) => Promise<string>
  renderAnsiText: (text: string) => ReactNode
  /**
   * Working-tree diff the command produced. Collapsed, the header carries the
   * file / line totals; expanded, the output folds behind its own toggle and each
   * file draws as the Edit / Write / Delete row `renderFileTool` returns.
   */
  bashEditDiff?: BashEditDiff
  renderFileTool?: (row: BashEditToolUse) => ReactNode
}

/** Footnote for what the diff could not show; null when every file is on screen. */
function bashEditDiffNote(
  diff: BashEditDiff,
  rowCount: number,
  t: (key: string, options?: Record<string, unknown>) => string,
): string | null {
  const hidden = Math.max(0, diff.files.length + diff.moreFiles - rowCount)
  const parts: string[] = []
  if (hidden > 0) parts.push(t('chat.toolBlock.moreFilesChanged', { count: hidden }))
  if (diff.unavailable) parts.push(t('chat.toolBlock.editDiffUnavailable'))
  return parts.length > 0 ? parts.join(' · ') : null
}

export function BashTerminalPresenter({
  toolUseId,
  startedAt,
  command,
  description,
  fallbackResult,
  isStreaming,
  isDenied,
  isError,
  timeoutMs,
  isTimedOut,
  resultOutputPath,
  runInBackground,
  autoExpand,
  allowExpand = true,
  backgroundActivity,
  trailingAction,
  bashOutput,
  taskProgress,
  isPendingPermission,
  onExpandedChange,
  detailStatus,
  onDetailRetry,
  readOutputFile,
  readOutputMore,
  renderAnsiText,
  bashEditDiff,
  renderFileTool,
}: BashTerminalPresenterProps) {
  const { t } = useTranslation()
  const editRows = useMemo(
    () => (bashEditDiff ? bashEditToolUses(toolUseId, bashEditDiff) : []),
    [bashEditDiff, toolUseId],
  )
  const editSummary = useMemo(() => (bashEditDiff ? summarizeBashEditDiff(bashEditDiff) : null), [bashEditDiff])
  const editNote = bashEditDiff ? bashEditDiffNote(bashEditDiff, editRows.length, t) : null
  // A git state command's deliberate skip has no files to list: plain Bash layout.
  const hasEdits = !!bashEditDiff && !!renderFileTool && !!editSummary && editSummary.files > 0
  const outputExpired = !!resultOutputPath && (!bashOutput || (!bashOutput.content && bashOutput.finished)) && !isStreaming
  const scrollRef = useRef<HTMLDivElement>(null)
  const sentinelRef = useRef<HTMLDivElement>(null)
  const taskCompleted = taskProgress?.completed === true
  const isLiveRunning = !!bashOutput && !bashOutput.finished && !taskCompleted
  const hasResult = !!fallbackResult || isDenied
  const hasTaskState = !!taskProgress
  const treatAsBackground = backgroundActivity || runInBackground
  const isRunning = (isStreaming && !hasResult && !isPendingPermission)
    || isLiveRunning
    || (treatAsBackground && hasTaskState && !taskCompleted)
  const backgroundFailed = taskProgress?.status === 'failed'
  const backgroundStopped = !!taskProgress?.status
    && taskProgress.status !== 'completed'
    && !backgroundFailed
  const showError = (isError || backgroundFailed) && !isDenied
  const holdOpenForBackgroundTask = treatAsBackground
    ? (hasTaskState ? taskProgress.completed !== true : isRunning)
    : false
  // An edit block opens on the file-diff setting (`autoExpand` carries it); a
  // plain command only holds itself open while a background task runs.
  const autoExpanded = allowExpand && (holdOpenForBackgroundTask || (autoExpand === true && hasEdits))
  const [expanded, setExpanded, expandedRestored] = useTranscriptState(`bash-${toolUseId}`, allowExpand && autoExpand ? autoExpanded : false)
  // Behind the file rows the output is a second toggle, shut unless the command
  // itself went wrong — a half-applied sed is what the user needs to see first.
  const outputWentWrong = isError || isDenied || isTimedOut === true
  const [outputOpen, setOutputOpen, outputRestored] = useTranscriptState(`bash-output-${toolUseId}`, outputWentWrong)
  const previousWrong = useRef(outputWentWrong)
  useEffect(() => {
    if (outputWentWrong && (!outputRestored || !previousWrong.current)) setOutputOpen(true)
    previousWrong.current = outputWentWrong
  }, [outputWentWrong, outputRestored, setOutputOpen])
  const outputVisible = expanded && (!hasEdits || outputOpen)
  const [outputFull, setOutputFull] = useTranscriptState(`bash-full-${toolUseId}`, false)
  const [extraContent, setExtraContent] = useTranscriptState(`bash-extra-${toolUseId}`, '')
  const [loadedLines, setLoadedLines] = useTranscriptState(`bash-lines-${toolUseId}`, BASH_LOAD_CHUNK)
  const [hasMore, setHasMore] = useTranscriptState(`bash-more-${toolUseId}`, true)
  const loadingRef = useRef(false)
  const prevExtraRef = useRef('')
  const prevScrollHeightRef = useRef(0)
  const [restoredContent, setRestoredContent, contentRestored] = useTranscriptState<string | null>(`bash-content-${toolUseId}`, outputExpired ? null : '')
  const restoredRef = useRef(contentRestored && restoredContent !== null)
  const previousAuto = useRef({ allowExpand, autoExpand, autoExpanded })

  useEffect(() => {
    const previous = previousAuto.current
    previousAuto.current = { allowExpand, autoExpand, autoExpanded }
    if (expandedRestored && previous.allowExpand === allowExpand && previous.autoExpand === autoExpand && previous.autoExpanded === autoExpanded) return
    if (!allowExpand) {
      setExpanded(false)
      return
    }
    setExpanded(autoExpand ? autoExpanded : false)
  }, [allowExpand, autoExpand, autoExpanded, expandedRestored, setExpanded])

  useEffect(() => { onExpandedChange?.(expanded) }, [expanded, onExpandedChange])

  useEffect(() => {
    if (!outputVisible) setOutputFull(false)
  }, [outputVisible, setOutputFull])

  useEffect(() => {
    if (!outputExpired || !resultOutputPath || restoredRef.current) return
    restoredRef.current = true
    void readOutputFile(resultOutputPath, BASH_LOAD_CHUNK).then((content) => {
      setRestoredContent(content || '')
    })
  }, [outputExpired, readOutputFile, resultOutputPath, setRestoredContent])

  const liveContent = outputExpired
    ? (restoredContent || '')
    : (bashOutput?.content || fallbackResult || '')
  // loadMore reads the tail after its await.
  const liveContentRef = useLatestRef(liveContent)
  const outputPath = bashOutput?.outputPath || (restoredContent ? resultOutputPath : undefined)
  const isLive = isLiveRunning
  const content = extraContent ? `${extraContent}\n${liveContent}` : liveContent
  const fileExpired = outputExpired && restoredContent === ''

  const localElapsed = useRunningSeconds(startedAt, Boolean(isRunning))

  useEffect(() => {
    if (isLive && !outputFull && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight
    }
  }, [liveContent, isLive, outputFull])

  useLayoutEffect(() => {
    if (extraContent && extraContent !== prevExtraRef.current) {
      const element = scrollRef.current
      if (element && !outputFull) element.scrollTop = element.scrollHeight - prevScrollHeightRef.current
      prevExtraRef.current = extraContent
    }
  }, [extraContent, outputFull])

  const loadMore = useCallback(async () => {
    if (!outputPath || isLive || loadingRef.current || !hasMore) return
    loadingRef.current = true
    prevScrollHeightRef.current = scrollRef.current?.scrollHeight ?? 0
    const nextLines = loadedLines + BASH_LOAD_CHUNK
    const loaded = outputExpired
      ? await readOutputFile(outputPath, nextLines)
      : (await readOutputMore(toolUseId, nextLines)) || await readOutputFile(outputPath, nextLines)
    const resultLineCount = loaded.split('\n').length
    if (resultLineCount <= loadedLines) {
      setHasMore(false)
    } else {
      const currentTail = liveContentRef.current
      const prefix = loaded.split('\n').slice(0, -currentTail.split('\n').length)
      setExtraContent(prefix.join('\n'))
      setLoadedLines(nextLines)
    }
    loadingRef.current = false
  }, [hasMore, isLive, loadedLines, outputExpired, outputPath, readOutputFile, readOutputMore, toolUseId, setExtraContent, setHasMore, setLoadedLines, liveContentRef])

  useEffect(() => {
    if (isLive || !outputVisible || !hasMore || !outputPath) return
    const element = scrollRef.current
    const sentinel = sentinelRef.current
    if (!element || !sentinel) return
    const observer = new IntersectionObserver(
      (entries) => { if (entries[0].isIntersecting) void loadMore() },
      { root: outputFull ? null : element, threshold: 0.1 },
    )
    observer.observe(sentinel)
    return () => observer.disconnect()
  }, [outputVisible, hasMore, isLive, loadMore, outputFull, outputPath])

  const outputPanel = fileExpired ? (
    <div className="px-3 py-1.5 text-xs text-muted-foreground/50 italic">
      {t('chat.toolBlock.outputFileExpired', { path: resultOutputPath!.split('/').pop() })}
    </div>
  ) : (
    <TerminalCommandOutput
      command={command}
      hasOutput={!!content}
      outputRef={scrollRef}
      outputVersion={content}
      outputFull={outputFull}
      onOutputFullChange={setOutputFull}
      outputPrefix={!isLive && hasMore && outputPath ? <div ref={sentinelRef} className="h-px" /> : undefined}
    >
      {outputExpired && restoredContent === null ? (
        <div className="animate-shimmer text-terminal-dim">{t('common.loading')}</div>
      ) : detailStatus && !content ? (
        <div className="text-terminal-dim" role="status">
          {detailStatus}
          {onDetailRetry && (
            <button
              type="button"
              className="ml-2 underline"
              onClick={(event) => { event.stopPropagation(); onDetailRetry() }}
            >
              {t('common.retry')}
            </button>
          )}
        </div>
      ) : content ? (
        <div className={showError ? 'text-amber-300' : 'text-terminal-muted'}>
          {renderAnsiText(showError ? extractToolError(content) : content)}
        </div>
      ) : isStreaming ? (
        <div className="text-terminal-muted">
          <span className="animate-shimmer">{t('chat.toolBlock.runningInline')}</span>
          {localElapsed >= 1 && (
            <span className="text-terminal-dim">
              {' '}{localElapsed}s{timeoutMs && !isLive ? ` · timeout ${Math.round(timeoutMs / 1000)}s` : ''}
            </span>
          )}
        </div>
      ) : hasEdits ? (
        <div className="text-terminal-dim">{t('chat.toolBlock.noOutput')}</div>
      ) : null}
    </TerminalCommandOutput>
  )

  return (
    <div data-tool-use-id={toolUseId || undefined} className={cn(
      'tool-node my-0.5 rounded transition-colors',
      allowExpand && 'cursor-pointer',
      isDenied
        ? `denied bg-error/10${allowExpand ? ' hover:bg-error/20' : ''}`
        : showError
          ? `errored bg-warning/10${allowExpand ? ' hover:bg-warning/20' : ''}`
          : `bg-muted/20${allowExpand ? ' hover:bg-muted/40' : ''}`,
      expanded && 'overflow-hidden',
    )}>
      <div
        className="flex items-center gap-1.5 px-2 py-1.5 text-xs"
        onClick={allowExpand ? () => setExpanded((value) => !value) : undefined}
      >
        {isDenied ? (
          <Ban className="size-3 shrink-0 text-error" />
        ) : showError ? (
          <TriangleAlert className="size-3 shrink-0 text-warning" />
        ) : (
          <ToolIcon icon="terminal" className="size-3 shrink-0 text-muted-foreground" />
        )}
        <ToolName streaming={isRunning && !isDenied} tone={isDenied ? 'denied' : showError ? 'error' : 'default'}>
          {isRunning && !isDenied ? t('chat.toolBlock.running') : 'Bash'}
        </ToolName>
        {isRunning && localElapsed >= 1 && (
          <span className="text-muted-foreground tabular-nums">{localElapsed}s</span>
        )}
        {description
          ? <span className="min-w-0 truncate text-muted-foreground">{description}</span>
          : (!expanded || fileExpired || hasEdits) && <span className="min-w-0 truncate text-muted-foreground">{command}</span>}
        {hasEdits && editSummary && !expanded && (
          <span className="flex shrink-0 items-center gap-1.5 text-xs tabular-nums">
            {editSummary.files > 1 && (
              <span
                className="inline-flex items-center gap-0.5 text-muted-foreground"
                title={t('chat.compactMode.filesChanged', { count: editSummary.files })}
              >
                <FileDiff className="size-3" />
                {editSummary.files}
              </span>
            )}
            {(editSummary.added > 0 || editSummary.removed > 0) && (
              <span>
                {editSummary.approximate && <span className="text-muted-foreground">≈</span>}
                {editSummary.added > 0 && <span className="text-success">+{editSummary.added}</span>}
                {editSummary.added > 0 && editSummary.removed > 0 && ' '}
                {editSummary.removed > 0 && <span className="text-error">-{editSummary.removed}</span>}
              </span>
            )}
          </span>
        )}
        {timeoutMs && (
          <span className="rounded bg-muted px-1 py-px text-xs text-muted-foreground">
            {Math.round(timeoutMs / 1000)}s
          </span>
        )}
        {isDenied && <span className="rounded bg-error/20 px-1 py-px text-xs text-error">Denied</span>}
        {showError && (
          <span className="rounded bg-warning/20 px-1 py-px text-xs text-warning">
            {t('chat.toolBlock.error')}
          </span>
        )}
        {backgroundStopped && !showError && (
          <span className="rounded bg-muted px-1 py-px text-xs text-muted-foreground">
            {t('chat.subagent.stopped')}
          </span>
        )}
        {isTimedOut && (
          <span className="rounded bg-error/20 px-1 py-px text-xs text-error">
            {t('chat.toolBlock.timedOut')}
          </span>
        )}
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          {trailingAction}
          {allowExpand && (
            <ChevronRight className={cn(
              'size-3 shrink-0 text-muted-foreground transition-transform duration-200',
              expanded && 'rotate-90',
            )} />
          )}
        </div>
      </div>
      {allowExpand && expanded && (hasEdits ? (
        <ToolOperationDetails outputOpen={outputOpen} onOutputOpenChange={setOutputOpen} outputPanel={outputPanel} note={editNote}>
          {editRows.map((row) => <div key={row.toolUseId}>{renderFileTool!(row)}</div>)}
        </ToolOperationDetails>
      ) : outputPanel)}
    </div>
  )
}
