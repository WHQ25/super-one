/**
 * `automation.*`: the host's project-scoped scheduled prompts — CRUD over its
 * automation store and an immediate run through its scheduler.
 */

import { OPERATION_SCOPES, type NodeAutomation } from '@superone/shared/environment'
import { parseWorktreeSelection } from '@superone/shared/session-location'
import type {
  AgentRunConfig,
  AutomationSchedule,
  CreateAutomationRequest,
  UpdateAutomationRequest,
} from '@superone/shared/agent-types'
import type { AutomationService, AutomationStore } from '../automations/index'
import type { WebhookTriggerInput } from '../webhooks/types'
import type { AuthenticatedClient } from './auth-service'
import type { ProjectsPort, RpcResult } from './rpc-context'
import { asRecord, mapThrown, requireScopes } from './rpc-helpers'

export interface AutomationRpcContext {
  client: AuthenticatedClient
  projects: Pick<ProjectsPort, 'get'> & { touch?(projectId: string): void }
  automations: Pick<AutomationStore, 'listForProject' | 'get' | 'create' | 'update' | 'delete'>
  automationService: Pick<AutomationService, 'runNow'> & Partial<Pick<AutomationService, 'triggerFromWebhook'>>
}

function toNodeAutomation(row: {
  id: string
  projectId: string
  projectPath: string
  name: string
  prompt: string
  agentConfig: AgentRunConfig
  schedule: AutomationSchedule
  enabled: boolean
  lastRunAt?: string
  lastRunStatus?: NodeAutomation['lastRunStatus']
  lastRunSessionId?: string
  nextRunAt?: string
  createdAt: string
  updatedAt: string
  botId?: string
  runTarget?: 'isolated' | 'home'
}): NodeAutomation {
  return {
    id: row.id,
    projectId: row.projectId,
    projectPath: row.projectPath,
    name: row.name,
    prompt: row.prompt,
    agentConfig: row.agentConfig,
    schedule: row.schedule,
    enabled: row.enabled,
    lastRunAt: row.lastRunAt,
    lastRunStatus: row.lastRunStatus,
    lastRunSessionId: row.lastRunSessionId,
    nextRunAt: row.nextRunAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    ...(row.botId ? { botId: row.botId, runTarget: row.runTarget ?? 'isolated' } : {}),
  }
}

/** The `bot` of a create (botId required) or update (run target / prompt only). */
function parseBotRoutine(raw: unknown, requireBotId: boolean): { botId?: string; runTarget?: 'isolated' | 'home'; botPrompt?: string } | { error: string } | null {
  if (raw === undefined || raw === null) return null
  if (typeof raw !== 'object' || Array.isArray(raw)) return { error: 'bot must be an object' }
  const b = raw as Record<string, unknown>
  const botId = typeof b.botId === 'string' ? b.botId.trim() : ''
  if (requireBotId && !botId) return { error: 'bot.botId is required' }
  if (b.runTarget !== undefined && b.runTarget !== 'isolated' && b.runTarget !== 'home') return { error: 'bot.runTarget must be "isolated" or "home"' }
  if (b.promptAppend !== undefined && typeof b.promptAppend !== 'string') return { error: 'bot.promptAppend must be a string' }
  return {
    ...(requireBotId ? { botId } : {}),
    ...(b.runTarget ? { runTarget: b.runTarget as 'isolated' | 'home' } : {}),
    ...(typeof b.promptAppend === 'string' && b.promptAppend.trim() ? { botPrompt: b.promptAppend.trim() } : {}),
  }
}

