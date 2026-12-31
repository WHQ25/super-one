/**
 * Suggested tasks (`session_suggest_task`): a side issue the agent noticed,
 * shown as a card the user may later launch as its own session, or leave be.
 * Only the user decides a card; the agent cannot withdraw one.
 *
 * The tool result only names the card (`taskId`) and is never rewritten. What
 * happened to the card afterwards is a host fact patched onto the call's own
 * row — a `tool_use` block, or a Codex `mcp_tool_call` item — so it persists
 * with the transcript and reaches every surface that renders the row.
 * Configuration and launch always go to that row's source session environment.
 * Clients choose only run settings; the source host resolves the stored brief,
 * working directory and new worktree. An unavailable source never falls back locally.
 */
import type { ChatMessage, SessionAgentLaunchSettings, SessionAgentProfile } from './agent-types'
import { readableContent } from './codex-content'
import { isSuperoneMcpServerName, parseMcpToolName } from './tool-ui'
export { parseSuggestedTaskChoice, suggestedTaskSettings, suggestedTaskRunSettings, suggestedTaskInitialChoice, suggestedTaskBranchName } from './suggested-task-launch'

export const SUGGEST_TASK_TOOL_NAME = 'session_suggest_task' as const

/**
 * Outcome of a card. Absent while the card is pending. Cards can no longer be
 * dismissed, but transcripts still hold some that were, so they render as settled.
 */
export type SuggestedTaskState =
  | { status: 'launched'; sessionId: string }
  | { status: 'dismissed' }

/** What the agent proposed, read back from the call's own input. */
export interface SuggestedTaskInput {
  title: string
  tldr: string
  prompt: string
  cwd?: string
}

/** The agent a card launches on and how it runs, as the user picked it. */
export interface SuggestedTaskLaunchChoice {
  agentId: string
  settings: SessionAgentLaunchSettings
}

/**
 * The card's launch picker: the agents this host can launch, and the choice it
 * starts on — the suggesting session's agent and settings, when launchable.
 */
export interface SuggestedTaskLaunchOptions {
  profiles: SessionAgentProfile[]
  initial: SuggestedTaskLaunchChoice
}

/** Reply of the desktop launch calls. */
export type SuggestedTaskActionResult<T extends object = object> = ({ ok: true } & T) | { ok: false; error: string }

export interface SuggestedTaskRecord {
  input: SuggestedTaskInput
  state?: SuggestedTaskState
}

type Row = Record<string, unknown>

/**
 * The card's id, read from its result. A pattern rather than a parse: a phone
 * receives results cut short, and a result may still be wrapped in an escaped
 * MCP envelope. The id leads the payload.
 */
