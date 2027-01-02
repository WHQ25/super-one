import { useCallback, useEffect, useState } from 'react'
import { AppState } from 'react-native'
import {
  checkLanReachable,
  checkRelayDesktopOnline,
  parseLanHostPort,
  pairingNeedsRepair,
  type SavedPairing,
} from '@superone/relay-client'
import { DeviceDiscovery, type LanAddress } from '../device-discovery'
import { LanBrowser } from '../lan-browser'
import { deriveDeviceStatus, type DeviceStatusReader } from '../device-status'

/**
 * Keeps the device list's reachability up to date: one long-lived Bonjour
 * browse plus a relay status probe per saved desktop, refreshed on mount, on
 * foreground, and whenever the user asks.
 */
export function useDeviceDiscovery(input: {
  pairings: SavedPairing[]
  activePairingId: string | null
  activeTransport: 'lan' | 'relay' | null
  connectionState: 'connected' | 'reconnecting' | 'offline'
  connectingPairingId: string | null
}): {
  refreshing: boolean
  refresh: (opts?: { reset?: boolean }) => Promise<void>
  statusOf: DeviceStatusReader
  lanAddressOf: (pairingId: string) => LanAddress | null
  resolveLan: (pairingId: string) => Promise<LanAddress | null>
} {
  const [, bumpRevision] = useState(0)
  const [{ discovery, browser }] = useState(() => {
    const notify = () => bumpRevision((value) => value + 1)
    let created: DeviceDiscovery | null = null
    const lanBrowser = new LanBrowser(() => {
      created?.handleLanCacheUpdated()
    })
    created = new DeviceDiscovery({
      roomIdFor: (pairing) => pairing.roomId ?? null,
      lanAddressOf: (pairing) => parseLanHostPort(pairing.lan),
      // A pairing without a room predates per-device keys; it is never reachable.
      checkRelay: (pairing) => pairing.roomId && pairing.relayUrl
        ? checkRelayDesktopOnline({ relayUrl: pairing.relayUrl, roomId: pairing.roomId }).catch(() => false)
        : Promise.resolve(false),
      checkLan: (host, port) => checkLanReachable({ host, port }),
      ensureBrowsing: () => lanBrowser.ensureBrowsing(),
      restartBrowsing: () => lanBrowser.restartBrowsing(),
      lookupLan: (roomId) => lanBrowser.lookup(roomId),
    }, notify)
    return { discovery: created, browser: lanBrowser }
  })

  const refresh = useCallback(
    (opts?: { reset?: boolean }) => discovery.refresh({ reset: opts?.reset ?? true }),
    [discovery],
  )

  const pairings = input.pairings
  useEffect(() => {
    discovery.setPairings(pairings)
  }, [discovery, pairings])

  // Keyed by identity, not array reference: renaming a device must not restart
  // discovery, while pairing or forgetting one must.
  const pairingKey = pairings.map((pairing) => pairing.id).join('|')
  useEffect(() => {
    if (pairingKey) void refresh({ reset: true })
  }, [pairingKey, refresh])

  useEffect(() => {
    let previous = AppState.currentState
    const subscription = AppState.addEventListener('change', (next) => {
      if (next === 'active' && previous !== 'active') void refresh({ reset: true })
      previous = next
    })
    return () => subscription.remove()
  }, [refresh])

  useEffect(() => () => { void browser.stop() }, [browser])

  const statusOf = useCallback<DeviceStatusReader>((pairing, live) => deriveDeviceStatus({
    pairingId: pairing.id,
    needsRepair: pairingNeedsRepair(pairing),
    activePairingId: live?.active === false ? null : input.activePairingId,
    activeTransport: input.activeTransport,
    connectionState: input.connectionState,
    connectingPairingId: live?.connecting === false ? null : input.connectingPairingId,
    reachability: discovery.reachabilityOf(pairing.id),
    searchingLan: discovery.isRefreshing,
  }), [
    discovery,
    input.activePairingId,
    input.activeTransport,
    input.connectionState,
    input.connectingPairingId,
  ])

  return {
    refreshing: discovery.isRefreshing,
    refresh,
    statusOf,
    lanAddressOf: (pairingId) => discovery.lanAddressOf(pairingId),
    resolveLan: (pairingId) => discovery.resolveLan(pairingId),
  }
}
