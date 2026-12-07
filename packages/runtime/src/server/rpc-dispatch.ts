import { SESSION_OPERATION_HANDLERS } from './rpc-session-operations'
import { dirname as configDirname, isAbsolute, join as pathJoin, resolve as pathResolve, sep } from 'node:path'
import { attachmentOriginal } from './session-attachments'
import { handleSessionCreate } from './rpc-session-create'
import { isAllowedSessionCwd } from './session-cwd'
import { existsSync, mkdirSync, readdirSync, statSync, watch, type FSWatcher } from 'node:fs'
import { arch, cpus, freemem, homedir, hostname, platform, totalmem, uptime } from 'node:os'
import { parseMessageDisplay } from '@superone/shared/message-display'
import type { ConfigConfirmPayload } from '@superone/shared/agent-types'
import { botLearnedNotice, parseLearnedNotes } from '@superone/shared/bot'
import { forwardedVoiceDelegation } from '@superone/shared/voice-delegation'
import { MOD_UI_MUTATING_OPS, MOD_UI_UNAVAILABLE, type ModUiOp, type ModUiRequest } from '@superone/shared/mod-ui'
import {
  DATABASE_SCHEMA_GENERATION,
  HARNESS_CATALOG_CHANGED,
  PROTOCOL_GENERATION,
  harnessAdvertisementKey,
  isNodeHarnessId,
  nodeProjectsDir,
  OPERATION_SCOPES,
  deriveOffered,
  defaultHostProbes,
  providerSessionIdFromResume,
  type EnvironmentAggregateType,
  type EnvironmentUsageReport,
  type ExecutionEnvironmentDescriptor,
  type NodeAgentSettings,
  type NodeAgentSettingsPatch,
  type RpcErrorCode,
} from '@superone/shared/environment'
import { meshDescriptorMembers, type MeshDescriptorMember } from '@superone/shared/environment/mesh-tool-schema'
import { applySessionTagOp, parseSessionTagOp } from '@superone/shared/session-tags'
import { mentionMatchTier } from '@superone/shared/mention-match-tier'
import { parseSessionSearchProjectPaths } from '@superone/shared/session-title-search'
import { cloneRepository, type CloneRepositoryInput } from '../git/clone'
import { isGitRemoteName, samePath } from '../git/index'
import { isGitMentionRefKind } from '@superone/shared/git-mention-query'
import type { ConsumerBinding, ConsumerId, Platform } from '@superone/shared/platform-registry'
import { loadNodeAgentSettings, patchNodeAgentSettings, resolveAgentTurnDefaults } from '../settings/index'
import { probeSandboxRpc } from '../sandbox/index'
import { getMachineInfo, readLiveStatus, sampleCpuPercent } from '../machine/index'
import { readSubscriptionUsage } from '../usage/index'
import { type NodeSessionRecord } from '../session/index'
import { runSessionCleanup } from '../session/session-cleanup'
import { authorizeMeshCall, chainServesCall, type MeshGrantView } from '@superone/shared/environment/capability-registry'
import { clientDeclaresHostActionConsumer } from '../mesh/host-action-role'
import { appendSessionLog, markSessionSeen } from '../mesh/client-state'
import { audioBytesFromPayload, transcribeForMember, UNSERVED_AI_METHODS } from '../mesh/speech'
import { acceptInvocationWake } from '../mesh/target'
import { admitPeerArtifact } from '../mesh/peer-artifact'
import { meshEventVisible, meshHarnessFilterActive, meshProjectPathRefused, meshRows, meshSessionVisible } from './mesh-visibility'
import { isNodeMutatingCall } from './rpc-mutating-methods'
import { unsupportedMethodError } from './unsupported'
import { streamFilterMatcher, type EventStreamFilter } from './event-stream'
import { readTopicRef, type TopicRef } from '@superone/shared/environment/topics'
import { handleSessionGet, handleSessionHistoryIndex, handleSessionLoad, handleSessionSubscribeDetail, handleSessionUnsubscribeDetail } from './rpc-session-reads'
import { handleSessionTranscriptFold, handleSessionTranscriptWindow } from './rpc-session-window'
import { handleSessionToolChunk } from './rpc-session-tool-chunk'
import { handleTopicCatchUp, handleTopicSubscribe, handleTopicUpdate, handleTopicUnsubscribe } from './rpc-topic-subscriptions'
import { asRecord, mapThrown, requireScopes } from './rpc-helpers'
import { DRAFT_HANDLERS, isDraftOpenReceiptLive } from './rpc-drafts'
import { TERMINAL_HANDLERS } from './rpc-terminals'
import { ARTIFACT_HANDLERS } from './rpc-artifacts'
import { TEMP_FILE_HANDLERS } from './rpc-temp-files'
import { MCP_APPS_HANDLERS } from './rpc-mcp-apps'
import { parseSessionSettings } from './session-settings'
import { parseSessionSendSelections } from './session-send-selections'
import type {
  RpcContext as HostRpcContext,
  RpcResult,
  SessionHostPort,
  WorkspaceGitPort,
} from './rpc-context'

/** Ports that gate a whole method family; see {@link requiredPorts}. */
type FamilyPort =
  | 'projects'
  | 'terminals'
  | 'workspaceFs'
  | 'workspaceGit'
  | 'workspaceWatch'
  | 'workspaceTailWatch'
  | 'sessions'
  | 'harnesses'
  | 'collaboration'
  | 'providers'
  | 'drafts'
  | 'artifacts'
  | 'mcpApps'

/**
 * The context a handler sees once {@link requiredPorts} admitted its method.
 * Ports a handler only uses opportunistically outside its own family
 * (`workspaceGit` and `artifacts` from session.*) are read through
 * {@link optionalGit} / `ctx.artifacts` instead.
 */
type RpcContext = HostRpcContext & Required<Pick<HostRpcContext, FamilyPort>>

/**
 * Ports a method needs. A host that lacks one does not serve the family, and
 * the method answers with {@link unsupported} rather than failing deep inside.
 */
function requiredPorts(method: string): readonly FamilyPort[] {
  const family = method.slice(0, method.indexOf('.') + 1)
  switch (family) {
    case 'harness.':
      return ['harnesses']
    case 'provider.':
      return ['providers']
    case 'terminal.':
      return ['terminals']
    case 'project.':
      return ['projects']
    case 'fs.':
      return ['workspaceFs']
    case 'workspace.':
      if (method.startsWith('workspace.watch')) return ['workspaceWatch']
      if (method.startsWith('workspace.tailWatch')) return ['workspaceTailWatch']
      return ['workspaceFs']
    case 'git.':
      return method === 'git.clone' ? ['projects'] : ['workspaceGit']
    case 'session.':
      if (method === 'session.create') return ['sessions', 'projects', 'harnesses']
      if (method === 'session.notifyArtifactCompleted') return ['sessions', 'projects', 'artifacts']
      return ['sessions', 'projects']
    case 'topic.':
      return ['sessions']
    case 'collaboration.':
      return ['collaboration']
    case 'draft.':
      return ['drafts']
    case 'artifact.':
      return ['artifacts', 'sessions']
    case 'mcpApps.':
      return ['mcpApps']
    default:
      return []
  }
}

/** Shared methods the device mesh added; with the setting off they are neither listed nor served. */
const MESH_SETTING_METHODS: ReadonlySet<string> = new Set([
  'access.listGrants',
  'access.setGrants',
  'client.markSeen',
  'client.markUnseen',
  'client.appendLog',
  'speech.transcribe',
  'invocation.wake',
  'invocation.raiseInteraction',
])

function serves(ctx: HostRpcContext, method: string): boolean {
  if (ctx.unservedMethods?.has(method)) return false
  if (method.startsWith('mesh.') && (ctx.hooks.experimentalMeshEnabled?.() !== true || !ctx.mesh)) return false
  if (MESH_SETTING_METHODS.has(method) && ctx.hooks.experimentalMeshEnabled?.() !== true) return false
  if (method === 'workspace.resolveCwd' && !ctx.workspaceFs?.atRoot) return false
  if (method === 'terminal.tool' && !ctx.terminals?.toolHost) return false
  if (Object.hasOwn(SESSION_OPERATION_HANDLERS, method) && !ctx.sessions?.servedOperations?.has(method)) return false
  if (method === 'session.fork' && !ctx.sessions?.forkOnHost && !ctx.hooks.forkHarnessResume) return false
  // Desktop sessions stay on the local MCP handler. Only a host that can open
  // the node delete card serves this method.
  if (method === 'session.cleanup' && typeof ctx.sessions?.requestCleanupConfirm !== 'function') return false
  // A partial port (`servedMethods`) serves only the methods it names.
  return requiredPorts(method).every((port) => {
    const served = ctx[port] as { readonly servedMethods?: ReadonlySet<string> } | undefined
    return served != null && (!served.servedMethods || served.servedMethods.has(method))
  })
}

/** The explicit answer for a method family this host does not serve. */
function unsupported(method: string): RpcResult {
  return mapThrown(unsupportedMethodError(method))
}

/** The git port when a non-git handler can use it; absent on hosts without git. */
function optionalGit(ctx: HostRpcContext): WorkspaceGitPort | undefined {
  return ctx.workspaceGit
}

function mapOs(): ExecutionEnvironmentDescriptor['platform']['os'] {
  const p = platform()
  if (p === 'darwin' || p === 'linux') return p
  if (p === 'win32') return 'windows'
  return 'linux'
}

/** In-memory watch buffers keyed by watchId (per-process), owned by clientSessionId. */
const watchBuffers = new Map<
  string,
  { events: Array<{ path: string; type: string }>; cancel: () => void; owner: string }
>()

const headWatchBuffers = new Map<
  string,
  {
    changed: boolean
    closed: boolean
    waiters: Array<(res: { changed: boolean; closed?: boolean }) => void>
    cancel: () => void
    owner: string
  }
>()

/** Clear handler-side buffers when client disconnects/revokes. */
export function clearWatchBuffersForClient(clientSessionId: string): void {
  for (const [watchId, buf] of [...watchBuffers]) {
    if (buf.owner !== clientSessionId) continue
    buf.cancel()
    watchBuffers.delete(watchId)
  }
  for (const [watchId, buf] of [...headWatchBuffers]) {
    if (buf.owner !== clientSessionId) continue
    buf.cancel()
    headWatchBuffers.delete(watchId)
  }
}

/**
 * Transport bound on a turn's directory set — the union of the project's
 * workspace folders and the session scope. Well above the 16-folder project cap
 * so the bound is about payload size, never policy.
 */
const MAX_TURN_ADDITIONAL_DIRS = 64

/**
 * Dispatch one node RPC: mutating calls go through the idempotency receipts,
 * host extensions run first, then the shared families the host serves.
 */
const MESH_BINDING_METHODS = new Set([
  'session.hostActionsPoll',
  'session.claimHostAction',
  'session.renewHostActionClaim',
  'session.respondHostAction',
  'invocation.raiseInteraction',
])

const MESH_EITHER_METHODS = new Set([
  'artifact.stat',
  'artifact.get',
  'artifact.list',
  'artifact.put',
  'session.notifyArtifactCompleted',
])

function sameHarnesses(left: readonly string[] | null | undefined, right: readonly string[] | null | undefined): boolean {
  if (!left || !right) return !left === !right
  return left.length === right.length && left.every((harness) => right.includes(harness))
}

/** A mesh member's call on this host refused by its grants here, or null. */
export function denyMeshGrant(method: string, payload: unknown, ctx: HostRpcContext): RpcResult | null {
  if (ctx.client.mesh !== true) {
    // A paired member is authorized by its pairing. A call it sends on for others is still logged with the chain it reports.
    if (ctx.client.meshFingerprint && ctx.reportedChain?.length) {
      const capability = authorizeMeshCall({ method, payload, grants: [] }).capability
      if (capability) ctx.mesh?.recordActivity?.({ capability, directCaller: ctx.client.meshFingerprint, reported: ctx.reportedChain, outcome: 'ok' })
    }
    return null
  }
  let binding = MESH_BINDING_METHODS.has(method)
  if (!binding && MESH_EITHER_METHODS.has(method)) {
    const sessionId = String(asRecord(payload).sessionId ?? '')
    if (sessionId) {
      if (ctx.client.meshFingerprint && ctx.mesh?.peers?.lookup(sessionId, ctx.client.meshFingerprint)) {
        binding = true
      } else if (ctx.sessions?.get(sessionId)?.controllerClientSessionId === ctx.client.clientSessionId) {
        binding = true
      }
    }
  }
  const own = ctx.client.meshFingerprint && ctx.mesh?.grantsFor ? ctx.mesh.grantsFor(ctx.client.meshFingerprint) : []
  const decide = (grants: readonly MeshGrantView[]) => authorizeMeshCall({
    method,
    payload,
    grants,
    binding,
    lookupHarness: (sessionId) => ctx.sessions?.get(sessionId)?.harnessId,
  })
  let decision = decide(own)
  // A chain the member presented on this connection adds what it gives: for calls that only read, and for the
  // call that asks this device to run a session's tools. The call is the chain's when the member's own grants
  // here would not have served it the same.
  let chain: readonly string[] | null = null
  const leased = chainServesCall(method, payload) || method === 'invocation.wake' ? ctx.mesh?.leaseGrants?.(ctx.client) ?? [] : []
  if (leased.length > 0) {
    const widened = decide([...own, ...leased])
    if (widened.ok && (!decision.ok || !sameHarnesses(decision.filterHarnesses, widened.filterHarnesses))) {
      // Logged with the chain that serves the call by itself; when it takes more than one, with the first.
      const mine = decision
      const serves = (lease: (typeof leased)[number]) => {
        const alone = decide([...own, lease])
        return alone.ok && (!mine.ok || !sameHarnesses(mine.filterHarnesses, alone.filterHarnesses))
      }
      chain = (leased.find(serves) ?? leased[0]!).path.slice(1, -1)
      decision = widened
    }
  }
  if (decision.ok) {
    ctx.client.meshHarnessAllow = decision.filterHarnesses
    if (
      ctx.client.meshFingerprint &&
      decision.capability &&
      method !== 'environment.descriptor' &&
      method !== 'environment.health' &&
      // Roster and offer exchange between members is not a use of a capability.
      !method.startsWith('mesh.')
    ) {
      ctx.mesh?.recordActivity?.({
        capability: decision.capability,
        directCaller: ctx.client.meshFingerprint,
        ...(ctx.reportedChain?.length ? { reported: ctx.reportedChain } : {}),
        // A chain this host checked is logged apart from what the caller reports.
        ...(chain ? { verified: chain } : {}),
        outcome: 'ok',
      })
    }
    return null
  }
  if (ctx.client.meshFingerprint && decision.capability) {
    ctx.mesh?.recordActivity?.({
      capability: decision.capability,
      directCaller: ctx.client.meshFingerprint,
      ...(ctx.reportedChain?.length ? { reported: ctx.reportedChain } : {}),
      outcome: decision.reason === 'unavailable' ? 'unavailable' : 'denied',
    })
  }
  return {
    error: {
      code: 'forbidden',
      message: `not granted: ${decision.capability || method}`,
      details: { reason: decision.reason === 'unavailable' ? 'unavailable' : 'not_granted' },
    },
  }
}

export async function dispatchRpc(method: string, payload: unknown, ctx: HostRpcContext): Promise<RpcResult> {
  const meshDenied = denyMeshGrant(method, payload, ctx)
  if (meshDenied) return meshDenied
  if (isNodeMutatingCall(method, payload)) {
    if (!ctx.idempotencyKey) {
      return {
        error: {
          code: 'invalid_argument',
          message: `idempotencyKey required for mutating method ${method}`,
        },
      }
    }
    const hash = ctx.idempotency.payloadHash(payload)
    try {
      // watchStart keeps durable receipts so lost-response retries replay the same
      // watchId, but isReceiptLive discards dead ids after stop/disconnect/restart.
      const result = await ctx.idempotency.runExclusive(
        ctx.client.clientSessionId,
        method,
        ctx.idempotencyKey,
        hash,
        async () => {
          const inner = await dispatchRpcInner(method, payload, ctx)
          if (inner.error) {
            throw Object.assign(new Error(inner.error.message), {
              code: inner.error.code,
              details: inner.error.details,
              __rpcError: true,
            })
          }
          return inner.result
        },
        {
          durable: true,
          isReceiptLive: receiptLiveness(method, ctx),
        },
      )
      return { result }
    } catch (err) {
      const e = err as { __rpcError?: boolean; code?: string; message?: string; details?: Record<string, unknown> }
      if (e.__rpcError) {
        return {
          error: {
            code: (e.code as RpcErrorCode) || 'internal',
            message: e.message || 'error',
            details: e.details,
          },
        }
      }
      return mapThrown(err)
    }
  }

  return dispatchRpcInner(method, payload, ctx)
}

function receiptLiveness(method: string, ctx: HostRpcContext): ((receipt: unknown) => boolean) | undefined {
  if (method === 'workspace.watchStart') {
    return (receipt) => {
      const watchId = (receipt as { watchId?: string } | null)?.watchId
      if (!watchId) return false
      const buf = watchBuffers.get(watchId)
      return !!buf && buf.owner === ctx.client.clientSessionId
    }
  }
  if (method === 'workspace.tailWatchStart') {
    return (receipt) => {
      const watchId = (receipt as { watchId?: string } | null)?.watchId
      if (!watchId) return false
      return !!ctx.workspaceTailWatch?.isLive(watchId, ctx.client.clientSessionId)
    }
  }
  if (method === 'draft.open') return (receipt) => isDraftOpenReceiptLive(ctx, receipt)
  if (method === 'git.worktreeActivate') {
    return (receipt) => {
      const path = (receipt as { path?: unknown } | null)?.path
      return typeof path === 'string' && path.length > 0 && existsSync(path)
    }
  }
  if (method === 'git.worktreeRollback') {
    return (receipt) => {
      const path = (receipt as { path?: unknown } | null)?.path
      return typeof path !== 'string' || path.length === 0 || !existsSync(path)
    }
  }
  if (method === 'session.create') {
    return (receipt) => {
      const sessionId = (receipt as { sessionId?: unknown } | null)?.sessionId
      return typeof sessionId === 'string' && sessionId.length > 0 && ctx.sessions?.get(sessionId) != null
    }
  }
  return undefined
}

function worktreeOccupied(ctx: HostRpcContext, path: string): boolean {
  if (!ctx.sessions?.list) return true
  return ctx.sessions.list().some((session) =>
    typeof session.cwd === 'string' && session.cwd.length > 0 && samePath(session.cwd, path))
}

function handleAccessGrants(ctx: HostRpcContext, payload: unknown, method: string): RpcResult {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.manageAccess)
  if (denied) return denied
  if (ctx.hooks.experimentalMeshEnabled?.() !== true || !ctx.mesh) return unsupported(method)
  return { result: method === 'access.listGrants' ? ctx.mesh.listGrants() : ctx.mesh.setGrants(payload, ctx.client.meshFingerprint) }
}

