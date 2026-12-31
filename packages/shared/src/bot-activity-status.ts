import type { AgentEvent, TodoItem } from './agent-types'
import type { BotActivityKind, BotActivitySignal } from './bot-home'
import { parseMcpToolName, uiToolNameFromId } from './tool-ui'

export const BOT_ACTIVITY_MIN_DWELL_MS = 1200

const MAX_PHRASE_LEN = 72
const MAX_TARGET_LEN = 32

function cleanPhrase(raw: unknown, maxLen = MAX_PHRASE_LEN): string | undefined {
  if (typeof raw !== 'string') return undefined
  const compact = raw.replace(/\s+/g, ' ').trim().replace(/[.。…]+$/, '')
  if (!compact) return undefined
  return compact.length > maxLen ? `${compact.slice(0, maxLen - 1)}…` : compact
}

function fileBasename(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim().replace(/[\\/]+$/, '')
  if (!trimmed) return undefined
  const parts = trimmed.split(/[\\/]/)
  const base = parts[parts.length - 1]?.trim()
  if (!base) return undefined
  return base.length > MAX_TARGET_LEN ? `${base.slice(0, MAX_TARGET_LEN - 1)}…` : base
}

function extractDomain(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  try {
    const parsed = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`)
    return parsed.hostname.replace(/^www\./i, '') || undefined
  } catch {
    return undefined
  }
}

function parseJsonObject(raw: string | undefined): Record<string, unknown> {
  if (!raw) return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
  } catch {
    const partial: Record<string, unknown> = {}
    for (const key of ['toolSummary', 'description', 'file_path', 'path', 'Path', 'TargetFile', 'command', 'CommandLine', 'pattern', 'query', 'Query', 'url', 'Url']) {
      const re = new RegExp(`"${key}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`)
      const match = re.exec(raw)
      if (match?.[1]) {
        try {
          partial[key] = JSON.parse(`"${match[1]}"`)
        } catch {
          partial[key] = match[1]
        }
      }
    }
    return partial
  }
  return {}
}

function firstString(input: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const val = input[key]
    if (typeof val === 'string' && val.trim()) return val.trim()
  }
  return undefined
}

function classifyShellCommand(command: string): BotActivityKind {
  const lower = command.toLowerCase()
  if (/\b(vitest|jest|pytest|mocha|ava|cargo\s+test|go\s+test|phpunit|rspec|unittest)\b|\b(bun|npm|pnpm|yarn)\s+(run\s+)?test\b/.test(lower)) {
    return 'run_tests'
  }
  if (/\b(tsc|typecheck|eslint|oxlint|biome|vite\s+build|next\s+build|cargo\s+build|go\s+build|webpack|esbuild)\b|\b(bun|npm|pnpm|yarn)\s+(run\s+)?(build|typecheck|lint|check)\b/.test(lower)) {
    return 'check_build'
  }
  if (/\bgit\s+(status|diff|log|show|branch|rev-parse|blame)\b/.test(lower)) {
    return 'check_git'
  }
  if (/\b(bun|npm|pnpm|yarn|pip|pip3|brew|cargo|uv)\s+(install|add|i|ci|update|upgrade)\b/.test(lower)) {
    return 'install_deps'
  }
  return 'run_command'
}

function formatServerDisplay(serverName: string): string {
  return serverName
    .replace(/[-_]+/g, ' ')
    .replace(/\b\w/g, (ch) => ch.toUpperCase())
    .trim()
}

export function extractTodoActivitySignal(todos: readonly TodoItem[]): BotActivitySignal | null {
  if (!todos.length) return null
  let active: TodoItem | null = null
  let completedCount = 0
  for (const item of todos) {
    if (item.status === 'completed' || item.status === 'skipped') completedCount += 1
    if (item.status === 'in_progress') active = item
  }
  if (!active) return null
  const text = cleanPhrase(active.activeForm) ?? cleanPhrase(active.subject)
  if (!text) return null
  const total = todos.length
  const current = Math.min(total, completedCount + 1)
  return {
    source: 'todo',
    kind: 'custom',
    text,
    ...(total > 1 ? { todoStep: { current, total } } : {}),
  }
}

