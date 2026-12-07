import { createMeshMemberLinks, type MeshMemberLinks, type MeshMemberLinksOptions } from '@superone/runtime/mesh/member-links'
import type { MemberLink } from '@superone/runtime/mesh/member-router'
import { getActiveMeshDomain, meshActiveDomain } from '../node-host/mesh-domain-ref'

const unavailable = (message: string) => Object.assign(new Error(message), { code: 'unavailable' })

export interface DesktopMemberLinksOptions {
  /** Whether this desktop has a pairing with the environment: that member is reached over it and never dialed here. */
  paired(environmentId: string): boolean
  /** The ways to a member; defaults to the listeners and relay rooms its route hints and roster entry name. */
  routesOf?: MeshMemberLinksOptions['routesOf']
  log?: { info(message: string): void; warn(message: string): void }
}

/**
 * This desktop's own links to the members of its mesh, dialed with its
 * member key as a node dials them (`createMeshMemberLinks`). A pairing
 * reaches only the nodes this desktop paired with; these reach every other
 * member: one it holds a capability from, one it has something to tell, and
 * a provider it asks to run a session's tool. The links belong to the mesh
 * the desktop is in, and are closed when it leaves it or the mesh setting
 * goes off.
 */
export class DesktopMemberLinks {
  private links: MeshMemberLinks | null = null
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
    return this.links
  }

  /** The link open to a member this desktop dialed. Throws `unavailable` when there is none; it never waits for a dial. */
  link(environmentId: string): MemberLink {
    const links = this.current()
    if (!links) throw unavailable('This device is in no mesh')
    return links.link(environmentId)
  }

  /** Ask a member to connect to this desktop and run its tools for a session here. */
  async wake(environmentId: string, capability: string): Promise<void> {
    await this.link(environmentId).client.rpc('invocation.wake', { capability })
  }

  stop(): void {
    this.links?.stop()
    this.links = null
    this.home = null
  }
}
