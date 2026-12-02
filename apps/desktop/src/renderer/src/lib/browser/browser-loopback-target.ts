import { useEffect, useState } from 'react'
import type { EnvironmentListItem } from '@superone/shared/environment'
import { isLoopbackUrl } from '@superone/shared/environment/loopback-tunnel'
import { parseRemoteSessionKey } from '@superone/shared/remote-resource-key'
import { getCachedEnvironmentItems, loadEnvironmentItems, subscribeEnvironmentList } from '@/lib/environment-list'

/**
 * Whose `localhost` a built-in browser tab means. A tab either targets this
 * desktop or one remote node (`BrowserTabState.loopbackConnectionId`); the
 * node's loopback ports reach the tab through the loopback tunnel.
 */

/** A node the user can point a tab's `localhost` at. */
export interface LoopbackTargetOption {
  connectionId: string
  label: string
  connected: boolean
}

/** Remote nodes that offer the loopback tunnel, whatever their connection state. */
export function loopbackTargetOptions(items: readonly EnvironmentListItem[]): LoopbackTargetOption[] {
  return items
    .filter((item) => item.kind === 'remote' && item.capabilities?.loopbackTunnelV1 === true)
    .map((item) => ({ connectionId: item.connectionId, label: item.label, connected: item.state === 'connected' }))
}

/**
 * The target of a tab opened without an explicit one. A loopback URL opened
 * from a remote session means that session's machine: the dev server the agent
 * just started is there, not here. Any other URL stays on this desktop, so the
 * user's sign-ins in the profile's own partition keep working. A node that
 * does not offer the tunnel, or whose capabilities are not known yet, also
 * stays here.
 */
export function defaultLoopbackTarget(url: string, owner: string | null, items: readonly EnvironmentListItem[] | null): string | null {
  if (!owner || !items || !isLoopbackUrl(url)) return null
  const connectionId = parseRemoteSessionKey(owner)?.connectionId
  if (!connectionId) return null
  return loopbackTargetOptions(items).some((option) => option.connectionId === connectionId) ? connectionId : null
}

/** The nodes a tab can target, kept current with the environment list. */
export function useLoopbackTargetOptions(): LoopbackTargetOption[] {
  const [options, setOptions] = useState<LoopbackTargetOption[]>(() => loopbackTargetOptions(getCachedEnvironmentItems() ?? []))
  useEffect(() => {
    let cancelled = false
    const read = () => {
      void loadEnvironmentItems().then((items) => {
        if (!cancelled) setOptions(loopbackTargetOptions(items))
      }).catch(() => {})
    }
    const unsubscribe = subscribeEnvironmentList(read)
    read()
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [])
  return options
}

/** Whether the loopback target icon should be shown in the address bar for this tab/URL. */
export function shouldShowLoopbackTarget(
  current: string | null,
  options: readonly LoopbackTargetOption[],
  url: string,
): boolean {
  return current != null || (options.length > 0 && isLoopbackUrl(url))
}