export function extractToolActivitySignal(
  toolName: string,
  rawInput: string | Record<string, unknown>,
  explicitSummary?: string,
): BotActivitySignal | null {
  const normalized = uiToolNameFromId(toolName) || toolName
  const lower = normalized.toLowerCase()
  if (
    lower === 'todowrite'
    || lower === 'todo_write'
    || lower === 'update_steps'
    || lower === 'update_plan'
    || lower === 'taskcreate'
    || lower === 'taskupdate'
    || lower === 'tasklist'
    || lower === 'taskget'
  ) {
    return null
  }

  const input = typeof rawInput === 'string' ? parseJsonObject(rawInput) : rawInput
  const selfSummary = cleanPhrase(explicitSummary)
    ?? cleanPhrase(firstString(input, ['toolSummary', 'description']))

  const mcp = parseMcpToolName(toolName)
  if (mcp) {
    const tool = mcp.mcpToolName.toLowerCase()
    if (tool === 'bot_home_post') {
      return { source: 'tool', kind: 'drafting' }
    }
    if (tool === 'bot_session_handoff' || tool === 'session_collab_start' || tool === 'session_collab_request') {
      return { source: 'tool', kind: 'delegate_work' }
    }
    if (tool === 'bot_session_list' || tool === 'bot_session_read' || tool === 'bot_home_read' || tool === 'session_list' || tool === 'session_read') {
      return { source: 'tool', kind: 'check_session' }
    }
    if (tool.startsWith('browser_')) {
      const domain = extractDomain(firstString(input, ['url', 'targetUrl']))
      if (selfSummary) return { source: 'tool', kind: 'custom', text: selfSummary }
      return { source: 'tool', kind: 'browse_web', ...(domain ? { target: domain } : {}) }
    }
    if (tool.startsWith('computer_')) {
      if (selfSummary) return { source: 'tool', kind: 'custom', text: selfSummary }
      const app = cleanPhrase(firstString(input, ['app', 'appName']), MAX_TARGET_LEN)
      return { source: 'tool', kind: 'computer_use', ...(app ? { target: app } : {}) }
    }
    if (tool.startsWith('device_')) {
      if (selfSummary) return { source: 'tool', kind: 'custom', text: selfSummary }
      const device = cleanPhrase(firstString(input, ['device', 'app']), MAX_TARGET_LEN)
      return { source: 'tool', kind: 'device_use', ...(device ? { target: device } : {}) }
    }
    if (selfSummary) {
      return { source: 'tool', kind: 'custom', text: selfSummary }
    }
    return {
      source: 'tool',
      kind: 'mcp_tool',
      target: formatServerDisplay(mcp.serverName),
    }
  }

  if (lower === 'read' || lower === 'read_file' || lower === 'view_file' || lower === 'view_file_outline' || lower === 'view_code_item') {
    const file = fileBasename(firstString(input, ['file_path', 'path', 'Path', 'AbsolutePath', 'File']))
    return { source: 'tool', kind: 'read_file', ...(file ? { target: file } : {}), count: 1 }
  }

  if (lower === 'edit' || lower === 'write' || lower === 'edit_file' || lower === 'write_file' || lower === 'patch' || lower === 'notebookedit' || lower === 'replace_file_content' || lower === 'multi_replace_file_content') {
    const file = fileBasename(firstString(input, ['file_path', 'path', 'Path', 'TargetFile', 'notebook_path']))
    return { source: 'tool', kind: 'edit_file', ...(file ? { target: file } : {}) }
  }

  if (lower === 'grep' || lower === 'glob' || lower === 'grep_search' || lower === 'find_by_name' || lower === 'search') {
    const query = cleanPhrase(firstString(input, ['pattern', 'query', 'Query', 'Pattern']), 18)
    return { source: 'tool', kind: 'search_code', ...(query ? { target: query } : {}) }
  }

  if (lower === 'websearch' || lower === 'search_web' || lower === 'web_search') {
    const query = cleanPhrase(firstString(input, ['query', 'Query']), 20)
    return { source: 'tool', kind: 'web_search', ...(query ? { target: query } : {}) }
  }

  if (lower === 'webfetch' || lower === 'web_fetch' || lower === 'read_url_content') {
    const domain = extractDomain(firstString(input, ['url', 'Url']))
    return { source: 'tool', kind: 'browse_web', ...(domain ? { target: domain } : {}) }
  }

  if (lower === 'bash' || lower === 'powershell' || lower === 'run_command' || lower === 'shell' || lower === 'execute_command') {
    if (selfSummary) return { source: 'tool', kind: 'custom', text: selfSummary }
    const cmd = firstString(input, ['command', 'CommandLine', 'cmd'])
    return { source: 'tool', kind: cmd ? classifyShellCommand(cmd) : 'run_command' }
  }

  if (lower === 'agent' || lower === 'task' || lower === 'invoke_subagent' || lower === 'run_workflow') {
    const label = selfSummary ?? cleanPhrase(firstString(input, ['Role', 'role', 'Description', 'subagent_type']))
    if (label) return { source: 'tool', kind: 'custom', text: label }
    return { source: 'tool', kind: 'delegate_work' }
  }

  if (selfSummary) {
    return { source: 'tool', kind: 'custom', text: selfSummary }
  }

  return null
}

