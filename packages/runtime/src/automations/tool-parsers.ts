import type {
  AcpRunConfig,
  AgentRunConfig,
  AutomationSchedule,
  ClaudeRunConfig,
  CodexRunConfig,
  OpenCodeRunConfig,
} from '@superone/shared/agent-types'
import { acpAgentIdForHarness, isAcpProtocolHarness } from '@superone/shared/acp-brand'
import { parseWorktreeSelection } from '@superone/shared/session-location'
import { superoneBareToolName } from '@superone/shared/superone-host-owned-tools'
import { computeNextRunAt, minimumIntervalMinutes } from './schedule'
import { SCHEDULE_SUMMARY_MAX } from './tool-views'

export const AUTOMATION_TOOL_NAMES = ['automation_list', 'automation_apply', 'automation_delete'] as const
export type AutomationToolName = (typeof AUTOMATION_TOOL_NAMES)[number]

export const AUTOMATION_LIST_DEFAULT_LIMIT = 50
export const AUTOMATION_LIST_MAX_LIMIT = 100
export const AUTOMATION_DELETE_MAX = 20
export const BOT_ROUTINE_MIN_INTERVAL_MINUTES = 15

export function isAutomationToolName(name: string): name is AutomationToolName {
  return (AUTOMATION_TOOL_NAMES as readonly string[]).includes(name)
}

export function isAutomationMutatingToolName(name: string | undefined): boolean {
  if (!name) return false
  const bare = superoneBareToolName(name)
  if (bare === name) return false
  return bare === 'automation_apply' || bare === 'automation_delete'
}

export function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

export function clampLimit(raw: unknown, fallback: number, max: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback
  return Math.max(1, Math.min(max, Math.floor(raw)))
}

export function routineFloorError(schedule: AutomationSchedule): string | null {
  const interval = minimumIntervalMinutes(schedule)
  return interval !== null && interval < BOT_ROUTINE_MIN_INTERVAL_MINUTES
    ? `A bot's routine runs at most every ${BOT_ROUTINE_MIN_INTERVAL_MINUTES} minutes; this schedule runs every ${Math.round(interval)}.`
    : null
}