const HANDLERS: Readonly<Record<string, (payload: unknown, ctx: RpcContext, method: string) => RpcResult | Promise<RpcResult>>> = {
  ...SESSION_OPERATION_HANDLERS,
  ...TEMP_FILE_HANDLERS,
  'environment.descriptor': (_payload, ctx) => handleDescriptor(ctx),
  'environment.health': (_payload, ctx) => handleHealth(ctx),
  'environment.systemInfo': (_payload, ctx) => handleSystemInfo(ctx),
  'environment.status': (payload, ctx) => handleStatus(payload, ctx),
  'environment.usage': (payload, ctx) => handleUsage(payload, ctx),
  'settings.get': (_payload, ctx) => handleSettingsGet(ctx),
  'settings.patch': (payload, ctx) => handleSettingsPatch(payload, ctx),
  'sandbox.probe': (_payload, ctx) => handleSandboxProbe(ctx),
  'harness.list': (_payload, ctx) => handleHarnessList(ctx),
  'harness.show': (payload, ctx) => handleHarnessShow(payload, ctx),
  'harness.probe': (payload, ctx) => handleHarnessProbe(payload, ctx),
  'harness.enable': (payload, ctx) => handleHarnessEnable(payload, ctx),
  'harness.disable': (payload, ctx) => handleHarnessDisable(payload, ctx),
  'project.list': (_payload, ctx) => handleProjectList(ctx),
  'project.get': (payload, ctx) => handleProjectGet(payload, ctx),
  'project.open': (payload, ctx) => handleProjectOpen(payload, ctx),
  'project.update': (payload, ctx) => handleProjectUpdate(payload, ctx),
  'project.remove': (payload, ctx) => handleProjectRemove(payload, ctx),
  'fs.listDir': (payload, ctx) => handleFsListDir(payload, ctx),
  'workspace.resolveCwd': (payload, ctx) => handleWorkspaceResolveCwd(payload, ctx),
  'workspace.listDir': (payload, ctx) => handleWorkspaceListDir(payload, ctx),
  'workspace.listFiles': (payload, ctx) => handleWorkspaceListFiles(payload, ctx),
  'workspace.listSkills': (payload, ctx) => handleWorkspaceListSkills(payload, ctx),
  'workspace.readFile': (payload, ctx) => handleWorkspaceReadFile(payload, ctx),
  'workspace.writeFile': (payload, ctx) => handleWorkspaceWriteFile(payload, ctx),
  'workspace.rename': (payload, ctx) => handleWorkspaceRename(payload, ctx),
  'workspace.move': (payload, ctx) => handleWorkspaceMove(payload, ctx),
  'workspace.delete': (payload, ctx) => handleWorkspaceDelete(payload, ctx),
  'workspace.mkdir': (payload, ctx) => handleWorkspaceMkdir(payload, ctx),
  'workspace.search': (payload, ctx) => handleWorkspaceSearch(payload, ctx),
  'workspace.watchStart': (payload, ctx) => handleWorkspaceWatchStart(payload, ctx),
  'workspace.watchPoll': (payload, ctx) => handleWorkspaceWatchPoll(payload, ctx),
  'workspace.watchStop': (payload, ctx) => handleWorkspaceWatchStop(payload, ctx),
  'workspace.tailWatchStart': (payload, ctx) => handleWorkspaceTailWatchStart(payload, ctx),
  'workspace.tailWatchPoll': (payload, ctx) => handleWorkspaceTailWatchPoll(payload, ctx),
  'workspace.tailWatchStop': (payload, ctx) => handleWorkspaceTailWatchStop(payload, ctx),
  'git.status': (payload, ctx) => handleGitStatus(payload, ctx),
  'git.headWatchStart': (payload, ctx) => handleGitHeadWatchStart(payload, ctx),
  'git.headWatchWait': (payload, ctx) => handleGitHeadWatchWait(payload, ctx),
  'git.headWatchStop': (payload, ctx) => handleGitHeadWatchStop(payload, ctx),
  'git.diff': (payload, ctx) => handleGitDiff(payload, ctx),
  'git.branches': (payload, ctx) => handleGitBranches(payload, ctx),
  'git.switchBranch': (payload, ctx) => handleGitSwitchBranch(payload, ctx),
  'git.createBranch': (payload, ctx) => handleGitCreateBranch(payload, ctx),
  'git.worktrees': (payload, ctx) => handleGitWorktrees(payload, ctx),
  'git.mentionRefs': (payload, ctx) => handleGitMentionRefs(payload, ctx),
  'git.refStates': (payload, ctx) => handleGitRefStates(payload, ctx),
  'git.mentionCapabilities': (payload, ctx) => handleGitMentionCapabilities(payload, ctx),
  'git.worktreeActivate': (payload, ctx) => handleGitWorktreeActivate(payload, ctx),
  'git.worktreeRollback': (payload, ctx) => handleGitWorktreeRollback(payload, ctx),
  'git.fetch': (payload, ctx) => handleGitFetch(payload, ctx),
  'git.init': (payload, ctx) => handleGitInit(payload, ctx),
  'git.worktreeCheckedOutBranches': (payload, ctx) => handleGitWorktreeCheckedOutBranches(payload, ctx),
  'git.worktreeAssignBranch': (payload, ctx) => handleGitWorktreeAssignBranch(payload, ctx),
  'git.worktreeHandoff': (payload, ctx) => handleGitWorktreeHandoff(payload, ctx),
  'git.worktreeHandoffPreview': (payload, ctx) => handleGitWorktreeHandoffPreview(payload, ctx),
  'git.exportBundle': (payload, ctx) => handleGitExportBundle(payload, ctx),
  'git.branchTips': (payload, ctx) => handleGitBranchTips(payload, ctx),
  'git.remotes': (payload, ctx) => handleGitRemotes(payload, ctx),
  'git.remoteBranches': (payload, ctx) => handleGitRemoteBranches(payload, ctx),
  'git.bundleHaves': (payload, ctx) => handleGitBundleHaves(payload, ctx),
  'git.revList': (payload, ctx) => handleGitRevList(payload, ctx),
  'git.presentCommits': (payload, ctx) => handleGitPresentCommits(payload, ctx),
  'git.branchRelations': (payload, ctx) => handleGitBranchRelations(payload, ctx),
  'git.uploadBundle': (payload, ctx) => handleGitUploadBundle(payload, ctx),
  'git.applyIncomingBranch': (payload, ctx) => handleGitApplyIncomingBranch(payload, ctx),
  'git.clone': (payload, ctx) => handleGitClone(payload, ctx),
  'session.create': (payload, ctx) => handleSessionCreate(payload, ctx),
  'session.setCwd': (payload, ctx) => handleSessionSetCwd(payload, ctx),
  'session.patchSettings': (payload, ctx) => handleSessionPatchSettings(payload, ctx),
  'session.fork': (payload, ctx) => handleSessionFork(payload, ctx),
  'session.get': (payload, ctx) => handleSessionGet(payload, ctx),
  'session.list': (payload, ctx) => handleSessionList(payload, ctx),
  'session.listPinned': (payload, ctx) => handleSessionListPinned(payload, ctx),
  'session.listSettled': (payload, ctx) => handleSessionListSettled(payload, ctx),
  'session.searchTitle': (payload, ctx) => handleSessionSearchTitle(payload, ctx),
  'session.acquireControl': (payload, ctx) => handleSessionAcquireControl(payload, ctx),
  'session.renewControl': (payload, ctx) => handleSessionRenewControl(payload, ctx),
  'session.releaseControl': (payload, ctx) => handleSessionReleaseControl(payload, ctx),
  'session.send': (payload, ctx) => handleSessionSend(payload, ctx),
  'session.modUi': (payload, ctx) => handleSessionModUi(payload, ctx),
  'session.interrupt': (payload, ctx) => handleSessionInterrupt(payload, ctx),
  'session.respondPermission': (payload, ctx) => handleSessionRespondPermission(payload, ctx),
  'session.respondQuestion': (payload, ctx) => handleSessionRespondQuestion(payload, ctx),
  'session.respondPlan': (payload, ctx) => handleSessionRespondPlan(payload, ctx),
  'session.hostActionsPoll': (payload, ctx) => handleSessionHostActionsPoll(payload, ctx),
  'session.claimHostAction': (payload, ctx) => handleSessionClaimHostAction(payload, ctx),
  'session.respondHostAction': (payload, ctx) => handleSessionRespondHostAction(payload, ctx),
  'session.renewHostActionClaim': (payload, ctx) => handleSessionRenewHostActionClaim(payload, ctx),
  'session.notifyArtifactCompleted': (payload, ctx) => handleSessionNotifyArtifactCompleted(payload, ctx),
  'session.events': (payload, ctx) => handleSessionEvents(payload, ctx),
  'topic.subscribe': (payload, ctx) => handleTopicSubscribe(payload, ctx, method => serves(ctx, method)),
  'topic.catchUp': (payload, ctx) => handleTopicCatchUp(payload, ctx),
  'topic.unsubscribe': (payload, ctx) => handleTopicUnsubscribe(payload, ctx),
  'topic.update': (payload, ctx) => handleTopicUpdate(payload, ctx),
  'session.messages.list': (payload, ctx) => handleSessionMessagesList(payload, ctx),
  'session.load': (payload, ctx) => handleSessionLoad(payload, ctx),
  'session.transcriptWindow': (payload, ctx) => handleSessionTranscriptWindow(payload, ctx, serves(ctx, 'session.historyIndex') || ctx.extensionMethods?.has('session.historyIndex') === true),
  'session.toolChunk': (payload, ctx) => handleSessionToolChunk(payload, ctx),
  'session.transcriptFold': (payload, ctx) => handleSessionTranscriptFold(payload, ctx),
  'session.historyIndex': (payload, ctx) => handleSessionHistoryIndex(payload, ctx),
  'session.subscribeDetail': (payload, ctx) => handleSessionSubscribeDetail(payload, ctx),
  'session.unsubscribeDetail': (payload, ctx) => handleSessionUnsubscribeDetail(payload, ctx),
  'session.snapshot': (payload, ctx) => handleSessionSnapshot(payload, ctx),
  'session.close': (payload, ctx) => handleSessionClose(payload, ctx),
  'session.remove': (payload, ctx) => handleSessionRemove(payload, ctx),
  'session.rename': (payload, ctx) => handleSessionRename(payload, ctx),
  'session.setTags': (payload, ctx) => handleSessionSetTags(payload, ctx),
  'session.setUiFlags': (payload, ctx) => handleSessionSetUiFlags(payload, ctx),
  'session.appendBotNotice': (payload, ctx) => handleSessionAppendBotNotice(payload, ctx),
  'session.requestConfigConfirm': (payload, ctx) => handleSessionRequestConfigConfirm(payload, ctx),
  'session.requestAgentsConfirm': (payload, ctx) => handleSessionRequestAgentsConfirm(payload, ctx),
  'bot.setPaused': (payload, ctx) => handleBotSetPaused(payload, ctx),
  'session.cleanup': (payload, ctx) => handleSessionCleanup(payload, ctx),
  'collaboration.listProfiles': (payload, ctx) => handleCollaborationListProfiles(payload, ctx),
  'collaboration.request': (payload, ctx) => handleCollaborationRequest(payload, ctx),
  'collaboration.start': (payload, ctx) => handleCollaborationStart(payload, ctx),
  'collaboration.send': (payload, ctx) => handleCollaborationSend(payload, ctx),
  'collaboration.retrieve': (payload, ctx) => handleCollaborationRetrieve(payload, ctx),
  'collaboration.linkExternalPeer': (payload, ctx) => handleCollaborationLinkExternalPeer(payload, ctx),
  'provider.listCredentials': (_payload, ctx) => handleProviderListCredentials(ctx),
  'provider.getCredentialDecrypted': (payload, ctx) => handleProviderGetCredentialDecrypted(payload, ctx),
  'provider.createCredential': (payload, ctx) => handleProviderCreateCredential(payload, ctx),
  'provider.updateCredential': (payload, ctx) => handleProviderUpdateCredential(payload, ctx),
  'provider.deleteCredential': (payload, ctx) => handleProviderDeleteCredential(payload, ctx),
  'provider.listBindings': (_payload, ctx) => handleProviderListBindings(ctx),
  'provider.setBinding': (payload, ctx) => handleProviderSetBinding(payload, ctx),
  'provider.clearBinding': (payload, ctx) => handleProviderClearBinding(payload, ctx),
  'provider.listCustomPlatforms': (_payload, ctx) => handleProviderListCustomPlatforms(ctx),
  'provider.upsertCustomPlatform': (payload, ctx) => handleProviderUpsertCustomPlatform(payload, ctx),
  'provider.deleteCustomPlatform': (payload, ctx) => handleProviderDeleteCustomPlatform(payload, ctx),
  'provider.exportBundle': (_payload, ctx) => handleProviderExportBundle(ctx),
  'provider.importBundle': (payload, ctx) => handleProviderImportBundle(payload, ctx),
  'provider.listModels': (payload, ctx) => handleProviderListModels(payload, ctx),
  ...DRAFT_HANDLERS,
  ...TERMINAL_HANDLERS,
  ...ARTIFACT_HANDLERS,
  ...MCP_APPS_HANDLERS,
  'mesh.roster': (_payload, ctx) => ({ result: ctx.mesh?.roster() ?? { inMesh: false } }),
  'mesh.sync': (payload, ctx) => ({ result: ctx.mesh?.sync((payload as { records?: unknown } | null)?.records) ?? { inMesh: false } }),
  'mesh.deliverRemoval': (payload, ctx) => ({ result: ctx.mesh?.deliverRemoval((payload as { records?: unknown } | null)?.records) ?? { inMesh: false } }),
  'mesh.bind': (payload, ctx, method) => handleMeshBind(payload, ctx, method),
  'mesh.offers': (payload, ctx, method) => handleMeshOffers(payload, ctx, method),
  'mesh.vouch': (payload, ctx, method) => handleMeshVouch(payload, ctx, method),
  'mesh.chain': (payload, ctx, method) => handleMeshChain(payload, ctx, method),
  'mesh.withdraw': (payload, ctx, method) => handleMeshWithdraw(payload, ctx, method),
  'mesh.move': async (payload, ctx, method) => {
    if (!ctx.mesh?.move) return unsupported(method)
    try {
      return { result: await ctx.mesh.move(payload) }
    } catch (error) {
      return { error: { code: 'forbidden', message: error instanceof Error ? error.message : 'move refused' } }
    }
  },
  'access.listGrants': (_payload, ctx, method) => handleAccessGrants(ctx, null, method),
  'access.setGrants': (payload, ctx, method) => handleAccessGrants(ctx, payload, method),
  'client.markSeen': (payload, ctx) => handleClientSeen(payload, ctx, true),
  'client.markUnseen': (payload, ctx) => handleClientSeen(payload, ctx, false),
  'client.appendLog': (payload, ctx) => handleClientAppendLog(payload, ctx),
  'speech.transcribe': (payload, ctx) => handleSpeechTranscribe(payload, ctx),
  'invocation.wake': (payload, ctx) => handleInvocationWake(payload, ctx),
  'invocation.raiseInteraction': (payload, ctx) => handleInvocationRaiseInteraction(payload, ctx),
}

async function handleSpeechTranscribe(payload: unknown, ctx: RpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, ['environment:read'])
  if (denied) return denied
  const audio = audioBytesFromPayload(payload)
  if (!audio) return { error: { code: 'invalid_argument', message: 'audio required' } }
  const transcribed = await transcribeForMember({ audio, granted: true, transcribe: ctx.hooks.transcribe })
  if (!transcribed.ok) {
    const code = transcribed.code === 'forbidden' ? 'forbidden' : transcribed.code === 'unavailable' ? 'unavailable' : 'invalid_argument'
    return { error: { code, message: transcribed.message, ...(code === 'forbidden' ? { details: { reason: 'not_granted' } } : {}) } }
  }
  return { result: { text: transcribed.text } }
}

async function handleInvocationRaiseInteraction(payload: unknown, ctx: RpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, ['session:operate'])
  if (denied) return denied
  const body = asRecord(payload)
  const actionId = String(body.actionId ?? '')
  const question = typeof body.question === 'string' ? body.question : ''
  if (!actionId) return { error: { code: 'invalid_argument', message: 'actionId required' } }
  if (!ctx.sessions?.raiseHostActionConfirmation) {
    return { error: { code: 'failed_precondition', message: 'confirmation route is closed' } }
  }
  try {
    const result = await ctx.sessions.raiseHostActionConfirmation({
      actionId,
      callerClientSessionId: ctx.client.clientSessionId,
      question,
    })
    return { result }
  } catch (err) {
    return mapThrown(err)
  }
}

/**
 * A paired client proves which mesh member it is, so this host can route that
 * member's targeted actions to it and read its reports. It keeps the pairing's
 * own authorization; a version-2 mesh client is already bound by its channel.
 */
function handleMeshBind(payload: unknown, ctx: RpcContext, method: string): RpcResult {
  if (!ctx.mesh?.bind) return unsupported(method)
  if (ctx.client.mesh === true) {
    return { error: { code: 'failed_precondition', message: 'a mesh channel is already bound to its member' } }
  }
  try {
    const member = ctx.mesh.bind(ctx.client.clientSessionId, asRecord(payload).proof)
    ctx.client.meshFingerprint = member
    return { result: { member } }
  } catch (err) {
    return { error: { code: 'forbidden', message: err instanceof Error ? err.message : String(err) } }
  }
}

/**
 * A bound member reports what it offers and what it passes to this host,
 * with the signed chains. The reply carries the chains this host offers that
 * member, so one exchange tells each side what it holds from the other.
 */
function handleMeshOffers(payload: unknown, ctx: RpcContext, method: string): RpcResult {
  if (!ctx.mesh?.recordPeerReport) return unsupported(method)
  const member = ctx.client.meshFingerprint
  if (!member) return { error: { code: 'failed_precondition', message: 'bind this connection to a mesh member first' } }
  const report = ctx.mesh.recordPeerReport(member, payload)
  return {
    result: {
      offered: report.offered,
      granted: report.granted,
      accepted: report.held.length,
      host: {
        chains: ctx.mesh.offerChains?.(member) ?? [],
        routes: ctx.mesh.exchangeRouteHints?.(member, asRecord(payload).routes) ?? [],
      },
    },
  }
}

/**
 * A member asks for the voucher of a chain it holds through this host: the
 * provider's stamp, with the signature of every member up to this one. It
 * is given only while this host still grants the member its step.
 */
async function handleMeshVouch(payload: unknown, ctx: RpcContext, method: string): Promise<RpcResult> {
  if (!ctx.mesh?.vouch) return unsupported(method)
  const member = ctx.client.meshFingerprint
  if (!member) return { error: { code: 'failed_precondition', message: 'bind this connection to a mesh member first' } }
  const vouched = await ctx.mesh.vouch(member, asRecord(payload).chain)
  if (!vouched.ok) {
    const code = vouched.reason === 'unavailable' ? 'unavailable' : vouched.reason === 'malformed' ? 'invalid_argument' : 'forbidden'
    return { error: { code, message: `no voucher: ${vouched.reason}`, details: { reason: vouched.reason } } }
  }
  return { result: { voucher: vouched.voucher, countersigns: vouched.countersigns, relayLegs: vouched.relayLegs } }
}

/**
 * A member presents the signed chain it holds a capability of this host
 * through, with the vouchers that say the chain stands now. The chain is
 * then served on this connection, for calls that only read, until the
 * voucher runs out; the member presents a newer one to go on.
 */
function handleMeshChain(payload: unknown, ctx: RpcContext, method: string): RpcResult {
  if (!ctx.mesh?.presentChain) return unsupported(method)
  const member = ctx.client.meshFingerprint
  // A lease belongs to the member's own channel: a pairing speaks for whoever paired, not for a member key.
  if (ctx.client.mesh !== true || !member) {
    return { error: { code: 'failed_precondition', message: 'a chain is presented on a mesh channel' } }
  }
  const lease = ctx.mesh.presentChain(ctx.client, member, payload)
  if (!lease.ok) {
    return { error: { code: 'forbidden', message: `chain refused: ${lease.reason}`, details: { reason: lease.reason } } }
  }
  return { result: { capability: lease.capability, scope: lease.scope, remainingMs: Math.max(0, lease.expiresAt - Date.now()) } }
}

/** A member says, signed, that it withdrew a step it passed on. This host stops serving chains with that step at once. */
function handleMeshWithdraw(payload: unknown, ctx: RpcContext, method: string): RpcResult {
  if (!ctx.mesh?.withdraw) return unsupported(method)
  if (!ctx.client.meshFingerprint) return { error: { code: 'failed_precondition', message: 'bind this connection to a mesh member first' } }
  const taken = ctx.mesh.withdraw(asRecord(payload).withdrawal, ctx.client.meshFingerprint)
  if (!taken) return { error: { code: 'invalid_argument', message: 'not a withdrawal signed by a member of this mesh' } }
  return { result: { taken: taken.fresh } }
}