/** The run config the node stores for what a client sent; null when it names no known type. */
export function parseAgentConfig(raw: unknown): AgentRunConfig | null {
  if (!raw || typeof raw !== 'object') return null
  const c = raw as Record<string, unknown>
  const worktree = parseWorktreeSelection(c.worktree)
  if (c.type === 'claude') {
    return {
      type: 'claude',
      ...(typeof c.agentName === 'string' ? { agentName: c.agentName } : {}),
      ...(typeof c.model === 'string' ? { model: c.model } : {}),
      ...(typeof c.effort === 'string' ? { effort: c.effort as never } : {}),
      ...(typeof c.permissionMode === 'string' ? { permissionMode: c.permissionMode as never } : {}),
      ...(typeof c.sandboxMode === 'string' ? { sandboxMode: c.sandboxMode as never } : {}),
      ...(c.apiProviderId === null || typeof c.apiProviderId === 'string'
        ? { apiProviderId: c.apiProviderId as string | null }
        : {}),
      ...(worktree ? { worktree } : {}),
    }
  }
  if (c.type === 'codex') {
    const effort =
      typeof c.effort === 'string'
        ? c.effort
        : typeof c.reasoningEffort === 'string'
          ? c.reasoningEffort
          : undefined
    return {
      type: 'codex',
      ...(typeof c.model === 'string' ? { model: c.model } : {}),
      ...(effort
        ? { effort, reasoningEffort: effort as never }
        : {}),
      ...(typeof c.permissionMode === 'string' ? { permissionMode: c.permissionMode as never } : {}),
      ...(typeof c.permissionPreset === 'string' ? { permissionPreset: c.permissionPreset as never } : {}),
      ...(c.apiProviderId === null || typeof c.apiProviderId === 'string'
        ? { apiProviderId: c.apiProviderId as string | null }
        : {}),
      ...(worktree ? { worktree } : {}),
    }
  }
  if (c.type === 'acp') {
    return {
      type: 'acp',
      ...(typeof c.acpAgentId === 'string' ? { acpAgentId: c.acpAgentId } : {}),
      ...(typeof c.model === 'string' ? { model: c.model } : {}),
      ...(typeof c.effort === 'string' ? { effort: c.effort } : {}),
      ...(typeof c.permissionMode === 'string' ? { permissionMode: c.permissionMode as never } : {}),
      ...(c.apiProviderId === null || typeof c.apiProviderId === 'string'
        ? { apiProviderId: c.apiProviderId as string | null }
        : {}),
      ...(worktree ? { worktree } : {}),
    }
  }
  if (c.type === 'opencode') {
    return {
      type: 'opencode',
      ...(typeof c.model === 'string' ? { model: c.model } : {}),
      ...(typeof c.effort === 'string' ? { effort: c.effort } : {}),
      ...(typeof c.permissionMode === 'string' ? { permissionMode: c.permissionMode as never } : {}),
      ...(c.apiProviderId === null || typeof c.apiProviderId === 'string'
        ? { apiProviderId: c.apiProviderId as string | null }
        : {}),
      ...(worktree ? { worktree } : {}),
    }
  }
  return null
}

function parseDaySchedules(raw: unknown, minDay: number, maxDay: number): AutomationSchedule['monthlySchedules'] | undefined {
  if (!Array.isArray(raw)) return undefined
  const entries: NonNullable<AutomationSchedule['monthlySchedules']> = []
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const e = item as Record<string, unknown>
    if (typeof e.day !== 'number' || !Number.isInteger(e.day) || e.day < minDay || e.day > maxDay) continue
    if (!Array.isArray(e.times)) continue
    const times = e.times.filter((t): t is string => typeof t === 'string' && /^\d{1,2}:\d{2}$/.test(t.trim())).map((t) => t.trim())
    if (times.length === 0) continue
    entries.push({ day: e.day, times })
  }
  return entries.length > 0 ? entries : undefined
}

