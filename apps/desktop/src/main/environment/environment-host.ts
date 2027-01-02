import type { AdvertisedHarnessId, EnvironmentUsageSample } from '@superone/shared/environment'
import { isEnvironment } from '@superone/shared/environment'
import { environmentMentionStatus } from '@superone/shared/environment-mention'
import type { DetailTarget, DetailUpdate } from '@superone/shared/environment/detail'
import type { RpcStreamHandlers } from '@superone/shared/environment/rpc-connection'
import type { TunnelStream, TunnelStreamHandlers, TunnelTarget } from '@superone/shared/environment/loopback-tunnel'
import type { NodeAgentSettings, NodeAgentSettingsPatch, SandboxProbeRpcResult, SettingsGetResult, SettingsPatchResult, TopicCatchUpFrame, TopicSubscribeInput } from '@superone/shared/environment'
import type { RemoteTopicStream } from './remote-topic-followers'
import { followsWorkspaceOnly, openResumableTopicStream, type ParkedTopicReader } from './resumable-topic-stream'
import type { RemoteTerminalNode } from './remote-terminal-controller'
import type { EnvironmentRpcClient } from './environment-rpc-client'
import type { ProviderBundle } from '@superone/shared/platform-registry'
import { notifySessionClosed } from '../session/session-list-watch'
import { currentControlScope } from '../session/control-context'
import { SESSION_LIST_OPERATION_METHODS, type SessionListOperationMethod, type SessionListOperationMethods } from '@superone/shared/environment/session-operations'
import { COMPOSER_CALL_METHODS, type ComposerCallMethod, type ComposerCallMethods } from '@superone/shared/environment/composer-requests'
import { MOD_UI_MUTATING_OPS, MOD_UI_UNAVAILABLE, type ModUiOp, type ModUiRequest } from '@superone/shared/mod-ui'
import { parseMessageDisplay } from '@superone/shared/message-display'
import { forwardedVoiceDelegation } from '@superone/shared/voice-delegation'
import { assertDevChannelTarget, remoteDataChannel, remoteSuperoneHome, remoteNodePort } from './remote-data-path'
import { packDevCli, type DevCliPackage } from './dev-cli-package'
import {
  harnessAdvertisementChanged,
  harnessAdvertisementKey,
} from './harness-catalog-refresh'
import { app } from 'electron'
import { join } from 'node:path'
import { ensureShellPath } from '../shell-path'
import { resolveBotSecretConfirm } from '../mcp/bot-secret-confirm'
import type {
  ArtifactGetRequest,
  ArtifactGetResult,
  ArtifactListRequest,
  ArtifactListResult,
  ArtifactPutRequest,
  ArtifactPutResult,
  ArtifactStatResult,
  EndpointProfile,
  PairRemoteInput,
  RepairPairingInput,
  EnvironmentGateway,
  EnvironmentOs,
  WorkspaceEntry,
  EnvironmentInstallProgress,
  EnvironmentListItem,
  EnvironmentUsageReport,
  ExecutionEnvironmentDescriptor,
  NodeUpgradeAvailability,
  ProjectRef,
  SessionLoadResult,
  SupervisorSnapshot,
  ResourceProvider,
} from '@superone/shared/environment'
import {
  SESSION_DURABLE_EVENT,
  TEMP_FILE_RPC_METHODS,
  servesMethod,
  DESKTOP_APP_UPDATE_METHOD,
  DESKTOP_UPGRADE_REQUIRED,
  PROTOCOL_GENERATION,
  decideRemoteCliAction,
  refusingPeerProtocolMax,
  isControlReleasedError,
  controlHeldBy,
  desktopUpgradeRequiredMessage,
  shouldBlockDesktopForNewerNode,
  shouldOfferNodeUpgrade,
  sshArgsForSpec,
  tunnelSpecFromEndpoint,
} from '@superone/shared/environment'
import { AsyncCoalescer } from '@superone/runtime/async-coalescer'
import { EnvironmentRegistryImpl } from './environment-registry'
import { ArtifactTransferService } from './artifact-transfer-service'
import { meshDesktopCatalog } from './mesh-desktop-catalog'
import { MeshEnvironmentClient } from './mesh-environment-client'
import { isMeshEnvironment } from './mesh-environment-id'
import { meshEnvironmentFile } from './mesh-environment-file'
import { NodeConnectionManager } from './node-connection-manager'
import { NodeCredentialStore } from './node-credential-store'
import { WorkspaceRouter } from './workspace-router'
import type { MemberLink } from '@superone/runtime/mesh/member-router'
import { meshStatus } from '@superone/runtime/mesh/store'
import { probeEndpointHealth } from './endpoint-probes'
import { isRouteIndependentFailure, type KnownEnvironmentRecord, type ResolvedNodeRoute } from './node-connection-manager'
import { NodeRouteResolver, cachedNodeLanDiscovery, type NodeRouteTarget } from './node-route-resolver'
import type { CodexMcpOauthLoginOptions } from '@superone/shared/agent-types'
import { SshTunnelManager } from './ssh-tunnel-manager'
import { formatConnectionLog } from './connection-log'
import { shouldAbortRemoteSessionDrain } from './session-drain-policy'
import { RemoteSessionFeed, type RemoteSessionListener } from './remote-session-feed'
import { mirrorWindowMessageAttachments } from '../attachment-originals'
import { afterStreamedEvents, applyDesktopWindowPatch, DESKTOP_FOLD_BUDGET, presentDesktopWindowPatch, readDesktopSessionWindow, windowSnapshot, type DesktopWindowPatch } from './remote-transcript-window'
import { DESKTOP_WINDOW_HOLDER_PREFIX, desktopWindowHolder } from '@superone/shared/environment/transcript-window'
import { desktopVoiceSignal } from './voice-signal-route'
import type { TranscriptWindowSync } from '@superone/shared/transcript-window/window-sync'
import { MAX_HELD } from '@superone/runtime/stream/delivery/window-views'
import { remoteListObserver, type ScheduleEvent, type SessionActivityEvent } from './remote-list-observer'
import { invalidateRemoteGitReadsForConnection } from './remote-file-tree'
import type { SessionActivity } from '@superone/shared/session-activity'
import { createRemoteSession, type RemoteSessionCreateInput } from './create-remote-session'
import {
  bootstrapNodeOverSsh,
  resolveRemoteNodeHome,
  restartNodeOverSsh,
  type RemoteRestartOptions,
  type SshBootstrapOptions,
  type SshBootstrapResult,
} from './ssh-bootstrap'
import {
  repairPairingOverSsh as runSshPairingRepair,
  selectSshRepairProfile,
} from './ssh-repair'
import { sshCapture } from './ssh-forward'
import {
  installNodeFromPackage,
  installNodeFromRegistry,
  preflightBlocker,
  probeRemoteHost,
  type InstallResult,
  type PackageInstallOptions,
  type RegistryInstallOptions,
  type RemoteHostProbe,
  type SshTarget,
} from './remote-install'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join as pathJoin, resolve as pathResolve } from 'node:path'
import { readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import type { ProjectExtraDirsPatch } from '@superone/shared/project-extra-dirs'
import { getRecentFolders, addRecentFolder, removeRecentFolder, updateProject, getProjectId, getProjectPathById } from '../recent-folders'
import { listSessionsForProjectId, listPinnedSessions as listLocalPinnedSessions, listSettledSessions as listLocalSettledSessions, searchSessionsByTitle as searchLocalSessionsByTitle } from '../db/db-sessions'
import { searchLocalSessionContentAsync } from '../search/search-worker-client'
import { parseRemoteSessionContentHits } from './session-content-search'
import type {
  ClonedProject,
  DraftListEntry,
  DraftGateway,
  DraftOpenResult,
  DraftRecord,
  DraftUpsertRequest,
  ProjectSnapshot,
} from '@superone/shared/environment'
import type { ScheduledSendPatch, ChatMessage, PinnedSessionEntry, SessionContentSearchHit, SessionHistoryEntry, SettledSessionPage } from '@superone/shared/agent-types'
import type { SessionTitleSearchOptions } from '@superone/shared/session-title-search'
import { SESSION_CALL_METHODS, SESSION_CALL_READS, type SessionCallMethod, type SessionCallMethods, type SessionForkRequestInput, type SessionPermissionAnswer, type SessionPlanAnswer, type SessionQuestionAnswer, type SessionSendRequest, type SessionSettingsPatch } from '@superone/shared/environment/session-requests'
import { getScheduledSend, getScheduledSendRemoteTarget } from '../db/db-scheduled-sends'
import { hostPathsEqual, parseRemoteProjectKey, remoteProjectKey } from '@superone/shared/remote-resource-key'
import { RoutedControlPresence } from '../node-host/routed-control-presence'
import { mapRemoteSessionRow } from './remote-session-row'
import {
  deletePendingDraft,
  enqueuePendingDraft,
  isPendingDraftQueued,
  listFlushablePendingDrafts,
  listPendingDrafts,
  mergePendingIntoDrafts,
  recordPendingDraftFailure,
} from '../db/db-drafts'
import { flushPendingDraftItem } from '../pending-draft-flush'
import { isRouteUnavailable, RemoteEnvironmentGateway } from './remote-environment-gateway'
import { MemberInvocations } from './member-invocations'
import { DesktopMemberLinks } from './desktop-member-links'
import type { NamedInvocation } from '@superone/runtime/mesh/target'
import { isMemberInvocation, memberInvocationId } from './member-invocation-id'
import { listLiveDeliveries, nextDeliveryDueAt } from '../db/db-session-deliveries'
import {
  RemoteHostActionConsumer,
  type HostActionExecutor,
} from './remote-host-action-consumer'

export interface EnvironmentHostOptions {
  /** Desktop-owned schedules created before nodes exposed scheduling RPC. Read/cancel only. */
  legacyScheduledSends?: {
    get(connectionId: string, sessionId: string): import('@superone/shared/agent-types').ScheduledSend | null
    clear(sessionId: string): void
  }

  /** mDNS lookup of desktop nodes on this network (LAN base URLs per environment id). */
  discoverLan?: (environmentId: string) => Promise<string[]>
  /** Injectable for tests; production opens real `ssh -L` forwards. */
  tunnels?: SshTunnelManager
  /** Injectable for tests; production shells out to the system OpenSSH client. */
  bootstrapOverSsh?: (opts: SshBootstrapOptions) => Promise<SshBootstrapResult>
  probeHost?: (target: SshTarget) => Promise<RemoteHostProbe>
  installFromRegistry?: (opts: RegistryInstallOptions) => Promise<InstallResult>
  /** Injectable for tests; production stops and restarts the node over SSH. */
  restartNode?: (opts: RemoteRestartOptions) => Promise<void>
  /** Injectable for tests; production packs the dev-channel CLI from this checkout. */
  packDevCli?: () => Promise<DevCliPackage>
  installFromPackage?: (opts: PackageInstallOptions) => Promise<InstallResult>
  /** Default package version for registry installs (tests / overrides). */
  defaultCliVersion?: string
  /**
   * Host Action executor. Injectable stub for tests; production will wire real
   * desktop tools later. When omitted, a no-op fail executor is used so the
   * consumer loop still runs without calling the MCP surface.
   */
  hostActionExecutor?: HostActionExecutor
  hostActionConcurrency?: number
  hostActionPollWaitMs?: number
}

export interface AddRemoteOverSshInput {
  /** OpenSSH destination: `user@host` or a `~/.ssh/config` Host alias. */
  destination: string
  /**
   * Absolute path to `superone` on the remote host. Optional: when omitted the
   * host is probed and, if missing, `@super-one/cli` is installed with its npm.
   */
  remoteExec?: string
  /** Pinned CLI version for registry installs; defaults to desktop app version. */
  packageVersion?: string
  remotePort?: number
  remoteNodeHome?: string
  sshPort?: number
  identityFile?: string
  label?: string
}

/** Node events that change what a session list shows. */
/**
 * Main-process environment host — constructs the product path for local + remote
 * gateways, WorkspaceRouter, and credential-backed reconnection.
 */
/** A remote session this desktop follows. */
interface FollowedRemoteSession {
  input: RemoteSessionTarget
  unfollow: () => void
}

/** Which remote session, and how its events route into the chat. */
interface RemoteSessionTarget {
  sessionId: string
  /** Desktop project key for AgentEvent routing (`remote:<id>:<path>`). */
  projectPath?: string
  providerId?: string
}

interface RemoteSessionOpen extends RemoteSessionTarget {
  limit?: number
  before?: number
  full?: boolean
  /** Chat open and history paging. Full reads and the realtime refresh omit it. */
  transcript?: boolean
  viewport?: { width: number; height: number }
  anchor?: { messageId: string; key?: string }
  direction?: 'before' | 'after' | 'around'
}

/**
 * Write to main.log. The logger loads lazily: a static ../logger import pulls
 * @electron-toolkit/utils and breaks tests that partially mock `electron`.
 */
function logMain(level: 'info' | 'warn', line: string): void {
  void import('../logger').then(({ default: log }) => log[level](line)).catch(() => console[level](line))
}

/** A fold read the host rejected because the revision the chat holds is gone. */
function isStaleFoldRead(error: unknown): boolean {
  const code = (error as { code?: string } | null)?.code
  return code === 'failed_precondition' || code === 'not_found'
}

/**
 * `session.listSettled` grew a total. A node that still returns the row array
 * has no separate count, so the page length stands in for it.
 */
function settledPageFromRpc(raw: unknown): { sessions: unknown[]; total: number } {
  if (Array.isArray(raw)) return { sessions: raw, total: raw.length }
  if (raw && typeof raw === 'object') {
    const record = raw as { sessions?: unknown; total?: unknown }
    if (Array.isArray(record.sessions)) {
      const total = typeof record.total === 'number' && Number.isFinite(record.total)
        ? record.total
        : record.sessions.length
      return { sessions: record.sessions, total }
    }
  }
  return { sessions: [], total: 0 }
}

/** How long after a resume / network wake a reused tunnel counts as suspect. */
const LIFECYCLE_WAKE_WINDOW_MS = 30_000
const SESSION_LIST_WATCH_RETRY_MS = 1_000

/** A peer desktop downloads a full app build before it restarts. */
const PEER_DESKTOP_UPDATE_TIMEOUT_MS = 30 * 60_000
const PEER_DESKTOP_UPDATE_POLL_MS = 5_000

export class EnvironmentHost {
  readonly registry: EnvironmentRegistryImpl
  readonly credentials: NodeCredentialStore
  readonly connections: NodeConnectionManager
  readonly workspaceRouter: WorkspaceRouter
  readonly tunnels: SshTunnelManager
  /** Route of each dial: LAN, Tailscale, SSH forward or relay. */
  private readonly routes: NodeRouteResolver
  private readonly knownPath: string
  private readonly bootstrap: (opts: SshBootstrapOptions) => Promise<SshBootstrapResult>
  private readonly probeHost: (target: SshTarget) => Promise<RemoteHostProbe>
  private readonly installFromRegistry: (opts: RegistryInstallOptions) => Promise<InstallResult>
  private readonly restartNode: (opts: RemoteRestartOptions) => Promise<void>
  private readonly packDevCli: () => Promise<DevCliPackage>
  private readonly installFromPackage: (opts: PackageInstallOptions) => Promise<InstallResult>
  private readonly defaultCliVersion: string | undefined
  private readonly statusListeners = new Set<(snapshot: SupervisorSnapshot) => void>()
  /** Last snapshot per connection, so list() reports state without a live socket. */
  private readonly lastStatus = new Map<string, SupervisorSnapshot>()
  /** Advertised harness ids last applied for a connected node. */
  private readonly advertisedHarnessKeys = new Map<string, string>()
  private readonly harnessCatalogListeners = new Set<(snapshot: SupervisorSnapshot) => void>()
  /** One remote project snapshot per live connection generation. */
  private readonly remoteProjectCache = new Map<
    string,
    { generation: number; projects: ProjectSnapshot[] }
  >()
  private readonly draftFlushes = new AsyncCoalescer<{ flushed: number; failed: number }>()
  private readonly remoteProjectLoads = new Map<
    string,
    { generation: number; promise: Promise<ProjectSnapshot[]> }
  >()
  /** One Host Action consumer per live connectionId. */
  private readonly hostActionConsumers = new Map<string, RemoteHostActionConsumer>()
  /** The member connection id files for a session host go under, by the connection of this desktop's own that carries them. */
  private readonly memberDeliveries = new Map<string, string>()
  /** Connections this desktop dialed to session hosts that asked it to run tools; none of them is a pairing. */
  private readonly memberInvocations: MemberInvocations
  /** This desktop's own links to members it has no pairing with, dialed with its member key. */
  readonly memberLinks = new DesktopMemberLinks({
    paired: (environmentId, key) => {
      const local = this.registry.getLocal()
      return local.getEnvironmentId() === environmentId || local.environmentAliases.includes(environmentId) ||
        this.connections.listKnown({ pairedOnly: true }).some(item =>
          item.environmentId === environmentId || item.environmentAliases?.includes(environmentId) || item.nodePublicKeyFingerprint === key)
    },
    onEnvironment: (key, route, gap, meshId) => this.connections.meshEnvironments.update(key, route, gap, meshId),
    restoreEnvironments: (meshId) => this.connections.meshEnvironments.restore(meshId),
    pairing: (environmentId, meshId) => {
      const known = this.connections.listKnown({ pairedOnly: true }).find((item) => item.environmentId === environmentId)
      const link = known ? this.connections.meshPeerLink(known.connectionId) : null
      return link ? { client: { rpc: (method, payload, target) => link.rpc(method, payload, target, meshId) } } : null
    },
    log: { info: (line) => logMain('info', line), warn: (line) => logMain('warn', line) },
  })
  /**
   * Deferred artifact uploads (session-sync-zone.md §8.6); one worker per live
   * connection, started and stopped with its Host Action consumer. Null until
   * `enableArtifactTransfers` — the production singleton turns it on, unit
   * tests that never open the desktop database leave it off.
   */
  private transfers: ArtifactTransferService | null = null
  private readonly legacyScheduledSends: EnvironmentHostOptions['legacyScheduledSends']
  private readonly hostActionExecutor: HostActionExecutor
  private readonly hostActionConcurrency: number
  private readonly hostActionPollWaitMs: number
  /** Coalesce concurrent app-resume / network storms; drain latest reason. */
  private wakeAllInFlight: Promise<void> | null = null
  private pendingWakeReason: 'app-resume' | 'app-suspend' | 'network-online' | 'network-offline' | null =
    null
  /** When the last resume / network wake started; reused tunnels get a short check right after one. */
  private lifecycleWakeAt = 0
  /** Per-connection connect single-flight (startup / wake / manual Connect). */
  private readonly connectInFlight = new Map<string, Promise<ExecutionEnvironmentDescriptor>>()
  /** Single-flight automated SSH re-pair per connectionId. */
  private readonly repairOverSshInFlight = new Map<string, Promise<ExecutionEnvironmentDescriptor>>()
  /** Name this computer shows for itself. Absent means the descriptor's name. */
  private localDisplayName: string | null = null
  /** Connection ids in the order the user arranged them. Unlisted ids follow. */
  private environmentOrder: string[] = []

  /** Name this computer shows for itself, as the sidebar does. */
  async localLabel(): Promise<string> {
    return this.localDisplayName || (await this.registry.getLocal().getDescriptor()).label
  }

  constructor(userDataDir?: string, options: EnvironmentHostOptions = {}) {
    this.legacyScheduledSends = options.legacyScheduledSends
    const dataDir = userDataDir || app.getPath('userData')
    mkdirSync(dataDir, { recursive: true })
    this.knownPath = join(dataDir, 'known-environments.json')
    this.localDisplayName = this.readLocalDisplayName()
    this.environmentOrder = this.readEnvironmentOrder()
    this.credentials = new NodeCredentialStore(dataDir)
    // Production default: real desktop MCP tool surface (browser_snapshot, …).
    // Lazy require avoids pulling MCP/electron into pure unit tests that only
    // inject a stub executor.
    this.hostActionExecutor =
      options.hostActionExecutor ??
      (async (claimed, signal, connectionId) => {
        const { desktopHostActionExecutor } = await import('./host-action-executor')
        return desktopHostActionExecutor(claimed, signal, connectionId)
      })
    this.hostActionConcurrency = Math.max(2, options.hostActionConcurrency ?? 2)
    this.hostActionPollWaitMs = options.hostActionPollWaitMs ?? 10_000
    this.memberInvocations = new MemberInvocations({
      // This desktop's connection to that host polls for the same client session, so either may claim a call the
      // session addressed to its controller: it runs as on that connection.
      executor: (claimed, signal, id) => this.hostActionExecutor(
        claimed, signal, claimed.meshGrants ? id : this.answeringMeshEntry(this.environmentIdOf(id))?.record.connectionId ?? id),
      concurrency: this.hostActionConcurrency,
      pollWaitMs: this.hostActionPollWaitMs,
      transfers: () => this.transfers && {
        start: (connectionId) => this.transfers?.start(connectionId),
        // Files still owed leave over this desktop's own connection to that host while it has one.
        stop: (connectionId) => { if (![...this.memberDeliveries.values()].includes(connectionId)) this.transfers?.stop(connectionId) },
      },
      carried: (environmentId) => {
        const live = this.answeringMeshEntry(environmentId)?.live
        return live ? { gateway: live.gateway, environmentId } : null
      },
      owes: (connectionId) => listLiveDeliveries(connectionId, Date.now()).length > 0 || nextDeliveryDueAt(connectionId) !== null,
    })
    this.registry = new EnvironmentRegistryImpl({
      dataDir,
      listProjects: async () =>
        getRecentFolders().map(
          (f): ProjectSnapshot => ({
            projectId: f.id,
            path: f.path,
            name: f.name,
            extraDirs: f.extraDirs ?? [],
            lastActiveAt: Date.parse(f.lastOpened) || undefined,
          }),
        ),
      getProject: async (projectId) => {
        const f = getRecentFolders().find((x) => x.id === projectId)
        if (!f) return null
        return {
          projectId: f.id,
          path: f.path,
          name: f.name,
          extraDirs: f.extraDirs ?? [],
          lastActiveAt: Date.parse(f.lastOpened) || undefined,
        }
      },

    })
    this.tunnels = options.tunnels ?? new SshTunnelManager()
    this.routes = new NodeRouteResolver({
      discoverLan: options.discoverLan ?? cachedNodeLanDiscovery(),
      probe: (baseUrl, target) => probeNodeIdentity(baseUrl, target),
      openSshForward: (target, profile) => this.openSshForward(target as KnownEnvironmentRecord, profile),
    })
    this.bootstrap = options.bootstrapOverSsh ?? bootstrapNodeOverSsh
    this.probeHost = options.probeHost ?? probeRemoteHost
    this.installFromRegistry = options.installFromRegistry ?? installNodeFromRegistry
    this.restartNode = options.restartNode ?? restartNodeOverSsh
    this.packDevCli = options.packDevCli ?? packDevCli
    this.installFromPackage = options.installFromPackage ?? installNodeFromPackage
    this.defaultCliVersion = options.defaultCliVersion
    this.connections = new NodeConnectionManager({
      credentialStore: this.credentials,
      loadKnownEnvironments: () => this.loadKnown(),
      saveKnownEnvironment: (env) => this.saveKnown(env),
      deleteKnownEnvironment: (connectionId) => this.deleteKnown(connectionId),
      meshEnvironmentStore: meshEnvironmentFile(dataDir, (line) => logMain('warn', line)),
      onSupervisorState: (snapshot) => this.publishStatus(snapshot),
      onConnected: (connectionId) => this.syncMeshPeer(connectionId),
      // Existing-connection dials (including first) rebuild tunnels here under the
      // supervisor. Pairing still skips the first resolve so bootstrap adopt() is
      // not raced (see resolveEndpointFromFirstAttempt).
      resolveReconnectRoute: (known) => this.routes.resolve(known),
      onRouteFailed: (known, route) => this.routes.markFailed(known, route),
      betterRoute: (known, current) => this.routes.betterRoute(known, current),
    })
    this.registry.setConnectionManager(this.connections)
    this.workspaceRouter = new WorkspaceRouter((environmentId) => this.registry.get(environmentId))
  }

  /** Device mesh: bind to a connected member and exchange what each side offers the other. */
  private async syncMeshPeer(connectionId: string): Promise<void> {
    const link = this.connections.meshPeerLink(connectionId)
    if (!link) return
    this.watchMeshOffers(connectionId)
    await import('../node-host/mesh-peer-sync')
      .then(({ syncMeshPeer, watchLocalMeshOffers }) => {
        watchLocalMeshOffers((except) => this.syncMeshPeers(except))
        return syncMeshPeer(link)
      })
      .catch((err) => logMain('warn', `[mesh] peer sync failed for ${connectionId}: ${err instanceof Error ? err.message : String(err)}`))
  }

  private readonly meshOfferClients = new WeakSet<object>()

  /** A member says what it offers this desktop changed: exchange with it again. One subscription per live client. */
  private watchMeshOffers(connectionId: string): void {
    const client = this.connections.getClient(connectionId)
    if (!client || this.meshOfferClients.has(client)) return
    this.meshOfferClients.add(client)
    client.onClientEvent((event) => {
      if (event.type === 'mesh_offers_changed') this.syncMeshPeer(connectionId)
    })
  }

  /** Carries the connections of members this desktop passes a paired environment on to (`mesh/member-tunnel.ts`). */
  readonly memberCarrier = {
    carries: (memberKey: string): boolean => this.connections.listKnown({ pairedOnly: true }).some((known) =>
      known.nodePublicKeyFingerprint.toLowerCase() === memberKey && this.connections.meshPeerLink(known.connectionId) !== null
      && this.gatewayForConnection(known.connectionId)?.cachedDescriptor?.capabilities.passedOnGrantsV1 === true),
    dial: async (environmentId: string) => {
      const known = this.connections.listKnown({ pairedOnly: true }).find((item) => item.environmentId === environmentId)
      const link = known ? this.connections.meshPeerLink(known.connectionId) : null
      if (!known || !link) throw Object.assign(new Error('environment is not connected'), { code: 'unavailable' })
      // The environment admits the member by the steps it was last told.
      const { syncMeshPeer } = await import('../node-host/mesh-peer-sync')
      await syncMeshPeer(link)
      return this.connections.openSocket(known.connectionId)
    },
  }

  /** A member's connection closed: what it passed to this desktop is unreachable until it is back. */
  private dropMeshPeer(connectionId: string): void {
    const nodeKey = this.connections.nodeKeyOf(connectionId)
    if (!nodeKey) return
    void import('../node-host/mesh-peer-sync')
      .then(({ meshPeerDisconnected }) => meshPeerDisconnected(nodeKey))
      .catch(() => {})
  }

  /** RPC on a connected environment, for editing what that mesh member grants this desktop; null while not connected. `meshId`: the mesh its calls are made in. */
  meshMemberLink(environmentId: string, meshId?: string): { rpc(method: string, payload?: unknown, environmentId?: string): Promise<unknown> } | null {
    const known = this.connections.listKnown().find((item) => item.environmentId === environmentId)
    const pairing = known && !isMeshEnvironment(known.connectionId) ? this.connections.meshPeerLink(known.connectionId) : null
    if (pairing) return { rpc: (method, payload, target) => pairing.rpc(method, payload, target, meshId) }
    const client = known && isMeshEnvironment(known.connectionId) ? this.connections.getClient(known.connectionId) : this.memberInvocations.link(environmentId)
    return client && { rpc: (method, payload, target) => client.rpc(method, payload, target, undefined, undefined, meshId) }
  }

  /** Get fresh route hints from existing pairings before probing unpaired members. */
  async refreshMeshDevices(memberKey?: string, home?: string) {
    const links = this.memberLinks.current()
    if (!links) return []
    const paired = this.connections.connectedIds().filter(id =>
      !isMeshEnvironment(id) && (!memberKey || this.connections.nodeKeyOf(id)?.toLowerCase() === memberKey))
    await Promise.all(paired.map(id => this.syncMeshPeer(id)))
    return links.refresh(memberKey, home)
  }

  /** Re-run the device-mesh exchange on every connected environment, after this desktop's grants or offers changed. */
  syncMeshPeers(exceptNodeKey?: string): void {
    // Its own links look at every member again too; this also starts them once the desktop is in a mesh.
    void this.memberLinks.current()?.sync()
    for (const connectionId of this.connections.connectedIds()) {
      if (exceptNodeKey && this.connections.nodeKeyOf(connectionId)?.toLowerCase() === exceptNodeKey) continue
      this.syncMeshPeer(connectionId)
    }
  }

  getLocalGateway(): EnvironmentGateway {
    return this.registry.getLocal()
  }

  getGateway(environmentId: string): EnvironmentGateway | null {
    return this.registry.get(environmentId)
  }

  /** Shows who controls a session on a node through this desktop. */
  private readonly routedPhonePresence = new RoutedControlPresence(environmentId => {
    const target = this.routeTarget(environmentId)
    const known = this.connections.listKnown().find(item => item.environmentId === environmentId)!
    return { client: target.client, projectKey: path => remoteProjectKey(known.connectionId, path) }
  }, event => this.agentEventSink?.(event), error => logMain('warn', `[routed-control] ${String(error)}`))

  publishPhoneControl(resource: import('@superone/shared/environment').SessionRef | import('@superone/shared/environment').TerminalRef,
    lease: import('@superone/shared/environment').ControlLease | null,
    holder: import('@superone/shared/environment').SessionControlHolder | null = null): void {
    this.routedPhonePresence.changed(resource, lease, holder)
  }

  private connectedClient(environmentId: string) {
    const known = this.connections.listKnown().find(item => item.environmentId === environmentId)
    if (!known) throw Object.assign(new Error('Unknown remote environment'), { code: 'not_found' })
    const client = this.connections.getClient(known.connectionId)
    if (!client || !this.connections.isConnected(known.connectionId)) throw Object.assign(new Error('Remote environment is disconnected'), { code: 'unavailable' })
    return { known, client }
  }

  /** Whether this desktop's connection to an environment belongs to a mesh other than the one at `home`. A pairing belongs to none. */
  private inAnotherMesh(environmentId: string, home: string): boolean {
    const known = this.connections.listKnown().find(item => item.environmentId === environmentId)
    return !!known && isMeshEnvironment(known.connectionId)
      && this.connections.meshEnvironments.get(known.connectionId)?.meshId !== meshStatus(home).meshId
  }

  /** Call a member about the mesh at `home`. A pairing serves every mesh both ends are in, so the call names it. */
  async rpcInMesh<T = unknown>(environmentId: string, home: string, method: string, payload: Record<string, unknown> = {}): Promise<T> {
    if (this.inAnotherMesh(environmentId, home)) return this.memberLinks.link(environmentId, home).client.rpc<T>(method, payload, environmentId)
    const link = this.meshMemberLink(environmentId, meshStatus(home).meshId)
    if (!link) throw Object.assign(new Error('This device is not connected to that member'), { code: 'unavailable' })
    return await link.rpc(method, payload) as T
  }

  /** Call a method on a connected environment. */
  rpcToEnvironment<T = unknown>(environmentId: string, method: string, payload: unknown): Promise<T> {
    return this.connectedClient(environmentId).client.rpc<T>(method, payload, environmentId)
  }

  /** Connected environments and the path each is reached over (LAN, Tailscale, SSH, relay). */
  connectedEnvironmentPaths(): Map<string, import('@superone/shared/environment').NodeLinkPath> {
    const paths = new Map<string, import('@superone/shared/environment').NodeLinkPath>()
    for (const known of this.connections.listKnown()) {
      const path = this.connections.getActivePath(known.connectionId)
      if (path && known.environmentId) paths.set(known.environmentId, path)
    }
    return paths
  }

  /**
   * Where the member router sends a phone's or a member's call. A pairing with this desktop does not confer
   * what other members grant this desktop, so an environment held only through the mesh is for a caller the
   * router admitted as a `member`, by what this desktop passes on to it.
   */
  phoneRouteTarget(environmentId: string, caller: 'member' | 'paired' = 'paired', home?: string): MemberLink {
    // A member's call stays in the mesh it came in by, so it never borrows a connection of another one.
    if (caller === 'member' && home && this.inAnotherMesh(environmentId, home)) return this.memberLinks.link(environmentId, home)
    const { known } = this.connectedClient(environmentId)
    if (caller !== 'member' && isMeshEnvironment(known.connectionId)) {
      throw Object.assign(new Error('This device is shared through the mesh. Join the mesh on this phone, then pass the device on to it.'), { code: 'forbidden' })
    }
    return this.routeTarget(environmentId)
  }

  private routeTarget(environmentId: string) {
    const { known, client } = this.connectedClient(environmentId)
    // A rejoin after the node came back reads its cut over the connection of that time.
    const join = (input: Omit<TopicSubscribeInput, 'subscriptionId'>, handlers: RpcStreamHandlers) =>
      this.topicFollower(known.connectionId, this.connectedClient(environmentId).client, environmentId)(input, handlers)
    return {
      client, environmentId,
      // A phone's workspace topics outlive this desktop's feed of the node; session readers recover on their own.
      follow: (input: Omit<TopicSubscribeInput, 'subscriptionId'>, handlers: RpcStreamHandlers) => followsWorkspaceOnly(input.topics)
        ? openResumableTopicStream(join, input, handlers, reader => this.parkTopicReader(known.connectionId, reader))
        : this.topicFollower(known.connectionId, client, environmentId)(input, handlers),
    }
  }

  /** A native reader of a node's topics, joining the node's one shared feed at a cursor cut. */
  private topicFollower(connectionId: string, client: Pick<EnvironmentRpcClient, 'rpc'>, environmentId: string) {
    return (input: Omit<TopicSubscribeInput, 'subscriptionId'>, handlers: RpcStreamHandlers): Promise<RemoteTopicStream> =>
      this.feedFor(connectionId).followTopics(input, handlers, () => client.rpc<TopicCatchUpFrame>('topic.catchUp', input, environmentId))
  }

  /** A connected node's terminals, read and followed the way its phones do. */
  remoteTerminalNode(connectionId: string): RemoteTerminalNode {
    const { gateway, environmentId } = this.resolveRemote(connectionId)
    const client = this.connections.getClient(connectionId)
    if (!client) throw Object.assign(new Error('Remote environment is disconnected'), { code: 'unavailable' })
    return {
      environmentId,
      terminals: gateway.terminals,
      rpc: (method, payload) => client.rpc(method, payload, environmentId),
      head: () => gateway.eventHeadSequence(),
      follow: this.topicFollower(connectionId, client, environmentId),
    }
  }

  /** Route workspace ops for a project ref (product path — never raw local FS for remote). */
  workspace() {
    return this.workspaceRouter
  }

  /**
   * Pair with a node. A desktop node's pairing code gives routes instead of a
   * URL: pairing runs over the LAN when the node answers there (mDNS or the
   * code's LAN hint), else Tailscale, else the relay, so two desktops on
   * different networks pair without opening a port.
   */
  async pairRemote(input: PairRemoteInput) {
    const baseUrl = input.baseUrl
    if (!baseUrl) {
      const profiles = input.endpointProfiles ?? []
      if (!input.environmentId || profiles.length === 0) {
        throw Object.assign(new Error('pairing needs a node URL or the routes from its pairing code'), { code: 'invalid_argument' })
      }
      const target = { environmentId: input.environmentId, endpointProfiles: profiles, preferredEndpointId: profiles[0].endpointId }
      // The stored base URL is a direct address even when pairing went through the relay.
      const directUrl = profiles.find((p) => p.kind !== 'relay')?.target
      const result = await this.overRoutes(target, (r) =>
        this.connections.pairAndConnect({ ...input, baseUrl: r.dial ? (directUrl ?? r.baseUrl) : r.baseUrl, route: r }),
      )
      this.startHostActionConsumer(result.connectionId)
      return result
    }
    const result = await this.connections.pairAndConnect({ ...input, baseUrl })
    this.startHostActionConsumer(result.connectionId)
    return result
  }

  /**
   * Test helper: whether the Host Action consumer for a connection is running.
   * The consumer is independent of chat views and sends.
   */
  isHostActionConsumerRunning(connectionId: string): boolean {
    return this.hostActionConsumers.get(connectionId)?.isRunning === true
  }

  /** The environment a connection reaches, paired or dialed as a member; null for an unknown connection. */
  environmentIdOf(connectionId: string): string | null {
    if (isMemberInvocation(connectionId)) return this.memberInvocations.resolve(connectionId)?.environmentId ?? null
    return this.connections.listKnown().find((k) => k.connectionId === connectionId)?.environmentId ?? null
  }

  /**
   * A member asked this desktop to run tools for its sessions (`invocation.wake`):
   * connect to it as a member and run the Host Action consumer there.
   */
  connectMemberInvocation(input: {
    host: string
    connect: boolean
    named?: { actionId: string; capability: string; via: string; reported: readonly string[] }
  }): Promise<void> {
    return (input.connect ? this.memberInvocations.connect(input.host, input.named?.via) : Promise.resolve()).then(() => {
      // Another member asked for one action of that host: this desktop runs that action, and no other, for it.
      // Kept once the host is reached, so the time the action has to be claimed is not spent on the dial.
      if (input.named) this.memberInvocations.named.name(input.host, input.named.actionId, input.named)
    })
  }

  /** Take an action for a run: the member that asked this desktop to run it for that session host, if one did and it is that same action. */
  claimMemberInvocation(hostKey: string, actionId: string, digest: string): NamedInvocation | null {
    return this.memberInvocations.named.claim(hostKey, actionId, digest)
  }

  /** A member takes back the actions it asked for that no run has claimed. Returns how many went. */
  cancelMemberInvocations(via: string, through: string, route: readonly string[]): number {
    return this.memberInvocations.named.drop(via, through, route)
  }

  /** The run of an action another member asked for ended. */
  forgetMemberInvocation(hostKey: string, actionId: string): void {
    this.memberInvocations.named.forget(hostKey, actionId)
  }

  /** Subscribe to supervisor state changes; returns an unsubscribe function. */
  onStatusChange(listener: (snapshot: SupervisorSnapshot) => void): () => void {
    this.statusListeners.add(listener)
    return () => this.statusListeners.delete(listener)
  }

  /**
   * A connected node's advertised harness set changed. The snapshot is the
   * current supervisor state, not a reconnect.
   */
  onHarnessCatalogChanged(listener: (snapshot: SupervisorSnapshot) => void): () => void {
    this.harnessCatalogListeners.add(listener)
    return () => this.harnessCatalogListeners.delete(listener)
  }

  /**
   * Live gateway for a paired remote host, or a coded error explaining why the
   * host cannot be reached. Every remote-only operation goes through here.
   */
  private requireRemoteGateway(connectionId: string): RemoteEnvironmentGateway {
    return this.resolveRemote(connectionId).gateway
  }

  private resolveRemote(connectionId: string): {
    gateway: RemoteEnvironmentGateway
    environmentId: string
    connectionId: string
  } {
    if (isMemberInvocation(connectionId)) {
      const member = this.memberInvocations.resolve(connectionId)
      if (!member) throw Object.assign(new Error('environment is not connected'), { code: 'failed_precondition' })
      return { ...member, connectionId }
    }
    const known = this.connections.listKnown().find((k) => k.connectionId === connectionId)
    if (!known) {
      throw Object.assign(new Error(`unknown connection ${connectionId}`), { code: 'not_found' })
    }
    const gateway = this.connections.getGateway(known.environmentId)
    if (!gateway || !(gateway instanceof RemoteEnvironmentGateway)) {
      throw Object.assign(new Error('environment is not connected'), { code: 'failed_precondition' })
    }
    return { gateway, environmentId: known.environmentId, connectionId }
  }

  /**
   * The gateway a session operation runs on: this desktop's own domain for
   * `local` (the dispatcher its phones use), otherwise the paired node.
   */
  private resolveSession(connectionId: string): {
    gateway: RemoteEnvironmentGateway
    environmentId: string
    local: boolean
  } {
    if (connectionId !== 'local') return { ...this.resolveRemote(connectionId), local: false }
    const local = this.registry.getLocal()
    return { gateway: local.protocolGateway(), environmentId: local.getEnvironmentId(), local: true }
  }

  /** Map a node session record (or gateway list item) to the sidebar history row. */
  private mapRemoteSessionEntry(raw: unknown): SessionHistoryEntry {
    return mapRemoteSessionRow(raw)
  }

  /**
   * Resolve a local project id from a UUID or absolute folder path.
   * Path form is allowed so UI keys (folder paths) can call Environment API
   * without a separate id lookup during migration.
   */
  private resolveLocalProjectId(projectIdOrPath: string): string | null {
    if (!projectIdOrPath) return null
    if (getProjectPathById(projectIdOrPath)) return projectIdOrPath
    return getProjectId(projectIdOrPath)
  }

  /**
   * List sessions for a project on any environment (local or remote).
   * Always paginated — limit and offset are required (no full dump).
   */
  async listSessions(
    connectionId: string,
    projectId: string,
    options: { limit: number; offset: number; includeSettled?: boolean; rootsOnly?: boolean; parentSessionId?: string },
  ): Promise<SessionHistoryEntry[]> {
    if (!projectId) {
      throw Object.assign(new Error('projectId is required'), { code: 'invalid_argument' })
    }
    if (
      !options ||
      typeof options.limit !== 'number' ||
      !Number.isFinite(options.limit) ||
      typeof options.offset !== 'number' ||
      !Number.isFinite(options.offset)
    ) {
      throw Object.assign(new Error('listSessions requires finite limit and offset'), {
        code: 'invalid_argument',
      })
    }
    const pageOpts = {
      limit: Math.min(Math.max(Math.floor(options.limit), 0), 500),
      offset: Math.max(Math.floor(options.offset), 0),
    }

    if (connectionId === 'local') {
      const resolved = this.resolveLocalProjectId(projectId)
      if (!resolved) return []
      // The window's own rows, not the local protocol's session records: those
      // are the phone/controller shape and carry no branch, worktree, spawn
      // parent or remote controller, and name the harness `harnessId`.
      return listSessionsForProjectId(resolved, pageOpts.limit, pageOpts.offset, {
        ...(options.includeSettled ? { includeSettled: true } : {}),
        ...(options.rootsOnly ? { rootsOnly: true } : {}),
        ...(options.parentSessionId ? { parentSessionId: options.parentSessionId } : {}),
      })
    }

    const { gateway, environmentId } = this.resolveRemote(connectionId)
    const parentSessionId = options.parentSessionId?.trim() || ''
    // An active page is cut after the node drops settled rows, as the local
    // query does. Cutting first filled a page with settled rows the sidebar
    // hides, and a list too short to scroll never asked for the next page.
    const listed = await gateway.sessions.list({ environmentId, projectId }, {
      ...pageOpts,
      ...(options.rootsOnly ? { rootsOnly: true } : {}),
      ...(parentSessionId ? { parentSessionId } : {}),
      ...(options.includeSettled ? {} : { listedOnly: true }),
    })
    const mapped: SessionHistoryEntry[] = []
    for (const row of Array.isArray(listed) ? listed : []) {
      const entry = this.mapRemoteSessionEntry(row)
      if (entry.sessionId) mapped.push(entry)
    }
    // A roots or child page is already ordered by the host. Re-sorting a root
    // by its own timestamp would drop a parent below a quieter one whose child
    // just spoke. The mixed list keeps the previous within-page sort.
    if (options.rootsOnly || parentSessionId) return mapped
    return mapped.sort((a, b) => b.lastActiveAt.localeCompare(a.lastActiveAt))
  }

  /**
   * Pinned sessions for one environment, cross-project.
   *
   * The sidebar's Pinned section follows the selected host, so this returns the
   * environment's own pins rather than always the local ones. Remote rows are
   * keyed by `remote:<connectionId>:<path>` — the same project key the rest of
   * the renderer uses — so clicking one routes back through the remote path
   * with no extra lookup.
   *
   * A node too old to know `session.listPinned` answers `not_found`; an empty
   * section is the honest rendering of "this host cannot tell us", and is
   * better than falling back to the local list under a remote host's label.
   */
  async listPinnedSessions(connectionId: string): Promise<PinnedSessionEntry[]> {
    if (connectionId === 'local') return listLocalPinnedSessions()

    // A sandbox bot's node is gone the moment the bot is deleted. The sidebar
    // already renders a failure as an empty pin list; rejecting here only
    // prints an IPC error over a delete that succeeded.
    let gateway: RemoteEnvironmentGateway
    let environmentId: string
    try {
      ({ gateway, environmentId } = this.resolveRemote(connectionId))
    } catch (err) {
      if ((err as { code?: string }).code === 'failed_precondition') return []
      throw err
    }
    if (typeof gateway.sessions.listPinned !== 'function') return []
    let rows: unknown[]
    try {
      rows = await gateway.sessions.listPinned(environmentId)
    } catch (err) {
      if ((err as { code?: string })?.code === 'not_found') return []
      throw err
    }
    return rows
      .map((raw) => {
        const r = (raw ?? {}) as { projectPath?: string; projectName?: string }
        const projectPath = typeof r.projectPath === 'string' ? r.projectPath : ''
        return {
          ...this.mapRemoteSessionEntry(raw),
          folderPath: projectPath ? remoteProjectKey(connectionId, projectPath) : '',
          folderName: (typeof r.projectName === 'string' && r.projectName) || basename(projectPath),
        }
      })
      .filter((r) => r.sessionId && r.folderPath)
      .sort((a, b) => b.lastActiveAt.localeCompare(a.lastActiveAt))
  }

  /**
   * Settled sessions for one environment, cross-project. Same host routing as
   * pins. A node too old to know `session.listSettled` answers `not_found`.
   * `total` is the project's full settled count. An older node that still
   * returns a bare array reports that page's length, which undercounts a full page.
   */
  async listSettledSessions(
    connectionId: string,
    options?: { projectPath?: string; limit?: number; offset?: number },
  ): Promise<SettledSessionPage> {
    if (connectionId === 'local') return listLocalSettledSessions(options)

    const empty: SettledSessionPage = { sessions: [], total: 0 }
    const { gateway, environmentId } = this.resolveRemote(connectionId)
    if (typeof gateway.sessions.listSettled !== 'function') return empty
    let raw: unknown
    try {
      raw = await gateway.sessions.listSettled(environmentId, options)
    } catch (err) {
      if ((err as { code?: string })?.code === 'not_found') return empty
      throw err
    }
    const page = settledPageFromRpc(raw)
    const sessions = page.sessions
      .map((row) => {
        const r = (row ?? {}) as { projectPath?: string; projectName?: string }
        const projectPath = typeof r.projectPath === 'string' ? r.projectPath : ''
        return {
          ...this.mapRemoteSessionEntry(row),
          folderPath: projectPath ? remoteProjectKey(connectionId, projectPath) : '',
          folderName: (typeof r.projectName === 'string' && r.projectName) || basename(projectPath),
        }
      })
      .filter((r) => r.sessionId && r.folderPath)
      .sort((a, b) => b.lastActiveAt.localeCompare(a.lastActiveAt))
    return { sessions, total: page.total }
  }

  /**
   * Title search for one environment, cross-project. Keeps the host's order
   * (contains first, then recency) instead of re-sorting by time.
   *
   * A node too old to know `session.searchTitle` answers `not_found`, or omits
   * the method; an empty list is the honest rendering of "this host cannot
   * tell us".
   */
  async searchSessionsByTitle(
    connectionId: string,
    query: string,
    limit?: number,
    projectPaths?: string[],
    options: SessionTitleSearchOptions = {},
  ): Promise<PinnedSessionEntry[]> {
    const paths = projectPaths?.filter((path) => path.length > 0)
    if (connectionId === 'local') return searchLocalSessionsByTitle(query, limit, paths, options)

    const { gateway, environmentId } = this.resolveRemote(connectionId)
    if (typeof gateway.sessions.searchTitle !== 'function') return []
    let rows: unknown[]
    try {
      rows = await gateway.sessions.searchTitle(environmentId, query, {
        ...(limit != null ? { limit } : {}),
        ...(paths && paths.length > 0 ? { projectPaths: paths } : {}),
        ...(options.matchTags ? { matchTags: true } : {}),
      })
    } catch (err) {
      if ((err as { code?: string })?.code === 'not_found') return []
      throw err
    }
    return rows
      .map((raw) => {
        const r = (raw ?? {}) as { projectPath?: string; projectName?: string }
        const projectPath = typeof r.projectPath === 'string' ? r.projectPath : ''
        return {
          ...this.mapRemoteSessionEntry(raw),
          folderPath: projectPath ? remoteProjectKey(connectionId, projectPath) : '',
          folderName: (typeof r.projectName === 'string' && r.projectName) || basename(projectPath),
        }
      })
      .filter((r) => r.sessionId && r.folderPath)
  }

  async searchSessionContent(
    connectionId: string,
    query: string,
    limit?: number,
    projectPaths?: string[],
  ): Promise<SessionContentSearchHit[]> {
    const trimmed = query.trim()
    if (!trimmed) return []
    const paths = projectPaths?.filter((path) => path.length > 0)
    if (connectionId === 'local') return searchLocalSessionContentAsync(trimmed, limit, paths)

    const { gateway } = this.resolveRemote(connectionId)
    if (typeof gateway.sessions.archive !== 'function') return []
    const projects = await this.listProjects(connectionId).catch(() => [])
    if (projects.length === 0) return []
    const cap = typeof limit === 'number' && Number.isFinite(limit) ? Math.max(1, Math.min(50, Math.floor(limit))) : 20
    const singleMatchedProject = paths && paths.length === 1
      ? projects.find((project) => project.path === paths[0])
      : undefined
    const archiveArgs: Record<string, unknown> = singleMatchedProject
      ? { query: trimmed, projectId: singleMatchedProject.projectId, limit: cap }
      : { query: trimmed, allProjects: true, limit: cap }
    try {
      const archiveResult = await gateway.sessions.archive({
        tool: 'session_search',
        args: archiveArgs,
      })
      return parseRemoteSessionContentHits(archiveResult, connectionId, projects, paths, cap)
    } catch {
      return []
    }
  }

  // --- Drafts (environment-scoped; remote writes go through the local outbox) ---

  /**
   * Drafts owned by one environment. Remote lists are merged with anything
   * still queued for that node, so a draft the user just typed is visible
   * immediately even though it has not been persisted remotely yet.
   */
  async listDrafts(connectionId: string, projectPath?: string): Promise<DraftListEntry[]> {
    if (connectionId === 'local') {
      const local = this.registry.getLocal()
      return (await local.drafts!.list(projectPath ? { projectPath } : undefined)) as DraftListEntry[]
    }
    let remote: DraftRecord[] = []
    try {
      // Reconnect starts the upload and the sidebar refresh together. List the
      // node after its current upload so newly acknowledged rows are present.
      if (this.draftFlushes.isInFlight(connectionId)) await this.flushPendingDrafts(connectionId)
      const gateway = this.requireRemoteGateway(connectionId)
      remote = await gateway.drafts?.list({ projectPath, omitAttachmentData: true }) ?? []
    } catch {
      // Node unreachable: its drafts live there and are simply not available
      // right now. Never fabricate a stale mirror — show only what we hold.
    }
    // A save or reconnect flush may have drained the outbox during the remote read.
    const pending = listPendingDrafts(connectionId).filter(
      (p) => !projectPath || p.draft.projectPath === projectPath,
    )
    return mergePendingIntoDrafts(remote, pending)
  }

  /**
   * Queue-first write. The promote moment is app quit / window close, so a
   * straight-through remote write has a real chance of being cut off; the
   * local queue is a synchronous disk write that cannot be.
   */
  async upsertDraft(connectionId: string, draft: DraftUpsertRequest & { leaseId?: string }): Promise<DraftListEntry> {
    const { leaseId, ...record } = draft
    if (connectionId === 'local') {
      const local = this.registry.getLocal()
      return (await local.drafts!.upsert(record)) as DraftListEntry
    }
    if (this.keepsNoDrafts(connectionId)) throw new Error('This machine keeps no drafts')
    enqueuePendingDraft(connectionId, record)
    try {
      const saved = await this.remoteDrafts(connectionId).upsert(leaseId ? { ...record, leaseId } : record)
      deletePendingDraft(draft.id)
      return saved
    } catch (err) {
      recordPendingDraftFailure(draft.id, err instanceof Error ? err.message : String(err))
      return mergePendingIntoDrafts([], listPendingDrafts(connectionId)).find(
        (d) => d.id === draft.id,
      )!
    }
  }

  /**
   * Delete on the owning environment. A draft that never left the outbox is
   * fully deleted by dropping the queued row; one that already reached the
   * node needs the node, so an offline delete reports failure instead of
   * pretending to succeed and resurrecting on the next list.
   */
  async deleteDraft(connectionId: string, draftId: string, leaseId?: string): Promise<void> {
    if (connectionId === 'local') {
      const local = this.registry.getLocal()
      await local.drafts!.delete(draftId)
      return
    }
    const wasQueued = listPendingDrafts(connectionId).some((p) => p.draft.id === draftId)
    deletePendingDraft(draftId)
    try {
      await this.remoteDrafts(connectionId).delete(draftId, leaseId)
    } catch (err) {
      if (!wasQueued) throw err
    }
  }

  /** A connected node that says it serves no drafts; an unreachable one may still have them. */
  private keepsNoDrafts(connectionId: string): boolean {
    try {
      return this.requireRemoteGateway(connectionId).drafts === undefined
    } catch {
      return false
    }
  }

  /** A connected node's drafts. */
  private remoteDrafts(connectionId: string): DraftGateway {
    const drafts = this.requireRemoteGateway(connectionId).drafts
    if (!drafts) throw new Error('This machine keeps no drafts')
    return drafts
  }

  /** Take a draft's lease. Remote opens flush the host composer first (`draft.open`). */
  async openDraft(connectionId: string, draftId: string): Promise<DraftOpenResult> {
    if (connectionId === 'local') {
      const { localDraftStore } = await import('../db/db-drafts')
      return localDraftStore().open(draftId, 'window')
    }
    const drafts = this.remoteDrafts(connectionId)
    if (!drafts.open) throw new Error('This machine keeps no drafts')
    return drafts.open(draftId)
  }

  /** Release a lease this desktop holds so the host composer can edit again. */
  async closeDraft(connectionId: string, draftId: string, leaseId: string): Promise<void> {
    if (connectionId === 'local') {
      const { localDraftStore } = await import('../db/db-drafts')
      localDraftStore().close(draftId, 'window', leaseId)
      return
    }
    const drafts = this.remoteDrafts(connectionId)
    if (!drafts.close) throw new Error('This machine keeps no drafts')
    await drafts.close(draftId, leaseId)
  }

  async disconnectDraft(connectionId: string, draftId: string): Promise<void> {
    if (connectionId !== 'local') throw new Error('Draft control is not supported by this environment')
    const { localDraftStore } = await import('../db/db-drafts')
    localDraftStore().disconnect(draftId)
  }

  /**
   * Drain the outbox for a node that just came back. Called from the
   * connection lifecycle — never on a self-owned timer.
   */
  flushPendingDrafts(connectionId: string): Promise<{ flushed: number; failed: number }> {
    return this.draftFlushes.get(connectionId, () => this.drainPendingDrafts(connectionId))
  }

  private async drainPendingDrafts(connectionId: string): Promise<{ flushed: number; failed: number }> {
    const queued = listFlushablePendingDrafts(connectionId)
    if (queued.length === 0) return { flushed: 0, failed: 0 }
    let flushed = 0
    let failed = 0
    const drafts = this.remoteDrafts(connectionId)
    for (const item of queued) {
      const result = await flushPendingDraftItem(item.draft, {
        isStillQueued: isPendingDraftQueued,
        upsert: (draft) => drafts.upsert(draft).then(() => undefined),
        remoteDelete: (draftId) => drafts.delete(draftId),
        dequeue: deletePendingDraft,
        recordFailure: recordPendingDraftFailure,
      })
      if (result === 'flushed') flushed += 1
      else if (result === 'failed') failed += 1
    }
    return { flushed, failed }
  }

  /**
   * Create a session on a remote node project (sidebar "New session").
   */
  async createSession(
    connectionId: string,
    input: RemoteSessionCreateInput,
  ): Promise<{
    sessionId: string
    title: string
    lastActiveAt: string
    provider?: string
    messageCount: number
  }> {
    if (!input.projectId) {
      throw Object.assign(new Error('projectId is required'), { code: 'invalid_argument' })
    }
    const { gateway, environmentId } = this.resolveSession(connectionId)
    const create = (extra: Partial<RemoteSessionCreateInput> = {}) => createRemoteSession({ ...input, ...extra }, {
      gateway, environmentId,
      control: sessionId => this.ensureSessionLease(connectionId, sessionId),
      setCwd: (sessionId, cwd) => this.setSessionCwd(connectionId, sessionId, cwd),
    }) as Promise<{ sessionId: string }>
    // A spawn child this desktop launched on that machine, or a peer it linked there: this desktop holds its channels.
    if (connectionId !== 'local' && input.continuesFrom) {
      const { remoteCollabTarget } = await import('../session/collaboration-remote')
      if (remoteCollabTarget(input.continuesFrom)) {
        const { continueRemoteChild } = await import('../session/collaboration-remote-continuation')
        return this.mapRemoteSessionEntry(await continueRemoteChild(connectionId, input.continuesFrom, create))
      }
    }
    return this.mapRemoteSessionEntry(await create())
  }

  /** Per remote session control lease (desktop Main owns lease lifecycle). */
  private readonly sessionLeases = new Map<
    string,
    { leaseId: string; generation: string; expiresAt: number }
  >()

  /** Serialize ensureSessionLease per session key to avoid concurrent acquire races. */
  private readonly sessionLeaseInflight = new Map<string, Promise<{ leaseId: string; generation: string }>>()

  /**
   * A local grant belongs to the window asking (each window is its own
   * delegate and yields to a phone); a node's grant to this desktop.
   */
  private leaseKey(connectionId: string, sessionId: string): string {
    if (connectionId !== 'local') return `${connectionId}:${sessionId}`
    const actor = currentControlScope()?.clientSessionId
    if (!actor?.startsWith('ipc:')) {
      throw Object.assign(new Error('local session control needs a window'), { code: 'failed_precondition' })
    }
    return `${connectionId}:${sessionId}:${actor}`
  }

  private forgetSessionLeases(connectionId: string, sessionId: string): void {
    const prefix = `${connectionId}:${sessionId}`
    for (const key of [...this.sessionLeases.keys()]) {
      if (key === prefix || key.startsWith(`${prefix}:`)) this.sessionLeases.delete(key)
    }
  }

  /** Take the control lease before a voice call, so a lost lease fails before the socket opens. */
  async holdSession(connectionId: string, sessionId: string): Promise<void> {
    await this.ensureSessionLease(connectionId, sessionId)
  }

  acquireSessionControl(
    connectionId: string,
    sessionId: string,
  ): Promise<{ leaseId: string; generation: string }> {
    return this.ensureSessionLease(connectionId, sessionId)
  }

  private async ensureSessionLease(
    connectionId: string,
    sessionId: string,
  ): Promise<{ leaseId: string; generation: string }> {
    const key = this.leaseKey(connectionId, sessionId)
    const existingInflight = this.sessionLeaseInflight.get(key)
    if (existingInflight) return existingInflight

    const work = this.ensureSessionLeaseUnlocked(connectionId, sessionId).finally(() => {
      if (this.sessionLeaseInflight.get(key) === work) {
        this.sessionLeaseInflight.delete(key)
      }
    })
    this.sessionLeaseInflight.set(key, work)
    return work
  }

  /**
   * Drive a session again after the computer it runs on took it back, or take
   * it over from that computer's window (the user's Reconnect / Take over). A
   * lease acquired without `reclaim` is refused there, so ordinary sends never
   * silently take control.
   */
  async reclaimSessionControl(connectionId: string, sessionId: string): Promise<void> {
    this.sessionLeases.delete(this.leaseKey(connectionId, sessionId))
    await this.ensureSessionLeaseUnlocked(connectionId, sessionId, { reclaim: true })
  }

  private async ensureSessionLeaseUnlocked(
    connectionId: string,
    sessionId: string,
    opts?: { reclaim?: boolean },
  ): Promise<{ leaseId: string; generation: string }> {
    const { gateway, environmentId } = this.resolveSession(connectionId)
    const key = this.leaseKey(connectionId, sessionId)
    const existing = this.sessionLeases.get(key)
    const now = Date.now()
    const parseExpiry = (expiresAt: string | number | undefined): number => {
      if (typeof expiresAt === 'number' && Number.isFinite(expiresAt)) return expiresAt
      if (typeof expiresAt === 'string') {
        const t = Date.parse(expiresAt)
        if (Number.isFinite(t)) return t
      }
      return now + 60_000
    }
    if (existing && existing.expiresAt > now + 5_000) {
      try {
        const renewed = await gateway.sessions.renewControl({
          leaseId: existing.leaseId,
          generation: existing.generation,
          ttlMs: 60_000,
        })
        this.sessionLeases.set(key, {
          leaseId: renewed.leaseId,
          generation: renewed.generation,
          expiresAt: parseExpiry(renewed.expiresAt as string | number | undefined),
        })
        return { leaseId: renewed.leaseId, generation: renewed.generation }
      } catch {
        this.sessionLeases.delete(key)
      }
    }
    // This window's own control steps aside for a phone this desktop relays.
    const lease = await gateway.sessions.acquireControl({
      resource: { environmentId, sessionId },
      ttlMs: 60_000,
      yields: true,
      ...(opts?.reclaim ? { reclaim: true } : {}),
    })
    this.sessionLeases.set(key, {
      leaseId: lease.leaseId,
      generation: lease.generation,
      expiresAt: parseExpiry(lease.expiresAt as string | number | undefined),
    })
    return { leaseId: lease.leaseId, generation: lease.generation }
  }

  async getSession(connectionId: string, sessionId: string, options?: { includeTranscript?: boolean }): Promise<unknown> {
    const { gateway, environmentId } = this.resolveSession(connectionId)
    return gateway.sessions.get({ environmentId, sessionId }, options)
  }

  /** Host path of a remote project, for the files-previewer root key. */
  async getRemoteProjectPath(connectionId: string, projectId: string): Promise<string | null> {
    const { gateway } = this.resolveRemote(connectionId)
    const project = await gateway.getProject(projectId)
    return project?.path ?? null
  }

  /** `workspace.listDir` for a remote project directory (files-previewer stat). */
  async remoteWorkspaceListDir(
    connectionId: string,
    projectId: string,
    relativeDir: string,
  ): Promise<WorkspaceEntry[]> {
    const { gateway, environmentId } = this.resolveRemote(connectionId)
    return gateway.workspace.listDir({ project: { environmentId, projectId }, relativePath: relativeDir })
  }

  /**
   * The node's session sync zone root and OS, or null when the connection is
   * not live or the node predates the zone (`docs/architecture/session-sync-zone.md` §5.1).
   */
  getSyncZone(connectionId: string): { syncRoot: string; os: EnvironmentOs } | null {
    try {
      return this.resolveRemote(connectionId).gateway.syncZone()
    } catch {
      return null
    }
  }

  /** Read-only node files outside the project (temp files, worktrees), materialized for the existing desktop/phone viewers. */
  async resolveRemoteTempFile(
    connectionId: string,
    path: string,
    options?: import('./remote-temp-files').RemoteTempFileCopyOptions,
  ): Promise<import('./remote-temp-files').RemoteTempFileResolution> {
    const { gateway } = this.resolveRemote(connectionId)
    const descriptor = await gateway.getDescriptor()
    if (!servesMethod(descriptor.capabilities, TEMP_FILE_RPC_METHODS.stat) ||
        !servesMethod(descriptor.capabilities, TEMP_FILE_RPC_METHODS.read)) return { kind: 'outside' }
    const { materializeRemoteTempFile } = await import('./remote-temp-files')
    return materializeRemoteTempFile(connectionId, path, {
      stat: path => gateway.statTempFile(path),
      read: input => gateway.readTempFile(input),
    }, options)
  }

  /** `artifact.stat` / `artifact.get` — controller binding only, no lease. */
  artifactStat(connectionId: string, sessionId: string, relativePath: string): Promise<ArtifactStatResult> {
    return this.resolveRemote(connectionId).gateway.artifacts.stat({ sessionId, relativePath })
  }

  artifactGet(connectionId: string, input: ArtifactGetRequest): Promise<ArtifactGetResult> {
    return this.resolveRemote(connectionId).gateway.artifacts.get(input)
  }

  artifactList(connectionId: string, input: ArtifactListRequest): Promise<ArtifactListResult> {
    return this.resolveRemote(connectionId).gateway.artifacts.list(input)
  }

  /** `artifact.put` — one chunk; the session lease is acquired or renewed here. */
  async artifactPut(connectionId: string, input: ArtifactPutRequest): Promise<ArtifactPutResult> {
    const { gateway } = this.resolveRemote(connectionId)
    // A provider on a member connection writes its own directory of the zone; it controls no session and takes no lease.
    if (isMemberInvocation(connectionId)) return gateway.artifacts.put(input)
    const control = await this.ensureSessionLease(connectionId, input.sessionId)
    return gateway.artifacts.put(input, control)
  }

  /**
   * Extend a Host Action's claim (§4.1), returning the new expiry. The node
   * caps it at the action's own deadline, so this buys time inside the window
   * the agent already agreed to wait.
   */
  async renewHostActionClaim(
    connectionId: string,
    input: { actionId: string; claimToken: string; ttlMs?: number },
  ): Promise<number> {
    const { gateway } = this.resolveRemote(connectionId)
    const result = await gateway.renewHostActionClaim(input)
    return result.claimExpiresAt
  }

  /** Wake the node session after a deferred transfer landed (§5.3). No lease needed. */
  async artifactNotifyCompleted(
    connectionId: string,
    input: { sessionId: string; notificationId: string; relativePaths: string[] },
  ): Promise<{ delivered: boolean }> {
    const { gateway } = this.resolveRemote(connectionId)
    return gateway.artifacts.notifyCompleted(input)
  }

  private asRemoteProviderGw(connectionId: string): RemoteEnvironmentGateway {
    const { gateway } = this.resolveRemote(connectionId)
    if (!(gateway instanceof RemoteEnvironmentGateway)) {
      throw Object.assign(new Error('environment is not connected'), { code: 'failed_precondition' })
    }
    return gateway
  }

  async requestMcpAppsProvider(connectionId: string, input: import('@superone/shared/environment/mcp-apps-rpc').McpAppsProviderRpcRequest, signal?: AbortSignal): Promise<import('@superone/shared/environment/mcp-apps-rpc').McpAppsRpcResult> {
    const control = await this.ensureSessionLease(connectionId, input.binding.session)
    return this.asRemoteProviderGw(connectionId).requestMcpAppsProvider({ ...input, ...control }, signal)
  }

  async updateMcpAppState(connectionId: string, input: import('@superone/shared/environment/mcp-apps-state-rpc').McpAppsStateRpcRequest): Promise<import('@superone/shared/environment/mcp-apps-rpc').McpAppsRpcResult> {
    const control = await this.ensureSessionLease(connectionId, input.sessionId)
    return this.asRemoteProviderGw(connectionId).updateMcpAppState({ ...input, ...control })
  }

  resolveMcpAppAttachment(connectionId: string, input: import('@superone/shared/environment/mcp-apps-state-rpc').McpAppsResolveAttachmentRequest): Promise<import('@superone/shared/environment/mcp-apps-rpc').McpAppsRpcResult<import('@superone/shared/environment/mcp-apps-state-rpc').McpAppsResolvedAttachment>> {
    return this.asRemoteProviderGw(connectionId).resolveMcpAppAttachment(input)
  }

  loadMcpAppResource(connectionId: string, input: import('@superone/shared/environment/mcp-apps-state-rpc').McpAppsResolveAttachmentRequest): Promise<import('@superone/shared/environment/mcp-apps-rpc').McpAppsRpcResult<import('@superone/shared/mcp-app-resource').McpAppResourceSnapshot>> {
    return this.asRemoteProviderGw(connectionId).loadMcpAppResource(input)
  }

  async listRemoteCredentials(connectionId: string): Promise<unknown> {
    return this.asRemoteProviderGw(connectionId).providerListCredentials()
  }

  async listRemoteClaudeAccounts(connectionId: string, force = false): Promise<unknown> {
    return this.asRemoteProviderGw(connectionId).claudeListAccounts(force)
  }

  async setRemoteDefaultClaudeAccount(connectionId: string, credentialDir: string | null): Promise<void> {
    await this.asRemoteProviderGw(connectionId).claudeSetDefaultAccount(credentialDir)
  }

  // --- Remote skills / MCP (skills.* / mcp.* on the node) ---

  async listRemoteSkills(
    connectionId: string,
    projectId: string,
    provider: ResourceProvider = 'claude',
  ): Promise<unknown> {
    return this.asRemoteProviderGw(connectionId).skillsList(projectId, provider)
  }

  async getRemoteSkill(
    connectionId: string,
    projectId: string,
    name: string,
    opts?: { sourcePath?: string; provider?: ResourceProvider },
  ): Promise<unknown> {
    return this.asRemoteProviderGw(connectionId).skillsGet(projectId, name, opts)
  }

  async readRemoteSkillFile(
    connectionId: string,
    projectId: string,
    skillName: string,
    relativePath: string,
    opts?: { sourcePath?: string; provider?: ResourceProvider },
  ): Promise<unknown> {
    return this.asRemoteProviderGw(connectionId).skillsReadFile(
      projectId,
      skillName,
      relativePath,
      opts,
    )
  }

  async deleteRemoteSkill(
    connectionId: string,
    projectId: string,
    sourcePath: string,
    provider: ResourceProvider = 'claude',
  ): Promise<unknown> {
    return this.asRemoteProviderGw(connectionId).skillsDelete(projectId, sourcePath, provider)
  }

  async installRemoteSkill(
    connectionId: string,
    projectId: string,
    input: {
      scope: 'user' | 'project'
      name: string
      files: Record<string, string>
      provider?: ResourceProvider
    },
  ): Promise<unknown> {
    return this.asRemoteProviderGw(connectionId).skillsInstall(projectId, input)
  }

  async listRemoteMcpConfigs(
    connectionId: string,
    projectId: string,
    provider: ResourceProvider,
  ): Promise<unknown> {
    return this.asRemoteProviderGw(connectionId).mcpList(projectId, provider)
  }

  // --- Remote agents / plugins / hooks (agents.* / plugins.* / hooks.* on the node) ---

  async listRemoteAgents(connectionId: string, projectId: string): Promise<unknown> {
    return this.asRemoteProviderGw(connectionId).agentsList(projectId)
  }

  async readRemoteAgentFile(
    connectionId: string,
    projectId: string,
    name: string,
  ): Promise<unknown> {
    return this.asRemoteProviderGw(connectionId).agentsReadFile(projectId, name)
  }

  async listRemotePlugins(connectionId: string, projectId: string): Promise<unknown> {
    return this.asRemoteProviderGw(connectionId).pluginsList(projectId)
  }

  async listRemoteHooks(connectionId: string, projectId: string): Promise<unknown> {
    return this.asRemoteProviderGw(connectionId).hooksList(projectId)
  }

  async saveRemoteHook(
    connectionId: string,
    projectId: string,
    payload: unknown,
    replaceId?: string,
  ): Promise<unknown> {
    return this.asRemoteProviderGw(connectionId).hooksSave(projectId, payload, replaceId)
  }

  async deleteRemoteHook(
    connectionId: string,
    projectId: string,
    id: string,
  ): Promise<unknown> {
    return this.asRemoteProviderGw(connectionId).hooksDelete(projectId, id)
  }

  async saveRemoteMcpConfig(
    connectionId: string,
    projectId: string,
    input: {
      provider: ResourceProvider
      name: string
      scope: 'user' | 'project'
      config: Record<string, unknown>
    },
  ): Promise<unknown> {
    return this.asRemoteProviderGw(connectionId).mcpSave(projectId, input)
  }

  async toggleRemoteMcpConfig(
    connectionId: string,
    projectId: string,
    input: {
      provider: ResourceProvider
      name: string
      scope: 'user' | 'project'
      disabled: boolean
    },
  ): Promise<unknown> {
    return this.asRemoteProviderGw(connectionId).mcpToggle(projectId, input)
  }

  async deleteRemoteMcpConfig(
    connectionId: string,
    projectId: string,
    input: {
      provider: ResourceProvider
      name: string
      scope: 'user' | 'project'
    },
  ): Promise<unknown> {
    return this.asRemoteProviderGw(connectionId).mcpDelete(projectId, input)
  }

  async getRemoteCredentialDecrypted(connectionId: string, id: string): Promise<unknown> {
    return this.asRemoteProviderGw(connectionId).providerGetCredentialDecrypted(id)
  }

  /** The node's agent defaults: the `agent` block of its config.json. */
  async getRemoteAgentSettings(connectionId: string): Promise<NodeAgentSettings> {
    return ((await this.asRemoteProviderGw(connectionId).settingsGet()) as SettingsGetResult).settings
  }

  async patchRemoteAgentSettings(connectionId: string, patch: NodeAgentSettingsPatch): Promise<NodeAgentSettings> {
    return ((await this.asRemoteProviderGw(connectionId).settingsPatch(patch)) as SettingsPatchResult).settings
  }

  async probeRemoteSandbox(connectionId: string): Promise<SandboxProbeRpcResult> {
    return (await this.asRemoteProviderGw(connectionId).sandboxProbe()) as SandboxProbeRpcResult
  }

  async listRemoteModels(
    connectionId: string,
    harness: string,
    apiProviderId?: string | null,
    force?: boolean,
    projectPath?: string,
  ): Promise<unknown> {
    const member = this.connections.meshEnvironments.agentCatalogClient(connectionId)
    if (member) {
      const projects = await this.listProjects(connectionId)
      const project = projectPath ? projects.find(row => hostPathsEqual(row.path, projectPath)) : projects[0]
      if (!project) return []
      const catalog = await meshDesktopCatalog(member, { projectId: project.projectId, harnessId: harness, force })
      return catalog[harness]?.models ?? []
    }
    return this.asRemoteProviderGw(connectionId).providerListModels({ harness, apiProviderId, force })
  }

  /**
   * Node harness.resources aggregate (models + skills/commands/agents/prompts).
   * Remote project open should prefer this over desktop CONNECT_* caches.
   */
  async getRemoteHarnessResources(
    connectionId: string,
    input: {
      projectId: string
      harnessId?: string
      apiProviderId?: string | null
      force?: boolean
    },
  ): Promise<unknown> {
    const member = this.connections.meshEnvironments.agentCatalogClient(connectionId)
    if (member) return meshDesktopCatalog(member, input)
    return this.asRemoteProviderGw(connectionId).harnessResources(input)
  }

  /** Logins on the node. A remote chat must not substitute this desktop's Claude quota. */
  async getUsage(connectionId: string, force?: boolean): Promise<EnvironmentUsageReport> {
    return this.asRemoteProviderGw(connectionId).getUsage(force)
  }

  /** The node's own Settings → Usage rows; this desktop's live in `usage_daily`. */
  async getUsageStats(connectionId: string, range: import('@superone/shared/usage-stats').UsageCountsQueryRange): Promise<import('@superone/shared/usage-stats').UsageStatsResult> {
    return this.asRemoteProviderGw(connectionId).getUsageStats(range)
  }

  /**
   * A node names `@env` machines its own way (mesh roster names) and cannot
   * tell their connection state. One this desktop lists reads as its sidebar
   * row: that name and that state. Others keep what the node said.
   */
  private async withSidebarEnvironments<T extends import('@superone/shared/mention-catalog').MentionCatalog>(catalog: T): Promise<T> {
    if (!catalog?.environments?.length) return catalog
    const items = await this.listEnvironments({ includeDescriptors: true, cachedDescriptorsOnly: true })
    return {
      ...catalog,
      environments: catalog.environments.map((row) => {
        const item = items.find((candidate) => isEnvironment(candidate, row.id))
        return item ? { ...row, label: item.label, status: environmentMentionStatus(item) } : row
      }),
    }
  }

  async getMentionCatalog(projectKey: string): Promise<import('@superone/shared/mention-catalog').MentionCatalog> {
    if (!parseRemoteProjectKey(projectKey)) {
      const { readMentionCatalog } = await import('../agent/remote-mention-search')
      return readMentionCatalog(projectKey)
    }
    const { resolveRemoteProjectContext } = await import('./remote-file-tree')
    const context = await resolveRemoteProjectContext(this, projectKey)
    if (!context) throw new Error('Mention project not found')
    const catalog = await this.withSidebarEnvironments(
      await this.asRemoteProviderGw(parseRemoteProjectKey(projectKey)!.connectionId).mentionCatalog(context.projectId),
    )
    if (!catalog?.controllerCapabilityIds?.length) return catalog
    // Forwarded capabilities run here, so this desktop's settings decide them.
    const [{ readAppSettings }, { availableMentionCapabilityIds }, { BUILTIN_CAPABILITY_IDS }] = await Promise.all([
      import('../app-settings-service'),
      import('@superone/shared/mention-capabilities'),
      import('@superone/shared/capability-prompt-tags'),
    ])
    const local = availableMentionCapabilityIds(readAppSettings(), process.platform)
    const forwarded = catalog.controllerCapabilityIds
    return {
      ...catalog,
      capabilityIds: BUILTIN_CAPABILITY_IDS.filter((id) =>
        catalog.capabilityIds.includes(id) || (forwarded.includes(id) && local.includes(id))),
    }
  }

  /** The environment a known connection reaches; null for one this desktop does not know. */
  environmentIdForConnection(connectionId: string): string | null {
    return this.connections.listKnown().find((known) => known.connectionId === connectionId)?.environmentId ?? null
  }

  async listRemoteCollabProfiles(connectionId: string, force = false): Promise<unknown> {
    return this.asRemoteProviderGw(connectionId).collaborationListProfiles(force)
  }

  async listRemoteSessionProviders(
    connectionId: string,
    harnessId?: string,
  ): Promise<unknown> {
    return this.asRemoteProviderGw(connectionId).sessionProvidersList(harnessId)
  }

  async getRemoteSessionProvider(connectionId: string, id: string): Promise<unknown> {
    return this.asRemoteProviderGw(connectionId).sessionProvidersGet(id)
  }

  async getRemoteSessionProviderBase(
    connectionId: string,
    harnessId: string,
  ): Promise<unknown> {
    return this.asRemoteProviderGw(connectionId).sessionProvidersGetBase(harnessId)
  }

  async createRemoteSessionProvider(
    connectionId: string,
    input: { harnessId: string; name: string; config?: unknown; id?: string },
  ): Promise<unknown> {
    return this.asRemoteProviderGw(connectionId).sessionProvidersCreate(input)
  }

  async updateRemoteSessionProvider(
    connectionId: string,
    id: string,
    patch: { name?: string; config?: unknown },
  ): Promise<unknown> {
    return this.asRemoteProviderGw(connectionId).sessionProvidersUpdate(id, patch)
  }

  async deleteRemoteSessionProvider(connectionId: string, id: string): Promise<unknown> {
    return this.asRemoteProviderGw(connectionId).sessionProvidersDelete(id)
  }

  // --- Codex admin (codex.* on the node; projectId resolved by callers) ---

  async codexGetAuthStatus(connectionId: string, projectId: string): Promise<unknown> {
    return this.asRemoteProviderGw(connectionId).codexGetAuthStatus(projectId)
  }

  async codexSetAuth(
    connectionId: string,
    projectId: string,
    request: { mode: string; apiKey?: string },
  ): Promise<unknown> {
    return this.asRemoteProviderGw(connectionId).codexSetAuth(projectId, request)
  }

  async codexGetAccountStatus(connectionId: string, projectId: string): Promise<unknown> {
    return this.asRemoteProviderGw(connectionId).codexGetAccountStatus(projectId)
  }

  async codexAccountLoginStart(connectionId: string, projectId: string): Promise<unknown> {
    return this.asRemoteProviderGw(connectionId).codexAccountLoginStart(projectId)
  }

  async codexAccountLoginCancel(connectionId: string, loginId: string): Promise<unknown> {
    return this.asRemoteProviderGw(connectionId).codexAccountLoginCancel(loginId)
  }

  async codexAccountLogout(connectionId: string, projectId: string): Promise<unknown> {
    return this.asRemoteProviderGw(connectionId).codexAccountLogout(projectId)
  }

  async codexGetRateLimits(
    connectionId: string,
    projectId: string,
    apiProviderId?: string | null,
  ): Promise<unknown> {
    return this.asRemoteProviderGw(connectionId).codexGetRateLimits(projectId, apiProviderId)
  }

  async codexGetAccountUsage(
    connectionId: string,
    projectId: string,
    apiProviderId?: string | null,
    threadId?: string | null,
  ): Promise<unknown> {
    return this.asRemoteProviderGw(connectionId).codexGetAccountUsage(projectId, apiProviderId, threadId)
  }

  async codexGetServerDiagnostics(
    connectionId: string,
    projectId: string,
    apiProviderId?: string | null,
  ): Promise<unknown> {
    return this.asRemoteProviderGw(connectionId).codexGetServerDiagnostics(projectId, apiProviderId)
  }

  async codexGetConfigRequirements(
    connectionId: string,
    projectId: string,
    apiProviderId?: string | null,
  ): Promise<unknown> {
    return this.asRemoteProviderGw(connectionId).codexGetConfigRequirements(projectId, apiProviderId)
  }

  async codexConsumeRateLimitReset(
    connectionId: string,
    projectId: string,
    apiProviderId?: string | null,
    creditId?: string | null,
  ): Promise<unknown> {
    return this.asRemoteProviderGw(connectionId).codexConsumeRateLimitReset(
      projectId,
      apiProviderId,
      creditId,
    )
  }

  async codexLoginMcpOauth(
    connectionId: string,
    projectId: string,
    serverName: string,
    apiProviderId?: string | null,
    options?: CodexMcpOauthLoginOptions,
  ): Promise<unknown> {
    return this.asRemoteProviderGw(connectionId).codexLoginMcpOauth(
      projectId,
      serverName,
      apiProviderId,
      options,
    )
  }

  async codexDetectExternalAgent(
    connectionId: string,
    projectId: string,
    apiProviderId?: string | null,
  ): Promise<unknown> {
    return this.asRemoteProviderGw(connectionId).codexDetectExternalAgent(
      projectId,
      apiProviderId,
    )
  }

  async codexImportExternalAgent(
    connectionId: string,
    projectId: string,
    items: unknown[],
    apiProviderId?: string | null,
  ): Promise<unknown> {
    return this.asRemoteProviderGw(connectionId).codexImportExternalAgent(
      projectId,
      items,
      apiProviderId,
    )
  }

  async codexPluginsList(
    connectionId: string,
    projectId: string,
    opts?: { marketplace?: boolean; apiProviderId?: string | null },
  ): Promise<unknown> {
    return this.asRemoteProviderGw(connectionId).codexPluginsList(projectId, opts)
  }

  async codexPluginsInstall(
    connectionId: string,
    projectId: string,
    key: string,
    apiProviderId?: string | null,
  ): Promise<unknown> {
    return this.asRemoteProviderGw(connectionId).codexPluginsInstall(
      projectId,
      key,
      apiProviderId,
    )
  }

  async codexPluginsUninstall(
    connectionId: string,
    projectId: string,
    key: string,
    apiProviderId?: string | null,
  ): Promise<unknown> {
    return this.asRemoteProviderGw(connectionId).codexPluginsUninstall(
      projectId,
      key,
      apiProviderId,
    )
  }

  async codexMarketplaceAdd(
    connectionId: string,
    projectId: string,
    request: { source: string; refName?: string; sparsePaths?: string[] },
    apiProviderId?: string | null,
  ): Promise<unknown> {
    return this.asRemoteProviderGw(connectionId).codexMarketplaceAdd(
      projectId,
      request,
      apiProviderId,
    )
  }

  async codexMarketplaceRemove(
    connectionId: string,
    projectId: string,
    marketplaceName: string,
    apiProviderId?: string | null,
  ): Promise<unknown> {
    return this.asRemoteProviderGw(connectionId).codexMarketplaceRemove(
      projectId,
      marketplaceName,
      apiProviderId,
    )
  }

  async codexMarketplaceUpgrade(
    connectionId: string,
    projectId: string,
    marketplaceName?: string,
    apiProviderId?: string | null,
  ): Promise<unknown> {
    return this.asRemoteProviderGw(connectionId).codexMarketplaceUpgrade(
      projectId,
      marketplaceName,
      apiProviderId,
    )
  }

  async createRemoteCredential(connectionId: string, input: Record<string, unknown>): Promise<unknown> {
    return this.asRemoteProviderGw(connectionId).providerCreateCredential(input)
  }

  async updateRemoteCredential(connectionId: string, input: Record<string, unknown>): Promise<unknown> {
    return this.asRemoteProviderGw(connectionId).providerUpdateCredential(input)
  }

  async deleteRemoteCredential(connectionId: string, id: string): Promise<unknown> {
    return this.asRemoteProviderGw(connectionId).providerDeleteCredential(id)
  }

  async listRemoteBindings(connectionId: string): Promise<unknown> {
    return this.asRemoteProviderGw(connectionId).providerListBindings()
  }

  async setRemoteBinding(connectionId: string, binding: Record<string, unknown>): Promise<unknown> {
    return this.asRemoteProviderGw(connectionId).providerSetBinding(binding)
  }

  async clearRemoteBinding(connectionId: string, consumer: string): Promise<unknown> {
    return this.asRemoteProviderGw(connectionId).providerClearBinding(consumer)
  }

  async listRemoteCustomPlatforms(connectionId: string): Promise<unknown> {
    return this.asRemoteProviderGw(connectionId).providerListCustomPlatforms()
  }

  async upsertRemoteCustomPlatform(connectionId: string, def: Record<string, unknown>): Promise<unknown> {
    return this.asRemoteProviderGw(connectionId).providerUpsertCustomPlatform(def)
  }

  async deleteRemoteCustomPlatform(connectionId: string, id: string): Promise<unknown> {
    return this.asRemoteProviderGw(connectionId).providerDeleteCustomPlatform(id)
  }

  /**
   * Push desktop provider credentials (+ bindings + custom platforms) to a node.
   * Secrets are decrypted only in Main and re-encrypted on the node.
   */
  async pushLocalProvidersToRemote(
    connectionId: string,
    opts?: { replaceAll?: boolean },
  ): Promise<{ credentials: number; bindings: number }> {
    const {
      listCredentials,
      getCredentialDecrypted,
      listBindings,
      listCustomPlatforms,
    } = await import('../providers/credential-store')
    const masked = listCredentials()
    const credentials = masked.map((c) => {
      const full = getCredentialDecrypted(c.id)
      return full ?? { ...c, secret: '' }
    })
    const bundle = {
      credentials,
      bindings: listBindings(),
      customPlatforms: listCustomPlatforms(),
    }
    const result = (await this.asRemoteProviderGw(connectionId).providerImportBundle(bundle, {
      replaceAll: opts?.replaceAll === true,
    })) as { credentials?: number; bindings?: number }
    return {
      credentials: Number(result?.credentials ?? 0),
      bindings: Number(result?.bindings ?? 0),
    }
  }

  /**
   * Pull node provider credentials onto this desktop (overwrites by id).
   */
  async pullRemoteProvidersToLocal(
    connectionId: string,
    opts?: { replaceAll?: boolean },
  ): Promise<{ credentials: number; bindings: number }> {
    const bundle = (await this.asRemoteProviderGw(connectionId).providerExportBundle()) as Partial<ProviderBundle>
    const { importBundle } = await import('../providers/credential-store')
    return importBundle(bundle, opts)
  }

  /**
   * Set agent cwd on a node session (project root or worktree host path).
   * `cwdHostPath` null clears to the project registry path.
   */
  async setSessionCwd(
    connectionId: string,
    sessionId: string,
    cwdHostPath: string | null,
  ): Promise<unknown> {
    const { gateway } = this.resolveSession(connectionId)
    const control = await this.ensureSessionLease(connectionId, sessionId)
    return gateway.sessionSetCwd({
      sessionId,
      cwd: cwdHostPath,
      leaseId: control.leaseId,
      generation: control.generation,
    })
  }

  /** `collaboration.linkExternalPeer` under this desktop's lease on the linked session. */
  async linkCollaborationPeer(
    connectionId: string,
    input: { sessionId: string; peerSessionId: string; grantId: string },
  ): Promise<void> {
    const { gateway } = this.resolveSession(connectionId)
    const control = await this.ensureSessionLease(connectionId, input.sessionId)
    await gateway.collaborationLinkExternalPeer({ ...input, leaseId: control.leaseId, generation: control.generation })
  }

  /** One pushed event stream per connected node, shared by every follower there. */
  private readonly sessionFeeds = new Map<string, RemoteSessionFeed>()
  /**
   * Connected generation that already replaced a failed feed. A stream that
   * dies again on that same generation is left failed until the next send or
   * a new connected transition, so a permanent subscribe error cannot loop.
   */
  private readonly rebuiltFeedGeneration = new Map<string, number>()
  /**
   * Remote sessions this desktop follows, keyed `connectionId:sessionId`: once
   * opened or sent to, every event of the session reaches the chat, including
   * turns another client starts while it sits idle here.
   */
  private readonly followedSessions = new Map<string, Promise<FollowedRemoteSession>>()
  /**
   * One transcript window per remote session, kept so a switch back sends
   * coverage. Most recently opened last; bounded like a host connection's windows.
   */
  private readonly remoteWindows = new Map<string, TranscriptWindowSync>()
  /**
   * Window reads in flight per session, and the live patches waiting for them.
   * The host holds a page from the moment it serves it, so a patch it sends
   * next can be based on rows main has not joined yet: one that does not apply
   * waits, with every later one, until the read is in.
   */
  private readonly windowReads = new Map<string, { reads: number; parked: DesktopWindowPatch[] }>()
  /** The last window-patch drop logged per session (`noteWindowDrop`). */
  private readonly windowDrops = new Map<string, string>()
  /** Connections whose host does not serve `session.transcriptWindow`. */
  private readonly transcriptWindowUnsupported = new Set<string>()

  private sessionCursorKey(connectionId: string, sessionId: string): string {
    return `${connectionId}:${sessionId}`
  }

  private feedFor(connectionId: string): RemoteSessionFeed {
    const existing = this.sessionFeeds.get(connectionId)
    // While the supervisor still says this connection will not come back, keep
    // the failed feed so follow/send reject without opening another stream.
    if (existing && (!existing.hasFailed() || this.remoteDrainBlock(connectionId) !== null)) return existing
    if (existing?.hasFailed()) this.replaceFailedSessionFeed(connectionId)
    const { gateway, environmentId } = this.resolveRemote(connectionId)
    const meshClient = this.connections.meshEnvironments.get(connectionId)?.live?.client
    const routed = meshClient instanceof MeshEnvironmentClient && meshClient.routed
    const feed = new RemoteSessionFeed({
      head: () => gateway.eventHeadSequence(),
      // The member router streams a session only after this connection loaded it.
      ...(routed ? { prepare: (sessionId: string) => gateway.sessions.load!({ session: { environmentId, sessionId }, limit: 1 }) } : {}),
      subscribe: (afterSequence, signal, { interest, onResnapshot, onRealign, onFrame, onTerminal, onDraft, onTopic, onUpdateQueued }) => gateway.subscribeEvents({
        environmentId,
        afterSequence,
        topics: interest.current(),
        interest,
        signal,
        shouldStop: () => this.remoteDrainBlock(connectionId) !== null,
        onResnapshot,
        onRealign,
        onFrame, onTerminal, onDraft, onTopic, onUpdateQueued,
      }),
    }, environmentId, () => this.onSessionFeedFailed(connectionId))
    this.sessionFeeds.set(connectionId, feed)
    return feed
  }

  /**
   * Forget a stream that stopped with an error. The next follow builds another.
   * A healthy socket must not keep returning that error.
   */
  private replaceFailedSessionFeed(connectionId: string): void {
    const feed = this.sessionFeeds.get(connectionId)
    if (!feed?.hasFailed()) return
    feed.close()
    this.sessionFeeds.delete(connectionId)
    this.watchedSessionLists.delete(connectionId)
  }

  /** The shared stream died. Follow again once, if this generation is already connected. */
  private onSessionFeedFailed(connectionId: string): void {
    this.watchedSessionLists.delete(connectionId)
    const status = this.lastStatus.get(connectionId)
    if (!status || status.state !== 'connected' || this.remoteDrainBlock(connectionId) !== null) return
    if (this.rebuiltFeedGeneration.get(connectionId) === status.generation) return
    this.rebuiltFeedGeneration.set(connectionId, status.generation)
    this.restoreSessionFeed(connectionId)
  }

  /** Drop a dead stream, watch the list again, and ask open chats and routed readers to catch up. */
  private restoreSessionFeed(connectionId: string): void {
    this.replaceFailedSessionFeed(connectionId)
    this.watchSessionList(connectionId)
    this.resyncLostSessions(connectionId)
    this.releaseTopicReaders(connectionId, reader => reader.resume())
  }

  /** Routed workspace readers waiting for a node's feed to come back, by connection. */
  private readonly parkedTopicReaders = new Map<string, Set<ParkedTopicReader>>()

  private parkTopicReader(connectionId: string, reader: ParkedTopicReader): () => void {
    let parked = this.parkedTopicReaders.get(connectionId)
    if (!parked) this.parkedTopicReaders.set(connectionId, parked = new Set())
    parked.add(reader)
    return () => { parked.delete(reader) }
  }

  private releaseTopicReaders(connectionId: string, release: (reader: ParkedTopicReader) => void): void {
    const parked = this.parkedTopicReaders.get(connectionId)
    this.parkedTopicReaders.delete(connectionId)
    for (const reader of parked ?? []) release(reader)
  }

  /** Why following a node's events can no longer recover, or null while it still can. */
  private remoteDrainBlock(connectionId: string): string | null {
    const supervisor = this.lastStatus.get(connectionId) ?? this.connections.getSupervisor(connectionId)
    const decision = shouldAbortRemoteSessionDrain(supervisor, {
      hasClient: Boolean(this.connections.getClient(connectionId)),
    })
    return decision.abort ? decision.reason : null
  }

  /** Stop following one session. */
  private unfollowRemoteSession(key: string): void {
    const followed = this.followedSessions.get(key)
    if (!followed) return
    this.dropFollowed(key, followed)
    void followed.then((session) => session.unfollow(), () => {})
  }

  private dropFollowed(key: string, followed: Promise<FollowedRemoteSession>): void {
    if (this.followedSessions.get(key) !== followed) return
    this.followedSessions.delete(key)
    const separator = key.indexOf(':')
    this.followListener?.({ environmentId: key.slice(0, separator), sessionId: key.slice(separator + 1) }, false)
  }

  private abortConnectionSessionDrains(connectionId: string, reason: 'disconnect' | 'forget' | 'dispose'): void {
    const prefix = `${connectionId}:`
    for (const key of [...this.followedSessions.keys()]) {
      if (!key.startsWith(prefix)) continue
      // Read again once the machine is back: what it streamed meanwhile is not followed.
      void this.followedSessions.get(key)!.then((followed) => {
        this.lostSessions(connectionId).set(followed.input.sessionId, followed.input)
        // Another route may have taken this one's place at once, before this was noted.
        if (this.connections.isConnected(connectionId)) this.resyncLostSessions(connectionId)
      }, () => {})
      this.unfollowRemoteSession(key)
    }
    this.sessionFeeds.get(connectionId)?.close()
    this.sessionFeeds.delete(connectionId)
    this.watchedSessionLists.delete(connectionId)
    // A disconnected node comes back; a forgotten one does not, so its routed readers end.
    if (reason !== 'disconnect') this.releaseTopicReaders(connectionId, reader => reader.end(new Error(`node ${reason}`)))
  }

  /** Listeners told which machine's session list changed, and in which project when the node says. */
  private readonly sessionListListeners = new Set<(connectionId: string, projectKey?: string) => void>()
  /** Listeners told which machine's project list changed. */
  private readonly projectListListeners = new Set<(connectionId: string) => void>()
  /** Listeners given a remote session's sidebar summary, keyed by its desktop project key. */
  private readonly sessionActivityListeners = new Set<(event: SessionActivityEvent) => void>()
  /** Machines whose list changes this desktop watches. */
  private readonly watchedSessionLists = new Set<string>()
  private readonly remoteScheduleIds = new Map<string, Set<string>>()
  private readonly scheduleListeners = new Set<(connectionId: string, event: ScheduleEvent) => void>()

  private readonly mailboxListeners = new Set<(sessionId: string | null) => void>()

  /** A remote session's collaboration mailbox changed; `null` when any may have (a node's list snapshot). */
  onRemoteCollaborationMailboxChanged(listener: (sessionId: string | null) => void): () => void {
    this.mailboxListeners.add(listener)
    return () => { this.mailboxListeners.delete(listener) }
  }

  onRemoteScheduledSendChanged(listener: (connectionId: string, event: ScheduleEvent) => void): () => void {
    this.scheduleListeners.add(listener)
    return () => { this.scheduleListeners.delete(listener) }
  }

  /** Each machine's latest sidebar summary of the sessions it holds live, kept across reconnects. */
  private readonly remoteSummaries = new Map<string, Map<string, SessionActivity>>()
  /** Whether a window here shows a remote session (set by the app). */
  private remoteSessionOnScreen: (connectionId: string, sessionId: string) => boolean = () => false

  setRemoteSessionOnScreen(check: (connectionId: string, sessionId: string) => boolean): void {
    this.remoteSessionOnScreen = check
  }

  /**
   * A window here started showing a remote session: its completion is read,
   * so tell the machine as a phone does, and every client drops the dot.
   */
  remoteSessionShown(connectionId: string, sessionId: string): void {
    const summary = this.remoteSummaries.get(connectionId)?.get(sessionId)
    if (summary) void this.reportSeen(connectionId, summary).catch(() => {})
  }

  /** Only a machine's live sessions keep a receipt, and each has a summary. */
  private async reportSeen(connectionId: string, summary: SessionActivity): Promise<void> {
    if (!summary.completedMessageId || summary.completedMessageId === summary.seenCompletedMessageId) return
    await this.requireRemoteGateway(connectionId).markSeen(summary.sessionId)
  }

  onSessionListChanged(listener: (connectionId: string, projectKey?: string) => void): () => void {
    this.sessionListListeners.add(listener)
    return () => { this.sessionListListeners.delete(listener) }
  }

  onProjectListChanged(listener: (connectionId: string) => void): () => void {
    this.projectListListeners.add(listener)
    return () => { this.projectListListeners.delete(listener) }
  }

  /** Listeners told a node's provider or Claude account catalog changed. */
  private readonly catalogListeners = new Set<(connectionId: string) => void>()

  onHostCatalogChanged(listener: (connectionId: string) => void): () => void {
    this.catalogListeners.add(listener)
    return () => { this.catalogListeners.delete(listener) }
  }

  onRemoteSessionActivity(listener: (event: SessionActivityEvent) => void): () => void {
    this.sessionActivityListeners.add(listener)
    return () => { this.sessionActivityListeners.delete(listener) }
  }

  /**
   * Follow a node's session list and projects as its phones do: every
   * create, rename, flag, tag, removal and sidebar activity, by any client.
   */
  private watchSessionList(connectionId: string): void {
    if (this.watchedSessionLists.has(connectionId)) return
    this.watchedSessionLists.add(connectionId)
    let summaries = this.remoteSummaries.get(connectionId)
    if (!summaries) this.remoteSummaries.set(connectionId, summaries = new Map())
    let scheduledIds = this.remoteScheduleIds.get(connectionId)
    if (!scheduledIds) this.remoteScheduleIds.set(connectionId, scheduledIds = new Set())
    const feed = this.feedFor(connectionId)
    feed.observe(remoteListObserver(connectionId, summaries, {
      sessionListChanged: (projectKey) => {
        for (const listener of [...this.sessionListListeners]) listener(connectionId, projectKey)
      },
      projectsChanged: () => {
        this.remoteProjectCache.delete(connectionId)
        this.remoteProjectLoads.delete(connectionId)
        for (const listener of [...this.projectListListeners]) listener(connectionId)
      },
      catalogChanged: () => {
        const known = this.connections.listKnown().find((item) => item.connectionId === connectionId)
        if (known) this.connections.getGateway(known.environmentId)?.invalidateHostCatalog()
        for (const listener of [...this.catalogListeners]) listener(connectionId)
      },
      harnessCatalogChanged: (harnessIds) => {
        this.noteAdvertisedHarnesses(connectionId, harnessIds)
      },
      schedule: event => { for (const listener of this.scheduleListeners) listener(connectionId, event) },
      collaborationMailboxChanged: (sessionId) => { for (const listener of this.mailboxListeners) listener(sessionId) },
      activity: (event) => {
        for (const listener of [...this.sessionActivityListeners]) listener(event)
        // A completion landing in a session on screen here is read as it lands.
        if (this.remoteSessionOnScreen(connectionId, event.activity.sessionId)) void this.reportSeen(connectionId, event.activity).catch(() => {})
      },
    }, scheduledIds)).catch((err: unknown) => {
      if (this.sessionFeeds.get(connectionId) !== feed) return
      this.watchedSessionLists.delete(connectionId)
      // The connection to a forwarding member stays up while its own link is down, so no status change retries this.
      if (!isRouteUnavailable(err)) return
      setTimeout(() => {
        if (this.sessionFeeds.get(connectionId) === feed && this.connections.isConnected(connectionId)) this.watchSessionList(connectionId)
      }, SESSION_LIST_WATCH_RETRY_MS).unref?.()
    })
  }

  /** Calls `onEvent` as each event of a remote session is pushed, without mapping it for the chat. */
  async watchRemoteSessionEvents(connectionId: string, sessionId: string, onEvent: () => void): Promise<() => void> {
    return this.followSessionEvents(connectionId, sessionId, { event: () => onEvent(), end: () => {} }, async () => 0)
  }

  /**
   * A remote session's raw events above `barrier`, on the node's shared feed
   * (`RemoteSessionFeed.follow`). For consumers that reduce them themselves,
   * such as a phone this desktop routes to the session.
   */
  followSessionEvents(connectionId: string, sessionId: string, listener: RemoteSessionListener, barrier: () => Promise<number>): Promise<() => void> {
    return this.feedFor(connectionId).follow(sessionId, listener, barrier)
  }

  /** Listeners told which remote session's chat must read its snapshot again. */
  private readonly resyncListeners = new Set<(target: RemoteSessionTarget & { connectionId: string }) => void>()
  /** Sessions whose following stopped with their connection, to read again when it is back. */
  private readonly lostFollows = new Map<string, Map<string, RemoteSessionTarget>>()

  onRemoteSessionResync(listener: (target: RemoteSessionTarget & { connectionId: string }) => void): () => void {
    this.resyncListeners.add(listener)
    return () => { this.resyncListeners.delete(listener) }
  }

  private lostSessions(connectionId: string): Map<string, RemoteSessionTarget> {
    let lost = this.lostFollows.get(connectionId)
    if (!lost) this.lostFollows.set(connectionId, lost = new Map())
    return lost
  }

  private resync(connectionId: string, target: RemoteSessionTarget): void {
    logMain('info', `[remote-window] resync ${this.sessionCursorKey(connectionId, target.sessionId)}${target.projectPath ? '' : ' without projectPath: the chat skips it'}`)
    for (const listener of [...this.resyncListeners]) listener({ connectionId, ...target })
  }

  /** Ask the chat to read again every session whose following stopped while the machine was away. */
  private resyncLostSessions(connectionId: string): void {
    const lost = this.lostFollows.get(connectionId)
    if (!lost) return
    this.lostFollows.delete(connectionId)
    for (const target of lost.values()) this.resync(connectionId, target)
  }

  /**
   * Open a remote session in the chat: follow it, then read its snapshot while
   * its events are held, so every event above the snapshot's version reaches
   * the chat and none below it does. Returns the snapshot.
   *
   * A chat open (`transcript`) reads `session.transcriptWindow`. A full
   * transcript, the realtime timeline refresh, a local session, and a host
   * that does not serve the method stay on `session.load`.
   */
  async openRemoteSession(connectionId: string, input: RemoteSessionOpen): Promise<SessionLoadResult> {
    const { gateway, environmentId, local } = this.resolveSession(connectionId)
    if (local || !input.transcript || input.full) return this.openLoadedSession(connectionId, input)
    if (!gateway.sessions.transcriptWindow) this.transcriptWindowUnsupported.add(connectionId)
    const legacy = this.transcriptWindowUnsupported.has(connectionId)
    const opening = legacy ? this.openLoadedSession(connectionId, input) : this.openWindowedSession(connectionId, input)
    const capabilities = gateway.cachedDescriptor?.capabilities
    if (!input.anchor && (legacy || (capabilities && !capabilities.transcriptWindowHeader))) {
      // Older hosts already needed both reads. Keep them parallel on high-latency links.
      const [loaded, row] = await Promise.all([opening, gateway.sessions.get({ environmentId, sessionId: input.sessionId }, { includeTranscript: false })])
      if (!loaded.sessionRow && row && typeof row === 'object' && 'sessionId' in row) return { ...loaded, sessionRow: row }
      return loaded
    }
    return opening
  }

  /** Legacy `session.load`, followed for a remote session. */
  private async openLoadedSession(connectionId: string, input: RemoteSessionOpen): Promise<SessionLoadResult> {
    const { gateway, environmentId, local } = this.resolveSession(connectionId)
    let snapshot: SessionLoadResult | null = null
    const load = () => gateway.sessions.load!({ session: { environmentId, sessionId: input.sessionId }, limit: input.limit, ...(input.before != null ? { before: input.before } : {}), ...(input.full ? { full: true } : {}) })
    // Local events already reach the window through the desktop hub, in the
    // snapshot's own sequence space; a mapped follower would deliver each twice.
    if (local) return load()
    await this.followRemoteSession(connectionId, input, async () => {
      const loaded = await load()
      snapshot = loaded
      const announced = loaded.state.sessionProvider
      if (typeof announced === 'string' && announced) input.providerId = announced
      return loaded.cursor.version
    })
    // Already followed: its events flow above an earlier barrier, and the chat
    // reducer skips those a snapshot already holds (message `seq`).
    return snapshot ?? load()
  }

  /** `session.transcriptWindow`, with the window cursor as the follow barrier. */
  private async openWindowedSession(connectionId: string, input: RemoteSessionOpen): Promise<SessionLoadResult> {
    const { gateway, environmentId } = this.resolveRemote(connectionId)
    const key = this.sessionCursorKey(connectionId, input.sessionId)
    const read = async (): Promise<SessionLoadResult> => {
      const pending = this.windowReads.get(key) ?? { reads: 0, parked: [] }
      pending.reads++
      this.windowReads.set(key, pending)
      try {
        return await readWindow()
      } finally {
        this.endWindowRead(connectionId, key, pending)
      }
    }
    const readWindow = async (): Promise<SessionLoadResult> => {
      const loaded = await readDesktopSessionWindow({
        held: this.remoteWindows.get(key) ?? null,
        input: { sessionId: input.sessionId, anchor: input.anchor, direction: input.direction, viewport: input.viewport },
        window: (request) => afterStreamedEvents(gateway.sessions.transcriptWindow!({
          session: { environmentId, sessionId: input.sessionId },
          holder: request.holder,
          budget: request.budget,
          includeState: request.includeState,
          ...(request.haveRestore ? { haveRestore: request.haveRestore } : {}),
          ...(request.haveState ? { haveState: request.haveState } : {}),
          ...(request.includeSessionRow ? { includeSessionRow: true } : {}),
          ...(request.folds ? { folds: true } : {}),
          ...(request.cutRows ? { cutRows: true } : {}),
          ...(request.keepHeld ? { keepHeld: true } : {}),
          ...(request.anchor ? { anchor: request.anchor, direction: request.direction } : {}),
          ...(request.have ? { have: request.have } : {}),
        })),
        load: () => gateway.sessions.load!({ session: { environmentId, sessionId: input.sessionId }, limit: input.limit ?? 200, ...(input.full ? { full: true } : {}) }),
      })
      this.remoteWindows.delete(key)
      if (loaded.via === 'load') this.transcriptWindowUnsupported.add(connectionId)
      else if (loaded.held) {
        this.remoteWindows.set(key, loaded.held)
        if (this.remoteWindows.size > MAX_HELD) this.remoteWindows.delete(this.remoteWindows.keys().next().value!)
        // The chat replaces its rows with this snapshot, so it carries the waiting patches.
        if (this.replayParkedPatches(key)) return windowSnapshot(loaded.held, loaded.snapshot)
      }
      return loaded.snapshot
    }
    let snapshot: SessionLoadResult | null = null
    await this.followRemoteSession(connectionId, input, async () => {
      const loaded = await read()
      snapshot = loaded
      const announced = loaded.state.sessionProvider
      if (typeof announced === 'string' && announced) input.providerId = announced
      return loaded.cursor.version
    })
    return this.withMirroredAttachments(connectionId, input.sessionId, snapshot ?? await read())
  }

  /** Patches waiting for this session's window reads that apply now; true when any did. */
  private replayParkedPatches(key: string): boolean {
    const pending = this.windowReads.get(key)
    const sync = this.remoteWindows.get(key)
    if (!pending || !sync) return false
    const applied = pending.parked.findIndex((event) => !applyDesktopWindowPatch(sync, event))
    const count = applied < 0 ? pending.parked.length : applied
    pending.parked.splice(0, count)
    return count > 0
  }

  /** The last read in flight resyncs the session when patches still wait. */
  private endWindowRead(connectionId: string, key: string, pending: { reads: number; parked: DesktopWindowPatch[] }): void {
    if (--pending.reads > 0) return
    if (this.windowReads.get(key) === pending) this.windowReads.delete(key)
    if (!pending.parked.length) return
    this.noteWindowDrop(key, `${pending.parked.length} parked patches outlived the window reads; resync`)
    this.resyncFollowed(connectionId, key)
  }

  /**
   * Diagnostics: a remote window patch that did not paint. Live text reaches a
   * window holder only in patches, so this is where it can go missing. Each
   * reason logs once per session until a patch paints again.
   */
  private noteWindowDrop(key: string, reason: string): void {
    if (this.windowDrops.get(key) === reason) return
    this.windowDrops.set(key, reason)
    logMain('warn', `[remote-window] ${key}: ${reason}`)
  }

  /**
   * Paint a live window patch. One that does not apply resyncs the session,
   * unless a window read is in flight: then it waits for that read.
   */
  private presentWindowPatch(connectionId: string, input: RemoteSessionTarget, key: string, event: DesktopWindowPatch): void {
    const pending = this.windowReads.get(key)
    if (pending?.parked.length) {
      pending.parked.push(event)
      this.noteWindowDrop(key, `patch parked behind ${pending.reads} window reads`)
      return
    }
    const sync = this.remoteWindows.get(key)
    if (!sync) {
      this.noteWindowDrop(key, 'patch dropped: no held window')
      return
    }
    const presented = presentDesktopWindowPatch(sync, event)
    if (presented) {
      if (this.windowDrops.delete(key)) logMain('info', `[remote-window] ${key}: patches paint again`)
      const zone = this.getSyncZone(connectionId)
      this.agentEventSink?.(presented.rows
        ? { ...presented, rows: presented.rows.map((message) => mirrorWindowMessageAttachments(message, zone, input.sessionId)) }
        : presented)
    } else if (pending) {
      pending.parked.push(event)
      this.noteWindowDrop(key, `stale patch parked behind ${pending.reads} window reads`)
    } else {
      this.noteWindowDrop(key, 'stale patch; resync')
      this.resync(connectionId, input)
    }
  }

  /**
   * A remote window names attachment originals with the node's zone path. The
   * desktop that staged them still has the bytes; point the bubble at that file.
   */
  private withMirroredAttachments(connectionId: string, sessionId: string, loaded: SessionLoadResult): SessionLoadResult {
    const zone = this.getSyncZone(connectionId)
    return { ...loaded, messages: loaded.messages.map((message) => mirrorWindowMessageAttachments(message, zone, sessionId)) }
  }

  readToolChunk(connectionId: string, input: import('@superone/shared/transcript-window/tool-body').ToolChunkRequest): Promise<string> {
    const { gateway, environmentId } = this.resolveRemote(connectionId)
    if (!gateway.sessions.toolChunk) throw new Error('This node does not serve tool bodies')
    const { sessionId, ...request } = input
    return gateway.sessions.toolChunk({ session: { environmentId, sessionId }, ...request })
  }

  /**
   * The next page behind a fold of a remote session's held window, joined
   * into it. Returns the row with the page in place, for the chat to swap in.
   * Main holds the fold's revision and the pages already read, so the chat
   * names only the row and the fold.
   */
  async loadRemoteFold(connectionId: string, input: { sessionId: string; messageId: string; fold: string }): Promise<ChatMessage> {
    const { gateway, environmentId } = this.resolveRemote(connectionId)
    const key = this.sessionCursorKey(connectionId, input.sessionId)
    const sync = this.remoteWindows.get(key)
    const request = sync?.foldRequest(input.messageId, input.fold)
    if (!sync || !request || !gateway.sessions.transcriptFold) {
      this.resyncFollowed(connectionId, key)
      throw Object.assign(new Error('History changed'), { code: 'not_found' })
    }
    const page = await gateway.sessions.transcriptFold({
      session: { environmentId, sessionId: input.sessionId },
      messageId: input.messageId, fold: input.fold, revision: request.revision,
      ...(request.after ? { after: request.after } : {}),
      budget: DESKTOP_FOLD_BUDGET,
    }).catch((error: unknown) => {
      if (isStaleFoldRead(error)) this.resyncFollowed(connectionId, key)
      throw error
    })
    const message = this.remoteWindows.get(key) === sync && sync.applyFoldPage(page, request.after)
      ? sync.messages().find((candidate) => candidate.id === input.messageId) : undefined
    if (!message) {
      this.resyncFollowed(connectionId, key)
      throw Object.assign(new Error('History changed'), { code: 'not_found' })
    }
    return mirrorWindowMessageAttachments(message, this.getSyncZone(connectionId), input.sessionId)
  }

  /** The fold the chat holds is gone. Read the session again, the way the phone does. */
  private resyncFollowed(connectionId: string, key: string): void {
    const followed = this.followedSessions.get(key)
    if (!followed) return
    void followed.then((session) => this.resync(connectionId, session.input)).catch(() => {})
  }

  /**
   * Follow a remote session: its events map to AgentEvents for the chat from
   * the barrier version on (by default the session's current version). One
   * follower per session.
   */
  private followRemoteSession(
    connectionId: string,
    input: RemoteSessionTarget,
    barrier?: () => Promise<number>,
  ): Promise<FollowedRemoteSession> {
    const key = this.sessionCursorKey(connectionId, input.sessionId)
    const existing = this.followedSessions.get(key)
    if (existing) return existing
    const { gateway, environmentId } = this.resolveRemote(connectionId)
    const followed = (async (): Promise<FollowedRemoteSession> => {
      const { createNodeSessionEventMapper } = await import('@superone/shared/node-session-event-map')
      // User rows are mapped too: their id is the sender's clientMessageId, so
      // the chat drops the copy of a bubble it already shows.
      const mapper = createNodeSessionEventMapper({
        sessionId: input.sessionId,
        projectPath: input.projectPath,
        // The window read fills this in before held events are delivered.
        get providerId() { return input.providerId },
        skipUserMessage: false,
      })
      const session: FollowedRemoteSession = { input, unfollow: () => {} }
      const holder = desktopWindowHolder(input.sessionId)
      session.unfollow = await this.feedFor(connectionId).follow(input.sessionId, {
        event: (envelope) => {
          if (envelope.eventType === SESSION_DURABLE_EVENT.closed || envelope.eventType === SESSION_DURABLE_EVENT.removed) {
            this.remoteWindows.delete(key)
            notifySessionClosed({ environmentId: connectionId, sessionId: input.sessionId })
          }
          if (
            envelope.eventType === SESSION_DURABLE_EVENT.miniappToolInterceptOpen
            || envelope.eventType === SESSION_DURABLE_EVENT.miniappToolInterceptClear
          ) {
            void import('./remote-miniapp-intercept-bridge').then((m) =>
              m.forwardRemoteMiniAppInterceptEvent(connectionId, input.sessionId, input.projectPath ?? '', envelope),
            )
            return
          }
          for (const agentEvent of mapper.map(envelope)) {
            if (agentEvent.type === 'transcript_window') {
              // Other holders on this connection belong to phones this desktop relays.
              if (agentEvent.holder !== holder) {
                if (agentEvent.holder?.startsWith(DESKTOP_WINDOW_HOLDER_PREFIX)) this.noteWindowDrop(key, `patch for another desktop holder ${agentEvent.holder}`)
                continue
              }
              this.presentWindowPatch(connectionId, input, key, agentEvent)
              continue
            }
            this.agentEventSink?.(agentEvent)
          }
        },
        end: () => {
          // Record before the failure callback resyncs. A microtask would miss it.
          this.lostSessions(connectionId).set(input.sessionId, input)
          this.dropFollowed(key, followed)
        },
        resync: () => this.resync(connectionId, input),
      }, barrier ?? (async () => (await gateway.sessions.load!({ session: { environmentId, sessionId: input.sessionId }, limit: 1 })).cursor.version))
      return session
    })()
    this.followedSessions.set(key, followed)
    this.followListener?.({ environmentId: connectionId, sessionId: input.sessionId }, true)
    followed.catch(() => this.dropFollowed(key, followed))
    return followed
  }

  /**
   * Send a user message on a remote session. Resolves once the node took it,
   * with its session record; the turn reaches the chat on the session's stream.
   */
  async sendSessionMessage(
    connectionId: string,
    input: SessionSendRequest & {
      /** Receipt after the host accepts, before waiting for the model turn. */
      onAccepted?: () => void
    },
  ): Promise<unknown> {
    const { gateway, environmentId, local } = this.resolveSession(connectionId)
    const control = await this.ensureSessionLease(connectionId, input.sessionId).catch((err: unknown) => {
      // The composer was opened before the node took the session back, or before someone there took it; close it now.
      const route = { sessionId: input.sessionId, projectPath: input.projectPath }
      const holder = controlHeldBy(err)
      if (isControlReleasedError(err)) this.agentEventSink?.({ type: 'remote_control_changed', released: true, ...route })
      else if (holder) this.agentEventSink?.({ type: 'session_control_holder', holder, ...route })
      throw err
    })

    if (input.cwdHostPath !== undefined) {
      try {
        await gateway.sessionSetCwd({
          sessionId: input.sessionId,
          cwd: input.cwdHostPath && input.cwdHostPath.trim() ? input.cwdHostPath.trim() : null,
          leaseId: control.leaseId,
          generation: control.generation,
        })
      } catch {
        /* turn may still run at previous cwd */
      }
    }

    // Follow before sending, so the feed reads from before this turn's first event.
    if (!local) await this.followRemoteSession(connectionId, input)

    const model =
      typeof input.model === 'string' && input.model.trim() ? input.model.trim() : undefined
    const effort =
      typeof input.effort === 'string' && input.effort.trim() ? input.effort.trim() : undefined
    const permissionMode =
      typeof input.permissionMode === 'string' && input.permissionMode.trim()
        ? input.permissionMode.trim()
        : undefined
    const additionalDirectories = Array.isArray(input.additionalDirectories)
      ? input.additionalDirectories
          .filter((d): d is string => typeof d === 'string' && d.trim().length > 0)
          .map((d) => d.trim())
          // Kept in step with the node's MAX_TURN_ADDITIONAL_DIRS: project
          // workspace folders are a fourth contributor to this union.
          .slice(0, 64)
      : []
    const apiProviderId =
      typeof input.apiProviderId === 'string' && input.apiProviderId.trim()
        ? input.apiProviderId.trim()
        : undefined
    let images = Array.isArray(input.images)
      ? input.images
          .filter(
            (img) =>
              img &&
              typeof img.mimeType === 'string' &&
              typeof img.base64 === 'string' &&
              img.base64.length > 0 &&
              img.base64.length <= 5_500_000,
          )
          .slice(0, 8)
      : []
    if (!local) images = await this.remoteAttachmentPaths(connectionId, input.sessionId, images)
    const options: Record<string, unknown> = {}
    if (model) options.model = model
    if (effort) options.effort = effort
    if (permissionMode) options.permissionMode = permissionMode
    // An empty list is a choice too: the folders the caller added last turn are gone.
    if (Array.isArray(input.additionalDirectories)) options.additionalDirectories = additionalDirectories
    const enabledSkills = Array.isArray(input.enabledSkills)
      ? input.enabledSkills.filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
      : []
    const disabledSkills = Array.isArray(input.disabledSkills)
      ? input.disabledSkills.filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
      : []
    if (enabledSkills.length > 0) options.enabledSkills = enabledSkills
    if (disabledSkills.length > 0) options.disabledSkills = disabledSkills
    if (apiProviderId) options.apiProviderId = apiProviderId
    if (images.length > 0) options.images = images
    if (!local) {
      const { prefetchSessionMentions } = await import('../session/mention-context')
      const mentionedSessions = await prefetchSessionMentions(input.text, { sessionId: input.sessionId, connectionId }, this)
      if (mentionedSessions.length > 0) options.mentionedSessions = mentionedSessions
    }
    Object.assign(options, parseMessageDisplay(input))
    if (input.echoUserMessage) options.echoUserMessage = true
    const voice = forwardedVoiceDelegation(input)
    if (voice.source) options.source = voice.source
    if (voice.codexTimeline) options.codexTimeline = voice.codexTimeline
    if (input.turnKind === 'run' || input.turnKind === 'steer' || input.turnKind === 'review' || input.turnKind === 'compact') {
      options.turnKind = input.turnKind
    }
    if (input.collaborationMode != null) options.collaborationMode = input.collaborationMode
    if (input.reviewTarget !== undefined) options.reviewTarget = input.reviewTarget
    if (typeof input.ultracode === 'boolean') options.ultracode = input.ultracode
    if (typeof input.sandboxMode === 'string' && input.sandboxMode.trim()) options.sandboxMode = input.sandboxMode.trim()
    for (const key of ['priority', 'steer', 'permissionPreset', 'serviceTier', 'threadId', 'agent', 'modelParams', 'inputRequest'] as const) {
      if (input[key] !== undefined) options[key] = input[key]
    }
    await gateway.sessions.send({
      session: { environmentId, sessionId: input.sessionId },
      text: input.text,
      leaseId: control.leaseId,
      generation: control.generation,
      clientMessageId: input.clientMessageId,
      ...(Object.keys(options).length > 0 ? { options } : {}),
    })
    input.onAccepted?.()
    return gateway.sessions.get({ environmentId, sessionId: input.sessionId }).catch(() => null)
  }

  /**
   * Follow a remote session opened here (reconnect, open while a turn runs) so
   * its events reach the chat: the running turn, and later turns from any client.
   */
  async resumeRemoteSessionEvents(connectionId: string, input: RemoteSessionTarget): Promise<void> {
    if (connectionId === 'local') return
    await this.followRemoteSession(connectionId, input)
  }

  /**
   * One-shot durable event poll for a remote environment (renderer / ops helpers).
   * `afterSequence` is exclusive.
   */
  async listSessionEvents(
    connectionId: string,
    afterSequence = '0',
  ): Promise<import('@superone/shared/environment').EnvironmentEventEnvelope[]> {
    const { gateway } = this.resolveRemote(connectionId)
    return gateway.listEvents(afterSequence)
  }

  private agentEventSink: ((event: import('@superone/shared/agent-types').AgentEvent) => void) | null =
    null

  /** Desktop remote key for a voice call, so its SDP is published on that session's topic. */
  private readonly voiceProjectKeys = new Map<string, string>()
  private readonly voiceSignalClients = new WeakSet<object>()

  /**
   * Expand a summarized row of a remote session. The machine holding the
   * session serves it; packets after the snapshot go to `onUpdate`.
   */
  async subscribeSessionDetail(target: DetailTarget, subscriptionId: string, onUpdate: (update: DetailUpdate) => void): Promise<DetailUpdate> {
    const { gateway, environmentId } = this.resolveSession(target.environmentId)
    if (!gateway.sessions.subscribeDetail) throw new Error('This machine sends full rows; there is no detail to load')
    return gateway.sessions.subscribeDetail({ session: { environmentId, sessionId: target.sessionId }, detailRef: target.detailRef, subscriptionId, chunkedSnapshot: true, onUpdate })
  }

  async unsubscribeSessionDetail(target: DetailTarget, subscriptionId: string): Promise<void> {
    const { gateway, environmentId } = this.resolveSession(target.environmentId)
    await gateway.sessions.unsubscribeDetail?.({ session: { environmentId, sessionId: target.sessionId }, subscriptionId })
  }

  /** Main wires this to `agent:event` so remote turns stream into the chat store. */
  setAgentEventSink(
    sink: ((event: import('@superone/shared/agent-types').AgentEvent) => void) | null,
  ): void {
    this.agentEventSink = sink
  }

  private followListener: ((ref: { environmentId: string; sessionId: string }, followed: boolean) => void) | null = null

  /** Told when the chat starts or stops following a remote session; its events reach the window meanwhile. */
  setFollowListener(listener: ((ref: { environmentId: string; sessionId: string }, followed: boolean) => void) | null): void {
    this.followListener = listener
  }

  /** One op on a remote session's mod surface; mutating ops take the control lease. */
  async modUi(connectionId: string, sessionId: string, op: ModUiOp, request: ModUiRequest): Promise<unknown> {
    const { gateway, environmentId } = this.resolveSession(connectionId)
    if (!gateway.sessions.modUi) {
      throw Object.assign(new Error('This node draws no mod interfaces'), { name: MOD_UI_UNAVAILABLE })
    }
    const control = MOD_UI_MUTATING_OPS.has(op) ? await this.ensureSessionLease(connectionId, sessionId) : null
    return gateway.sessions.modUi({
      session: { environmentId, sessionId },
      op,
      request,
      ...(control ? { leaseId: control.leaseId, generation: control.generation } : {}),
    })
  }

  /** Change a session's durable settings (permission/sandbox mode, model, effort, …). */
  async patchSessionSettings(
    connectionId: string,
    sessionId: string,
    patch: SessionSettingsPatch,
  ): Promise<unknown> {
    const { gateway, environmentId } = this.resolveSession(connectionId)
    const control = await this.ensureSessionLease(connectionId, sessionId)
    return gateway.sessions.patchSettings!({ session: { environmentId, sessionId }, ...patch, ...control })
  }

  /**
   * Codex realtime voice on the node that owns the session. The renderer stays
   * on `window.agent`; this is the main-process route for a remote project key.
   */
  async callVoice(
    connectionId: string,
    sessionId: string,
    method: 'session.voiceStatus' | 'session.voiceStart' | 'session.voiceStop' | 'session.voiceReady',
    payload: Record<string, unknown>,
    projectPath?: string,
  ): Promise<unknown> {
    const { environmentId } = this.resolveRemote(connectionId)
    const client = this.connections.getClient(connectionId)
    if (!client) throw Object.assign(new Error('Remote environment is disconnected'), { code: 'unavailable' })
    this.watchVoiceSignals(client)
    if (projectPath) this.voiceProjectKeys.set(sessionId, projectPath)
    if (method === 'session.voiceStart' && projectPath) {
      await this.followRemoteSession(connectionId, { sessionId, projectPath })
    }
    const control = method === 'session.voiceStatus' ? {} : await this.ensureSessionLease(connectionId, sessionId)
    return client.rpc(method, { sessionId, ...payload, ...control }, environmentId)
  }

  /** One subscription per live client. A reconnect builds a new socket on the same client. */
  private watchVoiceSignals(client: NonNullable<ReturnType<NodeConnectionManager['getClient']>>): void {
    if (this.voiceSignalClients.has(client)) return
    this.voiceSignalClients.add(client)
    client.onClientEvent((event) => {
      if (event.type !== 'realtime_call_signal' || !event.sessionId) return
      const routed = desktopVoiceSignal(event, this.voiceProjectKeys.get(event.sessionId))
      if (routed?.type === 'realtime_call_signal' && routed.signal.kind === 'closed') {
        this.voiceProjectKeys.delete(event.sessionId)
      }
      if (routed) this.agentEventSink?.(routed)
    })
  }

  private async remoteAttachmentPaths<T extends { originalPath?: string }>(connectionId: string, sessionId: string, images: T[]): Promise<T[]> {
    if (!images.some(image => image.originalPath !== undefined)) return images
    const zone = this.getSyncZone(connectionId)
    if (!zone) throw new Error('This remote node cannot receive full-size attachments; remove them and attach again')
    const { nodeAttachmentOriginal } = await import('../attachment-originals')
    return images.map(image => image.originalPath === undefined ? image : {
      ...image, originalPath: nodeAttachmentOriginal(sessionId, image.originalPath, zone),
    })
  }

  /** A session operation outside the shared node family (`SessionCallMethods`). */
  async callSession<M extends SessionCallMethod>(
    connectionId: string,
    sessionId: string,
    method: M,
    input: SessionCallMethods[M]['input'],
  ): Promise<SessionCallMethods[M]['result']> {
    if (!SESSION_CALL_METHODS.has(method)) throw Object.assign(new Error(`${method} is not a session call`), { code: 'invalid_argument' })
    if (connectionId !== 'local' && method.startsWith('session.scheduledSend.')) {
      const legacy = this.legacyScheduledSends
      const row = legacy?.get(connectionId, sessionId)
      if (row && legacy) {
        if (method === 'session.scheduledSend.get') return { ...row, cancelOnly: true } as SessionCallMethods[M]['result']
        if (method === 'session.scheduledSend.set') throw Object.assign(new Error('Cancel the existing desktop schedule before scheduling on the node'), { code: 'failed_precondition' })
        if (!currentControlScope()?.clientSessionId.startsWith('ipc:')) throw Object.assign(new Error('Cancelling a desktop schedule needs a window'), { code: 'failed_precondition' })
        legacy.clear(sessionId)
        return null as SessionCallMethods[M]['result']
      }
    }
    if (connectionId !== 'local' && method === 'session.scheduledSend.set') {
      const { patch } = input as { patch: ScheduledSendPatch }
      if (patch.attachments?.length) {
        const attachments = await this.remoteAttachmentPaths(connectionId, sessionId, patch.attachments)
        input = { patch: { ...patch, attachments } } as SessionCallMethods[M]['input']
      }
    }
    const { gateway } = this.resolveSession(connectionId)
    if (connectionId !== 'local' && method === 'session.scheduledSend.get' && gateway.cachedDescriptor
      && !servesMethod(gateway.cachedDescriptor.capabilities, method)) {
      return null as SessionCallMethods[M]['result']
    }
    const control = SESSION_CALL_READS.has(method) ? {} : await this.ensureSessionLease(connectionId, sessionId)
    return gateway.callSession(method, { ...input, sessionId, ...control })
  }

  async callAutomation<M extends import('@superone/shared/environment/automation-rpc').AutomationCallMethod>(connectionId: string, method: M, input: import('@superone/shared/environment/automation-rpc').AutomationCallMethods[M]['input']): Promise<import('@superone/shared/environment/automation-rpc').AutomationCallMethods[M]['result']> {
    const { AUTOMATION_CALL_METHODS } = await import('@superone/shared/environment/automation-rpc')
    if (!AUTOMATION_CALL_METHODS.has(method)) throw Object.assign(new Error('invalid automation operation'), { code: 'invalid_argument' })
    const { gateway, local } = this.resolveSession(connectionId)
    const projectId = input.projectId
    if (local && projectId && /[/\\]/.test(projectId)) {
      const resolved = (await gateway.listProjects()).find((project) => project.path === projectId)?.projectId
      if (!resolved) throw Object.assign(new Error('Project not found'), { code: 'not_found' })
      return gateway.callAutomation(method, { ...input, projectId: resolved })
    }
    return gateway.callAutomation(method, input)
  }

  async callWebhook<M extends import('@superone/shared/environment/webhook-rpc').WebhookCallMethod>(connectionId: string, method: M, input: import('@superone/shared/environment/webhook-rpc').WebhookCallMethods[M]['input']): Promise<import('@superone/shared/environment/webhook-rpc').WebhookCallMethods[M]['result']> {
    const { WEBHOOK_CALL_METHODS } = await import('@superone/shared/environment/webhook-rpc')
    if (!WEBHOOK_CALL_METHODS.has(method)) throw Object.assign(new Error('invalid webhook operation'), { code: 'invalid_argument' })
    const { gateway } = this.resolveSession(connectionId)
    return gateway.callWebhook(method, input)
  }

  async callSessionList<M extends SessionListOperationMethod>(connectionId: string, method: M, input: SessionListOperationMethods[M]['input']): Promise<SessionListOperationMethods[M]['result']> {
    if (!SESSION_LIST_OPERATION_METHODS.has(method)) throw Object.assign(new Error('invalid session list operation'), { code: 'invalid_argument' })
    const { gateway, environmentId } = this.resolveSession(connectionId)
    if (method === 'sessionList.deleteOlderThan') {
      const { projectId, cutoffDate } = input as SessionListOperationMethods['sessionList.deleteOlderThan']['input']
      const cutoff = Date.parse(cutoffDate)
      if (!projectId || !Number.isFinite(cutoff)) throw Object.assign(new Error('project id and valid cutoff date required'), { code: 'invalid_argument' })
      const controls: import('@superone/shared/environment/session-operations').SessionListControl[] = []
      for (let offset = 0; ; offset += 500) {
        const rows = await gateway.sessions.list({ environmentId, projectId }, { limit: 500, offset }) as Array<{ sessionId: string; updatedAt: number; isPinned?: boolean }>
        for (const row of rows) {
          if (!row.isPinned && row.updatedAt < cutoff) controls.push({ sessionId: row.sessionId, ...await this.ensureSessionLease(connectionId, row.sessionId) })
        }
        if (rows.length < 500) break
      }
      return gateway.callSessionList(method, { ...input, controls })
    }
    return gateway.callSessionList(method, input)
  }

  async callComposer<M extends ComposerCallMethod>(connectionId: string, method: M, input: ComposerCallMethods[M]['input']): Promise<ComposerCallMethods[M]['result']> {
    if (!COMPOSER_CALL_METHODS.has(method)) throw Object.assign(new Error('invalid composer operation'), { code: 'invalid_argument' })
    const { gateway } = this.resolveSession(connectionId)
    if (method !== 'composer.open') return gateway.callComposer(method, { ...input })
    const request = input as ComposerCallMethods['composer.open']['input']
    const source = request.source
    if (!source || !['widget', 'miniapp'].includes(source.kind)) throw Object.assign(new Error('composer source required'), { code: 'invalid_argument' })
    let sessionId = source.sessionId
    if (source.kind === 'miniapp') {
      if (connectionId !== 'local') throw Object.assign(new Error('Mini-app forms require the local desktop'), { code: 'unsupported' })
      const { sessionsAuthorizingApp } = await import('../mcp/superone-mcp-server')
      const authorized = sessionsAuthorizingApp(source.projectDir, source.appId)
      if (!sessionId) {
        if (authorized.length !== 1) throw Object.assign(new Error('The app needs exactly one authorized session, or an explicit session id'), { code: 'failed_precondition' })
        sessionId = authorized[0]
      }
      if (!sessionId || !authorized.includes(sessionId)) throw Object.assign(new Error('The app is not authorized in this session'), { code: 'forbidden' })
    }
    if (!sessionId) throw Object.assign(new Error('composer session required'), { code: 'invalid_argument' })
    const control = await this.ensureSessionLease(connectionId, sessionId)
    return gateway.callComposer(method, { ...request, source: { ...source, sessionId }, sessionId,
      ...(source.kind === 'widget' ? { messageId: source.messageId } : {}), ...control })
  }

  async interruptSession(connectionId: string, sessionId: string): Promise<import('@superone/shared/environment').SessionInterruptReceipt | void> {
    const { gateway, environmentId } = this.resolveSession(connectionId)
    const control = await this.ensureSessionLease(connectionId, sessionId)
    return gateway.sessions.interrupt(
      { environmentId, sessionId },
      { leaseId: control.leaseId, generation: control.generation },
    )
  }

  async renameSession(
    connectionId: string,
    sessionId: string,
    title: string,
    source: 'user' | 'agent' = 'user',
  ): Promise<unknown> {
    const { gateway } = this.resolveSession(connectionId)
    return gateway.renameSession(sessionId, title, source)
  }

  async setSessionTags(
    connectionId: string,
    sessionId: string,
    op: { add?: unknown; remove?: unknown; set?: unknown },
  ): Promise<unknown> {
    const { gateway } = this.resolveSession(connectionId)
    return gateway.setSessionTags(sessionId, op)
  }

  async removeSession(connectionId: string, sessionId: string): Promise<unknown> {
    const { gateway, local } = this.resolveSession(connectionId)
    let control: { leaseId?: string; generation?: string } | undefined
    try {
      control = await this.ensureSessionLease(connectionId, sessionId)
    } catch {
      /* ended sessions may not need a lease */
    }
    this.unfollowRemoteSession(this.sessionCursorKey(connectionId, sessionId))
    // Cancel local transfer jobs; the node deletes its zone directory inside
    // session.remove (docs/architecture/session-sync-zone.md §5.2).
    this.transfers?.dropSession(sessionId)
    const result = await gateway.removeSession(sessionId, control)
    notifySessionClosed({ environmentId: connectionId, sessionId })
    this.forgetSessionLeases(connectionId, sessionId)
    // The desktop mirror of this session's artifacts is ours to remove.
    if (!local) void import('./session-zone-reclaim').then((m) => m.removeSessionZone(sessionId)).catch(() => undefined)
    return result
  }

  async setSessionUiFlags(
    connectionId: string,
    sessionId: string,
    flags: { isPinned?: boolean; isHidden?: boolean; isSettled?: boolean },
  ): Promise<unknown> {
    const { gateway } = this.resolveSession(connectionId)
    return gateway.setSessionUiFlags(sessionId, flags)
  }

  async cleanupSession(
    connectionId: string,
    input: {
      action: unknown
      sessionIds: unknown
      sourceSessionId: string
      includePinned?: boolean
      maxDelete?: unknown
    },
  ): Promise<unknown> {
    const { gateway } = this.resolveSession(connectionId)
    return gateway.cleanupSession(input)
  }

  /** The sidebar marked a completion read or unread. The host receipt is what every other client follows. */
  async setSessionRead(connectionId: string, sessionId: string, read: boolean): Promise<void> {
    const { gateway } = this.resolveSession(connectionId)
    if (read) await gateway.markSeen(sessionId)
    else await gateway.markUnseen(sessionId)
  }

  /**
   * Fork a session on a remote node (remote worktree or remote same-dir local).
   */
  async forkSession(
    connectionId: string,
    input: SessionForkRequestInput,
  ): Promise<{ ok: true; sessionId: string; worktreePath?: string } | { ok: false; error: string }> {
    if (!input.sessionId) {
      return { ok: false, error: 'sessionId is required' }
    }
    const { gateway } = this.resolveSession(connectionId)
    const control = await this.ensureSessionLease(connectionId, input.sessionId)
    return gateway.forkSession({ ...input, ...control })
  }

  async respondSessionPermission(
    connectionId: string,
    input: SessionPermissionAnswer,
  ): Promise<void> {
    const { gateway, environmentId } = this.resolveSession(connectionId)
    const control = await this.ensureSessionLease(connectionId, input.sessionId)
    const action = input.cancel === true ? 'cancel' : input.decision === 'deny' ? 'decline' : 'accept'
    const settledBotSecret = resolveBotSecretConfirm(input.interactionId, action, input.formAnswers)
    await gateway.interactions.respondPermission({
      session: { environmentId, sessionId: input.sessionId },
      interactionId: input.interactionId,
      decision: input.decision,
      leaseId: control.leaseId,
      generation: control.generation,
      options: {
        ...(input.formAnswers && !settledBotSecret ? { formAnswers: input.formAnswers } : {}),
        ...(input.cancel ? { cancel: true } : {}),
        ...(input.reason !== undefined ? { reason: input.reason } : {}),
        ...(input.selectedSuggestions ? { selectedSuggestions: input.selectedSuggestions } : {}),
      },
    })
  }

  async respondSessionQuestion(
    connectionId: string,
    input: SessionQuestionAnswer,
  ): Promise<void> {
    const { gateway, environmentId } = this.resolveSession(connectionId)
    const control = await this.ensureSessionLease(connectionId, input.sessionId)
    await gateway.interactions.respondQuestion({
      session: { environmentId, sessionId: input.sessionId },
      interactionId: input.interactionId,
      answers: input.answers,
      ...(input.dismiss ? { dismiss: true } : {}),
      ...(input.annotations ? { annotations: input.annotations } : {}),
      leaseId: control.leaseId,
      generation: control.generation,
    })
  }

  async respondSessionPlan(
    connectionId: string,
    input: SessionPlanAnswer,
  ): Promise<void> {
    const { gateway, environmentId } = this.resolveSession(connectionId)
    const control = await this.ensureSessionLease(connectionId, input.sessionId)
    await gateway.interactions.respondPlan({
      session: { environmentId, sessionId: input.sessionId },
      interactionId: input.interactionId,
      decision: input.decision,
      options: input.options,
      leaseId: control.leaseId,
      generation: control.generation,
    })
  }

  /**
   * Projects visible for a host in the sidebar.
   * `connectionId` is `local` or a paired remote connection id.
   * Remote hosts must already be connected (live gateway).
   */
  async listProjects(
    connectionId: string,
    options?: { refresh?: boolean },
  ): Promise<ProjectSnapshot[]> {
    if (connectionId === 'local') {
      return this.registry.getLocal().listProjects()
    }
    const snapshot = this.lastStatus.get(connectionId) ?? this.connections.getSupervisor(connectionId)
    if (snapshot?.state !== 'connected') {
      return this.requireRemoteGateway(connectionId).listProjects()
    }
    return this.loadRemoteProjects(connectionId, snapshot.generation, options?.refresh === true)
  }

  private loadRemoteProjects(
    connectionId: string,
    generation: number,
    refresh = false,
  ): Promise<ProjectSnapshot[]> {
    const cached = this.remoteProjectCache.get(connectionId)
    if (!refresh && cached?.generation === generation) return Promise.resolve(cached.projects)

    const current = this.remoteProjectLoads.get(connectionId)
    if (current?.generation === generation) return current.promise

    const promise: Promise<ProjectSnapshot[]> = this.requireRemoteGateway(connectionId).listProjects().then((projects) => {
      const latest = this.lastStatus.get(connectionId)
      // A load the node's project change superseded must not cache the list it read before.
      if (latest?.state === 'connected' && latest.generation === generation && this.remoteProjectLoads.get(connectionId)?.promise === promise) {
        this.remoteProjectCache.set(connectionId, { generation, projects })
      }
      return projects
    }).finally(() => {
      if (this.remoteProjectLoads.get(connectionId)?.promise === promise) {
        this.remoteProjectLoads.delete(connectionId)
      }
    })
    this.remoteProjectLoads.set(connectionId, { generation, promise })
    return promise
  }

  private updateRemoteProjectCache(
    connectionId: string,
    update: (projects: ProjectSnapshot[]) => ProjectSnapshot[],
  ): void {
    const cached = this.remoteProjectCache.get(connectionId)
    if (!cached) return
    this.remoteProjectCache.set(connectionId, {
      generation: cached.generation,
      projects: update(cached.projects),
    })
  }

  /**
   * Normalize a path typed against this machine:
   * - `~` / `~/…` / `~\…` → user profile home (macOS/Linux/Windows)
   * - relative (`./…`, `../…`) → absolute against the Electron main process cwd
   * - absolute paths stay absolute
   */
  private expandLocalPath(path: string): string {
    const trimmed = path.trim()
    if (!trimmed) return trimmed
    if (trimmed === '~') return homedir()
    if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
      return pathResolve(pathJoin(homedir(), trimmed.slice(2)))
    }
    return pathResolve(trimmed)
  }

  /** Add a local folder to the recents store and project it as a ProjectSnapshot. */
  private registerLocalProject(path: string): ProjectSnapshot {
    addRecentFolder(path)
    const folder = getRecentFolders().find((f) => f.path === path)
    if (!folder) {
      throw Object.assign(new Error('failed to register local project'), { code: 'internal' })
    }
    return {
      projectId: folder.id,
      path: folder.path,
      name: folder.name,
      extraDirs: folder.extraDirs ?? [],
      lastActiveAt: Date.parse(folder.lastOpened) || undefined,
    }
  }

  /**
   * Register/open a project path on a host.
   * `createIfMissing` backs the dialog's "Create & Add" action; without it a
   * missing path is an error on both the local and the remote path.
   */
  /**
   * Unregister a project from a host's project list (does not delete disk files).
   * Local uses the desktop recents store; remote calls node `project.remove`.
   */
  async removeProject(
    connectionId: string,
    input: { projectId?: string; path?: string },
  ): Promise<ProjectSnapshot | { path: string; projectId?: string; name?: string }> {
    const path = input.path?.trim()
    const projectId = input.projectId?.trim()
    if (!path && !projectId) {
      throw Object.assign(new Error('projectId or path is required'), { code: 'invalid_argument' })
    }

    if (connectionId === 'local') {
      if (!path) {
        throw Object.assign(new Error('path is required for local remove'), {
          code: 'invalid_argument',
        })
      }
      const resolved = this.expandLocalPath(path)
      removeRecentFolder(resolved)
      return { path: resolved, projectId, name: basename(resolved) }
    }

    const removed = await this.requireRemoteGateway(connectionId).removeProject({
      projectId: projectId || undefined,
      path: path || undefined,
    })
    this.updateRemoteProjectCache(connectionId, (projects) =>
      projects.filter((project) => project.projectId !== removed.projectId),
    )
    return removed
  }

  /**
   * Apply an Edit Project submission — rename and/or set workspace folders.
   *
   * Product surfaces go through the Environment gateway rather than a second
   * `app:` channel, so the dialog has one code path for local and remote.
   */
  async updateProject(
    connectionId: string,
    input: ProjectExtraDirsPatch & { projectId?: string; path?: string; name?: string },
  ): Promise<ProjectSnapshot> {
    const path = input.path?.trim()
    const projectId = input.projectId?.trim()
    if (!path && !projectId) {
      throw Object.assign(new Error('projectId or path is required'), { code: 'invalid_argument' })
    }

    if (connectionId === 'local') {
      const updated = updateProject({
        projectId: projectId || undefined,
        path: path ? this.expandLocalPath(path) : undefined,
        name: input.name,
        extraDirs: input.extraDirs,
        addExtraDirs: input.addExtraDirs,
        removeExtraDirs: input.removeExtraDirs,
      })
      return {
        projectId: updated.id,
        path: updated.path,
        name: updated.name,
        extraDirs: updated.extraDirs ?? [],
        lastActiveAt: Date.parse(updated.lastOpened) || undefined,
      }
    }

    const updated = await this.requireRemoteGateway(connectionId).updateProject({
      projectId: projectId || undefined,
      path: path || undefined,
      name: input.name,
      extraDirs: input.extraDirs,
      addExtraDirs: input.addExtraDirs,
      removeExtraDirs: input.removeExtraDirs,
    })
    // Without this the sidebar keeps showing the stale name until the next
    // forced refresh — same reason removeProject/openProject patch the cache.
    this.updateRemoteProjectCache(connectionId, (projects) =>
      projects.map((project) => (project.projectId === updated.projectId ? updated : project)),
    )
    return updated
  }

  async openProject(
    connectionId: string,
    projectPath: string,
    opts?: { createIfMissing?: boolean },
  ): Promise<ProjectSnapshot> {
    const path = projectPath.trim()
    if (!path) {
      throw Object.assign(new Error('project path is required'), { code: 'invalid_argument' })
    }

    if (connectionId === 'local') {
      const resolved = this.expandLocalPath(path)
      if (!existsSync(resolved)) {
        if (!opts?.createIfMissing) {
          throw Object.assign(new Error(`path does not exist: ${resolved}`), { code: 'not_found' })
        }
        mkdirSync(resolved, { recursive: true })
      }
      return this.registerLocalProject(resolved)
    }

    // Deliberately no name: `ProjectRegistry.open` does `COALESCE(?, name)`, so
    // passing basename(path) on every re-open reverts a user's custom name —
    // the remote twin of the desktop clobber that `is_user_renamed` guards.
    // Inserts still fall back to basename(abs) registry-side.
    const project = await this.requireRemoteGateway(connectionId).openProject(
      path,
      undefined,
      opts?.createIfMissing,
    )
    this.updateRemoteProjectCache(connectionId, (projects) => [
      project,
      ...projects.filter((entry) => entry.projectId !== project.projectId),
    ])
    return project
  }

  /**
   * Clone a repository onto a host and register the result as a project.
   * The parent directory is created when missing ("Create & Clone").
   * `onProgress` fires for local clones only; the node RPC has no progress push.
   */
  async inspectCloneDestination(
    connectionId: string,
    input: { remoteUrl: string; parentPath: string; directoryName?: string },
  ): Promise<'available' | 'same-origin-registered' | 'same-origin-unregistered' | 'conflict'> {
    if (connectionId !== 'local') {
      return 'available'
    }
    const { inspectCloneDestination, originUrl, resolveCloneDestination } = await import('@superone/runtime/git/clone')
    const { normalizeGitRemoteUrl, repoIdentityRemote } = await import('@superone/shared/git-remote-url')
    const { realpathSync } = await import('node:fs')
    try {
      const expandedParent = this.expandLocalPath(input.parentPath)
      const destPath = resolveCloneDestination({
        ...input,
        parentPath: expandedParent,
      }).path
      const wantedRemote = normalizeGitRemoteUrl(input.remoteUrl)
      const projects = await this.listProjects(connectionId)
      const registered = projects.some((project) => {
        if (project.path === destPath) return true
        try {
          if (realpathSync(project.path) === realpathSync(destPath)) return true
        } catch {
          // a path that no longer resolves cannot match; fall through to the remote check
        }
        if (!wantedRemote) return false
        const identityRemote = normalizeGitRemoteUrl(repoIdentityRemote(project.repoIdentity))
        if (identityRemote && identityRemote === wantedRemote) return true
        const diskOrigin = normalizeGitRemoteUrl(originUrl(project.path))
        return diskOrigin !== null && diskOrigin === wantedRemote
      })
      if (registered) {
        return 'same-origin-registered'
      }
      const status = inspectCloneDestination({
        ...input,
        parentPath: expandedParent,
      })
      if (status === 'conflict') {
        return 'conflict'
      }
      return status === 'same-origin' ? 'same-origin-unregistered' : 'available'
    } catch {
      return 'available'
    }
  }

  async cloneRepository(
    connectionId: string,
    input: { remoteUrl: string; parentPath: string; directoryName?: string; shallow?: boolean; ifExists?: 'reuse-or-rename' | 'reuse' },
    onProgress?: (percent: number) => void,
  ): Promise<ClonedProject> {
    if (connectionId !== 'local') {
      const project = await this.requireRemoteGateway(connectionId).cloneRepository(input)
      this.updateRemoteProjectCache(connectionId, (projects) => [
        project,
        ...projects.filter((entry) => entry.projectId !== project.projectId),
      ])
      return project
    }

    await ensureShellPath()
    const { cloneRepository } = await import('@superone/runtime/git/clone')
    const cloned = await cloneRepository({
      ...input,
      parentPath: this.expandLocalPath(input.parentPath),
    }, onProgress)
    const project = this.registerLocalProject(cloned.path)
    return cloned.reused ? { ...project, reused: true } : project
  }

  /**
   * List directories under a path for the add-project browser.
   * Local expands `~` and resolves relative paths here; remote leaves the raw
   * string intact so the node expands `~` / `./` against **its** home and cwd
   * (desktop must not substitute the Mac user home).
   */
  async browsePath(
    connectionId: string,
    absolutePath: string,
  ): Promise<{ path: string; entries: Array<{ name: string; path: string; type: 'directory' }> }> {
    const path = connectionId === 'local' ? this.expandLocalPath(absolutePath) : absolutePath.trim()
    if (!path) {
      throw Object.assign(new Error('path is required'), { code: 'invalid_argument' })
    }

    if (connectionId === 'local') {
      const resolved = path
      if (!existsSync(resolved)) {
        throw Object.assign(new Error(`path not found: ${resolved}`), { code: 'not_found' })
      }
      if (!statSync(resolved).isDirectory()) {
        throw Object.assign(new Error('not a directory'), { code: 'invalid_argument' })
      }
      const entries = readdirSync(resolved, { withFileTypes: true })
        .filter((ent) => ent.isDirectory() && !ent.name.startsWith('.'))
        .map((ent) => ({
          name: ent.name,
          path: pathJoin(resolved, ent.name),
          type: 'directory' as const,
        }))
        .sort((a, b) => a.name.localeCompare(b.name))
      return { path: resolved, entries }
    }

    return this.requireRemoteGateway(connectionId).listHostDir(path)
  }

  /**
   * Flattened projection of every environment the user can see: the local
   * runtime plus each paired node with its live supervisor state.
   *
   * Live descriptor fields are present while a node is reachable. Platform,
   * chip, and installed memory are kept from that descriptor so they still
   * show after disconnect. Live CPU and free memory are not stored.
   */
  async listEnvironments(options?: { includeDescriptors?: boolean; cachedDescriptorsOnly?: boolean }): Promise<EnvironmentListItem[]> {
    const local = this.registry.getLocal()
    const localDescriptor = await local.getDescriptor()
    const items: EnvironmentListItem[] = [
      {
        connectionId: 'local',
        environmentId: localDescriptor.environmentId,
        ...(localDescriptor.environmentAliases ? { environmentAliases: localDescriptor.environmentAliases } : {}),
        label: this.localDisplayName || localDescriptor.label,
        kind: 'local',
        state: 'connected',
        platform: localDescriptor.platform,
        ...(localDescriptor.cliVersion ? { cliVersion: localDescriptor.cliVersion } : {}),
        ...(localDescriptor.machine ? { machine: localDescriptor.machine } : {}),
        nodeVersion: localDescriptor.nodeVersion,
        protocolVersion: localDescriptor.protocolVersion,
        capabilities: localDescriptor.capabilities,
        ...(localDescriptor.members ? { meshMembers: localDescriptor.members } : {}),
        endpointProfiles: [],
        installationProfile: 'local-electron',
      },
    ]

    for (const known of this.connections.listKnown()) {
      const gateway = this.connections.getGateway(known.environmentId)
      const snapshot = this.connections.getSupervisor(known.connectionId)
      const mesh = isMeshEnvironment(known.connectionId) ? this.connections.meshEnvironments.get(known.connectionId) : undefined
      // Capabilities come from the descriptor cached at connect. A list must
      // not dial environment.descriptor per call; an unreachable node stays
      // listed without those fields.
      const reachable = snapshot?.state === 'connected' || snapshot?.state === 'synchronizing'
      const descriptor = gateway && options?.includeDescriptors !== false && reachable
        ? options?.cachedDescriptorsOnly
          ? gateway.cachedDescriptor
          : await gateway.getDescriptor().catch(() => null)
        : null
      // A connection with no live entry was disconnected or never dialed; the
      // last snapshot is stale in that case, so report it as disconnected.
      const state = snapshot?.state ?? (this.lastStatus.has(known.connectionId) ? 'disconnected' : 'available')
      const platform = descriptor?.platform ?? known.platform
      const machine = descriptor?.machine ?? known.machine
      const platformChanged = !!descriptor?.platform && (
        known.platform?.os !== descriptor.platform.os || known.platform?.arch !== descriptor.platform.arch
      )
      const machineChanged = !!descriptor?.machine && (
        !known.machine
        || known.machine.os !== descriptor.machine.os
        || known.machine.cpuModel !== descriptor.machine.cpuModel
        || known.machine.cpuCores !== descriptor.machine.cpuCores
        || known.machine.memoryBytes !== descriptor.machine.memoryBytes
      )
      // A paired desktop records no profile at pairing; it reports itself by
      // serving its update method, and stays a desktop while offline.
      const desktopDiscovered = !known.installationProfile
        && servesMethod(descriptor?.capabilities, DESKTOP_APP_UPDATE_METHOD)
      if ((platformChanged || machineChanged || desktopDiscovered) && descriptor) {
        this.connections.updateKnown(known.connectionId, {
          ...(platformChanged ? { platform: descriptor.platform } : {}),
          ...(machineChanged ? { machine: descriptor.machine } : {}),
          ...(desktopDiscovered ? { installationProfile: 'local-electron' as const } : {}),
        })
      }

      items.push({
        connectionId: known.connectionId,
        environmentId: known.environmentId,
        ...(known.environmentAliases?.length ? { environmentAliases: known.environmentAliases } : {}),
        label: known.label,
        kind: 'remote',
        ...(mesh ? { meshOnly: true, manageable: mesh.manageable, ...(mesh.sharedBy ? { sharedBy: mesh.sharedBy } : {}) } : {}),
        state,
        ...(typeof known.desired === 'boolean' ? { desired: known.desired } : {}),
        blockReason: snapshot?.blockReason,
        lastError: snapshot?.lastError,
        nodePublicKeyFingerprint: known.nodePublicKeyFingerprint,
        platform,
        nodeVersion: descriptor?.nodeVersion,
        cliVersion: descriptor?.cliVersion,
        protocolVersion: descriptor?.protocolVersion,
        capabilities: descriptor?.capabilities,
        ...(descriptor?.members ? { meshMembers: descriptor.members } : {}),
        machine,
        endpointProfiles: known.endpointProfiles,
        preferredEndpointId: known.preferredEndpointId,
        activePath: this.connections.getActivePath(known.connectionId) ?? undefined,
        installationProfile: desktopDiscovered ? 'local-electron' : known.installationProfile,
        credentialInMemoryOnly: !isMeshEnvironment(known.connectionId) && !this.credentials.isSecureStorageAvailable(),
        nodeUpgrade: isMeshEnvironment(known.connectionId) ? undefined : this.nodeUpgradeFor(known, descriptor, snapshot),
        updatedAt: known.updatedAt,
      })
    }

    return orderEnvironmentItems(items, this.environmentOrder)
  }

  /** Store the order the user arranged. Every client lists environments in it. */
  reorder(connectionIds: readonly string[]): void {
    const known = new Set(['local', ...this.connections.listKnown().map((item) => item.connectionId)])
    const next = [...new Set(connectionIds)].filter((id) => known.has(id))
    if (next.length === this.environmentOrder.length && next.every((id, index) => id === this.environmentOrder[index])) return
    this.environmentOrder = next
    this.writeKnown(this.loadKnown())
  }

  /**
   * Open (or reopen) a connection to a paired environment.
   *
   * Tunnel/endpoint resolution for existing connections runs inside the
   * supervisor connect path so a temporary SSH failure still leaves a live
   * backoff owner. Concurrent callers share one in-flight promise per id.
   */
  async connect(connectionId: string): Promise<ExecutionEnvironmentDescriptor> {
    const known = this.connections.listKnown().find((k) => k.connectionId === connectionId)
    if (!known) throw new Error(`unknown connection ${connectionId}`)

    if (isMeshEnvironment(connectionId)) {
      await this.connections.meshEnvironments.connect(connectionId)
      const gateway = this.connections.getGateway(known.environmentId)
      if (!gateway || !this.connections.isConnected(connectionId)) {
        throw Object.assign(new Error(this.connections.getSupervisor(connectionId)?.lastError || 'Mesh environment unavailable'), { code: 'unavailable' })
      }
      return gateway.getDescriptor()
    }

    // Persist intent before any dial so even a failing first attempt stays desired.
    this.connections.updateKnown(connectionId, { desired: true })

    if (this.connections.isConnected(connectionId)) {
      const gateway = this.connections.getGateway(known.environmentId)
      if (gateway) return gateway.refreshDescriptor()
      const client = this.connections.getClient(connectionId)
      if (client) return client.getDescriptor()
    }

    const inflight = this.connectInFlight.get(connectionId)
    if (inflight) return inflight

    const work = this.doConnect(connectionId).finally(() => {
      if (this.connectInFlight.get(connectionId) === work) {
        this.connectInFlight.delete(connectionId)
      }
    })
    this.connectInFlight.set(connectionId, work)
    return work
  }

  private async doConnect(connectionId: string): Promise<ExecutionEnvironmentDescriptor> {
    // If a live supervisor already exists (e.g. backoff), prefer retryNow over
    // tearing it down — preserves generation and avoids double refresh races.
    if (this.connections.getClient(connectionId) && !this.connections.isConnected(connectionId)) {
      // An explicit Connect click is an unambiguous recovery intent, so it may
      // clear a user-recoverable block (see isUserRecoverableBlock). Auth and
      // identity blocks stay terminal and still surface below.
      const disposition = await this.connections.retryNow(connectionId, { unblock: true })
      if (this.connections.isConnected(connectionId)) {
        return this.finalizeConnected(connectionId)
      }
      // Live still owns the connection: do NOT fall through to connectExisting
      // (that disconnect()s and races an in-flight dial or backoff owner).
      if (this.connections.getClient(connectionId)) {
        const snap = this.connections.getSupervisor(connectionId)
        if (disposition === 'blocked' || snap?.state === 'blocked') {
          const reason = snap?.blockReason
          const code =
            reason === 'identity_conflict'
              ? 'identity_conflict'
              : reason === 'revoked'
                ? 'revoked'
                : reason === 'auth'
                  ? 'unauthorized'
                  : reason === 'protocol_incompatible'
                    ? 'protocol_incompatible'
                    : 'unavailable'
          throw Object.assign(new Error(snap?.lastError || 'connection blocked'), { code })
        }
        throw Object.assign(new Error(snap?.lastError || 'connection not ready'), {
          code: 'unavailable',
        })
      }
      // Client gone (disposed concurrently) — full supervised dial below.
    }

    // No pre-resolve here: connectExisting resolves tunnels under the supervisor
    // from the first attempt so SSH blips leave a backoff owner.
    const descriptor = await this.connections.connectExisting(connectionId)
    try {
      this.assertDesktopNotOlderThanNode(descriptor.cliVersion)
    } catch (err) {
      // Drop the socket so the UI does not show a half-connected remote.
      // Keep desired=true so auto-recovery continues after upgrade.
      this.stopHostActionConsumer(connectionId, 'disconnect')
      this.abortConnectionSessionDrains(connectionId, 'disconnect')
      this.connections.disconnect(connectionId)
      this.tunnels.close(connectionId)
      throw err
    }
    this.startHostActionConsumer(connectionId)
    return descriptor
  }

  /**
   * Post-connect host-side hooks shared by explicit connect and supervisor-only
   * recovery (wake/backoff). Idempotent for host-action consumer start.
   */
  private finalizeConnected(connectionId: string): Promise<ExecutionEnvironmentDescriptor> {
    this.startHostActionConsumer(connectionId)
    const known = this.connections.listKnown().find((item) => item.connectionId === connectionId)
    const gateway = known ? this.connections.getGateway(known.environmentId) : null
    const read = gateway?.getDescriptor() ?? this.connections.getClient(connectionId)?.getDescriptor()
    if (!read) {
      return Promise.reject(new Error(`no client for ${connectionId}`))
    }
    return read.then((descriptor) => {
      try {
        this.assertDesktopNotOlderThanNode(descriptor.cliVersion)
      } catch (err) {
        this.stopHostActionConsumer(connectionId, 'disconnect')
        this.abortConnectionSessionDrains(connectionId, 'disconnect')
        this.connections.disconnect(connectionId)
        this.tunnels.close(connectionId)
        throw err
      }
      return descriptor
    })
  }

  /**
   * Auto-connect every paired environment marked desired (or legacy omit).
   * Bounded concurrency avoids SSH fan-out storms at startup.
   */
  async startDesiredConnections(opts?: { concurrency?: number }): Promise<void> {
    const concurrency = Math.max(1, opts?.concurrency ?? 2)
    const ids = this.connections
      .listDesiredConnectionIds()
      .filter((id) => !this.connections.isConnected(id))
    await mapPool(ids, concurrency, async (connectionId) => {
      try {
        await this.connect(connectionId)
      } catch {
        /* If a LiveConnection was created, supervisor owns backoff; otherwise
         * desired remains true for the next resume/online wake. */
      }
    })
  }

  /**
   * Lifecycle wake for all desired connections: probe live sockets, reconnect
   * desired ones that are not live, and rebuild tunnels via connect() when needed.
   */
  async wakeDesiredConnections(
    reason: 'app-resume' | 'app-suspend' | 'network-online' | 'network-offline',
  ): Promise<void> {
    this.pendingWakeReason = reason
    if (this.wakeAllInFlight) return this.wakeAllInFlight
    this.wakeAllInFlight = this.drainWakeDesiredConnections().finally(() => {
      this.wakeAllInFlight = null
    })
    return this.wakeAllInFlight
  }

  private async drainWakeDesiredConnections(): Promise<void> {
    while (this.pendingWakeReason) {
      const reason = this.pendingWakeReason
      this.pendingWakeReason = null
      await this.doWakeDesiredConnections(reason)
    }
  }

  private async doWakeDesiredConnections(
    reason: 'app-resume' | 'app-suspend' | 'network-online' | 'network-offline',
  ): Promise<void> {
    if (reason !== 'network-offline' && reason !== 'app-suspend') this.lifecycleWakeAt = Date.now()
    await this.connections.wakeLiveConnections(reason)
    if (reason === 'network-offline' || reason === 'app-suspend') return

    // Supervisor-only recovery can reach connected without host.connect();
    // ensure Host Action consumer (and version policy) still attach.
    for (const connectionId of this.connections.listDesiredConnectionIds()) {
      if (!this.connections.isConnected(connectionId)) continue
      if (this.hostActionConsumers.has(connectionId)) continue
      try {
        await this.finalizeConnected(connectionId)
      } catch {
        /* version skew or race — leave supervisor owning retry */
      }
    }
    // Desired but not live (e.g. never started, or disposed). Shares connect()
    // single-flight with startup/manual Connect.
    const missing = this.connections
      .listDesiredConnectionIds()
      .filter((id) => !this.connections.isConnected(id) && !this.connections.getClient(id))
    await mapPool(missing, 2, async (connectionId) => {
      try {
        await this.connect(connectionId)
      } catch {
        /* best-effort */
      }
    })
  }

  /** Close the socket and any SSH tunnel; credentials are kept. Marks not desired. */
  disconnect(connectionId: string): void {
    this.stopHostActionConsumer(connectionId, 'disconnect')
    for (const key of [...this.remoteWindows.keys()]) if (key.startsWith(`${connectionId}:`)) this.remoteWindows.delete(key)
    this.abortConnectionSessionDrains(connectionId, 'disconnect')
    this.connections.disconnect(connectionId)
    this.tunnels.close(connectionId)
    // Persist user intent: stay down until explicit Connect.
    this.connections.updateKnown(connectionId, { desired: false })
    const previous = this.lastStatus.get(connectionId)
    const snapshot: SupervisorSnapshot = {
      environmentId: previous?.environmentId ?? '',
      connectionId,
      state: 'disconnected',
      attempt: 0,
      generation: (previous?.generation ?? 0) + 1,
    }
    this.publishStatus(snapshot)
  }

  async retryNow(connectionId: string) {
    return this.connections.retryNow(connectionId)
  }

  /**
   * Re-pair under the same connectionId after auth/revocation. Preserves
   * label/endpoints/projects; never auto-unblocks without a successful re-pair.
   */
  async repairPairing(input: RepairPairingInput): Promise<ExecutionEnvironmentDescriptor> {
    const known = this.connections.listKnown().find((k) => k.connectionId === input.connectionId)
    if (!known) throw new Error(`unknown connection ${input.connectionId}`)

    if (!input.baseUrl) {
      // A desktop node's fresh pairing code: the same route choice as a dial,
      // so a node reachable only through the relay re-pairs there.
      const profiles = input.endpointProfiles?.length ? input.endpointProfiles : known.endpointProfiles
      const target = {
        ...known,
        endpointProfiles: profiles,
        preferredEndpointId: input.endpointProfiles?.length ? profiles[0].endpointId : known.preferredEndpointId,
      }
      const descriptor = await this.overRoutes(target, (r) =>
        this.connections.repairPairing({
          connectionId: input.connectionId,
          baseUrl: r.dial ? (known.baseUrl ?? r.baseUrl) : r.baseUrl,
          route: r,
          pairingToken: input.pairingToken,
          channel: input.channel,
          endpointProfiles: input.endpointProfiles,
        }),
      )
      return this.finalizeRepairedPairing(input.connectionId, descriptor)
    }

    // Explicit baseUrl; for SSH endpoints rebuild the tunnel first.
    let baseUrl = input.baseUrl.replace(/\/$/, '')
    const preferred =
      known.endpointProfiles.find((p) => p.endpointId === known.preferredEndpointId) ??
      known.endpointProfiles[0]
    if (preferred && tunnelSpecFromEndpoint(preferred)) {
      const resolved = await this.openSshForward(known, preferred)
      if (resolved) baseUrl = resolved
    }
    const descriptor = await this.connections.repairPairing({
      connectionId: input.connectionId,
      baseUrl,
      pairingToken: input.pairingToken,
    })
    return this.finalizeRepairedPairing(input.connectionId, descriptor)
  }

  /**
   * Fully automated re-pair for SSH-reachable nodes: the desktop mints the
   * pairing token on the host itself instead of asking the user to paste one.
   *
   * Preserves connectionId (and therefore `remote:<connectionId>:<path>` project
   * keys), so recovering from an auth block no longer duplicates the host in the
   * UI the way re-adding it over SSH does.
   */
  async repairPairingOverSsh(
    connectionId: string,
    onProgress?: (progress: EnvironmentInstallProgress) => void,
  ): Promise<ExecutionEnvironmentDescriptor> {
    const inflight = this.repairOverSshInFlight.get(connectionId)
    if (inflight) return inflight

    const work = this.doRepairPairingOverSsh(connectionId, onProgress).finally(() => {
      if (this.repairOverSshInFlight.get(connectionId) === work) {
        this.repairOverSshInFlight.delete(connectionId)
      }
    })
    this.repairOverSshInFlight.set(connectionId, work)
    return work
  }

  private async doRepairPairingOverSsh(
    connectionId: string,
    onProgress?: (progress: EnvironmentInstallProgress) => void,
  ): Promise<ExecutionEnvironmentDescriptor> {
    const known = this.connections.listKnown().find((k) => k.connectionId === connectionId)
    if (!known) throw new Error(`unknown connection ${connectionId}`)

    const descriptor = await runSshPairingRepair(
      {
        connectionId,
        endpointProfiles: known.endpointProfiles,
        preferredEndpointId: known.preferredEndpointId,
      },
      {
        probeHost: (target) => this.probeHost(target),
        sshCapture,
        ensureTunnel: (spec) => this.tunnels.ensure(connectionId, spec),
        repairPairing: (input) => this.connections.repairPairing(input),
      },
      onProgress,
    )
    return this.finalizeRepairedPairing(connectionId, descriptor)
  }

  /** Shared tail of both repair paths: version gate, then resume host actions. */
  private finalizeRepairedPairing(
    connectionId: string,
    descriptor: ExecutionEnvironmentDescriptor,
  ): ExecutionEnvironmentDescriptor {
    try {
      this.assertDesktopNotOlderThanNode(descriptor.cliVersion)
    } catch (err) {
      this.stopHostActionConsumer(connectionId, 'disconnect')
      this.abortConnectionSessionDrains(connectionId, 'disconnect')
      this.connections.disconnect(connectionId)
      this.tunnels.close(connectionId)
      throw err
    }
    this.startHostActionConsumer(connectionId)
    return descriptor
  }

  /**
   * The name this computer shows for an environment, including itself.
   * A paired device's own list of controllers is left unchanged.
   */
  rename(connectionId: string, label: string): void {
    const name = label.trim()
    if (!name) throw new Error('A device name is required')
    if (name.length > 80) throw new Error('Device name is too long')
    if (connectionId === 'local') {
      if (this.localDisplayName === name) return
      this.localDisplayName = name
      this.writeKnown(this.loadKnown())
      return
    }
    const known = this.connections.listKnown().find((item) => item.connectionId === connectionId)
    if (!known) throw new Error(`unknown connection ${connectionId}`)
    if (known.label === name) return
    this.connections.updateKnown(connectionId, { label: name })
  }

  /**
   * Installed memory, free memory, and one CPU sample while the host is reachable,
   * with the GPU load when `gpu` asks for it. Free and CPU stay null when the host is offline or too old to answer `environment.status`.
   * The sample is this call only. Nothing keeps polling.
   */
  async memory(connectionId: string, options?: { gpu?: boolean }): Promise<EnvironmentUsageSample> {
    const sampleGpu = options?.gpu === true
    if (connectionId === 'local') {
      const [{ readLocalNodeContext }, { sampleCpuPercent, sampleGpuLoad }] = await Promise.all([
        import('./local-node-context'),
        import('@superone/runtime/machine'),
      ])
      const [{ machine, live }, cpuPercent, gpus] = await Promise.all([
        readLocalNodeContext(),
        sampleCpuPercent(),
        sampleGpu ? sampleGpuLoad() : undefined,
      ])
      return { totalBytes: machine.memoryBytes, freeBytes: live.freeMemoryBytes, cpuPercent, ...(gpus ? { gpus } : {}) }
    }
    const known = this.connections.listKnown().find((item) => item.connectionId === connectionId)
    const gateway = known ? this.getGateway(known.environmentId) : null
    if (!known || !gateway?.getLiveStatus || !this.connections.isConnected(known.connectionId)) {
      return { totalBytes: null, freeBytes: null, cpuPercent: null }
    }
    const [descriptor, live] = await Promise.all([
      gateway.getDescriptor().catch(() => null),
      gateway.getLiveStatus({ sampleCpu: true, ...(sampleGpu ? { sampleGpu } : {}) }).catch(() => null),
    ])
    const cpuPercent = typeof live?.cpuPercent === 'number' && Number.isFinite(live.cpuPercent)
      ? Math.min(100, Math.max(0, Math.round(live.cpuPercent)))
      : null
    return {
      totalBytes: descriptor?.machine?.memoryBytes ?? null,
      freeBytes: live?.freeMemoryBytes ?? null,
      cpuPercent,
      ...(live?.gpus ? { gpus: live.gpus } : {}),
    }
  }

  /** Disconnect and erase all client-local state for this environment. */
  forget(connectionId: string): void {
    const previous = this.lastStatus.get(connectionId)
    const known = this.connections.listKnown().find((item) => item.connectionId === connectionId)
    const gateway = known ? this.connections.getGateway(known.environmentId) : undefined
    // `connections.forget` drops the gateway before any status is published, and
    // a host with no live socket never emits on its own. Clear while it exists,
    // then tell listeners the row is gone.
    gateway?.clearDescriptor()
    gateway?.invalidateHostCatalog()
    invalidateRemoteGitReadsForConnection(connectionId)
    this.stopHostActionConsumer(connectionId, 'forget')
    this.abortConnectionSessionDrains(connectionId, 'forget')
    this.tunnels.close(connectionId)
    this.connections.forget(connectionId)
    this.remoteProjectCache.delete(connectionId)
    this.remoteProjectLoads.delete(connectionId)
    this.publishStatus({
      environmentId: previous?.environmentId ?? known?.environmentId ?? '',
      connectionId,
      state: 'disconnected',
      attempt: 0,
      generation: (previous?.generation ?? 0) + 1,
    })
    this.lastStatus.delete(connectionId)
  }

  /**
   * Install/discover a node over SSH, mint a one-time pairing token, and pair
   * through the resulting loopback forward.
   *
   * The pairing token is parsed in memory and never persisted — only the
   * endpoint profile needed to rebuild the tunnel is stored (design §12.1).
   */
  async addRemoteOverSsh(
    input: AddRemoteOverSshInput,
    onProgress?: (progress: EnvironmentInstallProgress) => void,
  ): Promise<{
    connectionId: string
    descriptor: ExecutionEnvironmentDescriptor
    persisted: boolean
    warnings: string[]
    installed?: InstallResult
  }> {
    const remotePort = input.remotePort ?? remoteNodePort()
    const extraSshArgs: string[] = []
    if (input.sshPort) extraSshArgs.push('-p', String(input.sshPort))
    if (input.identityFile) extraSshArgs.push('-i', input.identityFile)

    const sshTarget: SshTarget = { destination: input.destination, extraSshArgs }
    const warnings: string[] = []
    let remoteExec = input.remoteExec?.trim() || ''
    let remoteHome: string | undefined
    let nodeBinDir: string | undefined
    let installed: InstallResult | undefined
    // True when this add replaces an existing CLI. A fresh install has nothing
    // to stop; bootstrap starts the node when /health is down.
    let restartAfterInstall = false
    // Dev builds are never published: the dev channel packs this checkout and
    // installs it with the host's npm.
    const devChannel = remoteDataChannel() === 'dev'
    if (devChannel) {
      assertDevChannelTarget({ nodeHome: input.remoteNodeHome, port: remotePort, remoteExec: input.remoteExec })
    }

    // No explicit path: find or install one. SSH key auth is all the user
    // supplies — everything below is derived from the host itself.
    if (!remoteExec) {
      onProgress?.({ phase: 'probing' })
      const probe = await this.probeHost(sshTarget)
      remoteHome = probe.home || undefined
      nodeBinDir = probe.nodeBinDir || undefined
      const blocker = preflightBlocker(probe)
      if (blocker) throw Object.assign(new Error(blocker), { code: 'failed_precondition' })

      if (devChannel) {
        // Same version as an older dev deploy says nothing about its code: always redeploy.
        restartAfterInstall = Boolean(probe.superonePath)
        installed = await this.installDevBuild(sshTarget, probe, onProgress)
        remoteExec = installed.remoteExec
      }
      const decision = devChannel ? null : decideRemoteCliAction({
        desktopVersion: this.resolveRegistryVersion(input.packageVersion),
        remotePath: probe.superonePath,
        remoteVersion: probe.superoneVersion,
      })

      if (decision?.action === 'upgrade_desktop') {
        throw Object.assign(new Error(decision.message), { code: decision.code })
      }

      if (decision?.action === 'reuse') {
        remoteExec = probe.superonePath!
      } else if (decision?.action === 'install' || decision?.action === 'upgrade_node' || decision?.action === 'upgrade_node_unknown') {
        if (decision.action === 'upgrade_node') {
          restartAfterInstall = true
          warnings.push(
            `Remote SuperOne CLI ${decision.remoteVersion} is older than this desktop (${decision.targetVersion}); upgrading the node.`,
          )
        } else if (decision.action === 'upgrade_node_unknown') {
          restartAfterInstall = true
          warnings.push(
            `Remote SuperOne CLI version could not be read at ${decision.remotePath}; installing ${decision.targetVersion}.`,
          )
        }
        installed = await this.installFromRegistry({
          ...sshTarget,
          nodeBinDir: probe.nodeBinDir,
          version: decision.targetVersion,
          remoteHome: probe.home,
          previousVersion: probe.superoneVersion ?? undefined,
          onProgress: (step, detail) => onProgress?.({ phase: 'installing', step, detail }),
        })
        remoteExec = installed.remoteExec
      }

      if (!probe.hasSystemd) {
        warnings.push(
          'systemd is not available on this host; the node will not restart automatically after reboot.',
        )
      }
    }

    onProgress?.({ phase: 'starting' })
    if (restartAfterInstall) {
      // Bootstrap only starts a node when /health fails, so a process that is
      // still healthy would keep serving the build npm just replaced.
      await this.restartNode({
        ...sshTarget,
        remoteExec,
        remoteNodeHome: resolveRemoteNodeHome({
          remoteNodeHome: input.remoteNodeHome,
          remoteHome,
        }),
        remotePort,
        nodeBinDir,
      })
    }
    const boot = await this.bootstrap({
      destination: input.destination,
      remoteExec,
      remoteHome,
      remoteNodeHome: input.remoteNodeHome,
      remotePort,
      extraSshArgs,
      nodeBinDir,
      label: input.label,
    })
    warnings.push(...boot.warnings)
    onProgress?.({ phase: 'pairing' })

    const endpoint: EndpointProfile = {
      endpointId: 'ssh',
      kind: 'ssh-forward',
      label: `SSH: ${input.destination}`,
      target: input.destination,
      ssh: {
        remotePort,
        port: input.sshPort,
        identityFile: input.identityFile,
        // Persist the exact home/exec/PATH used at pair time so repair/upgrade
        // hit the same node store and can exec shebang launchers under a
        // non-login SSH shell (legacy profiles without these fields re-probe).
        // Empty nodeBinDir is intentional: "system Node is fine" vs omitted key.
        remoteNodeHome: boot.remoteNodeHome,
        remoteExec: boot.remoteExec,
        nodeBinDir: nodeBinDir?.trim() || '',
      },
      lastSuccessAt: Date.now(),
    }

    try {
      const paired = await this.connections.pairAndConnect({
        baseUrl: boot.localBaseUrl,
        pairingToken: boot.pairingToken,
        label: input.label || input.destination,
        endpointProfiles: [endpoint],
      })
      // Pairing can succeed against a node that is still newer than this desktop
      // (explicit remoteExec path, or version read only after descriptor).
      try {
        this.assertDesktopNotOlderThanNode(paired.descriptor.cliVersion)
      } catch (err) {
        this.connections.forget(paired.connectionId)
        boot.forward.stop()
        throw err
      }
      // Never claim systemd-user when bootstrap only used nohup / failed linger.
      const degraded = warnings.some(
        (w) =>
          /linger|nohup|systemd/i.test(w) &&
          !/installed|enabled/i.test(w),
      )
      this.connections.updateKnown(paired.connectionId, {
        preferredEndpointId: 'ssh',
        installationProfile: degraded ? 'nohup' : 'systemd-user',
      })
      // Hand the bootstrap tunnel to the manager so it is closed with the connection.
      this.tunnels.adopt(paired.connectionId, boot.forward, {
        destination: input.destination,
        remotePort,
        sshPort: input.sshPort,
        identityFile: input.identityFile,
      })
      return { ...paired, warnings, installed }
    } catch (err) {
      boot.forward.stop()
      throw err
    }
  }

  /** Pack this checkout and install it into the dev channel with the host's npm. */
  private async installDevBuild(
    sshTarget: SshTarget,
    probe: RemoteHostProbe,
    onProgress?: (progress: EnvironmentInstallProgress) => void,
  ): Promise<InstallResult> {
    onProgress?.({ phase: 'installing', step: 'build' })
    const pkg = await this.packDevCli()
    try {
      return await this.installFromPackage({
        ...sshTarget,
        nodeBinDir: probe.nodeBinDir,
        tarballPath: pkg.path,
        version: pkg.version,
        remoteHome: probe.home,
        previousVersion: probe.superoneVersion ?? undefined,
        onProgress: (step, detail) => onProgress?.({ phase: 'installing', step, detail }),
      })
    } finally {
      await pkg.release()
    }
  }

  /**
   * Pin registry installs to a concrete version (design §15.1). Prefer the
   * caller, then host override, then Electron app version, never bare `latest`.
   */
  private resolveRegistryVersion(explicit?: string): string {
    const pinned = explicit?.trim() || this.defaultCliVersion?.trim()
    if (pinned && pinned !== 'latest') return pinned
    try {
      const appVersion = app.getVersion()?.trim()
      if (appVersion && appVersion !== 'latest') return appVersion
    } catch {
      // Tests may construct EnvironmentHost without a full Electron app.
    }
    throw Object.assign(
      new Error(
        'registry install needs a pinned CLI version (packageVersion or app version)',
      ),
      { code: 'failed_precondition' },
    )
  }

  /**
   * Multi-client rule: never let an older desktop use a newer node CLI.
   * The node is a shared resource; only upgrading this desktop is safe.
   */
  private assertDesktopNotOlderThanNode(remoteCliVersion: string | null | undefined): void {
    let desktopVersion: string
    try {
      desktopVersion = this.resolveRegistryVersion()
    } catch {
      return
    }
    if (!shouldBlockDesktopForNewerNode(desktopVersion, remoteCliVersion)) return
    const message = desktopUpgradeRequiredMessage(desktopVersion, remoteCliVersion!.trim())
    throw Object.assign(new Error(message), { code: DESKTOP_UPGRADE_REQUIRED })
  }

  /**
   * Flag a node that trails this desktop. Never throws and never upgrades:
   * `connect` stays non-destructive; the sidebar acts on the flag.
   */
  private nodeUpgradeFor(
    known: KnownEnvironmentRecord,
    descriptor: Pick<ExecutionEnvironmentDescriptor, 'cliVersion' | 'capabilities'> | null | undefined,
    supervisor?: SupervisorSnapshot | null,
  ): NodeUpgradeAvailability | undefined {
    const remoteCliVersion = descriptor?.cliVersion
    let targetVersion: string
    try {
      targetVersion = this.resolveRegistryVersion()
    } catch {
      return undefined
    }
    // A node on an older protocol generation refuses the connection before it
    // reports a version; only an upgrade lets it connect again.
    const refusedAsOlder = supervisor?.blockReason === 'protocol_incompatible'
      && (refusingPeerProtocolMax(supervisor.lastError) ?? Infinity) < PROTOCOL_GENERATION.min
    if (!refusedAsOlder && !shouldOfferNodeUpgrade(targetVersion, remoteCliVersion)) return undefined
    return {
      remoteVersion: refusedAsOlder ? null : remoteCliVersion!.trim(),
      targetVersion,
      canUpgradeOverSsh: known.endpointProfiles.some(
        (p) => p.kind === 'ssh-forward' && !!p.target,
      ),
      ...(servesMethod(descriptor?.capabilities, DESKTOP_APP_UPDATE_METHOD) ? { canUpdateApp: true as const } : {}),
    }
  }

  /**
   * Have a paired desktop update itself to this desktop's version. It checks
   * its own feed for exactly that version, downloads, restarts and continues
   * its running sessions; the supervisor reconnects, and the update counts as
   * done once the desktop reports the version.
   */
  private async updatePeerDesktop(
    connectionId: string,
    onProgress?: (progress: EnvironmentInstallProgress) => void,
  ): Promise<{ version: string; warnings: string[] }> {
    const targetVersion = this.resolveRegistryVersion()
    const client = this.connections.getClient(connectionId)
    if (!client) throw Object.assign(new Error('The desktop is not connected'), { code: 'unavailable' })
    await client.rpc(DESKTOP_APP_UPDATE_METHOD, { targetVersion })
    onProgress?.({ phase: 'starting' })
    const deadline = Date.now() + PEER_DESKTOP_UPDATE_TIMEOUT_MS
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, PEER_DESKTOP_UPDATE_POLL_MS))
      const version = await this.connections.getClient(connectionId)?.getDescriptor()
        .then((descriptor) => descriptor.cliVersion?.trim(), () => undefined)
      if (version === targetVersion) return { version, warnings: [] }
    }
    throw Object.assign(
      new Error(`The desktop did not come back on ${targetVersion}; check its update status there`),
      { code: 'unavailable' },
    )
  }

  /**
   * Run one command on a node added over SSH, with the CLI path, node home and
   * PATH captured when it was paired.
   */
  async runOnSshNode(
    connectionId: string,
    command: (node: { remoteExec: string; remoteNodeHome: string; nodeBinDir: string }) => string,
    timeoutMs = 120_000,
  ): Promise<{ stdout: string; stderr: string; code: number | null }> {
    const known = this.connections.listKnown().find((k) => k.connectionId === connectionId)
    if (!known) throw new Error(`unknown connection ${connectionId}`)
    const profile = selectSshRepairProfile(known.endpointProfiles, known.preferredEndpointId)
    const spec = profile ? tunnelSpecFromEndpoint(profile) : null
    const remoteExec = profile?.ssh?.remoteExec?.trim()
    const remoteNodeHome = profile?.ssh?.remoteNodeHome?.trim()
    if (!spec || !remoteExec || !remoteNodeHome) {
      throw Object.assign(new Error('This node was not added over SSH'), { code: 'failed_precondition' })
    }
    return sshCapture({
      destination: spec.destination,
      extraArgs: sshArgsForSpec(spec),
      command: command({ remoteExec, remoteNodeHome, nodeBinDir: profile?.ssh?.nodeBinDir?.trim() ?? '' }),
      timeoutMs,
    })
  }

  /**
   * Install this desktop's CLI version on an already-paired node and restart it.
   *
   * The sidebar runs this for every node {@link nodeUpgradeFor} flags. Pairing
   * survives: npm only replaces the launcher, while identity and credentials
   * live in the node home. Turns running on the node are not waited for: the
   * restart script marks the stop as an upgrade and the new build continues them
   * (`apps/cli/src/session/restart-resume.ts`).
   */
  async upgradeRemoteNode(
    connectionId: string,
    onProgress?: (progress: EnvironmentInstallProgress) => void,
  ): Promise<{ version: string; warnings: string[] }> {
    const known = this.connections.listKnown().find((k) => k.connectionId === connectionId)
    if (!known) throw new Error(`unknown connection ${connectionId}`)

    const profile = selectSshRepairProfile(known.endpointProfiles, known.preferredEndpointId)
    const spec = profile ? tunnelSpecFromEndpoint(profile) : null
    if ((!profile || !spec)
      && servesMethod(this.gatewayForConnection(connectionId)?.cachedDescriptor?.capabilities, DESKTOP_APP_UPDATE_METHOD)) {
      return this.updatePeerDesktop(connectionId, onProgress)
    }
    if (!profile || !spec) {
      throw Object.assign(
        new Error(
          'This node was paired without an SSH endpoint, so the desktop cannot run ' +
            'the installer on it. Upgrade it on the host with ' +
            '`npm install -g @super-one/cli@alpha` and restart the node.',
        ),
        { code: 'failed_precondition' },
      )
    }

    // Dev nodes redeploy this checkout; the version check would only see equal versions.
    const devChannel = remoteDataChannel() === 'dev'
    const targetVersion = devChannel ? undefined : this.resolveRegistryVersion()
    const sshTarget: SshTarget = {
      destination: spec.destination,
      extraSshArgs: sshArgsForSpec(spec),
    }
    const storedNodeHome = profile.ssh?.remoteNodeHome?.trim()

    onProgress?.({ phase: 'probing' })
    const probe = await this.probeHost(sshTarget)
    const blocker = preflightBlocker(probe)
    if (blocker) throw Object.assign(new Error(blocker), { code: 'failed_precondition' })
    // Prefer the home captured at pair time; legacy profiles fall back to default.
    const remoteNodeHome = storedNodeHome || `${remoteSuperoneHome(probe.home)}/node`
    if (devChannel) assertDevChannelTarget({ nodeHome: remoteNodeHome, port: spec.remotePort })

    const warnings: string[] = []
    if (!probe.hasSystemd) {
      warnings.push(
        'systemd is not available on this host; the node will not restart automatically after reboot.',
      )
    }

    const installed = targetVersion === undefined
      ? await this.installDevBuild(sshTarget, probe, onProgress)
      : await this.installFromRegistry({
        ...sshTarget,
        nodeBinDir: probe.nodeBinDir,
        version: targetVersion,
        remoteHome: probe.home,
        previousVersion: probe.superoneVersion ?? undefined,
        onProgress: (step, detail) => onProgress?.({ phase: 'installing', step, detail }),
      })

    // Drop our socket before the node goes down, otherwise the supervisor burns
    // the restart window on reconnect attempts and lands in backoff. A failed
    // install leaves the running node and its connection untouched.
    this.disconnect(connectionId)
    onProgress?.({ phase: 'starting' })
    await this.restartNode({
      ...sshTarget,
      remoteExec: installed.remoteExec,
      remoteNodeHome,
      remotePort: spec.remotePort,
      nodeBinDir: probe.nodeBinDir,
    })

    await this.connect(connectionId)
    return { version: installed.version, warnings }
  }

  /**
   * Run a one-shot exchange (pairing, re-pairing) over the best route, moving
   * on when a route answers `/health` but fails the encrypted connection.
   */
  private async overRoutes<T>(target: NodeRouteTarget, run: (route: ResolvedNodeRoute) => Promise<T>): Promise<T> {
    let previous: ResolvedNodeRoute | undefined
    for (let attempt = 1; ; attempt++) {
      const route = await this.routes.resolve(target)
      if (!route) throw Object.assign(new Error('no route to the node'), { code: 'unavailable' })
      if (previous && previous.endpointId === route.endpointId && previous.baseUrl === route.baseUrl) {
        throw Object.assign(new Error('no other route to the node'), { code: 'unavailable' })
      }
      try {
        return await run(route)
      } catch (err) {
        if (isRouteIndependentFailure(err) || attempt >= 4 || /already used|expired|invalid pairing token/i.test((err as Error).message)) throw err
        this.routes.markFailed(target, route)
        previous = route
      }
    }
  }

  /** Rebuild (or reuse) the SSH tunnel of an ssh-forward profile; its local base URL. */
  private async openSshForward(known: KnownEnvironmentRecord, profile: EndpointProfile): Promise<string | undefined> {
    const spec = tunnelSpecFromEndpoint(profile)
    if (spec) {
      return this.tunnels.ensure(known.connectionId, spec, {
        // Process-alive alone is not enough: require HTTP health + identity.
        // Right after a resume or network wake, a reused tunnel can be an ssh
        // process still bound to the previous network; a short check rebuilds it
        // instead of waiting out the full deadline. Otherwise a reused tunnel on
        // a slow link may still be draining a large frame, and a short check
        // would kill a live forward; it and a fresh tunnel keep the full deadline.
        readiness: async (localBaseUrl, { reused }) => {
          const { assertNodeIdentity, WAKE_HEALTH_PROBE_TIMEOUT_MS } = await import('./node-connection-manager')
          const short = reused && Date.now() - this.lifecycleWakeAt < LIFECYCLE_WAKE_WINDOW_MS
          await assertNodeIdentity(
            localBaseUrl,
            {
              environmentId: known.environmentId,
              nodePublicKeyFingerprint: known.nodePublicKeyFingerprint,
            },
            short ? { timeoutMs: WAKE_HEALTH_PROBE_TIMEOUT_MS } : undefined,
          )
        },
      })
    }
    return known.baseUrl
  }

  private publishStatus(snapshot: SupervisorSnapshot): void {
    const previous = this.lastStatus.get(snapshot.connectionId)
    this.lastStatus.set(snapshot.connectionId, snapshot)
    // Drop reads taken before this socket. A repeated `connected` health tick
    // keeps them; connecting/synchronizing still holds the identity-checked descriptor.
    const dropRemoteGitReads = snapshot.state === 'connected'
      ? previous != null && previous.state !== 'connected'
      : snapshot.state !== 'connecting' && snapshot.state !== 'synchronizing'
    if (dropRemoteGitReads) invalidateRemoteGitReadsForConnection(snapshot.connectionId)
    if (previous?.state === 'connected' && snapshot.state !== 'connected') {
      if (!isMeshEnvironment(snapshot.connectionId)) this.dropMeshPeer(snapshot.connectionId)
    }
    if (isMeshEnvironment(snapshot.connectionId) && snapshot.state !== 'connected' && !this.connections.meshEnvironments.recovers(snapshot.connectionId)) {
      // Withdrawn, or on a borrowed link: nothing brings this connection back. One of its own recovers as a paired node's does.
      this.stopHostActionConsumer(snapshot.connectionId, 'disconnect')
      this.abortConnectionSessionDrains(snapshot.connectionId, 'disconnect')
    }
    // Structured diagnostics (no secrets) → electron-log file (main.log / dev.log).
    // Lazy import: a static import of ../logger pulls @electron-toolkit/utils and
    // breaks unit tests that only partial-mock `electron`. console.info alone never
    // lands on disk (log.initialize() is not called).
    try {
      const line = formatConnectionLog({
        type: 'connect_result',
        connectionId: snapshot.connectionId,
        state: snapshot.state,
        attempt: snapshot.attempt,
        generation: snapshot.generation,
        error: snapshot.lastError,
        blockReason: snapshot.blockReason,
      })
      void import('../logger')
        .then((m) => {
          const log = m.default as { info: (s: string) => void }
          log.info(line)
        })
        .catch(() => {
          console.info(line)
        })
    } catch {
      /* ignore log failures */
    }
    if (snapshot.state === 'connected') {
      // Record the set connect already loaded. A later catalog event compares
      // against it; this transition itself does not refresh suggestions.
      if (previous?.state !== 'connected') this.rememberAdvertisedHarnesses(snapshot.connectionId)
      // Supervisor-only recovery (backoff / wake) never goes through host.connect;
      // attach Host Action here so remote tools work without a manual Connect.
      this.startHostActionConsumer(snapshot.connectionId)
      // The host may have been upgraded while away: probe the window method again.
      this.transcriptWindowUnsupported.delete(snapshot.connectionId)
      // The stream may have stopped while the supervisor was offline. A new
      // connected generation gets one fresh feed; staying connected does not
      // clear that, so a later death can rebuild once for this generation.
      if (previous?.state !== 'connected') this.rebuiltFeedGeneration.delete(snapshot.connectionId)
      this.restoreSessionFeed(snapshot.connectionId)
      void this.loadRemoteProjects(snapshot.connectionId, snapshot.generation).catch(() => {})
      // Drain drafts queued while this node was unreachable. Upserts are
      // idempotent by draft id, so a partially-applied earlier flush is safe.
      void this.flushPendingDrafts(snapshot.connectionId).catch(() => {})
    } else {
      this.rebuiltFeedGeneration.delete(snapshot.connectionId)
      this.advertisedHarnessKeys.delete(snapshot.connectionId)
      this.remoteProjectCache.delete(snapshot.connectionId)
      this.remoteProjectLoads.delete(snapshot.connectionId)
      // Keep the descriptor through connecting/synchronizing: connect just
      // identity-checked it. Any other drop is a dead socket.
      if (snapshot.state !== 'connecting' && snapshot.state !== 'synchronizing') {
        const gateway = this.connections.getGateway(snapshot.environmentId)
        gateway?.clearDescriptor()
        gateway?.invalidateHostCatalog()
      }
    }
    for (const listener of this.statusListeners) listener(snapshot)
  }

  /**
   * Reconnect over the first route that answers (LAN, Tailscale, SSH, relay)
   * while preserving identity: the same route choice every supervised dial
   * makes, run now.
   */
  async connectWithFailover(connectionId: string): Promise<{
    baseUrl: string
    endpointId: string
    environmentId: string
  }> {
    const known = this.connections.listKnown().find((k) => k.connectionId === connectionId)
    if (!known) throw new Error(`unknown connection ${connectionId}`)
    const route = await this.routes.resolve(known)
    if (!route) {
      throw Object.assign(new Error('no healthy endpoint with matching identity'), { code: 'unavailable' })
    }
    await this.connections.connectExisting(connectionId, route.dial ? undefined : route.baseUrl)
    return { baseUrl: route.baseUrl, endpointId: route.endpointId, environmentId: known.environmentId }
  }

  dispose(): void {
    for (const id of [...this.hostActionConsumers.keys()]) {
      this.stopHostActionConsumer(id, 'dispose')
    }
    this.memberInvocations.stopAll('dispose')
    this.memberLinks.stop()
    this.transfers?.stopAll()
    for (const id of this.connections.listKnown().map((known) => known.connectionId)) {
      this.abortConnectionSessionDrains(id, 'dispose')
    }
    this.connections.disconnectAll()
    this.tunnels.closeAll()
    this.harnessCatalogListeners.clear()
    this.advertisedHarnessKeys.clear()
    this.statusListeners.clear()
    this.remoteProjectCache.clear()
    this.remoteProjectLoads.clear()
  }

  /**
   * Apply a new advertised harness set for a connected node.
   *
   * A controller that enabled the harness itself calls this with the full
   * advertised set it already has. A `harness_catalog_changed` event from the
   * node (CLI `harness enable` on that machine, or RPC enable, disable, or
   * probe) calls it with the payload. The set recorded at connect does not
   * notify. The same ids notify once.
   */
  noteAdvertisedHarnesses(connectionId: string, harnessIds: readonly AdvertisedHarnessId[]): void {
    const current = this.lastStatus.get(connectionId)
    if (current?.state !== 'connected') return
    const next = harnessAdvertisementKey(harnessIds)
    const previous = this.advertisedHarnessKeys.get(connectionId)
    this.advertisedHarnessKeys.set(connectionId, next)
    this.gatewayForConnection(connectionId)?.replaceAdvertisedHarnesses(harnessIds)
    if (!harnessAdvertisementChanged(previous, next)) return
    for (const listener of this.harnessCatalogListeners) listener(current)
  }

  /** Remember the descriptor connect already showed, without notifying. */
  private rememberAdvertisedHarnesses(connectionId: string): void {
    const ids = this.gatewayForConnection(connectionId)?.cachedDescriptor?.capabilities.harnessIds
    this.advertisedHarnessKeys.set(connectionId, harnessAdvertisementKey(ids))
  }

  servesScheduledSends(connectionId: string): boolean {
    return servesMethod(this.gatewayForConnection(connectionId)?.cachedDescriptor?.capabilities, 'session.scheduledSend.set')
  }

  /** Whether a node lets this desktop's browser reach its loopback ports (`loopbackTunnelV1`). */
  servesLoopbackTunnel(connectionId: string): boolean {
    return this.gatewayForConnection(connectionId)?.cachedDescriptor?.capabilities.loopbackTunnelV1 === true
  }

  /** Whether that tunnel also serves the HTTP/2 proxy (`loopbackH2ProxyV1`). */
  servesLoopbackH2Proxy(connectionId: string): boolean {
    const capabilities = this.gatewayForConnection(connectionId)?.cachedDescriptor?.capabilities
    return capabilities?.loopbackTunnelV1 === true && capabilities.loopbackH2ProxyV1 === true
  }

  /**
   * What a connected node's loopback tunnel offers, read from its descriptor
   * (fetched if connect has not cached it yet): `h2` with the HTTP/2 proxy,
   * `tunnel` without it, `none` without the tunnel, `null` while not connected.
   */
  async loopbackOffer(connectionId: string): Promise<'h2' | 'tunnel' | 'none' | null> {
    if (!this.connections.isConnected(connectionId)) return null
    const descriptor = await this.gatewayForConnection(connectionId)?.getDescriptor().catch(() => null)
    if (!descriptor) return null
    const { loopbackTunnelV1, loopbackH2ProxyV1 } = descriptor.capabilities
    return loopbackTunnelV1 !== true ? 'none' : loopbackH2ProxyV1 === true ? 'h2' : 'tunnel'
  }

  /**
   * A tunnel stream to a connected node's own loopback, for the built-in
   * browser: one port, or the node's HTTP/2 proxy. `null` while the node is
   * offline, and for a node that does not advertise the target: one that
   * predates it would drop the connection, or refuse the stream.
   */
  openLoopbackStream(connectionId: string, target: TunnelTarget, handlers: TunnelStreamHandlers): TunnelStream | null {
    const served = 'proxy' in target ? this.servesLoopbackH2Proxy(connectionId) : this.servesLoopbackTunnel(connectionId)
    if (!served || !this.connections.isConnected(connectionId)) return null
    const client = this.connections.getClient(connectionId)
    return client && 'openTunnelStream' in client ? client.openTunnelStream(target, handlers) : null
  }

  private gatewayForConnection(connectionId: string): RemoteEnvironmentGateway | null {
    const known = this.connections.listKnown().find((row) => row.connectionId === connectionId)
    if (!known) return null
    return this.connections.getGateway(known.environmentId)
  }

  /** The connected mesh environment on which this desktop answers that host's Host Actions, if there is one. */
  private answeringMeshEntry(environmentId: string | null) {
    const known = this.connections.listKnown().find((item) => item.environmentId === environmentId && isMeshEnvironment(item.connectionId))
    if (!known || !this.connections.isConnected(known.connectionId)) return undefined
    const { meshEnvironments } = this.connections
    return meshEnvironments.answersHostActions(known.connectionId) ? meshEnvironments.get(known.connectionId) : undefined
  }

  private startHostActionConsumer(connectionId: string): void {
    // A session here may have this desktop as its controller, and the host asks no controller to connect for a
    // call. Every action still needs what this desktop grants that host (`host-action-executor.ts`): a grant to
    // use its Agent does not let it act here.
    if (isMeshEnvironment(connectionId) && !this.connections.meshEnvironments.answersHostActions(connectionId)) return
    const client = this.connections.getClient(connectionId)
    if (!client) return
    const existing = this.hostActionConsumers.get(connectionId)
    // connectExisting publishes `connected` (starts the consumer) and doConnect
    // starts it again. A restart aborts in-flight claims and leaves the row
    // stuck in `claimed` until TTL — reconnect resume then hangs.
    if (existing?.isRunning && existing.isBoundTo(client)) return
    this.stopHostActionConsumer(connectionId, 'restart')
    const memberId = isMeshEnvironment(connectionId) ? memberInvocationId(this.environmentIdOf(connectionId) ?? '') : null
    const consumer = new RemoteHostActionConsumer({
      connectionId,
      client,
      // A call a session addressed to this desktop as a member runs as on any member connection: its files go
      // to this desktop's own directory of the session, whoever controls that session.
      executor: memberId
        ? (claimed, signal, id) => this.hostActionExecutor(claimed, signal, claimed.meshGrants ? memberId : id)
        : this.hostActionExecutor,
      concurrency: this.hostActionConcurrency,
      pollWaitMs: this.hostActionPollWaitMs,
    })
    this.hostActionConsumers.set(connectionId, consumer)
    consumer.start()
    this.transfers?.start(connectionId)
    if (memberId) {
      this.memberDeliveries.set(connectionId, memberId)
      this.transfers?.start(memberId)
    }
  }

  private stopHostActionConsumer(connectionId: string, reason: string): void {
    this.transfers?.stop(connectionId)
    const memberId = this.memberDeliveries.get(connectionId)
    if (memberId) {
      this.memberDeliveries.delete(connectionId)
      if (!this.memberInvocations.runs(memberId)) this.transfers?.stop(memberId)
    }
    const consumer = this.hostActionConsumers.get(connectionId)
    if (!consumer) return
    consumer.stop(reason)
    this.hostActionConsumers.delete(connectionId)
  }

  /** Turn on the deferred-upload workers (needs the desktop database). Idempotent. */
  enableArtifactTransfers(): ArtifactTransferService {
    if (this.transfers) return this.transfers
    this.transfers = new ArtifactTransferService({
      put: (connectionId, input) => this.artifactPut(connectionId, input),
      notifyCompleted: (connectionId, input) => this.artifactNotifyCompleted(connectionId, input),
      // Lazy logger for the same reason as publishStatus: a static ../logger import breaks partial electron mocks.
      log: {
        info: (...args) => void import('../logger').then((m) => m.default.info(...args)).catch(() => undefined),
        warn: (...args) => void import('../logger').then((m) => m.default.warn(...args)).catch(() => undefined),
      },
    })
    for (const connectionId of [...this.hostActionConsumers.keys(), ...this.memberDeliveries.values()]) this.transfers.start(connectionId)
    return this.transfers
  }

  /** The transfer-job service, or null when transfers are disabled (unit tests). */
  get artifactTransfers(): ArtifactTransferService | null {
    return this.transfers
  }

  private readLocalDisplayName(): string | null {
    if (!existsSync(this.knownPath)) return null
    try {
      const raw = JSON.parse(readFileSync(this.knownPath, 'utf8')) as { localLabel?: unknown }
      const label = typeof raw.localLabel === 'string' ? raw.localLabel.trim() : ''
      return label || null
    } catch {
      return null
    }
  }

  private readEnvironmentOrder(): string[] {
    if (!existsSync(this.knownPath)) return []
    try {
      const raw = JSON.parse(readFileSync(this.knownPath, 'utf8')) as { order?: unknown }
      return Array.isArray(raw.order) ? raw.order.filter((id): id is string => typeof id === 'string' && id.length > 0) : []
    } catch {
      return []
    }
  }

  private loadKnown(): KnownEnvironmentRecord[] {
    if (!existsSync(this.knownPath)) return []
    try {
      const raw = JSON.parse(readFileSync(this.knownPath, 'utf8')) as {
        environments?: KnownEnvironmentRecord[]
      }
      return raw.environments ?? []
    } catch {
      return []
    }
  }

  private saveKnown(env: KnownEnvironmentRecord): void {
    const all = this.loadKnown().filter((e) => e.connectionId !== env.connectionId)
    all.push(env)
    this.writeKnown(all)
  }

  private deleteKnown(connectionId: string): void {
    this.writeKnown(this.loadKnown().filter((e) => e.connectionId !== connectionId))
  }

  private writeKnown(all: KnownEnvironmentRecord[]): void {
    const body: { version: 1; environments: KnownEnvironmentRecord[]; localLabel?: string; order?: string[] } = {
      version: 1,
      environments: all,
    }
    if (this.localDisplayName) body.localLabel = this.localDisplayName
    if (this.environmentOrder.length) body.order = this.environmentOrder
    writeFileSync(this.knownPath, JSON.stringify(body, null, 2), 'utf8')
  }
}

