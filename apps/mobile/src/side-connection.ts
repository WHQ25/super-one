import { hostLinkOf, loadPairings, type Kv, type MobileIdentity, type OpenSocket, type RelayClient, type SavedPairing } from '@superone/relay-client'
import type { LanAddress } from './device-discovery'
import { createMobileRelayConnection } from './mobile-relay-connection'
import { addPhoneMeshTargets, storedPhoneMeshCredential } from './mesh-channel'
import type { PhoneDialedLink, PhoneMeshProvider } from '@superone/relay-client/mesh-direct-calls'

export type SideConnection = ReturnType<typeof createMobileRelayConnection>

/**
 * A connection to a saved desktop next to the active one, for a short task
 * (resolving a session link, carrying a desktop pairing). It never restores,
 * reports status or reconnects the visible session.
 */
export function createSideConnection(opts: {
  pairing: SavedPairing
  identity: MobileIdentity
  resolveLan: (pairingId: string) => Promise<LanAddress | null>
  onEvents?: (events: unknown[], epoch: number) => void
  /** Where this phone keeps its mesh credential; absent dials with the pairing key. */
  meshKv?: Kv
}): SideConnection {
  const link = hostLinkOf(opts.pairing)
  if (!link) throw new Error('Pair this desktop again first')
  return createMobileRelayConnection({
    endpoint: { relayUrl: opts.pairing.relayUrl, link, identity: opts.identity },
    onEvents: opts.onEvents ?? (() => {}), onTerminal: () => {}, restore: async () => 0, currentEpoch: () => 0,
    onConnection: () => {}, onStatus: () => {}, onShutdown: () => {}, onKicked: () => {},
    resolveLan: () => opts.resolveLan(opts.pairing.id), suppressDisconnect: () => true,
    ...(opts.meshKv ? { meshChannel: () => storedPhoneMeshCredential(opts.meshKv!, link, opts.pairing.desktopDeviceId ?? opts.pairing.id) } : {}),
  })
}

export function closeSideConnection(connection: SideConnection): void {
  connection.reconnectController.cancel()
  connection.client.disconnect()
}

/**
 * Send one command to a saved desktop: over the active connection when it is
 * that desktop, otherwise over a side connection opened for it.
 */
export async function requestSavedDesktop(opts: {
  pairing: SavedPairing
  identity: MobileIdentity
  resolveLan: (pairingId: string) => Promise<LanAddress | null>
  meshKv?: Kv
  active: { pairingId: string | null; client: RelayClient | null }
  method: string
  payload: Record<string, unknown>
  timeoutMs?: number
}): Promise<unknown> {
  if (opts.active.client && opts.active.pairingId === opts.pairing.id) {
    return opts.active.client.rpc(opts.method, opts.payload, { timeoutMs: opts.timeoutMs, ...(opts.pairing.environmentId ? { environmentId: opts.pairing.environmentId } : {}) })
  }
  const connection = createSideConnection(opts)
  try {
    await connection.dial(await opts.resolveLan(opts.pairing.id))
    return await connection.client.rpc(opts.method, opts.payload, { timeoutMs: opts.timeoutMs, ...(opts.pairing.environmentId ? { environmentId: opts.pairing.environmentId } : {}) })
  } finally {
    closeSideConnection(connection)
  }
}

/**
 * This phone's own connection to a member of its mesh it never paired with,
 * for the reads it sends there on a chain (`@superone/relay-client/mesh-direct-calls`). The
 * member is dialed in the relay room its key names, on the mesh channel only:
 * with no mesh credential nothing is dialed.
 */
export async function dialPhoneMeshMember(opts: {
  meshId: string
  provider: PhoneMeshProvider
  /** The relay this phone is on. A member is dialed there unless its entry names another relay this phone already uses. */
  relayUrl: string
  identity: MobileIdentity
  kv: Kv
  openSocket?: OpenSocket
}): Promise<PhoneDialedLink> {
  const { provider, kv } = opts
  await addPhoneMeshTargets(opts.meshId, [{ key: provider.key, publicKey: provider.publicKey }], kv)
  const link = { credential: { keyId: `mesh:${provider.key.slice(0, 16)}`, secretHex: '' }, roomId: provider.key }
  // The entry reached this phone through the desktop it is on: it chooses among the relays the phone uses, and names no new one.
  const known = provider.relayUrl !== undefined && (await loadPairings(kv)).some((row) => row.relayUrl === provider.relayUrl)
  const relayUrl = known ? provider.relayUrl! : opts.relayUrl
  let open = true
  const closed = () => { open = false }
  const connection = createMobileRelayConnection({
    endpoint: { relayUrl, link, identity: opts.identity },
    onEvents: () => {}, onTerminal: () => {}, restore: async () => 0, currentEpoch: () => 0,
    onConnection: () => {}, onStatus: () => {}, onShutdown: closed, onKicked: closed,
    resolveLan: async () => null,
    // A lost connection is not redialed here: the next read that wants it dials again.
    suppressDisconnect: () => { closed(); return true },
    meshChannel: async () => {
      const credential = await storedPhoneMeshCredential(kv, link)
      if (!credential) throw new Error('This phone holds no mesh credential for that member')
      return credential
    },
    ...(opts.openSocket ? { openSocket: opts.openSocket } : {}),
  })
  try {
    await connection.dial(null)
    await connection.client.verifyHost()
  } catch (error) {
    closeSideConnection(connection)
    throw error
  }
  return {
    rpc: (method, payload, options) => connection.client.rpc(method, payload, options),
    relayLegs: () => connection.client.transport === 'relay' ? 1 : 0,
    open: () => open && connection.client.connected,
    close: () => { closed(); closeSideConnection(connection) },
  }
}
