import { verifyPayload } from '../crypto-util'
import { loopbackTunnelEnabled } from '../config'
import { dispatchRpc, clearWatchBuffersForClient, type RpcContext } from '../rpc/handlers'
import type { MiniAppRuntime } from '@superone/runtime/miniapp'
import { cancelMcpAppsInvocationsForClient, cancelMiniAppInvocationsForClient } from '@superone/runtime/server'
import { cancelCodexAccountLoginForClient } from '@superone/runtime/server/rpc-codex'
import { createCliRpcHostHooks } from '../rpc/host-hooks'
import {
  createMeshChannelAccept,
  meshRpcPort,
  meshStatus,
  pemFromRawPublicKey,
  syncMeshRecords,
} from '@superone/runtime/mesh'
import type { MeshMemberLinks } from '@superone/runtime/mesh/member-links'
import { createMemberRpcRouter } from '@superone/runtime/mesh/member-router'
import { runInstructedJoin } from '@superone/runtime/mesh/move'
import { keepMeshRelayRoom, ownMeshRelayRoute } from '@superone/runtime/mesh/relay-room'
import { keepMeshRouteHints, listenerMeshRoutes } from '@superone/runtime/mesh/route-hints'
import { keepMeshWakeCancels } from '@superone/runtime/mesh/target-wake'
import { openPairSocket } from '../mesh-command'
import type { AuthService } from '../auth/auth-service'
import type { NodeIdentity } from '../identity'
import type { NodeTerminalManager } from '../terminal/manager'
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
import type { AutomationService, AutomationStore } from '@superone/runtime/automations'
import type {
  NodeWebhookService,
  RelayWebhookRequestFrame,
  WebhookSecretStore,
  WebhookStore,
} from '@superone/runtime/webhooks'
import type { DraftControl } from '@superone/runtime/drafts'
import type { ArtifactZoneService } from '@superone/runtime/workspace'
import type { SessionProviderStore } from '@superone/runtime/session'
import {
  startNodeServer as startRuntimeNodeServer,
  type NodeServerHandle,
} from '@superone/runtime/server'

export type { NodeServerHandle }

export interface NodeServerOptions {
  identity: NodeIdentity
  auth: AuthService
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
  settingsConfigPath: string
  drafts: DraftControl
  artifacts: ArtifactZoneService
  automations: AutomationStore
  automationService: AutomationService
  webhooks: WebhookStore
  webhookSecrets: WebhookSecretStore
  webhookService: NodeWebhookService
  sessionProviders: SessionProviderStore
  bindHost: string
  /** This node's own links to other members of its mesh; stopped with the server. */
  memberLinks: MeshMemberLinks
  bindPort: number
  startedAt?: number
  simulatedHarness?: boolean
  /** Sidebar list notices. Absent on a host that still publishes durable list events only. */
  topicNotices?: RpcContext['topicNotices']
  botToolsReloader?: RpcContext['botToolsReloader']
  miniApps?: MiniAppRuntime
}

