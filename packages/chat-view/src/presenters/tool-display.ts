import { formatClaudeModelId } from '@superone/shared/claude-model-name'
import type { AudioGenerationItem, ContentBlock, ImageGenerationItem, VideoGenerationItem } from '@superone/shared/agent-types'
import { shortenPath } from '@superone/shared/path-display'
import { coordinationToolSummary } from '@superone/shared/coordination-tool-summary'
import {
  extractOrchestratorDescription,
  extractOrchestratorPlan,
  extractOrchestratorReport,
  orchestratorSummaryFromText,
} from '@superone/shared/orchestrator-tools'
import { isAlwaysHiddenToolName, isSubagentToolName, isSuperoneMcpServerName, normalizeTranscriptTool, parseMcpToolName } from '@superone/shared/tool-ui'
import { CODEX_IMAGE_GENERATION_TOOL } from '@superone/shared/codex-content'
import { DEVICE_AGENT_TOOL_NAMES } from '@superone/shared/superone-host-owned-tools'
import { extractPartialToolInput } from '@superone/chat-core'
import {
  isGrokVideoGenTool,
  isMediaGenerateImageTool,
  isMediaVideoStatusTool,
  isWidgetShowTool,
  nativeWidgetImages,
  nativeWidgetVideos,
  subagentGeneratedImages,
  toImageGenerationItems,
  toVideoStatusItems,
} from './media-generation'
import { topFindingSummary } from './report-findings-display'
import { defineSubagentSummaryText } from './define-subagent-display'
import { manageSubagentsSummaryText } from './manage-subagents-display'
import { manageTaskSummaryText } from './manage-task-display'
import { mcpResourceSummaryText } from './mcp-resource-display'
import { artifactToolSummary } from './artifact-link'
import { postMessageSummaryText, readBoardSummaryText, swarmWaitSummaryText } from './SwarmToolBlocks'
import { isWorkflowSmokeCheck, workflowToolTargetLabel } from './workflow-utils'
import { scheduleToolSummary } from './schedule-tool-display'
import { durationSummary, formatToolLabel, getToolLabel, getToolVerb } from './tool-labels'
export { formatToolLabel, getToolLabel, getToolVerb }

/** Shared tool name → icon key + summary extraction for ToolBlock & PermissionPrompt. */

const WIDGET_TOOLS = new Set(['widget_show', 'widget_list_templates', 'widget_save'])

/**
 * The glyph a SuperOne tool draws instead of the server's brand: a capability with an
 * identity of its own, the one its mention chip shows. `null` keeps the brand.
 */
export function superoneToolGlyph(mcpToolName: string): ToolIcon | null {
  return WIDGET_TOOLS.has(mcpToolName) ? 'widget' : null
}

export type ToolIcon = 'terminal' | 'square-terminal' | 'clock' | 'code' | 'file-text' | 'file-edit' | 'file-plus' | 'search' | 'folder-search' | 'globe' | 'download' | 'message-circle' | 'wrench' | 'mcp' | 'plug' | 'clipboard-list' | 'bot' | 'book-open' | 'canvas' | 'toolbox' | 'package' | 'pencil' | 'image' | 'smartphone' | 'widget' | 'git-branch' | 'send' | 'reply' | 'layout' | 'audio' | 'check-circle'

export interface ToolDisplay {
  icon: ToolIcon
  summary: string
}

export { shortenPath } from '@superone/shared/path-display'
export { parseMcpToolName } from '@superone/shared/tool-ui'

export function isAlwaysHiddenToolBlock(toolName: string): boolean {
  return isAlwaysHiddenToolName(toolName)
}

export { isHiddenToolBlock } from '@superone/chat-core/turn-process/media-tools'

/**
 * What a messaging tool's expanded row shows: the words that were sent, not the JSON
 * delivery receipt. Without the input (a phone's is stripped) the receipt's own sentence
 * stands in. Null leaves every other tool on its raw result.
 */
function finishToolBody(input: Record<string, unknown>): string | null {
  const raw = input.result ?? input.Result
  if (raw === undefined || raw === null) return null
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    return trimmed || null
  }
  try {
    return JSON.stringify(raw, null, 2)
  } catch {
    return String(raw)
  }
}

