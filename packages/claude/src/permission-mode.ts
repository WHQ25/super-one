import type { PermissionMode as ClaudePermissionMode, SDKControlSetPermissionModeResponse } from '@anthropic-ai/claude-agent-sdk'

/**
 * The mode in effect after `Query.setPermissionMode(sent)`. The CLI can settle
 * on another mode than the one asked for and then names it; an answer without
 * a mode leaves the request standing. `requested` is the host's own name for
 * `sent` (SuperOne `agent` is sent as `default`) and is kept when they agree.
 */
export function settledClaudePermissionMode<M extends string>(
  requested: M,
  sent: ClaudePermissionMode,
  answer: SDKControlSetPermissionModeResponse | undefined,
): M | ClaudePermissionMode {
  return answer?.mode && answer.mode !== sent ? answer.mode : requested
}
