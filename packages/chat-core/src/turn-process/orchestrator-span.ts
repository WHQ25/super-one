import type { ContentBlock } from '@superone/shared/agent-types'
import { isToolResultBlock } from '@superone/shared/content-delta'
import {
  extractOrchestratorReport,
  isOrchestratorDispatchToolName,
  isOrchestratorReportToolName,
} from '@superone/shared/orchestrator-tools'
import { isSubagentToolName } from '@superone/shared/tool-ui'

export interface OrchestratorSpanSegment {
  taskBlock: ContentBlock & { type: 'tool_use' }
  childBlocks: ContentBlock[]
  resultBlock?: ContentBlock & { type: 'tool_result' }
}

export function isOrchestratorSpanBoundary(block: ContentBlock): boolean {
  if (block.type === 'text') return block.text.trim().length > 0
  if (
    block.type === 'plan'
    || block.type === 'review'
    || block.type === 'notice'
    || block.type === 'image'
    || block.type === 'insight'
  ) {
    return true
  }
  if (block.type === 'tool_use') {
    return (
      block.toolName === 'Workflow'
      || isOrchestratorDispatchToolName(block.toolName)
      || isOrchestratorReportToolName(block.toolName)
    )
  }
  return false
}

function latestChildTimestamp(childBlocks: readonly ContentBlock[]): number | undefined {
  let latest: number | undefined
  for (const block of childBlocks) {
    const candidate = block.type === 'thinking'
      ? (block.endedAt ?? block.startedAt)
      : block.type === 'tool_use'
        ? block.startedAt
        : undefined
    if (typeof candidate === 'number' && (latest === undefined || candidate > latest)) {
      latest = candidate
    }
  }
  return latest
}

export function computeOrchestratorElapsedSeconds(
  taskBlock: ContentBlock & { type: 'tool_use' },
  childBlocks: readonly ContentBlock[],
  endTimestampMs?: number,
): number | undefined {
  if (typeof taskBlock.startedAt !== 'number') return taskBlock.elapsedSeconds
  const endMs = endTimestampMs ?? latestChildTimestamp(childBlocks)
  if (typeof endMs !== 'number' || endMs < taskBlock.startedAt) return taskBlock.elapsedSeconds
  return Math.round((endMs - taskBlock.startedAt) / 1000)
}

export function closeOrchestratorSegment(
  segment: {
    taskBlock: ContentBlock & { type: 'tool_use' }
    childBlocks: ContentBlock[]
    resultBlock?: ContentBlock
  },
  reportBlock?: ContentBlock & { type: 'tool_use' },
): void {
  const summary = reportBlock ? extractOrchestratorReport(reportBlock.input) : ''
  segment.resultBlock = {
    type: 'tool_result',
    toolUseId: segment.taskBlock.toolUseId,
    summary,
  }
  const elapsed = computeOrchestratorElapsedSeconds(
    segment.taskBlock,
    segment.childBlocks,
    reportBlock?.startedAt,
  )
  if (elapsed !== undefined && elapsed > (segment.taskBlock.elapsedSeconds ?? 0)) {
    segment.taskBlock = { ...segment.taskBlock, elapsedSeconds: elapsed }
  }
}

export function findOrchestratorSpan(
  content: readonly ContentBlock[],
  toolUseId: string,
  isHiddenTool?: (toolName: string, result?: string) => boolean,
): OrchestratorSpanSegment | null {
  let startIndex = -1
  let dispatchBlock: (ContentBlock & { type: 'tool_use' }) | null = null
  const resultMap = new Map<string, string>()

  for (let i = 0; i < content.length; i++) {
    const block = content[i]
    if (isToolResultBlock(block) && block.summary) {
      resultMap.set(block.toolUseId, block.summary)
    }
    if (
      startIndex === -1
      && block.type === 'tool_use'
      && block.toolUseId === toolUseId
      && isOrchestratorDispatchToolName(block.toolName)
    ) {
      startIndex = i
      dispatchBlock = block
    }
  }

  if (!dispatchBlock || startIndex === -1) return null

  const segment: OrchestratorSpanSegment = {
    taskBlock: dispatchBlock,
    childBlocks: [],
  }
  const hiddenIds = new Set<string>()
  const nestedAgentIds = new Set<string>()
  const childToolIds = new Set<string>()

  for (let i = startIndex + 1; i < content.length; i++) {
    const block = content[i]
    const parentId = 'parentToolUseId' in block ? block.parentToolUseId ?? null : null
    if (parentId && nestedAgentIds.has(parentId)) {
      if (block.type === 'tool_use' && isSubagentToolName(block.toolName)) {
        nestedAgentIds.add(block.toolUseId)
      }
      segment.childBlocks.push(block)
      continue
    }
    if (isToolResultBlock(block)) {
      if (block.toolUseId === toolUseId || hiddenIds.has(block.toolUseId)) continue
      if (childToolIds.has(block.toolUseId)) segment.childBlocks.push(block)
      continue
    }
    if (block.type === 'tool_use' && isOrchestratorReportToolName(block.toolName)) {
      closeOrchestratorSegment(segment, block)
      return segment
    }
    if (isOrchestratorSpanBoundary(block)) {
      closeOrchestratorSegment(segment)
      return segment
    }
    if (block.type === 'tool_use' && isHiddenTool?.(block.toolName, resultMap.get(block.toolUseId))) {
      hiddenIds.add(block.toolUseId)
      continue
    }
    if (block.type === 'tool_use') {
      childToolIds.add(block.toolUseId)
      if (isSubagentToolName(block.toolName)) nestedAgentIds.add(block.toolUseId)
    }
    segment.childBlocks.push(block)
  }

  return segment
}
