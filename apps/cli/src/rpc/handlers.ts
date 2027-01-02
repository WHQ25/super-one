import { OPERATION_SCOPES } from '@superone/shared/environment'
import { requireScopes } from '@superone/runtime/server/rpc-helpers'
import { availableMentionCapabilityIds } from '@superone/shared/mention-capabilities'
import { dirname as configDirname } from 'node:path'
import { SUGGESTED_TASK_RPC_METHODS, dispatchSuggestedTaskRpc } from './suggested-task-handlers'
import {
  dispatchRpc as dispatchNodeRpc,
  dispatchWebhookRpc,
  WEBHOOK_RPC_METHODS,
  type HostCapabilityFlags,
  type RpcContext as NodeRpcContext,
  type RpcResult,
} from '@superone/runtime/server'
import { loadNodeAgentSettings } from '@superone/runtime/settings'
import { onlineTargetMembers } from '@superone/runtime/mesh/online-meshes'
import { findMeshMembers } from '@superone/runtime/mesh/store'
import { buildEnvironmentMentionCandidates, type EnvironmentMentionSource } from '@superone/shared/environment-mention'
import type { AutomationService, AutomationStore } from '@superone/runtime/automations'
import type { NodeWebhookService, WebhookSecretStore, WebhookStore } from '@superone/runtime/webhooks'
import type { DraftControl } from '@superone/runtime/drafts'
import type { SessionProviderStore } from '@superone/runtime/session'
import type { NodeTerminalManager } from '../terminal/manager'
import { loopbackTunnelEnabled } from '../config'
import type { ProjectRegistry } from '../workspace/project-registry'
import type { WorkspaceFsService } from '@superone/runtime/workspace/fs-service'
import type { WorkspaceGitService } from '@superone/runtime/workspace/git-service'
import type { SessionRuntime } from '../session/session-runtime'
import type { HarnessManager } from '../session/harness-manager'
import type { ControlLeaseService } from '../session/control-lease'
import type { EventLog } from '../session/event-log'
import type { CollaborationService } from '../session/collaboration'
import type { WorkspaceWatchService } from '@superone/runtime/workspace/watch-service'
import type { WorkspaceTailWatchService } from '@superone/runtime/workspace/tail-watch-service'
import type { IdempotencyService } from '../auth/idempotency'
import type { ProviderStore } from '../provider/provider-store'
import type { ArtifactZoneService } from '@superone/runtime/workspace'
import { dispatchSessionArchiveRpc, SESSION_ARCHIVE_RPC_METHODS } from './session-archive-handlers'
import { dispatchResourceRpc, RESOURCE_RPC_METHODS, type ResourceHost } from '@superone/runtime/server/rpc-resources'
import { AUTOMATION_RPC_METHODS, dispatchAutomationRpc } from '@superone/runtime/server/rpc-automations'
import { CODEX_RPC_METHODS, dispatchCodexRpc } from './codex-handlers'
import { dispatchHarnessUsageRpc, HARNESS_USAGE_RPC_METHODS, nodeAntigravityLaunch } from './harness-usage-handlers'
import { dispatchUsageStatsRpc, USAGE_STATS_RPC_METHODS } from './usage-stats-handlers'
import { dispatchSessionProviderRpc, SESSION_PROVIDER_RPC_METHODS } from '@superone/runtime/server/rpc-session-providers'
import { dispatchHarnessResourcesRpc, HARNESS_RESOURCES_RPC_METHODS } from './harness-resources-handlers'
import { dispatchHarnessCatalogRpc, HARNESS_CATALOG_RPC_METHODS } from './harness-catalog-handlers'
import { createClaudeAccountMethods } from '@superone/runtime/server/rpc-claude-accounts'
import { listNodeClaudeAccounts, setNodeDefaultClaudeAccount } from '../session/claude-accounts'
import { dispatchVoiceRpc, VOICE_RPC_METHODS } from './voice-handlers'
import { BOT_TOOLS_RPC_METHODS, dispatchBotToolsRpc } from './bot-tools-handlers'
import { dispatchMentionSearchRpc, MENTION_SEARCH_RPC_METHODS } from './mention-search-handlers'
import { dispatchSessionAttachmentRpc, SESSION_ATTACHMENT_RPC_METHODS } from './session-attachment-handlers'
import type { NodeBotToolsReloader } from '../session/node-bot-tools'

