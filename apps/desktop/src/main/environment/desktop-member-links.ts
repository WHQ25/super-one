import { createMeshDirectCalls, type MeshDirectCalls } from '@superone/runtime/mesh/direct-calls'
import { createMeshMemberLinks, type MeshMemberLinks, type MeshMemberLinksOptions } from '@superone/runtime/mesh/member-links'
import type { MemberLink } from '@superone/runtime/mesh/member-router'
import { createMeshTargetWake, type MeshTargetWake } from '@superone/runtime/mesh/target-wake'
import type { MeshUpstream } from '@superone/runtime/mesh/vouchers'
import type { MeshHeldPath } from '@superone/shared/mesh/roster'
import { getActiveMeshDomain, meshActiveDomain } from '../node-host/mesh-domain-ref'

const unavailable = (message: string) => Object.assign(new Error(message), { code: 'unavailable' })

export interface DesktopMemberLinksOptions {
  /** Whether this desktop has a pairing with the environment: that member is reached over it and never dialed here. */
  paired(environmentId: string): boolean
  /** This desktop's link to the member that passed it a chain, for the voucher: its pairing with that node, or a link it dialed. */
  upstream: MeshUpstream
  /** The ways to a member; defaults to the listeners and relay rooms its route hints and roster entry name. */
  routesOf?: MeshMemberLinksOptions['routesOf']
  log?: { info(message: string): void; warn(message: string): void }
}

/**
 * This desktop's own links to the members of its mesh, dialed with its
 * member key as a node dials them (`createMeshMemberLinks`). A pairing
 * reaches only the nodes this desktop paired with; these reach every other
 * member: one it holds a capability from, one it has something to tell, the
 * provider of a chain it calls itself, and a provider it asks to run a
 * session's tool. The links belong to the mesh the desktop is in, and are
 * closed when it leaves it or the mesh setting goes off.
 */
export class DesktopMemberLinks {
  private links: MeshMemberLinks | null = null
  private direct: MeshDirectCalls | null = null
  private asks: MeshTargetWake | null = null
  private home: string | null = null

  constructor(private readonly options: DesktopMemberLinksOptions) {}

  /** The links of the mesh this desktop is in now, started on first use; null while it is in none or the setting is off. */
  current(): MeshMemberLinks | null {
    const domain = meshActiveDomain()
    if (!domain) return null
    if (this.links && this.home === domain.nodeHome) return this.links
    this.stop()
    const nodeHome = domain.nodeHome
    const enabled = () => meshActiveDomain()?.nodeHome === nodeHome
    this.home = nodeHome
    this.links = createMeshMemberLinks({
      nodeHome,
      enabled,
      offered: () => getActiveMeshDomain()?.offered?.() ?? [],
      linked: (member) => this.options.paired(member.environmentId),
      ...(this.options.routesOf ? { routesOf: this.options.routesOf } : {}),
      ...(this.options.log ? { log: this.options.log } : {}),
    })
    const links = this.links
    this.direct = createMeshDirectCalls({
      nodeHome,
      enabled,
      reach: (environmentId) => links.reach(environmentId),
      ...(this.options.log ? { log: this.options.log } : {}),
    })
    this.asks = createMeshTargetWake({ nodeHome, reach: (environmentId) => links.reach(environmentId), upstream: this.options.upstream })
    return links
  }

  /** This desktop's own link to a member, opened when there is none. Rejects `unavailable` when it cannot be reached. */
  reach(environmentId: string): Promise<MemberLink> {
    const links = this.current()
    return links ? links.reach(environmentId) : Promise.reject(unavailable('This device is in no mesh'))
  }

  /** The link already open to a member, for a call that must not wait for a dial; null when there is none. */
  open(environmentId: string): { rpc(method: string, payload?: unknown): Promise<unknown>; relayLegs: number } | null {
    try {
      const link = this.current()?.link(environmentId)
      return link ? { rpc: (method, payload) => link.client.rpc(method, payload), relayLegs: link.relayLegs ?? 0 } : null
    } catch {
      return null
    }
  }

  /**
   * Ask a member to run its tools for a session here: to connect when it is
   * not, with the chain this desktop holds the capability by when it holds
   * it through other members.
   */
  wake(member: { key: string; environmentId: string }, capability: string, connected: boolean): Promise<void> {
    this.current()
    return this.asks ? this.asks(member, capability, connected) : Promise.reject(unavailable('This device is in no mesh'))
  }

  /** The link a read for a provider held through other members leaves over: `through`, or one that calls the provider itself. */
  linkFor(held: MeshHeldPath, through: MemberLink): MemberLink {
    this.current()
    return this.direct?.linkFor(held, through) ?? through
  }

  stop(): void {
    this.direct?.stop()
    this.links?.stop()
    this.direct = null
    this.asks = null
    this.links = null
    this.home = null
  }
}
