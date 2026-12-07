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

/** End every live stream held through this member's grants. */
export function notifyMeshGrantsRevoked(nodeHome: string, fingerprint: string, reason = 'grant revoked'): void {
  const set = watches.get(watchKey(nodeHome, fingerprint))
  if (!set) return
  for (const fail of [...set]) fail(reason)
}

/** End the live streams of every member of this node, as when a capability is switched off for all. */
export function notifyAllMeshGrantsRevoked(nodeHome: string, reason = 'grant revoked'): void {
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

export function notifyMeshOffersChanged(nodeHome: string, except?: string): void {
  for (const changed of [...offerWatches.get(nodeHome) ?? []]) {
    try {
      changed(except)
    } catch {
      // one listener must not keep the others from hearing
    }
  }
}