async function handleInvocationWake(payload: unknown, ctx: RpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, ['session:operate'])
  if (denied) return denied
  const body = asRecord(payload)
  const capability = typeof body.capability === 'string' ? body.capability : ''
  if ((UNSERVED_AI_METHODS as readonly string[]).includes(capability)) {
    return { error: { code: 'not_found', message: `not served: ${capability}` } }
  }
  // The caller is the session host this device would connect to: only a member can be one, whatever it connected with.
  const host = ctx.client.meshFingerprint
  if (!host) return { error: { code: 'failed_precondition', message: 'bind this connection to a mesh member first' } }
  // What this device grants the member itself, or a chain the member presented on this connection.
  const decision = acceptInvocationWake({ capability, grants: [...ctx.mesh?.grantsFor?.(host) ?? [], ...ctx.mesh?.leaseGrants?.(ctx.client) ?? []] })
  if (!decision.connect) {
    return { error: { code: 'forbidden', message: `not granted: ${capability}`, details: { reason: 'not_granted' } } }
  }
  if (!ctx.hooks.connectInvocation) {
    return { error: { code: 'unavailable', message: 'this device runs no tools for other members' } }
  }
  try {
    await ctx.hooks.connectInvocation({ capability, host })
  } catch (error) {
    return { error: { code: 'unavailable', message: error instanceof Error ? error.message : 'could not connect to the session host' } }
  }
  return { result: { connected: true, capability } }
}

function sessionHostHome(ctx: RpcContext): string | null {
  return ctx.mesh?.nodeHome ?? null
}

function handleClientSeen(payload: unknown, ctx: RpcContext, seen: boolean): RpcResult {
  const denied = requireScopes(ctx.client, ['environment:read'])
  if (denied) return denied
  const sessionId = String(asRecord(payload).sessionId ?? '')
  if (!sessionId) return { error: { code: 'invalid_argument', message: 'sessionId required' } }
  if (!ctx.sessions?.get(sessionId)) return { error: { code: 'not_found', message: 'session not found' } }
  const nodeHome = sessionHostHome(ctx)
  if (!nodeHome) return { error: { code: 'failed_precondition', message: 'session host is not configured' } }
  markSessionSeen(nodeHome, sessionId, seen)
  return { result: { ok: true } }
}

function handleClientAppendLog(payload: unknown, ctx: RpcContext): RpcResult {
  const denied = requireScopes(ctx.client, ['environment:read'])
  if (denied) return denied
  const body = asRecord(payload)
  const sessionId = String(body.sessionId ?? '')
  if (!sessionId) return { error: { code: 'invalid_argument', message: 'sessionId required' } }
  if (!ctx.sessions?.get(sessionId)) return { error: { code: 'not_found', message: 'session not found' } }
  const nodeHome = sessionHostHome(ctx)
  if (!nodeHome) return { error: { code: 'failed_precondition', message: 'session host is not configured' } }
  const entries = Array.isArray(body.entries) ? body.entries : []
  return { result: { written: appendSessionLog(nodeHome, sessionId, entries) } }
}

/** Every method this table serves. */
export const SHARED_RPC_METHODS: ReadonlySet<string> = new Set(Object.keys(HANDLERS))

async function dispatchRpcInner(method: string, payload: unknown, hostCtx: HostRpcContext): Promise<RpcResult> {
  const extension = await hostCtx.extensions?.(method, payload, hostCtx)
  if (extension) return extension
  if (!serves(hostCtx, method)) return unsupported(method)
  const ctx = hostCtx as RpcContext

  const handler = Object.hasOwn(HANDLERS, method) ? HANDLERS[method] : undefined
  return handler ? handler(payload, ctx, method) : { error: { code: 'not_found', message: `unknown method: ${method}` } }
}

function handleProviderListCredentials(ctx: RpcContext): RpcResult {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.readEnvironment)
  if (denied) return denied
  return { result: ctx.providers.listCredentials() }
}

function handleProviderGetCredentialDecrypted(payload: unknown, ctx: RpcContext): RpcResult {
  // Secrets leave the node only for authenticated admin (desktop model list / turn env).
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.adminNode)
  if (denied) return denied
  const p = asRecord(payload)
  const cred = ctx.providers.getCredentialDecrypted(String(p.id ?? ''))
  if (!cred) return { error: { code: 'not_found', message: 'credential not found' } }
  return { result: cred }
}

function handleProviderCreateCredential(payload: unknown, ctx: RpcContext): RpcResult {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.adminNode)
  if (denied) return denied
  const p = asRecord(payload)
  try {
    return {
      result: ctx.providers.createCredential({
        id: typeof p.id === 'string' ? p.id : undefined,
        platformId: String(p.platformId ?? ''),
        planId: String(p.planId ?? ''),
        name: String(p.name ?? ''),
        secret: typeof p.secret === 'string' ? p.secret : undefined,
        secretEnv: typeof p.secretEnv === 'string' ? p.secretEnv : undefined,
        baseUrl: typeof p.baseUrl === 'string' ? p.baseUrl : undefined,
        overrides: p.overrides && typeof p.overrides === 'object' ? (p.overrides as never) : undefined,
        endpoints: Array.isArray(p.endpoints) ? (p.endpoints as never) : undefined,
        notes: typeof p.notes === 'string' ? p.notes : undefined,
      }),
    }
  } catch (err) {
    return mapThrown(err)
  }
}

function handleProviderUpdateCredential(payload: unknown, ctx: RpcContext): RpcResult {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.adminNode)
  if (denied) return denied
  const p = asRecord(payload)
  const id = String(p.id ?? '')
  const updated = ctx.providers.updateCredential(id, {
    name: typeof p.name === 'string' ? p.name : undefined,
    secret: typeof p.secret === 'string' ? p.secret : undefined,
    secretEnv: typeof p.secretEnv === 'string' ? p.secretEnv : undefined,
    baseUrl: typeof p.baseUrl === 'string' ? p.baseUrl : undefined,
    overrides: p.overrides && typeof p.overrides === 'object' ? (p.overrides as never) : undefined,
    endpoints: p.endpoints === null ? null : Array.isArray(p.endpoints) ? (p.endpoints as never) : undefined,
    notes: typeof p.notes === 'string' ? p.notes : undefined,
    sortOrder: typeof p.sortOrder === 'number' ? p.sortOrder : undefined,
  })
  if (!updated) return { error: { code: 'not_found', message: 'credential not found' } }
  return { result: updated }
}

function handleProviderDeleteCredential(payload: unknown, ctx: RpcContext): RpcResult {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.adminNode)
  if (denied) return denied
  const p = asRecord(payload)
  const ok = ctx.providers.deleteCredential(String(p.id ?? ''))
  if (!ok) return { error: { code: 'not_found', message: 'credential not found' } }
  return { result: { ok: true } }
}

function handleProviderListBindings(ctx: RpcContext): RpcResult {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.readEnvironment)
  if (denied) return denied
  return { result: ctx.providers.listBindings() }
}

function handleProviderSetBinding(payload: unknown, ctx: RpcContext): RpcResult {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.adminNode)
  if (denied) return denied
  const p = asRecord(payload)
  const binding = p as unknown as ConsumerBinding
  if (!binding.consumer || !binding.credentialId) {
    return { error: { code: 'invalid_argument', message: 'consumer and credentialId required' } }
  }
  ctx.providers.setBinding(binding)
  return { result: { ok: true } }
}

function handleProviderClearBinding(payload: unknown, ctx: RpcContext): RpcResult {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.adminNode)
  if (denied) return denied
  const p = asRecord(payload)
  ctx.providers.clearBinding(String(p.consumer ?? '') as ConsumerId)
  return { result: { ok: true } }
}

function handleProviderListCustomPlatforms(ctx: RpcContext): RpcResult {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.readEnvironment)
  if (denied) return denied
  return { result: ctx.providers.listCustomPlatforms() }
}

function handleProviderUpsertCustomPlatform(payload: unknown, ctx: RpcContext): RpcResult {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.adminNode)
  if (denied) return denied
  const def = asRecord(payload) as unknown as Platform
  if (!def?.id) return { error: { code: 'invalid_argument', message: 'platform id required' } }
  return { result: ctx.providers.upsertCustomPlatform(def) }
}

function handleProviderDeleteCustomPlatform(payload: unknown, ctx: RpcContext): RpcResult {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.adminNode)
  if (denied) return denied
  const p = asRecord(payload)
  const ok = ctx.providers.deleteCustomPlatform(String(p.id ?? ''))
  if (!ok) return { error: { code: 'not_found', message: 'custom platform not found' } }
  return { result: { ok: true } }
}

function handleProviderExportBundle(ctx: RpcContext): RpcResult {
  // Secrets leave the node only for authenticated admin (desktop pull).
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.adminNode)
  if (denied) return denied
  return { result: ctx.providers.exportBundle() }
}

async function handleProviderListModels(payload: unknown, ctx: RpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.readEnvironment)
  if (denied) return denied
  const p = asRecord(payload)
  const harness = String(p.harness ?? p.harnessId ?? 'claude')
  const apiProviderId =
    typeof p.apiProviderId === 'string' && p.apiProviderId.trim() ? p.apiProviderId.trim() : null
  const options = {
    experimentalClaudeOpenAiChatEnabled:
      hostAgentSettings(ctx).experimentalClaudeOpenAiChatEnabled,
  }
  const force = p.force === true
  if (ctx.providers && ctx.hooks.listLiveHarnessModels) {
    const live = await ctx.hooks.listLiveHarnessModels({
      store: ctx.providers,
      harness,
      apiProviderId,
      harnesses: ctx.harnesses,
      options,
      force,
    })
    if (Array.isArray(live) && live.length > 0) return { result: live }
  }
  return {
    result: ctx.hooks.listHarnessModels(ctx.providers, harness, apiProviderId, options),
  }
}

function handleProviderImportBundle(payload: unknown, ctx: RpcContext): RpcResult {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.adminNode)
  if (denied) return denied
  const p = asRecord(payload)
  const bundle = p.bundle && typeof p.bundle === 'object' ? (p.bundle as never) : (p as never)
  const replaceAll = p.replaceAll === true
  try {
    return { result: ctx.providers.importBundle(bundle, { replaceAll }) }
  } catch (err) {
    return mapThrown(err)
  }
}

async function handleDescriptor(ctx: HostRpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.readEnvironment)
  if (denied) return denied
  // Enabled + ready catalog entries only. A bundled SDK or PATH binary does
  // not advertise a harness the administrator has not enabled; `harness enable`
  // is what records that intent and can still bind the SDK binary. Simulated
  // test mode pre-marks the catalog ready.
  const harnessIds = ctx.harnesses ? [...ctx.harnesses.readySessionHarnessIds()] : []
  let cliVersion: string | undefined
  try {
    cliVersion = ctx.hooks.resolveReleaseVersion()
  } catch {
    cliVersion = process.env.SUPERONE_CLI_VERSION?.trim() || undefined
  }

  const descriptor: ExecutionEnvironmentDescriptor = {
    environmentId: ctx.identity.environmentId,
    ...(ctx.identity.aliases?.length ? { environmentAliases: [...ctx.identity.aliases] } : {}),
    label: ctx.identity.label,
    platform: { os: mapOs(), arch: arch() },
    nodeVersion: process.version,
    cliVersion,
    protocolVersion: PROTOCOL_GENERATION.current,
    // Host policy flags plus every method its ports and extensions serve.
    capabilities: {
      ...ctx.capabilities,
      ...(serves(ctx, 'session.transcriptWindow') ? { transcriptWindowHeader: true as const } : {}),
      harnessIds,
      methods: [...SHARED_RPC_METHODS].filter((method) => serves(ctx, method)).concat([...ctx.extensionMethods ?? []]).sort(),
      offered: offeredRows(ctx),
    },
    generations: {
      protocol: { ...PROTOCOL_GENERATION },
      databaseSchema: { ...DATABASE_SCHEMA_GENERATION },
    },
    nodePublicKeyFingerprint: ctx.identity.publicKeyFingerprint,
    ...(ctx.artifacts ? { syncRoot: ctx.artifacts.syncRoot } : {}),
    machine: await getMachineInfo(),
  }
  const members = meshMembersForDescriptor(ctx, descriptor.capabilities.offered)
  if (members) descriptor.members = members
  return { result: descriptor }
}

function offeredRows(ctx: HostRpcContext) {
  return deriveOffered({
    methods: [...SHARED_RPC_METHODS].filter((method) => serves(ctx, method)).concat([...ctx.extensionMethods ?? []]),
    probes: ctx.hooks.hostProbes?.() ?? defaultHostProbes(),
    disabled: ctx.hooks.disabledCapabilities?.(),
  })
}

/** Capability ids this host offers now, as its descriptor lists them. */
export function hostOfferedCapabilities(ctx: Omit<HostRpcContext, 'client' | 'streams' | 'requestId' | 'idempotencyKey'>): string[] {
  return offeredRows(ctx as HostRpcContext).filter((row) => row.state === 'available').map((row) => row.id)
}

function meshMembersForDescriptor(
  ctx: HostRpcContext,
  offered?: readonly { id: string; state: 'available' | 'unavailable' }[],
): MeshDescriptorMember[] | undefined {
  if (ctx.hooks.experimentalMeshEnabled?.() !== true || !ctx.mesh) return undefined
  const status = ctx.mesh.roster()
  if (!status || typeof status !== 'object') return undefined
  const body = status as { inMesh?: unknown; members?: unknown }
  if (body.inMesh !== true || !Array.isArray(body.members)) return undefined
  const caller = ctx.client.meshFingerprint ?? ctx.client.devicePublicKeyFingerprint
  const listed = ctx.mesh.listGrants()
  const rawGrants = Array.isArray(listed)
    ? listed
    : listed && typeof listed === 'object' && Array.isArray((listed as { grants?: unknown }).grants)
      ? (listed as { grants: unknown[] }).grants
      : []
  const stored = rawGrants.flatMap((grant) => {
    if (!grant || typeof grant !== 'object') return []
    const capability = (grant as { capability?: unknown }).capability
    if (typeof capability !== 'string') return []
    const memberFingerprint = (grant as { memberFingerprint?: unknown }).memberFingerprint
    const originMember = (grant as { originMember?: unknown }).originMember
    return [{
      capability,
      ...(typeof memberFingerprint === 'string' ? { memberFingerprint } : {}),
      ...(typeof originMember === 'string' && originMember ? { originMember } : {}),
    }]
  })
  // What the caller holds is what this host enforces: its role and this host's limits included.
  const held = ctx.mesh.grantsFor
    ? [
        ...ctx.mesh.grantsFor(caller).map((grant) => ({ capability: grant.capability, memberFingerprint: caller })),
        ...(ctx.mesh.passedOnTo?.(caller) ?? []).map((grant) => ({ capability: grant.capability, memberFingerprint: caller, originMember: grant.originMember })),
      ]
    : null
  const grants = held ? [...stored.filter((grant) => grant.memberFingerprint !== caller), ...held] : stored
  const members = body.members.flatMap((member) => {
    if (!member || typeof member !== 'object') return []
    const row = member as { environmentId?: unknown; name?: unknown; kind?: unknown; key?: unknown; offered?: unknown }
    if (typeof row.environmentId !== 'string' || typeof row.name !== 'string' || typeof row.kind !== 'string' || typeof row.key !== 'string') return []
    const rowOffered = Array.isArray(row.offered) ? row.offered.filter((item): item is string => typeof item === 'string') : undefined
    return [{
      environmentId: row.environmentId,
      name: row.name,
      kind: row.kind,
      key: row.key,
      ...(rowOffered ? { offered: rowOffered } : {}),
    }]
  })
  const hostOffered = offered ? offered.filter((row) => row.state === 'available').map((row) => row.id) : undefined
  return meshDescriptorMembers({
    members,
    grants,
    hostKey: ctx.identity.publicKeyFingerprint,
    ...(hostOffered ? { hostOffered } : {}),
    callerKey: caller,
  })
}

function handleHarnessList(ctx: RpcContext): RpcResult {
  // Administrative catalog (§13.6). Until a dedicated harness:read scope exists,
  // require node:admin — not ordinary environment:read.
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.adminNode)
  if (denied) return denied
  // Secrets never appear on HarnessInstallationStatus (redacted at manager boundary).
  return { result: ctx.harnesses.list() }
}

function handleHarnessShow(payload: unknown, ctx: RpcContext): RpcResult {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.adminNode)
  if (denied) return denied
  const p = asRecord(payload)
  const id = typeof p.harnessId === 'string' ? p.harnessId : typeof p.id === 'string' ? p.id : ''
  if (!isNodeHarnessId(id)) {
    return { error: { code: 'invalid_argument', message: `unknown harnessId: ${id}` } }
  }
  // Stage 1: same contract as list entry; show details (last probe, install path)
  // land with the CLI surface in the next slice.
  return { result: ctx.harnesses.get(id) }
}

/** Probe harness runtime/auth and promote needs_auth → ready when satisfied. */
function handleHarnessProbe(payload: unknown, ctx: RpcContext): RpcResult {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.adminNode)
  if (denied) return denied
  const p = asRecord(payload)
  const id = typeof p.harnessId === 'string' ? p.harnessId : typeof p.id === 'string' ? p.id : ''
  if (!isNodeHarnessId(id)) {
    return { error: { code: 'invalid_argument', message: `unknown harnessId: ${id}` } }
  }
  const before = advertisedHarnessKey(ctx)
  try {
    const result = ctx.hooks.probeHarnessReadiness(ctx.harnesses, id, ctx.providers ?? null)
    publishHarnessCatalogIfChanged(ctx, before)
    return { result: { ...result, status: ctx.harnesses.get(id) } }
  } catch (err) {
    return mapThrown(err)
  }
}

/** Enable a harness (desktop product path — auto SDK/host binary or offline artifact). */
async function handleHarnessEnable(payload: unknown, ctx: RpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.adminNode)
  if (denied) return denied
  const p = asRecord(payload)
  const id = typeof p.harnessId === 'string' ? p.harnessId : typeof p.id === 'string' ? p.id : ''
  if (!isNodeHarnessId(id)) {
    return { error: { code: 'invalid_argument', message: `unknown harnessId: ${id}` } }
  }
  const before = advertisedHarnessKey(ctx)
  try {
    const args = Array.isArray(p.args)
      ? p.args.filter((a): a is string => typeof a === 'string')
      : undefined
    const status = await ctx.hooks.enableHarness(
      ctx.harnesses,
      {
        harnessId: id,
        artifactPath: typeof p.artifactPath === 'string' ? p.artifactPath : undefined,
        command: typeof p.command === 'string' ? p.command : undefined,
        serverUrl: typeof p.serverUrl === 'string' ? p.serverUrl : undefined,
        args,
      },
      ctx.providers ?? null,
    )
    publishHarnessCatalogIfChanged(ctx, before)
    return { result: status }
  } catch (err) {
    return mapThrown(err)
  }
}

function handleHarnessDisable(payload: unknown, ctx: RpcContext): RpcResult {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.adminNode)
  if (denied) return denied
  const p = asRecord(payload)
  const id = typeof p.harnessId === 'string' ? p.harnessId : typeof p.id === 'string' ? p.id : ''
  if (!isNodeHarnessId(id)) {
    return { error: { code: 'invalid_argument', message: `unknown harnessId: ${id}` } }
  }
  const before = advertisedHarnessKey(ctx)
  try {
    const status = ctx.hooks.disableHarness(ctx.harnesses, id)
    publishHarnessCatalogIfChanged(ctx, before)
    return { result: status }
  } catch (err) {
    return mapThrown(err)
  }
}

/** Advertised harness ids before a catalog mutation, when this host can publish. */
function advertisedHarnessKey(ctx: RpcContext): string | null {
  if (!ctx.events || !ctx.harnesses) return null
  return harnessAdvertisementKey(ctx.harnesses.readySessionHarnessIds())
}

/**
 * Tell connected controllers the advertised set changed. A no-op probe or an
 * enable that stays unready does not append. A failed append does not fail
 * the mutation the caller already committed.
 */