function finishToolSummary(input: Record<string, unknown>): string {
  const raw = input.result ?? input.Result
  if (raw === undefined || raw === null) return ''
  let text = ''
  if (typeof raw === 'string') {
    text = raw
  } else {
    try {
      text = JSON.stringify(raw)
    } catch {
      text = String(raw)
    }
  }
  const singleLine = text.replace(/\s+/g, ' ').trim()
  return singleLine.length > 120 ? `${singleLine.slice(0, 120)}…` : singleLine
}

export function coordinationToolBody(toolName: string, params: Record<string, unknown>, result: string | null | undefined): string | null {
  if (toolName === 'Finish' || toolName === 'finish') {
    return finishToolBody(params) ?? (result?.trim() || null)
  }
  if (toolName !== 'SendMessage' && toolName !== 'SubagentHandback') return null
  if (typeof params.message === 'string' && params.message.trim()) return params.message
  if (!result) return null
  try {
    const receipt = JSON.parse(result) as { message?: unknown }
    return typeof receipt.message === 'string' ? receipt.message : null
  } catch {
    return null
  }
}

const DEVICE_TOOL_NAMES = new Set<string>(DEVICE_AGENT_TOOL_NAMES)

function deviceToolSummary(toolName: string, input: Record<string, unknown>): string | null {
  const mcp = parseMcpToolName(toolName)
  // Matched against the shared name set, not a `device_` prefix: a third-party MCP
  // server is free to ship its own device_* tool, and this row is not about it.
  if (!mcp || mcp.serverName !== 'superone' || !DEVICE_TOOL_NAMES.has(mcp.mcpToolName)) return null
  const description = typeof input.description === 'string' ? input.description.trim() : ''
  const device = typeof input.device === 'string' ? input.device.trim() : ''
  // The runtime rides along on the control request, where the same model exists on
  // every installed one and the name alone does not say which is being handed over.
  const platform = typeof input.platform === 'string' ? input.platform.trim() : ''
  return [device, platform, description].filter(Boolean).join(' · ')
}