function priorityOf(source: BotActivitySignal['source']): number {
  switch (source) {
    case 'todo': return 5
    case 'task': return 4
    case 'tool': return 3
    case 'thinking':
    case 'drafting': return 2
    case 'goal': return 1
  }
}

export interface SessionActivityAccumulatorState {
  todoSignal: BotActivitySignal | null
  taskSignal: BotActivitySignal | null
  toolSignal: BotActivitySignal | null
  phaseSignal: BotActivitySignal | null
  activeTools: Map<string, { toolName: string; rawInput: string; summary?: string }>
  readFiles: string[]
  displayed: BotActivitySignal
  displayedAt: number
}

export function createSessionActivityState(now = Date.now(), goal?: string): SessionActivityAccumulatorState {
  const initial: BotActivitySignal = goal && cleanPhrase(goal)
    ? { source: 'goal', kind: 'custom', text: cleanPhrase(goal) }
    : { source: 'thinking', kind: 'thinking' }
  return {
    todoSignal: null,
    taskSignal: null,
    toolSignal: null,
    phaseSignal: null,
    activeTools: new Map(),
    readFiles: [],
    displayed: initial,
    displayedAt: now,
  }
}

function pickBestSignal(state: SessionActivityAccumulatorState, goal?: string): BotActivitySignal {
  if (state.todoSignal) return state.todoSignal
  if (state.taskSignal) return state.taskSignal
  if (state.toolSignal) return state.toolSignal
  if (state.phaseSignal) return state.phaseSignal
  const cleanedGoal = cleanPhrase(goal)
  if (cleanedGoal) return { source: 'goal', kind: 'custom', text: cleanedGoal }
  return { source: 'thinking', kind: 'thinking' }
}

function signalsEqual(a: BotActivitySignal, b: BotActivitySignal): boolean {
  return (
    a.source === b.source
    && a.kind === b.kind
    && a.text === b.text
    && a.target === b.target
    && a.count === b.count
    && a.todoStep?.current === b.todoStep?.current
    && a.todoStep?.total === b.todoStep?.total
  )
}

function commitDisplayed(
  state: SessionActivityAccumulatorState,
  candidate: BotActivitySignal,
  now: number,
  force = false,
): boolean {
  if (signalsEqual(state.displayed, candidate)) return false
  const upgrade = priorityOf(candidate.source) > priorityOf(state.displayed.source)
  const sameCoalescedRead = candidate.kind === 'read_file' && state.displayed.kind === 'read_file'
  const withinDwell = now - state.displayedAt < BOT_ACTIVITY_MIN_DWELL_MS
  if (!force && !upgrade && !sameCoalescedRead && candidate.source === 'tool' && state.displayed.source === 'tool' && withinDwell) {
    return false
  }
  state.displayed = candidate
  if (!sameCoalescedRead) state.displayedAt = now
  return true
}

