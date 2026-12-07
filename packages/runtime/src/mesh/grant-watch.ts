/** Live mesh connections told when a member's grants are taken away. */
const watches = new Map<string, Set<(reason: string) => void>>()

function watchKey(nodeHome: string, fingerprint: string): string {
  return `${nodeHome}\0${fingerprint}`
}

/** Register one connection. The returned function detaches it. */
export function watchMeshGrants(nodeHome: string, fingerprint: string, fail: (reason: string) => void): () => void {
  const key = watchKey(nodeHome, fingerprint)
  const set = watches.get(key) ?? new Set()
  set.add(fail)
  watches.set(key, set)
  return () => {
    set.delete(fail)
    if (set.size === 0) watches.delete(key)
  }
}

/**
 * Routes of one member through this device: the calls and streams it reaches
 * another member's capabilities with. They are told which provider's step
 * ended; null is every provider, as when the member's own grants change.
 */
const stepWatches = new Map<string, Set<(origin: string | null, reason: string) => void>>()

/** Register one route. The returned function detaches it. */
export function watchMeshSteps(nodeHome: string, fingerprint: string, revoked: (origin: string | null, reason: string) => void): () => void {
  const key = watchKey(nodeHome, fingerprint)
  const set = stepWatches.get(key) ?? new Set()
  set.add(revoked)
  stepWatches.set(key, set)
  return () => {
    set.delete(revoked)
    if (set.size === 0) stepWatches.delete(key)
  }
}

/**
 * Told whenever this device stops passing something on: to one member or to
 * every one (`to` null), from one provider or from every one (`origin`
 * null). Unlike the route watches it is told with no route open, since a
 * member that calls the provider itself has none through this device.
 */
const withdrawalWatches = new Map<string, Set<(to: string | null, origin: string | null) => void>>()

/** Register one listener. The returned function detaches it. */
export function watchMeshStepWithdrawals(nodeHome: string, withdrawn: (to: string | null, origin: string | null) => void): () => void {
  const set = withdrawalWatches.get(nodeHome) ?? new Set()
  set.add(withdrawn)
  withdrawalWatches.set(nodeHome, set)
  return () => {
    set.delete(withdrawn)
    if (set.size === 0) withdrawalWatches.delete(nodeHome)
  }
}

function notifyWithdrawn(nodeHome: string, to: string | null, origin: string | null): void {
  for (const withdrawn of [...withdrawalWatches.get(nodeHome) ?? []]) withdrawn(to, origin)
}

/** End what a member reaches through this device from one provider (null: from every provider). Its connection stays. */
export function notifyMeshStepsRevoked(nodeHome: string, fingerprint: string, origin: string | null, reason = 'grant revoked'): void {
  for (const revoked of [...stepWatches.get(watchKey(nodeHome, fingerprint)) ?? []]) revoked(origin, reason)
  notifyWithdrawn(nodeHome, fingerprint, origin)
}

/** End what every member reaches through this device from one provider (null: from every provider). */
export function notifyAllMeshStepsRevoked(nodeHome: string, origin: string | null, reason = 'grant revoked'): void {
  notifyWithdrawn(nodeHome, null, origin)
  const prefix = `${nodeHome}\0`
  for (const [key, set] of [...stepWatches]) {
    if (!key.startsWith(prefix)) continue
    for (const revoked of [...set]) revoked(origin, reason)
  }
}

/** End every live stream held through this member's grants, on this device and through it. */
export function notifyMeshGrantsRevoked(nodeHome: string, fingerprint: string, reason = 'grant revoked'): void {
  notifyMeshStepsRevoked(nodeHome, fingerprint, null, reason)
  const set = watches.get(watchKey(nodeHome, fingerprint))
  if (!set) return
  for (const fail of [...set]) fail(reason)
}

/** End the live streams of every member of this node, as when a capability is switched off for all. */
export function notifyAllMeshGrantsRevoked(nodeHome: string, reason = 'grant revoked'): void {
  notifyAllMeshStepsRevoked(nodeHome, null, reason)
  const prefix = `${nodeHome}\0`
  for (const [key, set] of [...watches]) {
    if (!key.startsWith(prefix)) continue
    for (const fail of [...set]) fail(reason)
  }
}

/**
 * Told when what this device offers its peers may have changed: a grant, a
 * limit, or a capability it holds from another member. `except` is the member
 * whose own report caused the change; what it is offered did not change.
 */
const offerWatches = new Map<string, Set<(except?: string) => void>>()

/** Register one listener. The returned function detaches it. */
export function watchMeshOffers(nodeHome: string, changed: (except?: string) => void): () => void {
  const set = offerWatches.get(nodeHome) ?? new Set()
  set.add(changed)
  offerWatches.set(nodeHome, set)
  return () => {
    set.delete(changed)
    if (set.size === 0) offerWatches.delete(nodeHome)
  }
}

/**
 * How long further changes are gathered after one was told. Every listener
 * answers by exchanging with each of its peers, and a member's report can
 * be what changed, so a burst is told as its first change and one more for
 * the rest, not once each.
 */
const OFFERS_GATHER_MS = 500
const gathering = new Map<string, { timer: ReturnType<typeof setTimeout>; rest: { except: string | undefined } | null }>()

export function notifyMeshOffersChanged(nodeHome: string, except?: string): void {
  const open = gathering.get(nodeHome)
  if (open) {
    // A member is left out only when every change gathered leaves it out.
    open.rest = open.rest && open.rest.except !== except ? { except: undefined } : { except }
    return
  }
  const timer = setTimeout(() => {
    const rest = gathering.get(nodeHome)?.rest
    gathering.delete(nodeHome)
    if (rest) notifyMeshOffersChanged(nodeHome, rest.except)
  }, OFFERS_GATHER_MS)
  timer.unref?.()
  gathering.set(nodeHome, { timer, rest: null })
  for (const changed of [...offerWatches.get(nodeHome) ?? []]) {
    try {
      changed(except)
    } catch {
      // one listener must not keep the others from hearing
    }
  }
}

/** Test seam: forget the changes being gathered. */
export function resetMeshOfferNoticesForTests(): void {
  for (const open of gathering.values()) clearTimeout(open.timer)
  gathering.clear()
}
