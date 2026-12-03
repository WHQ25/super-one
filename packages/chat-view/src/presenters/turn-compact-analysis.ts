import {
  collapsibleItems,
  compactTurnRuns,
  countVisibleClaudeProcessSegments,
  MIN_PROCESS_SEGMENTS_TO_COLLAPSE,
  partitionTurnForCompactMode,
  type ClaudeSegmentVisibilityOpts,
  type TurnRun,
} from './compact-chat-mode'
import type { GroupContentResult, RenderSegment } from './groupContent'
import type { TurnProcessStats } from './turn-process-stats'
import type { BashEditDiff } from '@superone/shared/agent-types'

export const COMPACT_PINNED_VIRTUAL_THRESHOLD = 80

export interface CompactAnalysisRuntime {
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

export interface CompactTurnContext {
  grouped: GroupContentResult
  following?: GroupContentResult
}

export interface CompactTurnAnalysis {
  runs: TurnRun<RenderSegment>[]
  visibleCount: number
  turnVisibleCount: number
  pinnedCount: number
  stats: TurnProcessStats | undefined
}

interface CompactCacheEntry {
  runtime: CompactAnalysisRuntime
  sourceGrouped?: GroupContentResult
  followingGrouped?: GroupContentResult
  analysis: CompactTurnAnalysis
}

const compactAnalysisCache = new WeakMap<GroupContentResult, CompactCacheEntry>()

export function analyzeCompactTurn(
  grouped: GroupContentResult,
  runtime: CompactAnalysisRuntime,
  compactTurn?: CompactTurnContext,
): CompactTurnAnalysis {
  const cached = compactAnalysisCache.get(grouped)
  if (
    cached
    && cached.runtime === runtime
    && cached.sourceGrouped === compactTurn?.grouped
    && cached.followingGrouped === compactTurn?.following
  ) {
    return cached.analysis
  }
  const segments = grouped.segments
  const runs = compactTurnRuns(
    segments,
    runtime.isPinnedSegment,
    compactTurn
      ? { source: compactTurn.grouped.segments, following: compactTurn.following?.segments }
      : undefined,
  )
  const turnGrouped = compactTurn?.grouped ?? grouped
  const processOptions = {
    toolResultAt: (id: string) => turnGrouped.toolResultMap.get(id),
    isHiddenTool: runtime.isHiddenTool,
    isErrorTool: (id: string) => turnGrouped.errorToolIds.has(id),
    bashEditDiffAt: (id: string) => turnGrouped.bashEditDiffMap?.get(id),
  }
  const process = collapsibleItems(runs)
  const visibleCount = countVisibleClaudeProcessSegments(process, processOptions)
  const turnVisibleCount = compactTurn
    ? countVisibleClaudeProcessSegments(
        collapsibleItems(partitionTurnForCompactMode(turnGrouped.segments, runtime.isPinnedSegment)),
        processOptions,
      )
    : visibleCount
  let pinnedCount = 0
  for (const run of runs) {
    if (!run.collapsible) pinnedCount += run.items.length
  }
  const stats = visibleCount > 0 && turnVisibleCount >= MIN_PROCESS_SEGMENTS_TO_COLLAPSE
    ? runtime.summarizeProcess(process, processOptions)
    : undefined
  const analysis: CompactTurnAnalysis = { runs, visibleCount, turnVisibleCount, pinnedCount, stats }
  compactAnalysisCache.set(grouped, {
    runtime,
    sourceGrouped: compactTurn?.grouped,
    followingGrouped: compactTurn?.following,
    analysis,
  })
  return analysis
}
