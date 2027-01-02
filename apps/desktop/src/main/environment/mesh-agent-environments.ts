import type { ConnectionSupervisorCore, SupervisorSnapshot } from '@superone/shared/environment'
import type { MeshAgentRoute, MeshRouteGap } from './mesh-agent-routes'
import type { KnownEnvironmentRecord } from './node-connection-manager'
import { MeshEnvironmentClient } from './mesh-environment-client'
import { meshEnvironmentId } from './mesh-environment-id'
import { createTunneledEnvironment } from './mesh-tunnel-environment'
import type { NodeRpcClient } from './node-rpc-client'
import { RemoteEnvironmentGateway } from './remote-environment-gateway'

/** What is kept of an environment to list it after a restart. It holds no credential. */
export interface SavedMeshEnvironment {
  meshId: string
  /** The member it was last reached through; its own key for a direct link. */
  via: string
  manageable: boolean
  /** Name of the member that passes it on; absent over a direct link. */
  sharedBy?: string
  record: KnownEnvironmentRecord
}

export interface MeshEnvironmentStore {
  load(): SavedMeshEnvironment[]
  save(environments: SavedMeshEnvironment[]): void
}

interface Entry extends Pick<SavedMeshEnvironment, 'meshId' | 'via' | 'manageable' | 'sharedBy' | 'record'> {
  /** Null while no link reaches it: the next route replaces this entry. One with a connection of its own keeps its last route. */
  route: MeshAgentRoute | null
  snapshot: SupervisorSnapshot
  /** `supervisor` keeps a connection of this desktop's own, carried by the member in between; without it the link is borrowed. */
  live: { client: MeshEnvironmentClient | NodeRpcClient; gateway: RemoteEnvironmentGateway; supervisor?: ConnectionSupervisorCore } | null
}

/**
 * The environments members of the mesh let this desktop use. No pairing,
 * endpoint, or token is created or saved; the store keeps only what lists
 * them, so one that is away is still there after a restart.
 *
 * One reached through a member that carries connections has a connection of
 * its own (`mesh-tunnel-environment.ts`) and behaves as a paired node does:
 * it reconnects by itself. The others borrow a member link and come back
 * with the next one. Either stays listed while it is away, until the mesh
 * withdraws it.
 */
export class MeshAgentEnvironments {
  private readonly entries = new Map<string, Entry>()
  private readonly disconnected = new Set<string>()
  private generation = 0
  /** Meshes `restore` named. What is saved of any other mesh is left as it is. */
  private readonly meshes = new Set<string>()
  private saved = ''
  private others: SavedMeshEnvironment[] | null = null

  constructor(
    private readonly publish?: (snapshot: SupervisorSnapshot) => void,
    private readonly store?: MeshEnvironmentStore,
  ) {}

  /** List what was kept of this mesh as disconnected. Returns the member each was reached through, by key. */
  restore(meshId: string): Map<string, string> {
    this.meshes.add(meshId)
    const carriers = new Map<string, string>()
    for (const { meshId: owner, via, manageable, sharedBy, record } of this.store?.load() ?? []) {
      if (owner !== meshId || this.entries.has(record.connectionId)) continue
      if (record.desired === false) this.disconnected.add(record.connectionId)
      const entry: Entry = { meshId, via, manageable, sharedBy, record, route: null, live: null, snapshot: this.idle(record) }
      this.entries.set(record.connectionId, entry)
      carriers.set(record.nodePublicKeyFingerprint, via)
      this.publish?.(entry.snapshot)
    }
    return carriers
  }

  private save(): void {
    if (this.meshes.size === 0 || !this.store) return
    this.others ??= this.store.load()
    this.others = this.others.filter((row) => !this.meshes.has(row.meshId))
    const rows = [...this.others, ...[...this.entries.values()].map(({ meshId, via, manageable, sharedBy, record }) => ({ meshId, via, manageable, sharedBy, record }))]
    const next = JSON.stringify(rows)
    if (next === this.saved) return
    this.saved = next
    this.store.save(rows)
  }

  private idle({ connectionId, environmentId }: KnownEnvironmentRecord): SupervisorSnapshot {
    return { connectionId, environmentId, state: 'disconnected', attempt: 0, generation: ++this.generation }
  }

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

  /**
   * Whether this desktop answers the host's Host Actions on this connection: one of its own, or a member link
   * with the host itself at the other end. A member in between that sends each call on does not pass them on.
   */
  answersHostActions(connectionId: string): boolean {
    const client = this.entries.get(connectionId)?.live?.client
    return client !== undefined && !(client instanceof MeshEnvironmentClient && client.routed)
  }

