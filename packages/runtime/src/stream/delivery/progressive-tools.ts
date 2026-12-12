import { parsedCommandFromBashInput, resolveCodexCommandActions } from '@superone/shared/codex-command-actions'
import type { ChatMessage, ContentBlock, CodexFileUpdateChange, CodexMcpToolCallItem, CodexThreadItem, TaskFileChange } from '@superone/shared/agent-types'
import { bashEditFileChanges } from '@superone/shared/bash-edit-diff'
import { compactToolHeader, SHELL_INPUT_MAX } from './tool-header'
import { fileMutationPath, isFileMutationTool } from '@superone/shared/file-mutation'
import { sanitizeRemoteToolInput, shouldKeepRemoteToolInput } from '@superone/shared/remote-tool-input'
import {
  extractOrchestratorPlan,
  extractOrchestratorReport,
  isOrchestratorDispatchToolName,
  isOrchestratorReportToolName,
  orchestratorSummaryFromText,
} from '@superone/shared/orchestrator-tools'
import { isAlwaysHiddenToolName, isSubagentToolName, normalizeTranscriptTool } from '@superone/shared/tool-ui'
import { isPatchToolCall, isPatchToolName, patchToolFiles } from '@superone/shared/patch-tool'
import { mcpAppMessageAttachments } from '@superone/shared/mcp-apps-state'
import { isSuggestTaskTool } from '@superone/shared/suggested-task'
import { compactMediaToolResult, computeToolLineDelta, computeToolMeta, remoteContentPorts, stripMessagesForRemote } from './remote-content'

/**
 * The collapsed row's input. Past the cap the input is blanked, except that a
 * subagent's header (name, type, team, model, description) must survive: the
 * desktop draws the name tag without expanding, and only `prompt` is ever what
 * pushes an Agent call past the cap.
 */
function shellInput(toolName: string, input: string, windowHeaders: boolean): string {
  // A patch's sanitized paths/counts are the collapsed multi-file header, not
  // source code. Keep them even when several paths exceed the generic 1 KB cap.
  if (isPatchToolName(toolName) || (toolName === 'Edit' && isPatchToolCall(toolName, parseInput(input) ?? {}))) return input
  // A parsed command's actions are its collapsed row (read/search/list and their targets).
  const command = toolName === 'Bash' ? parsedCommandFromBashInput('', input) : null
  if (command) {
    return JSON.stringify({ command: command.command.slice(0, 160), ...(command.cwd ? { cwd: command.cwd } : {}),
      commandActions: resolveCodexCommandActions(command).map(action => ({ ...action, command: action.command?.slice(0, 160) })) })
  }
  if (windowHeaders && toolName === 'Bash') {
    const params = parseInput(input)
    // The displayed command preview or description already travels as toolSummary.
    return JSON.stringify({
      ...(typeof params?.timeout === 'number' ? { timeout: params.timeout } : {}),
      ...(params?.run_in_background === true || params?.background === true ? { run_in_background: true } : {}),
    })
  }
  if (input.length <= SHELL_INPUT_MAX) return input
  if (isOrchestratorDispatchToolName(toolName)) {
    const description = orchestratorSummaryFromText(extractOrchestratorPlan(input))
    return description ? JSON.stringify({ description }) : '{}'
  }
  if (isOrchestratorReportToolName(toolName)) {
    const description = orchestratorSummaryFromText(extractOrchestratorReport(input))
    return description ? JSON.stringify({ description }) : '{}'
  }
  if (!isSubagentToolName(toolName)) return '{}'
  try {
    const { prompt: _prompt, ...header } = JSON.parse(input) as Record<string, unknown>
    const compact = JSON.stringify(header)
    return compact.length <= SHELL_INPUT_MAX ? compact : '{}'
  } catch {
    return '{}'
  }
}

function parseInput(input: string): Record<string, unknown> | undefined {
  try {
    const parsed = JSON.parse(input)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : undefined
  } catch {
    return undefined
  }
}