const claudeAccounts = createClaudeAccountMethods(listNodeClaudeAccounts, setNodeDefaultClaudeAccount)

export type { RpcResult }
export { clearWatchBuffersForClient } from '@superone/runtime/server'

/**
 * The CLI node's RPC context: every shared port bound to the CLI's concrete
 * service, plus the stores only the CLI's own method families use.
 */
export interface RpcContext
  extends Omit<NodeRpcContext, 'capabilities' | 'extensions' | 'sessionProviders' | 'artifacts' | 'mcpApps'> {
  terminals: NodeTerminalManager
  projects: ProjectRegistry
  workspaceFs: WorkspaceFsService
  workspaceGit: WorkspaceGitService
  workspaceWatch: WorkspaceWatchService
  workspaceTailWatch: WorkspaceTailWatchService
  sessions: SessionRuntime
  harnesses: HarnessManager
  leases: ControlLeaseService
  events: EventLog
  collaboration: CollaborationService
  idempotency: IdempotencyService
  providers: ProviderStore
  /** Project-scoped automations store (CRUD). */
  automations: AutomationStore
  /**
   * Unsent composer drafts stored on this node (shared `draft.*`). Deliberately
   * absent from the node's mutating set: writes key off a client-minted draft
   * id, so they are idempotent by construction and the controller outbox can
   * retry a queued write freely without replay receipts.
   */
  drafts: DraftControl
  /**
   * Session sync zone under `<nodeHome>/sync` (`artifact.*`). Like drafts,
   * absent from the mutating set: `put` is idempotent by its offset contract.
   */
  artifacts: ArtifactZoneService
  /** Process-lifecycle scheduler + runNow executor. */
  automationService: AutomationService
  webhooks: WebhookStore
  webhookSecrets: WebhookSecretStore
  webhookService: NodeWebhookService
  /** Session-layer provider profiles (claude-base, custom multi-profile, …). */
  sessionProviders: SessionProviderStore
  botToolsReloader?: NodeBotToolsReloader
}

/** Capability flags the CLI node sets as policy; its methods follow from its ports and extensions. */
const CLI_CAPABILITY_FLAGS: HostCapabilityFlags = {
  // provider_resume is durable in SQLite; Claude/Codex reopen after node restart
  // and continue from claude-session:<id> / thread:<id> on the next turn.
  coldSessionResume: true,
  // Mid-turn reattach across process restart is not implemented for any harness
  // yet — streaming rows are reconciled to interrupted (see SessionRuntime).
  turnReattach: false,
  hostActionV1: true,
  passedOnGrantsV1: true,
  botRoomTools: true,
  botPause: true,
  botExplicitHome: true,
}

/** Every method only the CLI node serves (`dispatchCliRpc`). */
export const CLI_EXTENSION_METHODS: ReadonlySet<string> = new Set([
  'workspace.mentionCatalog',
  ...MENTION_SEARCH_RPC_METHODS,
  ...SESSION_ATTACHMENT_RPC_METHODS,
  ...SUGGESTED_TASK_RPC_METHODS,
  ...SESSION_ARCHIVE_RPC_METHODS,
  ...RESOURCE_RPC_METHODS,
  ...AUTOMATION_RPC_METHODS,
  ...WEBHOOK_RPC_METHODS,
  ...SESSION_PROVIDER_RPC_METHODS,
  ...HARNESS_RESOURCES_RPC_METHODS,
  ...HARNESS_CATALOG_RPC_METHODS,
  ...CODEX_RPC_METHODS,
  ...HARNESS_USAGE_RPC_METHODS,
  ...USAGE_STATS_RPC_METHODS,
  ...claudeAccounts.methods,
  ...VOICE_RPC_METHODS,
  ...BOT_TOOLS_RPC_METHODS,
])

