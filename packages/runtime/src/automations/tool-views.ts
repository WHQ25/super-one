import type {
  AgentRunConfig,
  AutomationConfirmAgentView,
  AutomationConfirmChange,
  AutomationConfirmItem,
  AutomationConfirmPayload,
  AutomationRunStatus,
  AutomationRunTarget,
  AutomationSchedule,
  ClaudeRunConfig,
  CodexRunConfig,
  CreateAutomationRequest,
  UpdateAutomationRequest,
} from '@superone/shared/agent-types'

export const AUTOMATION_PROMPT_PREVIEW = 80
export const SCHEDULE_SUMMARY_MAX = 200

export function promptPreview(prompt: string): string {
  const oneLine = prompt.replace(/\s+/g, ' ').trim()
  if (oneLine.length <= AUTOMATION_PROMPT_PREVIEW) return oneLine
  return `${oneLine.slice(0, AUTOMATION_PROMPT_PREVIEW)}…`
}

export function formatScheduleSummary(schedule: AutomationSchedule): string {
  const agentSummary = typeof schedule.summary === 'string' ? schedule.summary.trim() : ''
  if (agentSummary) {
    return agentSummary.length > SCHEDULE_SUMMARY_MAX
      ? `${agentSummary.slice(0, SCHEDULE_SUMMARY_MAX)}…`
      : agentSummary
  }
  if (schedule.type === 'manual') {
    return 'Manual / Event triggered'
  }
  if (schedule.type === 'one-time') {
    if (schedule.runAts?.length) {
      const formatted = schedule.runAts.map((r) => (r.length >= 16 ? r.slice(0, 16).replace('T', ' ') : r))
      return `once @ ${formatted.join(', ')}`
    }
    if (schedule.runAt) {
      const d = schedule.runAt.length >= 16 ? schedule.runAt.slice(0, 16).replace('T', ' ') : schedule.runAt
      return `once @ ${d}`
    }
    return 'once'
  }
  if (schedule.preset && schedule.preset !== 'custom') {
    const time = schedule.timesOfDay?.length
      ? ` ${schedule.timesOfDay.join(',')}`
      : schedule.timeOfDay
        ? ` ${schedule.timeOfDay}`
        : ''
    if (schedule.preset === 'hourly') {
      if (schedule.minutesOfHour?.length) {
        return `hourly ${schedule.minutesOfHour.map((m) => `:${String(m).padStart(2, '0')}`).join(',')}`
      }
      const min = typeof schedule.minuteOfHour === 'number' ? ` :${String(schedule.minuteOfHour).padStart(2, '0')}` : ''
      return `hourly${min}`
    }
    if (schedule.preset === 'weekly' && schedule.weeklySchedules?.length) {
      return `weekly ${schedule.weeklySchedules.map((e) => `d${e.day}=${e.times.join(',')}`).join(' ')}`
    }
    if (schedule.preset === 'weekly' && schedule.dayOfWeek?.length) {
      return `weekly d=${schedule.dayOfWeek.join(',')}${time}`
    }
    if (schedule.preset === 'monthly' && schedule.monthlySchedules?.length) {
      return `monthly ${schedule.monthlySchedules.map((e) => `d${e.day}=${e.times.join(',')}`).join(' ')}`
    }
    if (schedule.preset === 'monthly' && schedule.dayOfMonth?.length) {
      return `monthly d=${schedule.dayOfMonth.join(',')}${time}`
    }
    return `${schedule.preset}${time}`
  }
  if (schedule.cron) return `cron ${schedule.cron}`
  return 'recurring'
}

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

export interface AutomationConfirmOwnerView {
  botId: string
  name: string
  emoji?: string
  runTarget: AutomationRunTarget
}

export interface AutomationLike {
  id: string
  name: string
  prompt: string
  agentConfig: AgentRunConfig
  schedule: AutomationSchedule
  enabled: boolean
  lastRunAt?: string
  lastRunStatus?: AutomationRunStatus
  lastRunSessionId?: string
  nextRunAt?: string
  createdAt: string
  updatedAt: string
  botId?: string
  runTarget?: AutomationRunTarget
}

export function automationListRow(a: AutomationLike) {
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

export function automationDetailPayload(a: AutomationLike) {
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

function toConfirmItem(partial: {
  id?: string
  name: string
  schedule: AutomationSchedule
  agentConfig: AgentRunConfig
  enabled?: boolean
  prompt?: string
  omitPromptBody?: boolean
  owner?: AutomationConfirmOwnerView | null
}): AutomationConfirmItem {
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

export function buildCreateConfirmPayload(
  data: CreateAutomationRequest,
  enabled: boolean,
  owner?: AutomationConfirmOwnerView | null,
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

export function buildUpdateConfirmPayload(
  existing: AutomationLike,
  patch: UpdateAutomationRequest,
  nextAgentConfig?: AgentRunConfig,
  owner?: AutomationConfirmOwnerView | null,
): AutomationConfirmPayload {
  const changes: AutomationConfirmChange[] = []
  if (patch.name !== undefined) {
    changes.push({ field: 'name', from: existing.name, to: patch.name })
  }
  if (patch.enabled !== undefined) {
    changes.push({
      field: 'enabled',
      from: existing.enabled ? 'on' : 'off',
      to: patch.enabled ? 'on' : 'off',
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

export function buildDeleteConfirmPayload(
  items: AutomationLike[],
  owner?: AutomationConfirmOwnerView | null,
): AutomationConfirmPayload {
  return {
    operation: 'delete',
    items: items.map((a) =>
      toConfirmItem({
        ...(owner ? { owner: { ...owner, runTarget: a.runTarget ?? 'isolated' } } : {}),
        id: a.id,
        name: a.name,
        schedule: a.schedule,
        agentConfig: a.agentConfig,
        enabled: a.enabled,
        omitPromptBody: true,
      }),
    ),
  }
}

export function automationConfirmSubtitle(payload: AutomationConfirmPayload): string | undefined {
  const subtitle = payload.items
    .map((i) => i.name)
    .filter(Boolean)
    .slice(0, 8)
    .join(', ')
  if (!subtitle) return undefined
  const more = payload.items.length > 8 ? ` +${payload.items.length - 8}` : ''
  return subtitle + more
}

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