export function getToolDisplay(toolName: string, input: Record<string, unknown>, cwd?: string, homedir?: string): ToolDisplay {
  const sp = (p: string): string => shortenPath(p, cwd, homedir)

  // Device tools all carry a `description` written for the person watching, which is
  // exactly the summary this row wants — and it is what makes the *standard*
  // permission prompt readable for device_request_control, which has no bespoke
  // dialog of its own.
  const deviceSummary = deviceToolSummary(toolName, input)
  if (deviceSummary !== null) return { icon: 'smartphone', summary: deviceSummary }

  const scheduleSummary = scheduleToolSummary(toolName, input)
  if (scheduleSummary !== null) return { icon: 'clock', summary: scheduleSummary }

  // MCP tools: `mcp__{server}__{tool}` (Claude/Codex) or `{server}__{tool}` (Grok).
  const mcpTool = parseMcpToolName(toolName)
  if (mcpTool) {
    const glyph = isSuperoneMcpServerName(mcpTool.serverName) ? superoneToolGlyph(mcpTool.mcpToolName) : null
    return { icon: glyph ?? 'mcp', summary: '' }
  }

  switch (toolName) {
    case 'Bash':
      return { icon: 'terminal', summary: String(input.command ?? '') }
    // Claude Code's Windows shell tool: its own glyph keeps it apart from Bash.
    case 'PowerShell':
      return { icon: 'square-terminal', summary: String(input.command ?? '') }
    case 'Patch':
      return { icon: 'file-edit', summary: '' }
    case 'CodeExecution':
      return { icon: 'code', summary: 'JavaScript' }
    case 'ReportFindings':
      // Compact surfaces get the top finding — the list is ranked most-severe first,
      // so the first entry is the one worth the single line they have room for.
      return { icon: 'clipboard-list', summary: topFindingSummary(input) }
    // The roster is the result, not the args (which are usually `{}`), so the header
    // stays empty here and `ListAgentsToolBlock` derives its summary from the output.
    case 'ListAgents':
      return { icon: 'bot', summary: '' }
    // Claude's server-side advisor; its input carries the model once it answered.
    case 'advisor':
      return { icon: 'bot', summary: typeof input.model === 'string' ? formatClaudeModelId(input.model) : '' }
    case 'ManageTask':
    case 'manage_task':
      return { icon: 'clipboard-list', summary: manageTaskSummaryText(input) }
    case 'ManageSubagents':
    case 'manage_subagents':
      return { icon: 'bot', summary: manageSubagentsSummaryText(input) }
    case 'DefineSubagent':
    case 'define_subagent':
      return { icon: 'bot', summary: defineSubagentSummaryText(input) }
    case 'ListMcpResources':
    case 'list_resources':
    case 'ReadMcpResource':
    case 'read_resource':
      return { icon: 'mcp', summary: mcpResourceSummaryText(toolName, input) }
    case 'Wait':
      return { icon: 'clock', summary: durationSummary(input) }
    case 'ManageInbox':
    case 'manage_inbox': {
      const action = typeof input.action === 'string' ? input.action : ''
      const messageId = typeof input.messageId === 'string' ? input.messageId : ''
      return { icon: 'message-circle', summary: [action, messageId].filter(Boolean).join(' · ') }
    }
    case 'ReadBoard':
    case 'read_board':
      return { icon: 'message-circle', summary: readBoardSummaryText(input) }
    case 'PostMessage':
    case 'post_message':
      return { icon: 'send', summary: postMessageSummaryText(input) }
    case 'SwarmWait':
    case 'swarm_wait':
      return { icon: 'clock', summary: swarmWaitSummaryText(input) }
    case 'SendMessage':
      return { icon: 'send', summary: coordinationToolSummary(toolName, input, sp) ?? '' }
    case 'SubagentHandback':
      return { icon: 'reply', summary: coordinationToolSummary(toolName, input, sp) ?? '' }
    case 'EnterWorktree':
    case 'ExitWorktree':
      return { icon: 'git-branch', summary: coordinationToolSummary(toolName, input, sp) ?? '' }
    case 'Read': {
      const readPath = sp(String(input.file_path ?? ''))
      const readMeta = formatReadMeta(input)
      return { icon: 'file-text', summary: readMeta ? `${readPath} (${readMeta})` : readPath }
    }
    case 'Edit':
      return { icon: 'file-edit', summary: sp(String(input.file_path ?? '')) }
    case 'Delete':
      return { icon: 'file-edit', summary: sp(String(input.file_path ?? input.path ?? '')) }
    case 'FileChange': {
      const filePath = sp(String(input.file_path ?? ''))
      const kind = String(input.kind ?? '')
      return { icon: 'file-edit', summary: [filePath, kind].filter(Boolean).join(' · ') }
    }
    case 'Write':
    case 'NotebookEdit':
      return { icon: 'file-plus', summary: sp(String(input.file_path ?? input.notebook_path ?? '')) }
    case 'Grep':
      return { icon: 'search', summary: `${input.pattern ?? ''}${input.path ? ` in ${sp(String(input.path))}` : ''}` }
    case 'Glob':
      return { icon: 'folder-search', summary: `${input.pattern ?? ''}${input.path ? ` in ${sp(String(input.path))}` : ''}` }
    case 'WebSearch':
      return { icon: 'globe', summary: String(input.query ?? '') }
    case 'SemanticSearch':
      return { icon: 'search', summary: String(input.query ?? '') }
    case 'WebFetch':
      return { icon: 'globe', summary: String(input.url ?? '') }
    case 'Skill':
      return { icon: 'wrench', summary: String(input.skill ?? '') }
    case 'AskUserQuestion': {
      const questions = Array.isArray(input.questions) ? input.questions : []
      return { icon: 'message-circle', summary: questions.length > 0 ? `${questions.length} question${questions.length !== 1 ? 's' : ''}` : '' }
    }
    case 'Agent':
    case 'Task':
      return { icon: 'bot', summary: String(input.name ?? input.subagent_type ?? input.description ?? '') }
    case 'Workflow': {
      // Smoke-check (validate_only) renders as a normal ToolBlock; live runs use WorkflowBlock.
      const target = workflowToolTargetLabel(input)
      if (isWorkflowSmokeCheck(input)) {
        return { icon: 'wrench', summary: target ? `smoke-check · ${target}` : 'smoke-check' }
      }
      return { icon: 'wrench', summary: target }
    }
    case 'TaskOutput': {
      const ids = Array.isArray(input.task_ids)
        ? input.task_ids.filter((id): id is string => typeof id === 'string')
        : []
      const id = String(input.task_id ?? ids[0] ?? '')
      const extra = ids.length > 1 ? ` (+${ids.length - 1})` : ''
      return { icon: 'clipboard-list', summary: id ? `${id}${extra}` : '' }
    }
    case 'KillTask':
      return { icon: 'clipboard-list', summary: String(input.task_id ?? input.taskId ?? '') }
    case 'AgentWait': {
      const agents = Array.isArray(input.agents) ? input.agents.length : 0
      return { icon: 'bot', summary: agents > 1 ? `${agents} agents` : '' }
    }
    case 'ImageGen':
    case 'ImageEdit':
      return { icon: 'image', summary: String(input.prompt ?? '') }
    case 'Monitor':
      return { icon: 'terminal', summary: String(input.description ?? input.command ?? '') }
    case 'UpdateGoal':
      return { icon: 'wrench', summary: String(input.message ?? input.blocked_reason ?? '') }
    case 'TaskCreate':
      return { icon: 'clipboard-list', summary: String(input.subject ?? '') }
    case 'TaskUpdate': {
      const status = input.status ? String(input.status) : 'update'
      const target = input.subject ?? input.taskId ?? ''
      return { icon: 'clipboard-list', summary: target ? `${status}: ${target}` : status }
    }
    case 'TaskGet':
      return { icon: 'clipboard-list', summary: String(input.taskId ?? '') }
    case 'TaskList':
      return { icon: 'clipboard-list', summary: input.status ? `status: ${input.status}` : '' }
    case 'TodoList': {
      const total = Number(input.total ?? 0)
      const completed = Number(input.completed ?? 0)
      return { icon: 'clipboard-list', summary: total > 0 ? `${completed}/${total} completed` : '' }
    }
    case 'Artifact':
    case 'ArtifactComments':
    case 'ArtifactData':
    case 'ArtifactCheck':
      return { icon: 'canvas', summary: artifactToolSummary(toolName, input) }
    case 'SandboxNetworkAccess':
      return { icon: 'globe', summary: String(input.host ?? '') }
    case 'LS':
      return { icon: 'folder-search', summary: sp(String(input.path ?? input.target_directory ?? input.directory ?? '')) }
    case 'ToolSearch':
    case 'SearchTools':
      return { icon: 'toolbox', summary: String(input.query ?? '') }
    case 'UseTool': {
      const name = String(input.tool_name ?? input.name ?? input.tool ?? '')
      const server = input.server ? String(input.server) : ''
      return { icon: 'mcp', summary: server && name ? `${server} · ${name}` : name }
    }
    case 'MemorySearch':
      return { icon: 'book-open', summary: String(input.query ?? input.text ?? '') }
    case 'MemoryGet':
      return { icon: 'book-open', summary: sp(String(input.path ?? input.file_path ?? '')) }
    case 'XSearch':
      return { icon: 'globe', summary: String(input.query ?? '') }
    case 'Lsp':
      return { icon: 'wrench', summary: String(input.operation ?? input.method ?? '') }
    case 'DeployApp':
      return { icon: 'package', summary: String(input.name ?? input.url ?? '') }
    case 'EnterPlanMode':
      return { icon: 'wrench', summary: 'Entered plan mode' }
    case 'ExitPlanMode':
      return { icon: 'wrench', summary: 'Exited plan mode' }
    case 'OrchestratorDispatch':
      return {
        icon: 'wrench',
        summary: orchestratorSummaryFromText(extractOrchestratorPlan(input)) || extractOrchestratorDescription(input),
      }
    case 'OrchestratorReport':
      return {
        icon: 'wrench',
        summary: orchestratorSummaryFromText(extractOrchestratorReport(input)) || extractOrchestratorDescription(input),
      }
    case 'Finish':
    case 'finish':
      return { icon: 'check-circle', summary: finishToolSummary(input) }
    default:
      return { icon: 'wrench', summary: '' }
  }
}