/** Serve one node RPC with the shared families plus the CLI's own. */
export function dispatchRpc(method: string, payload: unknown, ctx: RpcContext): Promise<RpcResult> {
  return dispatchNodeRpc(method, payload, {
    ...ctx,
    mcpApps: ctx.sessions,
    capabilities: loopbackTunnelEnabled() ? { ...CLI_CAPABILITY_FLAGS, loopbackTunnelV1: true, loopbackH2ProxyV1: true } : CLI_CAPABILITY_FLAGS,
    subscriptionUsage: { antigravity: () => nodeAntigravityLaunch(ctx.harnesses) },
    extensions: (extMethod, extPayload) => dispatchCliRpc(extMethod, extPayload, ctx),
    extensionMethods: CLI_EXTENSION_METHODS,
  })
}

/** What the CLI adds to the shared resource families: its Codex app-server and live sessions. */
function cliResourceHost(ctx: RpcContext): ResourceHost {
  return {
    listCodexPlugins: async ({ projectId }) => {
      const { createCodexAdminService } = await import('../session/codex-admin-service')
      const svc = createCodexAdminService({
        harnesses: ctx.harnesses,
        providers: ctx.providers,
        resolveProjectPath: (id) => ctx.projects.get(id)?.path ?? null,
      })
      if (!svc.isBinaryReady()) throw Object.assign(new Error('Codex binary not ready'), { code: 'failed_precondition' })
      return svc.listPlugins(projectId)
    },
    // A live Claude process loads plugins once; a change on disk reaches it by reload.
    pluginsChanged: () => { void ctx.sessions.reloadPlugins() },
  }
}

/**
 * The other desktops and nodes of this node's mesh that grant it at least one
 * capability: a member that grants nothing is not reachable from a session
 * here. Members are reached on demand, so this node cannot tell their
 * connection state; the rows carry none.
 */
function meshMentionSources(ctx: RpcContext): EnvironmentMentionSource[] {
  if (ctx.hooks.experimentalMeshEnabled?.() !== true) return []
  const { nodeHome, publicKeyFingerprint } = ctx.identity
  const roster = new Map(findMeshMembers(nodeHome, () => true).map(({ member }) => [member.key, member]))
  return onlineTargetMembers(nodeHome, publicKeyFingerprint).flatMap((target): EnvironmentMentionSource[] => {
    const member = roster.get(target.key)
    if (!member || target.grantsCaller.length === 0 || (member.kind !== 'desktop' && member.kind !== 'node')) return []
    return [{
      kind: 'remote',
      environmentId: member.environmentId,
      label: member.name,
      installationProfile: member.kind === 'desktop' ? 'local-electron' : null,
    }]
  })
}

