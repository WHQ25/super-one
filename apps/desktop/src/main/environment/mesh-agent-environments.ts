import type { SupervisorSnapshot } from '@superone/shared/environment'
import type { MeshAgentRoute } from './mesh-agent-routes'
import type { KnownEnvironmentRecord } from './node-connection-manager'
import { MeshEnvironmentClient } from './mesh-environment-client'
import { RemoteEnvironmentGateway } from './remote-environment-gateway'

export function isMeshEnvironment(connectionId: string): boolean {
  return connectionId.startsWith('mesh-')
}

interface Entry {
  record: KnownEnvironmentRecord
  route: MeshAgentRoute
  snapshot: SupervisorSnapshot
  live: { client: MeshEnvironmentClient; gateway: RemoteEnvironmentGateway } | null
}

/** A live view of member links. No pairing, endpoint, or token is created or saved. */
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

  /** A member with separate administration rights can use the standard provider methods. */
  agentCatalogClient(connectionId: string): MeshEnvironmentClient | null {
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

  update(memberKey: string, route: MeshAgentRoute | null): void {
    const connectionId = `mesh-${memberKey}`
    const prior = this.entries.get(connectionId)
    if (!route) {
      if (prior) this.remove(prior)
      return
    }
    const { connection, descriptor: { environmentId } } = route
    if (prior?.route.connection === connection && prior.record.environmentId === environmentId) {
      prior.route = route
      prior.record.label = route.label
      prior.live?.gateway.rememberDescriptor(route.descriptor)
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
    if (record.desired) this.connect(connectionId)
    else this.publish?.(entry.snapshot)
  }

  connect(connectionId: string): void {
    const entry = this.entries.get(connectionId)
    if (!entry || entry.live || entry.route.connection.closed) return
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
    entry.live?.client.detach()
    entry.live?.gateway.clearDescriptor()
    entry.live?.gateway.invalidateHostCatalog()
    entry.live = null
    entry.snapshot = { ...entry.snapshot, state: 'disconnected', generation: ++this.generation }
  }

  private remove(entry: Entry): void {
    this.entries.delete(entry.record.connectionId)
    this.detach(entry)
    this.publish?.(entry.snapshot)
  }
}
