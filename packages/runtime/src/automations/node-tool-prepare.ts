import { encode as toonEncode } from '@toon-format/toon'
import type {
  AgentRunConfig,
  AutomationConfirmPayload,
  AutomationRunTarget,
  CreateAutomationRequest,
  UpdateAutomationRequest,
} from '@superone/shared/agent-types'
import type { SessionBotOwner } from '../session/types'
import type { AutomationRecord, AutomationStore } from './store'
import {
  AUTOMATION_DELETE_MAX,
  DEFAULT_CLAUDE_CONFIG,
  isRecord,
  mergeAgentConfig,
  parseAutomationAgentConfig,
  parseAutomationSchedule,
  routineFloorError,
  sameAgentTarget,
  sessionDefaultAgentConfigFromValues,
  withAgentDefaults,
} from './tool-parsers'
import {
  buildCreateConfirmPayload,
  buildDeleteConfirmPayload,
  buildUpdateConfirmPayload,
} from './tool-views'

export interface NodeAutomationToolReply {
  content: Array<{ type: 'text'; text: string }>
  isError?: true
}

export interface NodeAutomationSession {
  sessionId: string
  projectId: string
  projectPath: string
  harnessId: string
  acpAgentId?: string | null
  model?: string | null
  effort?: string | null
  mode?: string | null
  apiProviderId?: string | null
  botOwner?: SessionBotOwner | null
}

export interface NodeAutomationConfirmRequest {
  toolName: 'mcp__superone__automation_apply' | 'mcp__superone__automation_delete'
  payload: AutomationConfirmPayload
  input: Record<string, unknown>
  message: string
  subtitle?: string
  riskLevel: 'low' | 'medium' | 'high'
  defaultToNo?: boolean
  decisionReason?: string
  signal?: AbortSignal
}

export type NodeAutomationConfirmDecision =
  | { action: 'accept'; agentConfig?: AgentRunConfig; enabled?: boolean }
  | { action: 'decline' }
  | { action: 'cancel' }

export type NodeAutomationAuthorization =
  | { status: 'allowed' }
  | { status: 'rejected'; reason: string }
  | { status: 'cancelled'; reason: string }

export interface NodeAutomationToolContext {
  store: Pick<AutomationStore, 'listForProject' | 'get' | 'create' | 'update' | 'delete'>
  session: NodeAutomationSession
  confirm: (request: NodeAutomationConfirmRequest) => Promise<NodeAutomationConfirmDecision>
  signal?: AbortSignal
}

type PendingConfirmOverride = {
  action: 'create' | 'update'
  id?: string
  name?: string
  agentConfig?: AgentRunConfig
  enabled?: boolean
  expiresAt: number
}

const CONFIRM_OVERRIDE_TTL_MS = 60_000
const pendingConfirmOverrides = new Map<string, PendingConfirmOverride[]>()

export function storeNodeAutomationConfirmOverride(
  sessionId: string,
  override: Omit<PendingConfirmOverride, 'expiresAt'>,
): void {
  const now = Date.now()
  const active = (pendingConfirmOverrides.get(sessionId) ?? []).filter((item) => item.expiresAt > now)
  active.push({ ...override, expiresAt: now + CONFIRM_OVERRIDE_TTL_MS })
  pendingConfirmOverrides.set(sessionId, active)
}

export function consumeNodeAutomationConfirmOverride(
  sessionId: string,
  match: { action: 'create'; name: string } | { action: 'update'; id: string },
): { agentConfig?: AgentRunConfig; enabled?: boolean } | null {
  const list = pendingConfirmOverrides.get(sessionId)
  if (!list || list.length === 0) return null
  const now = Date.now()
  const active = list.filter((item) => item.expiresAt > now)
  const idx = active.findIndex((item) =>
    item.action === match.action && (match.action === 'update' ? item.id === match.id : item.name === match.name),
  )
  if (idx === -1) {
    if (active.length === 0) pendingConfirmOverrides.delete(sessionId)
    else pendingConfirmOverrides.set(sessionId, active)
    return null
  }
  const [matched] = active.splice(idx, 1)
  if (active.length === 0) pendingConfirmOverrides.delete(sessionId)
  else pendingConfirmOverrides.set(sessionId, active)
  return { agentConfig: matched.agentConfig, enabled: matched.enabled }
}

