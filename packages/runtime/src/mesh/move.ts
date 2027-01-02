import { hexToBytes, meshSigningBytes, type MergedRoster } from '@superone/shared/mesh/roster'
import { loadOrCreateIdentity } from '../server/identity'
import type { OpenPairRoomSocket } from '@superone/relay-client/pair-room'
import { applyAcceptedJoin, signMeshJoin, type MeshJoinBody } from './admission'
import { startMeshJoin, type MeshJoinOptions } from './join'
import { limitedCapabilities } from './local-limits'
import { nodeMeshVerifier, rawPublicKeyFromPem, signMeshRecord } from './sign'
import {
  activeRosterKey,
  mergeMeshDocument,
  meshHomeById,
  type MeshRosterDocument,
  meshStatus,
  type MeshStatus,
  readActiveMeshMeta,
  readMeshDocument,
  readMeshProfile,
  switchMeshProfile,
  writeActiveMeshMeta,
} from './store'

/**
 * An owner or admin moves another member between meshes.
 */
export interface MeshMoveInstruction {
  typ: 'move'
  action: 'join' | 'leave'
  /** The mesh the moved member trusts for it: its active mesh to join, the profile it returns to on leave. */
  trustMeshId: string
  issuer: string
  member: string
  issuedAt: number
  /** The room and code of the mesh to join; `relayUrl` and `tempKeyHex` when the member runs the join itself. */
  join?: { meshId: string; roomId: string; code: string; relayUrl?: string; tempKeyHex?: string }
  sig: string
}

/** How long a signed instruction stays usable. */
const MOVE_TTL_MS = 10 * 60_000

export function signMoveInstruction(rosterPem: string, instruction: Omit<MeshMoveInstruction, 'typ' | 'sig'>): MeshMoveInstruction {
  return signMeshRecord(rosterPem, { typ: 'move' as const, ...instruction })
}

function trustedRoster(nodeHome: string, instruction: MeshMoveInstruction): MergedRoster | null {
  const document = instruction.action === 'join'
    ? readMeshDocument(nodeHome)
    : readMeshProfile(nodeHome, instruction.trustMeshId)?.document
  if (!document || document.meshId !== instruction.trustMeshId) return null
  return mergeMeshDocument(document)
}

/**
 * Check an instruction on the moved member: it names this device, is fresh,
 * is signed with the roster key of an owner or admin of the trusted mesh, and
 * that member's `access` is not blocked here.
 */
export function verifyMoveInstruction(nodeHome: string, raw: unknown, now = Date.now()): MeshMoveInstruction {
  const instruction = raw as MeshMoveInstruction
  if (!instruction || instruction.typ !== 'move' || (instruction.action !== 'join' && instruction.action !== 'leave')) {
    throw new Error('malformed move instruction')
  }
  const self = loadOrCreateIdentity(nodeHome).publicKeyFingerprint
  if (String(instruction.member).toLowerCase() !== self) throw new Error('move instruction names another device')
  if (!Number.isFinite(instruction.issuedAt) || Math.abs(now - instruction.issuedAt) > MOVE_TTL_MS) {
    throw new Error('move instruction expired')
  }
  if (instruction.action === 'join' && !instruction.join) throw new Error('move instruction names no mesh to join')
  const roster = trustedRoster(nodeHome, instruction)
  if (!roster) throw new Error('move instruction names a mesh this device does not trust')
  const issuerKey = String(instruction.issuer).toLowerCase()
  const issuer = roster.members.find((member) => member.key === issuerKey)
  if (!issuer || (!issuer.owner && !issuer.admin)) throw new Error('only an owner or admin can move this device')
  const rosterKey = issuer.rosterKey ? hexToBytes(issuer.rosterKey) : null
  const sig = Buffer.from(String(instruction.sig ?? ''), 'base64url')
  if (!rosterKey || !nodeMeshVerifier().verify(rosterKey, meshSigningBytes(instruction), sig)) {
    throw new Error('move instruction signature failed')
  }
  if (limitedCapabilities(nodeHome, issuerKey).has('access')) {
    throw new Error('this device blocks access for the mover')
  }
  return instruction
}

