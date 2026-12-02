import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import {
  hexToBytes,
  mergeRoster,
  rosterRecordId,
  type MeshHandover,
  type MeshRecord,
  type MergedRoster,
  type RosterMember,
} from '@superone/shared/mesh/roster'
import { generateEd25519KeyPair } from '../crypto/crypto-util'
import { openNodeDatabase } from '../db/database'
import { loadOrCreateIdentity } from '../server/identity'
import { nodeIdentityPaths } from '../server/node-paths'
import { patchNodeAgentSettings } from '../settings/node-agent-settings'
import { resolveMeshDbPath } from './db-path'
import { deleteCapabilityGrants } from './grants'
import { notifyMeshGrantsRevoked } from './grant-watch'
import { legacyIdsInRecords, rememberLegacyIds } from './legacy-refusals'
import { openPeerArtifacts } from './peer-artifact'
import { nodeMeshVerifier, rawPublicKeyFromPem, signMeshRecord } from './sign'

export const ROSTER_KEY_FILE_WARNING =
  'The roster key is a file. A CLI node has no keychain, so any process that can read it can admit and remove devices.'

export interface RosterKeyStore {
  write(nodeHome: string, privateKeyPem: string): boolean
  read(nodeHome: string): string | null
  remove(nodeHome: string): void
}

let customRosterKeyStore: RosterKeyStore | null = null

export function registerRosterKeyStore(store: RosterKeyStore | null): void {
  customRosterKeyStore = store
}

export interface MeshRosterDocument {
  meshId: string
  ownerRosterPublicKey: string
  records: MeshRecord[]
}

export interface MeshStatus {
  inMesh: boolean
  meshId?: string
  ownerFingerprint?: string
  rosterHash?: string
  frozen?: boolean
  members?: RosterMember[]
  warning?: string
  message?: string
}

function paths(nodeHome: string) {
  return nodeIdentityPaths(nodeHome)
}

function writeSecret(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  writeFileSync(path, content, { encoding: 'utf8', mode: 0o600 })
  try {
    chmodSync(path, 0o600)
  } catch {}
}

function saveRosterKey(nodeHome: string, pem: string): boolean {
  if (customRosterKeyStore?.write(nodeHome, pem)) return true
  writeSecret(paths(nodeHome).rosterKey, pem)
  return false
}

function loadRosterKey(nodeHome: string): string {
  const fromStore = customRosterKeyStore?.read(nodeHome)
  if (fromStore) return fromStore
  const file = paths(nodeHome).rosterKey
  return existsSync(file) ? readFileSync(file, 'utf8') : ''
}

function deleteRosterKey(nodeHome: string): void {
  customRosterKeyStore?.remove(nodeHome)
  const key = paths(nodeHome).rosterKey
  if (existsSync(key)) rmSync(key)
}

function parseRoster(value: string): MeshRosterDocument | null {
  try {
    const parsed = JSON.parse(value) as MeshRosterDocument
    if (!parsed || typeof parsed.meshId !== 'string' || typeof parsed.ownerRosterPublicKey !== 'string' || !Array.isArray(parsed.records)) {
      return null
    }
    return parsed
  } catch {
    return null
  }
}

function readRosterFile(nodeHome: string): { document: MeshRosterDocument; mtimeMs: number } | null {
  const file = paths(nodeHome).meshRoster
  if (!existsSync(file)) return null
  const document = parseRoster(readFileSync(file, 'utf8'))
  if (!document) return null
  return { document, mtimeMs: statSync(file).mtimeMs }
}

function readRosterSqlite(nodeHome: string): { document: MeshRosterDocument; updatedAt: number } | null {
  const file = resolveMeshDbPath(nodeHome)
  if (!existsSync(file)) return null
  try {
    const db = openNodeDatabase(file)
    const row = db.prepare(`SELECT records_json, updated_at FROM mesh_roster ORDER BY updated_at DESC LIMIT 1`).get() as
      { records_json: string; updated_at: number } | undefined
    db.close()
    if (!row) return null
    const document = parseRoster(row.records_json)
    return document ? { document, updatedAt: row.updated_at } : null
  } catch {
    return null
  }
}

function sameRoster(left: MeshRosterDocument, right: MeshRosterDocument): boolean {
  return left.meshId === right.meshId && JSON.stringify(left.records) === JSON.stringify(right.records)
}

export function readMeshDocument(nodeHome: string): MeshRosterDocument | null {
  const file = readRosterFile(nodeHome)
  const stored = readRosterSqlite(nodeHome)
  if (stored && (!file || (!sameRoster(file.document, stored.document) && stored.updatedAt >= file.mtimeMs))) {
    writeRosterFile(nodeHome, stored.document)
    const merged = mergeMeshDocument(stored.document)
    if (merged) rememberLegacyIds(nodeHome, legacyIdsInRecords(merged.records))
    return stored.document
  }
  return file?.document ?? null
}

