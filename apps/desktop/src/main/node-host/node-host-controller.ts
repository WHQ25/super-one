import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { hostname, networkInterfaces } from 'node:os'
import { app } from 'electron'
import type { AppSettings, NodeHostController, NodeHostStatus } from '@superone/shared/agent-types'
import { encodeNodePairingCode } from '@superone/shared/environment/node-pairing-code'
import type { HostActionTerminalResult } from '@superone/shared/environment'
import { assertSessionHarnessRuntimeReady } from '@superone/runtime/harness'
import { watchDeviceMeshOffers } from '@superone/runtime/mesh/grant-watch'
import { watchDeviceMeshPresence } from '@superone/runtime/mesh/peer-links'
import { settlePersonalMeshWorker } from '@superone/runtime/mesh/store'
import { nodeHostStaysUp } from '@superone/runtime/mesh/listener'
import { getMachineInfo } from '@superone/runtime/machine'
import { openNodeDatabase } from '@superone/runtime/db'
import { runningChildSettleError } from '@superone/runtime/session'
import { compactEnvironmentEvents, readNodeEventStats, scheduleEventLogCompact, type EventLogCompactResult, type NodeEventStats } from '@superone/runtime/session/event-log-compact'
import { isPrivateNetworkAddress, networkAddressScope } from '@superone/shared/private-network-address'
import log from '../logger'
import { LanAdvertiser } from '../lan/lan-advertiser'
import { NODE_LAN_SERVICE_TYPE } from '../lan/lan-service-type'
import { variantId } from '../variant'
import { addRecentFolder, getRecentFolders } from '../recent-folders'
import { localDraftStore } from '../db/db-drafts'
import { createSession as createSessionRow, loadSessionMessage, loadSessionMessagesPaginated, renameSession, setSessionTags, pinSession, hideSession, settleSession, settleSpawnChildren, deleteSession } from '../db/db-sessions'
import { asChildTurnView, remoteSpawnChildRunning, runningSpawnChildIds } from '../session/settle-guard'
import { getDesktopSessionRow, listDesktopSessionIds, listDesktopSessionRows, listDesktopSidebarPage, setSessionRemoteController } from '../db/db-remote-controlled-sessions'
import { disableDesktopHarness, enableDesktopHarness, getHarnessManager, probeDesktopHarness } from '../harness/service'
import { ensureShellPath } from '../shell-path'
import { readAppSettings } from '../app-settings-service'
import { clientSessionProviderStore } from '../session/session-provider-repo'
import { desktopAgentSettings } from './desktop-agent-settings'
import { createDesktopAutomationsPort } from './desktop-automations-port'
import { desktopHarnessResolver } from '../harness/host'
import { listSessionAgentProfiles } from '../session/agent-profiles'
import { createDesktopProjectsPort } from './desktop-projects-port'
import type { NodeHostSessionManager } from './desktop-session-host'
import { DesktopNodeHost } from './node-host-server'
import { DesktopDomain, DESKTOP_EVENT_RETENTION_MS, type DesktopDomainDeps } from './desktop-domain'
import { installDesktopMeshHooks } from './desktop-roster-keystore'
import { getEnvironmentHost } from '../environment/environment-host'
import { InProcessRpcClient } from '../environment/in-process-rpc-client'
import { defaultDesktopNodePort, desktopNodeHostPaths } from './paths'
import { superoneHome } from '../superone-home'
import { desktopRestorePorts } from '../session/session-restore-ports'
import { getMcpAppResourceStore } from '../mcp-apps/resource-store'

type NodeHostSettings = Pick<AppSettings, 'remoteNodeAccessEnabled' | 'remoteNodeAccessPort'>
/** What main gives the domain for its phones: its PTYs and its desktop methods. */
type PhonePorts = Pick<DesktopDomainDeps, 'terminals' | 'phoneMethods' | 'catalog' | 'resources' | 'codex' | 'projectEdits' | 'bindLocalControl' | 'beforeDraftOpen' | 'topicNotices' | 'rpcRouter' | 'memberCarrier' | 'scheduledSends' | 'providers' | 'phoneLabel'>