function fileMutationOf(block: Extract<ContentBlock, { toolName: string }>): TaskFileChange | undefined {
  const params = parseInput(block.input)
  if (!params) return undefined
  const normalized = normalizeTranscriptTool(block.toolName, params)
  if (!isFileMutationTool(normalized.toolName)) return undefined
  const path = fileMutationPath(normalized.input) || block.toolFilePath || ''
  if (!path) return undefined
  const delta = block.toolLineDelta ?? computeToolLineDelta(block.toolName, block.input)
  return { path, added: delta?.added ?? 0, removed: delta?.removed ?? 0 }
}

/**
 * File edits made under a subagent (any depth), skipping calls that failed or
 * were denied — the same rows the desktop derives from the children it keeps.
 */
export function taskFileChanges(message: ChatMessage, containerId: string): TaskFileChange[] {
  const failed = new Set(message.content.flatMap(block =>
    block.type === 'tool_result' && (block.isError || block.summary.startsWith('[denied] ')) ? [block.toolUseId] : []))
  // Content is in stream order, so a parent always precedes its children.
  const family = new Set([containerId])
  const changes: TaskFileChange[] = []
  for (const block of message.content) {
    if (!('toolName' in block) || !block.parentToolUseId || !family.has(block.parentToolUseId)) continue
    family.add(block.toolUseId)
    if (failed.has(block.toolUseId)) continue
    // A Bash call reports its edits on the result, not in its params.
    const bashEditDiff = bashEditDiffOf(message, block.toolUseId)
    if (bashEditDiff) {
      changes.push(...bashEditFileChanges(bashEditDiff))
      continue
    }
    const input = parseInput(block.input) ?? {}
    if (isPatchToolCall(block.toolName, input)) {
      changes.push(...patchToolFiles(input).map((file) => ({ path: file.movePath ?? file.path, added: file.added, removed: file.removed })))
      continue
    }
    const change = fileMutationOf(block)
    if (change) changes.push(change)
  }
  return changes
}

function bashEditDiffOf(message: ChatMessage, toolUseId: string) {
  const result = message.content.find(block => block.type === 'tool_result' && block.toolUseId === toolUseId)
  return result?.type === 'tool_result' ? result.bashEditDiff : undefined
}

/** Whether a child block can move its container's `taskFileChanges`. */
export function isFileMutationChild(message: ChatMessage, toolUseId: string): boolean {
  if (bashEditDiffOf(message, toolUseId)) return true
  const block = message.content.find(candidate => 'toolName' in candidate && candidate.toolUseId === toolUseId)
  if (block && 'toolName' in block) {
    const input = parseInput(block.input) ?? {}
    if (isPatchToolCall(block.toolName, input)) return patchToolFiles(input).length > 0
  }
  return !!block && 'toolName' in block && fileMutationOf(block) !== undefined
}

/**
 * Inline UI and decision prompts are visible content, not hidden tool detail.
 * So is every tool whose full input a remote presenter reads
 * (`shouldKeepRemoteToolInput`), such as `ReportFindings`, whose findings the
 * 1 KB shell cap would otherwise blank into `{}`.
 */
export function deferTool(name: string): boolean {
  return !shouldKeepRemoteToolInput(name)
    && !/widget_show|media_|imagegen|image_gen|video_gen|AskUserQuestion|Todo|TaskCreate|TaskUpdate|EnterPlanMode|ExitPlanMode/.test(name)
}

function projectedToolSummary(block: Extract<ContentBlock, { toolName: string }>): string | undefined {
  const existing = block.toolSummary?.slice(0, 160)
  if (typeof block.input !== 'string') return existing
  try {
    const parsed = JSON.parse(block.input) as Record<string, unknown>
    const description = typeof parsed.description === 'string' ? parsed.description.trim() : ''
    if (block.toolName === 'Bash') {
      const command = typeof parsed.command === 'string' ? parsed.command.trim() : ''
      return (description || command || existing)?.slice(0, 160)
    }
    // Collapsed MCP/device/browser rows read `toolSummary`; the desktop header is the
    // agent-written description, not the ACP title.
    return (description || existing)?.slice(0, 160)
  } catch {
    return existing
  }
}

