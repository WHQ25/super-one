/**
 * Claude's server-side advisor tool as the chat sees it: the Claude mappers
 * (`packages/claude/src/advisor.ts`) present each advisor run as an `advisor`
 * tool call, and the advisor card reads what they put on it.
 */

export const ADVISOR_TOOL_NAME = 'advisor'

/**
 * Result summary of a redacted advisor result. The advice is encrypted for the
 * model alone, and an empty summary would read as no result at all.
 */
export const ADVISOR_REDACTED_RESULT = '[advisor result redacted]'

/** What an advisor call's `input` carries: the API's own input is always `{}`. */
export interface AdvisorCallInput {
  model?: string
  inputTokens?: number
  outputTokens?: number
}

export function parseAdvisorCallInput(input: string | undefined): AdvisorCallInput {
  if (!input) return {}
  try {
    const parsed = JSON.parse(input) as Record<string, unknown>
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    return {
      ...(typeof parsed.model === 'string' ? { model: parsed.model } : {}),
      ...(typeof parsed.inputTokens === 'number' ? { inputTokens: parsed.inputTokens } : {}),
      ...(typeof parsed.outputTokens === 'number' ? { outputTokens: parsed.outputTokens } : {}),
    }
  } catch {
    return {}
  }
}
