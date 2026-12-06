/**
 * Composer catalogs a phone reads before a session exists: `harness.options`,
 * `harness.systemInfo` and `harness.projectResources`. The paired desktop
 * serves the same contract for itself; a phone reaches a node through that
 * desktop's router, which forwards these methods unchanged.
 *
 * Catalog data comes from the node (`collectNodeHarnessResources`) and the
 * defaults from the node's own agent settings, so every id the phone sends
 * back is one this node's `session.create` accepts.
 */

import { hasAllScopes, OPERATION_SCOPES, type NodeAgentSettings, type RpcErrorCode } from '@superone/shared/environment'
import { isNodeHarnessId } from '@superone/shared/environment/harness-installation'
import type { AppSettings, HarnessId, HarnessResourcesMap, RemoteHarnessOption, SandboxMode } from '@superone/shared/agent-types'
import { acpAgentDisplayName, acpAgentIdForHarness } from '@superone/shared/harness/acp-brand'
import { orderSuggestionHarnesses } from '@superone/shared/suggestion-harness-order'
import { buildRemoteHarnessSystemInfo } from '@superone/runtime/harness/remote-system-info'
import { meshSessionVisible } from '@superone/runtime/server/mesh-visibility'
import { getSandboxCapability } from '@superone/runtime/sandbox'
import { discoverAllAgents, discoverClaudeSkillsAndCommands } from '@superone/runtime/fs'
import { deriveSessionCatalog } from '@superone/acp/config-map'
import { homedir } from 'node:os'
import {
  collectNodeHarnessResources,
  type HarnessResourcesRpcContext,
  type HarnessResourcesRpcResult,
} from './harness-resources-handlers'

export const HARNESS_CATALOG_RPC_METHODS: ReadonlySet<string> = new Set([
  'harness.options',
  'harness.systemInfo',
  'harness.projectResources',
])

export interface HarnessCatalogRpcContext extends HarnessResourcesRpcContext {
  agentSettings: () => NodeAgentSettings
}

class RpcFailure extends Error {
  constructor(readonly code: 'invalid_argument' | 'not_found' | 'failed_precondition', message: string, readonly details?: Record<string, unknown>) {
    super(message)
  }
}

function record(payload: unknown): Record<string, unknown> {
  return payload && typeof payload === 'object' && !Array.isArray(payload) ? payload as Record<string, unknown> : {}
}

function projectPathOf(ctx: HarnessCatalogRpcContext, p: Record<string, unknown>): string {
  const projectId = typeof p.projectId === 'string' ? p.projectId : ''
  if (!projectId) throw new RpcFailure('invalid_argument', 'projectId required')
  const project = ctx.projects.get(projectId)
  if (!project) throw new RpcFailure('not_found', 'project not found')
  return project.path
}

/** A harness this node can start a session on right now. */
function readyHarnessOf(ctx: HarnessCatalogRpcContext, p: Record<string, unknown>): HarnessId {
  const harnessId = typeof p.harnessId === 'string' ? p.harnessId : ''
  if (!isNodeHarnessId(harnessId)) throw new RpcFailure('invalid_argument', 'harnessId required')
  if (ctx.harnesses && !ctx.harnesses.readySessionHarnessIds().includes(harnessId)) {
    throw new RpcFailure('failed_precondition', `${harnessId} is not ready on this node`, { unsupported: true, harnessId })
  }
  return harnessId as HarnessId
}

/**
 * The node's Claude and Codex defaults in the shape the shared builder reads.
 * Slots the node does not store stay absent and read as "not configured".
 */
function nodeAgentPreference(settings: NodeAgentSettings): AppSettings['agentPreference'] {
  return {
    claude: {
      defaultModel: settings.claude.defaultModel,
      defaultEffort: settings.claude.defaultEffort,
      defaultPermissionMode: settings.claude.permissionMode,
      defaultSandboxMode: settings.claude.sandboxMode,
    },
    codex: {
      defaultModel: settings.codex.defaultModel,
      defaultReasoningEffort: settings.codex.defaultEffort,
      defaultPermissionPreset: settings.codex.permissionPreset,
      defaultFastMode: false,
    },
  } as unknown as AppSettings['agentPreference']
}