function parseSchedule(raw: unknown): AutomationSchedule | null {
  if (!raw || typeof raw !== 'object') return null
  const s = raw as Record<string, unknown>
  if (s.type !== 'one-time' && s.type !== 'recurring' && s.type !== 'manual') return null
  const summary = typeof s.summary === 'string' ? s.summary.trim() : ''
  if (s.type === 'manual') {
    return {
      type: 'manual',
      ...(summary ? { summary } : {}),
    }
  }
  const crons = Array.isArray(s.crons)
    ? s.crons.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).map((x) => x.trim())
    : undefined
  const runAts = Array.isArray(s.runAts)
    ? s.runAts.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).map((x) => x.trim())
    : undefined
  const timesOfDay = Array.isArray(s.timesOfDay)
    ? s.timesOfDay.filter((x): x is string => typeof x === 'string' && /^\d{1,2}:\d{2}$/.test(x.trim())).map((x) => x.trim())
    : undefined
  const minutesOfHour = Array.isArray(s.minutesOfHour)
    ? s.minutesOfHour.filter((x): x is number => typeof x === 'number' && Number.isInteger(x) && x >= 0 && x <= 59)
    : undefined
  const weeklySchedules = parseDaySchedules(s.weeklySchedules, 0, 6)
  const monthlySchedules = parseDaySchedules(s.monthlySchedules, 1, 31)
  return {
    type: s.type,
    ...(typeof s.cron === 'string' ? { cron: s.cron } : {}),
    ...(crons && crons.length > 0 ? { crons } : {}),
    ...(typeof s.runAt === 'string' ? { runAt: s.runAt } : {}),
    ...(runAts && runAts.length > 0 ? { runAts } : {}),
    ...(typeof s.preset === 'string'
      ? { preset: s.preset as AutomationSchedule['preset'] }
      : {}),
    ...(typeof s.timeOfDay === 'string' ? { timeOfDay: s.timeOfDay } : {}),
    ...(timesOfDay && timesOfDay.length > 0 ? { timesOfDay } : {}),
    ...(Array.isArray(s.dayOfWeek)
      ? { dayOfWeek: s.dayOfWeek.filter((x): x is number => typeof x === 'number') }
      : {}),
    ...(weeklySchedules ? { weeklySchedules } : {}),
    ...(Array.isArray(s.dayOfMonth)
      ? {
          dayOfMonth: s.dayOfMonth.filter(
            (x): x is number => typeof x === 'number' && Number.isInteger(x) && x >= 1 && x <= 31,
          ),
        }
      : {}),
    ...(monthlySchedules ? { monthlySchedules } : {}),
    ...(typeof s.minuteOfHour === 'number' ? { minuteOfHour: s.minuteOfHour } : {}),
    ...(minutesOfHour && minutesOfHour.length > 0 ? { minutesOfHour } : {}),
    ...(summary ? { summary } : {}),
  }
}

export function handleAutomationList(payload: unknown, ctx: AutomationRpcContext): RpcResult {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.readSession)
  if (denied) return denied
  const p = asRecord(payload)
  const projectId = String(p.projectId ?? '').trim()
  if (!projectId) {
    return { error: { code: 'invalid_argument', message: 'projectId is required' } }
  }
  const project = ctx.projects.get(projectId)
  if (!project) {
    return { error: { code: 'not_found', message: `unknown projectId: ${projectId}` } }
  }
  try {
    const rows = ctx.automations.listForProject(projectId, project.path)
    return { result: { automations: rows.map(toNodeAutomation) } }
  } catch (err) {
    return mapThrown(err)
  }
}

export function handleAutomationCreate(payload: unknown, ctx: AutomationRpcContext): RpcResult {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.operateSession)
  if (denied) return denied
  const p = asRecord(payload)
  const projectId = String(p.projectId ?? '').trim()
  if (!projectId) {
    return { error: { code: 'invalid_argument', message: 'projectId is required' } }
  }
  const project = ctx.projects.get(projectId)
  if (!project) {
    return { error: { code: 'not_found', message: `unknown projectId: ${projectId}` } }
  }
  const name = String(p.name ?? '').trim()
  const prompt = String(p.prompt ?? '')
  if (!name) {
    return { error: { code: 'invalid_argument', message: 'name is required' } }
  }
  if (!prompt.trim()) {
    return { error: { code: 'invalid_argument', message: 'prompt is required' } }
  }
  const agentConfig = parseAgentConfig(p.agentConfig)
  if (!agentConfig) {
    return { error: { code: 'invalid_argument', message: 'agentConfig.type must be claude, codex, acp, or opencode' } }
  }
  const schedule = parseSchedule(p.schedule)
  if (!schedule) {
    return { error: { code: 'invalid_argument', message: 'schedule.type must be one-time, recurring, or manual' } }
  }
  const bot = parseBotRoutine(p.bot, true)
  if (bot && 'error' in bot) return { error: { code: 'invalid_argument', message: bot.error } }
  try {
    const data: CreateAutomationRequest = { name, prompt, agentConfig, schedule }
    const row = ctx.automations.create(projectId, project.path, data, bot ? { botId: bot.botId!, runTarget: bot.runTarget ?? 'isolated', ...(bot.botPrompt ? { botPrompt: bot.botPrompt } : {}) } : undefined)
    ctx.projects.touch?.(projectId)
    return { result: { automation: toNodeAutomation(row) } }
  } catch (err) {
    return mapThrown(err)
  }
}

