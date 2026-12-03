import type { BashEditDiff, ContentBlock, McpResourceLink } from '@superone/shared/agent-types'
import type { ToolAppAttachment } from '@superone/shared/mcp-apps'
import { isToolResultBlock, replacedBlockIndex } from '@superone/shared/content-delta'
import { isJevRunToolName } from '@superone/shared/jev-run-result-shape'
import { isReadOnlyParsedCommand } from '@superone/shared/codex-command-actions'
import { isOrchestratorDispatchToolName, isOrchestratorReportToolName } from '@superone/shared/orchestrator-tools'
import { closeOrchestratorSegment, isOrchestratorSpanBoundary } from './orchestrator-span'

/** Host-specific classification needed by the otherwise pure grouping pass. */
export interface GroupContentPorts {
  isSubagentToolName(toolName: string): boolean
  isWorkflowSmokeCheck(input: string): boolean
  isHiddenToolBlock(toolName: string, result?: string): boolean
  resolveAppTool(toolName: string, input: string): {
    appId: string
    groupable: boolean
    standalone: boolean
  } | null
}

/** Tools whose consecutive calls can be collapsed into a summary group. */
const COLLAPSIBLE_TOOLS = new Set(['Read', 'Glob', 'Grep', 'WebSearch', 'WebFetch'])

export type RenderSegment =
  | { kind: 'block'; block: ContentBlock; index: number }
  | { kind: 'thinking'; blocks: ContentBlock[]; startIndex: number }
  | { kind: 'tools'; blocks: ContentBlock[]; startIndex: number }
  | { kind: 'app-tools'; appId: string; blocks: ContentBlock[]; startIndex: number }
  | {
    kind: 'subagent'
    taskBlock: ContentBlock & { type: 'tool_use' }
    childBlocks: ContentBlock[]
    resultBlock?: ContentBlock
    startIndex: number
  }
  | {
    kind: 'workflow'
    toolBlock: ContentBlock & { type: 'tool_use' }
    resultBlock?: ContentBlock
    startIndex: number
  }

export interface GroupContentResult {
  segments: RenderSegment[]
  toolNameMap: Map<string, string>
  toolResultMap: Map<string, string>
  timedOutToolIds: Set<string>
  errorToolIds: Set<string>
  /** Calls whose result a plugin rewrote before the model read it. */
  rewrittenToolIds: Set<string>
  outputPathMap: Map<string, string>
  /** Bash calls whose result carried a working-tree diff, keyed by toolUseId. */
  bashEditDiffMap: Map<string, BashEditDiff>
  /** Process exit codes from command results, keyed by toolUseId. */
  exitCodeMap: Map<string, number>
  /** Titles of the pages Artifact results name, keyed by toolUseId. */
  resultTitleMap: Map<string, string>
  /** Files MCP results returned by reference, keyed by toolUseId. */
  resourceLinksMap: Map<string, McpResourceLink[]>
  /** MCP App attachments from tool results, keyed by toolUseId; newer than the call's own copy. */
  toolAppMap: Map<string, ToolAppAttachment>
  /**
   * `*_run` calls that resumed an earlier run in this turn, keyed by the
   * toolUseId of the call that started it. They render inside the first
   * call's block as its later segments rather than as blocks of their own.
   */
  runContinuations: Map<string, Array<ContentBlock & { type: 'tool_use' }>>
  /**
   * The result block every per-call map above was read from, keyed by toolUseId.
   * Blocks are replaced rather than mutated, so the same block means the same facts.
   */
  toolResultBlockMap: Map<string, ContentBlock>
}

/** The runId a `*_run` call names in its input or result; a regex, so a large result is not parsed on every render. */
function runIdIn(text: string | undefined): string | null {
  const match = text ? /"runId"\s*:\s*"([^"]+)"/.exec(text) : null
  return match?.[1] ?? null
}

/** A grouping with the content it was read from, so the next delta can start from it. */
export interface GroupedContent {
  content: readonly ContentBlock[]
  result: GroupContentResult
}

/** Whether swapping `from` for `to` leaves every grouping decision as it was. */
function groupsAlike(from: ContentBlock, to: ContentBlock): boolean {
  if (from.type !== to.type) return false
  if (('parentToolUseId' in from ? from.parentToolUseId ?? null : null) !== ('parentToolUseId' in to ? to.parentToolUseId ?? null : null)) return false
  if (to.type === 'text') return from.type === 'text' && (from.text.trim().length > 0) === (to.text.trim().length > 0)
  if (to.type === 'thinking') return true
  // A run's resumes are held by `runContinuations` as well as by a segment.
  return from.type === 'tool_use' && to.type === 'tool_use' && from.toolUseId === to.toolUseId
    && from.toolName === to.toolName && from.input === to.input && !isJevRunToolName(to.toolName)
}