export function parseAutomationSchedule(
  raw: unknown,
  computeNext: (schedule: AutomationSchedule) => string | undefined = computeNextRunAt,
): AutomationSchedule | { error: string } {
  if (!isRecord(raw)) return { error: 'schedule must be an object.' }
  const type = raw.type
  if (type !== 'one-time' && type !== 'recurring' && type !== 'manual') {
    return { error: 'schedule.type must be "one-time", "recurring", or "manual".' }
  }
  const schedule: AutomationSchedule = { type }
  if (typeof raw.cron === 'string') schedule.cron = raw.cron.trim()
  if (Array.isArray(raw.crons)) {
    const crons = raw.crons.filter((c): c is string => typeof c === 'string' && c.trim().length > 0).map((c) => c.trim())
    if (crons.length !== raw.crons.length) {
      return { error: 'schedule.crons must be an array of non-empty cron strings.' }
    }
    if (crons.length > 0) schedule.crons = crons
  }
  if (typeof raw.runAt === 'string') schedule.runAt = raw.runAt.trim()
  if (Array.isArray(raw.runAts)) {
    const normalized: string[] = []
    for (const r of raw.runAts) {
      if (typeof r !== 'string' || !Number.isFinite(Date.parse(r.trim()))) {
        return { error: 'schedule.runAts must be valid ISO timestamp strings.' }
      }
      normalized.push(new Date(Date.parse(r.trim())).toISOString())
    }
    if (normalized.length > 0) schedule.runAts = normalized
  }
  if (
    raw.preset === 'hourly'
    || raw.preset === 'daily'
    || raw.preset === 'weekly'
    || raw.preset === 'monthly'
    || raw.preset === 'custom'
  ) {
    schedule.preset = raw.preset
  }
  if (typeof raw.timeOfDay === 'string') schedule.timeOfDay = raw.timeOfDay
  if (Array.isArray(raw.timesOfDay)) {
    if (!raw.timesOfDay.every((t) => typeof t === 'string' && /^\d{1,2}:\d{2}$/.test(t.trim()))) {
      return { error: 'schedule.timesOfDay must be HH:mm strings.' }
    }
    if (raw.timesOfDay.length > 0) schedule.timesOfDay = (raw.timesOfDay as string[]).map((t) => t.trim())
  }
  if (Array.isArray(raw.dayOfWeek)) {
    if (!raw.dayOfWeek.every((d) => typeof d === 'number' && Number.isInteger(d) && d >= 0 && d <= 6)) {
      return { error: 'schedule.dayOfWeek must be integers 0–6 (0=Sun … 6=Sat).' }
    }
    schedule.dayOfWeek = raw.dayOfWeek as number[]
  }
  if (Array.isArray(raw.weeklySchedules)) {
    const entries: NonNullable<AutomationSchedule['weeklySchedules']> = []
    for (const item of raw.weeklySchedules) {
      if (!isRecord(item) || typeof item.day !== 'number' || !Number.isInteger(item.day) || item.day < 0 || item.day > 6) {
        return { error: 'schedule.weeklySchedules[].day must be an integer 0–6.' }
      }
      if (!Array.isArray(item.times) || item.times.length === 0 || !item.times.every((t) => typeof t === 'string' && /^\d{1,2}:\d{2}$/.test(t.trim()))) {
        return { error: 'schedule.weeklySchedules[].times must be non-empty HH:mm strings.' }
      }
      entries.push({ day: item.day, times: (item.times as string[]).map((t) => t.trim()) })
    }
    if (entries.length > 0) schedule.weeklySchedules = entries
  }
  if (Array.isArray(raw.dayOfMonth)) {
    if (!raw.dayOfMonth.every((d) => typeof d === 'number' && Number.isInteger(d) && d >= 1 && d <= 31)) {
      return { error: 'schedule.dayOfMonth must be integers 1–31.' }
    }
    schedule.dayOfMonth = raw.dayOfMonth as number[]
  }
  if (Array.isArray(raw.monthlySchedules)) {
    const entries: NonNullable<AutomationSchedule['monthlySchedules']> = []
    for (const item of raw.monthlySchedules) {
      if (!isRecord(item) || typeof item.day !== 'number' || !Number.isInteger(item.day) || item.day < 1 || item.day > 31) {
        return { error: 'schedule.monthlySchedules[].day must be an integer 1–31.' }
      }
      if (!Array.isArray(item.times) || item.times.length === 0 || !item.times.every((t) => typeof t === 'string' && /^\d{1,2}:\d{2}$/.test(t.trim()))) {
        return { error: 'schedule.monthlySchedules[].times must be non-empty HH:mm strings.' }
      }
      entries.push({ day: item.day, times: (item.times as string[]).map((t) => t.trim()) })
    }
    if (entries.length > 0) schedule.monthlySchedules = entries
  }
  if (raw.minuteOfHour !== undefined) {
    if (typeof raw.minuteOfHour !== 'number' || !Number.isInteger(raw.minuteOfHour) || raw.minuteOfHour < 0 || raw.minuteOfHour > 59) {
      return { error: 'schedule.minuteOfHour must be an integer 0–59.' }
    }
    schedule.minuteOfHour = raw.minuteOfHour
  }
  if (Array.isArray(raw.minutesOfHour)) {
    if (!raw.minutesOfHour.every((m) => typeof m === 'number' && Number.isInteger(m) && m >= 0 && m <= 59)) {
      return { error: 'schedule.minutesOfHour must be integers 0–59.' }
    }
    if (raw.minutesOfHour.length > 0) schedule.minutesOfHour = raw.minutesOfHour as number[]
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
    if (!schedule.runAt && schedule.runAts?.length) {
      schedule.runAt = schedule.runAts[0]
    }
    if (!schedule.runAt) {
      return { error: 'one-time schedule requires runAt (ISO timestamp).' }
    }
    const ms = Date.parse(schedule.runAt)
    if (!Number.isFinite(ms)) {
      return {
        error: `Invalid runAt "${schedule.runAt}". Use an ISO timestamp, e.g. "2026-05-01T09:00:00.000Z".`,
      }
    }
    schedule.runAt = new Date(ms).toISOString()
  }
  if (type === 'recurring') {
    if (!schedule.cron && schedule.crons?.length) {
      schedule.cron = schedule.crons[0]
    }
    if (!schedule.cron) {
      return { error: 'recurring schedule requires cron (e.g. "0 9 * * *").' }
    }
    const next = computeNext(schedule)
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
const CODEX_PRESETS = new Set(['default', 'auto-review', 'full-access', 'read-only'])

export const DEFAULT_CLAUDE_CONFIG: ClaudeRunConfig = {
  type: 'claude',
  permissionMode: 'bypassPermissions',
  sandboxMode: 'off',
}

export const DEFAULT_CODEX_CONFIG: CodexRunConfig = {
  type: 'codex',
  permissionPreset: 'auto-review',
  permissionMode: 'auto',
}

export const DEFAULT_ACP_CONFIG: AcpRunConfig = {
  type: 'acp',
  permissionMode: 'bypassPermissions',
}

export const DEFAULT_OPENCODE_CONFIG: OpenCodeRunConfig = {
  type: 'opencode',
}

export function parseAutomationAgentConfig(raw: unknown): AgentRunConfig | { error: string } {
  if (!isRecord(raw)) return { error: 'agentConfig must be an object.' }
  const type = raw.type
  const worktree = parseWorktreeSelection(raw.worktree)
  if (raw.worktree !== undefined && !worktree) {
    return { error: 'agentConfig.worktree must be { kind: "local" }, { kind: "existing", path }, or { kind: "create", baseBranch, ... }.' }
  }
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
    if (worktree) cfg.worktree = worktree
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
    if (worktree) cfg.worktree = worktree
    return cfg
  }
  if (type === 'acp') {
    const cfg: AcpRunConfig = { type: 'acp' }
    if (typeof raw.acpAgentId === 'string') cfg.acpAgentId = raw.acpAgentId
    if (typeof raw.model === 'string') cfg.model = raw.model
    if (typeof raw.effort === 'string') cfg.effort = raw.effort
    if (typeof raw.permissionMode === 'string' && PERMISSION_MODES.has(raw.permissionMode)) {
      cfg.permissionMode = raw.permissionMode as ClaudeRunConfig['permissionMode']
    }
    if (raw.apiProviderId === null || typeof raw.apiProviderId === 'string') {
      cfg.apiProviderId = raw.apiProviderId as string | null
    }
    if (worktree) cfg.worktree = worktree
    return cfg
  }
  if (type === 'opencode') {
    const cfg: OpenCodeRunConfig = { type: 'opencode' }
    if (typeof raw.model === 'string') cfg.model = raw.model
    if (typeof raw.effort === 'string') cfg.effort = raw.effort
    if (typeof raw.permissionMode === 'string' && PERMISSION_MODES.has(raw.permissionMode)) {
      cfg.permissionMode = raw.permissionMode as ClaudeRunConfig['permissionMode']
    }
    if (raw.apiProviderId === null || typeof raw.apiProviderId === 'string') {
      cfg.apiProviderId = raw.apiProviderId as string | null
    }
    if (worktree) cfg.worktree = worktree
    return cfg
  }
  return { error: 'agentConfig.type must be "claude", "codex", "acp", or "opencode".' }
}

export function defaultConfigForType(type: AgentRunConfig['type']): AgentRunConfig {
  if (type === 'codex') return DEFAULT_CODEX_CONFIG
  if (type === 'acp') return DEFAULT_ACP_CONFIG
  if (type === 'opencode') return DEFAULT_OPENCODE_CONFIG
  return DEFAULT_CLAUDE_CONFIG
}

export function mergeAgentConfig(existing: AgentRunConfig, patch: AgentRunConfig): AgentRunConfig {
  const worktree = patch.worktree ?? existing.worktree
  if (patch.type !== existing.type) {
    return worktree ? { ...patch, worktree } : patch
  }
  if (patch.type === 'claude' && existing.type === 'claude') {
    return {
      type: 'claude',
      agentName: patch.agentName ?? existing.agentName,
      model: patch.model ?? existing.model,
      effort: patch.effort ?? existing.effort,
      permissionMode: patch.permissionMode ?? existing.permissionMode,
      sandboxMode: patch.sandboxMode ?? existing.sandboxMode,
      apiProviderId: patch.apiProviderId !== undefined ? patch.apiProviderId : existing.apiProviderId,
      ...(worktree ? { worktree } : {}),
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
      ...(worktree ? { worktree } : {}),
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
      ...(worktree ? { worktree } : {}),
    }
  }
  if (patch.type === 'opencode' && existing.type === 'opencode') {
    return {
      type: 'opencode',
      model: patch.model ?? existing.model,
      effort: patch.effort ?? existing.effort,
      permissionMode: patch.permissionMode ?? existing.permissionMode,
      apiProviderId: patch.apiProviderId !== undefined ? patch.apiProviderId : existing.apiProviderId,
      ...(worktree ? { worktree } : {}),
    }
  }
  return patch
}

export function withAgentDefaults(config: AgentRunConfig): AgentRunConfig {
  return mergeAgentConfig(defaultConfigForType(config.type), config)
}

export function sameAgentTarget(base: AgentRunConfig, patch: AgentRunConfig): boolean {
  if (base.type !== patch.type) return false
  if (base.type === 'acp' && patch.type === 'acp') {
    return !patch.acpAgentId || !base.acpAgentId || base.acpAgentId === patch.acpAgentId
  }
  return true
}

function pickNonEmptyString(...values: Array<string | null | undefined>): string | undefined {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return undefined
}

export interface SessionAgentDefaultsInput {
  harnessId?: string | null
  acpAgentId?: string | null
  model?: string | null
  effort?: string | null
  acpModeId?: string | null
  apiProviderId?: string | null
}

export function sessionDefaultAgentConfigFromValues(input: SessionAgentDefaultsInput): AgentRunConfig | null {
  const rawHarness = pickNonEmptyString(input.harnessId)
  if (!rawHarness) return null
  const model = pickNonEmptyString(input.model)
  const rawEffort = pickNonEmptyString(input.effort)
  const apiProviderId = pickNonEmptyString(input.apiProviderId)

  if (rawHarness === 'claude') {
    const effort = rawEffort && CLAUDE_EFFORTS.has(rawEffort)
      ? (rawEffort as ClaudeRunConfig['effort'])
      : undefined
    return {
      ...DEFAULT_CLAUDE_CONFIG,
      ...(model ? { model } : {}),
      ...(effort ? { effort } : {}),
      ...(apiProviderId ? { apiProviderId } : {}),
    }
  }
  if (rawHarness === 'codex') {
    const effort = rawEffort && CODEX_EFFORTS.has(rawEffort) ? rawEffort : undefined
    return {
      ...DEFAULT_CODEX_CONFIG,
      ...(model ? { model } : {}),
      ...(effort ? { effort, reasoningEffort: effort as CodexRunConfig['reasoningEffort'] } : {}),
      ...(apiProviderId ? { apiProviderId } : {}),
    }
  }
  if (isAcpProtocolHarness(rawHarness)) {
    const acpAgentId = pickNonEmptyString(input.acpAgentId) ?? acpAgentIdForHarness(rawHarness)
    const effort = pickNonEmptyString(rawEffort, input.acpModeId)
    return {
      ...DEFAULT_ACP_CONFIG,
      acpAgentId,
      ...(model ? { model } : {}),
      ...(effort ? { effort } : {}),
      ...(apiProviderId ? { apiProviderId } : {}),
    }
  }
  if (rawHarness === 'opencode') {
    return {
      ...DEFAULT_OPENCODE_CONFIG,
      ...(model ? { model } : {}),
      ...(rawEffort ? { effort: rawEffort } : {}),
      ...(apiProviderId ? { apiProviderId } : {}),
    }
  }
  return null
}