let host: DesktopNodeHost | null = null
/** This desktop's environment backend, open from the first settings pass until quit. */
let domain: DesktopDomain | null = null

/** The open desktop domain, or null until the first settings pass. */
export function currentDesktopDomain(): DesktopDomain | null {
  return domain
}
let hostPort: number | null = null
let hostRelayUrl: string | null = null
let advertiser: LanAdvertiser | null = null
let lastError: string | null = null
/** Start/stop run one at a time; a settings change waits for the previous one. */
let transition: Promise<unknown> = Promise.resolve()
/** Persists `remoteNodeAccessEnabled` and applies it; set by main at startup. */
let setHostEnabled: ((enabled: boolean) => Promise<void>) | null = null
/** Whether a controller QR is open here, which keeps the host up. */
let holdOpen: () => boolean = () => false
/** A mesh member that offers a capability keeps the listener up with no controller. */
let offersCapability: () => boolean = () => false
const changeListeners = new Set<() => void>()
let reconcileTimer: ReturnType<typeof setTimeout> | null = null
/** Allow Control (the phone link's switch) also gates every paired controller here. */
let accessAllowed = true

export function nodeHostStatus(): NodeHostStatus {
  return {
    running: host !== null,
    url: host?.url ?? null,
    environmentId: host?.identity.environmentId ?? null,
    error: lastError,
  }
}

/** This machine's first Tailscale IPv4 address, if it is on a tailnet. */
function tailscaleAddress(): string | undefined {
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family === 'IPv4' && networkAddressScope(entry.address) === 'tailscale') return entry.address
    }
  }
  return undefined
}

/**
 * Start, restart or stop the node surface to match the settings. Off by
 * default and running only while the app runs, like the phone link: it
 * listens on every interface but accepts only private-network peers (LAN,
 * tailnet), advertises itself over mDNS for paired desktops on the same
 * network, and keeps a relay connection for those elsewhere. Everything
 * beyond `/health` runs inside the pairing-secret encrypted channel.
 */
export function applyNodeHostSettings(
  settings: NodeHostSettings,
  sessions: NodeHostSessionManager,
  options: {
    relayUrl?: string
    phonePorts?: PhonePorts
    onPhoneFrame?: (
      frame: Record<string, unknown>,
      send: (payload: unknown) => boolean,
      bufferedAmount: () => number,
    ) => void
    onPhoneDisconnected?: (deviceId?: string) => void
  } = {},
): Promise<NodeHostStatus> {
  const next = transition.then(async () => {
    // The domain serves this desktop's phones too, so it opens whether or not controllers may connect.
    try {
      openDesktopDomain(sessions, options.phonePorts)
    } catch (err) {
      log.warn('[node-host] domain failed to open: %s', err instanceof Error ? err.message : String(err))
    }
    const port = settings.remoteNodeAccessPort ?? defaultDesktopNodePort(variantId())
    const relayUrl = options.relayUrl || null
    if (!settings.remoteNodeAccessEnabled) {
      await stopHost()
      lastError = null
      return nodeHostStatus()
    }
    if (host && hostPort === port && hostRelayUrl === relayUrl) {
      host.syncMeshRelay()
      return nodeHostStatus()
    }
    await stopHost()
    try {
      void getMachineInfo()
      host = await DesktopNodeHost.start(
        openDesktopDomain(sessions, options.phonePorts),
        {
          bindPort: port,
          bindHost: '0.0.0.0',
          advertisedHost: hostname(),
          tailscaleHost: tailscaleAddress(),
          allowRemoteAddress: isPrivateNetworkAddress,
          ...(relayUrl ? { relayUrl } : {}),
          ...(options.onPhoneFrame ? { onPhoneFrame: options.onPhoneFrame } : {}),
          ...(options.onPhoneDisconnected ? { onPhoneDisconnected: options.onPhoneDisconnected } : {}),
          onControllersChanged: notifyChanged,
          log: { info: (m) => log.info(m), warn: (m) => log.warn(m) },
        },
      )
      hostPort = port
      hostRelayUrl = relayUrl
      lastError = null
      log.info('[node-host] serving %s', host.url)
      await advertise(host)
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err)
      log.warn('[node-host] start failed: %s', lastError)
    }
    return nodeHostStatus()
  })
  void next.then(notifyChanged)
  transition = next.catch(() => {})
  return next
}

