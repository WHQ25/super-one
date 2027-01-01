import type { ConnectionSupervisorCore, SupervisorSnapshot } from '@superone/shared/environment'
import type { MeshAgentRoute } from './mesh-agent-routes'
import type { KnownEnvironmentRecord } from './node-connection-manager'
import { MeshEnvironmentClient } from './mesh-environment-client'
import { meshEnvironmentId } from './mesh-environment-id'
import { createTunneledEnvironment } from './mesh-tunnel-environment'
import type { NodeRpcClient } from './node-rpc-client'
import { RemoteEnvironmentGateway } from './remote-environment-gateway'

interface Entry {
  record: KnownEnvironmentRecord
  route: MeshAgentRoute
  snapshot: SupervisorSnapshot
  /** `supervisor` keeps a connection of this desktop's own, carried by the member in between; without it the link is borrowed. */
  live: { client: MeshEnvironmentClient | NodeRpcClient; gateway: RemoteEnvironmentGateway; supervisor?: ConnectionSupervisorCore } | null
}

/**
 * The environments members of the mesh let this desktop use. No pairing,
 * endpoint, or token is created or saved.
 *
 * One reached through a member that carries connections has a connection of
 * its own (`mesh-tunnel-environment.ts`) and behaves as a paired node does:
 * it reconnects by itself and stays listed while it is away. The others
 * borrow a member link and are listed while that link is open.
 */
export class MeshAgentEnvironments {
  private readonly entries = new Map<string, Entry>()
  private readonly disconnected = new Set<string>()
  private generation = 0

  constructor(private readonly publish?: (snapshot: SupervisorSnapshot) => void) {}

  records(): KnownEnvironmentRecord[] {
    return [...this.entries.values()].map(entry => entry.record)
  }

  get(connectionId: string): Entry | undefined {
    return this.entries.get(connectionId)
  }

  supervisors(): ConnectionSupervisorCore[] {
    return [...this.entries.values()].flatMap(entry => entry.live?.supervisor ?? [])
  }

  connected(connectionId: string): boolean {
    const entry = this.entries.get(connectionId)
    return entry?.live?.client.connected === true && entry.snapshot.state === 'connected'
  }

  /** Whether a dropped connection is this environment's own to bring back, as a paired node's is. */
  recovers(connectionId: string): boolean {
    return this.entries.get(connectionId)?.live?.supervisor !== undefined
  }

  /** A member with separate administration rights can use the standard provider methods. */
  agentCatalogClient(connectionId: string): MeshEnvironmentClient | NodeRpcClient | null {
    const entry = this.entries.get(connectionId)
    if (!entry?.live) return null
    if (entry.route.connection.environmentId !== entry.record.environmentId) return entry.live.client
    const self = entry.route.descriptor.members?.find(row => row.key === entry.route.connection.memberKey)
    return self?.callerGrants.includes('access') ? null : entry.live.client
  }

  gateway(environmentId: string): RemoteEnvironmentGateway | null {
    for (const entry of this.entries.values()) {
      if (entry.record.environmentId === environmentId) return entry.live?.gateway ?? null
    }
    return null
  }

