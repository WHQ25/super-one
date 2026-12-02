/**
 * SuperOne MCP automation tools:
 * automation_list / automation_apply / automation_delete
 *
 * Current project only. Create / update / delete all require user confirmation
 * via HostConfirmRegistry before mutating.
 */

import { encode as toonEncode } from '@toon-format/toon'
import type {
  AgentRunConfig,
  Automation,
  AutomationConfirmAgentView,
  AutomationConfirmChange,
  AutomationConfirmItem,
  AutomationConfirmPayload,
  AutomationRunTarget,
  AutomationSchedule,
  ClaudeRunConfig,
  CodexRunConfig,
  CreateAutomationRequest,
  UpdateAutomationRequest,
} from '@superone/shared/agent-types'
import type { NodeAutomation } from '@superone/shared/environment/automation-rpc'
import {
  computeNextRunAt,
  createAutomation,
  deleteAutomation,
  getAutomation,
  listAutomationsForProject,
  updateAutomation,
} from '../db/db-automations'
import { notifyAutomationsListChanged } from '../automation-service'
import { minimumIntervalMinutes } from '@superone/runtime/automations'
import { getBotService } from '../bots/bot-service'
import log from '../logger'
import { HostConfirmRegistry } from '../session/host-confirm-registry'
import type { BuiltInSuperoneToolDeps, SessionTitleSetter } from './superone-mcp-builtins'

export type AutomationToolDeps = Pick<BuiltInSuperoneToolDeps, 'sessionId' | 'sessionHost' | 'signal'>

export const AUTOMATION_LIST_DEFAULT_LIMIT = 50
export const AUTOMATION_LIST_MAX_LIMIT = 100
export const AUTOMATION_DELETE_MAX = 20
export const AUTOMATION_PROMPT_PREVIEW = 80

const CONFIRM_TIMEOUT_MS = 10 * 60_000

