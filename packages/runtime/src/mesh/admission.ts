import { createHash, randomUUID } from 'node:crypto'
import { hexToBytes, meshSigningBytes, type MeshEntry, type MeshRecord } from '@superone/shared/mesh/roster'
import { capabilitiesInEverything } from '@superone/shared/environment'
import { openNodeDatabase } from '../db/database'
import { verifyPayload, signPayload } from '../crypto/crypto-util'
import { loadOrCreateIdentity } from '../server/identity'
import { resolveMeshDbPath } from './db-path'
import { legacyIdsInRecords, rememberLegacyIds } from './legacy-refusals'
import {
  addMeshMember,
  replaceMeshDocument,
  meshStatus,
  readMeshDocument,
  stageMeshEntry,
  syncMeshRecords,
  upsertRosterRow,
  writeRosterFile,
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
  legacy: string[]
}

export function meshJoinSigningBytes(body: MeshJoinBody): Uint8Array {
  return meshSigningBytes({ ...body, typ: 'join' })
}

export function signMeshJoin(privateKeyPem: string, body: MeshJoinBody): string {
  return signPayload(privateKeyPem, Buffer.from(meshJoinSigningBytes(body)))
}

export function acceptMeshJoin(nodeHome: string, signed: MeshJoinBody & { signature: string }): { status: MeshStatus; entry: MeshEntry } {
  const { signature, ...rawBody } = signed
  const body: MeshJoinBody = {
    meshId: rawBody.meshId,
    roomId: rawBody.roomId,
    code: rawBody.code,
    key: rawBody.key,
    publicKey: rawBody.publicKey,
    name: rawBody.name,
    kind: rawBody.kind,
    environmentId: rawBody.environmentId,
    legacy: Array.isArray(rawBody.legacy) ? rawBody.legacy.filter((item): item is string => typeof item === 'string') : [],
  }
  if (!/^\d{6}$/.test(body.code)) throw new Error('confirmation code must be six digits')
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
    legacy: body.legacy,
  })
  const entry = readMeshDocument(nodeHome)?.records.find(
    (record): record is MeshEntry => record.typ === 'entry' && record.key.toLowerCase() === fingerprint,
  )
  if (!entry) throw new Error('entry was not recorded')
  return { status, entry }
}

export function applyAcceptedJoin(nodeHome: string, document: MeshRosterDocument, adminFingerprint: string): MeshStatus {
  const status = replaceMeshDocument(nodeHome, document)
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
  return status
}

export interface LegacyConversion {
  key: string
  publicKey: string
  environmentId: string
  name: string
  kind?: string
  legacy: string[]
  clientSessionId: string
}

export type ConversionResult =
  | { committed: false }
  | { committed: true; published: false; clientSessionId: string }
  | { committed: true; status: MeshStatus; clientSessionId: string }

export function convertLegacyPairing(
  nodeHome: string,
  input: LegacyConversion,
  opts?: { interruptBeforeCommit?: boolean; interruptBeforeRosterFile?: boolean },
): ConversionResult {
  const current = meshStatus(nodeHome)
  if (!current.inMesh) throw new Error('not in a mesh')
  const identity = loadOrCreateIdentity(nodeHome)
  const self = current.members?.find((member) => member.key === identity.publicKeyFingerprint)
  if (!self?.admin && !self?.owner) throw new Error('this device cannot change the roster')
  if (opts?.interruptBeforeCommit) return { committed: false }
  const normalizedKey = input.key.toLowerCase()
  const staged = stageMeshEntry(nodeHome, { ...input, key: normalizedKey })

  const db = openNodeDatabase(resolveMeshDbPath(nodeHome))
  const existing = db.prepare(`SELECT client_session_id FROM mesh_client_sessions WHERE member_fingerprint = ?`).get(normalizedKey) as { client_session_id: string } | undefined
  const meshSessionId = existing?.client_session_id ?? randomUUID()
  const now = Date.now()
  const pem = pemFromRawPublicKey(hexToBytes(input.publicKey) ?? new Uint8Array())
  const grants = capabilitiesInEverything()
  try {
    db.exec('BEGIN')
    if (!existing) {
      db.prepare(
        `INSERT INTO mesh_client_sessions
         (client_session_id, member_fingerprint, public_key_pem, kind, suspended, paused, created_at, last_used_at)
         VALUES (?, ?, ?, ?, 0, 0, ?, ?)`,
      ).run(meshSessionId, normalizedKey, pem, input.kind || 'phone', now, now)
    }
    db.prepare(`DELETE FROM capability_grants WHERE member_fingerprint = ? AND (origin_member = '' OR origin_member = ?)`).run(normalizedKey, normalizedKey)
    const insert = db.prepare(
      `INSERT INTO capability_grants (member_fingerprint, origin_member, capability_id, scope_json, written_by) VALUES (?, '', ?, NULL, ?)`,
    )
    for (const capability of grants) insert.run(normalizedKey, capability, identity.publicKeyFingerprint)
    db.prepare(`UPDATE sessions SET controller_client_session_id = ? WHERE controller_client_session_id = ?`).run(meshSessionId, input.clientSessionId)
    db.prepare(`UPDATE control_leases SET holder_client_id = ? WHERE holder_client_id = ?`).run(meshSessionId, input.clientSessionId)
    db.prepare(`UPDATE client_sessions SET revoked_at = ? WHERE client_session_id = ? AND revoked_at IS NULL`).run(now, input.clientSessionId)
    upsertRosterRow(db, staged.document, staged.merged)
    db.exec('COMMIT')
  } catch (err) {
    try { db.exec('ROLLBACK') } catch {}
    db.close()
    throw err
  }
  db.close()
  if (opts?.interruptBeforeRosterFile) return { committed: true, published: false, clientSessionId: meshSessionId }
  const sanitized: MeshRosterDocument = {
    meshId: staged.document.meshId,
    ownerRosterPublicKey: staged.document.ownerRosterPublicKey,
    records: staged.merged.records,
  }
  writeRosterFile(nodeHome, sanitized)
  rememberLegacyIds(nodeHome, legacyIdsInRecords(staged.merged.records))
  return { committed: true, status: meshStatus(nodeHome), clientSessionId: meshSessionId }
}

export function learnMeshRecords(nodeHome: string, records: MeshRecord[]): MeshStatus {
  return syncMeshRecords(nodeHome, records)
}
