import { capabilityDefinition } from '@superone/shared/environment/capability-registry'
import { openNodeDatabase } from '@superone/runtime/db/database'
import { resolveMeshDbPath } from '@superone/runtime/mesh/db-path'
import { listCapabilityActivity, listCapabilityGrants } from '@superone/runtime/mesh/grants'
import { dictationProviderChoices } from '@superone/runtime/mesh/speech'
import { listMeshProfiles, meshStatus } from '@superone/runtime/mesh/store'
import { loadOrCreateIdentity } from '@superone/runtime/server/identity'
import type { MeshActivityEntry, MeshDevice, MeshDevicesSnapshot, MeshGrantRow, MeshHeldCapability, MeshProfileView } from '@superone/shared/mesh/devices-view'
import { meshHeldPaths, meshSetAsidePaths, meshTargetCapabilities, pathPassesOn } from '@superone/runtime/mesh/peer-links'
import { readMeshLocalLimits } from '@superone/runtime/mesh/local-limits'

function deviceKind(kind: string): MeshDevice['kind'] {
  if (kind === 'phone' || kind === 'node' || kind === 'desktop') return kind
  return 'desktop'
}

function readMeshDbFacts(nodeHome: string, holder: string): {
  speechOrigins: Set<string>
  suspendedKeys: Set<string>
} {
  const speechOrigins = new Set<string>()
  const suspendedKeys = new Set<string>()
  try {
    const db = openNodeDatabase(resolveMeshDbPath(nodeHome))
    try {
      const speechRows = db.prepare(
        `SELECT origin_member FROM capability_grants WHERE member_fingerprint = ? AND capability_id = 'speech.transcribe'`,
      ).all(holder) as Array<{ origin_member: string }>
      for (const row of speechRows) speechOrigins.add(row.origin_member)
      const holdRows = db.prepare(
        `SELECT member_fingerprint FROM mesh_client_sessions WHERE suspended = 1 OR paused = 1`,
      ).all() as Array<{ member_fingerprint: string }>
      for (const row of holdRows) suspendedKeys.add(row.member_fingerprint.toLowerCase())
    } finally {
      db.close()
    }
  } catch {
    // no readable mesh database: report no speech grants or holds
  }
  return { speechOrigins, suspendedKeys }
}

export function readMeshDevicesView(nodeHome: string, localName: string): MeshDevicesSnapshot {
  const status = meshStatus(nodeHome)
  const { disabledCapabilities, memberBlocks } = readMeshLocalLimits(nodeHome)
  const profiles: MeshProfileView[] = listMeshProfiles(nodeHome).map((profile) => ({
    meshId: profile.meshId,
    ...(profile.ownerName ? { ownerName: profile.ownerName } : {}),
    memberCount: profile.memberCount,
    archivedAt: profile.archivedAt,
  }))
  const local = dictationProviderChoices({
    local: { name: localName, available: true },
    members: [],
  })
  if (!status.inMesh || !status.members?.length) {
    return {
      inMesh: false,
      disabledCapabilities,
      ...(profiles.length > 0 ? { profiles } : {}),
      roster: [],
      grants: [],
      dictation: local,
    }
  }
  const identity = loadOrCreateIdentity(nodeHome)
  const self = status.members.find((member) => member.key === identity.publicKeyFingerprint)
  const nameOfKey = (key: string): string => {
    if (!key || key === identity.publicKeyFingerprint) return localName
    const found = status.members?.find((row) => row.key === key)
    return found?.name || key.slice(0, 8)
  }
  const { speechOrigins, suspendedKeys } = readMeshDbFacts(nodeHome, identity.publicKeyFingerprint)
  const roster: MeshDevice[] = [...status.members]
    .sort((a, b) => {
      const aSelf = a.key === identity.publicKeyFingerprint ? 0 : 1
      const bSelf = b.key === identity.publicKeyFingerprint ? 0 : 1
      return aSelf - bSelf
    })
    .map((member) => {
    const isSelf = member.key === identity.publicKeyFingerprint
    const isSuspended = !isSelf && suspendedKeys.has(member.key.toLowerCase())
    return {
      id: member.environmentId || member.key,
      key: member.key,
      name: member.name || member.key.slice(0, 8),
      kind: deviceKind(member.kind),
      presence: isSuspended ? 'suspended' as const : 'online' as const,
      epoch: member.epoch,
      ...(isSuspended ? { suspended: true } : {}),
      ...(member.owner ? { owner: true } : {}),
      ...(member.admin ? { admin: true } : {}),
      ...(member.rosterKey ? { rosterKey: member.rosterKey } : {}),
      ...(isSelf ? { entry: true } : {
        throughEntry: true,
        offeredCapabilities: isSuspended ? [] : meshTargetCapabilities(nodeHome, member.key).grantsCaller,
      }),
    }
  })
  // Open links first, then the shortest: the way a call takes.
  const heldPaths = [
    ...meshHeldPaths(nodeHome).map((path) => ({ path, reachable: true })),
    ...meshSetAsidePaths(nodeHome).map((path) => ({ path, reachable: false })),
  ].sort((left, right) => Number(right.reachable) - Number(left.reachable) || left.path.path.length - right.path.path.length)
  const held: MeshHeldCapability[] = heldPaths.map(({ path, reachable }) => ({
    origin: nameOfKey(path.origin),
    originKey: path.origin,
    capability: path.capability,
    scope: path.scope ? JSON.stringify(path.scope) : null,
    path: path.path.map(nameOfKey),
    pathKeys: [...path.path],
    reachable,
  }))
  const grants: MeshGrantRow[] = listCapabilityGrants(nodeHome).map((grant) => {
    const member = status.members?.find((row) => row.key === grant.memberFingerprint)
    const receiver = member?.name ?? grant.memberFingerprint?.slice(0, 8) ?? 'member'
    const through = grant.originMember
      ? heldPaths.find(({ path }) => path.origin === grant.originMember!.toLowerCase() && pathPassesOn(path, grant))?.path
      : undefined
    const isFullTrust = grant.capability === '*' || capabilityDefinition(grant.capability)?.fullTrust === true
    return {
      member: member?.name ?? grant.memberFingerprint ?? 'member',
      memberFingerprint: grant.memberFingerprint,
      capability: grant.capability,
      scope: grant.scope ? JSON.stringify(grant.scope) : null,
      writtenBy: grant.writtenBy ? nameOfKey(grant.writtenBy) : localName,
      ...(isFullTrust ? { fullTrust: true } : {}),
      ...(grant.originMember
        ? {
            passedOn: {
              origin: nameOfKey(grant.originMember),
              originKey: grant.originMember,
              path: [...(through ? through.path.map(nameOfKey) : [nameOfKey(grant.originMember), localName]), receiver].join(' → '),
              held: through !== undefined,
            },
          }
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
        granted: speechOrigins.has(member.key),
      })),
  })
  return {
    inMesh: true,
    meshId: status.meshId,
    selfKey: identity.publicKeyFingerprint,
    isOwner: self?.owner === true,
    isAdmin: self?.admin === true,
    ...(status.frozen ? { frozen: true } : {}),
    ...(status.warning ? { warning: status.warning } : {}),
    disabledCapabilities,
    ...(Object.keys(memberBlocks).length > 0 ? { memberBlocks } : {}),
    ...(profiles.length > 0 ? { profiles } : {}),
    roster,
    grants,
    ...(held.length > 0 ? { held } : {}),
    dictation,
    ...(activity.length > 0 ? { activity } : {}),
  }
}