export function _resetNodeAutomationOverridesForTests(): void {
  pendingConfirmOverrides.clear()
}

export function nodeAutomationToolResult(value: unknown, isError = false): NodeAutomationToolReply {
  return {
    content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }],
    ...(isError ? { isError: true } : {}),
  }
}

export function nodeAutomationToonResult(value: unknown): NodeAutomationToolReply {
  return nodeAutomationToolResult(toonEncode(value))
}

export function ownBotSession(session: NodeAutomationSession): SessionBotOwner | null {
  return session.botOwner && session.botOwner.role !== 'work' ? session.botOwner : null
}

export function sameNodeProject(record: AutomationRecord, session: NodeAutomationSession): boolean {
  return record.projectId === session.projectId
}

function resolveNodeBotScope(
  rawBotId: unknown,
  rawRunTarget: unknown,
  session: NodeAutomationSession,
  existing?: AutomationRecord,
): { botId: string; runTarget: AutomationRunTarget; botPrompt?: string } | null | { error: string } {
  if (rawRunTarget !== undefined && rawRunTarget !== 'isolated' && rawRunTarget !== 'home') {
    return { error: 'runTarget must be "isolated" or "home".' }
  }
  const caller = ownBotSession(session)
  const namedBotId = typeof rawBotId === 'string' && rawBotId.trim() ? rawBotId.trim() : undefined
  const botId = existing?.botId ?? namedBotId ?? caller?.botId
  if (!botId) {
    return rawRunTarget !== undefined ? { error: 'runTarget is for a bot\'s routines.' } : null
  }
  if (!caller) {
    return { error: 'A bot\'s routines are managed from that bot\'s own sessions.' }
  }
  if (botId !== caller.botId) {
    return { error: 'A bot manages only its own routines.' }
  }
  const runTarget: AutomationRunTarget = (rawRunTarget as AutomationRunTarget | undefined) ?? existing?.runTarget ?? 'isolated'
  return {
    botId,
    runTarget,
    ...(caller.promptAppend ? { botPrompt: caller.promptAppend } : {}),
  }
}

export type PreparedNodeApply =
  | { error: NodeAutomationToolReply }
  | {
      kind: 'create'
      data: CreateAutomationRequest
      wantEnabled: boolean
      bot: { botId: string; runTarget: AutomationRunTarget; botPrompt?: string } | null
      payload: AutomationConfirmPayload
      confirmInput: Record<string, unknown>
    }
  | {
      kind: 'update'
      id: string
      existing: AutomationRecord
      bot: { botId: string; runTarget: AutomationRunTarget; botPrompt?: string } | null
      patch: UpdateAutomationRequest
      payload: AutomationConfirmPayload
      confirmInput: Record<string, unknown>
    }

