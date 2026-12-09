/**
 * `harness.usage` on the node: the subscription meter of the credential a
 * session on this machine bills, from the node's own logins. The desktop
 * serves the same method for its projects; both shape it with
 * `readHarnessUsage`, so a phone reads one contract whichever host runs it.
 */

import { claudeAccountCredentialDir, type HarnessId } from '@superone/shared/agent-types'
import { isAntigravityAcpAgent, isGrokAcpAgent } from '@superone/shared/acp-brand'
import { homedir } from 'node:os'
import { OPERATION_SCOPES } from '@superone/shared/environment'
import { asRecord, mapThrown, requireScopes } from '@superone/runtime/server/rpc-helpers'
import type { RpcResult } from '@superone/runtime/server'
import { meshSessionVisible } from '@superone/runtime/server/mesh-visibility'
import { resolveAntigravityRuntime } from '@superone/runtime/harness'
import {
  ANTIGRAVITY_CLI_LOGIN_CACHE_KEY,
  readAntigravityCliUsage,
  readClaudeRateLimits,
  readGatewayRateLimits,
  readGrokRateLimits,
  readHarnessUsage,
  readLocalCursorUsage,
  readLocalOpenCodeGoUsage,
  type AntigravityUsageLaunch,
} from '@superone/runtime/usage'
import type { HarnessCatalogReader } from '@superone/runtime/harness'
import type { AuthenticatedClient } from '../auth/auth-service'
import type { HarnessManager } from '../session/harness-manager'
import type { ProviderStore } from '../provider/provider-store'
import type { ProjectRegistry } from '../workspace/project-registry'
import type { SessionRuntime } from '../session/session-runtime'
import { listNodeClaudeAccounts, nodeClaudeAccountStore } from '../session/claude-accounts'
import { createCodexAdminService } from '../session/codex-admin-service'
import { nodeDefaultApiProviderId } from '../session/default-api-provider'
import { resolveHarnessService, type ProviderResolveOptions } from '../provider/resolve-service'

export const HARNESS_USAGE_RPC_METHODS: ReadonlySet<string> = new Set(['harness.usage'])

export interface HarnessUsageRpcContext {
  nodeHome: string
  client: AuthenticatedClient
  projects: ProjectRegistry
  sessions: Pick<SessionRuntime, 'get'>
  harnesses: HarnessManager
  providers: ProviderStore
  /** Read per call: whether an OpenAI-chat endpoint may serve Claude, as on a launch. */
  providerOptions: () => ProviderResolveOptions
}

/** The node's Antigravity CLI run as its own login, for the meter and `environment.usage`. */
export async function nodeAntigravityLaunch(harnesses: HarnessCatalogReader): Promise<AntigravityUsageLaunch | null> {
  const runtime = resolveAntigravityRuntime(harnesses)
  return runtime ? { command: runtime.command, cwd: homedir(), env: process.env } : null
}

const text = (value: unknown): string | null => typeof value === 'string' && value.trim() ? value.trim() : null

export async function dispatchHarnessUsageRpc(method: string, payload: unknown, ctx: HarnessUsageRpcContext): Promise<RpcResult | null> {
  if (!HARNESS_USAGE_RPC_METHODS.has(method)) return null
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.readSession)
  if (denied) return denied
  try {
    const p = asRecord(payload)
    const projectId = text(p.projectId)
    const projectPath = projectId ? ctx.projects.get(projectId)?.path : null
    const provider = text(p.harnessId)
    if (!projectId || !projectPath) return { error: { code: 'not_found', message: 'project not found' } }
    if (!provider) return { error: { code: 'invalid_argument', message: 'harnessId is required' } }
    if (!meshSessionVisible(ctx.client, provider)) return { error: { code: 'forbidden', message: 'harness not granted' } }
    const sessionId = text(p.sessionId)
    const found = sessionId ? ctx.sessions.get(sessionId, { includeTranscript: false }) : null
    const session = found?.projectId === projectId ? found : null
    // A launch that omits the credential runs on the node's default; the meter follows it.
    const apiProviderId = text(p.apiProviderId) ?? session?.apiProviderId
      ?? nodeDefaultApiProviderId(provider, ctx.providers.listBindings(), ctx.nodeHome)
    // The id names a directory; read only the accounts this node manages.
    const credentialDir = claudeAccountCredentialDir(apiProviderId)
    if (credentialDir) {
      try { nodeClaudeAccountStore().assertManaged(credentialDir) } catch {
        return { error: { code: 'invalid_argument', message: 'unknown Claude account' } }
      }
    }
    const threadId = session?.providerResume?.startsWith('thread:') ? session.providerResume.slice('thread:'.length) : null
    const codex = createCodexAdminService({
      nodeHome: ctx.nodeHome,
      harnesses: ctx.harnesses,
      providers: ctx.providers,
      resolveProjectPath: (id) => ctx.projects.get(id)?.path ?? null,
    })
    const codexReady = () => codex.isBinaryReady()
    const usage = await readHarnessUsage({
      provider: provider as HarnessId,
      projectPath,
      sessionId,
      apiProviderId,
      acpAgentId: text(p.acpAgentId),
      force: p.force === true,
    }, {
      claudeRateLimits: async (force, credentialDir) => (await readClaudeRateLimits(credentialDir, { force })).value,
      claudeAccounts: () => listNodeClaudeAccounts(),
      providerRateLimits: (id, force) =>
        readGatewayRateLimits(id, resolveHarnessService(ctx.providers, 'claude', id, ctx.providerOptions()), { force }),
      codexRateLimits: async (_path, id, force) => codexReady() ? codex.getRateLimits(projectId, id, force) : null,
      codexAccount: async (_path, id) => codex.getAccountStatus(id),
      codexAccountUsage: async (_path, id, _sessionId, force) => codexReady() ? codex.getAccountUsage(projectId, id, threadId, force) : null,
      acpRateLimits: async (agentId, request, force) => {
        if (isGrokAcpAgent(agentId)) return (await readGrokRateLimits({ force })).value
        // The node runs Antigravity on its CLI login only; it has no managed Antigravity accounts.
        if (!isAntigravityAcpAgent(agentId) || request.apiProviderId) return null
        return readAntigravityCliUsage({ cacheKey: ANTIGRAVITY_CLI_LOGIN_CACHE_KEY, force, launch: () => nodeAntigravityLaunch(ctx.harnesses) })
      },
      openCodeRateLimits: async (_path, force) => (await readLocalOpenCodeGoUsage(force)).value,
      cursorRateLimits: async (_path, force) => (await readLocalCursorUsage(force)).value,
    })
    return { result: { usage } }
  } catch (err) {
    return mapThrown(err)
  }
}
