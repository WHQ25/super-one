import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowLeft, Bot, ArrowUp, ArrowDown, Wrench, Check, Loader2, TriangleAlert, CircleSlash } from 'lucide-react'
import { cn } from '@superone/ui/lib/utils'
import { Streamdown } from 'streamdown'
import { BeeIcon, SubagentIdentityTag, dedupeSubagentDescription } from '@superone/chat-view/presenters/SubagentBlock'
import type { ContentBlock, ChatMessage } from '@superone/shared/agent-types'
import { isOrchestratorDispatchToolName } from '@superone/shared/orchestrator-tools'
import { isHiddenToolBlock } from '@superone/chat-core/turn-process/media-tools'
import { findOrchestratorSpan } from '@superone/chat-core/turn-process/orchestrator-span'
import { useActiveSession } from '@/stores/chat'
import { useSubagentNavigation, type SubagentViewState } from './subagent-navigation-context'
import { getSubagentColorClasses } from '@superone/chat-view/presenters/subagent-colors'
import { type SubagentColorClasses } from '@superone/chat-view/presenters/SubagentBlock'
import { renderJsonlEntry } from './subagent-activity'
import { NestedToolContext } from '../tool-blocks/nested-tool-context'
import {
  buildToolResultMap,
  buildToolErrorMaps,
  collectSubagentSubtree,
  groupSubagentChildren,
  type ToolErrorMaps,
  type JsonlEntry,
} from './subagent-utils'
import { DeferredDetailStatus } from '@superone/chat-view/use-deferred-tool-detail'
import { SubagentBlock, renderChildBlock } from './SubagentBlock'
import { useSubagentCard } from './use-subagent-card'
import { ReasoningBlock } from '../transcript/ReasoningBlock'
import { useSubagentJsonl } from './use-subagent-jsonl'
import {
  streamdownPlugins,
  streamdownRehypePlugins,
  streamdownControls,
  streamdownComponents,
  streamdownLinkSafety,
  formatTokens,
} from '../chat-shared'

const ZERO_TOKENS = { input: 0, output: 0 }

interface SubagentSegment {
  taskBlock: ContentBlock & { type: 'tool_use' }
  childBlocks: ContentBlock[]
  resultBlock?: ContentBlock & { type: 'tool_result' }
}

function findSubagentSegment(messages: ChatMessage[], toolUseId: string): SubagentSegment | null {
  for (const msg of messages) {
    if (!Array.isArray(msg.content)) continue
    let taskBlock: (ContentBlock & { type: 'tool_use' }) | null = null
    for (const b of msg.content) {
      if (b.type === 'tool_use' && b.toolUseId === toolUseId) {
        taskBlock = b
        break
      }
    }
    if (!taskBlock) continue
    if (isOrchestratorDispatchToolName(taskBlock.toolName)) {
      return findOrchestratorSpan(msg.content, toolUseId, isHiddenToolBlock)
    }
    const childBlocks = collectSubagentSubtree(msg.content, toolUseId)
    let resultBlock: (ContentBlock & { type: 'tool_result' }) | undefined
    for (const b of msg.content) {
      if (b.type === 'tool_result' && b.toolUseId === toolUseId) { resultBlock = b; break }
    }
    return { taskBlock, childBlocks, resultBlock }
  }
  return null
}

export function SubagentFullView({ view }: { view: SubagentViewState }) {
  const { t } = useTranslation()
  const nav = useSubagentNavigation()
  const messages = useActiveSession((s) => s.messages)
  const colorIdx = useActiveSession((s) => s.subagentColors[view.toolUseId])
  const segment = useMemo(() => findSubagentSegment(messages, view.toolUseId), [messages, view.toolUseId])

  if (!segment) {
    return (
      <ViewShell colors={getSubagentColorClasses(colorIdx)} title={t('chat.subagent.notFound', 'Subagent not found')} onClose={nav.close}>
        <div className="px-3 py-3 text-xs text-muted-foreground">
          {t('chat.subagent.notFound', 'Subagent not found')}
        </div>
      </ViewShell>
    )
  }
  return <SubagentFullViewBody key={view.toolUseId} segment={segment} />
}