/** Method families only the CLI node serves; null hands the method to the shared families. */
export async function dispatchCliRpc(method: string, payload: unknown, ctx: RpcContext): Promise<RpcResult | null> {
  if (method === 'workspace.mentionCatalog') {
    const denied = requireScopes(ctx.client, OPERATION_SCOPES.readWorkspace)
    if (denied) return denied
    const projectId = (payload as { projectId?: string } | null)?.projectId
    if (!projectId || !ctx.projects.get(projectId)) return { error: { code: 'not_found', message: 'project not found' } }
    // A headless node has no native desktop app/browser catalog. Never borrow its controller's.
    // Its SuperOne tools run on the controller as Host Actions: widget always, the rest per controller settings.
    return { result: { capabilityIds: availableMentionCapabilityIds({}, process.platform), controllerCapabilityIds: ['computer', 'browser'], apps: [], environments: buildEnvironmentMentionCandidates({ environments: [
      { kind: 'local', environmentId: ctx.identity.environmentId, label: ctx.identity.label, state: 'connected' },
      ...meshMentionSources(ctx),
    ] }) } }
  }
  const mentions = dispatchMentionSearchRpc(method, payload, ctx)
  if (mentions) return mentions
  const attachment = dispatchSessionAttachmentRpc(method, payload, ctx)
  if (attachment) return attachment
  const voice = await dispatchVoiceRpc(method, payload, ctx)
  if (voice) return voice
  const suggestedTask = await dispatchSuggestedTaskRpc(method, payload, ctx)
  if (suggestedTask) return suggestedTask
  const archive = dispatchSessionArchiveRpc(method, payload, ctx)
  if (archive) return archive
  const resource = await dispatchResourceRpc(method, payload, { client: ctx.client, projects: ctx.projects, ...cliResourceHost(ctx) })
  if (resource) return resource

  const automation = dispatchAutomationRpc(method, payload, {
    client: ctx.client,
    projects: ctx.projects,
    automations: ctx.automations,
    automationService: ctx.automationService,
  })
  if (automation) {
    const result = await automation
    if (method === 'automation.delete' && 'result' in result) {
      const p = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>
      const automationId = String(p.automationId ?? p.id ?? '').trim()
      if (automationId) {
        try {
          ctx.webhooks.pruneAutomationFromTargets(automationId)
        } catch {
          return result
        }
      }
    }
    return result
  }

  const webhook = dispatchWebhookRpc(method, payload, {
    client: ctx.client,
    webhooks: ctx.webhooks,
    webhookSecrets: ctx.webhookSecrets,
    webhookService: ctx.webhookService,
  })
  if (webhook) return await webhook

  const sessionProviders = dispatchSessionProviderRpc(method, payload, {
    client: ctx.client,
    sessionProviders: ctx.sessionProviders,
  })
  if (sessionProviders) return sessionProviders

  if (HARNESS_RESOURCES_RPC_METHODS.has(method) || HARNESS_CATALOG_RPC_METHODS.has(method)) {
    const agentSettings = loadNodeAgentSettings(ctx.settingsConfigPath)
    const harnessCtx = {
      client: ctx.client,
      projects: ctx.projects,
      providers: ctx.providers,
      harnesses: ctx.harnesses,
      experimentalClaudeOpenAiChatEnabled: agentSettings.experimentalClaudeOpenAiChatEnabled,
      agentSettings: () => agentSettings,
    }
    const harnessResult = await dispatchHarnessResourcesRpc(method, payload, harnessCtx)
      ?? await dispatchHarnessCatalogRpc(method, payload, harnessCtx)
    if (harnessResult) return harnessResult
  }

  const usage = await dispatchHarnessUsageRpc(method, payload, {
    nodeHome: configDirname(ctx.settingsConfigPath),
    client: ctx.client,
    projects: ctx.projects,
    sessions: ctx.sessions,
    harnesses: ctx.harnesses,
    providers: ctx.providers,
    providerOptions: () => ({ experimentalClaudeOpenAiChatEnabled: loadNodeAgentSettings(ctx.settingsConfigPath).experimentalClaudeOpenAiChatEnabled }),
  })
  if (usage) return usage

  const usageStats = dispatchUsageStatsRpc(method, payload, ctx)
  if (usageStats) return usageStats

  const codex = await dispatchCodexRpc(method, payload, {
    nodeHome: configDirname(ctx.settingsConfigPath),
    client: ctx.client,
    projects: ctx.projects,
    harnesses: ctx.harnesses,
    providers: ctx.providers,
  })
  if (codex) return codex

  const accounts = await claudeAccounts.dispatch(method, payload, ctx)
  if (accounts) return accounts

  const botTools = await dispatchBotToolsRpc(method, payload, {
    client: ctx.client,
    botToolsReloader: ctx.botToolsReloader,
  })
  if (botTools) return botTools

  return null
}
