import {
  cancelMcpAppsInvocationsForClient,
  cancelMiniAppInvocationsForClient,
  createMeshRelayOwner,
  deriveIssuedChannelSecret,
  issueChannelCredential,
  loadOrCreateChannelRoot,
  nodeRelayRoomId,
  RelayNodeHost,
  startNodeServer,
  type NodeIdentity,
  type NodeServerHandle,
  type RpcContext,
} from '@superone/runtime/server'
import type { ControlLeaseService } from '@superone/runtime/lease'
import { verifyPayload } from '@superone/runtime/crypto/crypto-util'
import { cancelCodexAccountLoginForClient } from '@superone/runtime/server/rpc-codex'
import type { NodeHostController, NodeHostControllerPath, NodeHostPairingToken } from '@superone/shared/agent-types'
import { networkAddressScope } from '@superone/shared/private-network-address'
import { createMeshChannelAccept, meshStatus, pemFromRawPublicKey, syncMeshRecords } from '@superone/runtime/mesh'
import { keepMeshRouteHints, listenerMeshRoutes } from '@superone/runtime/mesh/route-hints'
import { noteDesktopMeshConsumer } from './desktop-mesh-targets'
import type { DesktopDomain } from './desktop-domain'
import type { DesktopSessionHost } from './desktop-session-host'
import { DESKTOP_NODE_LOOPBACK_HOST } from './paths'

export interface DesktopNodeHostListen {
  bindPort: number
  /** Loopback by default; every request beyond `/health` runs inside the encrypted channel either way. */
  bindHost?: string
  /** The address other devices reach this host at, for the pairing code. */
  advertisedHost?: string
  /** This host's Tailscale address, offered in the pairing code. */
  tailscaleHost?: string
  /** Accept a TCP peer only when this returns true (private networks when listening beyond loopback). */
  allowRemoteAddress?: (address: string | undefined) => boolean
  /** Relay broker (`wss://…`) that carries the channel when devices are not on one network. */
  relayUrl?: string
  onRelayStatus?: (connected: boolean) => void
  onPhoneFrame?: (
    frame: Record<string, unknown>,
    send: (payload: unknown) => boolean,
    bufferedAmount: () => number,
  ) => void
  onPhoneDisconnected?: (deviceId?: string) => void
  /** A controller paired or was removed. */
  onControllersChanged?: () => void
  log?: { info: (message: string) => void; warn: (message: string) => void }
}

/**
 * A controller desktop's grants on the domain's lease authority, held under
 * its own client session. Its delegates can only be the phones it relays
 * (`phone:<device>`), so none of its grants reads as this desktop's window;
 * its wire `yields` reaches only those delegates.
 */
function controllerLeases(leases: ControlLeaseService): RpcContext['leases'] {
  return {
    acquire(input) {
      if (input.delegate && !input.delegate.startsWith('phone:')) {
        throw Object.assign(new Error('a controller delegates only to the phones it relays'), { code: 'invalid_argument' })
      }
      return leases.acquire(input)
    },
    renew: (input) => leases.renew(input),
    release: (leaseId, generation, holderClientId, delegate) => leases.release(leaseId, generation, holderClientId, delegate),
    revoke: (resource) => leases.revoke(resource),
    assertValid: (input) => leases.assertValid(input),
  }
}

/**
 * The listener that lets controller desktops reach this desktop's domain: the
 * runtime node server inside the pairing-secret channel, on the LAN and over
 * the relay. Stopping it leaves the domain (and the phones it serves) up.
 */
export class DesktopNodeHost {
  private meshRelayRoomId: string | null
  /** Where other members reach this desktop: its listener's private addresses, and its mesh room on its relay. */
  private readonly meshRouteHints: ReturnType<typeof keepMeshRouteHints>

  private constructor(
    readonly domain: DesktopDomain,
    private readonly server: NodeServerHandle,
    private readonly channelRoot: string,
    private readonly listen: DesktopNodeHostListen,
    private readonly relay: RelayNodeHost | null,
    private meshRelay: RelayNodeHost | null,
    meshRelayRoomId: string | null,
  ) {
    this.meshRelayRoomId = meshRelayRoomId
    this.meshRouteHints = keepMeshRouteHints({
      nodeHome: domain.nodeHome,
      enabled: () => domain.experimentalMeshEnabled(),
      routes: () => [
        ...listenerMeshRoutes(listen.bindHost ?? DESKTOP_NODE_LOOPBACK_HOST, this.port),
        ...(this.meshRelay && listen.relayUrl ? [{ kind: 'relay' as const, url: listen.relayUrl }] : []),
      ],
    })
  }

