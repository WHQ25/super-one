import type { MeshRefreshResult } from '@superone/shared/mesh/devices-view'
import { effectiveCapabilityGrants } from './local-limits'
import { createMeshMemberLinks, type MeshMemberLinks, type MeshMemberLinksOptions } from './member-links'
import type { MemberLink } from './member-router'
import { meshTargetCapabilities, meshTargetMembers, resolveMeshTarget, type MeshTargetMemberView, type MeshTargetResolution } from './peer-links'
import { findMeshMembers, readMeshDocument, type FoundMeshMember } from './store'
import { createMeshTargetWake, keepMeshWakeCancels, unavailable, type MeshTargetLink, type MeshTargetWake } from './target-wake'
import { onlineMeshHomes } from './homes'

/**
 * This device across every mesh it is in now.
 *
 * Each mesh has links, routes and rights of its own. What is asked about a
 * device, without naming a mesh, is answered over the meshes that have it;
 * what one device sends on for another stays inside the mesh it came in by.
 */

/** What watches the links of one mesh, for as long as this device is in it. */
export interface MeshHomeObserver {
  onLink?: MeshMemberLinksOptions['onLink']
  /** Called whenever the meshes are looked at again. */
  recheck?(): void
  stop?(): void
}

export interface OnlineMeshLinksOptions extends Omit<MeshMemberLinksOptions, 'nodeHome' | 'onLink'> {
  /** The device's node home. */
  nodeHome: string
  observe?(home: string): MeshHomeObserver
  /** Another connection this device has to a member, used before the one it dialed. Its calls name the mesh they are made in, since it may serve several. */
  pairing?(environmentId: string, meshId: string | undefined): MeshTargetLink | null
}

export interface OnlineMeshLinks {
  /** The live link to a member, in one mesh when `home` names it. Throws `unavailable` when there is none; it never waits for a dial. */
  link(environmentId: string, home?: string): MemberLink
  /** Whether the environment belongs to another member of a mesh this device is in. */
  knows(environmentId: string): boolean
  /** Ask a member to run its tools for a session here (`target-wake.ts`). */
  wake(home: string, ...ask: Parameters<MeshTargetWake>): ReturnType<MeshTargetWake>
  sync(): Promise<void>
  refresh(memberKey?: string, home?: string): Promise<MeshRefreshResult[]>
  stop(): void
}

interface HomeLinks {
  meshId: string | undefined
  links: MeshMemberLinks
  observer: MeshHomeObserver | undefined
  asks: MeshTargetWake
  stopCancels: () => void
}

/** This device's own links to the members of every mesh it is in. A mesh joined or left is picked up on the next use. */
export function createOnlineMeshLinks(options: OnlineMeshLinksOptions): OnlineMeshLinks {
  const { nodeHome, observe, pairing, ...shared } = options
  const open = new Map<string, HomeLinks>()
  let stopped = false
  const end = (home: string) => {
    const entry = open.get(home)
    open.delete(home)
    entry?.links.stop()
    entry?.stopCancels()
    entry?.observer?.stop?.()
  }
  const current = (): Map<string, HomeLinks> => {
    if (stopped) return open
    const homes = new Set(onlineMeshHomes(nodeHome))
    for (const home of [...open.keys()]) if (!homes.has(home)) end(home)
    for (const home of homes) {
      const meshId = readMeshDocument(home)?.meshId
      const existing = open.get(home)
      // The managed slot keeps its home when its mesh changes; links and observer belong to one mesh.
      if (existing && existing.meshId !== meshId) end(home)
      else if (existing) {
        existing.observer?.recheck?.()
        continue
      }
      const observer = observe?.(home)
      const links = createMeshMemberLinks({
        ...shared,
        nodeHome: home,
        ...(observer?.onLink ? { onLink: observer.onLink } : {}),
      })
      const link = (environmentId: string) => pairing?.(environmentId, meshId) ?? links.link(environmentId)
      open.set(home, { meshId, links, observer, asks: createMeshTargetWake({ nodeHome: home, link }), stopCancels: keepMeshWakeCancels({ nodeHome: home, link }) })
    }
    return open
  }
  current()
  const timer = setInterval(current, options.intervalMs ?? 30_000)
  timer.unref?.()
  return {
    link(environmentId, home) {
      const entries = [...current()].filter(([id]) => home === undefined || id === home)
      let failure: unknown = unavailable('This device is in no mesh with that member')
      for (const [, { links }] of entries) {
        if (!links.knows(environmentId)) continue
        try { return links.link(environmentId) } catch (err) { failure = err }
      }
      throw failure
    },
    knows: (environmentId) => [...current().values()].some(({ links }) => links.knows(environmentId)),
    wake(home, ...ask) {
      const entry = current().get(home)
      return entry ? entry.asks(...ask) : Promise.reject(unavailable('This device is not in that mesh'))
    },
    async sync() {
      await Promise.all([...current().values()].map(({ links }) => links.sync()))
    },
    async refresh(memberKey, home) {
      const entries = [...current()].filter(([id]) => home === undefined || id === home)
      return (await Promise.all(entries.map(([, { links }]) => links.refresh(memberKey)))).flat()
    },
    stop() {
      stopped = true
      clearInterval(timer)
      for (const home of [...open.keys()]) end(home)
    },
  }
}

/** Every other device of every mesh this one is in, once each: what it offers and grants in any of them. */
export function onlineTargetMembers(nodeHome: string, selfKey: string): MeshTargetMemberView[] {
  const found = new Map<string, MeshTargetMemberView>()
  for (const row of onlineMeshHomes(nodeHome).flatMap((home) => meshTargetMembers(home, selfKey))) {
    const known = found.get(row.key)
    found.set(row.key, known
      ? { ...known, offers: [...new Set([...known.offers, ...row.offers])], grantsCaller: [...new Set([...known.grantsCaller, ...row.grantsCaller])] }
      : row)
  }
  return [...found.values()]
}

/** A member as the target of a session's tool call, in the mesh that lets this device use the most of it. */
export function resolveOnlineMeshTarget(input: Omit<Parameters<typeof resolveMeshTarget>[0], 'wake'> & {
  wake?(home: string, ...ask: Parameters<MeshTargetWake>): ReturnType<MeshTargetWake>
}): MeshTargetResolution | null {
  const { wake, ...rest } = input
  const granted = ({ home, member }: FoundMeshMember) => meshTargetCapabilities(home, member.key).grantsCaller.length
  const homes = findMeshMembers(input.nodeHome, (row) => row.environmentId === input.member || row.key === input.member)
    .sort((left, right) => granted(right) - granted(left))
  for (const { home } of homes) {
    const target = resolveMeshTarget({ ...rest, nodeHome: home, ...(wake ? { wake: (...ask) => wake(home, ...ask) } : {}) })
    if (target) return target
  }
  return null
}

/** The mesh in which this device grants a member the most, when it is in one with it. */
export function meshGrantingMost(nodeHome: string, matches: (member: FoundMeshMember['member']) => boolean): FoundMeshMember | null {
  const granted = ({ home, member }: FoundMeshMember) => effectiveCapabilityGrants(home, member.key).length
  return findMeshMembers(nodeHome, matches).sort((left, right) => granted(right) - granted(left))[0] ?? null
}
