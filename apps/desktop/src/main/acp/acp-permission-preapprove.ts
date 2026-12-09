import type { RequestPermissionRequest } from '@agentclientprotocol/sdk'
import { isMainThreadOnlySuperoneTool } from '@superone/shared/superone-host-owned-tools'
import { isBuiltInSuperoneTool, isToolPreapproved } from '../mcp/superone-mcp-server'
import { isTerminalTabsTool } from '../mcp/terminal-tabs-harness-gate'
import { isAutomationTool } from '../mcp/automation-harness-gate'
import { isAntigravityUserInputRequest } from '@superone/acp/antigravity-protocol'
import { collectCandidateClaudeNames, hasSubagentToolMeta } from '@superone/acp/acp-permission-meta'

export type AcpPreapproveReason = 'builtin' | 'preapproved'

function collectToolInput(params: RequestPermissionRequest): Record<string, unknown> {
  const rawInput = params.toolCall.rawInput
  if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) return {}
  const r = rawInput as Record<string, unknown>
  const nested = r.tool_input ?? r.arguments
  if (nested && typeof nested === 'object' && !Array.isArray(nested)) {
    return nested as Record<string, unknown>
  }
  return r
}

/**
 * Whether SuperOne should auto-allow this ACP permission request without UI.
 * Only host built-ins and user-preapproved mini-app tools — never third-party MCP.
 * miniapp_call preapproval is args-aware (appId + tool from tool_input).
 */
function looksLikeAcpSubagentCall(
  params: RequestPermissionRequest,
  mainSessionId: string | null | undefined,
): boolean {
  if (mainSessionId && params.sessionId && params.sessionId !== mainSessionId) return true
  return hasSubagentToolMeta(params.toolCall)
}

export type AcpPermissionDecision =
  | { kind: 'deny'; toolName: string; reason: 'main_thread_only' }
  | { kind: 'auto-allow'; toolName: string; reason: AcpPreapproveReason; alwaysAllow: boolean }
  /** A `terminal_tabs` call: the host terminal gate answers, not the generic prompt. */
  | { kind: 'terminal-gate'; input: Record<string, unknown> }
  | { kind: 'automation-gate'; toolName: string; input: Record<string, unknown> }
  | { kind: 'prompt' }

/**
 * Full ACP permission decision for a tool call.
 * Main-thread-only SuperOne tools (MAIN_THREAD_ONLY_SUPERONE_TOOL_NAMES) are denied
 * when the caller is a Grok/ACP child session. They are auto-allowed from the
 * parent session with allow-once so Grok cannot persist a server/tool grant
 * that child sessions would inherit.
 */
export function decideAcpPermission(
  params: RequestPermissionRequest,
  mainSessionId?: string | null,
): AcpPermissionDecision {
  if (isAntigravityUserInputRequest(params)) {
    return { kind: 'prompt' }
  }
  const names = collectCandidateClaudeNames(params.toolCall)
  const mainThreadTool = names.find((name) => isMainThreadOnlySuperoneTool(name))
  if (mainThreadTool && looksLikeAcpSubagentCall(params, mainSessionId)) {
    return { kind: 'deny', toolName: mainThreadTool, reason: 'main_thread_only' }
  }
  const pre = shouldAutoAllowAcpPermission(params)
  if (!pre.allow) {
    if (names.some(isTerminalTabsTool)) {
      return { kind: 'terminal-gate', input: collectToolInput(params) }
    }
    const automationTool = names.find(isAutomationTool)
    if (automationTool) {
      return { kind: 'automation-gate', toolName: automationTool, input: collectToolInput(params) }
    }
    return { kind: 'prompt' }
  }
  return {
    kind: 'auto-allow',
    toolName: pre.toolName,
    reason: pre.reason,
    alwaysAllow: pre.reason === 'builtin' && !isMainThreadOnlySuperoneTool(pre.toolName),
  }
}

export function shouldAutoAllowAcpPermission(
  params: RequestPermissionRequest,
): { allow: true; reason: AcpPreapproveReason; toolName: string } | { allow: false } {
  if (isAntigravityUserInputRequest(params)) {
    return { allow: false }
  }
  const input = collectToolInput(params)
  for (const name of collectCandidateClaudeNames(params.toolCall)) {
    if (isBuiltInSuperoneTool(name)) {
      return { allow: true, reason: 'builtin', toolName: name }
    }
    if (isToolPreapproved(name, input)) {
      return { allow: true, reason: 'preapproved', toolName: name }
    }
  }
  return { allow: false }
}

