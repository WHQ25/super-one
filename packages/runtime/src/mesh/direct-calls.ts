import { createMeshDirectRoute } from '@superone/shared/mesh/direct-route'
import { canonicalJson, type MeshHeldPath } from '@superone/shared/mesh/roster'
import type { MemberLink } from './member-router'
import { meshStatus } from './store'
import { meshStepId } from './vouchers'

/**
 * Calls this host sends to a provider itself, on a chain it holds: the
 * direct route of `@superone/shared/mesh/direct-route`, over this host's
 * member links. The member that passed the chain on is asked for the
 * voucher (`mesh.vouch`), and chain and voucher are presented to the
 * provider (`mesh.chain`, `vouchers.ts`).
 */
export interface MeshDirectCalls {
  /**
   * The link a read for the provider of `held` leaves over: `through`, the
   * link to the member that passed the chain on, or one that calls the
   * provider itself and falls back to `through`.
   */
  linkFor(held: MeshHeldPath, through: MemberLink): MemberLink
  stop(): void
}

export interface MeshDirectCallsOptions {
  nodeHome: string
  /** The mesh setting; off sends everything through the chain. */
  enabled(): boolean
  /** This host's own link to a member it calls itself, opened when there is none. Rejects when it cannot be reached. */
  reach(environmentId: string): Promise<MemberLink>
  /** How long the direct route is left alone after it was not taken or failed, before the route is looked at again. */
  retryMs?: number
  /** How long the provider is given to answer a read before it is sent through the chain. */
  answerMs?: number
  now?: () => number
  log?: { info(message: string): void }
}

export function createMeshDirectCalls(options: MeshDirectCallsOptions): MeshDirectCalls {
  const route = createMeshDirectRoute<MemberLink, MeshHeldPath>({
    enabled: options.enabled,
    chainId: (held) => canonicalJson(held.chain.map(meshStepId)),
    vouch: (through, held) => through.client.rpc('mesh.vouch', { chain: held.chain }),
    reach: async (held) => {
      const provider = meshStatus(options.nodeHome).members?.find((member) => member.key === held.origin)
      if (!provider) throw new Error('the provider is no member')
      return options.reach(provider.environmentId)
    },
    relayLegs: (link) => link.relayLegs ?? 0,
    present: (link, proof) => link.client.rpc('mesh.chain', { chain: proof.chain.chain, voucher: proof.voucher, countersigns: proof.countersigns }),
    onDirect: (held, legs) => options.log?.info(`[mesh-direct] ${held.origin.slice(0, 8)}: calling it directly (${legs.direct} relay legs, ${legs.chain} through the chain)`),
    ...(options.retryMs !== undefined ? { retryMs: options.retryMs } : {}),
    ...(options.answerMs !== undefined ? { answerMs: options.answerMs } : {}),
    ...(options.now ? { now: options.now } : {}),
  })
  return {
    linkFor(held, through) {
      if (held.chain.length < 2) return through
      const lease = route.leaseFor(held, through)
      if (!lease) return through
      const client = through.client
      // The client may be an object of a class: its other methods are called on it, not copied from it.
      return {
        environmentId: through.environmentId,
        ...(through.relayLegs !== undefined ? { relayLegs: through.relayLegs } : {}),
        client: {
          rpc: <T = unknown>(method: string, payload?: unknown, environmentId?: string, commandKey?: string, reported?: readonly string[]): Promise<T> => route.call(
            held, lease,
            () => lease.link.client.rpc<T>(method, payload, environmentId, commandKey, reported),
            () => client.rpc<T>(method, payload, environmentId, commandKey, reported),
          ),
          subscribeDetail: (input, onUpdate) => client.subscribeDetail(input, onUpdate),
          unsubscribeDetail: (input) => client.unsubscribeDetail(input),
          ...(client.onControlLost ? { onControlLost: (listener) => client.onControlLost!(listener) } : {}),
        },
        follow: (input, handlers) => through.follow(input, handlers),
      }
    },
    stop: () => route.stop(),
  }
}
