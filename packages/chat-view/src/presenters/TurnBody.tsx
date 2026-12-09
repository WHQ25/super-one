import { TranscriptStateScope } from '@superone/ui/lib/chat/transcript-state'
import { Fragment, memo, useMemo, type ComponentType, type ReactNode } from 'react'
import { ImageIcon } from 'lucide-react'
import type { BashEditDiff, CodexPlanApprovalState, ContentBlock, McpResourceLink } from '@superone/shared/agent-types'
import type { ToolAppAttachment } from '@superone/shared/mcp-apps'
import type { SuggestedTaskState } from '@superone/shared/suggested-task'
import {
  MIN_PROCESS_SEGMENTS_TO_COLLAPSE,
  type ClaudeSegmentVisibilityOpts,
} from './compact-chat-mode'
import { analyzeCompactTurn, COMPACT_PINNED_VIRTUAL_THRESHOLD } from './turn-compact-analysis'
import type { GroupContentResult, RenderSegment } from './groupContent'
import type { RunContinuation } from './run-display'
import { ModSite, useModMessageId } from '../mod-ui/react'
import { TURN_SEGMENT_CHUNK, type TurnSegmentProps } from './turn-segments'
import { ReviewMarkerPresenter, TurnNoticePresenter } from './TurnMarkers'
import { assistantMessageProps, stringProp, toolGroupProps, toolUseProps, type ToolCallFacts } from '../mod-ui/site-props'
import type { TurnProcessStats } from './turn-process-stats'
import type { TurnFoldPresenterProps } from './TranscriptFold'

/** One rendered run of a turn — see `partitionTurnForCompactMode`. */
export interface TurnDetailRun {
  key: string
  /** Collapsible runs hide behind the shared Detail toggle; pinned runs always render. */
  collapsible: boolean
  content: ReactNode
}

export interface TurnDetailPresenterProps {
  runs: TurnDetailRun[]
  stats?: TurnProcessStats
  workingSince?: string | number
  /** Names the disclosure of a row cut out of a turn, so it outlives the row's unmount. */
  turnId?: string
}

export interface TurnTextPresenterProps {
  text: string
  isStreaming: boolean
  projectPath?: string | null
  afterThinking?: boolean
  /** The transcript segment this text opens, as the host's navigation target. */
  anchorId?: string
}

export interface TurnDocumentPresenterProps {
  name: string
}

export interface TurnToolPresenterProps {
  remoteDetail?: string
  /** The result is the collapsed header of a summarized call (`ContentBlock.remoteHeader`). */
  remoteHeader?: true
  toolName: string
  toolUseId?: string
  input: string
  toolSummary?: string
  filePath?: string
  status?: 'streaming' | 'complete'
  elapsedSeconds?: number
  /** When the call opened (`tool_use.startedAt`); anchors a running row's timer. */
  startedAt?: number
  result?: string
  isTimedOut?: boolean
  isError?: boolean
  /** A plugin rewrote the result before the model read it. */
  isRewritten?: boolean
  resultOutputPath?: string
  /** Bash only: the working-tree diff the command produced, drawn as file rows under it. */
  bashEditDiff?: BashEditDiff
  runInBackground?: boolean
  autoExpand?: boolean
  /** Precomputed edit metadata; only remote surfaces receive these. */
  toolDiff?: string
  toolDiffTokens?: { added?: [string, string | null][][]; removed?: [string, string | null][][] }
  toolLineDelta?: { added: number; removed: number }
  /** `*_run` only: the resume calls folded into this block (groupContent `runContinuations`). */
  runContinuations?: RunContinuation[]
  /** The MCP App View this call rendered, when its server attached one. */
  app?: ToolAppAttachment
  /** `session_suggest_task` only: the card's outcome. */
  suggestedTask?: SuggestedTaskState
  /** A running command's output so far; the result replaces it. */
  liveOutput?: string
  /** A command's process exit code (non-zero is an outcome, not a tool error). */
  exitCode?: number
  /** Artifact only: the title of the page the result names. */
  resultTitle?: string
  /** Files an MCP result returned by reference. */
  resourceLinks?: McpResourceLink[]
  /** An MCP call that needs the user to sign in to its server. */
  authRequired?: boolean
}

