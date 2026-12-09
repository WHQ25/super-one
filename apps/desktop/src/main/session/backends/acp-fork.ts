/**
 * Cold Grok `x.ai/session/fork`: spawn grok, initialize, fork on disk, close.
 * Does not call session/new — that would mint a junk sibling the child never uses.
 */
import {
  client,
  methods,
  PROTOCOL_VERSION,
} from '@agentclientprotocol/sdk'
import { xaiExtWireMethod } from '@superone/acp/acp-xai-extensions'
import {
  XAI_SESSION_FORK,
  buildGrokForkParams,
  grokForkTargetPromptIndex,
  parseGrokForkResponse,
} from '@superone/acp/acp-xai-session-ops'
import { resolveAcpClientVersion } from '../../acp/acp-client-info'
import { GROK_ACP_CLIENT_IDENTIFIER } from '@superone/acp/acp-permission-meta'
import { resolveAcpLaunch } from '@superone/acp/agent-catalog'
import { resolveDesktopGrokLaunch } from '../../harness/grok-launch'
import { spawnAcpProcess } from '../../acp/acp-process'
import log from '../../logger'
import { isGrokAcpAgent } from '@superone/shared/acp-brand'
import { ensureShellPath } from '../../shell-path'
import type { ForkContext, ForkSource } from '../types'

export interface GrokForkRequest {
  sourceSessionId: string
  sourceCwd: string
  newCwd: string
  targetPromptIndex?: number
  sessionKind?: string
  sourceWorkspaceDir?: string
  agentId?: string
  command?: string
  args?: string[]
  env?: Record<string, string>
}

export type GrokForkConnector = (request: GrokForkRequest) => Promise<string>

/** Same initialize `_meta` as `createAcpRuntime` so fork children park ask/exit. */
export function grokForkInitializeParams(version: string): Record<string, unknown> {
  return {
    protocolVersion: PROTOCOL_VERSION,
    clientInfo: { name: 'superone', version },
    clientCapabilities: {
      fs: { readTextFile: false, writeTextFile: false },
      terminal: false,
    },
    _meta: {
      askUserQuestion: true,
      exitPlanMode: true,
      clientIdentifier: GROK_ACP_CLIENT_IDENTIFIER,
    },
  }
}

/** Same binary as chat and login. An explicit command wins; otherwise the harness resolver. */
export function resolveGrokForkLaunch(request: {
  command?: string
  args?: string[]
  env?: Record<string, string>
}): { command: string; args: string[] } {
  const explicit = request.command?.trim()
  if (explicit) {
    return { command: explicit, args: request.args?.length ? request.args : ['agent', 'stdio'] }
  }
  const resolved = resolveDesktopGrokLaunch({
    args: request.args,
    env: request.env,
  })
  if (!resolved) {
    throw new Error('Grok command not found. Check Settings → Harnesses → Grok.')
  }
  return { command: resolved.command, args: resolved.args }
}

async function spawnGrokFork(request: GrokForkRequest): Promise<string> {
  await ensureShellPath()
  const grok = resolveGrokForkLaunch(request)
  const launch = resolveAcpLaunch({
    agentId: request.agentId ?? 'grok-build',
    command: grok.command,
    args: grok.args,
    env: request.env,
    cwd: request.sourceCwd,
    defaultCwd: request.sourceCwd,
  })
  const processHandle = spawnAcpProcess(launch)
  try {
    const connection = client({ name: 'superone' }).connect(processHandle.stream)
    await connection.agent.request(
      methods.agent.initialize,
      grokForkInitializeParams(resolveAcpClientVersion()) as never,
    )
    const params = buildGrokForkParams({
      sourceSessionId: request.sourceSessionId,
      sourceCwd: request.sourceCwd,
      newCwd: request.newCwd,
      targetPromptIndex: request.targetPromptIndex,
      sessionKind: request.sessionKind,
      sourceWorkspaceDir: request.sourceWorkspaceDir,
    })
    const raw = await connection.agent.request(xaiExtWireMethod(XAI_SESSION_FORK), params)
    const { newSessionId } = parseGrokForkResponse(raw)
    try { connection.close() } catch { /* ignore */ }
    return newSessionId
  } finally {
    await processHandle.kill().catch(() => undefined)
  }
}

let grokForkConnector: GrokForkConnector = spawnGrokFork

export function setGrokForkConnector(connector: GrokForkConnector | null): void {
  grokForkConnector = connector ?? spawnGrokFork
}

function readAcpConfig(raw: unknown): {
  agentId?: string
  command?: string
  args?: string[]
  env?: Record<string, string>
} {
  if (!raw || typeof raw !== 'object') return {}
  return raw as { agentId?: string; command?: string; args?: string[]; env?: Record<string, string> }
}

export async function forkAcpTranscript(
  source: ForkSource,
  targetCwd: string,
  ctx: ForkContext,
): Promise<string> {
  const config = readAcpConfig(source.providerConfig)
  const agentId = (config.agentId ?? source.acpAgentId)?.trim()
  if (agentId && !isGrokAcpAgent(agentId)) {
    throw new Error(`ACP transcript fork is only supported for Grok, not ${agentId}`)
  }
  const sourceCwd = source.cwd?.trim() || source.projectPath
  const targetPromptIndex = ctx.forkFromMessageId
    ? grokForkTargetPromptIndex(ctx.messages, ctx.forkFromMessageId)
    : undefined
  const newSessionId = await grokForkConnector({
    sourceSessionId: source.providerSessionId,
    sourceCwd,
    newCwd: targetCwd,
    ...(targetPromptIndex != null ? { targetPromptIndex } : {}),
    sessionKind: 'fork',
    ...(targetCwd !== sourceCwd ? { sourceWorkspaceDir: sourceCwd } : {}),
    ...config,
  })
  log.info(
    '[acp-fork] x.ai/session/fork src=%s cwd=%s → %s target=%s index=%s',
    source.providerSessionId,
    sourceCwd,
    newSessionId,
    targetCwd,
    targetPromptIndex ?? '(full)',
  )
  return newSessionId
}
