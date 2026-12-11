import type { SupervisorSnapshot } from '@superone/shared/environment'

/** A status listener that calls `listener` only when a machine becomes reachable or stops being reachable. */
export function reachabilityChanges(listener: () => void): (snapshot: SupervisorSnapshot) => void {
  const reachable = new Map<string, boolean>()
  return (snapshot) => {
    const connected = snapshot.state === 'connected'
    if ((reachable.get(snapshot.connectionId) ?? false) === connected) return
    reachable.set(snapshot.connectionId, connected)
    listener()
  }
}
