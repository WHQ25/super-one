import type { RequestPermissionRequest } from '@agentclientprotocol/sdk'
import { isMainThreadOnlySuperoneTool } from '@superone/shared/superone-host-owned-tools'
import { claudeMcpToolRuleName, parseMcpToolName } from '@superone/shared/tool-ui'
import { isBuiltInSuperoneTool, isToolPreapproved } from '../mcp/superone-mcp-server'
import { isTerminalTabsTool } from '../mcp/terminal-tabs-harness-gate'
import { isAutomationTool } from '../mcp/automation-harness-gate'
import {
  extractAntigravityToolNameFromTitle,
  isAntigravityUserInputRequest,
  normalizeAntigravityRawInput,
} from '@superone/acp/antigravity-protocol'
import { normalizeAcpTool } from '@superone/acp/tool-normalization'

export function toClaudeMcpToolName(raw: string): string | null {
  const name = raw.trim()
  if (!name) return null
  if (name.startsWith('mcp__')) return name
  const parsed = parseMcpToolName(name)
  if (parsed) return claudeMcpToolRuleName(parsed.serverName, parsed.mcpToolName)
  const stripped = extractAntigravityToolNameFromTitle(name)
  if (stripped) {
    const parsedStripped = parseMcpToolName(stripped)
    if (parsedStripped) {
      return claudeMcpToolRuleName(parsedStripped.serverName, parsedStripped.mcpToolName)
    }
  }
  if (name.includes('__')) return `mcp__${name}`
  return null
}

type AcpToolCall = RequestPermissionRequest['toolCall']

function collectCandidateClaudeNames(toolCall: AcpToolCall): string[] {
  const out: string[] = []
  const push = (raw: unknown) => {
    if (typeof raw !== 'string' || !raw.trim()) return
    const claude = toClaudeMcpToolName(raw)
    if (claude && !out.includes(claude)) out.push(claude)
  }

  const normalizedAntigravity = normalizeAntigravityRawInput(
    toolCall.rawInput,
    toolCall.rawOutput,
    typeof toolCall.title === 'string' ? toolCall.title : undefined,
    (toolCall as { _meta?: unknown })._meta,
    toolCall.kind,
  )
  const normalized = normalizeAcpTool({
    ...toolCall,
    rawInput: normalizedAntigravity.rawInput,
    ...(normalizedAntigravity.normalizedTitle !== undefined
      ? { title: normalizedAntigravity.normalizedTitle }
      : {}),
    ...(normalizedAntigravity.normalizedMeta !== undefined
      ? { _meta: normalizedAntigravity.normalizedMeta }
      : {}),
  })
  if (normalized?.toolName) push(normalized.toolName)

  const rawInput = toolCall.rawInput
  if (rawInput && typeof rawInput === 'object' && !Array.isArray(rawInput)) {
    const r = rawInput as Record<string, unknown>
    push(r.tool_name)
    push(r.toolName)
    push(r.name)
  }

  if (typeof toolCall.title === 'string') push(toolCall.title)
  if (normalizedAntigravity.normalizedTitle) push(normalizedAntigravity.normalizedTitle)

  const meta =
    normalizedAntigravity.normalizedMeta ??
    (toolCall as { _meta?: Record<string, unknown> | null })._meta
  if (meta && typeof meta === 'object') {
    const mcp = meta.mcp
    if (mcp && typeof mcp === 'object' && !Array.isArray(mcp)) {
      const m = mcp as { server?: unknown; tool?: unknown }
      if (typeof m.server === 'string' && typeof m.tool === 'string' && m.server.trim() && m.tool.trim()) {
        push(claudeMcpToolRuleName(m.server.trim(), m.tool.trim()))
      }
    }
    const xai = meta['x.ai/tool']
    if (xai && typeof xai !== 'string' && typeof xai === 'object' && !Array.isArray(xai)) {
      push((xai as { name?: unknown }).name)
    }
  }

  return out
}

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

function hasSubagentToolMeta(toolCall: AcpToolCall): boolean {
  const meta = (toolCall as { _meta?: Record<string, unknown> | null })._meta
  if (meta && typeof meta === 'object') {
    if (typeof meta.subagent_id === 'string' && meta.subagent_id.trim()) return true
    const xai = meta['x.ai/tool']
    if (xai && typeof xai === 'object' && !Array.isArray(xai)) {
      const rec = xai as Record<string, unknown>
      if (typeof rec.subagent_id === 'string' && rec.subagent_id.trim()) return true
      if (typeof rec.agent_id === 'string' && rec.agent_id.trim() && rec.agent_id !== 'main') return true
    }
  }
  return false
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

/**
 * The main-thread-only SuperOne tool a tool call on the parent ACP session
 * stream invokes, or null. A call carrying subagent metadata is not the parent's.
 */
export function parentMainThreadToolName(toolCall: AcpToolCall): string | null {
  if (hasSubagentToolMeta(toolCall)) return null
  return collectCandidateClaudeNames(toolCall).find((name) => isMainThreadOnlySuperoneTool(name)) ?? null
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

/**
 * Stamped on initialize + session/new so Grok's `origin_client.product` is
 * `superone`. Mid-session `x.ai/yolo_mode_changed` filters by that product
 * when `clientIdentifier` is present — omitting the stamp made every live
 * permission switch a no-op (auto → always-approve was the visible case).
 */
export const GROK_ACP_CLIENT_IDENTIFIER = 'superone'

/**
 * session/new + session/load `_meta` keys Grok understands for permission + effort.
 *
 * Omitted `autoMode` / `yoloMode` fall through to `~/.grok/config.toml`. Ask must
 * send both booleans or a config `permission_mode=auto` creates an Auto session.
 */
export function grokSessionPermissionMeta(
  mode: string | undefined | null,
  opts?: { reasoningEffort?: string | null },
): Record<string, unknown> {
  const meta: Record<string, unknown> = {
    clientIdentifier: GROK_ACP_CLIENT_IDENTIFIER,
    yoloMode: mode === 'bypassPermissions',
    autoMode: mode === 'auto',
  }
  const effort = opts?.reasoningEffort?.trim()
  if (effort) meta.reasoningEffort = effort
  return meta
}

/** Params for Grok mid-session `x.ai/yolo_mode_changed` notification. */
export function grokYoloModeNotificationParams(
  mode: string | undefined | null,
): Record<string, unknown> {
  const bypass = mode === 'bypassPermissions'
  const auto = mode === 'auto'
  return {
    yolo_mode: bypass,
    auto_mode: auto,
    permission_mode: bypass ? 'always-approve' : auto ? 'auto' : 'ask',
    // Do not send clientIdentifier here. Grok applies the notification only
    // to sessions whose origin_client.product equals that id; a missing
    // origin (older session/new, session/load reconnect) silently drops the
    // update. SuperOne owns a 1:1 stdio process, so every resident session
    // is the right target.
  }
}