export function applyEventToBotActivity(
  state: SessionActivityAccumulatorState,
  event: AgentEvent,
  options: { now?: number; goal?: string } = {},
): boolean {
  const now = options.now ?? Date.now()
  const goal = options.goal

  if (event.type === 'user_message_appended') {
    state.todoSignal = null
    state.taskSignal = null
    state.toolSignal = null
    state.phaseSignal = { source: 'thinking', kind: 'thinking' }
    state.activeTools.clear()
    state.readFiles = []
    return commitDisplayed(state, pickBestSignal(state, goal), now, true)
  }

  if (event.type === 'todos_updated') {
    state.todoSignal = extractTodoActivitySignal(event.todos)
    return commitDisplayed(state, pickBestSignal(state, goal), now, true)
  }

  if (event.type === 'status_indicator') {
    state.taskSignal = event.indicator === 'compacting'
      ? { source: 'task', kind: 'compacting' }
      : null
    return commitDisplayed(state, pickBestSignal(state, goal), now, true)
  }

  if (event.type === 'api_retry') {
    state.taskSignal = event.phase === 'retrying' || !event.phase
      ? { source: 'task', kind: 'retrying' }
      : null
    return commitDisplayed(state, pickBestSignal(state, goal), now, true)
  }

  if (event.type === 'task_progress') {
    const text = cleanPhrase(event.currentPhase)
      ?? cleanPhrase(event.activityText)
      ?? cleanPhrase(event.summary)
      ?? cleanPhrase(event.description)
    if (text) {
      state.taskSignal = { source: 'task', kind: 'custom', text }
      return commitDisplayed(state, pickBestSignal(state, goal), now, true)
    }
    return false
  }

  if (event.type === 'task_notification') {
    if (state.taskSignal?.source === 'task') state.taskSignal = null
    return commitDisplayed(state, pickBestSignal(state, goal), now)
  }

  if (event.type === 'jev_run_update') {
    if (event.outcome) {
      if (state.taskSignal?.source === 'task') state.taskSignal = null
      return commitDisplayed(state, pickBestSignal(state, goal), now)
    }
    const kind: BotActivityKind = event.platform === 'browser'
      ? 'browse_web'
      : event.platform === 'computer'
        ? 'computer_use'
        : 'device_use'
    state.taskSignal = { source: 'task', kind }
    return commitDisplayed(state, pickBestSignal(state, goal), now, true)
  }

  if (event.type === 'content_delta') {
    const block = event.delta
    if (block.type === 'tool_use') {
      const id = block.toolUseId || block.toolName
      state.activeTools.set(id, {
        toolName: block.toolName,
        rawInput: block.input ?? '',
        summary: block.toolSummary,
      })
      const sig = extractToolActivitySignal(block.toolName, block.input ?? '', block.toolSummary)
      if (sig) {
        if (sig.kind === 'read_file') {
          if (sig.target && !state.readFiles.includes(sig.target)) {
            state.readFiles.push(sig.target)
          }
          const first = state.readFiles[0] ?? sig.target
          state.toolSignal = {
            source: 'tool',
            kind: 'read_file',
            ...(first ? { target: first } : {}),
            count: Math.max(1, state.readFiles.length),
          }
        } else {
          state.readFiles = []
          state.toolSignal = sig
        }
        return commitDisplayed(state, pickBestSignal(state, goal), now)
      }
      return false
    }
    if (block.type === 'tool_result') {
      if (block.toolUseId) state.activeTools.delete(block.toolUseId)
      if (state.activeTools.size === 0) {
        state.toolSignal = null
        return commitDisplayed(state, pickBestSignal(state, goal), now)
      }
      return false
    }
    if (block.type === 'thinking') {
      state.phaseSignal = { source: 'thinking', kind: 'thinking' }
      return commitDisplayed(state, pickBestSignal(state, goal), now)
    }
    if (block.type === 'text' && block.text.trim().length > 0) {
      state.phaseSignal = { source: 'drafting', kind: 'drafting' }
      return commitDisplayed(state, pickBestSignal(state, goal), now)
    }
    return false
  }

  if (event.type === 'tool_input_delta') {
    const entry = state.activeTools.get(event.toolUseId)
    if (!entry) return false
    entry.rawInput += event.partialJson
    const sig = extractToolActivitySignal(entry.toolName, entry.rawInput, entry.summary)
    if (!sig) return false
    if (sig.kind === 'read_file') {
      if (sig.target && !state.readFiles.includes(sig.target)) {
        state.readFiles.push(sig.target)
      }
      const first = state.readFiles[0] ?? sig.target
      state.toolSignal = {
        source: 'tool',
        kind: 'read_file',
        ...(first ? { target: first } : {}),
        count: Math.max(1, state.readFiles.length),
      }
    } else {
      state.toolSignal = sig
    }
    return commitDisplayed(state, pickBestSignal(state, goal), now)
  }

  if (event.type === 'message_complete') {
    state.toolSignal = null
    state.activeTools.clear()
    state.readFiles = []
    return commitDisplayed(state, pickBestSignal(state, goal), now)
  }

  return false
}