/** How the user answers the turn's latest plan, when the host offers it. */
export interface TurnPlanApproval {
  state?: CodexPlanApprovalState
  canRespond: boolean
  /** A returned promise keeps the chosen action sending until it settles. */
  onApprove?: () => unknown
  onReject?: (feedback?: string) => unknown
}

export interface TurnPlanPresenterProps {
  id: string
  text: string
  isStreaming: boolean
  hasFollowingBlock: boolean
  /** Set on the turn's latest plan only. */
  approval?: TurnPlanApproval
}

export interface TurnInsightPresenterProps {
  title: string
  content: string
  isStreaming: boolean
}

export interface TurnReasoningPresenterProps {
  remoteDetails?: string[]
  text: string
  startedAt?: number
  endedAt?: number
  blockDone: boolean
  showContent?: boolean
  isFirst?: boolean
}

export interface TurnSubagentPresenterProps {
  taskBlock: ContentBlock & { type: 'tool_use' }
  childBlocks: ContentBlock[]
  resultBlock?: ContentBlock
  isStreaming: boolean
}

export interface TurnWorkflowPresenterProps {
  toolBlock: ContentBlock & { type: 'tool_use' }
  resultBlock?: ContentBlock
  isStreaming: boolean
}

export interface TurnToolGroupPresenterProps {
  blocks: ContentBlock[]
  sealed: boolean
}

export interface TurnAppToolGroupPresenterProps extends TurnToolGroupPresenterProps {
  appId: string
}

export interface TurnBodyPresenterParts {
  /** Hosts with a transcript viewport can evict offscreen activity chunks. */
  Segment?: ComponentType<TurnSegmentProps>
  Text: ComponentType<TurnTextPresenterProps>
  /**
   * Callout card for a pre-split `insight` block. Only remote surfaces receive one:
   * desktop keeps the `★ … ───` markers inside `text` and splits at render time.
   */
  Insight: ComponentType<TurnInsightPresenterProps>
  Document: ComponentType<TurnDocumentPresenterProps>
  Tool: ComponentType<TurnToolPresenterProps>
  Reasoning: ComponentType<TurnReasoningPresenterProps>
  Subagent: ComponentType<TurnSubagentPresenterProps>
  Workflow: ComponentType<TurnWorkflowPresenterProps>
  Plan: ComponentType<TurnPlanPresenterProps>
  ToolGroup: ComponentType<TurnToolGroupPresenterProps>
  AppToolGroup: ComponentType<TurnAppToolGroupPresenterProps>
  TurnDetail: ComponentType<TurnDetailPresenterProps>
  /** Process a transcript window folded; it reads its pages through the host. */
  Fold: ComponentType<TurnFoldPresenterProps>
}

export interface TurnBodyPresenterRuntime {
  isBackgroundTool: (block: ContentBlock & { type: 'tool_use' }) => boolean
  isPinnedSegment: (segment: RenderSegment) => boolean
  isHiddenTool: (toolName: string, result?: string) => boolean
  summarizeProcess: (
    segments: ReadonlyArray<RenderSegment>,
    options: ClaudeSegmentVisibilityOpts & {
      isErrorTool?: (toolUseId: string) => boolean
      bashEditDiffAt?: (toolUseId: string) => BashEditDiff | undefined
    },
  ) => TurnProcessStats
}

export interface TurnBodyPresenterProps {
  grouped: GroupContentResult
  isStreaming: boolean
  detailChatMode: boolean
  projectPath: string | null
  parts: TurnBodyPresenterParts
  runtime: TurnBodyPresenterRuntime
  /** Approval for the turn's latest plan block. */
  planApproval?: TurnPlanApproval
  /** Transcript segments opening inside this turn, by their first block (see `transcriptView`). */
  anchors?: ReadonlyMap<ContentBlock, string>
  /** For a row cut out of a turn: the whole turn, the rest of it after this row, and the row's disclosure id. */
  compactTurn?: { grouped: GroupContentResult; following?: GroupContentResult; id: string }
}