function SubagentFullViewBody({ segment: shell }: { segment: SubagentSegment }) {
  const { t } = useTranslation()
  const nav = useSubagentNavigation()
  const isStreaming = useActiveSession((s) => s.status === 'streaming')
  const {
    taskBlock,
    childBlocks,
    deferred,
    rawResultText,
    progress,
    taskInput,
    isAsync,
    isRunning,
    isFailed,
    isStopped,
    outputFile,
  } = useSubagentCard({ taskBlock: shell.taskBlock, childBlocks: shell.childBlocks, resultBlock: shell.resultBlock, open: true, isStreaming })
  const toolUseId = taskBlock.toolUseId
  const tokens = useActiveSession((s) => s.subagentTokens[toolUseId] ?? ZERO_TOKENS)
  const colorIdx = useActiveSession((s) => s.subagentColors[toolUseId])
  const colors = useMemo(() => getSubagentColorClasses(colorIdx), [colorIdx])

  const toolResultMap = useMemo(() => buildToolResultMap(childBlocks), [childBlocks])
  const toolErrorMaps = useMemo(() => buildToolErrorMaps(childBlocks), [childBlocks])
  const childItems = useMemo(() => groupSubagentChildren(childBlocks, toolUseId), [childBlocks, toolUseId])
  const syncToolCount = useMemo(
    () => childItems.reduce((n, item) => (item.kind === 'subagent' || item.block.type === 'tool_use' ? n + 1 : n), 0),
    [childItems],
  )

  // Tool activity arrives either as inline childBlocks (ordinary nested calls) or
  // via the task_progress/JSONL channel when the agent ran in its own session
  // (background agents AND workflow-spawned parallel agents, which are NOT
  // run_in_background yet have no inline blocks). Mirror SubagentBlock: with no
  // inline children, surface the progress channel — else a nested non-async agent
  // shows an empty body with its tools hidden in the full view.
  const usesProgressActivity = childItems.length === 0
  const isGrokChatHistory = !!outputFile && (outputFile.endsWith('chat_history.jsonl') || outputFile.endsWith('transcript.jsonl'))
  const { entries: jsonlEntries, resultText: jsonlResultText } = useSubagentJsonl({
    toolUseId,
    taskResultText: taskBlock.taskResultText,
    outputFile,
    enabled: usesProgressActivity && !!outputFile,
    isRunning,
    skipAuthoritativeRead: isGrokChatHistory,
  })

  // task_progress is live store state and is lost on history reload; the same
  // history/usage is persisted onto the Agent block (taskToolHistory/taskUsage).
  // Prefer live, fall back to persisted so a reloaded session still renders activity.
  const activityHistory = (progress?.toolHistory?.length ? progress.toolHistory : taskBlock.taskToolHistory) ?? []
  const asyncEntries: JsonlEntry[] = jsonlEntries.length > 0
    ? jsonlEntries
    : activityHistory.map((tool) => ({ type: 'tool' as const, toolName: tool.toolName, description: tool.description }))
  const toolCount = usesProgressActivity
    ? (progress?.toolUses ?? taskBlock.taskUsage?.toolUses ?? asyncEntries.reduce((n, e) => (e.type === 'tool' ? n + 1 : n), 0))
    : syncToolCount
  const hasTokens = tokens.input > 0 || tokens.output > 0
  const asyncTokens = progress?.totalTokens ?? taskBlock.taskUsage?.totalTokens ?? 0
  const headerTitle = taskInput.description || taskInput.name || taskInput.subagentType || t('chat.subagent.title', 'Subagent')
  const outputText = isAsync
    ? (jsonlResultText ?? taskBlock.taskResultText)
    : rawResultText

  return (
    <div className="flex h-full min-w-0 flex-col">
      <div className="flex items-center gap-2 border-b border-border/40 bg-muted/30 px-3 py-2 text-xs">
        <button
          type="button"
          onClick={() => nav.close()}
          title={t('chat.codexCollab.backToMain', 'Back')}
          aria-label={t('chat.codexCollab.backToMain', 'Back')}
          className="inline-flex items-center justify-center rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <ArrowLeft className="size-3.5" />
        </button>
        {taskInput.isSwarmWorker ? (
          <BeeIcon color="currentColor" className={cn('size-4 shrink-0', colors.text)} />
        ) : (
          <Bot className={cn('size-3.5 shrink-0', colors.text)} />
        )}
        <SubagentIdentityTag input={taskInput} colors={colors} />
        <span className="min-w-0 truncate font-medium text-foreground">
          {dedupeSubagentDescription(headerTitle, taskInput)}
        </span>
        <span className="ml-auto flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
          {isRunning ? (
            <Loader2 className="size-3 animate-spin" />
          ) : isFailed ? (
            <TriangleAlert className="size-3 text-amber-600 dark:text-amber-400" />
          ) : isStopped ? (
            <CircleSlash className="size-3 text-muted-foreground" />
          ) : (
            <Check className="size-3 text-success" />
          )}
          {toolCount > 0 && (
            <span className="inline-flex items-center gap-0.5">
              <Wrench className="size-3" />
              {toolCount}
            </span>
          )}
          {isAsync ? (
            asyncTokens > 0 && (
              <>
                {toolCount > 0 && <span>·</span>}
                <span className="tabular-nums">{formatTokens(asyncTokens)}</span>
              </>
            )
          ) : (
            <>
              {hasTokens && toolCount > 0 && <span>·</span>}
              {tokens.input > 0 && (
                <span className="inline-flex items-center gap-0.5 tabular-nums">
                  <ArrowUp className="size-2.5" />
                  {formatTokens(tokens.input)}
                </span>
              )}
              {tokens.output > 0 && (
                <span className="inline-flex items-center gap-0.5 tabular-nums">
                  <ArrowDown className="size-2.5" />
                  {formatTokens(tokens.output)}
                </span>
              )}
            </>
          )}
        </span>
      </div>

      <div className="flex-1 overflow-y-auto">
        <div className="chat-md mx-auto w-full min-w-0 max-w-3xl px-3 py-3">
          {taskInput.prompt && (
            <div className="mb-3">
              <div className="mb-1 flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                <span>{t('chat.subagent.prompt')}</span>
                {taskInput.model && (
                  <span className="rounded bg-muted px-1 py-px text-xs normal-case">{taskInput.model}</span>
                )}
              </div>
              <div className={cn('rounded border-l-2 bg-muted/30 px-3 py-2 text-xs leading-relaxed text-foreground', colors.borderL)}>
                <SubagentViewMarkdown text={taskInput.prompt} className="[&>*:first-child]:mt-0 [&>*:last-child]:mb-0" />
              </div>
            </div>
          )}

          <DeferredDetailStatus status={deferred.status} onRetry={deferred.retry} className="px-1 py-2 text-xs text-muted-foreground" />
          {usesProgressActivity ? (
            // Full view: tools are expandable for detail inspection.
            <NestedToolContext.Provider value={{ defaultAutoExpand: false, allowExpand: true }}>
              <div className="space-y-2">
                {asyncEntries.map((entry, i) => renderJsonlEntry(entry, i, isRunning && i === asyncEntries.length - 1))}
                {asyncEntries.length === 0 && !deferred.status && (
                  <div className="px-1 py-2 text-xs text-muted-foreground">
                    {isRunning ? t('chat.subagent.running') : t('chat.subagent.noActivity', 'No activity recorded')}
                  </div>
                )}
              </div>
            </NestedToolContext.Provider>
          ) : (
            <NestedToolContext.Provider value={{ defaultAutoExpand: false, allowExpand: true }}>
              <div className="space-y-2">
                {childItems.map((item, i) =>
                  item.kind === 'subagent' ? (
                    <SubagentBlock
                      key={`sa-${item.segment.taskBlock.toolUseId}`}
                      taskBlock={item.segment.taskBlock}
                      childBlocks={item.segment.childBlocks}
                      resultBlock={item.segment.resultBlock}
                      isStreaming={isStreaming}
                    />
                  ) : (
                    // Same sealing rule as the main turn: only the trailing block can still be live.
                    renderFullViewBlock(item.block, i, isRunning, isRunning && i === childItems.length - 1, toolResultMap, toolErrorMaps)
                  )
                )}
              </div>
            </NestedToolContext.Provider>
          )}

          {outputText && !(isAsync && isRunning) && (
            <div className="mt-4 border-t border-border/30 pt-3">
              <div className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                {t('chat.subagent.output')}
              </div>
              <SubagentViewMarkdown text={outputText} />
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

function ViewShell({ colors, title, onClose, children }: {
  colors: SubagentColorClasses
  title: string
  onClose: () => void
  children: React.ReactNode
}) {
  const { t } = useTranslation()
  return (
    <div className="flex h-full min-w-0 flex-col">
      <div className="flex items-center gap-2 border-b border-border/40 bg-muted/30 px-3 py-2 text-xs">
        <button
          type="button"
          onClick={onClose}
          title={t('chat.codexCollab.backToMain', 'Back')}
          aria-label={t('chat.codexCollab.backToMain', 'Back')}
          className="inline-flex items-center justify-center rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <ArrowLeft className="size-3.5" />
        </button>
        <Bot className={cn('size-3.5 shrink-0', colors.text)} />
        <span className="min-w-0 truncate font-medium text-foreground">{title}</span>
      </div>
      <div className="flex-1 overflow-y-auto">{children}</div>
    </div>
  )
}

function SubagentViewMarkdown({ text, isAnimating, className }: {
  text: string
  isAnimating?: boolean
  className?: string
}) {
  return (
    <Streamdown
      className={cn('chat-md text-xs', className)}
      plugins={streamdownPlugins}
      rehypePlugins={streamdownRehypePlugins}
      components={streamdownComponents}
      controls={streamdownControls}
      linkSafety={streamdownLinkSafety}
      isAnimating={isAnimating}
    >
      {text}
    </Streamdown>
  )
}

/** Render a sync subagent child block (text / thinking / tool). */
function renderFullViewBlock(
  block: ContentBlock,
  index: number,
  isStreaming: boolean,
  isLive: boolean,
  toolResultMap: Map<string, string>,
  errorMaps: ToolErrorMaps,
) {
  switch (block.type) {
    case 'text':
      return <SubagentViewMarkdown key={index} text={block.text} isAnimating={isStreaming} />
    case 'thinking':
      return (
        <ReasoningBlock
          key={index}
          text={block.thinking}
          startedAt={block.startedAt}
          endedAt={block.endedAt}
          blockDone={!isLive}
          showContent={block.thinking.trim().length > 0}
        />
      )
    default:
      return renderChildBlock(block, index, isStreaming, toolResultMap, errorMaps)
  }
}
