import type { ContentBlock } from '@superone/shared/agent-types'

export interface SubagentRunFacts {
  /**
   * A task lifecycle (`task_started` … `task_notification`) owns this card. The
   * desktop knows from its `taskProgress` entry; the phone from the task facts
   * patched onto the block. A background launch is tracked by definition.
   */
  tracked: boolean
  /** The task lifecycle reached its terminal notification. */
  finished: boolean
  /** The launching tool call has its `tool_result`. */
  hasResult: boolean
  isStreaming: boolean
}

/**
 * Whether a subagent card is running, one rule for the desktop and the phone.
 * A tracked task is running until its notification lands: a background launch's
 * `tool_result` is only its receipt, and the run can outlive the turn — a nested
 * agent keeps working inside a background parent after the main turn went idle.
 * An untracked card follows its own tool call.
 */
export function subagentRunState({ tracked, finished, hasResult, isStreaming }: SubagentRunFacts): {
  isRunning: boolean
  isComplete: boolean
} {
  if (tracked) return { isRunning: !finished, isComplete: finished }
  return { isRunning: !hasResult && isStreaming, isComplete: hasResult }
}

/**
 * Seconds a subagent run took as the provider recorded it: the task's own
 * progress stamp, its final usage, or the desktop's live task progress, falling
 * back to its longest child call. 0 until any of them arrives.
 */
export function subagentRecordedSeconds(
  taskBlock: ContentBlock & { type: 'tool_use' },
  childBlocks: readonly ContentBlock[],
  progress?: { durationMs?: number },
): number {
  const recordedMs = (taskBlock.elapsedSeconds ?? 0) * 1000
    || taskBlock.taskUsage?.durationMs
    || progress?.durationMs
    || 0
  if (recordedMs > 0) return Math.round(recordedMs / 1000)
  return childBlocks.reduce((longest, block) => (
    block.type === 'tool_use' && block.elapsedSeconds ? Math.max(longest, Math.round(block.elapsedSeconds)) : longest
  ), 0)
}