export function prepareNodeAutomationApply(
  rawArgs: unknown,
  ctx: Pick<NodeAutomationToolContext, 'store' | 'session'>,
): PreparedNodeApply {
  const args = isRecord(rawArgs) ? rawArgs : {}
  const action = args.action
  if (action !== 'create' && action !== 'update') {
    return {
      error: nodeAutomationToolResult(
        {
          status: 'error',
          message: 'action must be "create" or "update". Use automation_delete to remove automations.',
        },
        true,
      ),
    }
  }

  if (action === 'create') {
    const name = typeof args.name === 'string' ? args.name.trim() : ''
    const prompt = typeof args.prompt === 'string' ? args.prompt : ''
    if (!name) return { error: nodeAutomationToolResult({ status: 'error', message: 'create requires name (non-empty string).' }, true) }
    if (!prompt.trim()) return { error: nodeAutomationToolResult({ status: 'error', message: 'create requires prompt (non-empty string).' }, true) }
    if (args.schedule === undefined) {
      return {
        error: nodeAutomationToolResult(
          {
            status: 'error',
            message:
              'create requires schedule. Example: { type: "recurring", cron: "0 9 * * *", preset: "daily", timeOfDay: "09:00" } or { type: "one-time", runAt: "2026-05-01T09:00:00.000Z" }.',
          },
          true,
        ),
      }
    }
    const schedule = parseAutomationSchedule(args.schedule)
    if ('error' in schedule) return { error: nodeAutomationToolResult({ status: 'error', message: schedule.error }, true) }

    const sessionBase = sessionDefaultAgentConfigFromValues({
      harnessId: ctx.session.harnessId,
      acpAgentId: ctx.session.acpAgentId,
      model: ctx.session.model,
      effort: ctx.session.effort,
      acpModeId: ctx.session.mode,
      apiProviderId: ctx.session.apiProviderId,
    })
    let agentConfig: AgentRunConfig = sessionBase ?? DEFAULT_CLAUDE_CONFIG
    if (args.agentConfig !== undefined) {
      const parsed = parseAutomationAgentConfig(args.agentConfig)
      if ('error' in parsed) return { error: nodeAutomationToolResult({ status: 'error', message: parsed.error }, true) }
      agentConfig = sessionBase && sameAgentTarget(sessionBase, parsed)
        ? withAgentDefaults(mergeAgentConfig(sessionBase, parsed))
        : withAgentDefaults(parsed)
    }

    const bot = resolveNodeBotScope(args.botId, args.runTarget, ctx.session)
    if (bot && 'error' in bot) return { error: nodeAutomationToolResult({ status: 'error', message: bot.error }, true) }
    if (bot) {
      const floor = routineFloorError(schedule)
      if (floor) return { error: nodeAutomationToolResult({ status: 'error', message: floor }, true) }
    }

    const data: CreateAutomationRequest = {
      name,
      prompt,
      agentConfig,
      schedule,
      ...(bot ? { botId: bot.botId, runTarget: bot.runTarget } : {}),
    }
    const wantEnabled = args.enabled !== false
    return {
      kind: 'create',
      data,
      wantEnabled,
      bot,
      payload: buildCreateConfirmPayload(data, wantEnabled),
      confirmInput: { action: 'create', name, enabled: wantEnabled },
    }
  }

  const id = typeof args.id === 'string' ? args.id.trim() : ''
  if (!id) {
    return {
      error: nodeAutomationToolResult(
        {
          status: 'error',
          message: 'update requires id. Call automation_list first to discover automation ids.',
        },
        true,
      ),
    }
  }
  const existing = ctx.store.get(id)
  if (!existing || !sameNodeProject(existing, ctx.session)) {
    return {
      error: nodeAutomationToolResult(
        {
          status: 'error',
          message: `Automation not found in current project: ${id}. Call automation_list without id to discover ids.`,
        },
        true,
      ),
    }
  }
  const bot = existing.botId || args.botId !== undefined || args.runTarget !== undefined
    ? resolveNodeBotScope(args.botId, args.runTarget, ctx.session, existing)
    : null
  if (bot && 'error' in bot) return { error: nodeAutomationToolResult({ status: 'error', message: bot.error }, true) }

  const patch: UpdateAutomationRequest = {}
  if (typeof args.name === 'string') {
    const name = args.name.trim()
    if (!name) return { error: nodeAutomationToolResult({ status: 'error', message: 'name must be non-empty when provided.' }, true) }
    patch.name = name
  }
  if (typeof args.prompt === 'string') {
    if (!args.prompt.trim()) return { error: nodeAutomationToolResult({ status: 'error', message: 'prompt must be non-empty when provided.' }, true) }
    patch.prompt = args.prompt
  }
  if (typeof args.enabled === 'boolean') patch.enabled = args.enabled
  if (args.schedule !== undefined) {
    const schedule = parseAutomationSchedule(args.schedule)
    if ('error' in schedule) return { error: nodeAutomationToolResult({ status: 'error', message: schedule.error }, true) }
    if (bot) {
      const floor = routineFloorError(schedule)
      if (floor) return { error: nodeAutomationToolResult({ status: 'error', message: floor }, true) }
    }
    patch.schedule = schedule
  }
  if (args.runTarget !== undefined && bot) {
    if (bot.runTarget !== (existing.runTarget ?? 'isolated')) patch.runTarget = bot.runTarget
  }
  let nextAgentConfig: AgentRunConfig | undefined
  if (args.agentConfig !== undefined) {
    const parsed = parseAutomationAgentConfig(args.agentConfig)
    if ('error' in parsed) return { error: nodeAutomationToolResult({ status: 'error', message: parsed.error }, true) }
    nextAgentConfig = withAgentDefaults(mergeAgentConfig(existing.agentConfig, parsed))
    patch.agentConfig = nextAgentConfig
  }
  if (Object.keys(patch).length === 0) {
    return {
      error: nodeAutomationToolResult(
        {
          status: 'error',
          message: 'update requires at least one of: name, prompt, enabled, schedule, agentConfig, runTarget.',
        },
        true,
      ),
    }
  }
  return {
    kind: 'update',
    id,
    existing,
    bot,
    patch,
    payload: buildUpdateConfirmPayload(existing, patch, nextAgentConfig),
    confirmInput: { action: 'update', id, ...patch },
  }
}