/** This desktop's environment backend, opened once; every connection is served from it. */
export function openDesktopDomain(sessions: NodeHostSessionManager, phonePorts: PhonePorts = {}): DesktopDomain {
  if (domain) return domain
  installDesktopMeshHooks()
  domain = DesktopDomain.open({
    ...phonePorts,
    drafts: localDraftStore(),
    userDataDir: app.getPath('userData'),
    miniAppsHome: superoneHome(),
    appVersion: app.getVersion(),
    sessions,
    sideChats: {
      start: async (parentSessionId, assertControl) => (await import('../session/side-chat')).startSideChat(sessions, { parentSessionId }, assertControl),
      close: async (sessionId) => (await import('../session/side-chat')).closeSideChat(sessions, sessionId),
    },
    sessionEdits: {
      create: ({ sessionId, projectPath, title, cwd, providerId }) => {
        const isWorktree = cwd !== projectPath
        createSessionRow(projectPath, sessionId, title, isWorktree, undefined, isWorktree ? cwd : undefined, providerId)
      },
      setController: setSessionRemoteController,
      rename: renameSession,
      tags: (id, tags) => { setSessionTags(id, tags) },
      flags: async (id, flags) => {
        // Refuse before any write. Spawn children follow a settled parent, so
        // an open child turn keeps the parent active.
        if (flags.isSettled === true) {
          const running = await runningSpawnChildIds(
            id,
            (childId) => asChildTurnView(sessions.getSession(childId)),
            remoteSpawnChildRunning,
          )
          if (running.length > 0) throw runningChildSettleError(id, running)
        }
        if (flags.isPinned !== undefined) pinSession(id, flags.isPinned)
        if (flags.isHidden !== undefined) hideSession(id, flags.isHidden)
        if (flags.isSettled === false) {
          const { forgetPredecessorSettle } = await import('../session/session-continuation')
          forgetPredecessorSettle(id)
        }
        if (flags.isSettled !== undefined) settleSession(id, flags.isSettled)
        // Settled is finished: stop the turn and drop the harness process.
        // Hidden stays live and only stops background work that would run unseen.
        if (flags.isSettled === true) {
          void sessions.releaseSettledSession?.(id)
          for (const childId of settleSpawnChildren(id)) {
            void sessions.releaseSettledSession?.(childId)
          }
        } else if (flags.isHidden) void sessions.getSession(id)?.stopBackgroundTasks()
      },
      remove: deleteSession,
      close: (id) => sessions.disposeSession(id),
      fork: async (input, assertControl) => (await import('../session/session-fork')).forkSession(input, assertControl),
    },
    rows: {
      get: getDesktopSessionRow, list: listDesktopSessionRows, listIds: listDesktopSessionIds,
      listSidebarPage: listDesktopSidebarPage,
      loadMessages: loadSessionMessagesPaginated, loadMessage: loadSessionMessage,
    },
    mcpAppResources: getMcpAppResourceStore,
    continuations: async () => (await import('../session/session-continuation')).desktopContinuations,
    restore: desktopRestorePorts,
    projects: createDesktopProjectsPort({ list: getRecentFolders, add: addRecentFolder }),
    harnesses: getHarnessManager(),
    listAgentProfiles: listSessionAgentProfiles,
    hooks: {
      probeHarnessReadiness: (_harnesses, id) => probeDesktopHarness(id),
      assertSessionHarnessRuntimeReady: (id, harnesses) =>
        assertSessionHarnessRuntimeReady(id, harnesses, desktopHarnessResolver),
      // As Settings → Harnesses: install progress reaches the window either way.
      enableHarness: async (_harnesses, input) => {
        await ensureShellPath()
        return enableDesktopHarness(input)
      },
      disableHarness: (_harnesses, id) => disableDesktopHarness(id),
      pathReady: ensureShellPath,
    },
    agentSettings: () => desktopAgentSettings(readAppSettings()),
    config: { sessionProviders: clientSessionProviderStore(), automations: createDesktopAutomationsPort() },
    onMiniAppToolInterceptSubmit: (_sessionId, callId, userInput) => {
      void import('../mcp/superone-mcp-server').then((m) => m.submitToolIntercept(callId, userInput))
    },
    onMiniAppToolInterceptCancel: (_sessionId, callId, reason) => {
      void import('../mcp/superone-mcp-server').then((m) => m.cancelToolIntercept(callId, reason))
    },
  })
  domain.setAccessAllowed(accessAllowed)
  settlePersonalMeshWorker(domain.nodeHome, accessAllowed)
  domain.onClose(watchDeviceMeshOffers(domain.nodeHome, notifyChanged))
  domain.onClose(watchDeviceMeshPresence(domain.nodeHome, notifyChanged))
  getEnvironmentHost().registry.getLocal().bindProtocol(new InProcessRpcClient(domain))
  const activeDomain = domain
  void import('../miniapp/desktop-miniapp-runtime').then((m) => m.setDesktopMiniAppRuntime(activeDomain.miniApps))
  scheduleNodeEventCompact(domain)
  return domain
}

