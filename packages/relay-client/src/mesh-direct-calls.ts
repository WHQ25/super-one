import { capabilityOf, chainServesCall } from '@superone/shared/environment/capability-registry'
import { createMeshDirectRoute } from '@superone/shared/mesh/direct-route'
import { canonicalJson, type MeshDelegation } from '@superone/shared/mesh/roster'
import type { PhoneRpcOptions } from './phone-protocol'

/**
 * Reads this phone sends to a provider itself.
 *
 * A capability the desktop it is connected to passed on from another member
 * is called through that desktop. Once that route crosses a relay, a call
 * that only reads goes to the provider on the phone's own connection, with
 * the signed chain as its authority (`@superone/shared/mesh/direct-route`):
 * the desktop is asked for the chains it offers this phone and for the
 * provider's voucher, and the provider is dialed by the relay room its roster
 * entry names.
 *
 * Everything else stays with the desktop: calls that change state, streams
 * and control, and every read while no chain is served. A read never waits
 * for the direct route.
 */

/** One call of the connection's client. */
export interface PhoneCall {
  method: string
  payload: unknown
  options: PhoneRpcOptions
}

/** This phone's link to a member: its calls, and how many relay legs they cross. */
export interface PhoneMemberLink {
  rpc<T = unknown>(method: string, payload?: unknown, options?: PhoneRpcOptions): Promise<T>
  relayLegs(): number
}

/** A member this phone dials itself, as its roster entry names it. */
export interface PhoneMeshProvider {
  key: string
  publicKey: string
  environmentId: string
  /** The relay its entry names, when it names one. */
  relayUrl?: string
}

export interface PhoneDialedLink extends PhoneMemberLink {
  /** False once the connection is gone. */
  open(): boolean
  close(): void
}

export interface PhoneDirectCallsOptions {
  /** The mesh this phone is a member of while the mesh setting is on, else null. */
  meshId(): Promise<string | null>
  /** The connection the phone is on, and the environment it reaches there. */
  active: PhoneMemberLink & { environmentId(): string | null }
  /** Opens this phone's own connection to a member. Rejects when it cannot be reached. */
  dial(meshId: string, provider: PhoneMeshProvider): Promise<PhoneDialedLink>
  /** The member key a public key stands for, so an entry cannot name another member's key. */
  keyOf(publicKeyHex: string): string | null
  /** How long the chains the desktop offers are used before it is asked again. */
  chainsMs?: number
  /** How long a connection to a provider is kept after its last read. */
  keepMs?: number
  retryMs?: number
  answerMs?: number
  now?: () => number
}

export interface PhoneDirectCalls {
  /** Sends a call to the provider itself when a chain is served there, else with `send`, the call over the phone's connection. */
  route<T>(call: PhoneCall, send: () => Promise<T>): Promise<T>
  stop(): void
}

interface Held {
  meshId: string
  capability: string
  chain: MeshDelegation[]
  provider: PhoneMeshProvider
}

const CHAINS_MS = 60_000
const KEEP_MS = 2 * 60_000
/** A member that could not be dialed is left alone this long, twice as long after each failure, up to the cap. */
const REDIAL_MS = 60_000
const REDIAL_CAP_MS = 10 * 60_000
/** Streams the desktop opened for this phone are closed where they were opened. */
const WITH_THE_DESKTOP: ReadonlySet<string> = new Set(['topic.unsubscribe', 'session.unsubscribeDetail'])

function text(value: unknown): string {
  return typeof value === 'string' ? value.toLowerCase() : ''
}

/** The chains of at least two steps the desktop offers, each with the roster entry of its provider. */
function heldChains(meshId: string, roster: unknown, offers: unknown, keyOf: PhoneDirectCallsOptions['keyOf']): Held[] {
  const status = (roster ?? {}) as { inMesh?: unknown; meshId?: unknown; members?: unknown }
  if (status.inMesh === false || text(status.meshId) !== meshId.toLowerCase() || !Array.isArray(status.members)) return []
  const providers = new Map<string, PhoneMeshProvider>()
  for (const raw of status.members as Array<Record<string, unknown> | null>) {
    const key = text(raw?.key)
    const publicKey = text(raw?.publicKey)
    if (!key || !publicKey || typeof raw?.environmentId !== 'string' || keyOf(publicKey) !== key) continue
    const route = Array.isArray(raw.routes) ? (raw.routes as Array<{ url?: unknown } | null>).find((hint) => typeof hint?.url === 'string') : undefined
    providers.set(key, { key, publicKey, environmentId: raw.environmentId, ...(route ? { relayUrl: route.url as string } : {}) })
  }
  const chains = (offers as { host?: { chains?: unknown } } | null)?.host?.chains
  const held: Held[] = []
  for (const chain of Array.isArray(chains) ? chains as unknown[] : []) {
    if (!Array.isArray(chain) || chain.length < 2) continue
    const steps = chain as MeshDelegation[]
    if (!steps.every((step) => step && typeof step === 'object' && typeof step.from === 'string' && typeof step.to === 'string' && typeof step.capability === 'string')) continue
    const provider = providers.get(text(steps[0]!.from))
    if (provider) held.push({ meshId, capability: steps[steps.length - 1]!.capability, chain: steps, provider })
  }
  return held
}