export function suggestedTaskIdFromResult(result: string | null | undefined): string | null {
  return result?.match(/\\?"taskId\\?"\s*:\s*\\?"([0-9a-f-]{36})/i)?.[1] ?? null
}

function record(value: unknown): Row {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Row : {}
}

/** True for a `session_suggest_task` call under any harness's tool-name form. */
export function isSuggestTaskTool(toolName: unknown): boolean {
  if (typeof toolName !== 'string') return false
  const mcp = parseMcpToolName(toolName)
  return Boolean(mcp && isSuperoneMcpServerName(mcp.serverName) && mcp.mcpToolName === SUGGEST_TASK_TOOL_NAME)
}

function isTaskSuggestionWidgetUse(use: Row): boolean {
  if (typeof use.toolName !== 'string') return false
  const mcp = parseMcpToolName(use.toolName)
  if (!mcp || !isSuperoneMcpServerName(mcp.serverName) || mcp.mcpToolName !== 'widget_show') return false
  let value: unknown = use.input
  if (typeof value === 'string') {
    try { value = JSON.parse(value) } catch { return false }
  }
  return record(value).template === '@native/ui/task-suggestion'
}

function parseInput(raw: unknown): SuggestedTaskInput | null {
  let value: unknown = raw
  if (typeof raw === 'string') {
    try { value = JSON.parse(raw) } catch { return null }
  }
  const outer = record(value)
  const input = outer.template === '@native/ui/task-suggestion' && outer.data && typeof outer.data === 'object'
    ? record(outer.data)
    : outer
  const title = typeof input.title === 'string' ? input.title.trim() : ''
  const prompt = typeof input.prompt === 'string' ? input.prompt.trim() : ''
  if (!title || !prompt) return null
  const cwd = typeof input.cwd === 'string' && input.cwd.trim() ? input.cwd.trim() : undefined
  return { title, tldr: typeof input.tldr === 'string' ? input.tldr.trim() : '', prompt, ...(cwd ? { cwd } : {}) }
}

/**
 * The card's row is matched by the `taskId` in its own result. A result reaches
 * this host in several envelopes (Claude's serialized MCP reply, Codex content
 * parts, ACP text), and the id is an opaque UUID, so containment is exact enough
 * and envelope-agnostic.
 */
interface Located {
  messageIndex: number
  /** `tool_use` block id; a legacy Codex call's item shares it. */
  rowId: string
  row: Row
}

/** Read through the Codex read view, so a stored legacy row matches like a derived one. */
function contentOf(message: unknown): Row[] {
  const value = record(message)
  return readableContent({ content: Array.isArray(value.content) ? value.content : [], metadata: value.metadata as ChatMessage['metadata'] }).map(record)
}

/** The `tool_use` with this id; its result may sit in a later message than the call. */
function locateToolUse(messages: readonly unknown[], toolUseId: unknown): Located | null {
  for (let messageIndex = messages.length - 1; messageIndex >= 0; messageIndex--) {
    const use = contentOf(messages[messageIndex]).find((row) => row.type === 'tool_use' && row.toolUseId === toolUseId)
    if (use) return (isSuggestTaskTool(use.toolName) || isTaskSuggestionWidgetUse(use)) ? { messageIndex, rowId: String(use.toolUseId), row: use } : null
  }
  return null
}

function locate(messages: readonly unknown[], taskId: string): Located | null {
  if (!taskId) return null
  for (let messageIndex = messages.length - 1; messageIndex >= 0; messageIndex--) {
    const message = record(messages[messageIndex])
    for (const block of contentOf(message)) {
      if (block.type !== 'tool_result' || typeof block.summary !== 'string' || !block.summary.includes(taskId)) continue
      const use = locateToolUse(messages, block.toolUseId)
      if (use) return use
    }
  }
  return null
}

export function findSuggestedTask(messages: readonly unknown[], taskId: string): SuggestedTaskRecord | null {
  const found = locate(messages, taskId)
  if (!found) return null
  const input = parseInput(found.row.input)
  if (!input) return null
  const state = found.row.suggestedTask as SuggestedTaskState | undefined
  return { input, ...(state ? { state } : {}) }
}
/**
 * Record the card's outcome on its row. A card leaves `pending` once: an
 * update to a card that already has an outcome, or that is not found, returns
 * the same array.
 */
export function applySuggestedTaskUpdate<T>(messages: readonly T[], taskId: string, state: SuggestedTaskState): T[] {
  const found = locate(messages, taskId)
  if (!found || found.row.suggestedTask) return messages as T[]
  // A legacy Codex row is drawn from a block derived from its item under the
  // same id; the item is the stored truth, so both carry the outcome.
  const patch = (row: unknown): unknown => {
    const value = record(row)
    const matches = (value.type === 'tool_use' && value.toolUseId === found.rowId) || (value.type === 'mcp_tool_call' && value.id === found.rowId)
    return matches ? { ...value, suggestedTask: state } : row
  }
  return messages.map((message, index) => {
    if (index !== found.messageIndex) return message
    const value = record(message)
    const metadata = record(value.metadata)
    const codex = record(metadata.codex)
    return {
      ...value,
      ...(Array.isArray(value.content) ? { content: value.content.map(patch) } : {}),
      ...(Array.isArray(codex.items) ? { metadata: { ...metadata, codex: { ...codex, items: codex.items.map(patch) } } } : {}),
    } as T
  })
}