interface RenderOptions {
  isStreaming: boolean
  forceSealed: boolean
  toolResultMap: Map<string, string>
  timedOutToolIds: Set<string>
  errorToolIds: Set<string>
  rewrittenToolIds?: Set<string>
  outputPathMap: Map<string, string>
  bashEditDiffMap?: Map<string, BashEditDiff>
  exitCodeMap?: Map<string, number>
  resultTitleMap?: Map<string, string>
  resourceLinksMap?: Map<string, McpResourceLink[]>
  toolAppMap?: Map<string, ToolAppAttachment>
  runContinuations?: GroupContentResult['runContinuations']
  /** What every per-call map above was read from; see `sameSegment`. */
  toolResultBlockMap?: GroupContentResult['toolResultBlockMap']
  latestPlan?: LatestPlan
  anchors?: ReadonlyMap<ContentBlock, string>
  projectPath: string | null
  parts: TurnBodyPresenterParts
  runtime: TurnBodyPresenterRuntime
}

interface LatestPlan {
  id: string
  approval?: TurnPlanApproval
}

const runRange = (run: { start: number; items: unknown[] }) => ({
  start: run.start,
  end: run.start + run.items.length,
})

export function TurnBlockPresenter({
  block,
  index,
  isStreaming,
  toolResultMap,
  timedOutToolIds,
  errorToolIds,
  rewrittenToolIds,
  outputPathMap,
  bashEditDiffMap,
  exitCodeMap,
  resultTitleMap,
  resourceLinksMap,
  toolAppMap,
  runContinuations,
  latestPlan,
  nextBlockType,
  prevBlockType,
  anchorId,
  projectPath,
  parts,
  runtime,
}: {
  block: ContentBlock
  index: number
  isStreaming: boolean
  toolResultMap?: Map<string, string>
  timedOutToolIds?: Set<string>
  errorToolIds?: Set<string>
  rewrittenToolIds?: Set<string>
  outputPathMap?: Map<string, string>
  bashEditDiffMap?: Map<string, BashEditDiff>
  exitCodeMap?: Map<string, number>
  resultTitleMap?: Map<string, string>
  resourceLinksMap?: Map<string, McpResourceLink[]>
  toolAppMap?: Map<string, ToolAppAttachment>
  latestPlan?: LatestPlan
  runContinuations?: GroupContentResult['runContinuations']
  nextBlockType?: string
  prevBlockType?: string
  anchorId?: string
  projectPath?: string | null
  parts: TurnBodyPresenterParts
  runtime: TurnBodyPresenterRuntime
}) {
  const { Text, Insight, Document, Tool, Reasoning, Plan } = parts
  switch (block.type) {
    case 'text':
      return (
        <AssistantTextSite index={index} text={block.text} isFirstOfReply={prevBlockType === undefined}>
          {(text) => (
            <Text
              text={text}
              isStreaming={isStreaming}
              projectPath={projectPath}
              afterThinking={prevBlockType === 'thinking'}
              anchorId={anchorId}
            />
          )}
        </AssistantTextSite>
      )
    case 'insight':
      return <Insight title={block.title} content={block.content} isStreaming={isStreaming} />
    case 'image':
      return (
        <div className="my-1 flex items-center gap-1.5 rounded bg-muted/50 px-2 py-1 text-xs text-foreground">
          <ImageIcon className="size-3 shrink-0" />
          <span className="truncate">{block.name}</span>
        </div>
      )
    case 'document':
      return (
        <div className="my-1 flex items-center gap-1.5 rounded bg-muted/50 px-2 py-1 text-xs text-foreground">
          <Document name={block.name} />
          <span className="truncate">{block.name}</span>
        </div>
      )
    case 'tool_use':
      return (
        <ToolUseSite call={toolCallFacts(block, toolResultMap, errorToolIds, isStreaming)} rawInput={block.input}>
          {(input) => (
        <Tool
          remoteDetail={block.remoteDetail}
          remoteHeader={block.remoteHeader}
          toolName={block.toolName}
          toolUseId={block.toolUseId}
          input={input}
          toolSummary={block.toolSummary}
          filePath={block.toolFilePath}
          status={!isStreaming && block.status === 'streaming' ? undefined : block.status}
          elapsedSeconds={block.elapsedSeconds}
          startedAt={block.startedAt}
          result={toolResultMap?.get(block.toolUseId)}
          isTimedOut={timedOutToolIds?.has(block.toolUseId)}
          isError={errorToolIds?.has(block.toolUseId)}
          isRewritten={rewrittenToolIds?.has(block.toolUseId)}
          resultOutputPath={outputPathMap?.get(block.toolUseId)}
          bashEditDiff={bashEditDiffMap?.get(block.toolUseId)}
          app={toolAppMap?.get(block.toolUseId) ?? block.app}
          suggestedTask={block.suggestedTask}
          liveOutput={block.liveOutput}
          exitCode={exitCodeMap?.get(block.toolUseId)}
          resultTitle={resultTitleMap?.get(block.toolUseId)}
          resourceLinks={resourceLinksMap?.get(block.toolUseId)}
          authRequired={block.authRequired}
          runInBackground={block.runInBackground}
          autoExpand={runtime.isBackgroundTool(block) ? false : undefined}
          toolDiff={block.toolDiff}
          toolDiffTokens={block.toolDiffTokens}
          toolLineDelta={block.toolLineDelta}
          runContinuations={runContinuations?.get(block.toolUseId)?.map((later) => ({
            input: later.input,
            status: !isStreaming && later.status === 'streaming' ? undefined : later.status,
            elapsedSeconds: later.elapsedSeconds,
            result: toolResultMap?.get(later.toolUseId),
            isError: errorToolIds?.has(later.toolUseId),
          }))}
        />
          )}
        </ToolUseSite>
      )
    case 'thinking':
      return (
        <Reasoning
          remoteDetails={block.remoteDetail ? [block.remoteDetail] : undefined}
          text={block.thinking}
          startedAt={block.startedAt}
          endedAt={block.endedAt}
          blockDone={!isStreaming || !!nextBlockType}
          showContent={Boolean(block.remoteDetail) || block.thinking.trim().length > 0}
          isFirst={prevBlockType === undefined}
        />
      )
    case 'plan':
      return (
        <Plan
          id={block.id}
          text={block.text}
          isStreaming={isStreaming}
          hasFollowingBlock={nextBlockType !== undefined}
          approval={latestPlan?.id === block.id ? latestPlan.approval : undefined}
        />
      )
    case 'review':
      return <ReviewMarkerPresenter block={block} />
    case 'notice':
      return block.fold ? <parts.Fold fold={block.fold} /> : <TurnNoticePresenter block={block} />
    // The phone's projection splits Bash and Todo results out of `tool_result`;
    // all three fold into the row above rather than printing a block of their own.
    case 'tool_result':
    case 'bash_result':
    case 'todo_result':
      if (toolResultMap?.has(block.toolUseId) || !block.summary) return null
      return (
        <div className="my-0.5 overflow-x-auto whitespace-pre-wrap rounded bg-muted/50 px-2 py-1.5 font-mono text-xs leading-relaxed text-muted-foreground">
          {block.summary}
        </div>
      )
  }
}

