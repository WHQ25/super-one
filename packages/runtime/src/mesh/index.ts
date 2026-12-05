export {
  ROSTER_KEY_FILE_WARNING,
  addMeshMember,
  createMesh,
  handoverMesh,
  forgetMeshProfile,
  leaveMesh,
  listMeshProfiles,
  meshStatus,
  mergeInAnyOrder,
  mergeMeshDocument,
  readMeshDocument,
  registerRosterKeyStore,
  removeMeshMember,
  switchMeshProfile,
  syncMeshRecords,
  type MeshProfile,
  type MeshRosterDocument,
  type MeshStatus,
  type RosterKeyStore,
} from './store'
export { resolveMeshDbPath, existingMeshDbPaths } from './db-path'
export { nodeMeshVerifier, pemFromRawPublicKey, rawPrivateKeyFromPem, rawPublicKeyFromPem, signMeshRecord } from './sign'
export { startMeshAdmit, startMeshJoin, type MeshJoinRoom } from './join'
export { createMeshChannelAccept, type MeshChannelAccept } from './channel-accept'
export { decideMeshClient, type MeshProof, type MeshSessionHold } from './channel-decision'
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
export {
  applyLocalLimits,
  effectiveCapabilityGrants,
  readMeshLocalLimits,
  setMeshMemberBlocks,
  writeMeshLocalLimits,
  type MeshLocalLimits,
} from './local-limits'

import { meshStatus, syncMeshRecords } from './store'
import { listCapabilityGrants, recordCapabilityActivity, replaceCapabilityGrants } from './grants'
import { effectiveCapabilityGrants, readMeshLocalLimits } from './local-limits'
import { openPeerArtifacts } from './peer-artifact'
import type { MeshRecord } from '@superone/shared/mesh/roster'

export function meshRpcPort(nodeHome: string) {
  return {
    roster: () => meshStatus(nodeHome),
    sync: (records: unknown) => syncMeshRecords(nodeHome, Array.isArray(records) ? records as MeshRecord[] : []),
    deliverRemoval: (records: unknown) => syncMeshRecords(nodeHome, Array.isArray(records) ? records as MeshRecord[] : []),
    /** Local limits are listed so a remote editor shows them locked; they are never written through the mesh. */
    listGrants: () => ({ grants: listCapabilityGrants(nodeHome), limits: readMeshLocalLimits(nodeHome) }),
    setGrants: (input: unknown, writerFingerprint?: string) => replaceCapabilityGrants(nodeHome, input, writerFingerprint),
    grantsFor: (fingerprint: string) => effectiveCapabilityGrants(nodeHome, fingerprint),
    recordActivity: (entry: Parameters<typeof recordCapabilityActivity>[1]) => recordCapabilityActivity(nodeHome, entry),
    peers: openPeerArtifacts(nodeHome),
    nodeHome,
  }
}