function publishHarnessCatalogIfChanged(ctx: RpcContext, before: string | null): void {
  if (!ctx.events || !ctx.harnesses || before == null) return
  const harnessIds = [...ctx.harnesses.readySessionHarnessIds()]
  if (harnessAdvertisementKey(harnessIds) === before) return
  try {
    ctx.events.append({
      aggregateType: 'environment',
      aggregateId: ctx.identity.environmentId,
      eventType: HARNESS_CATALOG_CHANGED,
      payload: { harnessIds },
      causationRequestId: ctx.requestId,
    })
  } catch {
    // The next connect reads environment.descriptor.
  }
}

function handleHealth(ctx: RpcContext): RpcResult {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.readEnvironment)
  if (denied) return denied
  return {
    result: {
      ok: true,
      environmentId: ctx.identity.environmentId,
      uptimeMs: Date.now() - ctx.startedAt,
      processUptimeSec: uptime(),
    },
  }
}

/** Free memory for scheduling. A CPU percent is one sample, and only when asked. */
async function handleStatus(payload: unknown, ctx: HostRpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.readEnvironment)
  if (denied) return denied
  const live = readLiveStatus()
  const sample = payload !== null && typeof payload === 'object' && (payload as { sampleCpu?: unknown }).sampleCpu === true
  if (!sample) return { result: live }
  const cpuPercent = await sampleCpuPercent()
  return { result: cpuPercent == null ? live : { ...live, cpuPercent } }
}

async function handleUsage(payload: unknown, ctx: RpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.readEnvironment)
  if (denied) return denied
  const accounts = await readSubscriptionUsage({
    claudeAccounts: await ctx.subscriptionUsage?.claudeAccounts?.(),
    codexAccounts: await ctx.subscriptionUsage?.codexAccounts?.(),
    force: (payload as { force?: unknown } | null)?.force === true,
    log: ctx.subscriptionUsage?.log,
  })
  return { result: { accounts } satisfies EnvironmentUsageReport }
}

async function handleSystemInfo(ctx: RpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.readEnvironment)
  if (denied) return denied
  const sandbox = await probeSandboxRpc(ctx.hooks.pathReady)
  return {
    result: {
      environmentId: ctx.identity.environmentId,
      hostname: hostname(),
      platform: mapOs(),
      arch: arch(),
      nodeVersion: process.version,
      cpus: cpus().length,
      totalMemoryBytes: totalmem(),
      freeMemoryBytes: freemem(),
      bindingHash: ctx.identity.bindingHash,
      sandbox: {
        ok: sandbox.ok,
        supportLevel: sandbox.supportLevel,
        platform: sandbox.platform,
        defaultMode: sandbox.defaultMode,
        bwrap: sandbox.bwrap,
        socat: sandbox.socat,
        missing: sandbox.missing,
        ...(sandbox.installHint ? { installHint: sandbox.installHint } : {}),
        ...(sandbox.unsupportedReason
          ? { unsupportedReason: sandbox.unsupportedReason }
          : {}),
      },
    },
  }
}

/** The host's agent settings: its own when it keeps them elsewhere, its config file otherwise. */
function hostAgentSettings(ctx: RpcContext): NodeAgentSettings {
  return ctx.agentSettings ? ctx.agentSettings() : loadNodeAgentSettings(ctx.settingsConfigPath)
}

function handleSettingsGet(ctx: RpcContext): RpcResult {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.readEnvironment)
  if (denied) return denied
  try {
    const settings = hostAgentSettings(ctx)
    return { result: { settings } }
  } catch (err) {
    return mapThrown(err)
  }
}

function handleSettingsPatch(payload: unknown, ctx: RpcContext): RpcResult {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.adminNode)
  if (denied) return denied
  const p = asRecord(payload)
  const rawPatch = p.patch && typeof p.patch === 'object' ? p.patch : p
  try {
    const settings = patchNodeAgentSettings(
      ctx.settingsConfigPath,
      rawPatch as NodeAgentSettingsPatch,
    )
    return { result: { settings } }
  } catch (err) {
    return mapThrown(err)
  }
}

async function handleSandboxProbe(ctx: RpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.readEnvironment)
  if (denied) return denied
  try {
    return { result: await probeSandboxRpc(ctx.hooks.pathReady) }
  } catch (err) {
    return mapThrown(err)
  }
}

function handleProjectList(ctx: RpcContext): RpcResult {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.readProject)
  if (denied) return denied
  return { result: ctx.projects.list() }
}

function handleProjectGet(payload: unknown, ctx: RpcContext): RpcResult {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.readProject)
  if (denied) return denied
  const p = asRecord(payload)
  const projectId = String(p.projectId ?? '')
  return { result: ctx.projects.get(projectId) }
}

/**
 * Normalize a host path on **this node**:
 * - `~` / `~/…` → this principal's home (desktop must not expand remote `~`)
 * - relative (`./…`, `../…`, bare segment) → absolute via `path.resolve` against
 *   the node process cwd (shell-style)
 * - absolute paths stay absolute
 */
function expandHostPath(path: string): string {
  const trimmed = path.trim()
  if (!trimmed) return trimmed
  if (trimmed === '~') return homedir()
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return pathResolve(pathJoin(homedir(), trimmed.slice(2)))
  }
  // Relative and absolute both become a single absolute form the FS can use.
  return pathResolve(trimmed)
}

function handleProjectOpen(payload: unknown, ctx: RpcContext): RpcResult {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.manageProject)
  if (denied) return denied
  const p = asRecord(payload)
  const path = expandHostPath(String(p.path ?? ''))
  if (!path) {
    return { error: { code: 'invalid_argument', message: 'path is required' } }
  }
  if (ctx.client.mesh === true && ctx.mesh?.nodeHome && meshProjectPathRefused(path, ctx.mesh.nodeHome)) {
    return {
      error: {
        code: 'forbidden',
        message: 'node home is not a project',
        details: { reason: 'unavailable' },
      },
    }
  }
  const name = typeof p.name === 'string' ? p.name : undefined
  try {
    // "Create & Add" in the desktop dialog: the user picked a path that does
    // not exist yet and asked for it to be created on this host.
    if (p.createIfMissing === true && !existsSync(path)) {
      mkdirSync(path, { recursive: true })
    }
    return { result: ctx.projects.open(path, name) }
  } catch (err) {
    return mapThrown(err)
  }
}

function handleProjectUpdate(payload: unknown, ctx: RpcContext): RpcResult {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.manageProject)
  if (denied) return denied
  const p = asRecord(payload)
  const projectId = typeof p.projectId === 'string' && p.projectId ? p.projectId : undefined
  const pathRaw = typeof p.path === 'string' && p.path ? expandHostPath(p.path) : undefined
  if (!projectId && !pathRaw) {
    return { error: { code: 'invalid_argument', message: 'projectId or path is required' } }
  }
  const name = typeof p.name === 'string' ? p.name : undefined
  const hostDirs = (raw: unknown): string[] | undefined =>
    Array.isArray(raw)
      ? raw
          .filter((d): d is string => typeof d === 'string' && d.trim().length > 0)
          .map((d) => expandHostPath(d.trim()))
      : undefined
  const extraDirs = hostDirs(p.extraDirs)
  const addExtraDirs = hostDirs(p.addExtraDirs)
  if (ctx.client.mesh === true && ctx.mesh?.nodeHome) {
    const nodeHome = ctx.mesh.nodeHome
    const candidates = [
      ...(pathRaw ? [pathRaw] : []),
      ...(extraDirs ?? []),
      ...(addExtraDirs ?? []),
    ]
    if (candidates.some((dir) => meshProjectPathRefused(dir, nodeHome))) {
      return {
        error: {
          code: 'forbidden',
          message: 'node home is not a project',
          details: { reason: 'unavailable' },
        },
      }
    }
  }
  try {
    const updated = ctx.projects.update({
      projectId,
      path: pathRaw,
      name,
      extraDirs,
      addExtraDirs,
      removeExtraDirs: hostDirs(p.removeExtraDirs),
    })
    if (!updated) {
      return { error: { code: 'not_found', message: 'project not found' } }
    }
    return { result: updated }
  } catch (err) {
    return mapThrown(err)
  }
}

function handleProjectRemove(payload: unknown, ctx: RpcContext): RpcResult {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.manageProject)
  if (denied) return denied
  const p = asRecord(payload)
  const projectId = typeof p.projectId === 'string' && p.projectId ? p.projectId : undefined
  const pathRaw = typeof p.path === 'string' && p.path ? expandHostPath(p.path) : undefined
  if (!projectId && !pathRaw) {
    return { error: { code: 'invalid_argument', message: 'projectId or path is required' } }
  }
  try {
    const removed = ctx.projects.remove({ projectId, path: pathRaw })
    if (!removed) {
      return { error: { code: 'not_found', message: 'project not found' } }
    }
    return { result: removed }
  } catch (err) {
    return mapThrown(err)
  }
}

function handleFsListDir(payload: unknown, ctx: RpcContext): RpcResult {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.readWorkspace)
  if (denied) return denied
  const p = asRecord(payload)
  const raw = String(p.path ?? '')
  if (!raw || raw.includes('\0')) {
    return { error: { code: 'invalid_argument', message: 'path is required' } }
  }
  try {
    const resolved = expandHostPath(raw)
    if (ctx.client.mesh === true && ctx.mesh?.nodeHome) {
      const homeAbs = pathResolve(ctx.mesh.nodeHome)
      const targetAbs = pathResolve(resolved)
      if (targetAbs === homeAbs || targetAbs.startsWith(`${homeAbs}${sep}`)) {
        return { error: { code: 'forbidden', message: 'node home is not accessible', details: { reason: 'unavailable' } } }
      }
    }
    if (!existsSync(resolved)) {
      return { error: { code: 'not_found', message: 'path not found' } }
    }
    if (!statSync(resolved).isDirectory()) {
      return { error: { code: 'invalid_argument', message: 'not a directory' } }
    }
    const nodeHome = ctx.client.mesh === true ? ctx.mesh?.nodeHome : undefined
    const entries = readdirSync(resolved, { withFileTypes: true })
      .filter((ent) => ent.isDirectory() && !ent.name.startsWith('.'))
      .map((ent) => ({
        name: ent.name,
        path: pathJoin(resolved, ent.name),
        type: 'directory' as const,
      }))
      .filter((ent) => !nodeHome || pathResolve(ent.path) !== pathResolve(nodeHome))
      .sort((a, b) => a.name.localeCompare(b.name))
    return { result: { path: resolved, entries } }
  } catch (err) {
    return mapThrown(err)
  }
}

/** Keep worktree file reads/writes under the original project identity. */
async function workspaceFsForCwd(ctx: RpcContext, payload: Record<string, unknown>) {
  if (payload.cwd === undefined) return ctx.workspaceFs
  if (typeof payload.cwd !== 'string' || !isAbsolute(payload.cwd)
    || !await isAllowedSessionCwd(ctx, String(payload.projectId ?? ''), payload.cwd)) {
    throw Object.assign(new Error('cwd is not a checkout of this project'), { code: 'invalid_argument' })
  }
  if (!ctx.workspaceFs.atRoot) {
    throw Object.assign(new Error('worktree file operations are not supported'), { code: 'unsupported' })
  }
  return ctx.workspaceFs.atRoot(String(payload.projectId ?? ''), payload.cwd)
}

/** Also negotiates checkout-aware file operations with older controllers/nodes. */
async function handleWorkspaceResolveCwd(payload: unknown, ctx: RpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.readWorkspace)
  if (denied) return denied
  const p = asRecord(payload)
  try {
    if (typeof p.cwd !== 'string' || !p.cwd) {
      throw Object.assign(new Error('cwd is required'), { code: 'invalid_argument' })
    }
    await workspaceFsForCwd(ctx, p)
    return { result: { cwd: pathResolve(p.cwd) } }
  } catch (err) {
    return mapThrown(err)
  }
}

async function handleWorkspaceListDir(payload: unknown, ctx: RpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.readWorkspace)
  if (denied) return denied
  const p = asRecord(payload)
  try {
    const fs = await workspaceFsForCwd(ctx, p)
    return {
      result: fs.listDir(String(p.projectId ?? ''), String(p.relativePath ?? '.')),
    }
  } catch (err) {
    return mapThrown(err)
  }
}

async function handleWorkspaceListFiles(payload: unknown, ctx: RpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.readWorkspace)
  if (denied) return denied
  const p = asRecord(payload)
  try {
    const fs = await workspaceFsForCwd(ctx, p)
    return {
      result: {
        files: fs.listFiles(String(p.projectId ?? ''), {
          relativePath: typeof p.relativePath === 'string' ? p.relativePath : undefined,
          maxDepth: typeof p.maxDepth === 'number' ? p.maxDepth : undefined,
          maxFiles: typeof p.maxFiles === 'number' ? p.maxFiles : undefined,
        }),
      },
    }
  } catch (err) {
    return mapThrown(err)
  }
}

async function handleWorkspaceListSkills(payload: unknown, ctx: RpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.readWorkspace)
  if (denied) return denied
  const p = asRecord(payload)
  try {
    const fs = await workspaceFsForCwd(ctx, p)
    return {
      result: fs.listSkillsAndCommands(String(p.projectId ?? '')),
    }
  } catch (err) {
    return mapThrown(err)
  }
}

/** Blob ids one conditional `workspace.readFile` may list. */
const MAX_IF_NONE_MATCH = 16

async function handleWorkspaceReadFile(payload: unknown, ctx: RpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.readWorkspace)
  if (denied) return denied
  const p = asRecord(payload)
  try {
    const fs = await workspaceFsForCwd(ctx, p)
    return {
      result: fs.readFile(String(p.projectId ?? ''), String(p.relativePath ?? ''), {
        offset: typeof p.offset === 'number' ? p.offset : undefined,
        limit: typeof p.limit === 'number' ? p.limit : undefined,
        ifNoneMatch: Array.isArray(p.ifNoneMatch)
          ? p.ifNoneMatch.filter((oid): oid is string => typeof oid === 'string').slice(0, MAX_IF_NONE_MATCH)
          : undefined,
      }),
    }
  } catch (err) {
    return mapThrown(err)
  }
}

async function handleWorkspaceWriteFile(payload: unknown, ctx: RpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.writeWorkspace)
  if (denied) return denied
  const p = asRecord(payload)
  const raw = typeof p.content === 'string' ? p.content : String(p.content ?? '')
  const encoding = p.encoding === 'base64' ? 'base64' : 'utf8'
  let content: string | Buffer = raw
  if (encoding === 'base64') {
    // Buffer.from is permissive; reject non-alphabet / bad padding first.
    if (raw.length > 0 && !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(raw)) {
      return { error: { code: 'invalid_argument', message: 'invalid base64 content' } }
    }
    content = Buffer.from(raw, 'base64')
  }
  const bytes = Buffer.isBuffer(content) ? content.length : Buffer.byteLength(content, 'utf8')
  if (bytes > 10 * 1024 * 1024) {
    return { error: { code: 'invalid_argument', message: 'write payload exceeds 10 MiB' } }
  }
  try {
    const fs = await workspaceFsForCwd(ctx, p)
    return {
      result: fs.writeFile(
        String(p.projectId ?? ''),
        String(p.relativePath ?? ''),
        content,
        typeof p.expectedHash === 'string' ? p.expectedHash : undefined,
      ),
    }
  } catch (err) {
    return mapThrown(err)
  }
}

async function handleWorkspaceSearch(payload: unknown, ctx: RpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.readWorkspace)
  if (denied) return denied
  const p = asRecord(payload)
  try {
    const fs = await workspaceFsForCwd(ctx, p)
    return {
      result: fs.search(
        String(p.projectId ?? ''),
        String(p.query ?? ''),
        typeof p.relativePath === 'string' ? p.relativePath : undefined,
      ),
    }
  } catch (err) {
    return mapThrown(err)
  }
}

async function handleWorkspaceRename(payload: unknown, ctx: RpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.writeWorkspace)
  if (denied) return denied
  const p = asRecord(payload)
  try {
    const fs = await workspaceFsForCwd(ctx, p)
    return {
      result: fs.rename(
        String(p.projectId ?? ''),
        String(p.relativePath ?? ''),
        String(p.newName ?? ''),
      ),
    }
  } catch (err) {
    return mapThrown(err)
  }
}

async function handleWorkspaceMove(payload: unknown, ctx: RpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.writeWorkspace)
  if (denied) return denied
  const p = asRecord(payload)
  try {
    const fs = await workspaceFsForCwd(ctx, p)
    return {
      result: fs.move(
        String(p.projectId ?? ''),
        String(p.fromPath ?? p.srcRelativePath ?? ''),
        String(p.destDirPath ?? p.destDirRelativePath ?? '.'),
      ),
    }
  } catch (err) {
    return mapThrown(err)
  }
}

async function handleWorkspaceDelete(payload: unknown, ctx: RpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.writeWorkspace)
  if (denied) return denied
  const p = asRecord(payload)
  try {
    const fs = await workspaceFsForCwd(ctx, p)
    return {
      result: fs.delete(
        String(p.projectId ?? ''),
        String(p.relativePath ?? ''),
      ),
    }
  } catch (err) {
    return mapThrown(err)
  }
}

async function handleWorkspaceMkdir(payload: unknown, ctx: RpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.writeWorkspace)
  if (denied) return denied
  const p = asRecord(payload)
  try {
    const fs = await workspaceFsForCwd(ctx, p)
    return {
      result: fs.mkdir(
        String(p.projectId ?? ''),
        String(p.relativePath ?? ''),
      ),
    }
  } catch (err) {
    return mapThrown(err)
  }
}

function handleWorkspaceWatchStart(payload: unknown, ctx: RpcContext): RpcResult {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.readWorkspace)
  if (denied) return denied
  const p = asRecord(payload)
  try {
    const events: Array<{ path: string; type: string }> = []
    const { watchId, cancel } = ctx.workspaceWatch.subscribe(
      String(p.projectId ?? ''),
      String(p.relativePath ?? '.'),
      (ev) => {
        events.push(ev)
        if (events.length > 500) events.shift()
      },
      ctx.client.clientSessionId,
    )
    watchBuffers.set(watchId, { events, cancel, owner: ctx.client.clientSessionId })
    return { result: { watchId } }
  } catch (err) {
    return mapThrown(err)
  }
}

function handleWorkspaceWatchPoll(payload: unknown, ctx: RpcContext): RpcResult {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.readWorkspace)
  if (denied) return denied
  const p = asRecord(payload)
  const watchId = String(p.watchId ?? '')
  const buf = watchBuffers.get(watchId)
  if (!buf || buf.owner !== ctx.client.clientSessionId) {
    return { error: { code: 'not_found', message: 'watch not found' } }
  }
  const events = buf.events.splice(0, buf.events.length)
  return { result: { events } }
}

function handleWorkspaceWatchStop(payload: unknown, ctx: RpcContext): RpcResult {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.readWorkspace)
  if (denied) return denied
  const p = asRecord(payload)
  const watchId = String(p.watchId ?? '')
  const buf = watchBuffers.get(watchId)
  if (buf && buf.owner === ctx.client.clientSessionId) {
    buf.cancel()
    watchBuffers.delete(watchId)
  }
  return { result: { ok: true } }
}

function handleWorkspaceTailWatchStart(payload: unknown, ctx: RpcContext): RpcResult {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.readWorkspace)
  if (denied) return denied
  const p = asRecord(payload)
  try {
    const offset = typeof p.offset === 'number' ? p.offset : undefined
    const absolutePath = typeof p.absolutePath === 'string' ? p.absolutePath : undefined
    return {
      result: ctx.workspaceTailWatch.start(String(p.projectId ?? ''), String(p.relativePath ?? ''), {
        offset,
        ownerClientId: ctx.client.clientSessionId,
        ...(absolutePath ? { absolutePath } : {}),
      }),
    }
  } catch (err) {
    return mapThrown(err)
  }
}