type ConfirmOutcome = {
  action: 'accept' | 'decline' | 'cancel'
  agentConfig?: AgentRunConfig
  enabled?: boolean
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

export function storeAutomationConfirmOverride(
  sessionId: string,
  override: Omit<PendingConfirmOverride, 'expiresAt'>,
): void {
  const now = Date.now()
  const active = (pendingConfirmOverrides.get(sessionId) ?? []).filter((item) => item.expiresAt > now)
  active.push({ ...override, expiresAt: now + CONFIRM_OVERRIDE_TTL_MS })
  pendingConfirmOverrides.set(sessionId, active)
}

export function consumeAutomationConfirmOverride(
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

/** Shared HITL registry for apply + delete (one pending prompt at a time per requestId). */
const automationConfirms = new HostConfirmRegistry<ConfirmOutcome>({
  idPrefix: 'automationconfirm',
  timeoutMs: CONFIRM_TIMEOUT_MS,
  timeoutError: () => new Error(`Automation confirmation timed out after ${CONFIRM_TIMEOUT_MS}ms`),
})

export function resolveAutomationConfirm(
  requestId: string,
  action: string,
  content?: Record<string, unknown>,
): boolean {
  const agentConfig = content?.agentConfig as AgentRunConfig | undefined
  const enabled = typeof content?.enabled === 'boolean' ? content.enabled : undefined
  return automationConfirms.settle(requestId, action === 'accept', {
    action: action as ConfirmOutcome['action'],
    ...(agentConfig ? { agentConfig } : {}),
    ...(enabled !== undefined ? { enabled } : {}),
  })
}

export function rejectAutomationConfirm(requestId: string, reason: string): boolean {
  return automationConfirms.fail(requestId, new Error(reason))
}

/** @deprecated Prefer resolveAutomationConfirm — kept for delete-named call sites. */
export const resolveAutomationDeleteConfirm = resolveAutomationConfirm
/** @deprecated Prefer rejectAutomationConfirm */
export const rejectAutomationDeleteConfirm = rejectAutomationConfirm

export function _resetAutomationConfirmsForTests(): void {
  automationConfirms.clearForTests()
  pendingConfirmOverrides.clear()
}

/** @deprecated Prefer _resetAutomationConfirmsForTests */
export const _resetAutomationDeleteConfirmsForTests = _resetAutomationConfirmsForTests

export async function openAutomationConfirm(
  session: SessionTitleSetter,
  opts: {
    toolName: 'mcp__superone__automation_apply' | 'mcp__superone__automation_delete'
    payload: AutomationConfirmPayload
    input: Record<string, unknown>
    riskLevel: 'low' | 'medium' | 'high'
    abortErrorMessage: string
    signal?: AbortSignal
    defaultToNo?: boolean
    decisionReason?: string
  },
): Promise<ConfirmOutcome> {
  const subtitle = opts.payload.items
    .map((i) => i.name)
    .filter(Boolean)
    .slice(0, 8)
    .join(', ')
  const more = opts.payload.items.length > 8 ? ` +${opts.payload.items.length - 8}` : ''
  return automationConfirms.open(
    session,
    (requestId) => ({
      requestId,
      toolName: opts.toolName,
      toolUseId: requestId,
      input: opts.input,
      allowAlwaysAllow: false,
      serverName: 'superone',
      requestKind: 'automation_confirm',
      automationConfirm: opts.payload,
      message: summarizeAutomationConfirm(opts.payload),
      ...(subtitle ? { subtitle: subtitle + more } : {}),
      riskLevel: opts.riskLevel,
      ...(opts.defaultToNo !== undefined ? { defaultToNo: opts.defaultToNo } : {}),
      ...(opts.decisionReason ? { decisionReason: opts.decisionReason } : {}),
    }),
    {
      signal: opts.signal,
      abortError: () => new Error(opts.abortErrorMessage),
    },
  )
}

/** Plain-text summary for logs / non-UI consumers. */
export function summarizeAutomationConfirm(payload: AutomationConfirmPayload): string {
  if (payload.operation === 'delete') {
    const lines = payload.items.map((i) => `${i.name}${i.id ? ` (${i.id.slice(0, 8)})` : ''}`)
    return `Permanently delete ${payload.items.length} automation(s)?\n${lines.slice(0, 15).join('\n')}`
  }
  if (payload.operation === 'create') {
    const item = payload.items[0]
    if (!item) return 'Create automation?'
    return [
      `Create automation "${item.name}"?`,
      item.scheduleSummary ? `Schedule: ${item.scheduleSummary}` : null,
      item.agentType ? `Agent: ${item.agentType}` : null,
      item.enabled !== undefined ? `Enabled: ${item.enabled ? 'yes' : 'no'}` : null,
      item.promptPreview ? `Prompt: ${item.promptPreview}` : null,
    ].filter(Boolean).join('\n')
  }
  // update
  const item = payload.items[0]
  const head = item
    ? `Update automation "${item.name}"${item.id ? ` (${item.id.slice(0, 8)})` : ''}?`
    : 'Update automation?'
  const changeLines = (payload.changes ?? []).map((c) => {
    if (c.from !== undefined && c.to !== undefined) return `${c.field}: ${c.from} → ${c.to}`
    if (c.to !== undefined) return `${c.field}: ${c.to}`
    return c.field
  })
  return [head, ...changeLines].join('\n')
}

function toolResult(value: unknown, isError = false) {
  return {
    content: [{ type: 'text' as const, text: typeof value === 'string' ? value : JSON.stringify(value) }],
    ...(isError ? { isError: true as const } : {}),
  }
}

function toonResult(value: unknown) {
  return toolResult(toonEncode(value))
}

function clampLimit(raw: unknown, fallback: number, max: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback
  return Math.max(1, Math.min(max, Math.floor(raw)))
}

function currentProjectPath(deps: AutomationToolDeps): string | null {
  return deps.sessionHost?.getSession(deps.sessionId)?.projectPath ?? null
}

function requireProject(deps: AutomationToolDeps):
  | { projectPath: string }
  | { error: ReturnType<typeof toolResult> } {
  const projectPath = currentProjectPath(deps)
  if (!projectPath) {
    return {
      error: toolResult(
        {
          status: 'error',
          message: 'No project path for the current session. Open a project first.',
        },
        true,
      ),
    }
  }
  return { projectPath }
}

const SCHEDULE_SUMMARY_MAX = 200

/** Human-readable schedule for list / confirm UI. Prefer agent-written `summary`. */
export function formatScheduleSummary(schedule: AutomationSchedule): string {
  const agentSummary = typeof schedule.summary === 'string' ? schedule.summary.trim() : ''
  if (agentSummary) {
    return agentSummary.length > SCHEDULE_SUMMARY_MAX
      ? `${agentSummary.slice(0, SCHEDULE_SUMMARY_MAX)}…`
      : agentSummary
  }
  // Fallback for legacy rows that only store machine fields.
  if (schedule.type === 'one-time') {
    if (schedule.runAt) {
      const d = schedule.runAt.length >= 16 ? schedule.runAt.slice(0, 16).replace('T', ' ') : schedule.runAt
      return `once @ ${d}`
    }
    return 'once'
  }
  if (schedule.preset && schedule.preset !== 'custom') {
    const time = schedule.timeOfDay ? ` ${schedule.timeOfDay}` : ''
    if (schedule.preset === 'hourly') {
      const min = typeof schedule.minuteOfHour === 'number' ? ` :${String(schedule.minuteOfHour).padStart(2, '0')}` : ''
      return `hourly${min}`
    }
    if (schedule.preset === 'weekly' && schedule.dayOfWeek?.length) {
      return `weekly d=${schedule.dayOfWeek.join(',')}${time}`
    }
    return `${schedule.preset}${time}`
  }
  if (schedule.cron) return `cron ${schedule.cron}`
  return 'recurring'
}

function promptPreview(prompt: string): string {
  const oneLine = prompt.replace(/\s+/g, ' ').trim()
  if (oneLine.length <= AUTOMATION_PROMPT_PREVIEW) return oneLine
  return `${oneLine.slice(0, AUTOMATION_PROMPT_PREVIEW)}…`
}

function listRow(a: Automation) {
  return {
    id: a.id,
    name: a.name,
    enabled: a.enabled,
    agent: a.agentConfig.type,
    schedule: formatScheduleSummary(a.schedule),
    lastRunStatus: a.lastRunStatus ?? null,
    lastRunAt: a.lastRunAt ?? null,
    nextRunAt: a.nextRunAt ?? null,
    promptPreview: promptPreview(a.prompt),
  }
}

function detailPayload(a: Automation) {
  return {
    id: a.id,
    name: a.name,
    prompt: a.prompt,
    enabled: a.enabled,
    agentConfig: a.agentConfig,
    schedule: a.schedule,
    scheduleSummary: formatScheduleSummary(a.schedule),
    lastRunAt: a.lastRunAt ?? null,
    lastRunStatus: a.lastRunStatus ?? null,
    lastRunSessionId: a.lastRunSessionId ?? null,
    nextRunAt: a.nextRunAt ?? null,
    ...(a.botId ? { botId: a.botId, runTarget: a.runTarget ?? 'isolated' } : {}),
    createdAt: a.createdAt,
    updatedAt: a.updatedAt,
  }
}

function sameProject(automation: Automation, projectPath: string): boolean {
  return automation.projectPath === projectPath
}

// ─── List ───

export interface AutomationListArgs {
  /** When set, return full detail for this automation (must belong to current project). */
  id?: string
  /** Filter by enabled state. Omit for all. */
  enabled?: boolean
  /** Case-insensitive name substring filter. */
  query?: string
  limit?: number
  offset?: number
  /** The routines of this bot instead of the current project's automations; only the main bot may name another bot. */
  botId?: string
}

/** A routine as its node holds it, in the shape the rows and cards here are built from. */
function fromNode(routine: NodeAutomation): Automation {
  return routine as unknown as Automation
}

/** The routines of the bot a call names with `botId`. `environmentId`: the node they live and run on, for a bot that is not on this machine. */
interface BotRoutines {
  owner: RoutineOwner
  automations: Automation[]
  environmentId?: string
}

/**
 * `unreachable`: the bot's node could not be asked. A call that changes
 * something is then refused before its confirmation, not let through to try
 * the node again without one.
 */
type BotRoutinesError = { error: string; unreachable?: true }

/**
 * The routines a call reaches by naming a bot: in this desktop's store for a
 * bot on this machine, on its node for a bot that runs elsewhere. Null when
 * the call names no bot, which leaves it to the current project. Who may name
 * which bot is `resolveRoutineOwner`'s rule, asked before any node is.
 */
async function namedBotRoutines(botId: string | undefined, deps: AutomationToolDeps): Promise<BotRoutines | BotRoutinesError | null> {
  const named = typeof botId === 'string' ? botId.trim() : ''
  if (!named) return null
  const owner = resolveRoutineOwner({ action: 'update', botId: named }, deps)
  if (!owner) return null
  if ('error' in owner) return owner
  if (!owner.onNode) return { owner, automations: listAutomationsForProject(owner.homePath).filter((automation) => automation.botId === owner.botId) }
  try {
    const [{ getBotRow }, { botNodeId }, { listNodeBotRoutines }] = await Promise.all([import('../db/db-bots'), import('../bots/bot-node'), import('../bots/bot-node-routines')])
    const bot = getBotRow(owner.botId)
    if (!bot) return { error: `Bot not found: ${owner.botId}.` }
    const environmentId = botNodeId(bot)
    return { owner, automations: (await listNodeBotRoutines(bot)).map(fromNode), ...(environmentId ? { environmentId } : {}) }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    log.warn('[automation] routines of %s could not be read from its node: %s', owner.botId, message)
    return { error: `${owner.name}'s routines live on the computer it runs on, which could not be reached: ${message}`, unreachable: true }
  }
}

/** Said to the main bot when an id is not found here: a routine of a bot on another computer is reached by naming that bot. */
function otherBotHint(deps: AutomationToolDeps): string {
  const bots = getBotService()
  const caller = bots?.isEnabled() ? bots.sessionBot(deps.sessionId) : null
  return caller?.bot.isMain && !caller.review ? ' For another bot\'s routine, pass that bot\'s botId.' : ''
}

export async function automationListHandler(args: AutomationListArgs, deps: AutomationToolDeps) {
  const project = requireProject(deps)
  if ('error' in project) return project.error

  const named = await namedBotRoutines(args.botId, deps)
  if (named && 'error' in named) return toolResult({ status: 'error', message: named.error }, true)
  /** Where the listed routines belong, said with them so the next call names the same bot. */
  const where = named ? { botId: named.owner.botId, ...(named.environmentId ? { environmentId: named.environmentId } : {}) } : {}

  const id = typeof args.id === 'string' ? args.id.trim() : ''
  if (id) {
    const found = named ? named.automations.find((automation) => automation.id === id) : getAutomation(id)
    if (!found || (!named && !sameProject(found, project.projectPath))) {
      return toolResult(
        {
          status: 'error',
          message: named
            ? `Not a routine of ${named.owner.name}: ${id}. Call automation_list with botId and without id to discover ids.`
            : `Automation not found in current project: ${id}. Call automation_list without id to discover ids.${otherBotHint(deps)}`,
        },
        true,
      )
    }
    return toolResult({ status: 'ok', automation: { ...detailPayload(found), ...where } })
  }

  let items = named ? named.automations : listAutomationsForProject(project.projectPath)
  if (typeof args.enabled === 'boolean') {
    items = items.filter((a) => a.enabled === args.enabled)
  }
  const query = typeof args.query === 'string' ? args.query.trim().toLowerCase() : ''
  if (query) {
    items = items.filter((a) => a.name.toLowerCase().includes(query))
  }

  const limit = clampLimit(args.limit, AUTOMATION_LIST_DEFAULT_LIMIT, AUTOMATION_LIST_MAX_LIMIT)
  const offset = typeof args.offset === 'number' && Number.isFinite(args.offset)
    ? Math.max(0, Math.floor(args.offset))
    : 0
  const total = items.length
  const page = items.slice(offset, offset + limit)

  return toonResult({
    status: 'ok',
    ...where,
    count: page.length,
    total,
    offset,
    limit,
    hasMore: offset + page.length < total,
    automations: page.map(listRow),
  })
}

// ─── Apply (create / update / toggle) ───

export interface AutomationApplyArgs {
  action: 'create' | 'update'
  /** Required for update. Automation id from automation_list. */
  id?: string
  name?: string
  prompt?: string
  enabled?: boolean
  schedule?: AutomationSchedule
  agentConfig?: AgentRunConfig
  /** A bot's routine; defaults to the calling bot in a bot's session. */
  botId?: string
  runTarget?: AutomationRunTarget
}

/** Bot routines run at most every 15 minutes (docs/features/bots.md §Working unattended). */
export const BOT_ROUTINE_MIN_INTERVAL_MINUTES = 15

export interface RoutineOwner {
  botId: string
  name: string
  emoji?: string
  homePath: string
  runTarget: AutomationRunTarget
  onNode: boolean
  callerBotId?: string
}

function resolveRoutineOwner(args: AutomationApplyArgs, deps: AutomationToolDeps, existing?: Automation): RoutineOwner | null | { error: string } {
  const runTarget = args.runTarget ?? existing?.runTarget ?? 'isolated'
  if (args.runTarget !== undefined && args.runTarget !== 'isolated' && args.runTarget !== 'home') return { error: 'runTarget must be "isolated" or "home".' }
  const bots = getBotService()
  const caller = bots?.isEnabled() ? bots.sessionBot(deps.sessionId) : null
  const botId = existing?.botId ?? args.botId?.trim() ?? (caller && !caller.review && caller.role !== 'work' ? caller.bot.id : undefined)
  if (!botId) return args.runTarget !== undefined ? { error: 'runTarget is for a bot\'s routines.' } : null
  if (!caller || caller.review || caller.role === 'work') return { error: 'A bot\'s routines are managed from that bot\'s own sessions.' }
  if (botId !== caller.bot.id && !caller.bot.isMain) return { error: 'A bot manages only its own routines.' }
  const bot = bots!.get(botId)
  if (!bot) return { error: `Bot not found: ${botId}.` }
  return { botId, name: bot.name, ...(bot.avatar?.emoji ? { emoji: bot.avatar.emoji } : {}), homePath: bot.homePath, runTarget, onNode: !!bot.spec && bot.spec.computer.kind !== 'host', callerBotId: caller.bot.id }
}

function routineFloorError(schedule: AutomationSchedule): string | null {
  const interval = minimumIntervalMinutes(schedule)
  return interval !== null && interval < BOT_ROUTINE_MIN_INTERVAL_MINUTES
    ? `A bot's routine runs at most every ${BOT_ROUTINE_MIN_INTERVAL_MINUTES} minutes; this schedule runs every ${Math.round(interval)}.`
    : null
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

function parseSchedule(raw: unknown): AutomationSchedule | { error: string } {
  if (!isRecord(raw)) return { error: 'schedule must be an object.' }
  const type = raw.type
  if (type !== 'one-time' && type !== 'recurring') {
    return { error: 'schedule.type must be "one-time" or "recurring".' }
  }
  const schedule: AutomationSchedule = { type }
  if (typeof raw.cron === 'string') schedule.cron = raw.cron.trim()
  if (typeof raw.runAt === 'string') schedule.runAt = raw.runAt.trim()
  if (
    raw.preset === 'hourly'
    || raw.preset === 'daily'
    || raw.preset === 'weekly'
    || raw.preset === 'custom'
  ) {
    schedule.preset = raw.preset
  }
  if (typeof raw.timeOfDay === 'string') schedule.timeOfDay = raw.timeOfDay
  if (Array.isArray(raw.dayOfWeek)) {
    if (!raw.dayOfWeek.every((d) => typeof d === 'number' && Number.isInteger(d) && d >= 0 && d <= 6)) {
      return { error: 'schedule.dayOfWeek must be integers 0–6 (0=Sun … 6=Sat).' }
    }
    schedule.dayOfWeek = raw.dayOfWeek as number[]
  }
  if (raw.minuteOfHour !== undefined) {
    if (typeof raw.minuteOfHour !== 'number' || !Number.isInteger(raw.minuteOfHour) || raw.minuteOfHour < 0 || raw.minuteOfHour > 59) {
      return { error: 'schedule.minuteOfHour must be an integer 0–59.' }
    }
    schedule.minuteOfHour = raw.minuteOfHour
  }
  if (raw.summary !== undefined) {
    if (typeof raw.summary !== 'string' || !raw.summary.trim()) {
      return {
        error:
          'schedule.summary must be a non-empty natural-language description for the user UI '
          + '(e.g. "Every weekday at 9:00 AM" / "每天上午 9 点").',
      }
    }
    const summary = raw.summary.trim()
    if (summary.length > SCHEDULE_SUMMARY_MAX) {
      return { error: `schedule.summary must be ≤ ${SCHEDULE_SUMMARY_MAX} characters.` }
    }
    schedule.summary = summary
  }

  if (type === 'one-time') {
    if (!schedule.runAt) {
      return { error: 'one-time schedule requires runAt (ISO timestamp).' }
    }
    const ms = Date.parse(schedule.runAt)
    if (!Number.isFinite(ms)) {
      return {
        error: `Invalid runAt "${schedule.runAt}". Use an ISO timestamp, e.g. "2026-05-01T09:00:00.000Z".`,
      }
    }
    // Normalize so next_run_at / lexicographic due checks stay consistent.
    schedule.runAt = new Date(ms).toISOString()
  }
  if (type === 'recurring') {
    if (!schedule.cron) {
      return { error: 'recurring schedule requires cron (e.g. "0 9 * * *").' }
    }
    const next = computeNextRunAt(schedule)
    if (!next) {
      return {
        error: `Invalid or unusable cron "${schedule.cron}". Use a standard 5-field expression (e.g. "0 9 * * *").`,
      }
    }
  }
  return schedule
}

const PERMISSION_MODES = new Set([
  'default', 'acceptEdits', 'bypassPermissions', 'plan', 'dontAsk', 'auto', 'agent',
])
const SANDBOX_MODES = new Set(['off', 'on', 'auto'])
const CLAUDE_EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max'])
const CODEX_EFFORTS = new Set(['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'])
const CODEX_PRESETS = new Set(['default', 'full-access', 'read-only'])

function parseAgentConfig(raw: unknown): AgentRunConfig | { error: string } {
  if (!isRecord(raw)) return { error: 'agentConfig must be an object.' }
  const type = raw.type
  if (type === 'claude') {
    const cfg: ClaudeRunConfig = { type: 'claude' }
    if (typeof raw.agentName === 'string') cfg.agentName = raw.agentName
    if (typeof raw.model === 'string') cfg.model = raw.model
    if (typeof raw.effort === 'string' && CLAUDE_EFFORTS.has(raw.effort)) {
      cfg.effort = raw.effort as ClaudeRunConfig['effort']
    }
    if (typeof raw.permissionMode === 'string' && PERMISSION_MODES.has(raw.permissionMode)) {
      cfg.permissionMode = raw.permissionMode as ClaudeRunConfig['permissionMode']
    }
    if (typeof raw.sandboxMode === 'string' && SANDBOX_MODES.has(raw.sandboxMode)) {
      cfg.sandboxMode = raw.sandboxMode as ClaudeRunConfig['sandboxMode']
    }
    if (raw.apiProviderId === null || typeof raw.apiProviderId === 'string') {
      cfg.apiProviderId = raw.apiProviderId as string | null
    }
    return cfg
  }
  if (type === 'codex') {
    const cfg: CodexRunConfig = { type: 'codex' }
    if (typeof raw.model === 'string') cfg.model = raw.model
    const effortRaw = typeof raw.effort === 'string' ? raw.effort : typeof raw.reasoningEffort === 'string' ? raw.reasoningEffort : undefined
    if (effortRaw && CODEX_EFFORTS.has(effortRaw)) {
      cfg.effort = effortRaw
      cfg.reasoningEffort = effortRaw as CodexRunConfig['reasoningEffort']
    }
    if (typeof raw.permissionPreset === 'string' && CODEX_PRESETS.has(raw.permissionPreset)) {
      cfg.permissionPreset = raw.permissionPreset as CodexRunConfig['permissionPreset']
    }
    if (typeof raw.permissionMode === 'string' && PERMISSION_MODES.has(raw.permissionMode)) {
      cfg.permissionMode = raw.permissionMode as CodexRunConfig['permissionMode']
    }
    if (raw.apiProviderId === null || typeof raw.apiProviderId === 'string') {
      cfg.apiProviderId = raw.apiProviderId as string | null
    }
    return cfg
  }
  if (type === 'acp') {
    const cfg: import('@superone/shared/agent-types').AcpRunConfig = { type: 'acp' }
    if (typeof raw.acpAgentId === 'string') cfg.acpAgentId = raw.acpAgentId
    if (typeof raw.model === 'string') cfg.model = raw.model
    if (typeof raw.effort === 'string') cfg.effort = raw.effort
    if (typeof raw.permissionMode === 'string' && PERMISSION_MODES.has(raw.permissionMode)) {
      cfg.permissionMode = raw.permissionMode as ClaudeRunConfig['permissionMode']
    }
    if (raw.apiProviderId === null || typeof raw.apiProviderId === 'string') {
      cfg.apiProviderId = raw.apiProviderId as string | null
    }
    return cfg
  }
  if (type === 'opencode') {
    const cfg: import('@superone/shared/agent-types').OpenCodeRunConfig = { type: 'opencode' }
    if (typeof raw.model === 'string') cfg.model = raw.model
    if (typeof raw.effort === 'string') cfg.effort = raw.effort
    if (typeof raw.permissionMode === 'string' && PERMISSION_MODES.has(raw.permissionMode)) {
      cfg.permissionMode = raw.permissionMode as ClaudeRunConfig['permissionMode']
    }
    if (raw.apiProviderId === null || typeof raw.apiProviderId === 'string') {
      cfg.apiProviderId = raw.apiProviderId as string | null
    }
    return cfg
  }
  return { error: 'agentConfig.type must be "claude", "codex", "acp", or "opencode".' }
}

const DEFAULT_CLAUDE_CONFIG: ClaudeRunConfig = {
  type: 'claude',
  permissionMode: 'bypassPermissions',
  sandboxMode: 'off',
}

const DEFAULT_CODEX_CONFIG: CodexRunConfig = {
  type: 'codex',
  permissionPreset: 'auto-review',
  permissionMode: 'auto',
}

const DEFAULT_ACP_CONFIG: import('@superone/shared/agent-types').AcpRunConfig = {
  type: 'acp',
  permissionMode: 'bypassPermissions',
}

const DEFAULT_OPENCODE_CONFIG: import('@superone/shared/agent-types').OpenCodeRunConfig = {
  type: 'opencode',
}

function defaultConfigForType(type: AgentRunConfig['type']): AgentRunConfig {
  if (type === 'codex') return DEFAULT_CODEX_CONFIG
  if (type === 'acp') return DEFAULT_ACP_CONFIG
  if (type === 'opencode') return DEFAULT_OPENCODE_CONFIG
  return DEFAULT_CLAUDE_CONFIG
}

/** Apply harness defaults so sparse create configs still show privilege level in confirm. */
function withAgentDefaults(config: AgentRunConfig): AgentRunConfig {
  return mergeAgentConfig(defaultConfigForType(config.type), config)
}

/**
 * Merge a sparse agentConfig patch into the existing config on update.
 * Type switch replaces the base (new harness fields only). Same type keeps
 * unspecified model/effort/permission/sandbox from existing.
 */
export function mergeAgentConfig(existing: AgentRunConfig, patch: AgentRunConfig): AgentRunConfig {
  if (patch.type !== existing.type) return patch
  if (patch.type === 'claude' && existing.type === 'claude') {
    return {
      type: 'claude',
      agentName: patch.agentName ?? existing.agentName,
      model: patch.model ?? existing.model,
      effort: patch.effort ?? existing.effort,
      permissionMode: patch.permissionMode ?? existing.permissionMode,
      sandboxMode: patch.sandboxMode ?? existing.sandboxMode,
      apiProviderId: patch.apiProviderId !== undefined ? patch.apiProviderId : existing.apiProviderId,
    }
  }
  if (patch.type === 'codex' && existing.type === 'codex') {
    const effort = patch.effort ?? patch.reasoningEffort ?? existing.effort ?? existing.reasoningEffort
    return {
      type: 'codex',
      model: patch.model ?? existing.model,
      ...(effort
        ? { effort, reasoningEffort: effort as CodexRunConfig['reasoningEffort'] }
        : {}),
      permissionMode: patch.permissionMode ?? existing.permissionMode,
      permissionPreset: patch.permissionPreset ?? existing.permissionPreset,
      apiProviderId: patch.apiProviderId !== undefined ? patch.apiProviderId : existing.apiProviderId,
    }
  }
  if (patch.type === 'acp' && existing.type === 'acp') {
    return {
      type: 'acp',
      acpAgentId: patch.acpAgentId ?? existing.acpAgentId,
      model: patch.model ?? existing.model,
      effort: patch.effort ?? existing.effort,
      permissionMode: patch.permissionMode ?? existing.permissionMode,
      apiProviderId: patch.apiProviderId !== undefined ? patch.apiProviderId : existing.apiProviderId,
    }
  }
  if (patch.type === 'opencode' && existing.type === 'opencode') {
    return {
      type: 'opencode',
      model: patch.model ?? existing.model,
      effort: patch.effort ?? existing.effort,
      permissionMode: patch.permissionMode ?? existing.permissionMode,
      apiProviderId: patch.apiProviderId !== undefined ? patch.apiProviderId : existing.apiProviderId,
    }
  }
  return patch
}

/** Map stored agentConfig → collab-style view (permissionMode unified for all harnesses). */
export function toAgentView(config: AgentRunConfig): AutomationConfirmAgentView {
  if (config.type === 'claude') {
    return {
      type: 'claude',
      ...(config.model ? { model: config.model } : {}),
      ...(config.effort ? { effort: config.effort } : {}),
      ...(config.permissionMode ? { permissionMode: config.permissionMode } : {}),
      ...(config.sandboxMode ? { sandboxMode: config.sandboxMode } : {}),
      ...(config.apiProviderId !== undefined ? { apiProviderId: config.apiProviderId } : {}),
    }
  }
  if (config.type === 'codex') {
    const effort = config.effort ?? config.reasoningEffort
    const permissionMode =
      config.permissionMode
      ?? (config.permissionPreset === 'full-access' ? 'bypassPermissions' : config.permissionPreset === 'auto-review' ? 'auto' : 'default')
    return {
      type: 'codex',
      ...(config.model ? { model: config.model } : {}),
      ...(effort ? { effort } : {}),
      permissionMode,
      ...(config.permissionPreset ? { permissionPreset: config.permissionPreset } : {}),
      ...(config.apiProviderId !== undefined ? { apiProviderId: config.apiProviderId } : {}),
    }
  }
  if (config.type === 'acp') {
    return {
      type: 'acp',
      ...(config.acpAgentId ? { acpAgentId: config.acpAgentId } : {}),
      ...(config.model ? { model: config.model } : {}),
      ...(config.effort ? { effort: config.effort } : {}),
      ...(config.permissionMode ? { permissionMode: config.permissionMode } : {}),
      ...(config.apiProviderId !== undefined ? { apiProviderId: config.apiProviderId } : {}),
    }
  }
  return {
    type: 'opencode',
    ...(config.model ? { model: config.model } : {}),
    ...(config.effort ? { effort: config.effort } : {}),
    ...(config.permissionMode ? { permissionMode: config.permissionMode } : {}),
    ...(config.apiProviderId !== undefined ? { apiProviderId: config.apiProviderId } : {}),
  }
}

/** Convert confirm UI edits back to AgentRunConfig for persistence / execute. */
export function agentViewToConfig(view: AutomationConfirmAgentView): AgentRunConfig {
  if (view.type === 'claude') {
    return {
      type: 'claude',
      ...(view.model ? { model: view.model } : {}),
      ...(view.effort ? { effort: view.effort as ClaudeRunConfig['effort'] } : {}),
      ...(view.permissionMode ? { permissionMode: view.permissionMode } : {}),
      ...(view.sandboxMode ? { sandboxMode: view.sandboxMode } : {}),
      ...(view.apiProviderId !== undefined ? { apiProviderId: view.apiProviderId } : {}),
    }
  }
  if (view.type === 'codex') {
    const permissionPreset =
      view.permissionPreset
      ?? (view.permissionMode === 'auto'
        ? 'auto-review'
        : view.permissionMode === 'bypassPermissions' || view.permissionMode === 'acceptEdits'
        ? 'full-access'
        : 'default')
    return {
      type: 'codex',
      ...(view.model ? { model: view.model } : {}),
      ...(view.effort ? { effort: view.effort, reasoningEffort: view.effort as CodexRunConfig['reasoningEffort'] } : {}),
      permissionMode: view.permissionMode ?? (permissionPreset === 'full-access' ? 'bypassPermissions' : permissionPreset === 'auto-review' ? 'auto' : 'default'),
      permissionPreset,
      ...(view.apiProviderId !== undefined ? { apiProviderId: view.apiProviderId } : {}),
    }
  }
  if (view.type === 'acp') {
    return {
      type: 'acp',
      ...(view.acpAgentId ? { acpAgentId: view.acpAgentId } : {}),
      ...(view.model ? { model: view.model } : {}),
      ...(view.effort ? { effort: view.effort } : {}),
      ...(view.permissionMode ? { permissionMode: view.permissionMode } : {}),
      ...(view.apiProviderId !== undefined ? { apiProviderId: view.apiProviderId } : {}),
    }
  }
  return {
    type: 'opencode',
    ...(view.model ? { model: view.model } : {}),
    ...(view.effort ? { effort: view.effort } : {}),
    ...(view.permissionMode ? { permissionMode: view.permissionMode } : {}),
    ...(view.apiProviderId !== undefined ? { apiProviderId: view.apiProviderId } : {}),
  }
}

/** Privilege-aware plain-text fallback (logs / clients without structured UI). */
export function formatAgentSummary(config: AgentRunConfig): string {
  const view = toAgentView(config)
  const parts: string[] = [view.type]
  if (view.permissionMode) parts.push(view.permissionMode)
  if (view.sandboxMode) parts.push(`sandbox ${view.sandboxMode}`)
  if (view.model) parts.push(view.model)
  if (view.effort) parts.push(view.effort)
  if (view.acpAgentId) parts.push(view.acpAgentId)
  return parts.join(' · ')
}

function toConfirmItem(
  partial: {
    id?: string
    name: string
    schedule: AutomationSchedule
    agentConfig: AgentRunConfig
    enabled?: boolean
    prompt?: string
    /** When true, omit full prompt body (e.g. delete list rows). */
    omitPromptBody?: boolean
    owner?: RoutineOwner | null
  },
): AutomationConfirmItem {
  return {
    ...(partial.owner ? { bot: { id: partial.owner.botId, name: partial.owner.name, ...(partial.owner.emoji ? { emoji: partial.owner.emoji } : {}) }, runTarget: partial.owner.runTarget } : {}),
    id: partial.id,
    name: partial.name,
    scheduleSummary: formatScheduleSummary(partial.schedule),
    agentType: partial.agentConfig.type,
    agentSummary: formatAgentSummary(partial.agentConfig),
    agent: toAgentView(partial.agentConfig),
    enabled: partial.enabled,
    ...(partial.prompt !== undefined && !partial.omitPromptBody
      ? { prompt: partial.prompt, promptPreview: promptPreview(partial.prompt) }
      : partial.prompt !== undefined
        ? { promptPreview: promptPreview(partial.prompt) }
        : {}),
  }
}

function buildCreateConfirmPayload(
  data: CreateAutomationRequest,
  enabled: boolean,
  owner?: RoutineOwner | null,
): AutomationConfirmPayload {
  return {
    operation: 'create',
    items: [
      toConfirmItem({
        owner,
        name: data.name,
        schedule: data.schedule,
        agentConfig: data.agentConfig,
        enabled,
        prompt: data.prompt,
      }),
    ],
  }
}

function enabledLabel(on: boolean): string {
  return on ? 'on' : 'off'
}

function buildUpdateConfirmPayload(
  existing: Automation,
  patch: UpdateAutomationRequest,
  /** Final agentConfig after merge (when patch includes agentConfig). */
  nextAgentConfig?: AgentRunConfig,
  /** Whose routine this is, named on the card. */
  owner?: RoutineOwner | null,
): AutomationConfirmPayload {
  const changes: AutomationConfirmChange[] = []
  if (patch.name !== undefined) {
    changes.push({ field: 'name', from: existing.name, to: patch.name })
  }
  if (patch.enabled !== undefined) {
    changes.push({
      field: 'enabled',
      from: enabledLabel(existing.enabled),
      to: enabledLabel(patch.enabled),
    })
  }
  if (patch.schedule !== undefined) {
    changes.push({
      field: 'schedule',
      from: formatScheduleSummary(existing.schedule),
      to: formatScheduleSummary(patch.schedule),
    })
  }
  if (nextAgentConfig !== undefined) {
    const from = formatAgentSummary(existing.agentConfig)
    const to = formatAgentSummary(nextAgentConfig)
    if (from !== to) {
      changes.push({
        field: 'agent',
        from,
        to,
        agentFrom: toAgentView(existing.agentConfig),
        agentTo: toAgentView(nextAgentConfig),
      })
    }
  }
  if (patch.prompt !== undefined) {
    changes.push({
      field: 'prompt',
      from: promptPreview(existing.prompt),
      to: promptPreview(patch.prompt),
    })
  }
  const agentConfig = nextAgentConfig ?? existing.agentConfig
  if (patch.runTarget !== undefined) {
    changes.push({ field: 'runTarget', from: existing.runTarget ?? 'isolated', to: patch.runTarget })
  }
  return {
    operation: 'update',
    items: [
      toConfirmItem({
        owner,
        id: existing.id,
        name: patch.name ?? existing.name,
        schedule: patch.schedule ?? existing.schedule,
        agentConfig,
        enabled: patch.enabled ?? existing.enabled,
        prompt: patch.prompt ?? existing.prompt,
      }),
    ],
    changes,
  }
}

function buildDeleteConfirmPayload(items: Automation[], owner?: RoutineOwner | null): AutomationConfirmPayload {
  return {
    operation: 'delete',
    items: items.map((a) =>
      toConfirmItem({
        // Whose routine this is, named on the card when the call named the bot.
        ...(owner ? { owner: { ...owner, runTarget: a.runTarget ?? 'isolated' } } : {}),
        id: a.id,
        name: a.name,
        schedule: a.schedule,
        agentConfig: a.agentConfig,
        enabled: a.enabled,
        // Delete rows only need name + schedule — skip prompt payload bulk.
        omitPromptBody: true,
      }),
    ),
  }
}

export type PreparedAutomationApply =
  /** `blocked`: why the call must not go on without its confirmation (the bot's node could not be asked). */
  | { error: ReturnType<typeof toolResult>; blocked?: string }
  | {
      kind: 'create'
      data: CreateAutomationRequest
      routineProjectPath: string
      wantEnabled: boolean
      owner: RoutineOwner | null
      payload: AutomationConfirmPayload
      confirmInput: Record<string, unknown>
    }
  | {
      kind: 'update'
      id: string
      existing: Automation
      existingOwner: RoutineOwner | null
      /** Set for a routine on a bot's node: where it lives. The change is written there, not to this desktop's store. */
      node?: { environmentId?: string }
      patch: UpdateAutomationRequest
      payload: AutomationConfirmPayload
      confirmInput: Record<string, unknown>
    }

export async function prepareAutomationApply(
  args: AutomationApplyArgs,
  deps: AutomationToolDeps,
): Promise<PreparedAutomationApply> {
  const project = requireProject(deps)
  if ('error' in project) return { error: project.error }

  const action = args.action
  if (action !== 'create' && action !== 'update') {
    return {
      error: toolResult(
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
    if (!name) {
      return { error: toolResult({ status: 'error', message: 'create requires name (non-empty string).' }, true) }
    }
    if (!prompt.trim()) {
      return { error: toolResult({ status: 'error', message: 'create requires prompt (non-empty string).' }, true) }
    }
    if (args.schedule === undefined) {
      return {
        error: toolResult(
          {
            status: 'error',
            message:
              'create requires schedule. Example: { type: "recurring", cron: "0 9 * * *", preset: "daily", timeOfDay: "09:00" } or { type: "one-time", runAt: "2026-05-01T09:00:00.000Z" }.',
          },
          true,
        ),
      }
    }
    const schedule = parseSchedule(args.schedule)
    if ('error' in schedule) {
      return { error: toolResult({ status: 'error', message: schedule.error }, true) }
    }
    let agentConfig: AgentRunConfig = DEFAULT_CLAUDE_CONFIG
    if (args.agentConfig !== undefined) {
      const parsed = parseAgentConfig(args.agentConfig)
      if ('error' in parsed) {
        return { error: toolResult({ status: 'error', message: parsed.error }, true) }
      }
      agentConfig = withAgentDefaults(parsed)
    }

    const owner = resolveRoutineOwner(args, deps)
    if (owner && 'error' in owner) return { error: toolResult({ status: 'error', message: owner.error }, true) }
    if (owner) {
      const floor = routineFloorError(schedule)
      if (floor) return { error: toolResult({ status: 'error', message: floor }, true) }
    }
    const data: CreateAutomationRequest = { name, prompt, agentConfig, schedule, ...(owner ? { botId: owner.botId, runTarget: owner.runTarget } : {}) }
    const routineProjectPath = owner?.homePath ?? project.projectPath
    const wantEnabled = args.enabled !== false
    return {
      kind: 'create',
      data,
      routineProjectPath,
      wantEnabled,
      owner,
      payload: buildCreateConfirmPayload(data, wantEnabled, owner),
      confirmInput: { action: 'create', name, enabled: wantEnabled },
    }
  }

  const id = typeof args.id === 'string' ? args.id.trim() : ''
  if (!id) {
    return {
      error: toolResult(
        {
          status: 'error',
          message: 'update requires id. Call automation_list first to discover automation ids.',
        },
        true,
      ),
    }
  }
  let existing: Automation | undefined = getAutomation(id)
  let node: { environmentId?: string } | undefined
  if (!existing) {
    // Not in this desktop's store: a routine of the bot the call names may be on that bot's node.
    const named = await namedBotRoutines(args.botId, deps)
    if (named && 'error' in named) return { error: toolResult({ status: 'error', message: named.error }, true), ...(named.unreachable ? { blocked: named.error } : {}) }
    if (named?.owner.onNode) {
      existing = named.automations.find((automation) => automation.id === id)
      node = { ...(named.environmentId ? { environmentId: named.environmentId } : {}) }
    }
  }
  const existingOwner = existing?.botId ? resolveRoutineOwner(args, deps, existing) : null
  if (existingOwner && 'error' in existingOwner) return { error: toolResult({ status: 'error', message: existingOwner.error }, true) }
  if (!existing || (!existingOwner && !sameProject(existing, project.projectPath))) {
    return {
      error: toolResult(
        {
          status: 'error',
          message: `Automation not found in current project: ${id}. Call automation_list without id to discover ids.${otherBotHint(deps)}`,
        },
        true,
      ),
    }
  }

  const patch: UpdateAutomationRequest = {}
  if (typeof args.name === 'string') {
    const name = args.name.trim()
    if (!name) return { error: toolResult({ status: 'error', message: 'name must be non-empty when provided.' }, true) }
    patch.name = name
  }
  if (typeof args.prompt === 'string') {
    if (!args.prompt.trim()) {
      return { error: toolResult({ status: 'error', message: 'prompt must be non-empty when provided.' }, true) }
    }
    patch.prompt = args.prompt
  }
  if (typeof args.enabled === 'boolean') patch.enabled = args.enabled
  if (args.schedule !== undefined) {
    const schedule = parseSchedule(args.schedule)
    if ('error' in schedule) {
      return { error: toolResult({ status: 'error', message: schedule.error }, true) }
    }
    if (existingOwner) {
      const floor = routineFloorError(schedule)
      if (floor) return { error: toolResult({ status: 'error', message: floor }, true) }
    }
    patch.schedule = schedule
  }
  if (args.runTarget !== undefined) {
    if (!existingOwner) return { error: toolResult({ status: 'error', message: 'runTarget is for a bot\'s routines.' }, true) }
    if (args.runTarget !== (existing.runTarget ?? 'isolated')) patch.runTarget = args.runTarget
  }
  let nextAgentConfig: AgentRunConfig | undefined
  if (args.agentConfig !== undefined) {
    const agentConfig = parseAgentConfig(args.agentConfig)
    if ('error' in agentConfig) {
      return { error: toolResult({ status: 'error', message: agentConfig.error }, true) }
    }
    nextAgentConfig = withAgentDefaults(mergeAgentConfig(existing.agentConfig, agentConfig))
    if (node && existingOwner) {
      // On a node a routine runs with its bot's own settings: the card shows what will be written, not what was asked for.
      const [{ getBotRow }, { nodeRoutineRunConfig }] = await Promise.all([import('../db/db-bots'), import('../bots/bot-node-routines')])
      const runtime = getBotRow(existingOwner.botId)?.spec?.runtime
      nextAgentConfig = (runtime && nodeRoutineRunConfig(runtime, nextAgentConfig)) || nextAgentConfig
    }
    patch.agentConfig = nextAgentConfig
  }

  if (Object.keys(patch).length === 0) {
    return {
      error: toolResult(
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
    existingOwner,
    ...(node ? { node } : {}),
    patch,
    payload: buildUpdateConfirmPayload(existing, patch, nextAgentConfig, existingOwner),
    confirmInput: { action: 'update', id, ...patch },
  }
}

export async function automationApplyHandler(args: AutomationApplyArgs, deps: AutomationToolDeps) {
  const prepared = await prepareAutomationApply(args, deps)
  if ('error' in prepared) return prepared.error

  if (prepared.kind === 'create') {
    const { data, routineProjectPath, wantEnabled, owner } = prepared
    const override = consumeAutomationConfirmOverride(deps.sessionId, { action: 'create', name: data.name })
    if (override?.agentConfig) {
      data.agentConfig = withAgentDefaults(override.agentConfig)
    }
    const finalEnabled = override?.enabled !== undefined ? override.enabled : wantEnabled

    if (owner?.onNode) {
      try {
        const [{ getBotRow }, { botNodeId }, { createNodeBotRoutine }] = await Promise.all([import('../db/db-bots'), import('../bots/bot-node'), import('../bots/bot-node-routines')])
        const bot = getBotRow(owner.botId)
        if (!bot) return toolResult({ status: 'error', message: `Bot not found: ${owner.botId}.` }, true)
        const created = await createNodeBotRoutine(bot.id, { ...data, runTarget: owner.runTarget }, { superoneHome: getBotService()!.superoneHome(), enabled: finalEnabled })
        return toolResult({ status: 'ok', action: 'create', automation: { ...detailPayload(fromNode(created)), environmentId: botNodeId(bot) } })
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        log.warn('[automation_apply] node routine create failed: %s', message)
        return toolResult({ status: 'error', message }, true)
      }
    }

    try {
      const created = createAutomation(routineProjectPath, data)
      if (!finalEnabled) {
        const disabled = updateAutomation(created.id, { enabled: false })
        if (!disabled || disabled.enabled !== false) {
          deleteAutomation(created.id)
          return toolResult(
            {
              status: 'error',
              message: 'Created automation but failed to set enabled=false; rolled back the create.',
            },
            true,
          )
        }
        notifyAutomationsListChanged(routineProjectPath)
        return toolResult({
          status: 'ok',
          action: 'create',
          automation: detailPayload(disabled),
        })
      }
      notifyAutomationsListChanged(routineProjectPath)
      return toolResult({
        status: 'ok',
        action: 'create',
        automation: detailPayload(created),
      })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      log.warn('[automation_apply] create failed: %s', message)
      return toolResult({ status: 'error', message }, true)
    }
  }

  const { id, existing, patch } = prepared
  const override = consumeAutomationConfirmOverride(deps.sessionId, { action: 'update', id })
  if (override?.agentConfig) {
    patch.agentConfig = withAgentDefaults(
      mergeAgentConfig(existing.agentConfig, override.agentConfig),
    )
  }
  if (override?.enabled !== undefined) {
    patch.enabled = override.enabled
  }

  if (prepared.node && prepared.existingOwner) {
    try {
      const { updateNodeBotRoutine } = await import('../bots/bot-node-routines')
      const { botId: _botId, ...change } = patch
      const updated = await updateNodeBotRoutine(prepared.existingOwner.botId, id, change)
      return toolResult({ status: 'ok', action: 'update', automation: { ...detailPayload(fromNode(updated)), ...prepared.node } })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      log.warn('[automation_apply] node routine update failed: %s', message)
      return toolResult({ status: 'error', message }, true)
    }
  }

  try {
    const updated = updateAutomation(id, patch)
    if (!updated) {
      return toolResult({ status: 'error', message: `Automation not found: ${id}` }, true)
    }
    notifyAutomationsListChanged(existing.projectPath)
    return toolResult({
      status: 'ok',
      action: 'update',
      automation: detailPayload(updated),
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    log.warn('[automation_apply] update failed: %s', message)
    return toolResult({ status: 'error', message }, true)
  }
}

export interface AutomationDeleteArgs {
  /** Automation ids from automation_list (current project only, or the named bot's routines). */
  ids: string[]
  /** The ids are routines of this bot; only the main bot may name another bot. */
  botId?: string
}

export type PreparedAutomationDelete =
  /** `blocked`: why the call must not go on without its confirmation (the bot's node could not be asked). */
  | { error: ReturnType<typeof toolResult>; blocked?: string }
  | { notFoundResult: ReturnType<typeof toolResult> }
  | {
      projectPath: string
      /** Set when the ids are routines on this bot's node: they are removed there. */
      nodeBotId?: string
      found: Automation[]
      notFound: string[]
      wrongProject: string[]
      isSelfBotRoutine: boolean
      payload: AutomationConfirmPayload
      confirmInput: Record<string, unknown>
    }

export async function prepareAutomationDelete(
  args: AutomationDeleteArgs,
  deps: AutomationToolDeps,
): Promise<PreparedAutomationDelete> {
  const project = requireProject(deps)
  if ('error' in project) return { error: project.error }

  if (!(Array.isArray(args.ids) && args.ids.length > 0)) {
    return {
      error: toolResult(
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
    return { error: toolResult({ status: 'error', message: 'ids must contain at least one non-empty string.' }, true) }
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
      error: toolResult(
        {
          status: 'error',
          message: `At most ${AUTOMATION_DELETE_MAX} automations per delete call. Split into multiple calls.`,
        },
        true,
      ),
    }
  }

  const named = await namedBotRoutines(args.botId, deps)
  if (named && 'error' in named) return { error: toolResult({ status: 'error', message: named.error }, true), ...(named.unreachable ? { blocked: named.error } : {}) }

  const found: Automation[] = []
  const notFound: string[] = []
  const wrongProject: string[] = []
  for (const id of uniqueIds) {
    const a = named ? named.automations.find((automation) => automation.id === id) : getAutomation(id)
    if (!a) {
      notFound.push(id)
      continue
    }
    if (!named && !sameProject(a, project.projectPath)) {
      wrongProject.push(id)
      continue
    }
    found.push(a)
  }

  if (found.length === 0) {
    return {
      notFoundResult: toolResult({
        status: 'not_found',
        deleted: [],
        notFound,
        wrongProject,
        message: named
          ? `No matching routines of ${named.owner.name} to delete. Call automation_list with botId to refresh ids.`
          : `No matching automations in the current project to delete. Call automation_list to refresh ids.${otherBotHint(deps)}`,
      }),
    }
  }

  const bots = getBotService()
  const caller = bots?.isEnabled() ? bots.sessionBot(deps.sessionId) : null
  const isSelfBotRoutine =
    !!caller &&
    !caller.review &&
    caller.role !== 'work' &&
    found.every((a) => a.botId === caller.bot.id)

  return {
    projectPath: named?.owner.homePath ?? project.projectPath,
    ...(named?.owner.onNode ? { nodeBotId: named.owner.botId } : {}),
    found,
    notFound,
    wrongProject,
    isSelfBotRoutine,
    payload: buildDeleteConfirmPayload(found, named?.owner),
    confirmInput: { ids: found.map((a) => a.id) },
  }
}

export async function automationDeleteHandler(
  args: AutomationDeleteArgs,
  deps: AutomationToolDeps,
) {
  const prepared = await prepareAutomationDelete(args, deps)
  if ('error' in prepared) return prepared.error
  if ('notFoundResult' in prepared) return prepared.notFoundResult

  const { projectPath, found, notFound, wrongProject } = prepared

  const deleted: Array<{ id: string; name: string }> = []
  const failed: Array<{ id: string; name: string; error: string }> = []
  if (prepared.nodeBotId) {
    try {
      const { removeNodeBotRoutines } = await import('../bots/bot-node-routines')
      const removed = await removeNodeBotRoutines(prepared.nodeBotId, found.map((a) => a.id))
      deleted.push(...removed.deleted.map((a) => ({ id: a.id, name: a.name })))
      failed.push(...removed.failed)
      // Gone from the node since the confirmation was asked for.
      notFound.push(...removed.missing)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      log.warn('[automation_delete] node routines of %s: %s', prepared.nodeBotId, message)
      return toolResult({ status: 'error', message }, true)
    }
  } else {
    for (const a of found) {
      try {
        const ok = deleteAutomation(a.id)
        if (ok) deleted.push({ id: a.id, name: a.name })
        else failed.push({ id: a.id, name: a.name, error: 'not found at delete time' })
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err)
        log.warn('[automation_delete] failed id=%s: %s', a.id, error)
        failed.push({ id: a.id, name: a.name, error })
      }
    }
    if (deleted.length > 0) {
      notifyAutomationsListChanged(projectPath)
    }
  }

  const status =
    failed.length === 0
      ? 'ok'
      : deleted.length === 0
        ? 'error'
        : 'partial'

  return toolResult(
    {
      status,
      deleted,
      ...(failed.length > 0 ? { failed } : {}),
      ...(notFound.length > 0 ? { notFound } : {}),
      ...(wrongProject.length > 0 ? { wrongProject } : {}),
    },
    status === 'error',
  )
}
