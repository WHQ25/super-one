export {
  ROSTER_KEY_FILE_WARNING,
  addMeshMember,
  createMesh,
  createPersonalMesh,
  findMeshMember,
  forgetPersonalMesh,
  inAnyMesh,
  leavePersonalMesh,
  listMeshes,
  meshHomeById,
  returnToPersonalMesh,
  setMeshMemberController,
  setPersonalMeshWorker,
  handoverMesh,
  forgetMeshProfile,
  leaveMesh,
  listMeshProfiles,
  meshMemberName,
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
export { clientSessionLabel } from './client-label'
export { nodeMeshVerifier, pemFromRawPublicKey, rawPrivateKeyFromPem, rawPublicKeyFromPem, signMeshRecord } from './sign'
export { admitMeshJoinFrame, startMeshAdmit, startMeshJoin, type MeshJoinOptions, type MeshJoinRoom } from './join'
export {
  applyMovedLeave,
  commitMovedJoin,
  prepareMovedJoin,
  signMoveInstruction,
  signMoveJoins,
  signMoveLeaves,
  verifyMoveInstruction,
  type MeshMoveInstruction,
} from './move'
export { deviceHome, keptPersonalMeshHome, onlineMeshHomes, personalMeshHome, readPersonalMeshSettings } from './homes'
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
export { createPassOnFabric, choosePassOnPath } from './pass-on'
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

import { deviceHome, isPersonalMeshHome, onlineMeshHomes } from './homes'
import { meshHomeById, meshStatus, readMeshDocument, syncMeshRecords } from './store'
import { listCapabilityGrants, recordCapabilityActivity } from './grants'
import { bindMeshClient, meshMemberOffers, recordMeshPeerReport, unbindMeshClient, verifyMeshBind } from './peer-links'
import { meshAwayOrigins, meshOfferChains, writeMeshGrants } from './delegations'
import { admittedCapabilityGrants, recordPassedOnSteps } from './passed-on-grants'
import { effectiveCapabilityGrants, effectivePassedOnGrants, enforcedMeshLimits } from './local-limits'
import { openPeerArtifacts } from './peer-artifact'
import { exchangeMeshRouteHints } from './route-hints'
import type { MeshRecord } from '@superone/shared/mesh/roster'
import {
  applyMovedLeave,
  commitMovedJoin,
  prepareMovedJoin,
  verifyMoveInstruction,
  type MeshMoveInstruction,
} from './move'
import type { MeshRosterDocument } from './store'

/** Steps of a move, as the mover drives them on the moved member. */
async function handleMeshMove(nodeHome: string, input: unknown, options: MeshRpcPortOptions): Promise<unknown> {
  const body = (input ?? {}) as { step?: unknown; instruction?: unknown; document?: unknown; adminFingerprint?: unknown }
  switch (body.step) {
    case 'prepare':
      return { request: prepareMovedJoin(nodeHome, body.instruction) }
    case 'commit':
      return commitMovedJoin(nodeHome, body.instruction, body.document as MeshRosterDocument, String(body.adminFingerprint ?? ''))
    case 'leave':
      return applyMovedLeave(nodeHome, body.instruction)
    case 'run': {
      if (!options.runMovedJoin) throw new Error('this device cannot run a join on request')
      const instruction = verifyMoveInstruction(nodeHome, body.instruction)
      if (instruction.action !== 'join' || !instruction.join?.relayUrl || !instruction.join.tempKeyHex) {
        throw new Error('instruction names no room to join')
      }
      // The join waits for the admitter; the caller learns the outcome from the roster.
      void options.runMovedJoin(instruction).catch(() => {})
      return { started: true }
    }
    default:
      throw new Error('unknown move step')
  }
}

export interface MeshRpcPortOptions {
  /** Run a join on this device's behalf, for a `run` move instruction; absent refuses it. */
  runMovedJoin?: (instruction: MeshMoveInstruction) => Promise<unknown>
  /** Whether this host can carry other members' own connections to a member (`member-tunnel.ts`). */
  carries?: (memberKey: string) => boolean
}

type MeshHomePort = ReturnType<typeof meshHomePort>
type MeshRpcPort = MeshHomePort & { forMesh(meshId: string): MeshRpcPort | undefined }

/** What this host serves of its meshes, by the home of one of them. `forMesh` is the port of the mesh a client came in by, none once this host is no longer in it. */
export function meshRpcPort(nodeHome: string, options: MeshRpcPortOptions = {}): MeshRpcPort {
  return {
    ...meshHomePort(nodeHome, options),
    forMesh: (meshId) => {
      const home = meshHomeById(nodeHome, meshId)
      return home ? meshRpcPort(home, options) : undefined
    },
  }
}

/** One mesh's state, by its home. `nodeHome` on the port stays the device's: session state and protected paths are the device's. */
function meshHomePort(nodeHome: string, options: MeshRpcPortOptions) {
  return {
    roster: () => meshStatus(nodeHome),
    /** In a personal mesh the merged records go back, so one call brings both sides to the same roster. */
    sync: (records: unknown) => {
      const status = syncMeshRecords(nodeHome, Array.isArray(records) ? records as MeshRecord[] : [])
      return isPersonalMeshHome(nodeHome) ? { ...status, records: readMeshDocument(nodeHome)?.records ?? [] } : status
    },
    deliverRemoval: (records: unknown) => syncMeshRecords(nodeHome, Array.isArray(records) ? records as MeshRecord[] : []),
    move: (input: unknown) => handleMeshMove(nodeHome, input, options),
    /** Local limits are listed so a remote editor shows them locked; they are never written through the mesh. */
    listGrants: () => ({ grants: listCapabilityGrants(nodeHome), limits: enforcedMeshLimits(nodeHome) }),
    setGrants: (input: unknown, writerFingerprint?: string) => writeMeshGrants(nodeHome, input, writerFingerprint),
    grantsFor: (fingerprint: string) => admittedCapabilityGrants(nodeHome, fingerprint),
    ownGrantsFor: (fingerprint: string) => effectiveCapabilityGrants(nodeHome, fingerprint),
    passedOnTo: (fingerprint: string) => effectivePassedOnGrants(nodeHome, fingerprint),
    bind: (clientSessionId: string, proof: unknown) => {
      const key = verifyMeshBind(nodeHome, proof, clientSessionId)
      bindMeshClient(nodeHome, clientSessionId, key)
      return key
    },
    recordPeerReport: (memberKey: string, report: unknown) => recordMeshPeerReport(nodeHome, memberKey, report),
    memberOffers: (memberKey: string) => meshMemberOffers(nodeHome, memberKey),
    offerChains: (memberKey: string) => meshOfferChains(nodeHome, memberKey),
    exchangeRouteHints: (memberKey: string, hints: unknown) => exchangeMeshRouteHints(nodeHome, memberKey, hints),
    recordPassedOnSteps: (memberKey: string, steps: unknown) => recordPassedOnSteps(nodeHome, memberKey, steps),
    awayOrigins: (memberKey: string) => meshAwayOrigins(nodeHome, memberKey),
    carriedOrigins: (memberKey: string) => options.carries
      ? [...new Set(effectivePassedOnGrants(nodeHome, memberKey).map((grant) => grant.originMember.toLowerCase()))].filter(options.carries)
      : [],
    unbind: (clientSessionId: string) => {
      // A paired client may have bound in several meshes.
      for (const home of onlineMeshHomes(nodeHome)) {
        const member = unbindMeshClient(home, clientSessionId)
        if (member) recordPassedOnSteps(home, member, [])
      }
    },
    recordActivity: (entry: Parameters<typeof recordCapabilityActivity>[1]) => recordCapabilityActivity(nodeHome, entry),
    peers: openPeerArtifacts(deviceHome(nodeHome)),
    meshHome: nodeHome,
    nodeHome: deviceHome(nodeHome),
  }
}
