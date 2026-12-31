import type { ExecutionEnvironmentDescriptor } from '@superone/shared/environment'
import type { MeshMemberConnection } from '@superone/runtime/mesh/member-client'
import { meshPeerReport } from '@superone/runtime/mesh/peer-links'
import { meshStatus } from '@superone/runtime/mesh/store'
import { createMeshMemberLinks, type MeshMemberLinks, type MeshMemberLinksOptions } from '@superone/runtime/mesh/member-links'
import type { MemberLink } from '@superone/runtime/mesh/member-router'
import { createMeshTargetWake, keepMeshWakeCancels, type MeshTargetLink, type MeshTargetWake } from '@superone/runtime/mesh/target-wake'
import { getActiveMeshDomain, meshActiveDomain } from '../node-host/mesh-domain-ref'
import { matchesMember, meshDescriptor } from './mesh-environment-client'

const unavailable = (message: string) => Object.assign(new Error(message), { code: 'unavailable' })

export interface MeshDesktop {
  descriptor: ExecutionEnvironmentDescriptor
  label: string
}

/** Only a desktop granting its own Agent can host projects here. Delegated tools stay tools. */
function desktopOf(nodeHome: string, connection: MeshMemberConnection, descriptor: ExecutionEnvironmentDescriptor | null): MeshDesktop | null {
  if (!descriptor || !matchesMember(connection, descriptor)) return null
  const key = connection.memberKey
  const report = meshPeerReport(nodeHome, key)
  if (!report?.granted.includes('agent') || !report.offered.includes('agent')) return null
  if (!report.held.some(path => path.origin === key && path.chain.length === 1 && (path.capability === 'agent' || path.capability === '*'))) return null
  const member = meshStatus(nodeHome).members?.find(row => row.key === key && row.environmentId === connection.environmentId)
  return member?.kind === 'desktop' ? { descriptor: meshDescriptor(descriptor), label: member.name } : null
}

export interface DesktopMemberLinksOptions {
  /** Whether this desktop has a pairing with the environment: that member is reached over it and never dialed here. */
  paired(environmentId: string, memberKey: string): boolean
  onDesktop?(connection: MeshMemberConnection, desktop: MeshDesktop | null): void
  /** This desktop's pairing with a member's environment, for a call it sends as that pairing's member; null while not connected. */
  pairing(environmentId: string): MeshTargetLink | null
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
  private asks: MeshTargetWake | null = null
  private stopCancels: (() => void) | null = null
  private home: string | null = null

  constructor(private readonly options: DesktopMemberLinksOptions) {}

  /** The links of the mesh this desktop is in now, started on first use; null while it is in none or the setting is off. */
  current(): MeshMemberLinks | null {
    const domain = meshActiveDomain()
    if (!domain) {
      this.stop()
      return null
    }
    if (this.links && this.home === domain.nodeHome) return this.links
    this.stop()
    const nodeHome = domain.nodeHome
    const enabled = () => meshActiveDomain()?.nodeHome === nodeHome
    const skip = (member: { key: string; environmentId: string }) =>
      this.options.paired(member.environmentId, member.key) || !!getActiveMeshDomain()?.isHeld?.(member.key)
    this.home = nodeHome
    this.links = createMeshMemberLinks({
      nodeHome,
      enabled,
      offered: () => getActiveMeshDomain()?.offered?.() ?? [],
      linked: skip,
      onLink: (connection, descriptor) => {
        const eligible = descriptor && enabled() && !skip({ key: connection.memberKey, environmentId: connection.environmentId })
        this.options.onDesktop?.(connection, eligible ? desktopOf(nodeHome, connection, descriptor) : null)
      },
      ...(this.options.routesOf ? { routesOf: this.options.routesOf } : {}),
      ...(this.options.log ? { log: this.options.log } : {}),
    })
    // A member is asked over this desktop's pairing with it where it has one, else over the link it dialed.
    const link = (environmentId: string) => this.options.pairing(environmentId) ?? this.link(environmentId)
    this.asks = createMeshTargetWake({ nodeHome, link })
    // And what was asked through this desktop is taken back when it stops passing a step on.
    this.stopCancels = keepMeshWakeCancels({ nodeHome, link })
    return this.links
  }

  /** The link open to a member this desktop dialed. Throws `unavailable` when there is none; it never waits for a dial. */
  link(environmentId: string): MemberLink {
    const links = this.current()
    if (!links) throw unavailable('This device is in no mesh')
    return links.link(environmentId)
  }

  /**
   * Ask a member to run its tools for a session here: to connect when it is
   * not connected, and, when this desktop holds the capability only through
   * other members, to run the one action `ask` names.
   */
  wake(member: { key: string; environmentId: string }, capability: string, ask: { connected: boolean; actionId: string }): ReturnType<MeshTargetWake> {
    this.current()
    return this.asks ? this.asks(member, capability, ask) : Promise.reject(unavailable('This device is in no mesh'))
  }

  stop(): void {
    this.links?.stop()
    this.stopCancels?.()
    this.stopCancels = null
    this.links = null
    this.asks = null
    this.home = null
  }
}
