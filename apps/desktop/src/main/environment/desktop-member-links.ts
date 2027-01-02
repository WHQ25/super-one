import type { MeshMemberLinksOptions } from '@superone/runtime/mesh/member-links'
import type { MemberLink } from '@superone/runtime/mesh/member-router'
import { createOnlineMeshLinks, type MeshHomeObserver, type OnlineMeshLinks } from '@superone/runtime/mesh/online-meshes'
import { meshStatus } from '@superone/runtime/mesh/store'
import { unavailable, type MeshTargetLink } from '@superone/runtime/mesh/target-wake'
import { getActiveMeshDomain, meshActiveDomain } from '../node-host/mesh-domain-ref'
import { meshAgentRoutes, type MeshAgentRoute, type MeshRouteGap } from './mesh-agent-routes'

export interface DesktopMemberLinksOptions {
  /** Whether this desktop has a pairing with the environment: that member is reached over it and never dialed here. */
  paired(environmentId: string, memberKey: string): boolean
  /** `meshId`: the mesh the route is in, or the one that lost it. */
  onEnvironment?(key: string, route: MeshAgentRoute | null, gap: MeshRouteGap | undefined, meshId: string): void
  /** List the environments kept from an earlier run in this mesh; the member each was reached through, by key. */
  restoreEnvironments?(meshId: string): ReadonlyMap<string, string>
  /** This desktop's pairing with a member's environment, for a call it sends as that pairing's member; null while not connected. */
  pairing(environmentId: string, meshId: string | undefined): MeshTargetLink | null
  /** The ways to a member; defaults to the listeners and relay rooms its route hints and roster entry name. */
  routesOf?: MeshMemberLinksOptions['routesOf']
  log?: { info(message: string): void; warn(message: string): void }
}

interface MeshRoute { meshId: string; route: MeshAgentRoute | null; gap?: MeshRouteGap }

/**
 * This desktop's own links to the members of its meshes, dialed with its
 * member key as a node dials them (`createOnlineMeshLinks`). A pairing
 * reaches only the nodes this desktop paired with; these reach every other
 * member: one it holds a capability from, one it has something to tell, and
 * a provider it asks to run a session's tool. The links belong to the meshes
 * the desktop is in, and are closed when it leaves one or the mesh setting
 * goes off.
 */
export class DesktopMemberLinks {
  private links: OnlineMeshLinks | null = null
  private home: string | null = null
  /** How each environment is reached in each mesh that has it. */
  private readonly routes = new Map<string, Map<string, MeshRoute>>()
  private readonly published = new Map<string, MeshAgentRoute | null>()

  constructor(private readonly options: DesktopMemberLinksOptions) {}

  /** The links of the meshes this desktop is in now, started on first use; null while it is in none or the setting is off. */
  current(): OnlineMeshLinks | null {
    const domain = meshActiveDomain()
    if (!domain) {
      this.stop()
      return null
    }
    if (this.links && this.home === domain.nodeHome) return this.links
    this.stop()
    const { nodeHome } = domain
    const enabled = () => meshActiveDomain()?.nodeHome === nodeHome
    const skip = (member: { key: string; environmentId: string }, home: string) =>
      this.options.paired(member.environmentId, member.key) || !!getActiveMeshDomain()?.isHeld?.(member.key, home)
    this.home = nodeHome
    this.links = createOnlineMeshLinks({
      nodeHome,
      enabled,
      offered: () => getActiveMeshDomain()?.offered?.() ?? [],
      linked: skip,
      observe: (home) => this.observe(home, enabled, skip),
      // A member is asked over this desktop's pairing with it where it has one, else over the link it dialed.
      pairing: (environmentId, meshId) => this.options.pairing(environmentId, meshId),
      ...(this.options.routesOf ? { routesOf: this.options.routesOf } : {}),
      ...(this.options.log ? { log: this.options.log } : {}),
    })
    return this.links
  }

  private observe(home: string, enabled: () => boolean, skip: (member: { key: string; environmentId: string }, home: string) => boolean): MeshHomeObserver {
    const meshId = meshStatus(home).meshId
    if (!this.options.onEnvironment || !meshId) return {}
    const routes = meshAgentRoutes(
      home, (member) => !enabled() || skip(member, home),
      // A link that ends with the mesh setting, or as this desktop quits, withdraws nothing.
      (key, route, gap) => this.publish(key, home, { meshId, route, gap: route || enabled() ? gap : 'stopped' }),
      this.options.restoreEnvironments?.(meshId),
    )
    return { onLink: routes.link, recheck: routes.recheck, stop: routes.stop }
  }

  /** An environment in several meshes is reached by one route: the one it has, until that is gone. */
  private publish(key: string, home: string, found: MeshRoute): void {
    const inMeshes = this.routes.get(key) ?? new Map<string, MeshRoute>()
    this.routes.set(key, inMeshes)
    const before = this.published.get(key) ?? null
    const held = inMeshes.get(home)
    inMeshes.set(home, found)
    const rest = [...inMeshes.values()]
    // A mesh whose route is not the one in use says nothing new, unless the environment has none.
    if (before && held?.route !== before && rest.some((item) => item.route === before)) return
    const next = found.route ? found : rest.find((item) => item.route) ?? rest.find((item) => item.gap === 'away') ?? found
    if (!found.route && !found.gap) inMeshes.delete(home)
    if (inMeshes.size === 0) this.routes.delete(key)
    this.published.set(key, next.route)
    this.options.onEnvironment?.(key, next.route, next.gap, next.meshId)
  }

  /** The link open to a member this desktop dialed, in one mesh when `home` names it. Throws `unavailable` when there is none; it never waits for a dial. */
  link(environmentId: string, home?: string): MemberLink {
    const links = this.current()
    if (!links) throw unavailable('This device is in no mesh')
    return links.link(environmentId, home)
  }

  /**
   * Ask a member to run its tools for a session here: to connect when it is
   * not connected, and, when this desktop holds the capability only through
   * other members, to run the one action `ask` names. `home`: the mesh it is asked in.
   */
  wake(...args: Parameters<OnlineMeshLinks['wake']>): ReturnType<OnlineMeshLinks['wake']> {
    return this.current()?.wake(...args) ?? Promise.reject(unavailable('This device is in no mesh'))
  }

  stop(): void {
    this.links?.stop()
    this.links = null
    this.home = null
    this.routes.clear()
    this.published.clear()
  }
}
