import { callsProviderDirectly } from './route-choice'

/**
 * The direct route to a provider a device holds through other members.
 *
 * A capability held through other members is called one member at a time
 * while that route crosses no relay. Once it crosses one, a call that only
 * reads goes to the provider directly, with the chain as its authority: the
 * device asks the member that granted it the chain for the provider's
 * voucher, presents chain and voucher on its own link to the provider, and
 * presents a newer voucher while it keeps calling.
 *
 * Nothing waits for that. A call goes through the chain until a lease is
 * served, and again whenever the direct call cannot be made: the provider
 * is not reached, a member no longer vouches, the provider does not serve
 * the method, refuses the call or does not answer in time. A call sent both
 * ways only reads.
 *
 * `L` is the device's link to another member and `C` the chain it holds;
 * the device says how each is asked.
 */
export interface MeshDirectRouteOptions<L, C> {
  /** The mesh setting; off sends everything through the chain. */
  enabled(): boolean
  /** Names a chain by its steps: the same steps share one lease. */
  chainId(chain: C): string
  /** The voucher of the member that granted the chain, asked over `through`. Rejects when it does not vouch. */
  vouch(through: L, chain: C): Promise<{ voucher: unknown; countersigns: unknown; relayLegs?: unknown }>
  /** The device's own link to the provider of the chain, opened when there is none. Rejects when it cannot be reached. */
  reach(chain: C): Promise<L>
  /** Relay legs of the transport a link runs over. */
  relayLegs(link: L): number
  /** Present chain and voucher on the provider's link; the answer says how long the chain is served. */
  present(link: L, proof: { chain: C; voucher: unknown; countersigns: unknown }): Promise<{ remainingMs?: unknown }>
  /** How long the direct route is left alone after it was not taken or failed, before the route is looked at again. */
  retryMs?: number
  /** How long the provider is given to answer a read before it is sent through the chain. */
  answerMs?: number
  now?: () => number
  /** Told when the direct route to a provider is first taken. */
  onDirect?(chain: C, legs: { direct: number; chain: number }): void
}

/** A chain served on a link to its provider. */
export interface MeshDirectLease<L> {
  link: L
  presentedAt: number
  until: number
}

export interface MeshDirectRoute<L, C> {
  /**
   * The lease a read for the provider of `chain` is sent on, or null while it
   * goes through `through`. Never waits: the route is looked at behind it.
   */
  leaseFor(chain: C, through: L): MeshDirectLease<L> | null
  /** One read on a lease: to the provider, and through the chain when the provider did not serve it. */
  call<T>(chain: C, lease: MeshDirectLease<L>, direct: () => Promise<T>, through: () => Promise<T>): Promise<T>
  stop(): void
}

/** How often a chain in use is presented again with a newer voucher; one is served for three times as long. */
export const VOUCHER_RENEW_MS = 10_000
const RETRY_MS = 30_000
/** A link that went quiet without closing must not hold a read for the deadline of a call over a link. */
const ANSWER_MS = 8_000
/** A lease is not used this close to its end: the call may arrive after it. */
const MARGIN_MS = 2_000
const MAX_CHAINS = 256

interface ChainState<L> {
  lease: MeshDirectLease<L> | null
  refreshing: Promise<void> | null
  /** The direct route is not tried before this. */
  retryAt: number
}

function codeOf(err: unknown): string {
  const code = (err as { code?: unknown } | null)?.code
  return typeof code === 'string' ? code : ''
}

/** Errors after which the same read is sent through the chain: the provider did not serve it, whatever the reason. */
function fallsBack(err: unknown): boolean {
  const code = codeOf(err)
  if (code === 'not_found') return (err as { details?: { unsupported?: unknown } }).details?.unsupported === true
  // What the provider itself answers about the thing asked for is the answer.
  return code !== 'invalid_argument' && code !== 'conflict' && code !== 'failed_precondition' && code !== 'identity_conflict'
}

export function createMeshDirectRoute<L, C>(options: MeshDirectRouteOptions<L, C>): MeshDirectRoute<L, C> {
  const now = options.now ?? Date.now
  const retryMs = options.retryMs ?? RETRY_MS
  const answerMs = options.answerMs ?? ANSWER_MS
  /** The provider's answer, or a rejection once it has had its time; a late answer is dropped. */
  const answered = <T>(call: Promise<T>): Promise<T> => new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(Object.assign(new Error('The provider did not answer in time'), { code: 'unavailable' })), answerMs)
    ;(timer as { unref?: () => void }).unref?.()
    call.then(resolve, reject).finally(() => clearTimeout(timer))
  })
  const chains = new Map<string, ChainState<L>>()
  let stopped = false

  const stateOf = (chain: C): ChainState<L> => {
    const id = options.chainId(chain)
    let state = chains.get(id)
    if (!state) {
      if (chains.size >= MAX_CHAINS) chains.clear()
      chains.set(id, state = { lease: null, refreshing: null, retryAt: 0 })
    }
    return state
  }
  const leaveAlone = (state: ChainState<L>) => {
    state.lease = null
    state.retryAt = now() + retryMs
  }

  /** Ask for a voucher, choose the route, and present the chain to the provider when the direct route is taken. */
  const refresh = (state: ChainState<L>, chain: C, through: L): Promise<void> => state.refreshing ??= (async () => {
    try {
      const vouched = await options.vouch(through, chain)
      // What a call crosses going from member to member: the device's own link, and what the members behind it say of theirs.
      const chainRelayLegs = options.relayLegs(through) + (typeof vouched.relayLegs === 'number' && vouched.relayLegs > 0 ? vouched.relayLegs : 0)
      if (chainRelayLegs < 1) return leaveAlone(state)
      const link = await options.reach(chain)
      if (stopped) return
      const directRelayLegs = options.relayLegs(link)
      if (!callsProviderDirectly({ chainRelayLegs, directRelayLegs })) return leaveAlone(state)
      const presentedAt = now()
      const served = await options.present(link, { chain, voucher: vouched.voucher, countersigns: vouched.countersigns })
      const remainingMs = typeof served.remainingMs === 'number' && served.remainingMs > 0 ? served.remainingMs : 0
      if (!state.lease) options.onDirect?.(chain, { direct: directRelayLegs, chain: chainRelayLegs })
      state.lease = { link, presentedAt, until: presentedAt + remainingMs }
    } catch {
      leaveAlone(state)
    } finally {
      state.refreshing = null
    }
  })()

  return {
    leaseFor(chain, through) {
      if (stopped || !options.enabled()) return null
      const state = stateOf(chain)
      const at = now()
      const lease = state.lease && at < state.lease.until - MARGIN_MS ? state.lease : null
      // A newer voucher is presented while the chain is in use; with no lease the route is looked at again in a while.
      if (lease ? at - lease.presentedAt >= VOUCHER_RENEW_MS : at >= state.retryAt) void refresh(state, chain, through)
      return lease
    },
    async call(chain, lease, direct, through) {
      let refusal: unknown
      try {
        return await answered(direct())
      } catch (err) {
        // The caller gave the read up: that says nothing of the provider.
        if ((err as { name?: unknown } | null)?.name === 'AbortError' || !fallsBack(err)) throw err
        refusal = err
      }
      const state = stateOf(chain)
      const drop = () => { if (state.lease === lease) leaveAlone(state) }
      // A refusal may be about the call, which the chain refuses too: the lease is given up only when the chain serves it.
      if (codeOf(refusal) !== 'forbidden') drop()
      const answer = await through()
      drop()
      return answer
    },
    stop() {
      stopped = true
      chains.clear()
    },
  }
}
