import type { NodeSocket } from '../server/node-socket'
import { createMeshRelayOwner, RelayNodeHost } from '../server/relay-node-link'
import { loadOrCreateIdentity } from '../server/identity'
import { meshStatus } from './store'

/** The relay this device serves its mesh room on: the relay route on its own roster entry. */
export function ownMeshRelayRoute(nodeHome: string): string {
  const status = meshStatus(nodeHome)
  const self = loadOrCreateIdentity(nodeHome).publicKeyFingerprint
  const routes = status.members?.find((member) => member.key === self)?.routes ?? []
  return routes.find((route) => /^(wss?|https?):\/\//i.test(route.url))?.url ?? ''
}

/**
 * Keep this node's mesh relay room open while it is in a mesh whose entry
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
  let host: RelayNodeHost | null = null
  let relayUrl = ''
  const check = () => {
    let next = ''
    try {
      next = opts.enabled() ? ownMeshRelayRoute(opts.nodeHome) : ''
    } catch {
      // unreadable mesh state: treat as no relay route
    }
    if (next === relayUrl) return
    host?.stop()
    host = null
    relayUrl = next
    if (!next) return
    const owner = createMeshRelayOwner(opts.identity)
    host = new RelayNodeHost({
      relayUrl: next,
      roomId: owner.roomId,
      meshOwner: owner.meshOwner,
      onSocket: opts.onSocket,
      onWebhookRequest: opts.onWebhookRequest,
      onWebhookSynced: opts.onWebhookSynced,
      onStatus: opts.onStatus,
      log: opts.log,
    })
    host.start()
  }
  check()
  const timer = setInterval(check, opts.intervalMs ?? 15_000)
  timer.unref?.()
  return {
    stop() {
      clearInterval(timer)
      host?.stop()
      host = null
      relayUrl = ''
    },
    sendWebhookSync(hookIds) {
      return host?.sendWebhookSync(hookIds) ?? false
    },
    getRelayContext() {
      if (!relayUrl) return null
      return { relayUrl, connected: Boolean(host?.connected) }
    },
  }
}
