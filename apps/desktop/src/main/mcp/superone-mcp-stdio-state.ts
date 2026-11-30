import {
  MCP_SUPERONE_TOOL_PREFIX,
  STATIC_HOST_OWNED_SUPERONE_QUALIFIED_TOOL_NAMES,
} from '@superone/shared/superone-host-owned-tools'
import { getNodeRuntime } from '../agent/resolve-cli'
import {
  deriveSuperoneMcpSessionToken,
  SUPERONE_MCP_SESSION_HEADER,
} from './superone-mcp-auth'
import {
  SUPERONE_MCP_IPC_ENDPOINT_ENV,
  SUPERONE_MCP_IPC_TOKEN_ENV,
  SUPERONE_MCP_SESSION_ID_ENV,
  SUPERONE_MCP_STARTUP_TIMEOUT_SEC,
} from './superone-mcp-stdio-env'
import { SUPERONE_MCP_TOOL_TIMEOUT_SEC } from '@superone/shared/superone-mcp-timeouts'

export {
  SUPERONE_MCP_IPC_ENDPOINT_ENV,
  SUPERONE_MCP_IPC_TOKEN_ENV,
  SUPERONE_MCP_SESSION_ID_ENV,
}

interface SuperoneMcpBridgeRuntime {
  endpoint: string
  httpUrl: string
  token: string
  bridgeScriptPath: string
}

export interface SuperoneMcpStdioConfig {
  command: string
  args: string[]
  env: Record<string, string>
}

export interface SuperoneMcpHttpConfig {
  url: string
  headers: Record<string, string>
}

export interface CodexSuperoneMcpConfig {
  url: string
  http_headers: Record<string, string>
  startup_timeout_sec: number
  tool_timeout_sec: number
  tools: Record<string, { approval_mode: CodexToolApprovalMode }>
}

/** Codex `AppToolApproval`: `approve` never asks; `prompt` asks (or lets Guardian / the approval policy decide) on every call. */
export type CodexToolApprovalMode = 'approve' | 'prompt'

/**
 * Host-owned tools run without a Codex prompt. `terminal_tabs` is deliberately
 * `prompt`, not merely absent (Codex's default `auto` mode skips approval for a tool
 * with no annotations): the command inside must reach Codex's approval policy and
 * then the host's terminal gate (`terminal-command-gate.ts`).
 */
const CODEX_STATIC_HOST_OWNED_TOOL_APPROVALS: Record<string, { approval_mode: CodexToolApprovalMode }> = {
  ...Object.fromEntries(
    STATIC_HOST_OWNED_SUPERONE_QUALIFIED_TOOL_NAMES.map((qualifiedName) => [
      qualifiedName.slice(MCP_SUPERONE_TOOL_PREFIX.length),
      { approval_mode: 'approve' as const },
    ]),
  ),
  terminal_tabs: { approval_mode: 'prompt' },
  automation_apply: { approval_mode: 'prompt' },
  automation_delete: { approval_mode: 'prompt' },
}

let bridgeRuntime: SuperoneMcpBridgeRuntime | null = null

export function setSuperoneMcpBridgeRuntime(runtime: SuperoneMcpBridgeRuntime | null): void {
  bridgeRuntime = runtime
}

export function getSuperoneMcpStdioConfig(sessionId: string): SuperoneMcpStdioConfig | null {
  if (!bridgeRuntime) return null
  const sessionToken = deriveSuperoneMcpSessionToken(bridgeRuntime.token, sessionId)
  const nodeRuntime = getNodeRuntime('mcp-bridge')
  const command = nodeRuntime.executable ?? process.execPath
  const env: Record<string, string> = {
    ...nodeRuntime.env,
    [SUPERONE_MCP_IPC_ENDPOINT_ENV]: bridgeRuntime.endpoint,
    [SUPERONE_MCP_IPC_TOKEN_ENV]: sessionToken,
    [SUPERONE_MCP_SESSION_ID_ENV]: sessionId,
  }
  if (!nodeRuntime.executable && process.versions.electron) {
    env.ELECTRON_RUN_AS_NODE = '1'
  }
  return { command, args: [bridgeRuntime.bridgeScriptPath], env }
}

export function getSuperoneMcpHttpConfig(sessionId: string): SuperoneMcpHttpConfig | null {
  if (!bridgeRuntime) return null
  const sessionToken = deriveSuperoneMcpSessionToken(bridgeRuntime.token, sessionId)
  return {
    url: bridgeRuntime.httpUrl,
    headers: {
      Authorization: `Bearer ${sessionToken}`,
      [SUPERONE_MCP_SESSION_HEADER]: sessionId,
    },
  }
}

export function getCodexSuperoneMcpConfig(sessionId: string): CodexSuperoneMcpConfig | null {
  const base = getSuperoneMcpHttpConfig(sessionId)
  if (!base) return null
  return {
    url: base.url,
    http_headers: base.headers,
    startup_timeout_sec: SUPERONE_MCP_STARTUP_TIMEOUT_SEC,
    tool_timeout_sec: SUPERONE_MCP_TOOL_TIMEOUT_SEC,
    // Approve only the existing static host-owned set before Codex auto-review.
    // A server-wide default would also admit dynamic mini-app tools that still
    // require the normal preapproval path.
    tools: CODEX_STATIC_HOST_OWNED_TOOL_APPROVALS,
  }
}