function handleWorkspaceTailWatchPoll(payload: unknown, ctx: RpcContext): RpcResult {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.readWorkspace)
  if (denied) return denied
  const p = asRecord(payload)
  try {
    return {
      result: ctx.workspaceTailWatch.poll(String(p.watchId ?? ''), ctx.client.clientSessionId),
    }
  } catch (err) {
    return mapThrown(err)
  }
}

function handleWorkspaceTailWatchStop(payload: unknown, ctx: RpcContext): RpcResult {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.readWorkspace)
  if (denied) return denied
  const p = asRecord(payload)
  try {
    return {
      result: ctx.workspaceTailWatch.stop(String(p.watchId ?? ''), ctx.client.clientSessionId),
    }
  } catch (err) {
    return mapThrown(err)
  }
}

async function handleGitStatus(payload: unknown, ctx: RpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.readWorkspace)
  if (denied) return denied
  const p = asRecord(payload)
  try {
    const projectId = String(p.projectId ?? '')
    const cwd = typeof p.cwd === 'string' ? p.cwd : null
    if (p.divergence === true) return { result: await ctx.workspaceGit.statusAt(projectId, cwd, { divergence: true }) }
    return {
      result: cwd
        ? await ctx.workspaceGit.statusAt(projectId, cwd)
        : await ctx.workspaceGit.status(projectId),
    }
  } catch (err) {
    return mapThrown(err)
  }
}

async function handleGitHeadWatchStart(payload: unknown, ctx: RpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.readWorkspace)
  if (denied) return denied
  const p = asRecord(payload)
  try {
    const projectId = String(p.projectId ?? '')
    const cwd = typeof p.cwd === 'string' ? p.cwd : null
    const target = await ctx.workspaceGit.resolveHeadTarget?.(projectId, cwd)
    if (!target) return { result: null }

    const watchId = crypto.randomUUID()
    let timer: ReturnType<typeof setTimeout> | null = null
    let watcher: FSWatcher | null = null
    const entry = {
      changed: false,
      closed: false,
      waiters: [] as Array<(res: { changed: boolean; closed?: boolean }) => void>,
      owner: ctx.client.clientSessionId,
      cancel: () => {
        entry.closed = true
        if (timer) {
          clearTimeout(timer)
          timer = null
        }
        if (watcher) {
          watcher.close()
          watcher = null
        }
        const pending = entry.waiters.splice(0, entry.waiters.length)
        for (const resolve of pending) resolve({ changed: false, closed: true })
      },
    }

    watcher = watch(target.dir, { recursive: false }, (_eventType, filename) => {
      if (filename && String(filename) !== target.file) return
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => {
        timer = null
        if (entry.closed) return
        if (entry.waiters.length > 0) {
          const pending = entry.waiters.splice(0, entry.waiters.length)
          for (const resolve of pending) resolve({ changed: true })
        } else {
          entry.changed = true
        }
      }, 100)
    })
    watcher.on('error', () => entry.cancel())
    headWatchBuffers.set(watchId, entry)
    return { result: { watchId } }
  } catch (err) {
    return mapThrown(err)
  }
}

async function handleGitHeadWatchWait(payload: unknown, ctx: RpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.readWorkspace)
  if (denied) return denied
  const p = asRecord(payload)
  const watchId = String(p.watchId ?? '')
  const buf = headWatchBuffers.get(watchId)
  if (!buf || buf.owner !== ctx.client.clientSessionId) {
    return { error: { code: 'not_found', message: 'watch not found' } }
  }
  if (buf.closed) return { result: { changed: false, closed: true } }
  if (buf.changed) {
    buf.changed = false
    return { result: { changed: true } }
  }
  const waitMs = Math.min(Math.max(Number(p.waitMs) || 10_000, 100), 20_000)
  const res = await new Promise<{ changed: boolean; closed?: boolean }>((resolve) => {
    const onDone = (out: { changed: boolean; closed?: boolean }) => {
      clearTimeout(timer)
      resolve(out)
    }
    const timer = setTimeout(() => {
      const idx = buf.waiters.indexOf(onDone)
      if (idx >= 0) buf.waiters.splice(idx, 1)
      resolve({ changed: false })
    }, waitMs)
    buf.waiters.push(onDone)
  })
  return { result: res }
}

function handleGitHeadWatchStop(payload: unknown, ctx: RpcContext): RpcResult {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.readWorkspace)
  if (denied) return denied
  const p = asRecord(payload)
  const watchId = String(p.watchId ?? '')
  const buf = headWatchBuffers.get(watchId)
  if (buf && buf.owner === ctx.client.clientSessionId) {
    buf.cancel()
    headWatchBuffers.delete(watchId)
  }
  return { result: { ok: true } }
}

async function handleGitDiff(payload: unknown, ctx: RpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.readWorkspace)
  if (denied) return denied
  const p = asRecord(payload)
  try {
    return {
      result: await ctx.workspaceGit.diff(String(p.projectId ?? ''), {
        cwd: typeof p.cwd === 'string' ? p.cwd : undefined,
        staged: p.staged === true,
        path: typeof p.path === 'string' ? p.path : undefined,
      }),
    }
  } catch (err) {
    return mapThrown(err)
  }
}

async function handleGitBranches(payload: unknown, ctx: RpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.readWorkspace)
  if (denied) return denied
  const p = asRecord(payload)
  try {
    return {
      result: await ctx.workspaceGit.branches(
        String(p.projectId ?? ''),
        typeof p.cwd === 'string' ? p.cwd : null,
      ),
    }
  } catch (err) {
    return mapThrown(err)
  }
}

async function handleGitSwitchBranch(payload: unknown, ctx: RpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.writeWorkspace)
  if (denied) return denied
  const p = asRecord(payload)
  try {
    return {
      result: await ctx.workspaceGit.switchBranch(String(p.projectId ?? ''), String(p.branch ?? ''), {
        create: false,
        absolutePath: typeof p.cwd === 'string' ? p.cwd : null,
      }),
    }
  } catch (err) {
    return mapThrown(err)
  }
}

async function handleGitCreateBranch(payload: unknown, ctx: RpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.writeWorkspace)
  if (denied) return denied
  const p = asRecord(payload)
  try {
    return {
      result: await ctx.workspaceGit.switchBranch(String(p.projectId ?? ''), String(p.branch ?? ''), {
        create: true,
        absolutePath: typeof p.cwd === 'string' ? p.cwd : null,
      }),
    }
  } catch (err) {
    return mapThrown(err)
  }
}

async function handleGitMentionCapabilities(payload: unknown, ctx: RpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.readWorkspace)
  if (denied) return denied
  const p = asRecord(payload)
  try {
    return {
      result: await ctx.workspaceGit.mentionCapabilities(
        String(p.projectId ?? ''),
        typeof p.cwd === 'string' ? p.cwd : null,
      ),
    }
  } catch (err) {
    return mapThrown(err)
  }
}

async function handleGitMentionRefs(payload: unknown, ctx: RpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.readWorkspace)
  if (denied) return denied
  const p = asRecord(payload)
  if (!isGitMentionRefKind(p.kind)) {
    return { error: { code: 'invalid_argument', message: 'kind must be branch | commit | worktree | tag | issue | pr' } }
  }
  try {
    return {
      result: await ctx.workspaceGit.mentionRefs(
        String(p.projectId ?? ''),
        p.kind,
        typeof p.query === 'string' ? p.query : '',
        typeof p.cwd === 'string' ? p.cwd : null,
      ),
    }
  } catch (err) {
    return mapThrown(err)
  }
}

async function handleGitRefStates(payload: unknown, ctx: RpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.readWorkspace)
  if (denied) return denied
  const p = asRecord(payload)
  const rawRefs = Array.isArray(p.refs) ? p.refs : []
  const refs = rawRefs.flatMap((entry) => {
    const item = asRecord(entry)
    if ((item.kind !== 'issue' && item.kind !== 'pr') || typeof item.number !== 'string') return []
    return [{ kind: item.kind as 'issue' | 'pr', number: item.number }]
  })
  try {
    return {
      result: await ctx.workspaceGit.refStates(
        String(p.projectId ?? ''),
        typeof p.repoIdentity === 'string' ? p.repoIdentity : null,
        refs,
        typeof p.cwd === 'string' ? p.cwd : null,
      ),
    }
  } catch (err) {
    return mapThrown(err)
  }
}

async function handleGitWorktrees(payload: unknown, ctx: RpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.readWorkspace)
  if (denied) return denied
  const p = asRecord(payload)
  try {
    return { result: await ctx.workspaceGit.worktrees(String(p.projectId ?? '')) }
  } catch (err) {
    return mapThrown(err)
  }
}

async function handleGitInit(payload: unknown, ctx: RpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.writeWorkspace)
  if (denied) return denied
  const p = asRecord(payload)
  try {
    return { result: await ctx.workspaceGit.init(String(p.projectId ?? '')) }
  } catch (err) {
    return mapThrown(err)
  }
}

async function handleGitFetch(payload: unknown, ctx: RpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.writeWorkspace)
  if (denied) return denied
  const p = asRecord(payload)
  const remote = typeof p.remote === 'string' && p.remote.trim() ? p.remote.trim() : 'origin'
  if (!isGitRemoteName(remote)) return { error: { code: 'invalid_argument', message: 'invalid remote name' } }
  try {
    await ctx.workspaceGit.fetch(String(p.projectId ?? ''), remote)
    return { result: { ok: true } }
  } catch (err) {
    return mapThrown(err)
  }
}

async function handleGitWorktreeActivate(payload: unknown, ctx: RpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.writeWorkspace)
  if (denied) return denied
  const p = asRecord(payload)
  const mode = p.mode === 'attach' || p.mode === 'detach' || p.mode === 'branch' ? p.mode : null
  if (!mode) {
    return { error: { code: 'invalid_argument', message: 'mode must be branch|attach|detach' } }
  }
  const ifExists = p.ifExists === 'recreate-clean' ? 'recreate-clean' : 'fail'
  try {
    return {
      result: await ctx.workspaceGit.activateWorktree(String(p.projectId ?? ''), {
        baseBranch: String(p.baseBranch ?? ''),
        mode,
        branchName: typeof p.branchName === 'string' ? p.branchName : undefined,
        carryLocalChanges: p.carryLocalChanges === true,
        ...(ifExists === 'recreate-clean'
          ? { ifExists, isOccupied: (path: string) => worktreeOccupied(ctx, path) }
          : {}),
      }),
    }
  } catch (err) {
    return mapThrown(err)
  }
}

async function handleGitWorktreeRollback(payload: unknown, ctx: RpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.writeWorkspace)
  if (denied) return denied
  const rollback = ctx.workspaceGit.rollbackWorktree
  if (!rollback) return unsupported('git.worktreeRollback')
  const p = asRecord(payload)
  const projectId = String(p.projectId ?? '').trim()
  const path = typeof p.path === 'string' ? p.path.trim() : ''
  const grantId = typeof p.grantId === 'string' ? p.grantId.trim() : ''
  const branchName = typeof p.branchName === 'string' && p.branchName.trim() ? p.branchName.trim() : undefined
  if (!projectId || !path || !grantId) {
    return { error: { code: 'invalid_argument', message: 'projectId, path and grantId are required' } }
  }
  try {
    await rollback(projectId, {
      path,
      branchName,
      isOccupied: (candidate) => worktreeOccupied(ctx, candidate),
    })
    ctx.idempotency.delete?.(ctx.client.clientSessionId, 'git.worktreeActivate', `collab-wt:${grantId}`)
    return { result: { ok: true, path } }
  } catch (err) {
    return mapThrown(err)
  }
}

async function handleGitWorktreeCheckedOutBranches(payload: unknown, ctx: RpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.readWorkspace)
  if (denied) return denied
  const p = asRecord(payload)
  try {
    return { result: { branches: await ctx.workspaceGit.checkedOutBranches(String(p.projectId ?? '')) } }
  } catch (err) {
    return mapThrown(err)
  }
}

async function handleGitWorktreeAssignBranch(payload: unknown, ctx: RpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.writeWorkspace)
  if (denied) return denied
  const p = asRecord(payload)
  try {
    return {
      result: await ctx.workspaceGit.assignBranch(
        String(p.projectId ?? ''),
        String(p.worktreePath ?? ''),
        String(p.name ?? ''),
      ),
    }
  } catch (err) {
    return mapThrown(err)
  }
}

async function handleGitWorktreeHandoff(payload: unknown, ctx: RpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.writeWorkspace)
  if (denied) return denied
  const p = asRecord(payload)
  try {
    return {
      result: await ctx.workspaceGit.handoffToMain(
        String(p.projectId ?? ''),
        String(p.worktreePath ?? ''),
      ),
    }
  } catch (err) {
    return mapThrown(err)
  }
}

async function handleGitWorktreeHandoffPreview(payload: unknown, ctx: RpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.readWorkspace)
  if (denied) return denied
  const p = asRecord(payload)
  try {
    return {
      result: await ctx.workspaceGit.handoffPreview(
        String(p.projectId ?? ''),
        String(p.worktreePath ?? ''),
      ),
    }
  } catch (err) {
    return mapThrown(err)
  }
}

/** Reads repository content only (like `git.diff`); the bundle lands in the host's temp directory. */
async function handleGitExportBundle(payload: unknown, ctx: RpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.readWorkspace)
  if (denied) return denied
  const p = asRecord(payload)
  try {
    return {
      result: await ctx.workspaceGit.exportBundle(String(p.projectId ?? ''), {
        absolutePath: typeof p.path === 'string' && p.path ? p.path : null,
        ...(typeof p.branch === 'string' && p.branch ? { branch: p.branch } : {}),
        haves: Array.isArray(p.haves) ? p.haves.filter((h): h is string => typeof h === 'string') : [],
        includeWorkingTree: p.includeWorkingTree === true,
      }),
    }
  } catch (err) {
    return mapThrown(err)
  }
}

async function handleGitBranchTips(payload: unknown, ctx: RpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.readWorkspace)
  if (denied) return denied
  try {
    return { result: await ctx.workspaceGit.branchTips(String(asRecord(payload).projectId ?? '')) }
  } catch (err) {
    return mapThrown(err)
  }
}

async function handleGitRemotes(payload: unknown, ctx: RpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.readWorkspace)
  if (denied) return denied
  try {
    return { result: await ctx.workspaceGit.remotes(String(asRecord(payload).projectId ?? '')) }
  } catch (err) {
    return mapThrown(err)
  }
}

/** One remote's remote-tracking branches as of the last fetch; `git.fetch` refreshes them. */
async function handleGitRemoteBranches(payload: unknown, ctx: RpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.readWorkspace)
  if (denied) return denied
  const p = asRecord(payload)
  const remote = typeof p.remote === 'string' ? p.remote : ''
  if (!isGitRemoteName(remote)) return { error: { code: 'invalid_argument', message: 'invalid remote name' } }
  try {
    return { result: await ctx.workspaceGit.remoteBranches(String(p.projectId ?? ''), remote) }
  } catch (err) {
    return mapThrown(err)
  }
}

async function handleGitBundleHaves(payload: unknown, ctx: RpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.readWorkspace)
  if (denied) return denied
  try {
    return { result: await ctx.workspaceGit.bundleHaves(String(asRecord(payload).projectId ?? '')) }
  } catch (err) {
    return mapThrown(err)
  }
}

/** Newest-first page of one branch, so a controller can walk to a shared ancestor. */
async function handleGitRevList(payload: unknown, ctx: RpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.readWorkspace)
  if (denied) return denied
  const p = asRecord(payload)
  const skip = Number(p.skip)
  const maxCount = Number(p.maxCount)
  try {
    return {
      result: await ctx.workspaceGit.revList(
        String(p.projectId ?? ''),
        String(p.branch ?? ''),
        Number.isSafeInteger(skip) ? skip : 0,
        Number.isSafeInteger(maxCount) ? maxCount : 0,
      ),
    }
  } catch (err) {
    return mapThrown(err)
  }
}

/** Which of the offered commits this repository has. */
async function handleGitPresentCommits(payload: unknown, ctx: RpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.readWorkspace)
  if (denied) return denied
  const p = asRecord(payload)
  const commits = Array.isArray(p.commits) ? p.commits.filter((commit): commit is string => typeof commit === 'string') : []
  try {
    return { result: await ctx.workspaceGit.presentCommits(String(p.projectId ?? ''), commits) }
  } catch (err) {
    return mapThrown(err)
  }
}

async function handleGitBranchRelations(payload: unknown, ctx: RpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.readWorkspace)
  if (denied) return denied
  const p = asRecord(payload)
  const items = (Array.isArray(p.items) ? p.items : []).map((item) => {
    const r = asRecord(item)
    return { localName: String(r.localName ?? ''), head: String(r.head ?? '') }
  })
  try {
    return { result: await ctx.workspaceGit.branchRelations(String(p.projectId ?? ''), items) }
  } catch (err) {
    return mapThrown(err)
  }
}

async function handleGitUploadBundle(payload: unknown, ctx: RpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.writeWorkspace)
  if (denied) return denied
  const p = asRecord(payload)
  try {
    return {
      result: await ctx.workspaceGit.uploadBundle(String(p.projectId ?? ''), {
        uploadId: String(p.uploadId ?? ''),
        offset: Number(p.offset),
        chunk: typeof p.chunk === 'string' ? p.chunk : '',
      }),
    }
  } catch (err) {
    return mapThrown(err)
  }
}

async function handleGitApplyIncomingBranch(payload: unknown, ctx: RpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.writeWorkspace)
  if (denied) return denied
  const p = asRecord(payload)
  const upload = p.upload ? asRecord(p.upload) : null
  const upstream = p.upstream ? asRecord(p.upstream) : null
  try {
    return {
      result: await ctx.workspaceGit.applyIncomingBranch(String(p.projectId ?? ''), {
        upload: upload ? { uploadId: String(upload.uploadId ?? ''), size: Number(upload.size) } : null,
        localName: String(p.localName ?? ''),
        head: String(p.head ?? ''),
        snapshot: typeof p.snapshot === 'string' ? p.snapshot : null,
        ...(p.onDiverged === 'overwrite' ? { onDiverged: 'overwrite' as const } : {}),
        ...(p.createOnly === true ? { createOnly: true } : {}),
        ...(upstream && typeof upstream.remote === 'string' && typeof upstream.ref === 'string'
          ? { upstream: { remote: upstream.remote, ref: upstream.ref } }
          : {}),
      }),
    }
  } catch (err) {
    return mapThrown(err)
  }
}

async function handleSessionSetCwd(payload: unknown, ctx: RpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.operateSession)
  if (denied) return denied
  const p = asRecord(payload)
  const sessionId = String(p.sessionId ?? '')
  const cwdRaw = p.cwd
  const cwd =
    cwdRaw === null || cwdRaw === undefined || cwdRaw === ''
      ? null
      : String(cwdRaw)
  if (!sessionId) {
    return { error: { code: 'invalid_argument', message: 'sessionId required' } }
  }
  try {
    const assertControl = () => ctx.leases.assertValid({
      resource: { environmentId: ctx.identity.environmentId, sessionId },
      leaseId: String(p.leaseId ?? ''),
      generation: String(p.generation ?? ''),
      holderClientId: ctx.client.clientSessionId,
    })
    assertControl()
    const session = ctx.sessions.get(sessionId)
    if (!session) {
      return { error: { code: 'not_found', message: 'session not found' } }
    }
    if (cwd !== null) {
      if (!(await isAllowedSessionCwd(ctx, session.projectId, cwd))) {
        return { error: { code: 'invalid_argument', message: 'cwd not allowed for this project' } }
      }
      // The lease may have moved while Git checked the path.
      assertControl()
    }
    return { result: await ctx.sessions.setCwd(sessionId, cwd) }
  } catch (err) {
    return mapThrown(err)
  }
}