/** What a block reads of the segment after it. */
function followingType(segment: RenderSegment | undefined): string | undefined {
  return segment?.kind === 'block'
    ? segment.block.type
    : segment?.kind === 'thinking'
      ? 'thinking'
      : segment?.kind === 'tools'
        ? segment.blocks[0]?.type
        : segment?.kind === 'subagent'
          ? 'tool_use'
          : undefined
}

/** What a block reads of the segment before it. */
function precedingType(segment: RenderSegment | undefined): string | undefined {
  return segment?.kind === 'block' ? segment.block.type : segment?.kind === 'thinking' ? 'thinking' : undefined
}

const segmentKey = (segment: RenderSegment) => segment.kind === 'block' ? segment.index : segment.startIndex

function renderSegment(segments: RenderSegment[], segmentIndex: number, options: RenderOptions): ReactNode {
  const segment = segments[segmentIndex]
  const sealed = options.forceSealed
    || !options.isStreaming
    || segmentIndex < segments.length - 1
  const { parts } = options
  if (segment.kind === 'subagent') {
    return (
      <parts.Subagent
        key={`sa-${segment.startIndex}`}
        taskBlock={segment.taskBlock}
        childBlocks={segment.childBlocks}
        resultBlock={segment.resultBlock}
        isStreaming={options.isStreaming}
      />
    )
  }
  if (segment.kind === 'workflow') {
    return (
      <parts.Workflow
        key={`wf-${segment.startIndex}`}
        toolBlock={segment.toolBlock}
        resultBlock={segment.resultBlock}
        isStreaming={options.isStreaming}
      />
    )
  }
  if (segment.kind === 'app-tools') {
    const toolUseCount = segment.blocks.filter((block) => block.type === 'tool_use').length
    if (toolUseCount > 1) {
      return (
        <parts.AppToolGroup
          key={`atg-${segment.startIndex}`}
          appId={segment.appId}
          blocks={segment.blocks}
          sealed={sealed}
        />
      )
    }
    return renderBlocks(segment.blocks, segment.startIndex, options)
  }
  if (segment.kind === 'thinking') {
    const text = segment.blocks
      .map((block) => block.type === 'thinking' ? block.thinking : '')
      .join('\n\n')
    const first = segment.blocks[0]
    const last = segment.blocks[segment.blocks.length - 1]
    return (
      <parts.Reasoning
        key={`th-${segment.startIndex}`}
        remoteDetails={segment.blocks.some(block => block.remoteDetail) ? segment.blocks.flatMap(block => block.remoteDetail ? [block.remoteDetail] : []) : undefined}
        text={text}
        startedAt={first.type === 'thinking' ? first.startedAt : undefined}
        endedAt={last.type === 'thinking' ? last.endedAt : undefined}
        blockDone={sealed}
        showContent={segment.blocks.some(block => block.remoteDetail) || text.trim().length > 0}
        isFirst={segmentIndex === 0}
      />
    )
  }
  if (segment.kind === 'block') {
    return (
      <TurnBlockPresenter
        key={segment.index}
        block={segment.block}
        index={segment.index}
        isStreaming={options.isStreaming}
        toolResultMap={options.toolResultMap}
        timedOutToolIds={options.timedOutToolIds}
        errorToolIds={options.errorToolIds}
        rewrittenToolIds={options.rewrittenToolIds}
        outputPathMap={options.outputPathMap}
        bashEditDiffMap={options.bashEditDiffMap}
        exitCodeMap={options.exitCodeMap}
        resultTitleMap={options.resultTitleMap}
        resourceLinksMap={options.resourceLinksMap}
        toolAppMap={options.toolAppMap}
        runContinuations={options.runContinuations}
        latestPlan={options.latestPlan}
        nextBlockType={followingType(segments[segmentIndex + 1])}
        prevBlockType={precedingType(segments[segmentIndex - 1])}
        anchorId={options.anchors?.get(segment.block)}
        projectPath={options.projectPath}
        parts={parts}
        runtime={options.runtime}
      />
    )
  }
  const toolUseCount = segment.blocks.filter((block) => block.type === 'tool_use').length
  if (toolUseCount > 1) {
    return (
      <ToolGroupSite
        key={`tg-${segment.startIndex}`}
        calls={segment.blocks.flatMap((b) => b.type === 'tool_use' ? [toolCallFacts(b, options.toolResultMap, options.errorToolIds, options.isStreaming)] : [])}
        isActive={!sealed}
        expanded={() => renderBlocks(segment.blocks, segment.startIndex, options)}
      >
        <parts.ToolGroup blocks={segment.blocks} sealed={sealed} />
      </ToolGroupSite>
    )
  }
  return renderBlocks(segment.blocks, segment.startIndex, options)
}