export function handleAutomationUpdate(payload: unknown, ctx: AutomationRpcContext): RpcResult {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.operateSession)
  if (denied) return denied
  const p = asRecord(payload)
  const automationId = String(p.automationId ?? p.id ?? '').trim()
  if (!automationId) {
    return { error: { code: 'invalid_argument', message: 'automationId is required' } }
  }
  const existing = ctx.automations.get(automationId)
  if (!existing) {
    return { error: { code: 'not_found', message: `automation not found: ${automationId}` } }
  }
  const scopeProjectId = typeof p.projectId === 'string' ? p.projectId.trim() : ''
  if (scopeProjectId && scopeProjectId !== existing.projectId) {
    return { error: { code: 'not_found', message: `automation not found: ${automationId}` } }
  }

  const patch: UpdateAutomationRequest = {}
  if (typeof p.name === 'string') patch.name = p.name
  if (typeof p.prompt === 'string') patch.prompt = p.prompt
  if (typeof p.enabled === 'boolean') patch.enabled = p.enabled
  if (p.agentConfig !== undefined) {
    const agentConfig = parseAgentConfig(p.agentConfig)
    if (!agentConfig) {
      return { error: { code: 'invalid_argument', message: 'agentConfig.type must be claude, codex, acp, or opencode' } }
    }
    patch.agentConfig = agentConfig
  }
  if (p.schedule !== undefined) {
    const schedule = parseSchedule(p.schedule)
    if (!schedule) {
      return { error: { code: 'invalid_argument', message: 'schedule.type must be one-time, recurring, or manual' } }
    }
    patch.schedule = schedule
  }

  const bot = parseBotRoutine(p.bot, false)
  if (bot && 'error' in bot) return { error: { code: 'invalid_argument', message: bot.error } }
  if (bot && !existing.botId) return { error: { code: 'invalid_argument', message: 'bot is only for a bot\'s routine' } }
  try {
    const row = ctx.automations.update(automationId, patch, bot ?? undefined)
    if (!row) {
      return { error: { code: 'not_found', message: `automation not found: ${automationId}` } }
    }
    return { result: { automation: toNodeAutomation(row) } }
  } catch (err) {
    return mapThrown(err)
  }
}

export function handleAutomationDelete(payload: unknown, ctx: AutomationRpcContext): RpcResult {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.operateSession)
  if (denied) return denied
  const p = asRecord(payload)
  const automationId = String(p.automationId ?? p.id ?? '').trim()
  if (!automationId) {
    return { error: { code: 'invalid_argument', message: 'automationId is required' } }
  }
  const existing = ctx.automations.get(automationId)
  if (!existing) {
    return { error: { code: 'not_found', message: `automation not found: ${automationId}` } }
  }
  const scopeProjectId = typeof p.projectId === 'string' ? p.projectId.trim() : ''
  if (scopeProjectId && scopeProjectId !== existing.projectId) {
    return { error: { code: 'not_found', message: `automation not found: ${automationId}` } }
  }
  try {
    const ok = ctx.automations.delete(automationId)
    if (!ok) {
      return { error: { code: 'not_found', message: `automation not found: ${automationId}` } }
    }
    return { result: { ok: true as const } }
  } catch (err) {
    return mapThrown(err)
  }
}