  static async start(domain: DesktopDomain, listen: DesktopNodeHostListen): Promise<DesktopNodeHost> {
    const { identity, auth } = domain
    const bindHost = listen.bindHost ?? DESKTOP_NODE_LOOPBACK_HOST
    const channelRoot = loadOrCreateChannelRoot(domain.nodeHome)
    const context = domain.clientContext()
    const server = await startNodeServer<RpcContext>({
      identity,
      auth,
      bindHost,
      bindPort: listen.bindPort,
      startedAt: context.startedAt,
      verifyDeviceProof: verifyPayload,
      dispatchRpc: domain.dispatchRpc,
      control: domain.leases,
      // Never let an ordinary desktop pairing inherit this host's pairings.
      openRoute: client => client.mesh === true && client.meshKind === 'desktop' && client.meshFingerprint
        ? domain.openMemberRoute(client)
        : undefined,
      memberTunnel: client => client.mesh === true && client.meshKind === 'desktop' && client.meshFingerprint
        ? domain.memberTunnel(client.meshFingerprint)
        : undefined,
      // A paired controller already runs terminals here; see DESKTOP_NODE_CAPABILITIES.
      loopbackTunnel: { enabled: () => true },
      secureChannel: {
        resolveSecret: (keyId) => deriveIssuedChannelSecret(channelRoot, keyId),
        mesh: createMeshChannelAccept({
          nodeHome: domain.nodeHome,
          privateKeyPem: identity.privateKeyPem,
          enabled: () => domain.experimentalMeshEnabled(),
          hold: (fingerprint) => auth.meshSessionHold(fingerprint),
          onClientRoster: (roster) => {
            if (Array.isArray(roster)) syncMeshRecords(domain.nodeHome, roster as never)
          },
          onAccepted: (decision) => {
            if (!decision.fingerprint) return
            const member = meshStatus(domain.nodeHome).members?.find((row) => row.key === decision.fingerprint)
            if (!member) return
            const raw = Buffer.from(member.publicKey, 'hex')
            auth.upsertMeshSession({
              fingerprint: decision.fingerprint,
              publicKeyPem: pemFromRawPublicKey(raw),
              kind: member.kind,
            })
          },
        }),
      },
      ...(listen.allowRemoteAddress ? { allowRemoteAddress: listen.allowRemoteAddress } : {}),
      onClientConnected: (clientSessionId) => {
        // A member that is a desktop runs its Host Action consumer on the connection it opened here.
        if (auth.meshKind(clientSessionId) === 'desktop') noteDesktopMeshConsumer(clientSessionId, true)
        listen.onControllersChanged?.()
      },
      onClientDisconnected: (clientSessionId) => {
        noteDesktopMeshConsumer(clientSessionId, false)
        domain.sessions.forgetHostActionConsumer(clientSessionId)
        domain.releaseClientDrafts(clientSessionId)
        cancelMcpAppsInvocationsForClient(clientSessionId)
        cancelMiniAppInvocationsForClient({ miniApps: domain.miniApps }, clientSessionId)
        void cancelCodexAccountLoginForClient(clientSessionId)
        listen.onControllersChanged?.()
      },
      createRpcContext: () => ({ ...context, leases: controllerLeases(domain.leases) }),
    })
    auth.onRevoke = (clientSessionId) => {
      server.closeSocketsForClient(clientSessionId)
      domain.revokeClient(clientSessionId)
      listen.onControllersChanged?.()
    }
    auth.onPaired = () => listen.onControllersChanged?.()
    const relay = listen.relayUrl
      ? new RelayNodeHost({
          relayUrl: listen.relayUrl,
          roomId: nodeRelayRoomId(channelRoot),
          onSocket: (socket) => server.acceptChannelSocket(socket),
          onStatus: listen.onRelayStatus,
          log: listen.log,
        })
      : null
    relay?.start()
    const meshOwnerInfo = listen.relayUrl && domain.experimentalMeshEnabled() && meshStatus(domain.nodeHome).inMesh
      ? createMeshRelayOwner(identity)
      : null
    const meshRelay = listen.relayUrl && meshOwnerInfo
      ? new RelayNodeHost({
          relayUrl: listen.relayUrl,
          roomId: meshOwnerInfo.roomId,
          meshOwner: meshOwnerInfo.meshOwner,
          onSocket: (socket) => server.acceptChannelSocket(socket),
          onPhoneFrame: listen.onPhoneFrame,
          onPhoneDisconnected: listen.onPhoneDisconnected,
          log: listen.log,
        })
      : null
    meshRelay?.start()
    return new DesktopNodeHost(domain, server, channelRoot, listen, relay, meshRelay, meshOwnerInfo?.roomId ?? null)
  }

  get identity(): NodeIdentity {
    return this.domain.identity
  }

  private get auth() {
    return this.domain.auth
  }

  /** This desktop's session host, which serves every client; Host Actions reach the controllers through this listener. */
  get sessions(): DesktopSessionHost {
    return this.domain.sessions
  }

  /** Port the node server listens on. */
  get port(): number {
    return Number(new URL(this.server.url).port)
  }

