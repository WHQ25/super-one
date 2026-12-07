import { canonicalJson, type MeshHeldPath } from '@superone/shared/mesh/roster'
import { meshChainFor, meshPeerReport } from './peer-links'
import { meshStatus } from './store'
import { meshStepId, VOUCHER_RENEW_MS, type MeshUpstream } from './vouchers'

/**
 * How a session host asks a member to run a session's tool.
 *
 * A member that grants the host the capability itself is asked to connect
 * (`invocation.wake`) when it is not connected, and not asked at all when it
 * is.
 *
 * A member the host holds the capability of only through other members
 * grants the host nothing itself. The host shows it the signed chain with a
 * fresh voucher (`mesh.chain`, `vouchers.ts`) on its own link, before the
 * wake and again before a later action once the last voucher is older than
 * the time a consumer presents a newer one. The provider then connects, and
 * runs a tool, only while that chain stands: a member of the chain that
 * withdraws stops the next action there, and the host learns of it when the
 * voucher is refused.
 */
export interface MeshTargetWakeOptions {
  nodeHome: string
  /** This host's own link to a member, on a mesh channel it opened with its member key. Rejects when the member cannot be reached. */
  reach(environmentId: string): Promise<MeshTargetLink>
  /** This host's link to the member that passed it a chain, for the voucher. */
  upstream: MeshUpstream
  now?: () => number
}

/** A link to a member, as the host's member links keep one: the same object for as long as its connection lives. */
export interface MeshTargetLink {
  client: { rpc(method: string, payload?: unknown): Promise<unknown> }
}

export type MeshTargetWake = (member: { key: string; environmentId: string }, capability: string, connected: boolean) => Promise<void>

const coded = (code: string, message: string) => Object.assign(new Error(message), { code })

export function createMeshTargetWake(options: MeshTargetWakeOptions): MeshTargetWake {
  const now = options.now ?? Date.now
  /** The link each chain was last presented on, and when: a voucher is presented again on a new link or once it is old. */
  const presented = new Map<string, { link: MeshTargetLink; at: number }>()

  const present = async (held: MeshHeldPath, link: MeshTargetLink) => {
    const id = canonicalJson(held.chain.map(meshStepId))
    const last = presented.get(id)
    if (last?.link === link && now() - last.at < VOUCHER_RENEW_MS) return
    const granter = meshStatus(options.nodeHome).members?.find((row) => row.key === held.path[held.path.length - 2])
    const through = granter ? await options.upstream(granter) : null
    if (!through) throw coded('unavailable', 'the member that passed this capability on is not connected')
    const vouched = await through.rpc('mesh.vouch', { chain: held.chain }) as { voucher?: unknown; countersigns?: unknown }
    const at = now()
    await link.client.rpc('mesh.chain', { chain: held.chain, voucher: vouched.voucher, countersigns: vouched.countersigns })
    if (presented.size >= 256) presented.clear()
    presented.set(id, { link, at })
  }

  return async (member, capability, connected) => {
    const granted = meshPeerReport(options.nodeHome, member.key)?.granted ?? []
    const held = granted.includes(capability) ? null : meshChainFor(options.nodeHome, member.key, capability)
    if (!held && connected) return
    const link = await options.reach(member.environmentId)
    if (held) await present(held, link)
    if (!connected) await link.client.rpc('invocation.wake', { capability })
  }
}
