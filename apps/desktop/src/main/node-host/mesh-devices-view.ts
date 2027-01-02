import { capabilityDefinition } from '@superone/shared/environment/capability-registry'
import { openNodeDatabase } from '@superone/runtime/db/database'
import { resolveMeshDbPath } from '@superone/runtime/mesh/db-path'
import { listCapabilityActivity, listCapabilityGrants } from '@superone/runtime/mesh/grants'
import { dictationProviderChoices } from '@superone/runtime/mesh/speech'
import { deviceHome, readPersonalMeshSettings } from '@superone/runtime/mesh/homes'
import { meshMemberIsWorker } from '@superone/runtime/mesh/route-hints'
import { listMeshes, listMeshProfiles, meshStatus } from '@superone/runtime/mesh/store'
import { loadOrCreateIdentity } from '@superone/runtime/server/identity'
import type { MeshActivityEntry, MeshDevice, MeshDevicesSnapshot, MeshGrantRow, MeshHeldCapability, MeshSummaryView } from '@superone/shared/mesh/devices-view'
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

/** Every mesh to choose from: those online, then those left or archived. */
function readMeshes(nodeHome: string): MeshSummaryView[] {
  const online = listMeshes(nodeHome)
  const archived = listMeshProfiles(deviceHome(nodeHome)).map((profile): MeshSummaryView => ({
    meshId: profile.meshId,
    type: 'managed',
    ...(profile.ownerName ? { name: profile.ownerName } : {}),
    memberCount: profile.memberCount,
    left: true,
  }))
  return [...online, ...archived].sort((a, b) => Number(a.left) - Number(b.left))
}

/**
 * The Devices page's view of one mesh. `nodeHome` is that mesh's home;
 * `online` says whether a member is connected to this device now, as far as
 * anything here knows.
 */
export function readMeshDevicesView(nodeHome: string, localName: string, online?: (member: { key: string; kind: string }) => boolean): MeshDevicesSnapshot {
  const status = meshStatus(nodeHome)
  const meshes = readMeshes(nodeHome)
  const personal = status.type === 'personal'
  const { disabledCapabilities, memberBlocks } = readMeshLocalLimits(nodeHome)
  const local = dictationProviderChoices({
    local: { name: localName, available: true },
    members: [],
  })
  if (!status.inMesh || !status.members?.length) {
    return {
      inMesh: false,
      ...(meshes.length > 0 ? { meshes } : {}),
      disabledCapabilities,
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
  // Reached only through another member: the way a call would take, without a direct one.
  const reachable = personal ? meshHeldPaths(nodeHome) : []
  const viaOf = (key: string): string | undefined => {
    const paths = reachable.filter((path) => path.origin === key)
    return paths.some((path) => path.path.length === 2) ? undefined : paths[0]?.path[paths[0].path.length - 2]
  }
  const workerOf = (key: string, isSelf: boolean): { worker?: boolean } => {
    const worker = isSelf ? readPersonalMeshSettings(nodeHome).worker : meshMemberIsWorker(nodeHome, key)
    return worker === undefined ? {} : { worker }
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
    const via = personal && !isSelf ? viaOf(member.key) : undefined
    const isSuspended = !isSelf && suspendedKeys.has(member.key.toLowerCase())
    return {
      id: member.environmentId || member.key,
      key: member.key,
      name: member.name || member.key.slice(0, 8),
      kind: deviceKind(member.kind),
      presence: isSuspended ? 'suspended' as const
        : personal && !isSelf && online && !online(member) ? 'offline' as const : 'online' as const,
      epoch: member.epoch,
      ...(isSuspended ? { suspended: true } : {}),
      ...(member.owner ? { owner: true } : {}),
      ...(member.admin ? { admin: true } : {}),
      ...(member.rosterKey ? { rosterKey: member.rosterKey } : {}),
      ...(personal ? { controller: member.controller === true, ...workerOf(member.key, isSelf) } : {}),
      ...(via ? { viaKey: via, viaName: nameOfKey(via) } : {}),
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
    meshType: status.type,
    ...(status.name ? { meshName: status.name } : {}),
    meshes,
    selfKey: identity.publicKeyFingerprint,
    isOwner: self?.owner === true,
    isAdmin: self?.admin === true,
    ...(status.frozen ? { frozen: true } : {}),
    ...(status.warning ? { warning: status.warning } : {}),
    disabledCapabilities,
    ...(Object.keys(memberBlocks).length > 0 ? { memberBlocks } : {}),
    roster,
    grants,
    ...(held.length > 0 ? { held } : {}),
    dictation,
    ...(activity.length > 0 ? { activity } : {}),
  }
}