  /** `away` without a route: the environment is still passed on and only out of reach, so a connection of its own stays listed and keeps trying. */
  update(memberKey: string, route: MeshAgentRoute | null, away = false): void {
    const connectionId = meshEnvironmentId(memberKey)
    const prior = this.entries.get(connectionId)
    if (!route) {
      if (prior && !(away && prior.route.tunnel)) this.remove(prior)
      return
    }
    const { connection, descriptor: { environmentId } } = route
    const manageableChanged = prior?.route.manageable !== route.manageable
    if (prior?.route.tunnel && route.tunnel && prior.record.environmentId === environmentId) {
      // Another link carries the next dial; a connection that is up stays up.
      prior.route = route
      prior.record.label = route.label
      if (!this.connected(connectionId)) void prior.live?.supervisor?.wake('network-online')
      else if (manageableChanged) this.publish?.(prior.snapshot)
      return
    }
    if (prior?.route.connection === connection && !prior.route.tunnel && !route.tunnel && prior.record.environmentId === environmentId) {
      prior.route = route
      prior.record.label = route.label
      prior.live?.gateway.rememberDescriptor(route.descriptor)
      if (manageableChanged) this.publish?.(prior.snapshot)
      return
    }
    if (prior) this.remove(prior)
    if (this.records().some(row => row.environmentId === environmentId)) return
    const now = Date.now()
    const record: KnownEnvironmentRecord = {
      connectionId, environmentId, nodePublicKeyFingerprint: memberKey, label: route.label,
      installationProfile: route.kind === 'desktop' ? 'local-electron' : 'manual', endpointProfiles: [],
      platform: route.descriptor.platform, machine: route.descriptor.machine,
      desired: !this.disconnected.has(connectionId), createdAt: now, updatedAt: now,
    }
    const entry: Entry = {
      route, record, live: null,
      snapshot: { connectionId, environmentId, state: 'disconnected', attempt: 0, generation: ++this.generation },
    }
    this.entries.set(connectionId, entry)
    if (record.desired) void this.connect(connectionId)
    else this.publish?.(entry.snapshot)
  }

  /** Settles once the first try ended; whether it connected is in the snapshot. */
  async connect(connectionId: string): Promise<void> {
    const entry = this.entries.get(connectionId)
    if (!entry) return
    if (entry.route.tunnel) {
      this.disconnected.delete(connectionId)
      entry.record.desired = true
      entry.live ??= this.tunneled(entry)
      await entry.live.supervisor?.retryNow({ unblock: true })
      return
    }
    if (entry.live || entry.route.connection.closed) return
    this.disconnected.delete(connectionId)
    const client = new MeshEnvironmentClient(entry.route.connection, {
      environmentId: entry.record.environmentId, memberKey: entry.record.nodePublicKeyFingerprint,
    })
    const gateway = new RemoteEnvironmentGateway(client)
    gateway.rememberDescriptor(entry.route.descriptor)
    entry.live = { client, gateway }
    entry.record.desired = true
    entry.snapshot = { ...entry.snapshot, state: 'connected', generation: ++this.generation }
    this.publish?.(entry.snapshot)
  }

  private tunneled(entry: Entry): NonNullable<Entry['live']> {
    const base = this.generation
    const live = createTunneledEnvironment({
      connectionId: entry.record.connectionId,
      environmentId: entry.record.environmentId,
      route: () => entry.route,
      onState: (snapshot) => {
        if (entry.live !== live) return
        // Generations stay in one order across an entry's connections.
        this.generation = Math.max(this.generation, base + snapshot.generation)
        entry.snapshot = { ...snapshot, generation: base + snapshot.generation }
        this.publish?.(entry.snapshot)
      },
    })
    return live
  }

  closeAll(): void {
    for (const entry of this.entries.values()) this.detach(entry)
  }

  disconnect(connectionId: string, forget = false): void {
    const entry = this.entries.get(connectionId)
    if (!entry) return
    this.disconnected.add(connectionId)
    entry.record.desired = false
    this.detach(entry)
    if (forget) this.entries.delete(connectionId)
  }

  paired(record: KnownEnvironmentRecord): void {
    for (const entry of this.entries.values()) {
      if (entry.record.environmentId === record.environmentId || entry.record.nodePublicKeyFingerprint === record.nodePublicKeyFingerprint) this.remove(entry)
    }
  }

  private detach(entry: Entry): void {
    const live = entry.live
    entry.live = null
    live?.supervisor?.dispose()
    if (live) {
      if (live.client instanceof MeshEnvironmentClient) live.client.detach()
      else live.client.close()
    }
    live?.gateway.clearDescriptor()
    live?.gateway.invalidateHostCatalog()
    entry.snapshot = { ...entry.snapshot, state: 'disconnected', generation: ++this.generation }
  }

  private remove(entry: Entry): void {
    this.entries.delete(entry.record.connectionId)
    this.detach(entry)
    this.publish?.(entry.snapshot)
  }
}
