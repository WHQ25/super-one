import { canonicalJson, type MeshHeldPath } from '@superone/shared/mesh/roster'
import { callsProviderDirectly } from '@superone/shared/mesh/route-choice'
import type { MemberLink } from './member-router'
import { meshStatus } from './store'
import { meshStepId, VOUCHER_RENEW_MS } from './vouchers'

/**
 * Calls this host sends to a provider itself, on a chain it holds.
 *
 * A capability held through other members is called one member at a time
 * while that route crosses no relay. Once it crosses one, a call that only
 * reads goes to the provider directly, with the chain as its authority
 * (`vouchers.ts`): this host asks the member that granted it the chain for
 * the provider's voucher, presents chain and voucher on its own link to the
 * provider, and presents a newer voucher while it keeps calling.
 *
 * Nothing waits for that. A call goes through the chain until a lease is
 * served, and again whenever the direct call cannot be made: the provider
 * is not reached, a member no longer vouches, the provider does not serve
 * the method, refuses the call or does not answer in time. A call sent both
 * ways only reads.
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

const RETRY_MS = 30_000
/** A link that went quiet without closing must not hold a read for the deadline of a call over a link. */
const ANSWER_MS = 8_000
/** A lease is not used this close to its end: the call may arrive after it. */
const MARGIN_MS = 2_000
const MAX_CHAINS = 256

interface Lease {
  link: MemberLink
  presentedAt: number
  until: number
}

interface ChainState {
  lease: Lease | null
  refreshing: Promise<void> | null
  /** The direct route is not tried before this. */
  retryAt: number
}

/** Errors after which the same read is sent through the chain: the provider did not serve it, whatever the reason. */
function fallsBack(err: unknown): boolean {
  const failure = err as { code?: unknown; details?: { unsupported?: unknown } } | null
  const code = typeof failure?.code === 'string' ? failure.code : ''
  if (code === 'not_found') return failure?.details?.unsupported === true
  // What the provider itself answers about the thing asked for is the answer.
  return code !== 'invalid_argument' && code !== 'conflict' && code !== 'failed_precondition' && code !== 'identity_conflict'
}

export function createMeshDirectCalls(options: MeshDirectCallsOptions): MeshDirectCalls {
  const now = options.now ?? Date.now
  const retryMs = options.retryMs ?? RETRY_MS
  const answerMs = options.answerMs ?? ANSWER_MS
  /** The provider's answer, or a rejection once it has had its time; a late answer is dropped. */
  const answered = <T>(call: Promise<T>): Promise<T> => new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(Object.assign(new Error('The provider did not answer in time'), { code: 'unavailable' })), answerMs)
    timer.unref?.()
    call.then(resolve, reject).finally(() => clearTimeout(timer))
  })
  const chains = new Map<string, ChainState>()
  let stopped = false

  const stateOf = (held: MeshHeldPath): ChainState => {
    const id = canonicalJson(held.chain.map(meshStepId))
    let state = chains.get(id)
    if (!state) {
      if (chains.size >= MAX_CHAINS) chains.clear()
      chains.set(id, state = { lease: null, refreshing: null, retryAt: 0 })
    }
    return state
  }

  /** Ask for a voucher, choose the route, and present the chain to the provider when the direct route is taken. */
  const refresh = (state: ChainState, held: MeshHeldPath, through: MemberLink): Promise<void> => state.refreshing ??= (async () => {
    try {
      const provider = meshStatus(options.nodeHome).members?.find((member) => member.key === held.origin)
      if (!provider) throw new Error('the provider is no member')
      const vouched = await through.client.rpc<{ voucher: unknown; countersigns: unknown; relayLegs?: unknown }>('mesh.vouch', { chain: held.chain })
      // What a call crosses going from member to member: this host's own link, and what the members behind it say of theirs.
      const chainRelayLegs = (through.relayLegs ?? 0) + (typeof vouched.relayLegs === 'number' && vouched.relayLegs > 0 ? vouched.relayLegs : 0)
      if (chainRelayLegs < 1) {
        state.lease = null
        state.retryAt = now() + retryMs
        return
      }
      const link = await options.reach(provider.environmentId)
      if (stopped) return
      if (!callsProviderDirectly({ chainRelayLegs, directRelayLegs: link.relayLegs ?? 0 })) {
        state.lease = null
        state.retryAt = now() + retryMs
        return
      }
      const presentedAt = now()
      const served = await link.client.rpc<{ remainingMs?: unknown }>('mesh.chain', { chain: held.chain, voucher: vouched.voucher, countersigns: vouched.countersigns })
      const remainingMs = typeof served.remainingMs === 'number' && served.remainingMs > 0 ? served.remainingMs : 0
      if (!state.lease) options.log?.info(`[mesh-direct] ${held.origin.slice(0, 8)}: calling it directly (${link.relayLegs ?? 0} relay legs, ${chainRelayLegs} through the chain)`)
      state.lease = { link, presentedAt, until: presentedAt + remainingMs }
    } catch {
      state.lease = null
      state.retryAt = now() + retryMs
    } finally {
      state.refreshing = null
    }
  })()

  return {
    linkFor(held, through) {
      if (stopped || !options.enabled() || held.chain.length < 2) return through
      const state = stateOf(held)
      const at = now()
      const lease = state.lease && at < state.lease.until - MARGIN_MS ? state.lease : null
      // A newer voucher is presented while the chain is in use; with no lease the route is looked at again in a while.
      if (lease ? at - lease.presentedAt >= VOUCHER_RENEW_MS : at >= state.retryAt) void refresh(state, held, through)
      if (!lease) return through
      return {
        ...through,
        client: {
          ...through.client,
          rpc: async <T = unknown>(method: string, payload?: unknown, environmentId?: string, commandKey?: string, reported?: readonly string[]): Promise<T> => {
            try {
              return await answered(lease.link.client.rpc<T>(method, payload, environmentId, commandKey, reported))
            } catch (err) {
              if (!fallsBack(err)) throw err
              if (state.lease === lease) {
                state.lease = null
                state.retryAt = now() + retryMs
              }
              return through.client.rpc<T>(method, payload, environmentId, commandKey, reported)
            }
          },
        },
      }
    },
    stop() {
      stopped = true
      chains.clear()
    },
  }
}