/**
 * Patch durable per-session turn defaults (model, effort, permissionMode,
 * sandboxMode, apiProviderId). Only keys present on the payload are updated;
 * null clears a stored default. Applied as session.send fallbacks when the
 * turn omits the corresponding option — so remote chat need not re-send full
 * options every turn.
 */
async function handleSessionPatchSettings(payload: unknown, ctx: RpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.operateSession)
  if (denied) return denied
  const p = asRecord(payload)
  const sessionId = String(p.sessionId ?? '').trim()
  if (!sessionId) {
    return { error: { code: 'invalid_argument', message: 'sessionId required' } }
  }
  try {
    // Always require control lease — permission/sandbox/model changes must not
    // be applied by a second client without holding the session.
    const leaseId = String(p.leaseId ?? '').trim()
    if (!leaseId) {
      return { error: { code: 'invalid_argument', message: 'leaseId required' } }
    }
    ctx.leases.assertValid({
      resource: { environmentId: ctx.identity.environmentId, sessionId },
      leaseId,
      generation: String(p.generation ?? ''),
      holderClientId: ctx.client.clientSessionId,
    })
    const settingsSrc = asRecord(p.settings ?? p)
    const patch = parseSessionSettings(settingsSrc)
    return { result: await ctx.sessions.patchSettings(sessionId, patch) }
  } catch (err) {
    return mapThrown(err)
  }
}

/**
 * Fork a session on this node: clone transcript into a new session, optionally
 * on a freshly activated detached worktree (mode=worktree) or same cwd (local),
 * plus harness SDK/thread fork when providerResume is present.
 */
async function handleSessionFork(payload: unknown, ctx: RpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.operateSession)
  if (denied) return denied
  const p = asRecord(payload)
  const sessionId = String(p.sessionId ?? '').trim()
  if (!sessionId) {
    return { error: { code: 'invalid_argument', message: 'sessionId required' } }
  }
  const mode = p.mode === 'local' ? 'local' : 'worktree'
  if (p.mode !== undefined && p.mode !== 'local' && p.mode !== 'worktree') return { error: { code: 'invalid_argument', message: 'mode must be local|worktree' } }
  const forkFromMessageId =
    typeof p.forkFromMessageId === 'string' && p.forkFromMessageId.trim()
      ? p.forkFromMessageId.trim()
      : undefined

  const source = ctx.sessions.get(sessionId)
  if (!source) {
    return { error: { code: 'not_found', message: 'Source session not found' } }
  }

  const projectRoot = ctx.projects.get(source.projectId)?.path ?? null
  const git = optionalGit(ctx)
  let worktreePath: string | undefined
  let targetCwd: string | null = source.cwd

  try {
    const assertControl = () => ctx.leases.assertValid({ resource: { environmentId: ctx.identity.environmentId, sessionId }, leaseId: String(p.leaseId ?? ''), generation: String(p.generation ?? ''), holderClientId: ctx.client.clientSessionId })
    assertControl()
    if (mode === 'worktree') {
      const writeDenied = requireScopes(ctx.client, OPERATION_SCOPES.writeWorkspace)
      if (writeDenied) return writeDenied
    }
    if (ctx.sessions.forkOnHost) {
      return { result: await ctx.sessions.forkOnHost({ sessionId, mode, forkFromMessageId, carryLocalChanges: p.carryLocalChanges !== false, client: { clientSessionId: ctx.client.clientSessionId }, leaseId: String(p.leaseId ?? ''), generation: String(p.generation ?? '') }) }
    }
    const { hooks } = ctx
    if (!hooks.forkHarnessResume) return unsupported('session.fork')
    if (mode === 'worktree') {
      // writeWorkspace for git worktree create
      const writeDenied = requireScopes(ctx.client, OPERATION_SCOPES.writeWorkspace)
      if (writeDenied) return writeDenied
      if (!git) return unsupported('session.fork (worktree)')
      const wt = await git.activateWorktree(source.projectId, {
        baseBranch: 'HEAD',
        mode: 'detach',
        carryLocalChanges: p.carryLocalChanges !== false,
      })
      worktreePath = wt.path
      targetCwd = wt.path
    }

    assertControl()

    const effectiveCwd =
      (targetCwd && targetCwd.trim()) ||
      projectRoot ||
      process.env.SUPERONE_DEFAULT_CWD ||
      process.cwd()

    let providerResume: string | null = null
    try {
      if (source.harnessId === 'opencode' && source.status === 'streaming') throw new Error('Wait for OpenCode to become idle before forking')
      const anchor = source.harnessId === 'opencode' && forkFromMessageId ? ctx.sessions.messages?.(sessionId).find(message => message.id === forkFromMessageId) : undefined
      const nativeForkAnchor = anchor?.role === 'user' ? anchor.checkpointId : anchor?.metadata?.forkAnchorId
      if (source.harnessId === 'opencode' && forkFromMessageId && !nativeForkAnchor) throw new Error('Native fork anchor is unavailable; reload the session')
      providerResume = await hooks.forkHarnessResume({
        source,
        targetCwd: effectiveCwd,
        forkFromMessageId,
        ...(nativeForkAnchor ? { nativeForkAnchor } : {}),
        ...(source.harnessId === 'opencode' ? { assertControl } : {}),
        resolveProjectPath: (projectId) => ctx.projects.get(projectId)?.path ?? null,
        harnesses: ctx.harnesses,
        providers: ctx.providers,
        nodeHome: configDirname(ctx.settingsConfigPath),
      })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      if (worktreePath) {
        try {
          await git?.removeWorktree(source.projectId, worktreePath)
        } catch {
          /* best-effort */
        }
      }
      return {
        result: {
          ok: false as const,
          error: `Fork transcript failed: ${message}`,
        },
      }
    }

    assertControl()
    const forked = ctx.sessions.fork({
      sourceSessionId: sessionId,
      cwd: targetCwd,
      forkFromMessageId,
      providerResume,
    })
    return {
      result: {
        ok: true as const,
        sessionId: forked.sessionId,
        worktreePath,
        session: forked,
      },
    }
  } catch (err) {
    if (worktreePath) {
      try {
        await git?.removeWorktree(source.projectId, worktreePath)
      } catch {
        /* best-effort cleanup */
      }
    }
    // Map known failed_precondition messages to ok:false for desktop toast parity
    const message = err instanceof Error ? err.message : String(err)
    const code = (err as { code?: string })?.code
    if (code === 'failed_precondition' || code === 'not_found') {
      return { result: { ok: false as const, error: message } }
    }
    return mapThrown(err)
  }
}

/**
 * Clone a remote repository onto this host and register it as a project, so
 * the desktop add-project dialog gets back a ready-to-open ProjectSnapshot.
 * `ifExists: 'reuse-or-rename'` is handled by the shared clone function, the
 * same path the local desktop uses.
 */
async function handleGitClone(payload: unknown, ctx: RpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.manageProject)
  if (denied) return denied
  const p = asRecord(payload)
  try {
    const parentPath = typeof p.parentPath === 'string' && p.parentPath.trim()
      ? p.parentPath
      : nodeProjectsDir(hostAgentSettings(ctx))
    const expandedParent = expandHostPath(parentPath)
    if (ctx.client.mesh === true && ctx.mesh?.nodeHome) {
      const homeAbs = pathResolve(ctx.mesh.nodeHome)
      const parentAbs = pathResolve(expandedParent)
      if (parentAbs === homeAbs || parentAbs.startsWith(`${homeAbs}${sep}`)) {
        return {
          error: {
            code: 'forbidden',
            message: 'node home is not a project',
            details: { reason: 'unavailable' },
          },
        }
      }
    }
    const input: CloneRepositoryInput = {
      remoteUrl: String(p.remoteUrl ?? ''),
      parentPath: expandedParent,
      directoryName: typeof p.directoryName === 'string' ? p.directoryName : undefined,
      shallow: p.shallow === true,
      ...(p.ifExists === 'reuse-or-rename' || p.ifExists === 'reuse' ? { ifExists: p.ifExists } : {}),
    }
    const cloned = await cloneRepository(input)
    if (ctx.client.mesh === true && ctx.mesh?.nodeHome && meshProjectPathRefused(cloned.path, ctx.mesh.nodeHome)) {
      return {
        error: {
          code: 'forbidden',
          message: 'node home is not a project',
          details: { reason: 'unavailable' },
        },
      }
    }
    const opened = ctx.projects.open(cloned.path, cloned.name)
    return { result: cloned.reused ? { ...opened, reused: true } : opened }
  } catch (err) {
    return mapThrown(err)
  }
}


/**
 * Metadata-only session row. Transcript body is NOT returned — count via
 * messageCount; full messages via session.get / session.messages.list.
 * providerResume + bare providerSessionId let desktop "Copy Session ID" match
 * local (harness SDK/thread id, not the SuperOne session UUID).
 */
function mapSessionRow(s: NodeSessionRecord, ctx: RpcContext) {
  const providerResume = s.providerResume ?? null
  const providerSessionId = providerSessionIdFromResume(providerResume)
  return {
    sessionId: s.sessionId,
    projectId: s.projectId,
    harnessId: s.harnessId,
    providerId: s.providerId,
    title: s.title,
    status: s.status,
    messageCount: ctx.sessions.messageCount?.(s.sessionId) ?? (Array.isArray(s.transcript) ? s.transcript.length : 0),
    cwd: s.cwd,
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,
    isPinned: s.isPinned,
    isHidden: s.isHidden,
    ...(s.isSettled ? { isSettled: true } : {}),
    ...(s.unread ? { unread: true } : {}),
    isAutomation: s.isAutomation === true,
    automationId: s.automationId ?? null,
    providerResume,
    ...(providerSessionId ? { providerSessionId } : {}),
    ...(s.parentSessionId ? { parentSessionId: s.parentSessionId } : {}),
    ...(typeof s.childCount === 'number' && s.childCount > 0 ? { childCount: s.childCount } : {}),
    ...(typeof s.acpAgentId === 'string' && s.acpAgentId ? { acpAgentId: s.acpAgentId } : {}),
    tags: Array.isArray(s.tags) ? s.tags : [],
  }
}

function handleSessionList(payload: unknown, ctx: RpcContext): RpcResult {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.readSession)
  if (denied) return denied
  const p = asRecord(payload)
  const projectId = typeof p.projectId === 'string' ? p.projectId : undefined
  if (typeof p.limit !== 'number' || !Number.isFinite(p.limit)) {
    return { error: { code: 'invalid_argument', message: 'session.list requires finite limit' } }
  }
  if (typeof p.offset !== 'number' || !Number.isFinite(p.offset)) {
    return { error: { code: 'invalid_argument', message: 'session.list requires finite offset' } }
  }
  const limit = Math.min(Math.max(Math.floor(p.limit), 0), 500)
  const offset = Math.max(Math.floor(p.offset), 0)
  const parentSessionId = typeof p.parentSessionId === 'string' ? p.parentSessionId.trim() : ''
  const query = {
    ...(p.rootsOnly === true ? { rootsOnly: true } : {}),
    ...(parentSessionId ? { parentSessionId } : {}),
  }
  // A narrowed grant has to see every row before the page cut, or a page of
  // hidden harnesses would hide the sessions the grant does allow.
  const rows = meshHarnessFilterActive(ctx.client)
    ? meshRows(ctx.client, ctx.sessions.list(projectId, query)).slice(offset, offset + limit)
    : ctx.sessions.list(projectId, { limit, offset, ...query })
  return { result: rows.map(s => mapSessionRow(s, ctx)) }
}

/**
 * Cross-project pinned sessions for this node — the sidebar's Pinned section.
 * Cross-project by nature, so it cannot be scoped by the per-project access
 * check `session.list` relies on; `readSession` gates the whole node instead.
 *
 * Each row carries projectPath/projectName because the client keys pinned rows
 * by project path (`remote:<connectionId>:<path>`) and has no reason to hold a
 * full project list just to resolve them.
 */
function handleSessionListPinned(payload: unknown, ctx: RpcContext): RpcResult {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.readSession)
  if (denied) return denied
  const p = asRecord(payload)
  const limit =
    typeof p.limit === 'number' && Number.isFinite(p.limit)
      ? Math.min(Math.max(Math.floor(p.limit), 0), 500)
      : 200
  // Pass no projectId so SessionRuntime spans every project; it already sorts
  // newest-first, so slicing after the filter keeps the freshest pins.
  const rows = meshRows(
    ctx.client,
    ctx.sessions
      .list(undefined)
      .filter((s) => s.isPinned === true && s.isHidden !== true && s.isSettled !== true),
  ).slice(0, limit)
  return {
    result: rows.map((s) => {
      const project = s.projectId ? ctx.projects.get(s.projectId) : null
      return {
        ...mapSessionRow(s, ctx),
        projectPath: project?.path ?? s.cwd ?? '',
        projectName: project?.name ?? '',
      }
    }),
  }
}

/**
 * Cross-project title search for `@session` and plain `@` mentions.
 * Same `readSession` gate as `session.listPinned`. Recency is the newest-first
 * order of `sessions.list` (`updatedAt`), which is this node's stand-in for
 * `last_user_msg_at`. Rows sort by `mentionMatchTier`; equal tiers keep that
 * recency order.
 */
/** Cross-project settled sessions. Same gate and row shape as `session.listPinned`. */
function handleSessionListSettled(payload: unknown, ctx: RpcContext): RpcResult {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.readSession)
  if (denied) return denied
  const p = asRecord(payload)
  const limit =
    typeof p.limit === 'number' && Number.isFinite(p.limit)
      ? Math.min(Math.max(Math.floor(p.limit), 0), 500)
      : 200
  const offset =
    typeof p.offset === 'number' && Number.isFinite(p.offset)
      ? Math.max(Math.floor(p.offset), 0)
      : 0
  const projectPath = typeof p.projectPath === 'string' && p.projectPath ? p.projectPath : undefined
  const matched = meshRows(
    ctx.client,
    ctx.sessions
      .list(undefined)
      .filter((s) => s.isSettled === true && s.isHidden !== true)
      .filter((s) => {
        if (!projectPath) return true
        const project = s.projectId ? ctx.projects.get(s.projectId) : null
        return (project?.path ?? s.cwd ?? '') === projectPath
      }),
  )
  const rows = matched.slice(offset, offset + limit)
  return {
    result: {
      sessions: rows.map((s) => {
        const project = s.projectId ? ctx.projects.get(s.projectId) : null
        return {
          ...mapSessionRow(s, ctx),
          projectPath: project?.path ?? s.cwd ?? '',
          projectName: project?.name ?? '',
        }
      }),
      total: matched.length,
    },
  }
}

function handleSessionSearchTitle(payload: unknown, ctx: RpcContext): RpcResult {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.readSession)
  if (denied) return denied
  const p = asRecord(payload)
  if (p.query !== undefined && typeof p.query !== 'string') {
    return { error: { code: 'invalid_argument', message: 'query must be a string' } }
  }
  const query = typeof p.query === 'string' ? p.query : ''
  const limit =
    typeof p.limit === 'number' && Number.isFinite(p.limit)
      ? Math.min(Math.max(Math.floor(p.limit), 1), 200)
      : 50
  const projectPaths = parseSessionSearchProjectPaths(p.projectPaths)
  if (projectPaths === null) {
    return { error: { code: 'invalid_argument', message: 'projectPaths must be a short list of paths' } }
  }
  const pathSet = projectPaths && projectPaths.length > 0 ? new Set(projectPaths) : null
  const ranked: Array<{ rank: 0 | 1 | 2 | 3; row: ReturnType<typeof mapSessionRow> & { projectPath: string; projectName: string } }> = []
  for (const session of ctx.sessions.list(undefined)) {
    if (session.isHidden === true) continue
    if (!meshSessionVisible(ctx.client, session.harnessId)) continue
    const project = session.projectId ? ctx.projects.get(session.projectId) : null
    const projectPath = project?.path ?? session.cwd ?? ''
    if (pathSet && !pathSet.has(projectPath)) continue
    const rank = mentionMatchTier(session.title ?? '', query)
    if (rank == null) continue
    ranked.push({
      rank,
      row: {
        ...mapSessionRow(session, ctx),
        projectPath,
        projectName: project?.name ?? '',
      },
    })
  }
  // `list` is already newest-first, and Array#sort is stable, so equal ranks
  // keep recency order.
  ranked.sort((a, b) => a.rank - b.rank)
  return { result: ranked.slice(0, limit).map((entry) => entry.row) }
}

function handleSessionAcquireControl(payload: unknown, ctx: RpcContext): RpcResult {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.operateSession)
  if (denied) return denied
  const p = asRecord(payload)
  const sessionId = String(p.sessionId ?? '')
  if (!sessionId) {
    return { error: { code: 'invalid_argument', message: 'sessionId required' } }
  }
  try {
    const resource = { environmentId: ctx.identity.environmentId, sessionId }
    // Before the grant: a refused client must not take over a lease that yields to it.
    const delegate = typeof p.delegate === 'string' && p.delegate ? p.delegate : undefined
    const admitted = ctx.sessions.admitControl?.(sessionId, ctx.client.clientSessionId, { reclaim: p.reclaim === true, ...(delegate ? { delegate } : {}) })
    const lease = ctx.leases.acquire({
      resource,
      holderClientId: ctx.client.clientSessionId,
      ...(delegate ? { delegate } : {}),
      ...(p.yields === true ? { yields: 'holder' as const } : {}),
      ttlMs: typeof p.ttlMs === 'number' ? p.ttlMs : undefined,
    })
    try {
      admitted?.()
    } catch (err) {
      // Expire rather than delete, so the next grant still bumps the generation.
      ctx.leases.revoke(resource)
      throw err
    }
    if (clientDeclaresHostActionConsumer(ctx.client)) {
      const current = ctx.sessions.get(sessionId)?.controllerClientSessionId
      if (ctx.client.mesh === true && current && current !== ctx.client.clientSessionId) {
        const named = typeof p.takeoverHolder === 'string' ? p.takeoverHolder : ''
        if (!named || (named !== current && named !== ctx.client.clientSessionId && named !== ctx.client.meshFingerprint)) {
          ctx.leases.revoke(resource)
          return { error: { code: 'invalid_argument', message: 'takeover must name the holder' } }
        }
      }
      try {
        ctx.sessions.rebindHostActionController(sessionId, ctx.client.clientSessionId)
      } catch (err) {
        // Lease is valid even if the session row is missing (stale id). Do not fail acquire.
        if ((err as { code?: string }).code !== 'not_found') throw err
      }
    }
    return { result: lease }
  } catch (err) {
    return mapThrown(err)
  }
}

function handleSessionRenewControl(payload: unknown, ctx: RpcContext): RpcResult {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.operateSession)
  if (denied) return denied
  const p = asRecord(payload)
  try {
    return {
      result: ctx.leases.renew({
        leaseId: String(p.leaseId ?? ''),
        generation: String(p.generation ?? ''),
        holderClientId: ctx.client.clientSessionId,
        ttlMs: typeof p.ttlMs === 'number' ? p.ttlMs : undefined,
      }),
    }
  } catch (err) {
    return mapThrown(err)
  }
}

function handleSessionReleaseControl(payload: unknown, ctx: RpcContext): RpcResult {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.operateSession)
  if (denied) return denied
  const p = asRecord(payload)
  try {
    ctx.leases.release(
      String(p.leaseId ?? ''),
      String(p.generation ?? ''),
      ctx.client.clientSessionId,
    )
    return { result: { ok: true } }
  } catch (err) {
    return mapThrown(err)
  }
}

async function handleSessionClose(payload: unknown, ctx: RpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.operateSession)
  if (denied) return denied
  const p = asRecord(payload)
  const sessionId = String(p.sessionId ?? '')
  try {
    ctx.leases.assertValid({
      resource: { environmentId: ctx.identity.environmentId, sessionId },
      leaseId: String(p.leaseId ?? ''),
      generation: String(p.generation ?? ''),
      holderClientId: ctx.client.clientSessionId,
    })
    await ctx.sessions.close(sessionId)
    try {
      ctx.leases.release(
        String(p.leaseId ?? ''),
        String(p.generation ?? ''),
        ctx.client.clientSessionId,
      )
    } catch {
      /* lease may already be released */
    }
    return { result: { ok: true } }
  } catch (err) {
    return mapThrown(err)
  }
}