/**
 * The previous grouping with one block swapped, when that is all a delta did:
 * streamed text or reasoning, or progress on a call whose name, input and owner
 * are unchanged. A streamed turn then costs the delta rather than its length.
 * Null when the turn has to be grouped again.
 */
function regroupedBlock(content: readonly ContentBlock[], previous: GroupedContent): GroupContentResult | null {
  const changed = replacedBlockIndex(previous.content, content)
  if (changed === null) return null
  if (changed === -1) return previous.result
  const from = previous.content[changed]
  const to = content[changed]
  if (!groupsAlike(from, to)) return null
  const swap = (blocks: ContentBlock[]): ContentBlock[] | null => {
    const at = blocks.lastIndexOf(from)
    if (at === -1) return null
    const next = blocks.slice()
    next[at] = to
    return next
  }
  const segments = previous.result.segments
  for (let index = segments.length - 1; index >= 0; index--) {
    const segment = segments[index]
    let next: RenderSegment | null = null
    if (segment.kind === 'block') {
      if (segment.block === from) next = { ...segment, block: to }
    } else if (segment.kind === 'workflow') {
      if (segment.toolBlock === from && to.type === 'tool_use') next = { ...segment, toolBlock: to }
    } else if (segment.kind === 'subagent') {
      const childBlocks = swap(segment.childBlocks)
      if (segment.taskBlock === from && to.type === 'tool_use') next = { ...segment, taskBlock: to }
      else if (childBlocks) next = { ...segment, childBlocks }
    } else {
      const blocks = swap(segment.blocks)
      if (blocks) next = { ...segment, blocks }
    }
    if (!next) continue
    const swapped = segments.slice()
    swapped[index] = next
    return { ...previous.result, segments: swapped }
  }
  // A block no segment draws, such as a hidden call.
  return previous.result
}

/**
 * Group renderable content without importing stores, Electron, or concrete UI components.
 * `previous` is this turn's last grouping under the same ports.
 */