let stopCompact: (() => void) | null = null

function clearCompactTimers(): void {
  stopCompact?.()
  stopCompact = null
}

export function scheduleNodeEventCompact(target: DesktopDomain): void {
  clearCompactTimers()
  stopCompact = scheduleEventLogCompact({
    filePath: join(target.nodeHome, 'node.db'),
    stats: () => target.eventLogStats(),
    compact: () => target.compactEventLog({ vacuum: false }),
    onCompacted: (result) => log.info('[node-host] compacted event log removed=%d freed=%d floor=%s', result.removedRows, result.freedBytes, result.floor),
    onError: (err) => log.warn('[node-host] event log compact failed: %s', err instanceof Error ? err.message : String(err)),
  })
}

export function readDesktopNodeEventStats(): NodeEventStats | null {
  if (domain) return domain.eventLogStats()
  const dbPath = desktopNodeHostPaths(app.getPath('userData')).db
  if (!existsSync(dbPath)) return null
  const db = openNodeDatabase(dbPath)
  try {
    return readNodeEventStats(db)
  } finally {
    db.close()
  }
}

export function compactDesktopNodeEventLog(vacuum: boolean): EventLogCompactResult {
  if (domain) return domain.compactEventLog({ vacuum })
  const dbPath = desktopNodeHostPaths(app.getPath('userData')).db
  const externalSessionIds = listDesktopSessionIds()
  const db = openNodeDatabase(dbPath)
  try {
    return compactEnvironmentEvents(db, {
      vacuum,
      filePath: dbPath,
      externalSessionIds,
      retainWindowMs: DESKTOP_EVENT_RETENTION_MS,
    })
  } finally {
    db.close()
  }
}

/**
 * Publish the node over mDNS so a paired desktop on this network finds it.
 * TXT `env` is the environment id the pairing recorded; nothing secret.
 */
async function advertise(running: DesktopNodeHost): Promise<void> {
  const next = new LanAdvertiser()
  try {
    await next.publish({
      name: `superone-node-${running.identity.environmentId.replace(/[^A-Za-z0-9]/g, '').slice(0, 12)}`,
      port: running.port,
      serviceType: NODE_LAN_SERVICE_TYPE,
      txt: { env: running.identity.environmentId, variant: variantId() },
    })
    advertiser = next
  } catch (err) {
    log.warn('[node-host] mDNS advertisement failed: %s', err instanceof Error ? err.message : String(err))
  }
}

async function stopHost(): Promise<void> {
  const published = advertiser
  advertiser = null
  await published?.unpublish().catch(() => {})
  const running = host
  host = null
  hostPort = null
  hostRelayUrl = null
  if (!running) return
  try {
    await running.stop()
    log.info('[node-host] stopped')
  } catch (err) {
    log.warn('[node-host] stop failed: %s', err instanceof Error ? err.message : String(err))
  }
}

/** Stop serving (app quit). */
export function stopNodeHost(): Promise<void> {
  const next = transition.then(async () => {
    clearCompactTimers()
    await stopHost()
    domain?.close()
    domain = null
  })
  transition = next.catch(() => {})
  return next
}