/** Unregister session from node registry (sidebar delete). Lease optional if already closed. */
async function handleSessionRemove(payload: unknown, ctx: RpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.operateSession)
  if (denied) return denied
  const p = asRecord(payload)
  const sessionId = String(p.sessionId ?? '')
  if (!sessionId) {
    return { error: { code: 'invalid_argument', message: 'sessionId required' } }
  }
  try {
    const existing = ctx.sessions.get(sessionId)
    if (!existing) {
      return { error: { code: 'not_found', message: 'session not found' } }
    }
    // Prefer lease when still open; allow force remove of ended sessions without lease.
    if (!existing.closed && existing.status !== 'ended') {
      ctx.leases.assertValid({
        resource: { environmentId: ctx.identity.environmentId, sessionId },
        leaseId: String(p.leaseId ?? ''),
        generation: String(p.generation ?? ''),
        holderClientId: ctx.client.clientSessionId,
      })
    }
    const removed = await ctx.sessions.remove(sessionId)
    // The zone directory goes with the session (session-sync-zone.md §7); the
    // controller cannot call artifact.delete afterwards because the binding is gone.
    // Awaited so a successful remove means the zone is gone; a failure does not
    // undo the removal.
    await ctx.artifacts?.delete(sessionId).catch(() => undefined)
    return { result: removed }
  } catch (err) {
    return mapThrown(err)
  }
}

function handleSessionRename(payload: unknown, ctx: RpcContext): RpcResult {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.operateSession)
  if (denied) return denied
  const p = asRecord(payload)
  const sessionId = String(p.sessionId ?? '')
  const title = String(p.title ?? '')
  // Default 'user' keeps sidebar / older clients locking the title; agent path passes 'agent'.
  const source = p.source === 'agent' ? 'agent' : 'user'
  if (!sessionId) {
    return { error: { code: 'invalid_argument', message: 'sessionId required' } }
  }
  try {
    return { result: ctx.sessions.rename(sessionId, title, source) }
  } catch (err) {
    return mapThrown(err)
  }
}

function handleSessionSetTags(payload: unknown, ctx: RpcContext): RpcResult {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.operateSession)
  if (denied) return denied
  const p = asRecord(payload)
  const sessionId = String(p.sessionId ?? '')
  if (!sessionId) {
    return { error: { code: 'invalid_argument', message: 'sessionId required' } }
  }
  const op = parseSessionTagOp({ add: p.add, remove: p.remove, set: p.set })
  if ('error' in op) {
    return { error: { code: 'invalid_argument', message: op.error } }
  }
  try {
    const session = ctx.sessions.get(sessionId)
    if (!session) {
      return { error: { code: 'not_found', message: 'session not found' } }
    }
    const next = applySessionTagOp(session.tags ?? [], op)
    if ('error' in next) {
      return { error: { code: 'failed_precondition', message: next.error } }
    }
    return { result: ctx.sessions.setTags(sessionId, next) }
  } catch (err) {
    return mapThrown(err)
  }
}

async function handleSessionCleanup(payload: unknown, ctx: RpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.operateSession)
  if (denied) return denied
  if (typeof ctx.sessions.requestCleanupConfirm !== 'function') return unsupported('session.cleanup')
  const p = asRecord(payload)
  const sourceSessionId = typeof p.sourceSessionId === 'string' ? p.sourceSessionId : ''
  if (!sourceSessionId) return { error: { code: 'invalid_argument', message: 'sourceSessionId required' } }
  try {
    return {
      result: await runSessionCleanup(ctx.sessions, {
        action: p.action,
        sessionIds: p.sessionIds,
        sourceSessionId,
        includePinned: p.includePinned === true,
        maxDelete: p.maxDelete,
      }),
    }
  } catch (err) {
    return mapThrown(err)
  }
}

/**
 * A desktop bot's self-learning row in its Home Thread on this node
 * (docs/features/bots.md §On a paired node): the review ran in a fork the
 * desktop drove, and names the notes it changed. Only the bot's own home
 * sessions take one; the row is never sent to the model.
 */
async function handleSessionRequestConfigConfirm(payload: unknown, ctx: RpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.operateSession)
  if (denied) return denied
  if (typeof ctx.sessions.requestConfigConfirm !== 'function') return unsupported('session.requestConfigConfirm')
  const p = asRecord(payload)
  const sessionId = typeof p.sessionId === 'string' ? p.sessionId.trim() : ''
  const message = typeof p.message === 'string' ? p.message.trim() : ''
  const configConfirm = p.configConfirm && typeof p.configConfirm === 'object' ? p.configConfirm as ConfigConfirmPayload : null
  if (!sessionId || !message || !configConfirm) {
    return { error: { code: 'invalid_argument', message: 'sessionId, message, and configConfirm are required' } }
  }
  try {
    return {
      result: await ctx.sessions.requestConfigConfirm({
        sessionId,
        ...(typeof p.interactionId === 'string' && p.interactionId.trim() ? { interactionId: p.interactionId.trim() } : {}),
        ...(typeof p.toolName === 'string' && p.toolName.trim() ? { toolName: p.toolName.trim() } : {}),
        ...(p.input && typeof p.input === 'object' && !Array.isArray(p.input) ? { input: p.input as Record<string, unknown> } : {}),
        message,
        configConfirm,
      }),
    }
  } catch (err) {
    return mapThrown(err)
  }
}

/**
 * The controller opens the confirm card of a `session_collab_request` this
 * session forwarded to it as a Host Action; the action names the card.
 */
async function handleSessionRequestAgentsConfirm(payload: unknown, ctx: RpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.operateSession)
  if (denied) return denied
  if (typeof ctx.sessions.requestHostActionAgentsConfirm !== 'function') return unsupported('session.requestAgentsConfirm')
  const p = asRecord(payload)
  const sessionId = typeof p.sessionId === 'string' ? p.sessionId.trim() : ''
  const actionId = typeof p.actionId === 'string' ? p.actionId.trim() : ''
  if (!sessionId || !actionId || !Array.isArray(p.launches) || p.launches.length === 0) {
    return { error: { code: 'invalid_argument', message: 'sessionId, actionId, and launches are required' } }
  }
  try {
    return {
      result: await ctx.sessions.requestHostActionAgentsConfirm({
        sessionId,
        actionId,
        callerClientSessionId: ctx.client.clientSessionId,
        launches: p.launches,
        profiles: Array.isArray(p.profiles) ? p.profiles : [],
      }),
    }
  } catch (err) {
    return mapThrown(err)
  }
}

function handleSessionAppendBotNotice(payload: unknown, ctx: RpcContext): RpcResult {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.operateSession)
  if (denied) return denied
  const p = asRecord(payload)
  const sessionId = String(p.sessionId ?? '')
  const session = sessionId ? ctx.sessions.get(sessionId) : null
  if (!session) return { error: { code: 'not_found', message: 'session not found' } }
  if (!ctx.sessions.publishHarnessEvent) return unsupported('session.appendBotNotice')
  const owner = session.botOwner
  if (!owner || owner.role !== 'home') return { error: { code: 'failed_precondition', message: 'not a bot Home Thread' } }
  const notes = parseLearnedNotes(p.notes)
  if (!notes) return { error: { code: 'invalid_argument', message: 'notes must list changed note paths' } }
  const notice = botLearnedNotice(owner.botId, notes)
  ctx.sessions.publishHarnessEvent(sessionId, {
    type: 'user_message_appended',
    message: { ...notice, metadata: { ...notice.metadata, systemNotice: { source: 'bot-review', level: 'info' } } },
  })
  return { result: { ok: true } }
}

/**
 * The desktop a bot lives on paused or resumed it (docs/features/bots.md
 * §Pausing a bot). A client's call: no session of the bot is offered a tool
 * that reaches it.
 */
async function handleBotSetPaused(payload: unknown, ctx: RpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.operateSession)
  if (denied) return denied
  const p = asRecord(payload)
  const botId = typeof p.botId === 'string' ? p.botId.trim() : ''
  if (!botId || typeof p.paused !== 'boolean') return { error: { code: 'invalid_argument', message: 'botId and paused are required' } }
  if (!ctx.collaboration?.setBotPaused) return unsupported('bot.setPaused')
  try {
    return { result: await ctx.collaboration.setBotPaused({ botId, paused: p.paused }) }
  } catch (err) {
    return mapThrown(err)
  }
}

async function handleSessionSetUiFlags(payload: unknown, ctx: RpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.operateSession)
  if (denied) return denied
  const p = asRecord(payload)
  const sessionId = String(p.sessionId ?? '')
  if (!sessionId) {
    return { error: { code: 'invalid_argument', message: 'sessionId required' } }
  }
  try {
    return {
      result: await ctx.sessions.setUiFlags(sessionId, {
        isPinned: typeof p.isPinned === 'boolean' ? p.isPinned : undefined,
        isHidden: typeof p.isHidden === 'boolean' ? p.isHidden : undefined,
        isSettled: typeof p.isSettled === 'boolean' ? p.isSettled : undefined,
      }),
    }
  } catch (err) {
    return mapThrown(err)
  }
}

/** The resolved node path of an attachment original inside `sessionId`'s zone, or null. */
async function handleSessionSend(payload: unknown, ctx: RpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.operateSession)
  if (denied) return denied
  const p = asRecord(payload)
  try {
    const options = asRecord(p.options)
    const selections = parseSessionSendSelections(p, options)
    const modelFromOptions =
      typeof options.model === 'string' && options.model.trim() ? options.model.trim() : null
    const modelTopLevel =
      typeof p.model === 'string' && p.model.trim() ? p.model.trim() : null
    const apiProviderId =
      typeof options.apiProviderId === 'string' && options.apiProviderId.trim()
        ? options.apiProviderId.trim()
        : typeof p.apiProviderId === 'string' && p.apiProviderId.trim()
          ? p.apiProviderId.trim()
          : null
    const effortFromClient =
      typeof options.effort === 'string' && options.effort.trim()
        ? options.effort.trim()
        : typeof p.effort === 'string' && p.effort.trim()
          ? p.effort.trim()
          : null
    const permissionModeFromClient =
      typeof options.permissionMode === 'string' && options.permissionMode.trim()
        ? options.permissionMode.trim()
        : typeof p.permissionMode === 'string' && p.permissionMode.trim()
          ? p.permissionMode.trim()
          : null
    const sandboxModeFromClient =
      typeof options.sandboxMode === 'string' && options.sandboxMode.trim()
        ? options.sandboxMode.trim()
        : typeof p.sandboxMode === 'string' && p.sandboxMode.trim()
          ? p.sandboxMode.trim()
          : null
    const rawAdditionalDirs = Array.isArray(options.additionalDirectories)
      ? options.additionalDirectories
      : Array.isArray(p.additionalDirectories)
        ? p.additionalDirectories
        : []
    const clientAdditionalDirectories = rawAdditionalDirs
      .filter((d): d is string => typeof d === 'string' && d.trim().length > 0)
      .map((d) => d.trim())
    if (ctx.client.mesh === true && ctx.mesh?.nodeHome) {
      const nodeHome = ctx.mesh.nodeHome
      if (clientAdditionalDirectories.some((dir) => meshProjectPathRefused(expandHostPath(dir), nodeHome))) {
        return {
          error: {
            code: 'forbidden',
            message: 'node home is not a project',
            details: { reason: 'unavailable' },
          },
        }
      }
    }
    const rawEnabledSkills = Array.isArray(options.enabledSkills)
      ? options.enabledSkills
      : Array.isArray(p.enabledSkills)
        ? p.enabledSkills
        : []
    const enabledSkills = rawEnabledSkills
      .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
      .map((s) => s.trim())
      .slice(0, 200)
    const rawDisabledSkills = Array.isArray(options.disabledSkills)
      ? options.disabledSkills
      : Array.isArray(p.disabledSkills)
        ? p.disabledSkills
        : null
    const disabledSkillsFromClient =
      rawDisabledSkills == null
        ? null
        : rawDisabledSkills
            .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
            .map((s) => s.trim())
            .slice(0, 200)
    const rawImages = Array.isArray(options.images)
      ? options.images
      : Array.isArray(p.images)
        ? p.images
        : []
    const images = rawImages
      .map((img) => {
        if (!img || typeof img !== 'object') return null
        const row = img as Record<string, unknown>
        const mimeType = typeof row.mimeType === 'string' ? row.mimeType : ''
        const base64 = typeof row.base64 === 'string' ? row.base64 : ''
        if (!mimeType || !base64) return null
        // Bound payload: ~4MB base64 per image (desktop also bounds uploads).
        if (base64.length > 5_500_000) return null
        return {
          mimeType,
          base64,
          ...(typeof row.name === 'string' ? { name: row.name } : {}),
          ...(typeof row.id === 'string' ? { id: row.id } : {}),
          ...(row.originalPath !== undefined ? { originalPath: row.originalPath as string } : {}),
          ...(typeof row.note === 'string' && row.note ? { note: row.note } : {}),
        }
      })
      .filter((x): x is NonNullable<typeof x> => x != null)
      .slice(0, 8)
    // A full-size original arrives ahead of its message through this session's sync zone,
    // unless the caller is on this host.
    for (const image of images) {
      if (image.originalPath === undefined) continue
      const original = attachmentOriginal(ctx, String(p.sessionId ?? ''), image.originalPath)
      if (!original) return { error: { code: 'invalid_argument', message: "attachment original must be a file in this session's sync zone" } }
      image.originalPath = original
    }

    const rawTurnKind =
      typeof options.turnKind === 'string'
        ? options.turnKind.trim()
        : typeof p.turnKind === 'string'
          ? p.turnKind.trim()
          : ''
    const turnKind =
      rawTurnKind === 'run' ||
      rawTurnKind === 'steer' ||
      rawTurnKind === 'review' ||
      rawTurnKind === 'compact'
        ? rawTurnKind
        : null
    const collaborationMode =
      options.collaborationMode !== undefined
        ? options.collaborationMode
        : p.collaborationMode !== undefined
          ? p.collaborationMode
          : null
    const reviewTarget =
      options.reviewTarget !== undefined
        ? options.reviewTarget
        : p.reviewTarget !== undefined
          ? p.reviewTarget
          : undefined
    // Claude Ultracode is the client's session toggle, sent with every turn
    // like model and effort; the node keeps no durable copy.
    const claudeFastMode = typeof options.claudeFastMode === 'boolean' ? options.claudeFastMode : undefined
    const ultracode = typeof options.ultracode === 'boolean' ? options.ultracode : undefined

    // Precedence: client turn options → durable session settings (patchSettings)
    // → node agent defaults. SessionRuntime also re-applies session fallbacks.
    const existing = ctx.sessions.get(String(p.sessionId ?? ''))
    const harnessId = existing?.harnessId || 'claude'
    // The node is the only place that can enforce a project's workspace folders
    // for turns the desktop never composed — mobile, CLI and node automations
    // all reach SessionRuntime.send with whatever the caller happened to pass.
    const projectExtraDirs = existing
      ? (ctx.projects.get(existing.projectId)?.extraDirs ?? [])
      : []
    const additionalDirectories = [
      ...new Set([...projectExtraDirs, ...clientAdditionalDirectories]),
    ].slice(0, MAX_TURN_ADDITIONAL_DIRS)
    const agentDefaults = resolveAgentTurnDefaults(
      loadNodeAgentSettings(ctx.settingsConfigPath),
      harnessId,
    )
    const pick = (
      client: string | null,
      sessionVal: string | null | undefined,
      agentVal: string | null | undefined,
    ): string | null => {
      if (client && client.trim()) return client.trim()
      if (typeof sessionVal === 'string' && sessionVal.trim()) return sessionVal.trim()
      if (typeof agentVal === 'string' && agentVal.trim()) return agentVal.trim()
      return null
    }
    const model = pick(
      modelFromOptions ?? modelTopLevel,
      existing?.model,
      agentDefaults.model,
    )
    const effort = pick(effortFromClient, existing?.effort, agentDefaults.effort)
    const permissionMode = pick(
      permissionModeFromClient,
      existing?.permissionMode,
      agentDefaults.permissionMode,
    )
    const sandboxMode = pick(
      sandboxModeFromClient,
      existing?.sandboxMode,
      agentDefaults.sandboxMode,
    )
    const apiProviderIdResolved = pick(
      apiProviderId,
      existing?.apiProviderId,
      null,
    )
    const disabledSkills =
      disabledSkillsFromClient ??
      (agentDefaults.disabledSkills && agentDefaults.disabledSkills.length > 0
        ? agentDefaults.disabledSkills
        : [])

    const result = await ctx.sessions.send({
      sessionId: String(p.sessionId ?? ''),
      text: String(p.text ?? ''),
      clientMessageId: typeof p.clientMessageId === 'string' ? p.clientMessageId : undefined,
      ...parseMessageDisplay(options),
      ...selections,
      echoUserMessage: options.echoUserMessage === true,
      ...forwardedVoiceDelegation({ source: options.source, codexTimeline: options.codexTimeline }),
      client: { clientSessionId: ctx.client.clientSessionId },
      leaseId: String(p.leaseId ?? ''),
      generation: String(p.generation ?? ''),
      requestId: typeof p.requestId === 'string' ? p.requestId : undefined,
      model,
      effort,
      permissionMode,
      sandboxMode,
      additionalDirectories:
        additionalDirectories.length > 0 ? additionalDirectories : undefined,
      callerAdditionalDirectories: Array.isArray(options.additionalDirectories) || Array.isArray(p.additionalDirectories) ? clientAdditionalDirectories : undefined,
      enabledSkills: enabledSkills.length > 0 ? enabledSkills : undefined,
      disabledSkills: disabledSkills.length > 0 ? disabledSkills : undefined,
      images: images.length > 0 ? images : undefined,
      apiProviderId: apiProviderIdResolved,
      turnKind,
      parentTurnId: typeof options.parentTurnId === 'string' && options.parentTurnId.trim() ? options.parentTurnId : undefined,
      rootTurnId: typeof options.rootTurnId === 'string' && options.rootTurnId.trim() ? options.rootTurnId : undefined,
      collaborationMode:
        collaborationMode === null
          ? null
          : typeof collaborationMode === 'string' ||
              (collaborationMode && typeof collaborationMode === 'object')
            ? (collaborationMode as string | Record<string, unknown>)
            : undefined,
      reviewTarget,
      ultracode,
      claudeFastMode,
    })
    return { result }
  } catch (err) {
    return mapThrown(err)
  }
}

/**
 * A desktop or phone view's op on a session's mod surface. Drawing needs read
 * access; ops that change what a plugin sees or does need operate access and
 * the control lease (checked by the runtime).
 */
async function handleSessionModUi(payload: unknown, ctx: RpcContext): Promise<RpcResult> {
  const p = asRecord(payload)
  const op = String(p.op ?? '') as ModUiOp
  const denied = requireScopes(ctx.client, MOD_UI_MUTATING_OPS.has(op) ? OPERATION_SCOPES.operateSession : OPERATION_SCOPES.readSession)
  if (denied) return denied
  try {
    const result = await ctx.sessions.modUi({
      sessionId: String(p.sessionId ?? ''),
      op,
      request: asRecord(p.request) as ModUiRequest,
      client: { clientSessionId: ctx.client.clientSessionId },
      leaseId: typeof p.leaseId === 'string' ? p.leaseId : undefined,
      generation: typeof p.generation === 'string' ? p.generation : undefined,
    })
    return { result }
  } catch (err) {
    // The name crosses the wire in the message, which is what views test for.
    if ((err as { name?: string }).name === MOD_UI_UNAVAILABLE) {
      return { error: { code: 'unavailable', message: `${MOD_UI_UNAVAILABLE}: ${(err as Error).message}` } }
    }
    return mapThrown(err)
  }
}