export function groupContentPresenter(
  content: ContentBlock[],
  ports: GroupContentPorts,
  previous?: GroupedContent,
): GroupContentResult {
  const regrouped = previous ? regroupedBlock(content, previous) : null
  if (regrouped) return regrouped
  const toolNameMap = new Map<string, string>()
  const toolResultMap = new Map<string, string>()
  const timedOutToolIds = new Set<string>()
  const rewrittenToolIds = new Set<string>()
  const errorToolIds = new Set<string>()
  const outputPathMap = new Map<string, string>()
  const bashEditDiffMap = new Map<string, BashEditDiff>()
  const exitCodeMap = new Map<string, number>()
  const resultTitleMap = new Map<string, string>()
  const resourceLinksMap = new Map<string, McpResourceLink[]>()
  const toolAppMap = new Map<string, ToolAppAttachment>()
  const toolResultBlockMap = new Map<string, ContentBlock>()
  const taskToolUseIds = new Set<string>()
  // Read-only calls whose consecutive runs fold into one summary group.
  const collapsibleIds = new Set<string>()

  for (const block of content) {
    // `isToolResultBlock`, not `type === 'tool_result'`: the projection sent to
    // the phone rewrites Bash and Todo outcomes into `bash_result` / `todo_result`.
    // Indexing only the desktop shape left every projected Bash row resultless,
    // shimmering "Running…" with its output rendered nowhere.
    if (block.type === 'tool_use') {
      toolNameMap.set(block.toolUseId, block.toolName)
      if (ports.isSubagentToolName(block.toolName)) taskToolUseIds.add(block.toolUseId)
      if (COLLAPSIBLE_TOOLS.has(block.toolName) || (block.toolName === 'Bash' && isReadOnlyParsedCommand(block.toolUseId, block.input))) {
        collapsibleIds.add(block.toolUseId)
      }
    } else if (isToolResultBlock(block)) {
      // A second result for one call merges into the maps field by field; a fresh
      // object keeps that call from ever comparing as unchanged.
      toolResultBlockMap.set(block.toolUseId, toolResultBlockMap.has(block.toolUseId) ? { ...block } : block)
      if (block.summary) toolResultMap.set(block.toolUseId, block.summary)
      if ('isTimedOut' in block && block.isTimedOut) timedOutToolIds.add(block.toolUseId)
      if ('isError' in block && block.isError) errorToolIds.add(block.toolUseId)
      if ('rewrittenByPlugin' in block && block.rewrittenByPlugin) rewrittenToolIds.add(block.toolUseId)
      if ('outputPath' in block && block.outputPath) outputPathMap.set(block.toolUseId, block.outputPath)
      if ('bashEditDiff' in block && block.bashEditDiff) bashEditDiffMap.set(block.toolUseId, block.bashEditDiff)
      if ('exitCode' in block && block.exitCode !== undefined) exitCodeMap.set(block.toolUseId, block.exitCode)
      if ('resultTitle' in block && block.resultTitle) resultTitleMap.set(block.toolUseId, block.resultTitle)
      if ('resourceLinks' in block && block.resourceLinks?.length) resourceLinksMap.set(block.toolUseId, block.resourceLinks)
      if ('app' in block && block.app) toolAppMap.set(block.toolUseId, block.app)
    }
  }

  const appToolIdToAppId = new Map<string, string>()
  for (const block of content) {
    if (block.type !== 'tool_use') continue
    const resolved = ports.resolveAppTool(block.toolName, block.input)
    if (!resolved || resolved.standalone || !resolved.groupable) continue
    appToolIdToAppId.set(block.toolUseId, resolved.appId)
  }

  // A run is one tool call that pauses and is resumed by later calls naming
  // its runId. The call that started the run owns the block; each resume in
  // the same turn folds into it. A resume whose start is not in this turn
  // stands on its own.
  const runOwnerByRunId = new Map<string, string>()
  const runContinuationOwner = new Map<string, string>()
  const runContinuations: GroupContentResult['runContinuations'] = new Map()
  for (const block of content) {
    if (block.type !== 'tool_use' || !isJevRunToolName(block.toolName)) continue
    const resumes = runIdIn(block.input)
    const owner = resumes ? runOwnerByRunId.get(resumes) : undefined
    if (owner) {
      runContinuationOwner.set(block.toolUseId, owner)
      runContinuations.set(owner, [...(runContinuations.get(owner) ?? []), block])
      continue
    }
    const started = runIdIn(toolResultMap.get(block.toolUseId))
    if (started && !runOwnerByRunId.has(started)) runOwnerByRunId.set(started, block.toolUseId)
  }

  const segments: RenderSegment[] = []
  let group: ContentBlock[] = []
  let groupStart = 0
  let appGroup: ContentBlock[] = []
  let appGroupId: string | null = null
  let appGroupStart = 0

  const activeSubagents = new Map<string, RenderSegment & { kind: 'subagent' }>()
  const activeWorkflows = new Map<string, RenderSegment & { kind: 'workflow' }>()
  const agentToParent = new Map<string, string | null>()
  const orchestratorControlIds = new Set<string>()
  const hiddenInOrchestratorIds = new Set<string>()
  const orchestratorChildToolIds = new Set<string>()
  let activeOrchestrator: (RenderSegment & { kind: 'subagent' }) | null = null

  const topAncestorSubagent = (parentId: string | null): string | null => {
    let current = parentId
    const seen = new Set<string>()
    while (current && agentToParent.has(current) && !seen.has(current)) {
      seen.add(current)
      const parent = agentToParent.get(current) ?? null
      if (parent == null) break
      current = parent
    }
    return current && activeSubagents.has(current) ? current : null
  }

  const flush = (): void => {
    if (group.length === 0) return
    segments.push({ kind: 'tools', blocks: group, startIndex: groupStart })
    group = []
  }

  const flushAppGroup = (): void => {
    if (appGroup.length === 0) return
    segments.push({
      kind: 'app-tools',
      appId: appGroupId!,
      blocks: appGroup,
      startIndex: appGroupStart,
    })
    appGroup = []
    appGroupId = null
  }

  for (let index = 0; index < content.length; index++) {
    const block = content[index]
    const parentId = 'parentToolUseId' in block ? block.parentToolUseId ?? null : null

    if (parentId) {
      if (block.type === 'tool_use' && ports.isSubagentToolName(block.toolName)) {
        agentToParent.set(block.toolUseId, parentId)
      }
      const top = topAncestorSubagent(parentId)
      if (top) {
        activeSubagents.get(top)!.childBlocks.push(block)
        continue
      }
    }

    // Background agents can emit their result before later child blocks, so keep
    // the collector open after attaching the result.
    if (
      isToolResultBlock(block)
      && taskToolUseIds.has(block.toolUseId)
      && activeSubagents.has(block.toolUseId)
    ) {
      const target = activeSubagents.get(block.toolUseId)!
      if (target.taskBlock.toolUseId === block.toolUseId) target.resultBlock = block
      else target.childBlocks.push(block)
      continue
    }

    if (
      isToolResultBlock(block)
      && (orchestratorControlIds.has(block.toolUseId) || hiddenInOrchestratorIds.has(block.toolUseId))
    ) {
      continue
    }

    if (block.type === 'tool_use' && isOrchestratorDispatchToolName(block.toolName)) {
      flush()
      flushAppGroup()
      if (activeOrchestrator) closeOrchestratorSegment(activeOrchestrator)
      orchestratorControlIds.add(block.toolUseId)
      const segment: RenderSegment & { kind: 'subagent' } = {
        kind: 'subagent',
        taskBlock: block,
        childBlocks: [],
        startIndex: index,
      }
      segments.push(segment)
      activeOrchestrator = segment
      continue
    }

    if (block.type === 'tool_use' && isOrchestratorReportToolName(block.toolName) && activeOrchestrator) {
      orchestratorControlIds.add(block.toolUseId)
      closeOrchestratorSegment(activeOrchestrator, block)
      activeOrchestrator = null
      continue
    }

    if (activeOrchestrator) {
      if (isOrchestratorSpanBoundary(block)) {
        closeOrchestratorSegment(activeOrchestrator)
        activeOrchestrator = null
      } else {
        if (isToolResultBlock(block)) {
          if (orchestratorChildToolIds.has(block.toolUseId)) {
            activeOrchestrator.childBlocks.push(block)
            continue
          }
          if (toolNameMap.has(block.toolUseId)) continue
        }
        if (block.type === 'tool_use' && ports.isSubagentToolName(block.toolName)) {
          orchestratorChildToolIds.add(block.toolUseId)
          activeOrchestrator.childBlocks.push(block)
          activeSubagents.set(block.toolUseId, activeOrchestrator)
          agentToParent.set(block.toolUseId, null)
          continue
        }
        if (
          block.type === 'tool_use'
          && ports.isHiddenToolBlock(block.toolName, toolResultMap.get(block.toolUseId))
        ) {
          hiddenInOrchestratorIds.add(block.toolUseId)
          continue
        }
        if (block.type === 'tool_use') orchestratorChildToolIds.add(block.toolUseId)
        activeOrchestrator.childBlocks.push(block)
        continue
      }
    }

    if (block.type === 'tool_use' && ports.isSubagentToolName(block.toolName)) {
      flush()
      flushAppGroup()
      const segment: RenderSegment & { kind: 'subagent' } = {
        kind: 'subagent',
        taskBlock: block,
        childBlocks: [],
        startIndex: index,
      }
      segments.push(segment)
      activeSubagents.set(block.toolUseId, segment)
      agentToParent.set(block.toolUseId, null)
      continue
    }

    if (isToolResultBlock(block) && activeWorkflows.has(block.toolUseId)) {
      activeWorkflows.get(block.toolUseId)!.resultBlock = block
      activeWorkflows.delete(block.toolUseId)
      continue
    }

    // Folded into the run's first block; the result stays reachable through toolResultMap.
    if ((block.type === 'tool_use' || isToolResultBlock(block)) && runContinuationOwner.has(block.toolUseId)) continue

    if (
      block.type === 'tool_use'
      && block.toolName === 'Workflow'
      && !ports.isWorkflowSmokeCheck(block.input)
    ) {
      flush()
      flushAppGroup()
      const segment: RenderSegment & { kind: 'workflow' } = {
        kind: 'workflow',
        toolBlock: block,
        startIndex: index,
      }
      segments.push(segment)
      activeWorkflows.set(block.toolUseId, segment)
      continue
    }

    if (block.type === 'tool_use' && appToolIdToAppId.has(block.toolUseId)) {
      flush()
      const blockAppId = appToolIdToAppId.get(block.toolUseId)!
      if (appGroupId !== blockAppId) {
        flushAppGroup()
        appGroupId = blockAppId
        appGroupStart = index
      }
      appGroup.push(block)
      continue
    }
    if (isToolResultBlock(block) && appToolIdToAppId.has(block.toolUseId)) {
      appGroup.push(block)
      continue
    }

    // A paired result draws in its call's row (through the maps above). Parallel calls
    // finish after later reasoning or reads, so the bare result must not split them.
    if (isToolResultBlock(block) && toolNameMap.has(block.toolUseId)) continue

    flushAppGroup()
    if (block.type === 'tool_use' && collapsibleIds.has(block.toolUseId)) {
      if (group.length === 0) groupStart = index
      group.push(block)
    } else if (
      block.type === 'tool_use'
      && ports.isHiddenToolBlock(block.toolName, toolResultMap.get(block.toolUseId))
    ) {
      flush()
    } else if (block.type === 'thinking') {
      flush()
      const last = segments[segments.length - 1]
      if (last?.kind === 'thinking') last.blocks.push(block)
      else segments.push({ kind: 'thinking', blocks: [block], startIndex: index })
    } else {
      flush()
      segments.push({ kind: 'block', block, index })
    }
  }

  flush()
  flushAppGroup()
  return {
    segments,
    toolNameMap,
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
    toolResultBlockMap,
  }
}
