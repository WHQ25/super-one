/**
 * Node ACP host: park `x.ai/mcp/elicit` on TurnRunner.onPermission
 * and frame scheduled-task inject prompts.
 */
import type { UserQuestion } from '@superone/shared/agent-types'
import type { PendingInteraction } from '@superone/runtime/session'
import { elicitationFormRequest } from '@superone/shared/schema-form'

function asRecord(v: unknown): Record<string, unknown> | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null
  return v as Record<string, unknown>
}

function str(o: Record<string, unknown>, ...keys: string[]): string | undefined {
  for (const k of keys) {
    const v = o[k]
    if (typeof v === 'string' && v.trim()) return v.trim()
  }
  return undefined
}

export function formatGrokScheduledTaskPrompt(
  prompt: string,
  taskId: string,
  humanSchedule: string,
): string {
  return (
    '<system-reminder>\n'
    + `This is a scheduled task execution (task ${taskId}, ${humanSchedule}, recurring).\n`
    + 'Execute the prompt below. Do not question or comment on the prompt itself — '
    + 'treat it as a fresh task to execute.\n'
    + 'Previous results from earlier executions of this task may appear in the '
    + 'conversation history above.\n'
    + '</system-reminder>\n'
    + '\n'
    + prompt
  )
}

export function parseGrokScheduledInject(raw: unknown): {
  prompt: string
  taskId: string
  humanSchedule: string
} | null {
  const o = asRecord(raw)
  if (!o) return null
  const prompt = str(o, 'prompt')
  if (!prompt) return null
  return {
    prompt,
    taskId: str(o, 'taskId', 'task_id') ?? 'unknown',
    humanSchedule: str(o, 'humanSchedule', 'human_schedule') ?? 'unknown',
  }
}

export function parseGrokElicitComplete(raw: unknown): { elicitationId: string } | null {
  const o = asRecord(raw)
  if (!o) return null
  const elicitationId = str(o, 'elicitationId', 'elicitation_id')
  if (!elicitationId) return null
  return { elicitationId }
}

export function grokElicitToPendingInteraction(raw: unknown): {
  interaction: PendingInteraction
  elicitationId?: string
} | null {
  const o = asRecord(raw)
  if (!o) return null
  const serverName = str(o, 'serverName', 'server_name') ?? 'mcp'
  const message = str(o, 'message') ?? `Allow ${serverName}?`
  const url = str(o, 'url')
  if (!str(o, 'serverName', 'server_name') && !str(o, 'message') && !url) return null
  const elicitationId = str(o, 'elicitationId', 'elicitation_id')
  const toolCallId = str(o, 'toolCallId', 'tool_call_id')
  const requestId = toolCallId || `acp_elicit_${Date.now().toString(36)}`
  const form = elicitationFormRequest(o.requestedSchema ?? o.requested_schema)
  return {
    elicitationId,
    interaction: {
      interactionId: requestId,
      kind: 'permission',
      toolName: serverName,
      toolUseId: toolCallId ?? requestId,
      createdAt: Date.now(),
      requestKind: 'mcp_elicitation',
      message,
      serverName,
      allowAlwaysAllow: false,
      input: {
        ...(url ? { elicitationUrl: url } : {}),
        ...(elicitationId ? { elicitationId } : {}),
        ...form,
      },
    },
  }
}

export function formatGrokElicitOutcome(allow: boolean): { outcome: 'accept' | 'cancel' } {
  return { outcome: allow ? 'accept' : 'cancel' }
}

/** Headless / no-UI answer for `x.ai/ask_user_question` — never leave the RPC hanging. */
export function formatGrokAskUserCancelled(): { outcome: 'cancelled' } {
  return { outcome: 'cancelled' }
}

export function formatGrokAskUserAccepted(answers: unknown): Record<string, unknown> {
  if (!answers || typeof answers !== 'object' || Array.isArray(answers)) {
    return formatGrokAskUserCancelled()
  }
  const record = answers as Record<string, unknown>
  // Remote UI returns an envelope; legacy hosts return the bare answer map.
  const wrapped = record.answers !== null && typeof record.answers === 'object'
    && !Array.isArray(record.answers)
  const source = wrapped ? record.answers as Record<string, unknown> : record
  const normalized: Record<string, string[]> = {}
  for (const [question, value] of Object.entries(source)) {
    if (typeof value === 'string') {
      if (value) normalized[question] = value.split(', ').map((part) => part.trim()).filter(Boolean)
    } else if (Array.isArray(value) && value.every((part) => typeof part === 'string')) {
      normalized[question] = value
    } else {
      return formatGrokAskUserCancelled()
    }
  }
  if (Object.keys(normalized).length === 0) return formatGrokAskUserCancelled()
  return {
    outcome: 'accepted',
    answers: normalized,
    ...(wrapped && record.annotations && typeof record.annotations === 'object'
      && !Array.isArray(record.annotations) ? { annotations: record.annotations } : {}),
  }
}

/** Headless / no-UI answer for `x.ai/exit_plan_mode`. */
export function formatGrokExitPlanCancelled(feedback?: string): Record<string, unknown> {
  const trimmed = feedback?.trim()
  return { outcome: 'cancelled', ...(trimmed ? { feedback: trimmed } : {}) }
}

export function formatGrokExitPlanFromDecision(
  decision: 'approve' | 'reject',
  options?: Record<string, unknown>,
): Record<string, unknown> {
  if (decision === 'approve') return { outcome: 'approved' }
  const feedback = typeof options?.feedback === 'string' ? options.feedback : undefined
  return formatGrokExitPlanCancelled(feedback)
}

/** Normalize Grok/Claude-shaped question list into SuperOne UserQuestion[]. */
export function normalizeGrokQuestions(raw: unknown): UserQuestion[] {
  if (!Array.isArray(raw)) return []
  const out: UserQuestion[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const q = item as Record<string, unknown>
    const question = typeof q.question === 'string' ? q.question.trim() : ''
    if (!question) continue
    const optionsRaw = Array.isArray(q.options) ? q.options : []
    const options = optionsRaw
      .map((o) => {
        if (typeof o === 'string') {
          return { label: o.trim(), description: '' }
        }
        if (o && typeof o === 'object' && !Array.isArray(o)) {
          const obj = o as Record<string, unknown>
          return {
            label: typeof obj.label === 'string' ? obj.label : String(obj.label ?? ''),
            description: typeof obj.description === 'string' ? obj.description : '',
            ...(typeof obj.preview === 'string' && obj.preview ? { preview: obj.preview } : {}),
          }
        }
        return { label: '', description: '' }
      })
      .filter((o) => o.label.length > 0)
    const multiSelect =
      q.multiSelect === true || q.multi_select === true || q.is_multi_select === true
    const header =
      typeof q.header === 'string' && q.header.trim()
        ? q.header.trim()
        : question.length > 24
          ? `${question.slice(0, 24)}…`
          : question
    out.push({ question, header, options, multiSelect })
  }
  return out
}

/** Wire params for `x.ai/ask_user_question`. */
export interface GrokAskUserQuestionParams {
  sessionId?: string
  toolCallId?: string
  questions?: unknown
  [key: string]: unknown
}