function segmentContent(segments: RenderSegment[], segmentIndex: number, options: RenderOptions): ReactNode {
  const id = segmentKey(segments[segmentIndex])
  return <TranscriptStateScope key={id} id={`claude-${id}`}>{renderSegment(segments, segmentIndex, options)}</TranscriptStateScope>
}

function segmentEstimate(segment: RenderSegment): number {
  const text = segment.kind === 'block' && segment.block.type === 'text' ? segment.block.text : ''
  return text ? Math.max(32, Math.ceil(text.length / 60) * 24 + 12) : 48
}

function sameBlocks(previous: readonly ContentBlock[], next: readonly ContentBlock[]): boolean {
  return previous.length === next.length && previous.every((block, index) => block === next[index])
}

/**
 * Whether a segment draws the same thing as before. Content blocks are replaced,
 * never mutated, so identity stands for content; a call also draws its result and
 * the runs folded into it, which live outside the segment.
 */
function sameSegment(previous: RenderSegment, next: RenderSegment, from: RenderOptions, to: RenderOptions): boolean {
  // A delta that swapped one block keeps every other segment and all the results.
  if (previous === next && from.toolResultBlockMap === to.toolResultBlockMap
    && from.runContinuations === to.runContinuations && from.anchors === to.anchors) return true
  if (previous.kind !== next.kind || segmentKey(previous) !== segmentKey(next)) return false
  const sameCall = (block: ContentBlock): boolean => {
    if (!('toolUseId' in block)) return true
    const id = block.toolUseId
    if (from.toolResultBlockMap?.get(id) !== to.toolResultBlockMap?.get(id)) return false
    const before = from.runContinuations?.get(id)
    const after = to.runContinuations?.get(id)
    if (!before && !after) return true
    return !!before && !!after && sameBlocks(before, after)
      && after.every(later => from.toolResultBlockMap?.get(later.toolUseId) === to.toolResultBlockMap?.get(later.toolUseId))
  }
  if (previous.kind === 'block' && next.kind === 'block') {
    return previous.block === next.block && sameCall(next.block)
      && from.anchors?.get(previous.block) === to.anchors?.get(next.block)
  }
  if (previous.kind === 'subagent' && next.kind === 'subagent') {
    return previous.taskBlock === next.taskBlock && previous.resultBlock === next.resultBlock
      && sameBlocks(previous.childBlocks, next.childBlocks)
  }
  if (previous.kind === 'workflow' && next.kind === 'workflow') {
    return previous.toolBlock === next.toolBlock && previous.resultBlock === next.resultBlock
  }
  if ('blocks' in previous && 'blocks' in next) {
    return (previous.kind !== 'app-tools' || next.kind !== 'app-tools' || previous.appId === next.appId)
      && sameBlocks(previous.blocks, next.blocks) && next.blocks.every(sameCall)
  }
  return false
}