/**
 * What the workflow card draws besides the shell: the script's declared meta
 * (the script itself is stripped, so the phone cannot parse it) and the task
 * lifecycle the reducers patch onto the block. Bounded rows, no transcript text.
 */
function workflowShell(block: Extract<ContentBlock, { toolName: string }>): Partial<ContentBlock> {
  const meta = block.workflowName || block.workflowPhases ? {} : computeToolMeta({ ...block, type: 'tool_use' })
  return {
    workflowName: block.workflowName ?? meta.workflowName,
    workflowDescription: block.workflowDescription ?? meta.workflowDescription,
    workflowPhases: block.workflowPhases ?? meta.workflowPhases,
    workflowCurrentPhase: block.workflowCurrentPhase,
    workflowAgents: block.workflowAgents,
    taskSummary: block.taskSummary,
    taskDescription: block.taskDescription,
    taskUsage: block.taskUsage,
    taskStatus: block.taskStatus,
  }
}

export function projectTool(block: ContentBlock, ref: string, windowHeaders = false): ContentBlock {
  if (!('toolName' in block) || block.app || !deferTool(block.toolName)) return block
  const input = sanitizeRemoteToolInput(block.toolName, block.input)
  const toolLineDelta = block.toolLineDelta ?? computeToolLineDelta(block.toolName, block.input)
  return { type: block.type, toolName: block.toolName, toolUseId: block.toolUseId,
    input: shellInput(block.toolName, input, windowHeaders), status: block.status, elapsedSeconds: block.elapsedSeconds,
    parentToolUseId: block.parentToolUseId, startedAt: block.startedAt,
    toolSummary: projectedToolSummary(block), toolFilePath: block.toolFilePath,
    ...(toolLineDelta ? { toolLineDelta } : {}),
    ...(block.toolName === 'Workflow' ? workflowShell(block) : {}),
    // The card's collapsed badge (calls · tokens) and its run state; the children behind it are not sent.
    ...(isSubagentToolName(block.toolName) ? { taskUsage: block.taskUsage, taskStatus: block.taskStatus, runInBackground: block.runInBackground, taskThreadId: block.taskThreadId } : {}),
    // task_started stamps a shell moved to the background (timeout, Ctrl+B); its input never says so.
    ...((block.toolName === 'Bash' || block.toolName === 'Monitor') && block.runInBackground ? { runInBackground: true } : {}),
    ...(block.authRequired ? { authRequired: true } : {}),
    ...('suggestedTask' in block && block.suggestedTask ? { suggestedTask: block.suggestedTask } : {}),
    remoteDetail: ref } as ContentBlock
}
export function toolDetail(message: ChatMessage, id: string): string {
  const tool = message.content.find(block => 'toolName' in block && block.toolUseId === id)
  if (!tool || !('toolName' in tool)) throw new Error('Tool not found')
  const result = message.content.find(block => block.type === 'tool_result' && block.toolUseId === id)
  const projected = stripMessagesForRemote([{ ...message, metadata: undefined, content: [tool, ...(result ? [result] : [])] }])[0]!.content[0]
  const children = message.content.filter(block => block.type !== 'thinking' && 'parentToolUseId' in block && block.parentToolUseId === id).map(block =>
    'toolName' in block ? projectTool(block, JSON.stringify([message.id, 'tool', block.toolUseId]))
      : block.type === 'tool_result' ? { type: 'tool_result', toolUseId: block.toolUseId, summary: '', isError: block.isError } : block)
  // Grok (and a goal subagent) never parents its tool_use blocks on this message.
  // The desktop tails child chat_history.jsonl; the phone only has this detail,
  // so the same file is read here into summary rows. No remoteDetail: those ids
  // are not blocks on the message, and a second fetch would miss.
  const transcriptChildren = children.some(block => block.type === 'tool_use') || !isSubagentToolName(tool.toolName) || !tool.taskOutputFile
    ? []
    : remoteContentPorts().readAgentOutput(tool.taskOutputFile).toolEntries.flatMap((entry, index) => (
      isAlwaysHiddenToolName(entry.toolName) ? [] : [{
        type: 'tool_use' as const,
        toolName: entry.toolName,
        toolUseId: `${id}:transcript:${index}`,
        input: '{}',
        status: 'complete' as const,
        toolSummary: entry.description,
        parentToolUseId: id,
      }]
    ))
  // A running command has no result yet; its streamed output stands in.
  const output = result && 'summary' in result ? result.summary : tool.liveOutput
  const projectedTool = projected && 'toolName' in projected ? projected : undefined
  const input = parseInput(tool.input) ?? {}
  // The card's shell carries title/tldr only. Its detail must restore the brief
  // so desktop and phone can offer the full-prompt toggle.
  const detailInput = isSuggestTaskTool(tool.toolName) ? tool.input : projectedTool?.input ?? tool.input
  return JSON.stringify({
    // Like Edit's toolDiff, patch bodies are fetched only when the phone opens
    // details. Never send the raw patch wrapper in the collapsed transcript.
    input: isPatchToolCall(tool.toolName, input) ? JSON.stringify({ patch: true, files: patchToolFiles(input) }) : detailInput,
    result: output,
    exitCode: result?.type === 'tool_result' ? result.exitCode : undefined,
    // A background task's `result` is only its launch receipt; the run's own
    // output is patched onto the block when the task_notification lands.
    taskResultText: tool.taskResultText,
    childBlocks: transcriptChildren.length > 0 ? transcriptChildren : children,
    toolDiff: projectedTool?.toolDiff,
    toolDiffTokens: projectedTool?.toolDiffTokens,
    toolLineDelta: projectedTool?.toolLineDelta,
    toolFilePath: projectedTool?.toolFilePath,
    bashEditDiff: result?.type === 'tool_result' ? result.bashEditDiff : undefined,
  })
}
function changeLineDelta(change: CodexFileUpdateChange): { added: number; removed: number } | undefined {
  return computeToolLineDelta('FileChange', JSON.stringify({ kind: change.kind, diff: change.diff ?? '' }))
}
function fileChangeLineDelta(changes: CodexFileUpdateChange[]): { added: number; removed: number } | undefined {
  let added = 0
  let removed = 0
  for (const change of changes) {
    const delta = changeLineDelta(change)
    if (!delta) continue
    added += delta.added
    removed += delta.removed
  }
  return added > 0 || removed > 0 ? { added, removed } : undefined
}
export function projectCodexTool(item: CodexThreadItem, ref: string, windowHeaders = false): CodexThreadItem {
  if (item.type === 'mcp_tool_call' && item.app) return item
  if (item.type === 'collab_tool_call') {
    // Keep only the App branches live; ordinary child detail remains lazy.
    // This also lets attachment updates and arrival gating reach the phone
    // before expanding/fetching the full collaboration card.
    const [messageId, kind, key] = JSON.parse(ref)
    const path: string[] = kind === 'nested-item' ? JSON.parse(key) : [item.id]
    const childItems = Object.fromEntries(Object.entries(item.childItems ?? {}).flatMap(([threadId, items]) => {
      const apps = items.filter(child => mcpAppMessageAttachments({ id: messageId, metadata: { codex: { items: [child] } } }).length)
      return apps.length ? [[threadId, apps.map(child => projectCodexTool(child,
        JSON.stringify([messageId, 'nested-item', JSON.stringify([...path, threadId, child.id])])))]] : []
    }))
    return { ...item, remoteDetail: ref, prompt: undefined, childItems: Object.keys(childItems).length ? childItems : undefined, agentsStates: {} }
  }
  if (item.type === 'command_execution') return { ...item, remoteDetail: ref, command: item.command.slice(0, 160), aggregatedOutput: '', commandActions: resolveCodexCommandActions(item).map(action => ({ ...action, command: action.command?.slice(0, 160) })) }
  if (item.type === 'file_change') {
    const toolLineDelta = item.toolLineDelta ?? fileChangeLineDelta(item.changes)
    return { ...item, remoteDetail: ref, ...(toolLineDelta ? { toolLineDelta } : {}), changes: item.changes.map((change) => {
      const delta = changeLineDelta(change)
      return { path: change.path, kind: change.kind, ...(delta ? { toolLineDelta: delta } : {}) }
    }) }
  }
  if (item.type === 'mcp_tool_call' && deferTool(item.tool)) {
    const rawInput = typeof item.arguments === 'string' ? item.arguments : JSON.stringify(item.arguments ?? {})
    return {
      ...item,
      remoteDetail: ref,
      arguments: sanitizeCodexMcpArguments(item, rawInput),
      result: compactCodexMcpResult(item, rawInput, windowHeaders),
    }
  }
  return item
}