  /** Where other devices reach this host on its LAN (the advertised host, else the bind address). */
  get url(): string {
    return this.listen.advertisedHost ? `http://${this.listen.advertisedHost}:${this.port}` : this.server.url
  }

  get relayConnected(): boolean {
    return this.relay?.connected === true
  }

  /**
   * A single-use pairing token for another device, with the channel
   * credential it pairs through. Both travel out of band (code or QR).
   */
  mintPairingToken(): NodeHostPairingToken {
    const token = this.auth.createPairingToken()
    return {
      url: this.url,
      lan: { host: this.listen.advertisedHost ?? new URL(this.server.url).hostname, port: this.port },
      ...(this.listen.tailscaleHost ? { tailscaleHost: this.listen.tailscaleHost } : {}),
      ...(this.relay && this.listen.relayUrl
        ? { relay: { url: this.listen.relayUrl, room: nodeRelayRoomId(this.channelRoot) } }
        : {}),
      channel: issueChannelCredential(this.channelRoot, token.tokenId),
      environmentId: this.identity.environmentId,
      nodePublicKeyFingerprint: this.identity.publicKeyFingerprint,
      tokenId: token.tokenId,
      pairingToken: token.token,
      expiresAt: token.expiresAt,
    }
  }

  /** Desktops paired to run sessions here, newest first. */
  controllers(): NodeHostController[] {
    return this.auth.listClientSessions()
      .filter((c) => c.revokedAt === null)
      .map((c) => ({
        id: c.clientSessionId,
        label: c.label ?? '',
        pairedAt: c.createdAt,
        lastUsedAt: c.lastUsedAt,
        enabled: c.suspendedAt === null,
        platform: c.platform,
        path: this.controllerPaths().get(c.clientSessionId) ?? null,
      }))
  }

  /** How each connected controller reaches this computer right now. */
  private controllerPaths(): Map<string, NodeHostControllerPath> {
    const paths = new Map<string, NodeHostControllerPath>()
    for (const { clientSessionId, remoteAddress } of this.server.connectedClients()) {
      // A direct socket outranks a relay one for the same controller.
      if (paths.get(clientSessionId) && paths.get(clientSessionId) !== 'relay') continue
      paths.set(clientSessionId, remoteAddress === null
        ? 'relay'
        : networkAddressScope(remoteAddress) === 'tailscale' ? 'tailscale' : 'lan')
    }
    return paths
  }

  /** Let a controller in again, or keep it out (closing its connections) while it stays paired. */
  setControllerEnabled(id: string, enabled: boolean): boolean {
    return this.auth.setClientSessionSuspended(id, !enabled)
  }

  /** The master switch: off turns every controller away; each keeps its own switch. */
  setAccessAllowed(allowed: boolean): void {
    this.auth.setAccessPaused(!allowed)
  }

  /** Unpair a controller and close its connections. */
  removeController(id: string): boolean {
    return this.auth.revokeClientSession(id)
  }

  /** Whether a minted pairing code can still be redeemed. */
  hasLivePairingToken(): boolean {
    return this.auth.hasLivePairingToken()
  }

  syncMeshRelay(): void {
    const meshOwnerInfo = this.listen.relayUrl && this.domain.experimentalMeshEnabled() && meshStatus(this.domain.nodeHome).inMesh
      ? createMeshRelayOwner(this.identity)
      : null
    if (!meshOwnerInfo) {
      if (this.meshRelay) {
        this.meshRelay.stop()
        this.meshRelay = null
        this.meshRelayRoomId = null
      }
      this.meshRouteHints.refresh()
      return
    }
    if (this.meshRelay && this.meshRelayRoomId === meshOwnerInfo.roomId) return this.meshRouteHints.refresh()
    this.meshRelay?.stop()
    this.meshRelayRoomId = meshOwnerInfo.roomId
    this.meshRelay = new RelayNodeHost({
      relayUrl: this.listen.relayUrl!,
      roomId: meshOwnerInfo.roomId,
      meshOwner: meshOwnerInfo.meshOwner,
      onSocket: (socket) => this.server.acceptChannelSocket(socket),
      onPhoneFrame: this.listen.onPhoneFrame,
      onPhoneDisconnected: this.listen.onPhoneDisconnected,
      log: this.listen.log,
    })
    this.meshRelay.start()
    this.meshRouteHints.refresh()
  }

  async stop(): Promise<void> {
    this.relay?.stop()
    this.meshRelay?.stop()
    this.meshRelay = null
    this.meshRelayRoomId = null
    this.meshRouteHints.stop()
    this.auth.onRevoke = null
    this.auth.onPaired = null
    // No controller can answer a Host Action until the listener is back.
    this.domain.sessions.cancelHostActions('node_host_stopped')
    // Closing the sockets below reports no disconnects.
    for (const { clientSessionId } of this.server.connectedClients()) {
      this.domain.releaseClientDrafts(clientSessionId)
      void cancelCodexAccountLoginForClient(clientSessionId)
    }
    await this.server.close()
  }
}
