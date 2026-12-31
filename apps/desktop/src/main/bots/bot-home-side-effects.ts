import type { AgentEvent } from '@superone/shared/agent-types'

const READ_ONLY_HARNESS_TOOLS = new Set([
  'Read',
  'Glob',
  'Grep',
  'LS',
  'WebFetch',
  'WebSearch',
  'TodoRead',
  'read_file',
  'list_dir',
  'grep_search',
  'find_by_name',
])

const READ_ONLY_SUPERONE_TOOLS = new Set([
  'bot_home_read',
  'bot_session_list',
  'bot_session_read',
  'bot_session_handoff',
  'session_list',
  'session_read',
  'session_search',
  'session_tag_list',
  'session_collab_retrieve',
  'session_collab_list_agents',
  'read_manual',
  'environment_get_info',
  'project_list',
  'browser_snapshot',
  'browser_query',
  'browser_network',
  'browser_perf',
  'browser_memory_read',
  'browser_tools_list',
  'computer_snapshot',
  'computer_query',
  'computer_memory_read',
  'device_snapshot',
  'device_query',
  'device_list',
  'device_memory_read',
  'terminal_snapshot',
  'layout_snapshot',
  'config_read',
  'automation_list',
  'webhook_list',
  'miniapp_list',
  'mcp_app_tools_list',
  'media_list_providers',
  'speech_list_providers',
  'widget_list_templates',
  'bot_list',
  'bot_inspect',
  'bot_tools',
])

const OBSERVABLE_SIDE_EFFECT_HARNESSES = new Set(['claude', 'codex', 'opencode', 'acp'])

export function supportsObservableSideEffectTracking(harnessId: string): boolean {
  return OBSERVABLE_SIDE_EFFECT_HARNESSES.has(harnessId)
}

function normalizeSuperoneToolName(rawName: string): { kind: 'superone' | 'harness' | 'other'; name: string } {
  const trimmed = rawName.trim()
  if (READ_ONLY_HARNESS_TOOLS.has(trimmed)) return { kind: 'harness', name: trimmed }
  const mcpSuperone = /^mcp__superone__(.+)$/.exec(trimmed)
  if (mcpSuperone?.[1]) return { kind: 'superone', name: mcpSuperone[1] }
  const colonSuperone = /^superone[:.](.+)$/.exec(trimmed)
  if (colonSuperone?.[1]) return { kind: 'superone', name: colonSuperone[1] }
  const prefixSuperone = /^superone__(.+)$/.exec(trimmed)
  if (prefixSuperone?.[1]) return { kind: 'superone', name: prefixSuperone[1] }
  if (trimmed.includes('__') || trimmed.includes(':')) return { kind: 'other', name: trimmed }
  return { kind: 'superone', name: trimmed }
}

export function isSideEffectingTool(toolName: string, args?: Record<string, unknown>): boolean {
  const trimmed = toolName.trim()
  if (!trimmed) return true
  const parsed = normalizeSuperoneToolName(trimmed)
  if (parsed.kind === 'harness') return false
  if (parsed.kind === 'other') return true
  const name = parsed.name
  if (name === 'bot_behavior') {
    const action = typeof args?.action === 'string' ? args.action : ''
    return !['status', 'logs', 'view', 'list', 'test', 'dry_run', 'dry_run_pipeline'].includes(action)
  }
  if (name === 'bot_action') {
    const action = typeof args?.action === 'string' ? args.action : ''
    return action !== 'list' && action !== 'inspect'
  }
  if (name === 'browser_tabs' || name === 'terminal_tabs' || name === 'computer_apps') {
    const action = typeof args?.action === 'string' ? args.action : ''
    return action !== 'list'
  }
  return !READ_ONLY_SUPERONE_TOOLS.has(name)
}

export function isSideEffectingAgentEvent(event: AgentEvent): boolean {
  if (event.type === 'tool_progress') {
    return isSideEffectingTool(event.toolName)
  }
  if (event.type === 'content_delta') {
    if (event.delta.type === 'tool_use') {
      const input = event.delta.input && typeof event.delta.input === 'object'
        ? (event.delta.input as Record<string, unknown>)
        : undefined
      return isSideEffectingTool(event.delta.toolName, input)
    }
    if (
      event.delta.type === 'bash'
      || event.delta.type === 'edit'
      || event.delta.type === 'write'
      || event.delta.type === 'notebook_edit'
      || event.delta.type === 'file_change'
      || event.delta.type === 'agent'
      || event.delta.type === 'skill'
    ) {
      return true
    }
  }
  return false
}

export interface ActiveHomeSessionTurn {
  privateResult?: boolean
  botId: string
  requestId: string
  environmentId: string
  sessionId: string
  ownerGeneration: number
  assertAndRecordSideEffect: () => void
  onObservationFailure?: (error: unknown) => void
}

const activeHomeTurnsBySession = new Map<string, ActiveHomeSessionTurn>()

export function registerActiveHomeSessionTurn(turn: ActiveHomeSessionTurn): () => void {
  const key = JSON.stringify([turn.environmentId, turn.sessionId])
  activeHomeTurnsBySession.set(key, turn)
  return () => {
    if (activeHomeTurnsBySession.get(key) === turn) {
      activeHomeTurnsBySession.delete(key)
    }
  }
}

export function getActiveHomeSessionTurn(sessionId: string, environmentId = 'local'): ActiveHomeSessionTurn | null {
  return activeHomeTurnsBySession.get(JSON.stringify([environmentId, sessionId])) ?? null
}

export function assertAndRecordActiveSessionToolEffect(
  sessionId: string,
  toolName: string,
  args?: Record<string, unknown>,
  environmentId = 'local',
): { gated: boolean; recorded: boolean } {
  const active = getActiveHomeSessionTurn(sessionId, environmentId)
  if (!active) return { gated: false, recorded: false }
  if (!isSideEffectingTool(toolName, args)) return { gated: true, recorded: false }
  active.assertAndRecordSideEffect()
  return { gated: true, recorded: true }
}

export function observeActiveSessionAgentEvent(sessionId: string, event: AgentEvent): boolean {
  const active = getActiveHomeSessionTurn(sessionId)
  if (!active) return false
  if (!isSideEffectingAgentEvent(event)) return false
  try {
    active.assertAndRecordSideEffect()
    return true
  } catch (err) {
    active.onObservationFailure?.(err)
    return false
  }
}