/**
 * The host runs while this computer has a controller, a controller QR is
 * open, or a code it minted can still be redeemed; nobody switches it by hand.
 * Main passes how to persist and apply that (`remoteNodeAccessEnabled`).
 */
export function configureNodeHostLifecycle(opts: {
  setEnabled: (enabled: boolean) => Promise<void>
  pairingOpen: () => boolean
  /** True while this desktop or node member offers a mesh capability. */
  offersCapability?: () => boolean
}): void {
  setHostEnabled = opts.setEnabled
  holdOpen = opts.pairingOpen
  offersCapability = opts.offersCapability ?? (() => false)
}

/** Follow Allow Control (`DesktopDomain.setAccessAllowed`). */
export function setNodeHostAccessAllowed(allowed: boolean): void {
  if (accessAllowed === allowed) return
  accessAllowed = allowed
  domain?.setAccessAllowed(allowed)
  notifyChanged()
}

export function onNodeHostChanged(listener: () => void): () => void {
  changeListeners.add(listener)
  return () => changeListeners.delete(listener)
}

function notifyChanged(): void {
  for (const listener of changeListeners) listener()
}

/** Start the host if it is off; fails with the start error. */
export async function ensureNodeHost(): Promise<void> {
  if (!setHostEnabled) throw new Error('node host lifecycle is not configured')
  await setHostEnabled(true)
  if (!host) {
    throw Object.assign(new Error(lastError ?? 'remote node access could not start'), { code: 'failed_precondition' })
  }
}

/** The same to pair a controller, which Allow Control would keep out while it is off. */
export async function ensureNodeHostForPairing(): Promise<void> {
  if (!accessAllowed) throw Object.assign(new Error('Allow Control is off'), { code: 'failed_precondition' })
  await ensureNodeHost()
}

/** Stop the host once nothing needs it. */
export async function reconcileNodeHost(): Promise<void> {
  await transition
  if (!host || !setHostEnabled) return
  host.syncMeshRelay()
  if (nodeHostStaysUp({
    holdOpen: holdOpen(),
    controllerCount: host.controllers().length,
    livePairingToken: host.hasLivePairingToken(),
    inMeshOffering: offersCapability(),
  })) return
  log.info('[node-host] no controllers left; stopping')
  await setHostEnabled(false)
}

/**
 * A single-use node pairing code (`superone-node:…`) for one controller. It
 * carries the channel secret, so it goes only to the phone that carries it.
 */
export async function mintNodePairingCode(): Promise<string> {
  await ensureNodeHostForPairing()
  const token = host!.mintPairingToken()
  // Check again once the code can no longer be redeemed.
  if (reconcileTimer) clearTimeout(reconcileTimer)
  reconcileTimer = setTimeout(() => {
    reconcileTimer = null
    void reconcileNodeHost()
  }, Math.max(0, token.expiresAt - Date.now()) + 1_000)
  reconcileTimer.unref?.()
  return encodeNodePairingCode(token)
}

export function listNodeHostControllers(): NodeHostController[] {
  return host?.controllers() ?? []
}

export function setNodeHostControllerEnabled(id: string, enabled: boolean): void {
  host?.setControllerEnabled(id, enabled)
}

export async function removeNodeHostController(id: string): Promise<void> {
  host?.removeController(id)
  await reconcileNodeHost()
}

/** This desktop's user takes a session another desktop started here back from it. */
export function releaseNodeHostSession(sessionId: string): void {
  if (!domain) {
    throw Object.assign(new Error('Remote node access is off'), { code: 'failed_precondition' })
  }
  domain.sessions.releaseControl(sessionId)
}

/**
 * Ask the controller of a session served here to run one of its tools (a
 * collaboration child's mailbox tools, whose parent runs on the controller).
 */
export function requestControllerHostAction(
  input: Parameters<DesktopNodeHost['sessions']['requestHostAction']>[0],
): Promise<HostActionTerminalResult> {
  if (!host) {
    return Promise.reject(Object.assign(
      new Error('Remote node access is off, so the machine that launched this session cannot be reached'),
      { code: 'failed_precondition' },
    ))
  }
  return host.sessions.requestHostAction(input)
}