export async function handleAutomationRunNow(
  payload: unknown,
  ctx: AutomationRpcContext,
): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.operateSession)
  if (denied) return denied
  const p = asRecord(payload)
  const automationId = String(p.automationId ?? p.id ?? '').trim()
  if (!automationId) {
    return { error: { code: 'invalid_argument', message: 'automationId is required' } }
  }
  const existing = ctx.automations.get(automationId)
  if (!existing) {
    return { error: { code: 'not_found', message: `automation not found: ${automationId}` } }
  }
  const scopeProjectId = typeof p.projectId === 'string' ? p.projectId.trim() : ''
  if (scopeProjectId && scopeProjectId !== existing.projectId) {
    return { error: { code: 'not_found', message: `automation not found: ${automationId}` } }
  }
  try {
    const result = await ctx.automationService.runNow(automationId)
    return {
      result: {
        automationId,
        status: result.status,
        ...(result.sessionId ? { sessionId: result.sessionId } : {}),
      },
    }
  } catch (err) {
    return mapThrown(err)
  }
}

export async function handleAutomationTriggerFromWebhook(
  payload: unknown,
  ctx: AutomationRpcContext,
): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.operateSession)
  if (denied) return denied
  if (!ctx.automationService.triggerFromWebhook) {
    return { error: { code: 'failed_precondition', message: 'triggerFromWebhook is not supported on this host' } }
  }
  const p = asRecord(payload)
  const automationId = String(p.automationId ?? '').trim()
  const webhookId = String(p.webhookId ?? '').trim()
  const webhookName = String(p.webhookName ?? '').trim()
  const deliveryId = String(p.deliveryId ?? '').trim()
  const hookId = String(p.hookId ?? '').trim()
  const receivedAt = typeof p.receivedAt === 'string' && p.receivedAt ? p.receivedAt : new Date().toISOString()
  if (!automationId || !webhookId || !deliveryId) {
    return { error: { code: 'invalid_argument', message: 'automationId, webhookId, and deliveryId are required' } }
  }
  try {
    const input: WebhookTriggerInput = {
      automationId,
      webhookId,
      webhookName: webhookName || 'Webhook',
      deliveryId,
      hookId,
      receivedAt,
      ...(typeof p.targetKey === 'string' && p.targetKey ? { targetKey: p.targetKey } : {}),
      ...(typeof p.sessionKey === 'string' && p.sessionKey ? { sessionKey: p.sessionKey } : {}),
      ...(p.concurrency === 'skip' || p.concurrency === 'queue-latest' ? { concurrency: p.concurrency } : {}),
      ...(typeof p.summary === 'string' && p.summary ? { summary: p.summary } : {}),
      ...(p.payload !== undefined ? { payload: p.payload } : {}),
      ...(typeof p.dedupKey === 'string' && p.dedupKey ? { dedupKey: p.dedupKey } : {}),
    }
    const result = await ctx.automationService.triggerFromWebhook(input)
    return { result }
  } catch (err) {
    return mapThrown(err)
  }
}

const AUTOMATION_HANDLERS: Readonly<Record<string, (payload: unknown, ctx: AutomationRpcContext, method: string) => RpcResult | Promise<RpcResult>>> = {
  'automation.list': (payload, ctx) => handleAutomationList(payload, ctx),
  'automation.create': (payload, ctx) => handleAutomationCreate(payload, ctx),
  'automation.update': (payload, ctx) => handleAutomationUpdate(payload, ctx),
  'automation.delete': (payload, ctx) => handleAutomationDelete(payload, ctx),
  'automation.runNow': (payload, ctx) => handleAutomationRunNow(payload, ctx),
  'automation.triggerFromWebhook': (payload, ctx) => handleAutomationTriggerFromWebhook(payload, ctx),
}

/** Every method this table serves. */
export const AUTOMATION_RPC_METHODS: ReadonlySet<string> = new Set(Object.keys(AUTOMATION_HANDLERS))

/** Route automation.* methods. Returns null if method is not an automation method. */
export function dispatchAutomationRpc(
  method: string,
  payload: unknown,
  ctx: AutomationRpcContext,
): RpcResult | Promise<RpcResult> | null {
  const handler = Object.hasOwn(AUTOMATION_HANDLERS, method) ? AUTOMATION_HANDLERS[method] : undefined
  return handler ? handler(payload, ctx, method) : null
}
