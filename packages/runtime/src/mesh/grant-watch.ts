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