interface TurnSegmentChunkProps {
  segments: RenderSegment[]
  from: number
  to: number
  options: RenderOptions
  Segment: ComponentType<TurnSegmentProps>
}

/**
 * A streamed delta regroups the whole turn, but changes one chunk of it. Chunks
 * that draw the same thing skip their render, so a delta costs what changed
 * and not the length of the turn.
 */
function sameChunk(previous: TurnSegmentChunkProps, next: TurnSegmentChunkProps): boolean {
  const { from, to } = next
  if (previous.from !== from || previous.to !== to || previous.Segment !== next.Segment) return false
  const before = previous.options
  const after = next.options
  if (before.isStreaming !== after.isStreaming || before.forceSealed !== after.forceSealed
    || before.projectPath !== after.projectPath || before.parts !== after.parts || before.runtime !== after.runtime
    || before.latestPlan?.id !== after.latestPlan?.id || before.latestPlan?.approval !== after.latestPlan?.approval) return false
  // Only the turn's last segment is unsealed while it streams.
  if ((to === previous.segments.length) !== (to === next.segments.length)) return false
  if (precedingType(previous.segments[from - 1]) !== precedingType(next.segments[from - 1])
    || followingType(previous.segments[to]) !== followingType(next.segments[to])) return false
  for (let index = from; index < to; index++) {
    if (!sameSegment(previous.segments[index], next.segments[index], before, after)) return false
  }
  return true
}

/** A bounded run of segments that a host with a transcript viewport can evict. */
const TurnSegmentChunk = memo(function TurnSegmentChunk({ segments, from, to, options, Segment }: TurnSegmentChunkProps) {
  const contents: ReactNode[] = []
  let estimate = 0
  for (let index = from; index < to; index++) {
    contents.push(segmentContent(segments, index, options))
    estimate += segmentEstimate(segments[index])
  }
  return <Segment id={`claude-${segmentKey(segments[from])}`} estimate={estimate}>{contents}</Segment>
}, sameChunk)

