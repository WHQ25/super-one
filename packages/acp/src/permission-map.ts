import type { PermissionRequest } from '@superone/shared/agent-types'
import type {
  PermissionOption,
  PermissionOptionKind,
  RequestPermissionRequest,
  RequestPermissionResponse,
  ToolCallUpdate,
} from '@agentclientprotocol/sdk'
import { normalizeAcpTool } from './tool-normalization'

export interface PendingPermissionOptions {
  optionId: string
  kind: PermissionOptionKind
}

/** Host hooks for agent-specific permission payloads. */
export interface MapPermissionRequestOptions {
  /** Rewrite the tool call before normalization (desktop: Antigravity raw input). */
  prepareToolCall?: (toolCall: ToolCallUpdate) => ToolCallUpdate
  /** Advisory appended to the decision reason (desktop: Antigravity security warning). */
  securityWarning?: (options: PermissionOption[]) => string | undefined
}

/** Map ACP requestPermission params → SuperOne PermissionRequest (no Electron). */
export function mapPermissionRequest(
  params: RequestPermissionRequest,
  opts?: MapPermissionRequestOptions,
): {
  request: PermissionRequest
  options: PendingPermissionOptions[]
} {
  const options = params.options.map((o) => ({
    optionId: o.optionId,
    kind: o.kind,
  }))
  const toolCall = opts?.prepareToolCall?.(params.toolCall) ?? params.toolCall
  const normalized = normalizeAcpTool(toolCall)
  const raw = toolCall.rawInput
  const fallbackInput =
    raw && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {}
  const title = typeof params.toolCall.title === 'string' ? params.toolCall.title : undefined
  const warning = opts?.securityWarning?.(params.options)
  const baseReason = normalized?.toolSummary ?? title
  const decisionReason =
    warning && baseReason
      ? `${baseReason} — ${warning}`
      : warning ?? baseReason

  return {
    options,
    request: {
      requestId: params.toolCall.toolCallId,
      toolName: normalized?.toolName ?? (title?.trim() || 'tool'),
      toolUseId: params.toolCall.toolCallId,
      input: normalized?.input ?? fallbackInput,
      allowAlwaysAllow: options.some((o) => o.kind === 'allow_always'),
      decisionReason,
      blockedPath: normalized?.toolFilePath ?? params.toolCall.locations?.[0]?.path,
    },
  }
}

/** Grok Desktop/TUI MCP option id — carries server/tool scope meta on the agent. */
export const ALLOW_ALWAYS_MCP_OPTION_ID = 'allow-always-mcp'

export function mapPermissionDecision(
  options: PendingPermissionOptions[],
  allow: boolean,
  alwaysAllow?: boolean,
  decision?: 'cancel',
): RequestPermissionResponse {
  if (decision === 'cancel') {
    return { outcome: { outcome: 'cancelled' } }
  }
  if (allow && alwaysAllow) {
    // Prefer Grok's MCP-scoped always option so the agent grants tool/server
    // session allow-lists instead of only a one-shot allow.
    const mcpAlways = options.find((o) => o.optionId === ALLOW_ALWAYS_MCP_OPTION_ID)
    if (mcpAlways) {
      return { outcome: { outcome: 'selected', optionId: mcpAlways.optionId } }
    }
  }
  const preferredKind: PermissionOptionKind = allow
    ? alwaysAllow
      ? 'allow_always'
      : 'allow_once'
    : 'reject_once'
  const option =
    options.find((o) => o.kind === preferredKind) ??
    options.find((o) => (allow ? o.kind.startsWith('allow') : o.kind.startsWith('reject')))
  if (!option) {
    return { outcome: { outcome: 'cancelled' } }
  }
  return {
    outcome: {
      outcome: 'selected',
      optionId: option.optionId,
    },
  }
}