/** Ready harnesses in the product's suggestion order, as the desktop lists its own. */
function harnessOptions(ctx: HarnessCatalogRpcContext): { options: RemoteHarnessOption[] } {
  const ready = new Set<string>(ctx.harnesses?.readySessionHarnessIds() ?? [])
  const acpAgents = (['acp-grok', 'acp-antigravity'] as const)
    .filter((id) => ready.has(id))
    .map((id) => ({ id: acpAgentIdForHarness(id), name: acpAgentDisplayName(acpAgentIdForHarness(id)) }))
  const options = orderSuggestionHarnesses({
    ranks: [],
    acpAgents,
    includeClaude: ready.has('claude'),
    includeCodex: ready.has('codex'),
    includeOpenCode: ready.has('opencode'),
    includeCursor: ready.has('cursor'),
    includeDeepseek: ready.has('dsh'),
  })
  return {
    options: options
      .filter((option) => meshSessionVisible(ctx.client, option.provider))
      .map(({ key, provider, acpAgentId, label }) => ({ key, provider, acpAgentId, label })),
  }
}

async function systemInfo(ctx: HarnessCatalogRpcContext, p: Record<string, unknown>) {
  const projectPath = projectPathOf(ctx, p)
  const harnessId = readyHarnessOf(ctx, p)
  const force = p.force === true
  const settings = ctx.agentSettings()
  // Claude, Codex and OpenCode have a node catalog; ACP, Cursor and DeepSeek
  // pick their own default model on this node.
  const bundle = harnessId === 'claude' || harnessId === 'codex' || harnessId === 'opencode'
    ? await collectNodeHarnessResources(ctx, projectPath, { harnessId, force })
    : null
  const sandbox = getSandboxCapability()
  return buildRemoteHarnessSystemInfo(projectPath, harnessId, {
    settings: { agentPreference: nodeAgentPreference(settings) },
    deriveAcpSessionCatalog: deriveSessionCatalog,
    acpAgentId: typeof p.acpAgentId === 'string' ? p.acpAgentId : null,
    getCachedResources: (<H extends HarnessId>(id: H) => (
      id === 'claude' ? bundle?.claude ?? null : id === 'codex' ? bundle?.codex ?? null : null
    )) as <H extends HarnessId>(id: H) => HarnessResourcesMap[H] | null,
    fetchClaudeModels: async () => [],
    connectOpenCodeResources: async () => bundle?.opencode ?? { models: [], agents: [], commands: [] },
    activeProvider: () => null,
    defaultSandboxMode: () => (settings.claude.sandboxMode || sandbox.defaultMode) as SandboxMode,
    sandboxSupport: () => sandbox.supportLevel,
  })
}

function projectResources(ctx: HarnessCatalogRpcContext, p: Record<string, unknown>) {
  const projectPath = projectPathOf(ctx, p)
  const harnessId = readyHarnessOf(ctx, p)
  const base = { workspaceDirs: [] as string[], cwd: projectPath, homedir: ctx.homeDir ?? homedir() }
  if (harnessId !== 'claude') return { skills: [], agents: [], projectSlashCommands: [], ...base }
  const discovered = discoverClaudeSkillsAndCommands(projectPath, { homeDir: ctx.homeDir })
  const entry = (item: { name: string; description?: string; argumentHint?: string }) => ({
    name: item.name, description: item.description ?? '', argumentHint: item.argumentHint ?? '',
  })
  return {
    skills: discovered.skills.map(entry),
    agents: discoverAllAgents(projectPath, { homeDir: ctx.homeDir }).map((agent) => ({
      name: agent.name, description: agent.description ?? '', model: agent.model,
    })),
    projectSlashCommands: discovered.commands.filter((command) => command.scope === 'project').map(entry),
    ...base,
  }
}

/** Dispatch the phone composer catalogs. Returns null for other methods. */
export async function dispatchHarnessCatalogRpc(
  method: string,
  payload: unknown,
  ctx: HarnessCatalogRpcContext,
): Promise<HarnessResourcesRpcResult | null> {
  if (!HARNESS_CATALOG_RPC_METHODS.has(method)) return null
  if (!hasAllScopes(ctx.client.scopes, OPERATION_SCOPES.readSession)) {
    return { error: { code: 'forbidden', message: `missing scopes: ${OPERATION_SCOPES.readSession.join(', ')}` } }
  }
  const p = record(payload)
  try {
    if (method === 'harness.options') return { result: harnessOptions(ctx) }
    if (method === 'harness.systemInfo') return { result: await systemInfo(ctx, p) }
    return { result: projectResources(ctx, p) }
  } catch (err) {
    if (err instanceof RpcFailure) return { error: { code: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) } }
    const e = err as { code?: RpcErrorCode; message?: string }
    return { error: { code: e.code ?? 'internal', message: e.message || 'internal error' } }
  }
}