/** Arranged ids first, in that order; the rest keep their listed order after them. */
export function orderEnvironmentItems<T extends { connectionId: string }>(items: T[], order: readonly string[]): T[] {
  if (order.length === 0) return items
  const rank = new Map(order.map((id, index) => [id, index]))
  return items
    .map((item, index) => ({ item, index, rank: rank.get(item.connectionId) ?? order.length }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map((entry) => entry.item)
}

let notifyLegacyScheduleCancelled: ((sessionId: string) => void) | undefined
export function setLegacyScheduleCancellation(handler: (sessionId: string) => void): void { notifyLegacyScheduleCancelled = handler }

let singleton: EnvironmentHost | null = null

/** Lazy singleton used by IPC handlers in main. */
export function getEnvironmentHost(): EnvironmentHost {
  // Ensure remote Skills/MCP channels exist even if main/index never lists them.
  // Dynamic import keeps host constructable in tests that never load resource-ipc.
  void import('./environment-resource-ipc')
    .then((m) => m.ensureEnvironmentResourceIpcRegistered())
    .catch(() => {
      // Non-Electron unit tests without ipcMain.
    })
  if (!singleton) {
    singleton = new EnvironmentHost(undefined, {
      legacyScheduledSends: {
        get: (connectionId, sessionId) => parseRemoteProjectKey(getScheduledSendRemoteTarget(sessionId)?.projectKey ?? '')?.connectionId === connectionId ? getScheduledSend(sessionId) : null,
        clear: sessionId => {
          if (!notifyLegacyScheduleCancelled) throw new Error('Schedule cancellation is not initialized')
          notifyLegacyScheduleCancelled(sessionId)
        },
      },
    })
    singleton.enableArtifactTransfers()
  }
  return singleton
}

export function resetEnvironmentHostForTests(): void {
  singleton?.dispose()
  singleton = null
}

/** Helper for product code: resolve gateway for a project ref. */
export function gatewayForProject(ref: ProjectRef): EnvironmentGateway {
  const host = getEnvironmentHost()
  const gw = host.getGateway(ref.environmentId)
  if (!gw) throw new Error(`unknown environment ${ref.environmentId}`)
  return gw
}

/** Run async work over items with a fixed concurrency limit. */
async function mapPool<T>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  if (items.length === 0) return
  let next = 0
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (next < items.length) {
      const i = next
      next += 1
      await worker(items[i]!)
    }
  })
  await Promise.all(runners)
}

/** `/health` identity probe for route selection; a short timeout so a dead LAN falls through quickly. */
async function probeNodeIdentity(baseUrl: string, target: NodeRouteTarget): Promise<boolean> {
  const result = await probeEndpointHealth(
    { endpointId: 'probe', kind: 'direct-wss', label: baseUrl, target: baseUrl },
    { timeoutMs: 2_500 },
  )
  return (
    result.ok &&
    result.environmentId === target.environmentId &&
    (!target.nodePublicKeyFingerprint || result.nodePublicKeyFingerprint === target.nodePublicKeyFingerprint)
  )
}