/** The moved member signs its own join request for the room the instruction names. */
export function prepareMovedJoin(nodeHome: string, raw: unknown): MeshJoinBody & { signature: string } {
  const instruction = verifyMoveInstruction(nodeHome, raw)
  if (instruction.action !== 'join') throw new Error('not a join instruction')
  const identity = loadOrCreateIdentity(nodeHome)
  const entry = mergeMeshDocument(readMeshDocument(nodeHome)!)?.members.find((member) => member.key === identity.publicKeyFingerprint)
  const body: MeshJoinBody = {
    meshId: instruction.join!.meshId,
    roomId: instruction.join!.roomId,
    code: instruction.join!.code,
    key: identity.publicKeyFingerprint,
    publicKey: Buffer.from(rawPublicKeyFromPem(identity.publicKeyPem)).toString('hex'),
    name: entry?.name || identity.label || 'device',
    kind: entry?.kind || 'node',
    environmentId: identity.environmentId,
    ...(entry?.routes.length ? { routes: entry.routes } : {}),
  }
  return { ...body, signature: signMeshJoin(identity.privateKeyPem, body) }
}

/** The moved member installs the roster the new mesh returned; its current mesh becomes a profile. */
export function commitMovedJoin(nodeHome: string, raw: unknown, document: MeshRosterDocument, adminFingerprint: string): MeshStatus {
  const instruction = verifyMoveInstruction(nodeHome, raw)
  if (instruction.action !== 'join' || document?.meshId !== instruction.join!.meshId) throw new Error('roster is not for the instructed mesh')
  const self = loadOrCreateIdentity(nodeHome).publicKeyFingerprint
  if (!mergeMeshDocument(document)?.members.some((member) => member.key === self)) {
    throw new Error('returned roster does not include this device')
  }
  const status = applyAcceptedJoin(nodeHome, document, adminFingerprint)
  writeActiveMeshMeta(nodeHome, { movedBy: instruction.issuer.toLowerCase() })
  return status
}

/** The moved member returns to the profile the instruction names. */
export function applyMovedLeave(nodeHome: string, raw: unknown): MeshStatus {
  const instruction = verifyMoveInstruction(nodeHome, raw)
  if (instruction.action !== 'leave') throw new Error('not a leave instruction')
  return switchMeshProfile(nodeHome, instruction.trustMeshId)
}

/** Sign join instructions for members of the active mesh this device may move. */
export function signMoveJoins(
  nodeHome: string,
  members: readonly string[],
  join: NonNullable<MeshMoveInstruction['join']>,
): MeshMoveInstruction[] {
  const document = readMeshDocument(nodeHome)
  const rosterPem = activeRosterKey(nodeHome)
  if (!document || !rosterPem) throw new Error('only an owner or admin can move members')
  const issuer = loadOrCreateIdentity(nodeHome).publicKeyFingerprint
  return members.map((member) => signMoveInstruction(rosterPem, {
    action: 'join',
    trustMeshId: document.meshId,
    issuer,
    member: member.toLowerCase(),
    issuedAt: Date.now(),
    join,
  }))
}

/**
 * Sign leave instructions for the members this device carried into the
 * active mesh. They return to the profile this device returns to, signed with
 * the roster key it holds there.
 */
export function signMoveLeaves(nodeHome: string, returnMeshId: string): MeshMoveInstruction[] {
  const brought = readActiveMeshMeta(nodeHome).brought ?? []
  if (brought.length === 0) return []
  const profile = readMeshProfile(nodeHome, returnMeshId)
  if (!profile?.rosterPem) throw new Error('this device holds no roster key in the mesh it returns to')
  const issuer = loadOrCreateIdentity(nodeHome).publicKeyFingerprint
  return brought.map((member) => signMoveInstruction(profile.rosterPem, {
    action: 'leave',
    trustMeshId: returnMeshId,
    issuer,
    member,
    issuedAt: Date.now(),
  }))
}

/**
 * Run the join a verified instruction names, on this device, alone: an admin
 * phone has a desktop of its mesh join another mesh on its behalf.
 */
export function runInstructedJoin(
  nodeHome: string,
  instruction: MeshMoveInstruction,
  opts: MeshJoinOptions & { openSocket: OpenPairRoomSocket },
): Promise<unknown> {
  const join = instruction.join
  if (!join?.relayUrl || !join.tempKeyHex) return Promise.reject(new Error('instruction names no room to join'))
  // The mesh the instruction came by, which may be a personal one while the managed slot is empty.
  const trusted = meshHomeById(nodeHome, instruction.trustMeshId)
  const routes = trusted === null ? undefined : meshStatus(trusted).members
    ?.find((member) => member.key === instruction.member)?.routes
  return startMeshJoin(nodeHome, {
    relayUrl: join.relayUrl,
    channelId: join.roomId,
    tempKeyHex: join.tempKeyHex,
    code: join.code,
    meshId: join.meshId,
    ...(routes?.length ? { routes } : {}),
    ...opts,
  }).done.then((joined) => {
    if (readMeshDocument(nodeHome)?.meshId === join.meshId) writeActiveMeshMeta(nodeHome, { movedBy: instruction.issuer.toLowerCase() })
    return joined
  })
}

