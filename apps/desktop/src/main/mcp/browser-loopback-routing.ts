import { isLoopbackUrl } from '@superone/shared/environment/loopback-tunnel'
import { currentHostActionConnection } from './artifact-registry'

export type LocalhostChoice = 'session' | 'desktop'

/**
 * Whose `localhost` an agent's tab means. Only a session on a remote node has
 * a choice: its own machine, reached through the loopback tunnel, or this
 * desktop. Left to the default, a loopback URL goes to the session's machine —
 * the dev server the agent just started is there — and any other URL leaves
 * the tab where it is, so the profile's sign-ins keep working.
 *
 * `loopbackConnectionId` is what the renderer applies: a connection id, `null`
 * for this desktop, absent to keep the tab's target.
 */
export async function loopbackRouting(
  localhost: LocalhostChoice | undefined,
  url: string | null,
): Promise<{ loopbackConnectionId?: string | null; note?: string; error?: string }> {
  const connectionId = currentHostActionConnection()
  if (!connectionId) return {}
  if (localhost === 'desktop') return { loopbackConnectionId: null }
  const loopbackUrl = url != null && isLoopbackUrl(url)
  if (localhost !== 'session' && !loopbackUrl) return {}
  const { getEnvironmentHost } = await import('../environment/environment-host')
  if (getEnvironmentHost().servesLoopbackTunnel(connectionId)) return { loopbackConnectionId: connectionId }
  const unavailable = 'This session\'s machine does not offer the loopback tunnel (SuperOne on it is too old, or the tunnel is switched off there)'
  if (localhost === 'session') return { error: `${unavailable}. Its localhost cannot be opened in the browser.` }
  return { note: `${unavailable}, so localhost in this tab is the user's desktop, not the machine you run on.` }
}

/** How a tab's target reads to the agent; nothing to say for a desktop session on its own machine. */
export function localhostOf(loopbackConnectionId: string | null | undefined): { localhost?: 'session' | 'desktop' | 'other-node' } {
  const connectionId = currentHostActionConnection()
  if (!loopbackConnectionId) return connectionId ? { localhost: 'desktop' } : {}
  return { localhost: loopbackConnectionId === connectionId ? 'session' : 'other-node' }
}

/** A renderer result with its internal target id replaced by what the agent can act on. */
export function withLocalhost<T extends { loopbackConnectionId?: string | null }>(result: T): Omit<T, 'loopbackConnectionId'> & { localhost?: string } {
  const { loopbackConnectionId, ...rest } = result
  return { ...rest, ...localhostOf(loopbackConnectionId) }
}