export function formatReadMeta(input: Record<string, unknown>): string {
  if (input.pages != null) return `Page ${input.pages}`
  const offset = input.offset != null ? Number(input.offset) : 0
  const limit = input.limit != null ? Number(input.limit) : undefined
  const start = offset || 1
  if (limit != null) return `L${start}–${start + limit - 1}`
  if (offset > 0) return `L${offset}+`
  return ''
}

/** Parse a JSON string into a Record for tool display. */
export function parseToolInput(input: string, toolName?: string): Record<string, unknown> {
  let params: Record<string, unknown>
  try {
    const parsed = JSON.parse(input)
    params = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {}
  } catch {
    params = extractPartialToolInput(input, toolName)
  }
  // Old stored turns still have wire-shaped fields even after the live adapter is fixed.
  return toolName ? normalizeTranscriptTool(toolName, params).input : params
}

export { extractPartialToolInput }

export type GeneratedMediaItem = ImageGenerationItem | VideoGenerationItem | AudioGenerationItem

/** Keep the turn's tool order, and update repeated video status results in place. */
export function collectGeneratedMedia(
  content: ContentBlock[],
  toolResultMap: Map<string, string>,
): GeneratedMediaItem[] {
  const items: GeneratedMediaItem[] = []
  const videoIndices = new Map<string, number>()
  const addVideos = (videos: VideoGenerationItem[]) => {
    for (const video of videos) {
      const index = videoIndices.get(video.id)
      if (index === undefined) {
        videoIndices.set(video.id, items.length)
        items.push(video)
      } else {
        items[index] = video
      }
    }
  }
  for (const block of content) {
    if (block.type === 'tool_result' && block.savedImagePaths?.length) {
      // Saved by a background run the call woke, after its result came back.
      items.push(...toImageGenerationItems(block.toolUseId, {}, JSON.stringify({ savedPaths: block.savedImagePaths })))
      continue
    }
    if (block.type !== 'tool_use') continue
    const { toolName, toolUseId } = block
    const result = toolResultMap.get(toolUseId)
    if (toolName === CODEX_IMAGE_GENERATION_TOOL) {
      const generation = parseToolInput(block.input, toolName) as Omit<ImageGenerationItem, 'id' | 'type'>
      items.push({ ...generation, id: toolUseId, type: 'image_generation' })
    } else if (isWidgetShowTool(toolName)) {
      items.push(...nativeWidgetImages(result))
      addVideos(nativeWidgetVideos(result))
    } else if (isSubagentToolName(toolName)) {
      items.push(...subagentGeneratedImages(
        toolUseId,
        parseToolInput(block.input, toolName),
        result,
        block.taskResultText,
        block.taskStatus,
      ))
    } else if (isMediaGenerateImageTool(toolName)) {
      items.push(...toImageGenerationItems(toolUseId, parseToolInput(block.input, toolName), result))
    } else if (isMediaVideoStatusTool(toolName) || isGrokVideoGenTool(toolName)) {
      // Only a completing result belongs here. The submit row owns progress, including
      // when the status poll that finishes it appears in a subsequent message.
      addVideos(toVideoStatusItems(result))
    }
  }
  return items
}

/** The same image entries whose successful tool rows are hidden. */
export function collectGeneratedImages(content: ContentBlock[], results: Map<string, string>): ImageGenerationItem[] {
  return collectGeneratedMedia(content, results).filter((item): item is ImageGenerationItem => item.type === 'image_generation')
}

export function collectGeneratedVideos(content: ContentBlock[], results: Map<string, string>): VideoGenerationItem[] {
  return collectGeneratedMedia(content, results).filter((item): item is VideoGenerationItem => item.type === 'video_generation')
}