async function handleSessionInterrupt(payload: unknown, ctx: RpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.operateSession)
  if (denied) return denied
  const p = asRecord(payload)
  try {
    await ctx.sessions.interrupt(
      String(p.sessionId ?? ''),
      { clientSessionId: ctx.client.clientSessionId },
      String(p.leaseId ?? ''),
      String(p.generation ?? ''),
    )
    return { result: { ok: true, status: 'stopped' } }
  } catch (err) {
    return mapThrown(err)
  }
}

function handleSessionRespondPermission(payload: unknown, ctx: RpcContext): RpcResult {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.operateSession)
  if (denied) return denied
  const p = asRecord(payload)
  try {
    const formAnswers =
      p.formAnswers && typeof p.formAnswers === 'object' && !Array.isArray(p.formAnswers)
        ? (p.formAnswers as Record<string, unknown>)
        : p.options && typeof p.options === 'object' && !Array.isArray(p.options)
          ? ((p.options as { formAnswers?: Record<string, unknown> }).formAnswers
            ?? (p.options as Record<string, unknown>))
          : undefined
    ctx.sessions.respondPermission({
      sessionId: String(p.sessionId ?? ''),
      interactionId: String(p.interactionId ?? ''),
      decision: (p.decision as 'allow' | 'deny' | 'allow_always') || 'deny',
      client: { clientSessionId: ctx.client.clientSessionId },
      leaseId: String(p.leaseId ?? ''),
      generation: String(p.generation ?? ''),
      formAnswers,
      cancel: p.cancel === true || (p.options as { cancel?: boolean } | undefined)?.cancel === true,
      reason: typeof p.reason === 'string' ? p.reason : undefined,
      selectedSuggestions: Array.isArray(p.selectedSuggestions) ? p.selectedSuggestions.filter((value): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0) : undefined,
    })
    return { result: { ok: true } }
  } catch (err) {
    return mapThrown(err)
  }
}

function handleSessionRespondQuestion(payload: unknown, ctx: RpcContext): RpcResult {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.operateSession)
  if (denied) return denied
  const p = asRecord(payload)
  try {
    ctx.sessions.respondQuestion({
      sessionId: String(p.sessionId ?? ''),
      interactionId: String(p.interactionId ?? ''),
      answers: p.answers,
      dismiss: p.dismiss === true,
      annotations: p.annotations && typeof p.annotations === 'object' && !Array.isArray(p.annotations) ? p.annotations as Parameters<SessionHostPort['respondQuestion']>[0]['annotations'] : undefined,
      client: { clientSessionId: ctx.client.clientSessionId },
      leaseId: String(p.leaseId ?? ''),
      generation: String(p.generation ?? ''),
    })
    return { result: { ok: true } }
  } catch (err) {
    return mapThrown(err)
  }
}

async function handleSessionRespondPlan(payload: unknown, ctx: RpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.operateSession)
  if (denied) return denied
  const p = asRecord(payload)
  const decision = p.decision === 'approve' || p.decision === 'reject' ? p.decision : null
  if (!decision) {
    return { error: { code: 'invalid_argument', message: 'decision must be approve|reject' } }
  }
  try {
    await ctx.sessions.respondPlan({
      sessionId: String(p.sessionId ?? ''),
      interactionId: String(p.interactionId ?? ''),
      decision,
      options:
        p.options && typeof p.options === 'object' && !Array.isArray(p.options)
          ? (p.options as Record<string, unknown>)
          : undefined,
      client: { clientSessionId: ctx.client.clientSessionId },
      leaseId: String(p.leaseId ?? ''),
      generation: String(p.generation ?? ''),
    })
    return { result: { ok: true } }
  } catch (err) {
    return mapThrown(err)
  }
}

/**
 * Controller-scoped long-poll for Host Actions (separate from session.events).
 * Never returns args — only IDs, state, version, replayPolicy.
 */
async function handleSessionHostActionsPoll(
  payload: unknown,
  ctx: RpcContext,
): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.operateSession)
  if (denied) return denied
  const p = asRecord(payload)
  try {
    const result = await ctx.sessions.pollHostActions({
      controllerClientSessionId: ctx.client.clientSessionId,
      afterSequence:
        p.afterSequence === null || p.afterSequence === undefined
          ? null
          : String(p.afterSequence),
      waitMs: typeof p.waitMs === 'number' ? p.waitMs : undefined,
      limit: typeof p.limit === 'number' ? p.limit : undefined,
    })
    return { result }
  } catch (err) {
    return mapThrown(err)
  }
}

function handleSessionClaimHostAction(payload: unknown, ctx: RpcContext): RpcResult {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.operateSession)
  if (denied) return denied
  const p = asRecord(payload)
  try {
    const result = ctx.sessions.claimHostAction({
      actionId: String(p.actionId ?? ''),
      expectedVersion: Number(p.expectedVersion ?? -1),
      controllerClientSessionId: ctx.client.clientSessionId,
      claimTtlMs: typeof p.claimTtlMs === 'number' ? p.claimTtlMs : undefined,
    })
    return { result }
  } catch (err) {
    return mapThrown(err)
  }
}

/** Extend a live claim rather than deferring the work it is still doing (§4.1). */
function handleSessionRenewHostActionClaim(payload: unknown, ctx: RpcContext): RpcResult {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.operateSession)
  if (denied) return denied
  const p = asRecord(payload)
  try {
    const result = ctx.sessions.renewHostActionClaim({
      actionId: String(p.actionId ?? ''),
      claimToken: String(p.claimToken ?? ''),
      controllerClientSessionId: ctx.client.clientSessionId,
      ttlMs: typeof p.ttlMs === 'number' ? p.ttlMs : undefined,
    })
    return { result }
  } catch (err) {
    return mapThrown(err)
  }
}

function handleSessionRespondHostAction(payload: unknown, ctx: RpcContext): RpcResult {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.operateSession)
  if (denied) return denied
  const p = asRecord(payload)
  const outcome = p.outcome === 'failed' ? 'failed' : p.outcome === 'succeeded' ? 'succeeded' : null
  if (!outcome) {
    return { error: { code: 'invalid_argument', message: 'outcome must be succeeded|failed' } }
  }
  try {
    const result = ctx.sessions.respondHostAction({
      actionId: String(p.actionId ?? ''),
      claimToken: String(p.claimToken ?? ''),
      controllerClientSessionId: ctx.client.clientSessionId,
      outcome,
      result: p.result,
      error: p.error,
    })
    return { result }
  } catch (err) {
    return mapThrown(err)
  }
}

/**
 * A deferred artifact transfer landed (`docs/architecture/session-sync-zone.md` §5.3).
 *
 * The desktop names the session and the zone-relative paths; the node checks
 * each one itself and builds the wording, so this cannot become a channel for
 * injecting arbitrary text as a user turn. Controller-bound, no lease — it
 * reports work the controller already did — and idempotent by
 * `notificationId`, because the desktop retries when an ACK is lost.
 */
/** One wake names at most this many files; the rest are covered by their own jobs. */
const MAX_NOTIFIED_PATHS = 32

async function handleSessionNotifyArtifactCompleted(payload: unknown, ctx: RpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.operateSession)
  if (denied) return denied
  const p = asRecord(payload)
  const sessionId = String(p.sessionId ?? '')
  const notificationId = String(p.notificationId ?? '')
  const relativePaths = Array.isArray(p.relativePaths)
    ? p.relativePaths.filter((entry): entry is string => typeof entry === 'string' && entry.length > 0)
    : []
  if (!sessionId || !notificationId || relativePaths.length === 0) {
    return { error: { code: 'invalid_argument', message: 'sessionId, notificationId and relativePaths are required' } }
  }
  const artifacts = ctx.artifacts
  // Authorisation first, and before touching the filesystem: otherwise
  // "delivered: false" versus "forbidden" tells a client that is not the
  // controller whether a given path exists in someone else's zone.
  const session = ctx.sessions.get(sessionId)
  if (!session) return { error: { code: 'not_found', message: 'session not found' } }
  const isController = session.controllerClientSessionId === ctx.client.clientSessionId
  let peerAdmitted = false
  if (!isController) {
    const fingerprint = ctx.client.mesh === true ? ctx.client.meshFingerprint : undefined
    const peer = fingerprint ? ctx.mesh?.peers?.lookup(sessionId, fingerprint) ?? null : null
    if (peer && fingerprint) {
      for (const relativePath of relativePaths) {
        const decision = admitPeerArtifact({
          op: 'notify',
          relativePath,
          providerTag: peer.tag,
          claimedPaths: peer.claimed,
          handedPaths: peer.handed,
          removed: peer.removed,
          woken: peer.woken[relativePath] === true,
        })
        if (!decision.ok) return { error: { code: 'forbidden', message: decision.reason } }
      }
      for (const relativePath of relativePaths) {
        const woke = ctx.mesh?.peers?.wake(sessionId, fingerprint, relativePath)
        if (!woke?.ok) return { error: { code: 'forbidden', message: woke?.reason ?? 'not committed' } }
      }
      peerAdmitted = true
    } else {
      return { error: { code: 'forbidden', message: 'not the session controller' } }
    }
  }
  const ready: string[] = []
  for (const relativePath of relativePaths.slice(0, MAX_NOTIFIED_PATHS)) {
    try {
      const absolute = artifacts.resolve(sessionId, relativePath)
      if (artifacts.stat(sessionId, relativePath).exists) ready.push(absolute)
    } catch {
      // skip paths that fail to resolve
    }
  }
  if (ready.length === 0) return { result: { delivered: false } }
  const text = [
    `<task_notification source="artifact_sync" status="completed">`,
    ready.length === 1
      ? 'A file SuperOne was transferring to this machine has finished and can now be read:'
      : 'Files SuperOne was transferring to this machine have finished and can now be read:',
    ...ready.map((path) => `- ${JSON.stringify(path)}`),
    `</task_notification>`,
  ].join('\n')
  try {
    const result = await ctx.sessions.notifyArtifactsCompleted({
      sessionId,
      controllerClientSessionId: ctx.client.clientSessionId,
      notificationId,
      text,
      ...(peerAdmitted ? { peerAdmitted: true } : {}),
    })
    return { result }
  } catch (err) {
    return mapThrown(err)
  }
}

function streamFilter(p: Record<string, unknown>): EventStreamFilter {
  const strings = (value: unknown): string[] | null =>
    Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string' && v.length > 0) : null
  const ids = strings(p.aggregateIds)
  const types = strings(p.aggregateTypes) as EnvironmentAggregateType[] | null
  const topics = Array.isArray(p.topics) ? p.topics.map(readTopicRef).filter((topic): topic is TopicRef => topic !== null) : null
  return {
    ...(ids ? { aggregateIds: new Set(ids) } : {}),
    ...(types ? { aggregateTypes: new Set(types) } : {}),
    ...(topics ? { topics } : {}),
  }
}

function handleSessionEvents(payload: unknown, ctx: RpcContext): RpcResult {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.readSession)
  if (denied) return denied
  const p = asRecord(payload)
  const after = String(p.afterSequence ?? '0')
  try {
    const events = ctx.sessions.listEventsAfter(after, ctx.client)
      .filter(streamFilterMatcher(streamFilter(p)))
      .filter((event) => meshEventVisible(ctx.client, event, (sessionId) => ctx.sessions.get(sessionId)?.harnessId))
    return { result: { events } }
  } catch (err) {
    return mapThrown(err)
  }
}



/**
 * Paged denser message catalog (tool summaries, optional checkpoint/resume).
 * Read-only; hydrate path for remote clients that use session.events for live
 * catch-up and messages.list for historical UI.
 */
function handleSessionMessagesList(payload: unknown, ctx: RpcContext): RpcResult {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.readSession)
  if (denied) return denied
  const p = asRecord(payload)
  const sessionId = String(p.sessionId ?? '').trim()
  if (!sessionId) {
    return { error: { code: 'invalid_argument', message: 'sessionId required' } }
  }
  try {
    const cursor =
      p.cursor === null || p.cursor === undefined
        ? null
        : typeof p.cursor === 'number' || typeof p.cursor === 'string'
          ? p.cursor
          : null
    const limit = typeof p.limit === 'number' ? p.limit : undefined
    return {
      result: ctx.sessions.listMessages({ sessionId, cursor, limit }),
    }
  } catch (err) {
    return mapThrown(err)
  }
}

function handleSessionSnapshot(payload: unknown, ctx: RpcContext): RpcResult {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.readSession)
  if (denied) return denied
  const omitSessions = asRecord(payload).omitSessions === true
  return {
    result: {
      environmentId: ctx.identity.environmentId,
      snapshotSequence: ctx.sessions.snapshotSequence(),
      sessions: omitSessions ? [] : meshRows(ctx.client, ctx.sessions.list()).map((session) => ({ ...session, transcript: [] })),
      capturedAt: Date.now(),
    },
  }
}

async function handleCollaborationListProfiles(payload: unknown, ctx: RpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.readSession)
  if (denied) return denied
  try {
    const force = asRecord(payload).force === true
    return { result: await (ctx.collaboration.discoverProfiles?.(force) ?? ctx.collaboration.listProfiles()) }
  } catch (err) {
    return mapThrown(err)
  }
}

async function handleCollaborationRequest(payload: unknown, ctx: RpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.operateSession)
  if (denied) return denied
  const p = asRecord(payload)
  const parentSessionId = String(p.parentSessionId ?? '')
  if (!parentSessionId) {
    return { error: { code: 'invalid_argument', message: 'parentSessionId required' } }
  }
  if (!Array.isArray(p.launches)) {
    return { error: { code: 'invalid_argument', message: 'launches required' } }
  }
  const leaseId = String(p.leaseId ?? '').trim()
  if (!leaseId) {
    return { error: { code: 'invalid_argument', message: 'leaseId required' } }
  }
  try {
    ctx.leases.assertValid({
      resource: { environmentId: ctx.identity.environmentId, sessionId: parentSessionId },
      leaseId,
      generation: String(p.generation ?? ''),
      holderClientId: ctx.client.clientSessionId,
    })
    return {
      result: await ctx.collaboration.request({
        parentSessionId,
        launches: p.launches as Array<{
          launchId?: string
          agentId: string
          name: string
          role: string
          config?: Record<string, unknown>
        }>,
        // RPC path is controller-trusted; MCP tools set requireUserConfirm.
        requireUserConfirm: p.requireUserConfirm === true,
      }),
    }
  } catch (err) {
    return mapThrown(err)
  }
}

async function handleCollaborationStart(payload: unknown, ctx: RpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.operateSession)
  if (denied) return denied
  const p = asRecord(payload)
  const launchId = typeof p.launchId === 'string' ? p.launchId.trim() : ''
  if (!launchId) {
    return { error: { code: 'invalid_argument', message: 'launchId required' } }
  }
  // The requesting session: lease fence + launchId scope.
  const callerSessionId =
    typeof p.callerSessionId === 'string' && p.callerSessionId.trim()
      ? p.callerSessionId.trim()
      : typeof p.parentSessionId === 'string' && p.parentSessionId.trim()
        ? p.parentSessionId.trim()
        : ''
  if (!callerSessionId) {
    return {
      error: {
        code: 'invalid_argument',
        message: 'callerSessionId (or parentSessionId) required',
      },
    }
  }
  const leaseId = String(p.leaseId ?? '').trim()
  if (!leaseId) {
    return { error: { code: 'invalid_argument', message: 'leaseId required' } }
  }
  try {
    ctx.leases.assertValid({
      resource: { environmentId: ctx.identity.environmentId, sessionId: callerSessionId },
      leaseId,
      generation: String(p.generation ?? ''),
      holderClientId: ctx.client.clientSessionId,
    })
  } catch (err) {
    return mapThrown(err)
  }
  try {
    return {
      result: await ctx.collaboration.start({
        launchId,
        task: typeof p.task === 'string' ? p.task : undefined,
        formAnswers:
          p.formAnswers && typeof p.formAnswers === 'object'
            ? (p.formAnswers as Record<string, unknown>)
            : undefined,
        callerSessionId,
        controllerClientSessionId: ctx.client.clientSessionId,
      }),
    }
  } catch (err) {
    return mapThrown(err)
  }
}

/**
 * Mailbox RPCs act as the calling session: the host authorizes by the session
 * pair, so the caller must hold that session's control lease. Retrieve advances
 * the session's read cursor, so it is gated like send.
 */
function assertMailboxLease(p: Record<string, unknown>, sessionId: string, ctx: RpcContext): RpcResult | null {
  const leaseId = String(p.leaseId ?? '').trim()
  if (!leaseId) return { error: { code: 'invalid_argument', message: 'leaseId required' } }
  try {
    ctx.leases.assertValid({
      resource: { environmentId: ctx.identity.environmentId, sessionId },
      leaseId,
      generation: String(p.generation ?? ''),
      holderClientId: ctx.client.clientSessionId,
    })
    return null
  } catch (err) {
    return mapThrown(err)
  }
}

function handleCollaborationSend(payload: unknown, ctx: RpcContext): RpcResult {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.operateSession)
  if (denied) return denied
  const p = asRecord(payload)
  const sessionId = String(p.sessionId ?? p.fromSessionId ?? '')
  const content =
    typeof p.content === 'string'
      ? p.content
      : p.body !== undefined
        ? typeof p.body === 'string'
          ? p.body
          : JSON.stringify(p.body)
        : ''
  if (!sessionId) {
    return { error: { code: 'invalid_argument', message: 'sessionId required' } }
  }
  const leaseDenied = assertMailboxLease(p, sessionId, ctx)
  if (leaseDenied) return leaseDenied
  try {
    return {
      result: ctx.collaboration.send({
        sessionId,
        to: typeof p.to === 'string' ? p.to : undefined,
        content,
        clientMessageId: typeof p.clientMessageId === 'string' ? p.clientMessageId : undefined,
        urgent: p.urgent === true,
      }),
    }
  } catch (err) {
    return mapThrown(err)
  }
}

/**
 * A session on the calling controller linked `sessionId`: its mailbox tools run
 * there from now on. The caller must hold the session's lease, which also makes
 * it the Host Action controller those tools reach.
 */
function handleCollaborationLinkExternalPeer(payload: unknown, ctx: RpcContext): RpcResult {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.operateSession)
  if (denied) return denied
  if (!ctx.collaboration.linkExternalPeer) return unsupported('collaboration.linkExternalPeer')
  if (!clientDeclaresHostActionConsumer(ctx.client)) {
    return { error: { code: 'failed_precondition', message: 'Only a controller that answers Host Actions can link a session' } }
  }
  const p = asRecord(payload)
  const sessionId = typeof p.sessionId === 'string' ? p.sessionId.trim() : ''
  const peerSessionId = typeof p.peerSessionId === 'string' ? p.peerSessionId.trim() : ''
  const grantId = typeof p.grantId === 'string' ? p.grantId.trim() : ''
  if (!sessionId || !peerSessionId || !grantId) {
    return { error: { code: 'invalid_argument', message: 'sessionId, peerSessionId and grantId are required' } }
  }
  const leaseDenied = assertMailboxLease(p, sessionId, ctx)
  if (leaseDenied) return leaseDenied
  try {
    return { result: ctx.collaboration.linkExternalPeer({ sessionId, peerSessionId, grantId }) }
  } catch (err) {
    return mapThrown(err)
  }
}

function handleCollaborationRetrieve(payload: unknown, ctx: RpcContext): RpcResult {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.operateSession)
  if (denied) return denied
  const p = asRecord(payload)
  const sessionId = String(p.sessionId ?? '')
  if (!sessionId) {
    return { error: { code: 'invalid_argument', message: 'sessionId required' } }
  }
  const leaseDenied = assertMailboxLease(p, sessionId, ctx)
  if (leaseDenied) return leaseDenied
  try {
    return {
      result: ctx.collaboration.retrieve({
        sessionId,
        from: Array.isArray(p.from) ? p.from.filter((id): id is string => typeof id === 'string') : undefined,
        max: typeof p.max === 'number' ? p.max : undefined,
      }),
    }
  } catch (err) {
    return mapThrown(err)
  }
}
