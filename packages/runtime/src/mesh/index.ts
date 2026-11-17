export {
  ROSTER_KEY_FILE_WARNING,
  addMeshMember,
  createMesh,
  handoverMesh,
  leaveMesh,
  meshStatus,
  mergeInAnyOrder,
  mergeMeshDocument,
  readMeshDocument,
  registerRosterKeyStore,
  removeMeshMember,
  syncMeshRecords,
  type MeshRosterDocument,
  type MeshStatus,
  type RosterKeyStore,
} from './store'
export { resolveMeshDbPath, existingMeshDbPaths } from './db-path'
export { nodeMeshVerifier, pemFromRawPublicKey, rawPrivateKeyFromPem, rawPublicKeyFromPem, signMeshRecord } from './sign'
export { startMeshAdmit, startMeshJoin, type MeshJoinRoom } from './join'
export { createMeshChannelAccept, type MeshChannelAccept } from './channel-accept'
export { decideMeshClient, type MeshProof, type MeshSessionHold } from './channel-decision'
export { onLegacyIdsRemembered, legacyKeyRefused, rememberLegacyIds } from './legacy-refusals'
export {
  listCapabilityActivity,
  listCapabilityGrants,
  recordCapabilityActivity,
  replaceCapabilityGrants,
  type StoredCapabilityActivity,
  type StoredGrant,
} from './grants'
export { admitForwardedUse, createForwardConsumer, createMeshForwarder, validateForwardTargetUrl } from './forward'
export { createPassOnFabric, choosePassOnPath, intersectScopes, scopeCoversCall, unionScopes } from './pass-on'
export { createNodePhoneEntry, nodePhoneEntryPoint, NODE_PHONE_ENTRY_TABLE } from './phone-entry-methods'
export { createPhoneEntry } from './phone-link'
export { executeSessionHostTool, readHostConfig, readSessionManual } from './host-tools'

import { meshStatus, syncMeshRecords } from './store'
import { listCapabilityGrants, recordCapabilityActivity, replaceCapabilityGrants } from './grants'
import { openPeerArtifacts } from './peer-artifact'
import type { MeshRecord } from '@superone/shared/mesh/roster'

export function meshRpcPort(nodeHome: string) {
  return {
    roster: () => meshStatus(nodeHome),
    sync: (records: unknown) => syncMeshRecords(nodeHome, Array.isArray(records) ? records as MeshRecord[] : []),
    deliverRemoval: (records: unknown) => syncMeshRecords(nodeHome, Array.isArray(records) ? records as MeshRecord[] : []),
    listGrants: () => ({ grants: listCapabilityGrants(nodeHome) }),
    setGrants: (input: unknown, writerFingerprint?: string) => replaceCapabilityGrants(nodeHome, input, writerFingerprint),
    grantsFor: (fingerprint: string) => listCapabilityGrants(nodeHome, fingerprint),
    recordActivity: (entry: Parameters<typeof recordCapabilityActivity>[1]) => recordCapabilityActivity(nodeHome, entry),
    peers: openPeerArtifacts(nodeHome),
    nodeHome,
  }
}