export type PreparedNodeDelete =
  | { error: NodeAutomationToolReply }
  | { notFoundResult: NodeAutomationToolReply }
  | {
      found: AutomationRecord[]
      notFound: string[]
      wrongProject: string[]
      isSelfBotRoutine: boolean
      payload: AutomationConfirmPayload
      confirmInput: Record<string, unknown>
    }

export function prepareNodeAutomationDelete(
  rawArgs: unknown,
  ctx: Pick<NodeAutomationToolContext, 'store' | 'session'>,
): PreparedNodeDelete {
  const args = isRecord(rawArgs) ? rawArgs : {}
  const caller = ownBotSession(ctx.session)
  const namedBotId = typeof args.botId === 'string' && args.botId.trim() ? args.botId.trim() : undefined
  if (namedBotId && (!caller || namedBotId !== caller.botId)) {
    return { error: nodeAutomationToolResult({ status: 'error', message: 'A bot manages only its own routines.' }, true) }
  }
  if (!Array.isArray(args.ids) || args.ids.length === 0) {
    return {
      error: nodeAutomationToolResult(
        {
          status: 'error',
          message: 'ids is required. Call automation_list to find ids, then pass them here.',
        },
        true,
      ),
    }
  }
  const rawIds = args.ids
    .filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
    .map((id) => id.trim())
  if (rawIds.length === 0) {
    return { error: nodeAutomationToolResult({ status: 'error', message: 'ids must contain at least one non-empty string.' }, true) }
  }
  const seen = new Set<string>()
  const uniqueIds: string[] = []
  for (const id of rawIds) {
    if (seen.has(id)) continue
    seen.add(id)
    uniqueIds.push(id)
  }
  if (uniqueIds.length > AUTOMATION_DELETE_MAX) {
    return {
      error: nodeAutomationToolResult(
        {
          status: 'error',
          message: `At most ${AUTOMATION_DELETE_MAX} automations per delete call. Split into multiple calls.`,
        },
        true,
      ),
    }
  }
  const found: AutomationRecord[] = []
  const notFound: string[] = []
  const wrongProject: string[] = []
  for (const id of uniqueIds) {
    const a = ctx.store.get(id)
    if (!a) {
      notFound.push(id)
      continue
    }
    if (!sameNodeProject(a, ctx.session)) {
      wrongProject.push(id)
      continue
    }
    found.push(a)
  }
  if (found.length === 0) {
    return {
      notFoundResult: nodeAutomationToolResult({
        status: 'not_found',
        deleted: [],
        notFound,
        wrongProject,
        message: 'No matching automations in the current project to delete. Call automation_list to refresh ids.',
      }),
    }
  }
  const isSelfBotRoutine = !!caller && found.every((a) => a.botId === caller.botId)
  return {
    found,
    notFound,
    wrongProject,
    isSelfBotRoutine,
    payload: buildDeleteConfirmPayload(found),
    confirmInput: { ids: found.map((a) => a.id) },
  }
}
