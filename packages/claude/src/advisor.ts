/**
 * Claude's server-side advisor tool (`advisorModel`).
 *
 * The API runs the advisor inside the model's own response: the stream opens a
 * `server_tool_use` block named `advisor`, goes quiet while the advisor model
 * reads the whole conversation (minutes on a long session), then delivers an
 * `advisor_tool_result` block in the same assistant message. Its token usage
 * only arrives with that message's `message_delta`, as an `advisor_message`
 * entry of `usage.iterations`.
 *
 * The mappers rewrite those blocks as an ordinary `advisor` tool call and
 * result, so the chat shows the wait instead of a frozen turn, and re-emit the
 * call with what the card shows once it is known (`AdvisorCallInput`, elapsed
 * seconds).
 */
import type { ContentBlock } from '@superone/shared/agent-types'
import { ADVISOR_REDACTED_RESULT, ADVISOR_TOOL_NAME, type AdvisorCallInput } from '@superone/shared/claude-advisor'

export interface AdvisorRunUpdate {
  toolUseId: string
  parentToolUseId: string | null
  input?: AdvisorCallInput
  elapsedSeconds?: number
  /**
   * Opens the call as running when an assistant frame announces it first. A
   * subagent's frames reach the mapper without the stream event that does so.
   */
  status?: 'streaming'
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Claude SDK wire JSON, read field by field
export type Raw = Record<string, any>

function isRecord(value: unknown): value is Raw {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function isAdvisorUse(block: unknown): block is Raw {
  return isRecord(block) && block.type === 'server_tool_use' && block.name === ADVISOR_TOOL_NAME && typeof block.id === 'string'
}

function isAdvisorResult(block: unknown): block is Raw {
  return isRecord(block) && block.type === 'advisor_tool_result' && typeof block.tool_use_id === 'string'
}

/** The advisor result as a `tool_result` block; an error carries its code. */
function advisorResultAsToolResult(block: Raw): Raw {
  const content = isRecord(block.content) ? block.content : {}
  const isError = content.type === 'advisor_tool_result_error'
  const text = content.type === 'advisor_result' && typeof content.text === 'string'
    ? content.text
    : isError ? (typeof content.error_code === 'string' ? content.error_code : 'error') : ADVISOR_REDACTED_RESULT
  return { type: 'tool_result', tool_use_id: block.tool_use_id, content: text, ...(isError ? { is_error: true } : {}) }
}

function normalizeBlock(block: unknown): unknown {
  if (isAdvisorUse(block)) return { type: 'tool_use', id: block.id, name: ADVISOR_TOOL_NAME, input: {} }
  if (isAdvisorResult(block)) return advisorResultAsToolResult(block)
  return block
}

/**
 * Rewrites an SDK frame's advisor blocks as `tool_use` / `tool_result`, so the
 * mappers and the dead-stream / retraction ledgers handle them unchanged.
 * Returns the frame itself when it carries none.
 */
export function normalizeAdvisorFrame<T>(message: T): T {
  const raw = message as Raw
  if (raw?.type === 'stream_event') {
    const event = raw.event
    if (event?.type !== 'content_block_start' || !isAdvisorUse(event.content_block)) return message
    return { ...raw, event: { ...event, content_block: normalizeBlock(event.content_block) } } as T
  }
  if (raw?.type !== 'assistant') return message
  const content = raw.message?.content
  if (!Array.isArray(content) || !content.some((block) => isAdvisorUse(block) || isAdvisorResult(block))) return message
  return { ...raw, message: { ...raw.message, content: content.map(normalizeBlock) } } as T
}

/** The `tool_use` delta that carries an update onto the advisor call's block. */
export function advisorUpdateDelta(update: AdvisorRunUpdate): ContentBlock {
  return {
    type: 'tool_use',
    toolName: ADVISOR_TOOL_NAME,
    toolUseId: update.toolUseId,
    input: update.input ? JSON.stringify(update.input) : '',
    ...(update.elapsedSeconds != null ? { elapsedSeconds: update.elapsedSeconds } : {}),
    ...(update.status ? { status: update.status } : {}),
    parentToolUseId: update.parentToolUseId,
  }
}

function frameTime(raw: Raw): number {
  const parsed = typeof raw.timestamp === 'string' ? Date.parse(raw.timestamp) : NaN
  return Number.isFinite(parsed) ? parsed : Date.now()
}

/**
 * Follows advisor calls per `parent_tool_use_id` scope through one API message:
 * the elapsed time between the call and result frames, and the advisor's model
 * and tokens from `usage.iterations` (live on `message_delta`; transcript frames
 * carry it on the assistant frame), paired in order with the calls that did
 * not fail: a failed call has no advisor inference to report.
 */
export function createAdvisorTracker() {
  const callsByScope = new Map<string, string[]>()
  const startedAt = new Map<string, number>()
  const elapsed = new Map<string, number>()
  const inputs = new Map<string, AdvisorCallInput>()

  const update = (toolUseId: string, parentToolUseId: string | null): AdvisorRunUpdate => {
    const input = inputs.get(toolUseId)
    return {
      toolUseId,
      parentToolUseId,
      ...(input ? { input } : {}),
      ...(elapsed.has(toolUseId) ? { elapsedSeconds: elapsed.get(toolUseId) } : {}),
    }
  }

  const pairUsage = (scope: string, parentToolUseId: string | null, usage: unknown): AdvisorRunUpdate[] => {
    const iterations = isRecord(usage) && Array.isArray(usage.iterations) ? usage.iterations : []
    const advisorIterations = iterations.filter((entry: unknown) => isRecord(entry) && entry.type === 'advisor_message')
    const calls = callsByScope.get(scope) ?? []
    const updates: AdvisorRunUpdate[] = []
    advisorIterations.forEach((entry: Raw, index: number) => {
      const toolUseId = calls[index]
      if (!toolUseId) return
      const input: AdvisorCallInput = {
        ...(typeof entry.model === 'string' ? { model: entry.model } : {}),
        ...(typeof entry.input_tokens === 'number' ? { inputTokens: entry.input_tokens } : {}),
        ...(typeof entry.output_tokens === 'number' ? { outputTokens: entry.output_tokens } : {}),
      }
      if (JSON.stringify(inputs.get(toolUseId)) === JSON.stringify(input)) return
      inputs.set(toolUseId, input)
      updates.push(update(toolUseId, parentToolUseId))
    })
    return updates
  }

  return {
    /** Reads an SDK frame (before `normalizeAdvisorFrame`); returns the updates to re-emit. */
    observe(message: unknown): AdvisorRunUpdate[] {
      if (!isRecord(message)) return []
      const parentToolUseId: string | null = message.parent_tool_use_id ?? null
      const scope = parentToolUseId ?? ''
      if (message.type === 'stream_event') {
        const event = message.event
        if (event?.type === 'message_start') {
          // A new API message in this scope: the previous one's calls are settled.
          for (const toolUseId of callsByScope.get(scope) ?? []) {
            startedAt.delete(toolUseId)
            elapsed.delete(toolUseId)
            inputs.delete(toolUseId)
          }
          callsByScope.delete(scope)
        } else if (event?.type === 'message_delta') {
          return pairUsage(scope, parentToolUseId, event.usage)
        }
        return []
      }
      if (message.type !== 'assistant') return []
      const content = message.message?.content
      if (!Array.isArray(content)) return []
      const at = frameTime(message)
      const opened: string[] = []
      const answered = new Set<string>()
      const updates: AdvisorRunUpdate[] = []
      for (const block of content) {
        if (isAdvisorUse(block)) {
          const calls = callsByScope.get(scope) ?? []
          if (!calls.includes(block.id)) callsByScope.set(scope, [...calls, block.id])
          if (!startedAt.has(block.id)) {
            startedAt.set(block.id, at)
            opened.push(block.id)
          }
        } else if (isAdvisorResult(block)) {
          const toolUseId: string = block.tool_use_id
          answered.add(toolUseId)
          if (isRecord(block.content) && block.content.type === 'advisor_tool_result_error') {
            callsByScope.set(scope, (callsByScope.get(scope) ?? []).filter((id) => id !== toolUseId))
          }
          const start = startedAt.get(toolUseId)
          if (start == null || elapsed.has(toolUseId)) continue
          elapsed.set(toolUseId, Math.max(0, Math.round((at - start) / 1000)))
          updates.push(update(toolUseId, parentToolUseId))
        }
      }
      const running = opened
        .filter((toolUseId) => !answered.has(toolUseId))
        .map((toolUseId): AdvisorRunUpdate => ({ toolUseId, parentToolUseId, status: 'streaming' }))
      return [...running, ...updates, ...pairUsage(scope, parentToolUseId, message.message?.usage)]
    },
  }
}
