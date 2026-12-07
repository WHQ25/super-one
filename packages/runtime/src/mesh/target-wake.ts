import { meshChainFor, meshPeerReport } from './peer-links'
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
 */
export interface MeshTargetWakeOptions {
  nodeHome: string
  /** This host's link to a member: one it opened with its member key, or its pairing. Throws `unavailable` when there is none. */
  link(environmentId: string): MeshTargetLink
}

export interface MeshTargetLink {
  client: { rpc(method: string, payload?: unknown, environmentId?: string): Promise<unknown> }
}

export type MeshTargetWake = (
  member: { key: string; environmentId: string },
  capability: string,
  ask: { connected: boolean; actionId: string },
) => Promise<void>

const unavailable = (message: string) => Object.assign(new Error(message), { code: 'unavailable' })

export function createMeshTargetWake(options: MeshTargetWakeOptions): MeshTargetWake {
  return async (member, capability, ask) => {
    const granted = meshPeerReport(options.nodeHome, member.key)?.granted ?? []
    const held = granted.includes(capability) ? null : meshChainFor(options.nodeHome, member.key, capability)
    if (!held) {
      if (!ask.connected) await options.link(member.environmentId).client.rpc('invocation.wake', { capability })
      return
    }
    const granter = meshStatus(options.nodeHome).members?.find((row) => row.key === held.path[held.path.length - 2])
    if (!granter) throw unavailable('the member that passed this capability on is no member of this mesh')
    await options.link(granter.environmentId).client.rpc(
      'invocation.wake',
      { capability, actionId: ask.actionId, connect: !ask.connected },
      member.environmentId,
    )
  }
}
