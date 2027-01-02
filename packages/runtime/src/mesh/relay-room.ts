import type { NodeSocket } from '../server/node-socket'
import { createMeshRelayOwner, RelayNodeHost } from '../server/relay-node-link'
import { loadOrCreateIdentity } from '../server/identity'
import { onlineMeshHomes } from './homes'
import { relayRouteId } from './route-hints'
import { meshStatus } from './store'

/** The relays this device serves its mesh room on: the one its roster entry names in each mesh it is in. */
export function ownMeshRelayRoutes(nodeHome: string): string[] {
  const self = loadOrCreateIdentity(nodeHome).publicKeyFingerprint
  const relays = new Map<string, string>()
  for (const home of onlineMeshHomes(nodeHome)) {
    const routes = meshStatus(home).members?.find((member) => member.key === self)?.routes ?? []
    const url = routes.find((route) => relayRouteId(route.url))?.url
    const id = url && relayRouteId(url)
    if (id && !relays.has(id)) relays.set(id, url)
  }
  return [...relays.values()]
}

/**
 * Keep this node's mesh relay room open on each relay while it is in a mesh whose entry
 * names a relay, so members reach it with one relay leg instead of through
 * the desktop that added it. A join made by
 * another process is picked up on the next check.
 */
export function keepMeshRelayRoom(opts: {
  nodeHome: string
  identity: { publicKeyPem: string; privateKeyPem: string }
  enabled: () => boolean
  onSocket: (socket: NodeSocket) => void
  onWebhookRequest?: (frame: Record<string, unknown>) => Promise<Record<string, unknown> | null>
  onWebhookSynced?: (tokens: Record<string, string>) => void
  onStatus?: (connected: boolean) => void
  log?: { info: (message: string) => void; warn: (message: string) => void }
  intervalMs?: number
}): {
  stop(): void
  sendWebhookSync(hookIds: readonly string[]): boolean
  getRelayContext(): { relayUrl: string; connected: boolean } | null
} {
  const hosts = new Map<string, RelayNodeHost>()
  /** Webhooks are served on one relay: the first. */
  const first = () => hosts.entries().next().value
  let serving: string | undefined
  const check = () => {
    let wanted: string[] = []
    try {
      wanted = opts.enabled() ? ownMeshRelayRoutes(opts.nodeHome) : []
    } catch {
      // unreadable mesh state: treat as no relay route
    }
    for (const [relayUrl, host] of [...hosts]) {
      if (wanted.includes(relayUrl)) continue
      hosts.delete(relayUrl)
      host.stop()
    }
    for (const relayUrl of wanted) {
      if (hosts.has(relayUrl)) continue
      const owner = createMeshRelayOwner(opts.identity)
      const host = new RelayNodeHost({
        relayUrl,
        roomId: owner.roomId,
        meshOwner: owner.meshOwner,
        onSocket: opts.onSocket,
        onWebhookRequest: opts.onWebhookRequest,
        onWebhookSynced: opts.onWebhookSynced,
        onStatus: (connected) => { if (first()?.[0] === relayUrl) opts.onStatus?.(connected) },
        log: opts.log,
      })
      hosts.set(relayUrl, host)
      host.start()
    }
    const next = first()
    if (next?.[0] === serving) return
    serving = next?.[0]
    // It may have connected while another relay served the webhooks, which was not told then.
    if (next?.[1].connected) opts.onStatus?.(true)
  }
  check()
  const timer = setInterval(check, opts.intervalMs ?? 15_000)
  timer.unref?.()
  return {
    stop() {
      clearInterval(timer)
      for (const host of hosts.values()) host.stop()
      hosts.clear()
    },
    sendWebhookSync(hookIds) {
      return first()?.[1].sendWebhookSync(hookIds) ?? false
    },
    getRelayContext() {
      const serving = first()
      return serving ? { relayUrl: serving[0], connected: serving[1].connected } : null
    },
  }
}