/** CLI host wrapper: injects RPC dispatch, watch cleanup, and harness hooks. */
export async function startNodeServer(opts: NodeServerOptions): Promise<NodeServerHandle> {
  const hooks = createCliRpcHostHooks(opts.settingsConfigPath)
  const startedAt = opts.startedAt ?? Date.now()
  const meshPort = meshRpcPort(opts.identity.nodeHome, {
    // An admin may have this node join another mesh by itself.
    runMovedJoin: (instruction) => runInstructedJoin(opts.identity.nodeHome, instruction, { openSocket: openPairSocket }),
  })
  const meshChannel = createMeshChannelAccept({
    nodeHome: opts.identity.nodeHome,
    privateKeyPem: opts.identity.privateKeyPem,
    enabled: () => hooks.experimentalMeshEnabled?.() === true,
    hold: (fingerprint) => opts.auth.meshSessionHold(fingerprint),
    onAccepted: (decision) => {
      if (!decision.fingerprint) return
      const member = meshStatus(opts.identity.nodeHome).members?.find((row) => row.key === decision.fingerprint)
      if (!member) return
      opts.auth.upsertMeshSession({
        fingerprint: member.key,
        publicKeyPem: pemFromRawPublicKey(Buffer.from(member.publicKey, 'hex')),
        kind: member.kind,
      })
    },
    onClientRoster: (roster) => {
      syncMeshRecords(opts.identity.nodeHome, Array.isArray(roster) ? roster as never : [])
    },
  })

  // Where a call for another environment goes out: over this node's own link to
  // the member that passed the capability to it. An environment that is no
  // other member of its mesh is answered as not this node.
  const { memberLinks } = opts
  const memberRouter = createMemberRpcRouter(
    (environmentId) => memberLinks.link(environmentId),
    { knows: (environmentId) => memberLinks.knows(environmentId), meshHome: () => opts.identity.nodeHome, drafts: opts.drafts },
  )
  // What a member asked a provider for through this node is taken back when this node stops passing the step on.
  const stopWakeCancels = keepMeshWakeCancels({ nodeHome: opts.identity.nodeHome, link: (environmentId) => memberLinks.link(environmentId) })

  const server = await startRuntimeNodeServer<RpcContext>({
    identity: opts.identity,
    auth: opts.auth,
    bindHost: opts.bindHost,
    bindPort: opts.bindPort,
    startedAt,
    verifyDeviceProof: verifyPayload,
    dispatchRpc,
    control: opts.leases,
    loopbackTunnel: { enabled: loopbackTunnelEnabled },
    meshChannel,
    openRoute: (client) => memberRouter.open(client),
    // Only mesh members are noted: a legacy controller's desktop tool waits for
    // its reconnect until the deadline instead of failing while it is away.
    onClientConnected: (clientSessionId) => {
      const kind = opts.auth.meshKind(clientSessionId)
      if (kind !== null) opts.sessions.noteHostActionConsumer(clientSessionId, kind === 'desktop')
    },
    onClientDisconnected: (clientSessionId) => {
      if (opts.auth.meshKind(clientSessionId) !== null) opts.sessions.noteHostActionConsumer(clientSessionId, false)
      opts.workspaceWatch.cancelForClient?.(clientSessionId)
      opts.workspaceTailWatch.cancelForClient?.(clientSessionId)
      clearWatchBuffersForClient(clientSessionId)
      cancelMcpAppsInvocationsForClient(clientSessionId)
      cancelMiniAppInvocationsForClient({ miniApps: opts.miniApps }, clientSessionId)
      void cancelCodexAccountLoginForClient(clientSessionId)
    },
    createRpcContext: () => ({
      identity: opts.identity,
      terminals: opts.terminals,
      projects: opts.projects,
      workspaceFs: opts.workspaceFs,
      workspaceGit: opts.workspaceGit,
      workspaceWatch: opts.workspaceWatch,
      workspaceTailWatch: opts.workspaceTailWatch,
      sessions: opts.sessions,
      harnesses: opts.harnesses,
      leases: opts.leases,
      events: opts.events,
      collaboration: opts.collaboration,
      idempotency: opts.idempotency,
      providers: opts.providers,
      settingsConfigPath: opts.settingsConfigPath,
      mesh: meshPort,
      drafts: opts.drafts,
      artifacts: opts.artifacts,
      automations: opts.automations,
      automationService: opts.automationService,
      webhooks: opts.webhooks,
      webhookSecrets: opts.webhookSecrets,
      webhookService: opts.webhookService,
      sessionProviders: opts.sessionProviders,
      hooks,
      startedAt,
      simulatedHarness: opts.simulatedHarness,
      ...(opts.topicNotices ? { topicNotices: opts.topicNotices } : {}),
      ...(opts.botToolsReloader ? { botToolsReloader: opts.botToolsReloader } : {}),
      ...(opts.miniApps ? { miniApps: opts.miniApps } : {}),
    }),
  })
  let meshRelayRoom: ReturnType<typeof keepMeshRelayRoom> | null = null
  opts.webhookService.bindRelay({
    getRelayContext: () => {
      const ctx = meshRelayRoom?.getRelayContext()
      if (!ctx) return null
      return {
        ...ctx,
        auth: {
          kind: 'meshIdentity',
          publicKeyPem: opts.identity.publicKeyPem,
          privateKeyPem: opts.identity.privateKeyPem,
        },
      }
    },
    sendWebhookSync: (hookIds) => meshRelayRoom?.sendWebhookSync(hookIds) ?? false,
  })
  meshRelayRoom = keepMeshRelayRoom({
    nodeHome: opts.identity.nodeHome,
    identity: opts.identity,
    enabled: () => hooks.experimentalMeshEnabled?.() === true,
    onSocket: (socket) => server.acceptChannelSocket(socket),
    onWebhookRequest: (frame) =>
      opts.webhookService.handleRelayWebhookFrame(frame as unknown as RelayWebhookRequestFrame) as unknown as Promise<Record<string, unknown>>,
    onWebhookSynced: (tokens) => opts.webhookService.cacheSyncedTokens(tokens),
    onStatus: (connected) => {
      if (connected) void opts.webhookService.syncRelayRoutes().catch(() => {})
    },
  })
  // Where other members reach this node: its listener's private addresses, and its mesh room on its relay.
  const listenPort = Number(new URL(server.url).port)
  const meshRouteHints = keepMeshRouteHints({
    nodeHome: opts.identity.nodeHome,
    enabled: () => hooks.experimentalMeshEnabled?.() === true,
    routes: () => {
      const relay = ownMeshRelayRoute(opts.identity.nodeHome)
      return [...listenerMeshRoutes(opts.bindHost, listenPort), ...(relay ? [{ kind: 'relay' as const, url: relay }] : [])]
    },
  })
  const close = server.close.bind(server)
  server.close = async () => {
    meshRouteHints.stop()
    meshRelayRoom.stop()
    stopWakeCancels()
    memberLinks.stop()
    memberRouter.close()
    await close()
  }
  // A revoked or suspended client loses its sessions and terminals now, not when its leases expire.
  opts.auth.onRevoke = (clientSessionId) => {
    server.closeSocketsForClient(clientSessionId)
    opts.leases.revokeHolder(clientSessionId)
  }
  return server
}
