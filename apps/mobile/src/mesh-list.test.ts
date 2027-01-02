import { describe, expect, it } from 'vitest'
import type { SavedPairing } from '@superone/relay-client'
import { deriveDeviceStatus, type DeviceStatus, type DeviceStatusReader } from './device-status'
import type { StoredPhoneMesh } from './mesh-channel'
import {
  aggregateMeshStatus,
  meshContainsPairing,
  meshLabel,
  meshPairings,
  meshStatusOf,
  orderedMeshConnectCandidates,
  orphanedMeshPairingIds,
} from './mesh-list'

function pairing(id: string, extra: Partial<SavedPairing> = {}): SavedPairing {
  return {
    id,
    hostName: id,
    relayUrl: 'wss://relay.example',
    secret: '',
    keyId: `mesh:${id.slice(0, 16)}`,
    roomId: id,
    desktopDeviceId: id,
    ...extra,
  }
}

function mesh(meshId: string, targetIds: string[], extra: Partial<StoredPhoneMesh> = {}): StoredPhoneMesh {
  return {
    meshId,
    primaryTargetId: targetIds[0] ?? 'desk-a',
    targetIds,
    ...extra,
  }
}

describe('mesh-list', () => {
  it('matches pairings belonging to a mesh and places the primary target first', () => {
    const m = mesh('mesh-1', ['desk-a', 'desk-b'])
    const list = [pairing('desk-b'), pairing('legacy', { keyId: 'pair-1', secret: 'aa' }), pairing('desk-a')]
    expect(meshPairings(m, list).map((row) => row.id)).toEqual(['desk-a', 'desk-b'])
    expect(meshContainsPairing(m, 'desk-b', list)).toBe(true)
    expect(meshContainsPairing(m, 'legacy', list)).toBe(false)
    expect(meshContainsPairing(m, null, list)).toBe(false)
  })

  it('aggregates mesh status by highest priority across desktops', () => {
    expect(aggregateMeshStatus([])).toBe('offline')
    expect(aggregateMeshStatus(['offline', 'searchingLan'])).toBe('searchingLan')
    expect(aggregateMeshStatus(['offline', 'onlineCloud', 'onlineLan'])).toBe('onlineLan')
    expect(aggregateMeshStatus(['onlineLan', 'connectedCloud'])).toBe('connectedCloud')
    expect(aggregateMeshStatus(['connectedCloud', 'connectedLan'])).toBe('connectedLan')
    expect(aggregateMeshStatus(['connectedLan', 'connecting'])).toBe('connecting')
  })

  it('computes mesh status from matching pairings', () => {
    const m = mesh('mesh-1', ['desk-a', 'desk-b'])
    const list = [pairing('desk-a'), pairing('desk-b')]
    const statuses: Record<string, DeviceStatus> = { 'desk-a': 'offline', 'desk-b': 'onlineCloud' }
    expect(meshStatusOf(m, list, (row) => statuses[row.id] ?? 'offline', { activeMeshId: null, connectingMeshId: null })).toBe('onlineCloud')
  })

  it('shows a desktop shared by two meshes as live only in the mesh it is connected or dialed in', () => {
    const list = [pairing('desk-shared')]
    const home = mesh('home', ['desk-shared'])
    const office = mesh('office', ['desk-shared'])
    const reader = (connectionState: 'connected' | 'offline', connecting: boolean): DeviceStatusReader => (row, live) => deriveDeviceStatus({
      pairingId: row.id,
      activePairingId: live?.active === false ? null : 'desk-shared',
      connectingPairingId: connecting && live?.connecting !== false ? 'desk-shared' : null,
      activeTransport: 'relay', connectionState, reachability: { lan: false, relay: true }, searchingLan: false,
    })
    const status = (row: StoredPhoneMesh, statusOf: DeviceStatusReader, connectingMeshId: string | null) =>
      meshStatusOf(row, list, statusOf, { activeMeshId: 'home', connectingMeshId })
    expect(status(home, reader('connected', false), null)).toBe('connectedCloud')
    expect(status(office, reader('connected', false), null)).toBe('onlineCloud')
    expect(status(home, reader('connected', true), 'office')).toBe('connectedCloud')
    expect(status(office, reader('connected', true), 'office')).toBe('connecting')
  })

  it('resolves mesh label from alias, meshName, ownerName, primary host, or meshId', () => {
    const list = [pairing('desk-a', { hostName: 'Mac Studio' })]
    expect(meshLabel(mesh('abcdef123456', ['desk-a'], { name: 'Lab', meshName: 'Home', ownerName: 'Studio' }), list, 'en')).toBe('Lab')
    expect(meshLabel(mesh('abcdef123456', ['desk-a'], { meshName: 'Home', ownerName: 'Studio' }), list, 'en')).toBe('Home')
    expect(meshLabel(mesh('abcdef123456', ['desk-a'], { ownerName: 'Studio' }), list, 'en')).toBe("Studio's mesh")
    expect(meshLabel(mesh('abcdef123456', ['desk-a'], { ownerName: 'Studio' }), list, 'zh')).toBe('Studio 的 Mesh')
    expect(meshLabel(mesh('abcdef123456', ['desk-a']), list, 'en')).toBe("Mac Studio's mesh")
    expect(meshLabel(mesh('abcdef123456', ['desk-x']), list, 'en')).toBe('abcdef12')
  })

  it('orders auto-connect candidates preferring active connected, LAN, cloud, then primary', () => {
    const m = mesh('mesh-1', ['desk-a', 'desk-b', 'desk-c'])
    const list = [pairing('desk-a'), pairing('desk-b'), pairing('desk-c')]
    const statuses: Record<string, DeviceStatus> = {
      'desk-a': 'offline',
      'desk-b': 'onlineCloud',
      'desk-c': 'onlineLan',
    }
    expect(
      orderedMeshConnectCandidates(m, list, (row) => statuses[row.id] ?? 'offline', null).map((row) => row.id),
    ).toEqual(['desk-c', 'desk-b', 'desk-a'])

    statuses['desk-b'] = 'connectedCloud'
    expect(
      orderedMeshConnectCandidates(m, list, (row) => statuses[row.id] ?? 'offline', 'desk-b').map((row) => row.id),
    ).toEqual(['desk-b', 'desk-c', 'desk-a'])
  })

  it('finds only mesh-only pairings exclusively owned by a removed mesh', () => {
    const m1 = mesh('mesh-1', ['desk-a', 'desk-shared', 'desk-legacy'])
    const m2 = mesh('mesh-2', ['desk-shared', 'desk-c'])
    const list = [
      pairing('desk-a'),
      pairing('desk-shared'),
      pairing('desk-c'),
      pairing('desk-legacy', { keyId: 'pair-1', secret: 'ff'.repeat(32) }),
    ]
    expect([...orphanedMeshPairingIds(m1, [m2], list)]).toEqual(['desk-a'])
  })
})