function sanitizeCodexMcpArguments(item: CodexMcpToolCallItem, raw: string): unknown {
  const sanitized = sanitizeRemoteToolInput(`mcp__${item.server}__${item.tool}`, raw)
  if (!sanitized) return {}
  try { return JSON.parse(sanitized) } catch { return {} }
}

function compactCodexMcpResult(item: CodexMcpToolCallItem, rawInput: string, windowHeaders: boolean): CodexMcpToolCallItem['result'] | undefined {
  const result = item.result
  if (!result) return undefined
  // The card's launch button reads its id from the result (see projectToolHeaders).
  if (isSuggestTaskTool(`mcp__${item.server}__${item.tool}`)) return result
  const content = Array.isArray(result.content) ? result.content : []
  const texts = content.flatMap((entry) => {
    if (!entry || typeof entry !== 'object') return []
    const text = (entry as { text?: unknown }).text
    return typeof text === 'string' ? [text] : []
  })
  const joined = texts.join('\n')
  const header = windowHeaders && item.status === 'completed' && !item.error && !result.isError && !joined.startsWith('[denied] ')
    && compactToolHeader(`mcp__${item.server}__${item.tool}`, joined, rawInput)
  if (header) return { content: [{ type: 'text', text: header }], structuredContent: null }
  const compact = compactMediaToolResult(joined)
  if (!compact) return undefined
  return { content: [{ type: 'text', text: compact }], structuredContent: result.structuredContent }
}
export function codexToolDetail(item: CodexThreadItem, ref: string): string {
  if (item.type === 'collab_tool_call') {
    const [messageId, kind, key] = JSON.parse(ref)
    const path: string[] = kind === 'nested-item' ? JSON.parse(key) : [item.id]
    const childItems = Object.fromEntries(Object.entries(item.childItems ?? {}).map(([threadId, items]) => [threadId,
      items.filter(child => child.type !== 'reasoning').map(child => projectCodexTool(child,
        JSON.stringify([messageId, 'nested-item', JSON.stringify([...path, threadId, child.id])]))),
    ]))
    return JSON.stringify({ item: { ...item, childItems }, input: JSON.stringify({ prompt: item.prompt }), result: JSON.stringify(item.agentsStates) })
  }
  if (item.type === 'command_execution') return JSON.stringify({ item: { ...item, aggregatedOutput: '' }, input: JSON.stringify({ command: item.command }), result: item.aggregatedOutput })
  if (item.type === 'file_change') {
    const first = item.changes[0]
    return JSON.stringify({
      item,
      input: JSON.stringify({ file_path: first?.path ?? '', kind: first?.kind ?? '' }),
      toolDiff: item.changes.map(change => change.diff ?? '').join('\n'),
      toolLineDelta: item.toolLineDelta ?? fileChangeLineDelta(item.changes),
    })
  }
  if (item.type === 'mcp_tool_call') return JSON.stringify({ item, input: JSON.stringify(item.arguments), result: JSON.stringify(item.result ?? item.error ?? null) })
  throw new Error('Tool not found')
}

export function nestedCodexItem(message: ChatMessage, key: string): CodexThreadItem | undefined {
  const path: unknown = JSON.parse(key)
  if (!Array.isArray(path) || !path.length || path.length % 2 !== 1 || path.some(part => typeof part !== 'string')) return undefined
  let item = message.metadata?.codex?.items.find(item => item.id === path[0])
  for (let i = 1; i < path.length && item; i += 2) {
    item = item.type === 'collab_tool_call' ? item.childItems?.[path[i]]?.find(child => child.id === path[i + 1]) : undefined
  }
  return item
}