export function writeRosterFile(nodeHome: string, document: MeshRosterDocument): void {
  const file = paths(nodeHome).meshRoster
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  writeFileSync(file, `${JSON.stringify(document, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
}

export function upsertRosterRow(db: ReturnType<typeof openNodeDatabase>, document: MeshRosterDocument, merged: MergedRoster): void {
  db.prepare(`
    INSERT INTO mesh_roster (mesh_id, records_json, roster_hash, updated_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(mesh_id) DO UPDATE SET
      records_json = excluded.records_json,
      roster_hash = excluded.roster_hash,
      updated_at = excluded.updated_at
  `).run(document.meshId, JSON.stringify(document), merged.rosterHash, Date.now())
}

function writeDocument(nodeHome: string, document: MeshRosterDocument, merged: MergedRoster): void {
  writeRosterFile(nodeHome, document)
  try {
    const db = openNodeDatabase(resolveMeshDbPath(nodeHome))
    upsertRosterRow(db, document, merged)
    db.close()
  } catch {}
}

export function mergeMeshDocument(document: MeshRosterDocument): MergedRoster | null {
  const raw = hexToBytes(document.ownerRosterPublicKey)
  if (!raw) return null
  return mergeRoster(document.records, {
    meshId: document.meshId,
    ownerRosterPublicKey: raw,
    verifier: nodeMeshVerifier(),
  })
}

export function meshStatus(nodeHome: string): MeshStatus {
  const document = readMeshDocument(nodeHome)
  if (!document) return { inMesh: false, message: 'not in a mesh' }
  const merged = mergeMeshDocument(document)
  if (!merged || merged.members.length === 0) return { inMesh: false, message: 'not in a mesh' }
  const warning = existsSync(paths(nodeHome).rosterKey) ? ROSTER_KEY_FILE_WARNING : undefined
  return {
    inMesh: true,
    meshId: merged.meshId,
    ownerFingerprint: merged.ownerKey,
    rosterHash: merged.rosterHash,
    frozen: merged.frozen,
    members: merged.members,
    ...(warning ? { warning } : {}),
  }
}

export function createMesh(nodeHome: string, input: { name?: string; kind?: string } = {}): MeshStatus {
  const current = meshStatus(nodeHome)
  if (current.inMesh) return current
  const identity = loadOrCreateIdentity(nodeHome, input.name)
  const roster = generateEd25519KeyPair()
  const usedKeychain = saveRosterKey(nodeHome, roster.privateKeyPem)
  const meshRaw = rawPublicKeyFromPem(identity.publicKeyPem)
  const meshHex = Buffer.from(meshRaw).toString('hex')
  const rosterHex = Buffer.from(roster.publicKeyRaw).toString('hex')
  const record = signMeshRecord(roster.privateKeyPem, {
    typ: 'entry' as const,
    meshId: identity.publicKeyFingerprint,
    issuer: identity.publicKeyFingerprint,
    issuedAt: Date.now(),
    key: identity.publicKeyFingerprint,
    publicKey: meshHex,
    environmentId: identity.environmentId,
    name: input.name || identity.label || 'node',
    kind: input.kind || 'node',
    admin: true,
    epoch: 1,
    rosterKey: rosterHex,
    legacy: [] as string[],
  })
  const document: MeshRosterDocument = {
    meshId: identity.publicKeyFingerprint,
    ownerRosterPublicKey: rosterHex,
    records: [record],
  }
  const merged = mergeMeshDocument(document)
  if (!merged || !merged.members.some((member) => member.owner)) {
    throw new Error('mesh create did not admit the owner')
  }
  writeDocument(nodeHome, document, merged)
  const configPath = `${nodeHome}/config.json`
  patchNodeAgentSettings(configPath, { experimentalMeshEnabled: true })
  return {
    inMesh: true,
    meshId: merged.meshId,
    ownerFingerprint: merged.ownerKey,
    rosterHash: merged.rosterHash,
    frozen: merged.frozen,
    members: merged.members,
    ...(!usedKeychain ? { warning: ROSTER_KEY_FILE_WARNING } : {}),
  }
}

export function leaveMesh(nodeHome: string): MeshStatus {
  const state = resolveMeshDbPath(nodeHome)
  if (existsSync(state)) {
    const db = openNodeDatabase(state)
    try {
      db.prepare(`DELETE FROM mesh_roster`).run()
    } finally {
      db.close()
    }
  }
  const file = paths(nodeHome).meshRoster
  if (existsSync(file)) rmSync(file)
  deleteRosterKey(nodeHome)
  return meshStatus(nodeHome)
}

function requireDocument(nodeHome: string): { document: MeshRosterDocument; merged: MergedRoster; rosterPem: string } {
  const document = readMeshDocument(nodeHome)
  const rosterPem = loadRosterKey(nodeHome)
  if (!document || !rosterPem) throw new Error('not in a mesh')
  const merged = mergeMeshDocument(document)
  if (!merged) throw new Error('roster document is not valid')
  if (merged.frozen) throw new Error('roster is frozen due to conflicting handovers')
  return { document, merged, rosterPem }
}

export interface MeshMemberInput {
  key: string
  publicKey: string
  environmentId: string
  name: string
  kind?: string
  admin?: boolean
  rosterKey?: string
  legacy?: string[]
}

export function stageMeshEntry(nodeHome: string, input: MeshMemberInput): { document: MeshRosterDocument; merged: MergedRoster } {
  const { document, merged, rosterPem } = requireDocument(nodeHome)
  const identity = loadOrCreateIdentity(nodeHome)
  const self = merged.members.find((member) => member.key === identity.publicKeyFingerprint)
  if (!self?.admin && !self?.owner) throw new Error('this device cannot change the roster')
  if (input.admin && !self.owner) throw new Error('an admin cannot issue an admin')
  if (input.admin && !input.rosterKey) throw new Error('an admin entry requires a rosterKey')
  const normalizedKey = input.key.toLowerCase()
  if (merged.members.some((member) => member.environmentId === input.environmentId && member.key !== normalizedKey)) {
    throw new Error('environmentId is already used by another member')
  }
  const record = signMeshRecord(rosterPem, {
    typ: 'entry' as const,
    meshId: document.meshId,
    issuer: identity.publicKeyFingerprint,
    issuedAt: Date.now(),
    key: normalizedKey,
    publicKey: input.publicKey.toLowerCase(),
    environmentId: input.environmentId,
    name: input.name,
    kind: input.kind || 'node',
    admin: input.admin === true,
    epoch: nextEntryEpoch(document.records, normalizedKey),
    ...(input.admin && input.rosterKey ? { rosterKey: input.rosterKey.toLowerCase() } : {}),
    ...(input.legacy ? { legacy: input.legacy } : {}),
  })
  const next = { ...document, records: [...document.records, record] }
  const staged = mergeMeshDocument(next)
  if (!staged) throw new Error('roster document is not valid')
  return { document: next, merged: staged }
}

export function addMeshMember(nodeHome: string, input: MeshMemberInput): MeshStatus {
  const staged = stageMeshEntry(nodeHome, input)
  return commit(nodeHome, staged.document, staged.document.records)
}

export function removeMeshMember(nodeHome: string, input: { key: string; epoch: number; keep?: string[] }): MeshStatus {
  const { document, merged, rosterPem } = requireDocument(nodeHome)
  const identity = loadOrCreateIdentity(nodeHome)
  const targetKey = input.key.toLowerCase()
  const self = merged.members.find((member) => member.key === identity.publicKeyFingerprint)
  const target = merged.members.find((member) => member.key === targetKey)
  if (!self?.admin && !self?.owner) throw new Error('this device cannot change the roster')
  if ((target?.admin || target?.owner) && !self.owner) throw new Error('an admin cannot remove an admin')
  const verifier = nodeMeshVerifier()
  const resolvedKeep = input.keep ?? (target?.admin
    ? merged.records
      .filter((row) => row.typ !== 'delegation' && row.issuer.toLowerCase() === targetKey)
      .map((row) => rosterRecordId(verifier, row))
    : undefined)
  const record = signMeshRecord(rosterPem, {
    typ: 'removal' as const,
    meshId: document.meshId,
    issuer: identity.publicKeyFingerprint,
    issuedAt: Date.now(),
    key: targetKey,
    epoch: input.epoch,
    ...(resolvedKeep !== undefined ? { keep: resolvedKeep } : {}),
  })
  const status = commit(nodeHome, document, [...document.records, record])
  cleanupRemovedMember(nodeHome, targetKey)
  return status
}

function nextEntryEpoch(records: readonly { typ?: string; key?: string; epoch?: number }[], key: string): number {
  const target = key.toLowerCase()
  const prior = records.filter((record) => record.typ === 'entry' && record.key?.toLowerCase() === target)
  return prior.reduce((max, record) => Math.max(max, record.epoch ?? 1), 0) + 1
}

export function handoverMesh(nodeHome: string, input: { to: string; toRosterKey: string; number?: number; keep?: string[] }): MeshStatus {
  const { document, merged, rosterPem } = requireDocument(nodeHome)
  const identity = loadOrCreateIdentity(nodeHome)
  if (merged.ownerKey !== identity.publicKeyFingerprint) throw new Error('only the owner can hand the mesh over')
  const maxHandover = merged.records
    .filter((row): row is MeshHandover => row.typ === 'handover')
    .reduce((max, row) => Math.max(max, row.number), 0)
  const record = signMeshRecord(rosterPem, {
    typ: 'handover' as const,
    meshId: document.meshId,
    issuer: identity.publicKeyFingerprint,
    issuedAt: Date.now(),
    number: input.number ?? (maxHandover + 1),
    fromKey: identity.publicKeyFingerprint,
    toKey: input.to.toLowerCase(),
    toRosterKey: input.toRosterKey.toLowerCase(),
    ...(input.keep ? { keep: input.keep } : {}),
  })
  return commit(nodeHome, document, [...document.records, record])
}

function cleanupRemovedMember(nodeHome: string, targetKey: string): void {
  try {
    deleteCapabilityGrants(nodeHome, targetKey)
  } catch {}
  try {
    openPeerArtifacts(nodeHome).markRemoved(targetKey)
  } catch {}
  notifyMeshGrantsRevoked(nodeHome, targetKey)
}

export function syncMeshRecords(nodeHome: string, records: MeshRecord[]): MeshStatus {
  const document = readMeshDocument(nodeHome)
  if (!document) return { inMesh: false, message: 'not in a mesh' }
  const before = mergeMeshDocument(document)
  const beforeMembers = new Set((before?.members ?? []).map((member) => member.key))
  const status = commit(nodeHome, document, [...document.records, ...records])
  const afterMembers = new Set((status.members ?? []).map((member) => member.key))
  for (const key of beforeMembers) {
    if (!afterMembers.has(key)) cleanupRemovedMember(nodeHome, key)
  }
  const latest = readMeshDocument(nodeHome)
  for (const record of latest?.records ?? []) {
    if (record.typ === 'removal' && !afterMembers.has(record.key.toLowerCase())) {
      cleanupRemovedMember(nodeHome, record.key.toLowerCase())
    }
  }
  return status
}

function commit(nodeHome: string, document: MeshRosterDocument, records: MeshRecord[]): MeshStatus {
  const candidate = { ...document, records }
  const merged = mergeMeshDocument(candidate)
  if (!merged) throw new Error('roster document is not valid')
  const sanitized: MeshRosterDocument = {
    meshId: document.meshId,
    ownerRosterPublicKey: document.ownerRosterPublicKey,
    records: merged.records,
  }
  writeDocument(nodeHome, sanitized, merged)
  rememberLegacyIds(nodeHome, legacyIdsInRecords(merged.records))
  return meshStatus(nodeHome)
}

export function installMeshDocument(nodeHome: string, document: MeshRosterDocument): MeshStatus {
  const merged = mergeMeshDocument(document)
  if (!merged || merged.members.length === 0) throw new Error('roster document is not valid')
  const sanitized: MeshRosterDocument = {
    meshId: document.meshId,
    ownerRosterPublicKey: document.ownerRosterPublicKey,
    records: merged.records,
  }
  writeDocument(nodeHome, sanitized, merged)
  rememberLegacyIds(nodeHome, legacyIdsInRecords(merged.records))
  return meshStatus(nodeHome)
}

/**
 * Install the roster a join returned as this device's only mesh. A different
 * mesh the device was in before is removed only now, once that roster was
 * accepted: its roster row and its roster signing key, as `leaveMesh` would.
 * Rejoining the same mesh keeps the roster key, which only that mesh's owner
 * holds. A join that fails earlier leaves the current mesh as it was.
 */
export function replaceMeshDocument(nodeHome: string, document: MeshRosterDocument): MeshStatus {
  const previous = readMeshDocument(nodeHome)
  const status = installMeshDocument(nodeHome, document)
  if (!previous || previous.meshId === document.meshId) return status
  const db = openNodeDatabase(resolveMeshDbPath(nodeHome))
  try {
    db.prepare(`DELETE FROM mesh_roster WHERE mesh_id <> ?`).run(document.meshId)
  } finally {
    db.close()
  }
  deleteRosterKey(nodeHome)
  return meshStatus(nodeHome)
}

export function mergeInAnyOrder(document: MeshRosterDocument, orders: MeshRecord[][]): string[] {
  const raw = hexToBytes(document.ownerRosterPublicKey)
  if (!raw) return []
  return orders.map((records) =>
    mergeRoster(records, {
      meshId: document.meshId,
      ownerRosterPublicKey: raw,
      verifier: nodeMeshVerifier(),
    }).rosterHash,
  )
}