function renderSegments(
  segments: RenderSegment[],
  options: RenderOptions,
  range?: { start: number; end: number },
): ReactNode[] {
  const from = range?.start ?? 0
  const to = range?.end ?? segments.length
  const { Segment } = options.parts
  const rendered: ReactNode[] = []
  if (!Segment) {
    for (let index = from; index < to; index++) rendered.push(segmentContent(segments, index, options))
    return rendered
  }
  for (let start = from; start < to; start += TURN_SEGMENT_CHUNK) {
    rendered.push(<TurnSegmentChunk
      key={`claude-${segmentKey(segments[start])}`}
      segments={segments}
      from={start}
      to={Math.min(to, start + TURN_SEGMENT_CHUNK)}
      options={options}
      Segment={Segment}
    />)
  }
  return rendered
}

function renderBlocks(blocks: ContentBlock[], startIndex: number, options: RenderOptions): ReactNode[] {
  return blocks.map((block, blockIndex) => (
    <TurnBlockPresenter
      key={startIndex + blockIndex}
      block={block}
      index={startIndex + blockIndex}
      isStreaming={options.isStreaming}
      toolResultMap={options.toolResultMap}
      timedOutToolIds={options.timedOutToolIds}
      errorToolIds={options.errorToolIds}
      rewrittenToolIds={options.rewrittenToolIds}
      outputPathMap={options.outputPathMap}
      bashEditDiffMap={options.bashEditDiffMap}
      exitCodeMap={options.exitCodeMap}
      resultTitleMap={options.resultTitleMap}
      resourceLinksMap={options.resourceLinksMap}
      toolAppMap={options.toolAppMap}
      runContinuations={options.runContinuations}
      latestPlan={options.latestPlan}
      nextBlockType={blocks[blockIndex + 1]?.type}
      prevBlockType={blocks[blockIndex - 1]?.type}
      projectPath={options.projectPath}
      parts={options.parts}
      runtime={options.runtime}
    />
  ))
}

function TurnRunSegments({ segments, options, range }: {
  segments: RenderSegment[]
  options: RenderOptions
  range: { start: number; end: number }
}) {
  return <>{renderSegments(segments, options, range)}</>
}

export function TurnBodyPresenter({
  grouped,
  isStreaming,
  detailChatMode,
  projectPath,
  parts,
  runtime,
  planApproval,
  anchors,
  compactTurn,
}: TurnBodyPresenterProps) {
  const segments = grouped.segments
  const latestPlanId = useMemo(() => {
    for (let i = segments.length - 1; i >= 0; i--) {
      const segment = segments[i]
      if (segment.kind === 'block' && segment.block.type === 'plan') return segment.block.id
    }
    return undefined
  }, [segments])
  const options: RenderOptions = {
    isStreaming,
    forceSealed: false,
    toolResultMap: grouped.toolResultMap,
    timedOutToolIds: grouped.timedOutToolIds,
    errorToolIds: grouped.errorToolIds,
    rewrittenToolIds: grouped.rewrittenToolIds,
    outputPathMap: grouped.outputPathMap,
    bashEditDiffMap: grouped.bashEditDiffMap,
    exitCodeMap: grouped.exitCodeMap,
    resultTitleMap: grouped.resultTitleMap,
    resourceLinksMap: grouped.resourceLinksMap,
    toolAppMap: grouped.toolAppMap,
    runContinuations: grouped.runContinuations,
    toolResultBlockMap: grouped.toolResultBlockMap,
    ...(latestPlanId ? { latestPlan: { id: latestPlanId, approval: planApproval } } : {}),
    anchors,
    projectPath,
    parts,
    runtime,
  }
  if (!detailChatMode && !isStreaming) {
    const analysis = analyzeCompactTurn(grouped, runtime, compactTurn)
    const sealedOptions = { ...options, forceSealed: true }
    const pinnedOptions = analysis.pinnedCount < COMPACT_PINNED_VIRTUAL_THRESHOLD && sealedOptions.parts.Segment
      ? { ...sealedOptions, parts: { ...sealedOptions.parts, Segment: undefined } }
      : sealedOptions
    if (analysis.visibleCount === 0) return <>{renderSegments(segments, pinnedOptions)}</>
    if (analysis.turnVisibleCount < MIN_PROCESS_SEGMENTS_TO_COLLAPSE) {
      return (
        <>
          {analysis.runs.map((run, index) => run.collapsible ? (
            <div key={`run-${index}`} className="turn-process">
              {renderSegments(segments, sealedOptions, runRange(run))}
            </div>
          ) : (
            <Fragment key={`run-${index}`}>
              {renderSegments(segments, pinnedOptions, runRange(run))}
            </Fragment>
          ))}
        </>
      )
    }
    return (
      <parts.TurnDetail
        turnId={compactTurn?.id}
        stats={analysis.stats}
        runs={analysis.runs.map((run, index) => ({
          key: `run-${index}`,
          collapsible: run.collapsible,
          content: run.collapsible
            ? <TurnRunSegments segments={segments} options={sealedOptions} range={runRange(run)} />
            : renderSegments(segments, pinnedOptions, runRange(run)),
        }))}
      />
    )
  }
  return renderSegments(segments, options)
}

