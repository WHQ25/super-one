import { createHash } from 'node:crypto'
import { hexToBytes, meshSigningBytes, type MeshEntry, type MeshRecord, type MeshRouteHint } from '@superone/shared/mesh/roster'
import { openNodeDatabase } from '../db/database'
import { verifyPayload, signPayload } from '../crypto/crypto-util'
import { resolveMeshDbPath } from './db-path'
import {
  addMeshMember,
  enableMeshSetting,
  installPersonalMesh,
  mergeMeshDocument,
  replaceMeshDocument,
  readMeshDocument,
  storeRosterKey,
  syncMeshRecords,
  type MeshRosterDocument,
  type MeshStatus,
} from './store'
import { pemFromRawPublicKey } from './sign'

export interface MeshJoinBody {
  meshId: string
  roomId: string
  code: string
  key: string
  publicKey: string
  name: string
  kind: string
  environmentId: string
  /** The joiner's roster public key, kept on its entry so an owner can make it an admin later. */
  rosterKey?: string
  /** Where the joiner answers, e.g. the relay that holds its room. */
  routes?: MeshRouteHint[]
}

/** The signed fields of a join request, without anything else a frame carried. */
export function joinBodyFields(raw: MeshJoinBody): MeshJoinBody {
  const routes = Array.isArray(raw.routes)
    ? raw.routes.filter((route) => route && typeof route.url === 'string').map((route) => ({ url: route.url }))
    : []
  return {
    meshId: raw.meshId,
    roomId: raw.roomId,
    code: raw.code,
    key: raw.key,
    publicKey: raw.publicKey,
    name: raw.name,
    kind: raw.kind,
    environmentId: raw.environmentId,
    ...(typeof raw.rosterKey === 'string' && /^[0-9a-f]{64}$/i.test(raw.rosterKey) ? { rosterKey: raw.rosterKey.toLowerCase() } : {}),
    ...(routes.length > 0 ? { routes } : {}),
  }
}

export function meshJoinSigningBytes(body: MeshJoinBody): Uint8Array {
  return meshSigningBytes({ ...body, typ: 'join' })
}

export function signMeshJoin(privateKeyPem: string, body: MeshJoinBody): string {
  return signPayload(privateKeyPem, Buffer.from(meshJoinSigningBytes(body)))
}

/**
 * Whether a device that joins a personal mesh controls the others, unless the
 * person who adds it says otherwise. A node may be open to the internet, so
 * it is only used by the others; a phone runs nothing, so it only controls.
 */
export function joinsAsController(kind: string, chosen?: boolean): boolean {
  return kind === 'phone' || (chosen ?? kind !== 'node')
}

export function acceptMeshJoin(
  nodeHome: string,
  signed: MeshJoinBody & { signature: string },
  /** Personal mesh: the role chosen for the device; absent takes the one its kind starts with. */
  controller?: boolean,
): { status: MeshStatus; entry: MeshEntry } {
  const { signature, ...rawBody } = signed
  const body = joinBodyFields(rawBody)
  if (!/^[A-Za-z0-9_-]{6,128}$/.test(body.code)) throw new Error('confirmation code is invalid')
  const raw = hexToBytes(body.publicKey)
  if (!raw || raw.length !== 32) throw new Error('invalid public key')
  const fingerprint = createHash('sha256').update(raw).digest('hex')
  if (fingerprint !== body.key.toLowerCase()) throw new Error('public key does not match the member')
  const pem = pemFromRawPublicKey(raw)
  if (!verifyPayload(pem, Buffer.from(meshJoinSigningBytes(body)), signature)) {
    throw new Error('join signature failed')
  }
  const status = addMeshMember(nodeHome, {
    key: fingerprint,
    publicKey: body.publicKey.toLowerCase(),
    environmentId: body.environmentId,
    name: body.name,
    kind: body.kind,
    controller: joinsAsController(body.kind, controller),
    ...(body.rosterKey ? { rosterKey: body.rosterKey } : {}),
    ...(body.routes ? { routes: body.routes } : {}),
  })
  const epoch = status.members?.find((member) => member.key === fingerprint)?.epoch
  const entry = readMeshDocument(nodeHome)?.records.find(
    (record): record is MeshEntry => record.typ === 'entry' && record.key.toLowerCase() === fingerprint && record.epoch === epoch,
  )
  if (!entry) throw new Error('entry was not recorded')
  return { status, entry }
}

/** Install the roster a join returned. A personal mesh goes online next to the others; a managed one takes the managed slot. */
export function applyAcceptedJoin(
  nodeHome: string,
  document: MeshRosterDocument,
  adminFingerprint: string,
  options: { rosterPem?: string; worker?: boolean } = {},
): MeshStatus {
  if (mergeMeshDocument(document)?.type === 'personal') {
    return installPersonalMesh(nodeHome, document, { worker: options.worker ?? true, ...(options.rosterPem ? { rosterPem: options.rosterPem } : {}) }).status
  }
  const status = replaceMeshDocument(nodeHome, document)
  enableMeshSetting(nodeHome)
  const adminKey = adminFingerprint.toLowerCase()
  const db = openNodeDatabase(resolveMeshDbPath(nodeHome))
  try {
    db.prepare(`DELETE FROM capability_grants WHERE member_fingerprint = ? AND (origin_member = '' OR origin_member = ?)`).run(adminKey, adminKey)
    db.prepare(
      `INSERT INTO capability_grants (member_fingerprint, origin_member, capability_id, scope_json, written_by) VALUES (?, '', 'access', NULL, ?)`,
    ).run(adminKey, adminKey)
  } finally {
    db.close()
  }
  return options.rosterPem ? storeRosterKey(nodeHome, options.rosterPem) : status
}

export function learnMeshRecords(nodeHome: string, records: MeshRecord[]): MeshStatus {
  return syncMeshRecords(nodeHome, records)
}