  /** A member with separate administration rights can use the standard provider methods. */
  agentCatalogClient(connectionId: string): MeshEnvironmentClient | NodeRpcClient | null {
    const entry = this.entries.get(connectionId)
    if (!entry?.live || !entry.route) return null
    if (entry.route.connection.environmentId !== entry.record.environmentId) return entry.live.client
    const self = entry.route.descriptor.members?.find(row => row.key === entry.via)
    return self?.callerGrants.includes('access') ? null : entry.live.client
  }

  gateway(environmentId: string): RemoteEnvironmentGateway | null {
    for (const entry of this.entries.values()) {
      if (entry.record.environmentId === environmentId) return entry.live?.gateway ?? null
    }
    return null
  }

  /**
   * Without a route: `away` keeps the environment listed, and a connection of its own keeps trying; `stopped`
   * takes it off the list and keeps it saved; otherwise it was withdrawn and is forgotten.
   */
  update(memberKey: string, route: MeshAgentRoute | null, gap: MeshRouteGap | undefined, meshId: string): void {
    this.apply(memberKey, route, gap, meshId)
    if (gap !== 'stopped') this.save()
  }

  private apply(memberKey: string, route: MeshAgentRoute | null, gap: MeshRouteGap | undefined, meshId: string): void {
    const connectionId = meshEnvironmentId(memberKey)
    const prior = this.entries.get(connectionId)
    if (!route) {
      if (!prior) return
      if (gap !== 'away') return this.remove(prior)
      if (!prior.route || prior.route.tunnel) return
      prior.route = null
      this.detach(prior)
      this.publish?.(prior.snapshot)
      return
    }
    const { connection, descriptor: { environmentId } } = route
    const via = connection.memberKey
    const manageableChanged = prior?.manageable !== route.manageable
    if (prior?.route?.tunnel && route.tunnel && prior.record.environmentId === environmentId) {
      // Another link carries the next dial; a connection that is up stays up.
      Object.assign(prior, { route, meshId, via, manageable: route.manageable, sharedBy: route.sharedBy })
      prior.record.label = route.label
      if (!this.connected(connectionId)) void prior.live?.supervisor?.wake('network-online')
      else if (manageableChanged) this.publish?.(prior.snapshot)
      return
    }
    if (prior?.route?.connection === connection && !prior.route.tunnel && !route.tunnel && prior.record.environmentId === environmentId) {
      Object.assign(prior, { route, meshId, manageable: route.manageable, sharedBy: route.sharedBy })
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
      route, meshId, via, manageable: route.manageable, sharedBy: route.sharedBy, record, live: null, snapshot: this.idle(record),
    }
    this.entries.set(connectionId, entry)
    if (record.desired) void this.connect(connectionId)
    else this.publish?.(entry.snapshot)
  }

  /** Settles once the first try ended; whether it connected is in the snapshot. */
  async connect(connectionId: string): Promise<void> {
    const entry = this.entries.get(connectionId)
    if (!entry) return
    // Asked for while away: it connects once a link reaches it again.
    this.disconnected.delete(connectionId)
    entry.record.desired = true
    this.save()
    if (entry.route?.tunnel) {
      entry.live ??= this.tunneled(entry)
      await entry.live.supervisor?.retryNow({ unblock: true })
      return
    }
    if (entry.live || !entry.route || entry.route.connection.closed) return
    const client = new MeshEnvironmentClient(entry.route.connection, {
      environmentId: entry.record.environmentId, memberKey: entry.record.nodePublicKeyFingerprint,
    })
    const gateway = new RemoteEnvironmentGateway(client)
    gateway.rememberDescriptor(entry.route.descriptor)
    entry.live = { client, gateway }
    entry.snapshot = { ...entry.snapshot, state: 'connected', generation: ++this.generation }
    this.publish?.(entry.snapshot)
  }

  private tunneled(entry: Entry): NonNullable<Entry['live']> {
    const base = this.generation
    const live = createTunneledEnvironment({
      connectionId: entry.record.connectionId,
      environmentId: entry.record.environmentId,
      // An entry with a connection of its own keeps its route while it is away.
      route: () => entry.route!,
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
    this.save()
  }

  paired(record: KnownEnvironmentRecord): void {
    for (const entry of this.entries.values()) {
      if (entry.record.environmentId === record.environmentId || entry.record.nodePublicKeyFingerprint === record.nodePublicKeyFingerprint) this.remove(entry)
    }
    this.save()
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
