import { capabilityDefinition } from '@superone/shared/environment/capability-registry'
import { openNodeDatabase } from '@superone/runtime/db/database'
import { resolveMeshDbPath } from '@superone/runtime/mesh/db-path'
import { listCapabilityActivity, listCapabilityGrants } from '@superone/runtime/mesh/grants'
import { dictationProviderChoices } from '@superone/runtime/mesh/speech'
import { meshStatus } from '@superone/runtime/mesh/store'
import { loadOrCreateIdentity } from '@superone/runtime/server/identity'
import type { MeshActivityEntry, MeshDevice, MeshDevicesSnapshot, MeshGrantRow } from '@superone/shared/mesh/devices-view'

function deviceKind(kind: string): MeshDevice['kind'] {
  if (kind === 'phone' || kind === 'node' || kind === 'desktop') return kind
  return 'desktop'
}

function speechGrantOrigins(nodeHome: string, holder: string): Set<string> {
  try {
    const db = openNodeDatabase(resolveMeshDbPath(nodeHome))
    try {
      const rows = db.prepare(
        `SELECT origin_member FROM capability_grants WHERE member_fingerprint = ? AND capability_id = 'speech.transcribe'`,
      ).all(holder) as Array<{ origin_member: string }>
      return new Set(rows.map((row) => row.origin_member))
    } finally {
      db.close()
    }
  } catch {
    return new Set()
  }
}

export function readMeshDevicesView(nodeHome: string, localName: string): MeshDevicesSnapshot {
  const status = meshStatus(nodeHome)
  const local = dictationProviderChoices({
    local: { name: localName, available: true },
    members: [],
  })
  if (!status.inMesh || !status.members?.length) {
    return { inMesh: false, roster: [], grants: [], dictation: local }
  }
  const identity = loadOrCreateIdentity(nodeHome)
  const self = status.members.find((member) => member.key === identity.publicKeyFingerprint)
  const nameOfKey = (key: string): string => {
    if (!key || key === identity.publicKeyFingerprint) return localName
    const found = status.members?.find((row) => row.key === key)
    return found?.name || key.slice(0, 8)
  }
  const grantedBy = speechGrantOrigins(nodeHome, identity.publicKeyFingerprint)
  const roster: MeshDevice[] = status.members.map((member) => ({
    id: member.environmentId || member.key,
    key: member.key,
    name: member.name || member.key.slice(0, 8),
    kind: deviceKind(member.kind),
    presence: 'online' as const,
    ...(member.owner ? { owner: true } : {}),
    ...(member.admin ? { admin: true } : {}),
    ...(member.key === identity.publicKeyFingerprint ? { entry: true } : { throughEntry: true }),
  }))
  const grants: MeshGrantRow[] = listCapabilityGrants(nodeHome).map((grant) => {
    const member = status.members?.find((row) => row.key === grant.memberFingerprint)
    const isFullTrust = grant.capability === '*' || capabilityDefinition(grant.capability)?.fullTrust === true
    return {
      member: member?.name ?? grant.memberFingerprint ?? 'member',
      memberFingerprint: grant.memberFingerprint,
      capability: grant.capability,
      scope: grant.scope ? JSON.stringify(grant.scope) : null,
      writtenBy: grant.writtenBy ? nameOfKey(grant.writtenBy) : localName,
      ...(isFullTrust ? { fullTrust: true } : {}),
      ...(grant.originMember
        ? { passedOn: { origin: nameOfKey(grant.originMember), path: `${nameOfKey(grant.originMember)} → ${localName}` } }
        : {}),
    }
  })
  const activity: MeshActivityEntry[] = listCapabilityActivity(nodeHome).slice(0, 25).map((row) => ({
    id: String(row.id),
    directCaller: nameOfKey(row.directCaller),
    reported: row.reported.map(nameOfKey),
    capability: row.capability,
  }))
  const dictation = dictationProviderChoices({
    local: { name: localName, available: true },
    members: status.members
      .filter((member) => member.key !== identity.publicKeyFingerprint)
      .map((member) => ({
        id: member.environmentId || member.key,
        name: member.name || member.key.slice(0, 8),
        offers: true,
        granted: grantedBy.has(member.key),
      })),
  })
  return {
    inMesh: true,
    meshId: status.meshId,
    selfKey: identity.publicKeyFingerprint,
    isOwner: self?.owner === true,
    isAdmin: self?.admin === true,
    roster,
    grants,
    dictation,
    ...(activity.length > 0 ? { activity } : {}),
  }
}
