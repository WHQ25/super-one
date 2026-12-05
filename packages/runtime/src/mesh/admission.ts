import { createHash } from 'node:crypto'
import { hexToBytes, meshSigningBytes, type MeshEntry, type MeshRecord } from '@superone/shared/mesh/roster'
import { openNodeDatabase } from '../db/database'
import { verifyPayload, signPayload } from '../crypto/crypto-util'
import { resolveMeshDbPath } from './db-path'
import {
  addMeshMember,
  enableMeshSetting,
  replaceMeshDocument,
  readMeshDocument,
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
  })
  const entry = readMeshDocument(nodeHome)?.records.find(
    (record): record is MeshEntry => record.typ === 'entry' && record.key.toLowerCase() === fingerprint,
  )
  if (!entry) throw new Error('entry was not recorded')
  return { status, entry }
}

export function applyAcceptedJoin(nodeHome: string, document: MeshRosterDocument, adminFingerprint: string): MeshStatus {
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
  return status
}

export function learnMeshRecords(nodeHome: string, records: MeshRecord[]): MeshStatus {
  return syncMeshRecords(nodeHome, records)
}
