import type { SavedPairing } from '@superone/relay-client'
import type { Locale } from '@superone/shared/agent-types'
import { isConnected, type DeviceStatus, type DeviceStatusReader } from './device-status'
import type { StoredPhoneMesh } from './mesh-channel'

/** The mesh the phone is connected in, and the one it is dialing. */
export interface LiveMeshIds {
  activeMeshId: string | null
  connectingMeshId: string | null
}

const STATUS_RANK: Record<DeviceStatus, number> = {
  connecting: 7,
  connectedLan: 6,
  connectedCloud: 5,
  onlineLan: 4,
  onlineCloud: 3,
  searchingLan: 2,
  offline: 1,
  repairRequired: 0,
}

function targetIdSet(mesh: StoredPhoneMesh): Set<string> {
  const ids = new Set<string>([mesh.primaryTargetId.toLowerCase()])
  for (const id of mesh.targetIds) ids.add(id.toLowerCase())
  return ids
}

function pairingMatchesTargets(pairing: SavedPairing, targets: ReadonlySet<string>): boolean {
  if (targets.has(pairing.id.toLowerCase())) return true
  if (pairing.roomId && targets.has(pairing.roomId.toLowerCase())) return true
  if (pairing.desktopDeviceId && targets.has(pairing.desktopDeviceId.toLowerCase())) return true
  return false
}

export function meshPairings(mesh: StoredPhoneMesh, pairings: readonly SavedPairing[]): SavedPairing[] {
  const targets = targetIdSet(mesh)
  const primary = mesh.primaryTargetId.toLowerCase()
  const matched = pairings.filter((pairing) => pairingMatchesTargets(pairing, targets))
  return matched.sort((a, b) => {
    const aPrimary = a.id.toLowerCase() === primary || a.desktopDeviceId?.toLowerCase() === primary
    const bPrimary = b.id.toLowerCase() === primary || b.desktopDeviceId?.toLowerCase() === primary
    if (aPrimary === bPrimary) return 0
    return aPrimary ? -1 : 1
  })
}

export function meshContainsPairing(
  mesh: StoredPhoneMesh,
  pairingId: string | null,
  pairings: readonly SavedPairing[],
): boolean {
  if (!pairingId) return false
  const lower = pairingId.toLowerCase()
  const targets = targetIdSet(mesh)
  if (targets.has(lower)) return true
  const pairing = pairings.find((row) => row.id === pairingId)
  return pairing ? pairingMatchesTargets(pairing, targets) : false
}

export function aggregateMeshStatus(statuses: readonly DeviceStatus[]): DeviceStatus {
  if (statuses.length === 0) return 'offline'
  let best = statuses[0]!
  for (let i = 1; i < statuses.length; i += 1) {
    const next = statuses[i]!
    if (STATUS_RANK[next] > STATUS_RANK[best]) best = next
  }
  return best
}

export function meshStatusOf(
  mesh: StoredPhoneMesh,
  pairings: readonly SavedPairing[],
  statusOf: DeviceStatusReader,
  { activeMeshId, connectingMeshId }: LiveMeshIds,
): DeviceStatus {
  const live = { active: mesh.meshId === activeMeshId, connecting: mesh.meshId === connectingMeshId }
  return aggregateMeshStatus(meshPairings(mesh, pairings).map((pairing) => statusOf(pairing, live)))
}

export function formatOwnerMeshName(ownerName: string, locale: Locale = 'en'): string {
  return locale === 'zh' ? `${ownerName} 的 Mesh` : `${ownerName}'s mesh`
}

export function meshLabel(
  mesh: StoredPhoneMesh,
  pairings: readonly SavedPairing[],
  locale: Locale = 'en',
): string {
  if (mesh.name?.trim()) return mesh.name.trim()
  if (mesh.meshName?.trim()) return mesh.meshName.trim()
  if (mesh.ownerName?.trim()) return formatOwnerMeshName(mesh.ownerName.trim(), locale)
  const primary = meshPairings(mesh, pairings)[0]
  const fallbackHost = primary?.name?.trim() || primary?.hostName?.trim()
  if (fallbackHost) return formatOwnerMeshName(fallbackHost, locale)
  return mesh.meshId.slice(0, 8)
}

export function orderedMeshConnectCandidates(
  mesh: StoredPhoneMesh,
  pairings: readonly SavedPairing[],
  statusOf: (pairing: SavedPairing) => DeviceStatus,
  activePairingId: string | null,
): SavedPairing[] {
  const candidates = meshPairings(mesh, pairings)
  const rank = (pairing: SavedPairing): number => {
    const status = statusOf(pairing)
    if (pairing.id === activePairingId && isConnected(status)) return 4
    if (status === 'connectedLan') return 3
    if (status === 'connectedCloud') return 3
    if (status === 'onlineLan') return 2
    if (status === 'onlineCloud') return 1
    return 0
  }
  return candidates
    .map((pairing, index) => ({ pairing, index, score: rank(pairing) }))
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((entry) => entry.pairing)
}

export function orphanedMeshPairingIds(
  removedMesh: StoredPhoneMesh,
  remainingMeshes: readonly StoredPhoneMesh[],
  pairings: readonly SavedPairing[],
): Set<string> {
  const removedTargets = targetIdSet(removedMesh)
  const remainingTargets = new Set<string>()
  for (const mesh of remainingMeshes) {
    for (const id of targetIdSet(mesh)) remainingTargets.add(id)
  }
  const orphaned = new Set<string>()
  for (const pairing of pairings) {
    if (!pairing.keyId?.startsWith('mesh:')) continue
    if (!pairingMatchesTargets(pairing, removedTargets)) continue
    if (pairingMatchesTargets(pairing, remainingTargets)) continue
    orphaned.add(pairing.id)
  }
  return orphaned
}
