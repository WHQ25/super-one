import type { SavedPairing } from '@superone/relay-client'

/**
 * How a saved device presents in the device list:
 * reachability (`online*`) is what discovery found, `connected*` is the socket
 * this app currently holds, and the LAN/cloud half names the transport.
 */
export type DeviceStatus =
  | 'offline'
  | 'searchingLan'
  | 'onlineLan'
  | 'onlineCloud'
  | 'connecting'
  | 'connectedLan'
  | 'connectedCloud'
  /** Paired before per-device channel keys; only a new pairing reconnects it. */
  | 'repairRequired'

/**
 * A saved desktop's status. One desktop can be in several meshes while the
 * phone's connection is in one, so a mesh says whether that connection, or the
 * dial in progress, is its own (`live`); otherwise only reachability counts.
 */
export type DeviceStatusReader = (pairing: SavedPairing, live?: { active: boolean; connecting: boolean }) => DeviceStatus

export type DeviceReachability = { lan: boolean; relay: boolean }

export type ReconnectInfo = {
  attempting: boolean
  waiting: boolean
  delayMs: number
  nextAtMs: number | null
}

export type DeviceStatusTone = 'success' | 'danger' | 'warning' | 'muted' | 'foreground'
/** Semantic glyph name; the renderer maps it to a lucide icon or cycle. */
export type DeviceStatusGlyph = 'wifi' | 'wifi-search' | 'cloud' | 'cloud-off' | 'sync'

export type DeviceStatusView = {
  status: DeviceStatus
  label: string
  tone: DeviceStatusTone
  glyph: DeviceStatusGlyph
  spin: boolean
}

/** A backoff this long means the desktop is not coming back on its own. */
const SLOW_RETRY_MS = 8_000

/** True only while this app holds the socket — `online*` is discovery, not us. */
export function isConnected(status: DeviceStatus): boolean {
  return status === 'connectedLan' || status === 'connectedCloud'
}

export function isReachable(status: DeviceStatus): boolean {
  return status !== 'offline' && status !== 'searchingLan' && status !== 'connecting' && status !== 'repairRequired'
}

export function isLanStatus(status: DeviceStatus): boolean {
  return status === 'onlineLan' || status === 'connectedLan'
}

/**
 * Single source of truth for a row's status. Priority: the socket we hold outranks anything discovery reports, and
 * a LAN route outranks the cloud because it is the one we would actually take.
 * A dial in progress outranks even the open socket: the socket opens long
 * before the workspace behind it is loaded, and the row is the only progress
 * the user sees until the tap lands somewhere.
 */
export function deriveDeviceStatus(input: {
  pairingId: string
  needsRepair?: boolean
  activePairingId: string | null
  activeTransport: 'lan' | 'relay' | null
  connectionState: 'connected' | 'reconnecting' | 'offline'
  connectingPairingId: string | null
  reachability: DeviceReachability | undefined
  searchingLan: boolean
}): DeviceStatus {
  if (input.needsRepair) return 'repairRequired'
  if (input.connectingPairingId === input.pairingId) return 'connecting'
  const active = input.activePairingId !== null && input.activePairingId === input.pairingId
  if (active && input.connectionState === 'connected') {
    return input.activeTransport === 'lan' ? 'connectedLan' : 'connectedCloud'
  }
  if (active && input.connectionState === 'reconnecting') return 'connecting'
  if (input.reachability?.lan) return 'onlineLan'
  if (input.reachability?.relay) return 'onlineCloud'
  if (input.searchingLan) return 'searchingLan'
  return 'offline'
}

function retryLabel(reconnect: ReconnectInfo, nowMs: number): string | null {
  if (reconnect.waiting && reconnect.nextAtMs !== null) {
    const remaining = Math.max(0, Math.ceil((reconnect.nextAtMs - nowMs) / 1_000))
    return `Retrying in ${remaining}s`
  }
  if (reconnect.attempting && reconnect.delayMs > 0) return 'Reconnecting…'
  return null
}

export function describeDeviceStatus(
  status: DeviceStatus,
  opts: { reconnect?: ReconnectInfo | null; nowMs?: number } = {},
): DeviceStatusView {
  switch (status) {
    case 'offline':
      return { status, label: 'Offline', tone: 'danger', glyph: 'cloud-off', spin: false }
    case 'repairRequired':
      return { status, label: 'Re-pair Required', tone: 'warning', glyph: 'cloud-off', spin: false }
    case 'searchingLan':
      return { status, label: 'Searching local network…', tone: 'muted', glyph: 'wifi-search', spin: true }
    case 'onlineLan':
      return { status, label: 'Online', tone: 'success', glyph: 'wifi', spin: false }
    case 'onlineCloud':
      return { status, label: 'Online', tone: 'success', glyph: 'cloud', spin: false }
    case 'connectedLan':
      return { status, label: 'Connected', tone: 'success', glyph: 'wifi', spin: false }
    case 'connectedCloud':
      return { status, label: 'Connected', tone: 'success', glyph: 'cloud', spin: false }
    case 'connecting': {
      const reconnect = opts.reconnect ?? null
      const label = reconnect ? retryLabel(reconnect, opts.nowMs ?? Date.now()) : null
      return {
        status,
        label: label ?? 'Connecting…',
        tone: (reconnect?.delayMs ?? 0) >= SLOW_RETRY_MS ? 'warning' : 'foreground',
        glyph: 'sync',
        spin: true,
      }
    }
  }
}