export function createPhoneDirectCalls(options: PhoneDirectCallsOptions): PhoneDirectCalls {
  const now = options.now ?? Date.now
  const chainsMs = options.chainsMs ?? CHAINS_MS
  const keepMs = options.keepMs ?? KEEP_MS
  let held: Held[] = []
  let loadedAt = Number.NEGATIVE_INFINITY
  let loading: Promise<void> | null = null
  let stopped = false
  const links = new Map<string, { link: PhoneDialedLink; usedAt: number }>()
  /** Members that could not be dialed: a member that serves no phone, or is away, is not dialed for every read. */
  const undialed = new Map<string, { failures: number; retryAt: number }>()

  const load = (): Promise<void> => loading ??= (async () => {
    try {
      const meshId = await options.meshId()
      held = meshId
        ? heldChains(meshId, ...await Promise.all([options.active.rpc('mesh.roster', {}), options.active.rpc('mesh.offers', {})]), options.keyOf)
        : []
    } catch {
      held = []
    } finally {
      loadedAt = now()
      loading = null
    }
  })()

  let sweep: ReturnType<typeof setTimeout> | null = null
  /** Closes the connections no read used for a while, and looks again while any is kept. */
  const closeIdle = () => {
    if (sweep) clearTimeout(sweep)
    sweep = null
    for (const [key, entry] of links) {
      if (entry.link.open() && now() - entry.usedAt < keepMs) continue
      links.delete(key)
      entry.link.close()
    }
    if (links.size > 0) sweep = setTimeout(closeIdle, keepMs)
  }

  const route = createMeshDirectRoute<PhoneMemberLink, Held>({
    enabled: () => !stopped,
    chainId: (chain) => canonicalJson(chain.chain.map((step) => [step.from, step.to, step.capability, step.scope ?? null])),
    vouch: (through, chain) => through.rpc('mesh.vouch', { chain: chain.chain }),
    reach: async (chain) => {
      const kept = links.get(chain.provider.key)
      if (kept?.link.open()) return kept.link
      const failed = undialed.get(chain.provider.key)
      if (failed && now() < failed.retryAt) throw new Error('not dialed again yet')
      const link = await options.dial(chain.meshId, chain.provider).catch((error: unknown) => {
        const failures = (failed?.failures ?? 0) + 1
        undialed.set(chain.provider.key, { failures, retryAt: now() + Math.min(REDIAL_MS * 2 ** (failures - 1), REDIAL_CAP_MS) })
        throw error
      })
      undialed.delete(chain.provider.key)
      if (stopped) {
        link.close()
        throw new Error('stopped')
      }
      links.get(chain.provider.key)?.link.close()
      links.set(chain.provider.key, { link, usedAt: now() })
      closeIdle()
      return link
    },
    relayLegs: (link) => link.relayLegs(),
    present: (link, proof) => link.rpc('mesh.chain', { chain: proof.chain.chain, voucher: proof.voucher, countersigns: proof.countersigns }),
    ...(options.retryMs !== undefined ? { retryMs: options.retryMs } : {}),
    ...(options.answerMs !== undefined ? { answerMs: options.answerMs } : {}),
    now,
  })

  return {
    route(call, send) {
      const environmentId = call.options.environmentId
      if (stopped || !environmentId || environmentId === options.active.environmentId()) return send()
      if (WITH_THE_DESKTOP.has(call.method) || !chainServesCall(call.method, call.payload)) return send()
      if (now() - loadedAt >= chainsMs) void load()
      const capability = capabilityOf(call.method)?.capability
      const chain = held.find((entry) => entry.provider.environmentId === environmentId && entry.capability === capability)
      if (!chain) return send()
      // A provider that could not be dialed is not asked about either: a voucher costs every member of the chain a signature.
      const failed = undialed.get(chain.provider.key)
      if (failed && now() < failed.retryAt) return send()
      const lease = route.leaseFor(chain, options.active)
      if (!lease) return send()
      const kept = links.get(chain.provider.key)
      if (kept) kept.usedAt = now()
      return route.call(chain, lease, () => lease.link.rpc(call.method, call.payload, call.options), send)
    },
    stop() {
      stopped = true
      route.stop()
      if (sweep) clearTimeout(sweep)
      sweep = null
      for (const entry of links.values()) entry.link.close()
      links.clear()
      undialed.clear()
      held = []
    },
  }
}