function parseToolInput(raw: string): unknown {
  try {
    return JSON.parse(raw)
  } catch {
    return raw
  }
}

function toolCallFacts(
  block: ContentBlock & { type: 'tool_use' },
  toolResultMap: Map<string, string> | undefined,
  errorToolIds: Set<string> | undefined,
  isStreaming: boolean,
): ToolCallFacts {
  const output = toolResultMap?.get(block.toolUseId)
  return {
    toolUseId: block.toolUseId,
    tool: block.toolName,
    input: block.input,
    isRunning: isStreaming && block.status === 'streaming',
    isErrored: errorToolIds?.has(block.toolUseId) ?? false,
    isInterrupted: false,
    ...(output === undefined ? {} : { output }),
  }
}

/** One assistant text block as a mod site (needs the message's id from `ModMessageScope`). */
function AssistantTextSite({ index, text, isFirstOfReply, children }: { index: number; text: string; isFirstOfReply: boolean; children: (text: string) => ReactNode }) {
  const messageId = useModMessageId()
  const props = useMemo(() => assistantMessageProps(text, isFirstOfReply), [text, isFirstOfReply])
  if (!messageId) return <>{children(text)}</>
  return (
    <ModSite component="AssistantMessage" instanceId={`${messageId}:${index}`} props={props}>
      {(p) => children(stringProp(p, 'text', text))}
    </ModSite>
  )
}

/** A tool row as a mod site; its instance is the call's `tool_use_id`, as the CLI expects. */
function ToolUseSite({ call, rawInput, children }: { call: ToolCallFacts; rawInput: string; children: (input: string) => ReactNode }) {
  const { toolUseId, tool, isRunning, isErrored, output } = call
  const props = useMemo(
    () => toolUseProps({ toolUseId, tool, input: parseToolInput(rawInput), isRunning, isErrored, isInterrupted: false, output }),
    [toolUseId, tool, rawInput, isRunning, isErrored, output],
  )
  return (
    <ModSite component="ToolUse" instanceId={toolUseId} props={props}>
      {(p) => children(p === props || p.input === undefined ? rawInput : JSON.stringify(p.input))}
    </ModSite>
  )
}

/** A folded run of tool calls; a plugin that sets `isExpanded` unfolds it into rows. */
function ToolGroupSite({ calls, isActive, expanded, children }: { calls: ToolCallFacts[]; isActive: boolean; expanded: () => ReactNode; children: ReactNode }) {
  const key = calls.map((c) => `${c.toolUseId}:${c.isRunning ? 1 : 0}:${c.isErrored ? 1 : 0}:${c.output === undefined ? 0 : 1}`).join('|')
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` covers what the props carry
  const props = useMemo(() => toolGroupProps(calls.map((c) => ({ ...c, input: parseToolInput(c.input as string) })), isActive, false), [key, isActive])
  const first = calls[0]?.toolUseId
  if (!first) return <>{children}</>
  return (
    <ModSite component="ToolGroup" instanceId={first} props={props}>
      {(p) => (p.isExpanded === true ? <>{expanded()}</> : children)}
    </ModSite>
  )
}
