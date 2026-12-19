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
  AutomationConfirmPayload,
  AutomationRunTarget,
  AutomationSchedule,
  CreateAutomationRequest,
  UpdateAutomationRequest,
} from '@superone/shared/agent-types'
import type { NodeAutomation } from '@superone/shared/environment/automation-rpc'
import {
  AUTOMATION_DELETE_MAX,
  AUTOMATION_LIST_DEFAULT_LIMIT,
  AUTOMATION_LIST_MAX_LIMIT,
  AUTOMATION_PROMPT_PREVIEW,
  BOT_ROUTINE_MIN_INTERVAL_MINUTES,
  DEFAULT_CLAUDE_CONFIG,
  agentViewToConfig,
  automationConfirmSubtitle,
  automationDetailPayload,
  automationListRow,
  buildCreateConfirmPayload,
  buildDeleteConfirmPayload,
  buildUpdateConfirmPayload,
  clampLimit,
  formatAgentSummary,
  formatScheduleSummary,
  mergeAgentConfig,
  parseAutomationAgentConfig,
  parseAutomationSchedule,
  routineFloorError,
  sameAgentTarget,
  sessionDefaultAgentConfigFromValues,
  summarizeAutomationConfirm,
  toAgentView,
  withAgentDefaults,
} from '@superone/runtime/automations'
import {
  computeNextRunAt,
  createAutomation,
  deleteAutomation,
  getAutomation,
  listAutomationsForProject,
  updateAutomation,
} from '../db/db-automations'
import { notifyAutomationsListChanged } from '../automation-service'
import { getBotService } from '../bots/bot-service'
import log from '../logger'
import { HostConfirmRegistry } from '../session/host-confirm-registry'
import type { BuiltInSuperoneToolDeps, SessionTitleSetter } from './superone-mcp-builtins'

export {
  AUTOMATION_DELETE_MAX,
  AUTOMATION_LIST_DEFAULT_LIMIT,
  AUTOMATION_LIST_MAX_LIMIT,
  AUTOMATION_PROMPT_PREVIEW,
  BOT_ROUTINE_MIN_INTERVAL_MINUTES,
  agentViewToConfig,
  formatAgentSummary,
  formatScheduleSummary,
  mergeAgentConfig,
  summarizeAutomationConfirm,
  toAgentView,
}

export type AutomationToolDeps = Pick<BuiltInSuperoneToolDeps, 'sessionId' | 'sessionHost' | 'signal'>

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
  return {
    agentConfig: matched.agentConfig,
    enabled: matched.enabled,
  }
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
  const subtitle = automationConfirmSubtitle(opts.payload)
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
      ...(subtitle ? { subtitle } : {}),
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

function toolResult(value: unknown, isError = false) {
  return {
    content: [{ type: 'text' as const, text: typeof value === 'string' ? value : JSON.stringify(value) }],
    ...(isError ? { isError: true as const } : {}),
  }
}

function toonResult(value: unknown) {
  return toolResult(toonEncode(value))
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

const listRow = automationListRow
async function detailPayload(a: Automation) {
  let boundWebhooks: Array<{ id: string; name: string; enabled: boolean; keys: string[] }> = []
  try {
    const { listWebhooksForAutomation } = await import('../db/db-webhooks')
    boundWebhooks = listWebhooksForAutomation(a.id).map((wh) => ({
      id: wh.id,
      name: wh.name,
      enabled: wh.enabled,
      keys: wh.targets.filter((t) => t.automationId === a.id).map((t) => t.key),
    }))
  } catch {
    boundWebhooks = []
  }
  return {
    ...automationDetailPayload(a),
    ...(boundWebhooks.length > 0 ? { webhooks: boundWebhooks } : {}),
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
    return toolResult({ status: 'ok', automation: { ...(await detailPayload(found)), ...where } })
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

function parseSchedule(raw: unknown): AutomationSchedule | { error: string } {
  return parseAutomationSchedule(raw, computeNextRunAt)
}

function parseAgentConfig(raw: unknown): AgentRunConfig | { error: string } {
  return parseAutomationAgentConfig(raw)
}

function sessionDefaultAgentConfig(deps: AutomationToolDeps): AgentRunConfig | null {
  const session = deps.sessionHost?.getSession(deps.sessionId)
  if (!session) return null
  const snap = session.snapshot
  const rawHarness = session.harnessId ?? snap?.harnessId
  if (!rawHarness) return null
  const ui = session.getUiSettings?.()
  return sessionDefaultAgentConfigFromValues({
    harnessId: rawHarness,
    acpAgentId: snap?.acpAgentId,
    model: rawHarness === 'codex'
      ? (ui?.selectedCodexModel ?? ui?.selectedModel ?? snap?.selectedModel ?? session.getSelectedModel?.())
      : (ui?.selectedModel ?? snap?.selectedModel ?? session.getSelectedModel?.()),
    effort: rawHarness === 'codex'
      ? (ui?.selectedCodexReasoningEffort ?? ui?.selectedEffort ?? snap?.selectedEffort ?? session.getSelectedEffort?.())
      : (ui?.selectedEffort ?? snap?.selectedEffort ?? session.getSelectedEffort?.()),
    acpModeId: ui?.selectedAcpModeId,
    apiProviderId: ui?.apiProviderId ?? snap?.apiProviderId ?? session.getApiProviderId?.(false),
  })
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
    const sessionBase = sessionDefaultAgentConfig(deps)
    let agentConfig: AgentRunConfig = sessionBase ?? DEFAULT_CLAUDE_CONFIG
    if (args.agentConfig !== undefined) {
      const parsed = parseAgentConfig(args.agentConfig)
      if ('error' in parsed) {
        return { error: toolResult({ status: 'error', message: parsed.error }, true) }
      }
      agentConfig = sessionBase && sameAgentTarget(sessionBase, parsed)
        ? withAgentDefaults(mergeAgentConfig(sessionBase, parsed))
        : withAgentDefaults(parsed)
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
    const payload = buildCreateConfirmPayload(data, wantEnabled, owner)
    return {
      kind: 'create',
      data,
      routineProjectPath,
      wantEnabled,
      owner,
      payload,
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
      data.agentConfig = withAgentDefaults(mergeAgentConfig(data.agentConfig, override.agentConfig))
    }
    const finalEnabled = override?.enabled !== undefined ? override.enabled : wantEnabled

    if (owner?.onNode) {
      try {
        const [{ getBotRow }, { botNodeId }, { createNodeBotRoutine }] = await Promise.all([import('../db/db-bots'), import('../bots/bot-node'), import('../bots/bot-node-routines')])
        const bot = getBotRow(owner.botId)
        if (!bot) return toolResult({ status: 'error', message: `Bot not found: ${owner.botId}.` }, true)
        const created = await createNodeBotRoutine(bot.id, { ...data, runTarget: owner.runTarget }, { superoneHome: getBotService()!.superoneHome(), enabled: finalEnabled })
        return toolResult({ status: 'ok', action: 'create', automation: { ...(await detailPayload(fromNode(created))), environmentId: botNodeId(bot) } })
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
          automation: await detailPayload(disabled),
        })
      }
      notifyAutomationsListChanged(routineProjectPath)
      return toolResult({
        status: 'ok',
        action: 'create',
        automation: await detailPayload(created),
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
      mergeAgentConfig(patch.agentConfig ?? existing.agentConfig, override.agentConfig),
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
      return toolResult({ status: 'ok', action: 'update', automation: { ...(await detailPayload(fromNode(updated))), ...prepared.node } })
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
      automation: await detailPayload(updated),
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