export type BotActivityTranslator = (key: string, params?: Record<string, string | number>) => string

export function formatBotActivityStatus(
  signal: BotActivitySignal,
  t: BotActivityTranslator,
  options?: { includeTodoSteps?: boolean },
): string {
  const stepSuffix = options?.includeTodoSteps && signal.todoStep && signal.todoStep.total > 1
    ? ` (${signal.todoStep.current}/${signal.todoStep.total})`
    : ''

  if (signal.kind === 'custom' && signal.text) {
    return `${signal.text}${stepSuffix}`
  }

  let base: string
  switch (signal.kind) {
    case 'compacting':
      base = t('bots.chat.activity.compacting')
      break
    case 'retrying':
      base = t('bots.chat.activity.retrying')
      break
    case 'read_file':
      if (signal.target && (signal.count ?? 1) > 1) {
        base = t('bots.chat.activity.readingFiles', { file: signal.target, count: signal.count! })
      } else if (signal.target) {
        base = t('bots.chat.activity.readingFile', { file: signal.target })
      } else {
        base = t('bots.chat.activity.readingCode')
      }
      break
    case 'edit_file':
      base = signal.target
        ? t('bots.chat.activity.editingFile', { file: signal.target })
        : t('bots.chat.activity.editingCode')
      break
    case 'search_code':
      base = signal.target
        ? t('bots.chat.activity.searchingFor', { query: signal.target })
        : t('bots.chat.activity.searchingCode')
      break
    case 'run_tests':
      base = t('bots.chat.activity.runningTests')
      break
    case 'check_build':
      base = t('bots.chat.activity.checkingBuild')
      break
    case 'check_git':
      base = t('bots.chat.activity.checkingChanges')
      break
    case 'install_deps':
      base = t('bots.chat.activity.installingDeps')
      break
    case 'run_command':
      base = t('bots.chat.activity.runningCommand')
      break
    case 'browse_web':
      base = signal.target
        ? t('bots.chat.activity.browsingSite', { site: signal.target })
        : t('bots.chat.activity.browsingWeb')
      break
    case 'web_search':
      base = signal.target
        ? t('bots.chat.activity.searchingWebFor', { query: signal.target })
        : t('bots.chat.activity.searchingWeb')
      break
    case 'computer_use':
      base = signal.target
        ? t('bots.chat.activity.usingApp', { app: signal.target })
        : t('bots.chat.activity.usingComputer')
      break
    case 'device_use':
      base = signal.target
        ? t('bots.chat.activity.usingDevice', { target: signal.target })
        : t('bots.chat.activity.usingDeviceGeneric')
      break
    case 'delegate_work':
      base = t('bots.chat.activity.delegatingWork')
      break
    case 'check_session':
      base = t('bots.chat.activity.checkingProgress')
      break
    case 'mcp_tool':
      base = signal.target
        ? t('bots.chat.activity.usingTool', { name: signal.target })
        : t('bots.chat.activity.working')
      break
    case 'drafting':
      base = t('bots.chat.activity.draftingReply')
      break
    case 'thinking':
      base = t('bots.chat.activity.thinking')
      break
    case 'working':
    case 'custom':
    default:
      base = t('bots.chat.activity.working')
      break
  }

  return `${base}${stepSuffix}`
}
