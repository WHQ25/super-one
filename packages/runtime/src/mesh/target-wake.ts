import { capabilitiesInEverything } from '@superone/shared/environment'
import { loadOrCreateIdentity } from '../server/identity'
import { watchMeshStepsEnded } from './grant-watch'
import { meshChainFor, meshHeldPaths, meshPeerReport } from './peer-links'
import { meshStatus } from './store'

/**
 * How a session host asks a member to run a session's tool.
 *
 * A member that grants the host the capability itself is asked to connect
 * (`invocation.wake`) when it is not connected, and not asked at all when it
 * is.
 *
 * A member the host holds the capability of only through other members
 * grants the host nothing itself, so it is asked for every action, with the
 * id the action will get. The request goes to the member that passed the
 * capability on, addressed to the provider, and each member of the chain
 * sends it on as it sends any call on (`member-router.ts`): only while the
 * step it passes on stands. The provider takes it from the member that
 * calls it, on what it grants that member, and runs that one action for
 * this host. A member of the chain that took its step back answers
 * `forbidden`; one that is away, `unavailable`.
 *
 * The provider keeps an action it was asked for only a while before it is
 * claimed, so the ask resolves `renew: true` for one: the host asks again,
 * the same way, while the action still waits in its queue.
 */
export interface MeshTargetWakeOptions {
  nodeHome: string
  /** This host's link to a member in this mesh: one it opened with its member key, or its pairing. Throws `unavailable` when there is none. */
  link(environmentId: string): MeshTargetLink
}

export interface MeshTargetLink {
  client: { rpc(method: string, payload?: unknown, environmentId?: string): Promise<unknown> }
}

export type MeshTargetWake = (
  member: { key: string; environmentId: string },
  capability: string,
  ask: { connected: boolean; actionId: string },
) => Promise<{ renew: boolean }>

export const unavailable = (message: string) => Object.assign(new Error(message), { code: 'unavailable' })

export function createMeshTargetWake(options: MeshTargetWakeOptions): MeshTargetWake {
  return async (member, capability, ask) => {
    const { members } = meshStatus(options.nodeHome)
    const granted = meshPeerReport(options.nodeHome, member.key)?.granted ?? []
    const held = granted.includes(capability) ? null : meshChainFor(options.nodeHome, member.key, capability)
    if (!held) {
      if (!ask.connected) await options.link(member.environmentId).client.rpc('invocation.wake', { capability })
      return { renew: false }
    }
    const granter = members?.find((row) => row.key === held.path[held.path.length - 2])
    if (!granter) throw unavailable('the member that passed this capability on is no member of this mesh')
    await options.link(granter.environmentId).client.rpc(
      'invocation.wake',
      { capability, actionId: ask.actionId, connect: !ask.connected },
      member.environmentId,
    )
    return { renew: true }
  }
}

/**
 * Take back what was asked through this host when it stops passing a step
 * on. A provider keeps an action it was asked for a short while to be
 * claimed; a member whose step ended may have asked just before. So this
 * host tells each provider it holds something of, the way a request goes
 * (`invocation.wake { capability, cancel }`, sent on by the members
 * between): drop what came through this host for that member and no run
 * has claimed. `cancel` names the member the step was taken from, or this
 * host when it stops passing to everyone.
 *
 * It is sent once for each provider and each member this host holds it
 * through, under a capability it still holds whole there, since only such
 * a request is sent on. Nothing waits for it and a failure is dropped: an
 * action not claimed in time is refused anyway.
 */
export function keepMeshWakeCancels(options: MeshTargetWakeOptions): () => void {
  return watchMeshStepsEnded(options.nodeHome, (to, origin) => {
    const { members = [] } = meshStatus(options.nodeHome)
    const through = to ?? loadOrCreateIdentity(options.nodeHome).publicKeyFingerprint
    const told = new Set<string>()
    for (const held of meshHeldPaths(options.nodeHome)) {
      if (origin !== null && held.origin !== origin) continue
      if (Object.keys(held.scope ?? {}).length > 0) continue
      const granterKey = held.path[held.path.length - 2]
      const route = `${held.origin}\0${granterKey}`
      if (!granterKey || told.has(route)) continue
      const provider = members.find((row) => row.key === held.origin)
      const granter = members.find((row) => row.key === granterKey)
      const capability = held.capability === '*' ? capabilitiesInEverything()[0] : held.capability
      if (!provider || !granter || !capability) continue
      told.add(route)
      try {
        void options.link(granter.environmentId).client
          .rpc('invocation.wake', { capability, cancel: through }, provider.environmentId)
          .catch(() => {})
      } catch {
        // No link to that member now.
      }
    }
  })
}
