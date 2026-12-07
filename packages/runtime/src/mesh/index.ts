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

import { meshStatus, syncMeshRecords } from './store'
import { listCapabilityGrants, recordCapabilityActivity } from './grants'
import { bindMeshClient, recordMeshPeerReport, unbindMeshClient, verifyMeshBind } from './peer-links'
import { meshOfferChains, writeMeshGrants } from './delegations'
import { acceptMeshWithdrawal, forwardMeshWithdrawal, meshLeaseGrants, presentMeshLease, vouchMeshChain, type MeshUpstream } from './vouchers'
import { effectiveCapabilityGrants, effectivePassedOnGrants, readMeshLocalLimits } from './local-limits'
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
  /** This host's links to other members, for a voucher it asks its granter for and a withdrawal it passes on. */
  upstream?: MeshUpstream
  /** Whether this host holds back a member's access: no voucher is given to one it does. */
  hold?: (fingerprint: string) => { suspended: boolean; paused: boolean } | null
}

export function meshRpcPort(nodeHome: string, options: MeshRpcPortOptions = {}) {
  return {
    roster: () => meshStatus(nodeHome),
    sync: (records: unknown) => syncMeshRecords(nodeHome, Array.isArray(records) ? records as MeshRecord[] : []),
    deliverRemoval: (records: unknown) => syncMeshRecords(nodeHome, Array.isArray(records) ? records as MeshRecord[] : []),
    move: (input: unknown) => handleMeshMove(nodeHome, input, options),
    /** Local limits are listed so a remote editor shows them locked; they are never written through the mesh. */
    listGrants: () => ({ grants: listCapabilityGrants(nodeHome), limits: readMeshLocalLimits(nodeHome) }),
    setGrants: (input: unknown, writerFingerprint?: string) => writeMeshGrants(nodeHome, input, writerFingerprint),
    grantsFor: (fingerprint: string) => effectiveCapabilityGrants(nodeHome, fingerprint),
    passedOnTo: (fingerprint: string) => effectivePassedOnGrants(nodeHome, fingerprint),
    bind: (clientSessionId: string, proof: unknown) => {
      const key = verifyMeshBind(nodeHome, proof, clientSessionId)
      bindMeshClient(nodeHome, clientSessionId, key)
      return key
    },
    recordPeerReport: (memberKey: string, report: unknown) => recordMeshPeerReport(nodeHome, memberKey, report),
    offerChains: (memberKey: string) => meshOfferChains(nodeHome, memberKey),
    exchangeRouteHints: (memberKey: string, hints: unknown) => exchangeMeshRouteHints(nodeHome, memberKey, hints),
    unbind: (clientSessionId: string) => unbindMeshClient(nodeHome, clientSessionId),
    presentChain: (connection: object, memberKey: string, proof: unknown) => presentMeshLease(nodeHome, connection, memberKey, proof),
    leaseGrants: (connection: object) => meshLeaseGrants(connection),
    vouch: async (memberKey: string, chain: unknown) => {
      // A member signs only while it serves the receiver at all.
      const hold = options.hold?.(memberKey)
      if (hold?.suspended || hold?.paused) return { ok: false as const, reason: hold.suspended ? 'suspended' : 'paused' }
      return vouchMeshChain(nodeHome, memberKey, chain, options.upstream)
    },
    withdraw: (withdrawal: unknown, from?: string) => {
      const taken = acceptMeshWithdrawal(nodeHome, withdrawal)
      if (!taken) return null
      // New here and about another member's capabilities: it goes on toward that provider.
      if (taken.fresh && !taken.provider && options.upstream) {
        forwardMeshWithdrawal(nodeHome, taken.withdrawal, options.upstream, from)
      }
      return { fresh: taken.fresh }
    },
    recordActivity: (entry: Parameters<typeof recordCapabilityActivity>[1]) => recordCapabilityActivity(nodeHome, entry),
    peers: openPeerArtifacts(nodeHome),
    nodeHome,
  }
}
