import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { MeshSummaryView } from '@superone/shared/mesh/devices-view'
import {
  hexToBytes,
  mergeRoster,
  personalMeshId,
  rosterRecordId,
  type MeshHandover,
  type MeshRecord,
  type MeshRouteHint,
  type MeshType,
  type MergedRoster,
  type RosterMember,
} from '@superone/shared/mesh/roster'
import { generateEd25519KeyPair } from '../crypto/crypto-util'
import { openNodeDatabase } from '../db/database'
import { loadOrCreateIdentity } from '../server/identity'
import { nodeIdentityPaths } from '../server/node-paths'
import { writeSecretFile } from '../server/secret-file'
import { patchNodeAgentSettings } from '../settings/node-agent-settings'
import { resolveMeshDbPath } from './db-path'
import { deleteCapabilityGrants } from './grants'
import { notifyAllMeshGrantsRevoked, notifyMeshGrantsRevoked, notifyMeshOffersChanged } from './grant-watch'
import { fileCache } from './file-cache'
import { deviceHome, isPersonalMeshHome, keptPersonalMeshHome, onlineMeshHomes, personalMeshHome, personalMeshHomes, readPersonalMeshSettings, writePersonalMeshSettings } from './homes'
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
  type?: MeshType
  /** Personal mesh: its name. */
  name?: string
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

function saveRosterKey(nodeHome: string, pem: string): boolean {
  if (customRosterKeyStore?.write(nodeHome, pem)) return true
  writeSecretFile(paths(nodeHome).rosterKey, pem)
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

/**
 * The roster of a home. Whoever changes it writes the file first, in any
 * process, so it is read again only when the file changes. Callers share
 * the document and must not change it.
 */
export const readMeshDocument = fileCache((nodeHome) => paths(nodeHome).meshRoster, (nodeHome): MeshRosterDocument | null => {
  const file = readRosterFile(nodeHome)
  const stored = readRosterSqlite(nodeHome)
  if (stored && (!file || (!sameRoster(file.document, stored.document) && stored.updatedAt >= file.mtimeMs))) {
    writeRosterFile(nodeHome, stored.document)
    return stored.document
  }
  return file?.document ?? null
})

function writeRosterFile(nodeHome: string, document: MeshRosterDocument): void {
  const file = paths(nodeHome).meshRoster
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  writeFileSync(file, `${JSON.stringify(document, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
}

function upsertRosterRow(db: ReturnType<typeof openNodeDatabase>, document: MeshRosterDocument, merged: MergedRoster): void {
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
  } catch {
    // best effort: the roster file written above is the source of truth
  }
}

/** A merge checks every signature, so each document is merged once. */
const mergedDocuments = new WeakMap<MeshRosterDocument, MergedRoster>()

export function mergeMeshDocument(document: MeshRosterDocument): MergedRoster | null {
  const known = mergedDocuments.get(document)
  if (known) return known
  const raw = hexToBytes(document.ownerRosterPublicKey)
  if (!raw) return null
  const merged = mergeRoster(document.records, {
    meshId: document.meshId,
    ownerRosterPublicKey: raw,
    verifier: nodeMeshVerifier(),
  })
  mergedDocuments.set(document, merged)
  return merged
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
    type: merged.type,
    ...(merged.name ? { name: merged.name } : {}),
    ownerFingerprint: merged.ownerKey,
    rosterHash: merged.rosterHash,
    frozen: merged.frozen,
    members: merged.members,
    ...(warning ? { warning } : {}),
  }
}

/**
 * The home of the mesh an id names, or of the managed one without an id. Null
 * when this device is not in it now, so what is asked in one mesh is never
 * answered from another.
 */
export function meshHomeById(nodeHome: string, meshId: string | undefined): string | null {
  const managed = deviceHome(nodeHome)
  if (meshId === undefined) return managed
  const personal = keptPersonalMeshHome(nodeHome, meshId)
  if (personal) return readPersonalMeshSettings(personal).left ? null : personal
  return readMeshDocument(managed)?.meshId === meshId.toLowerCase() ? managed : null
}

export interface FoundMeshMember {
  /** Home of the mesh the device is a member of. */
  home: string
  member: RosterMember
}

/** A device among the members of every mesh this device is in now, once for each mesh that has it. */
export function findMeshMembers(nodeHome: string, matches: (member: RosterMember) => boolean): FoundMeshMember[] {
  return onlineMeshHomes(nodeHome).flatMap((home) =>
    (meshStatus(home).members ?? []).filter(matches).map((member) => ({ home, member })))
}

export function findMeshMember(nodeHome: string, matches: (member: RosterMember) => boolean): FoundMeshMember | null {
  return findMeshMembers(nodeHome, matches)[0] ?? null
}

/** Whether this device is in any mesh now. */
export function inAnyMesh(nodeHome: string): boolean {
  return onlineMeshHomes(nodeHome).some((home) => meshStatus(home).inMesh)
}

/** Whether this device is in a personal mesh now. */
export function inPersonalMesh(nodeHome: string): boolean {
  return onlineMeshHomes(nodeHome).some((home) => isPersonalMeshHome(home) && meshStatus(home).inMesh)
}

/** A member's roster name, by environment id, in any mesh this device is in. */
export function meshMemberName(nodeHome: string, environmentId: string): string | undefined {
  return findMeshMember(nodeHome, (row) => row.environmentId === environmentId)?.member.name
}

/** A node in a mesh serves it: the setting gates the mesh channel and `mesh.*`. */
export function enableMeshSetting(nodeHome: string): void {
  patchNodeAgentSettings(`${deviceHome(nodeHome)}/config.json`, { experimentalMeshEnabled: true })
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
  enableMeshSetting(nodeHome)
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

/**
 * Facts about how this device came to the active mesh, kept with its
 * profile: the members it carried in, and the device that moved it here.
 */
export interface ActiveMeshMeta {
  brought?: string[]
  movedBy?: string
}

function activeMetaPath(nodeHome: string): string {
  return join(paths(nodeHome).secretsDir, 'mesh-active.json')
}

export function readActiveMeshMeta(nodeHome: string): ActiveMeshMeta {
  try {
    const parsed = JSON.parse(readFileSync(activeMetaPath(nodeHome), 'utf8')) as ActiveMeshMeta
    return {
      ...(Array.isArray(parsed.brought) ? { brought: parsed.brought.filter((key) => typeof key === 'string') } : {}),
      ...(typeof parsed.movedBy === 'string' ? { movedBy: parsed.movedBy } : {}),
    }
  } catch {
    return {}
  }
}

export function writeActiveMeshMeta(nodeHome: string, meta: ActiveMeshMeta): void {
  writeSecretFile(activeMetaPath(nodeHome), `${JSON.stringify(meta)}\n`)
}

/** Drop the active mesh from this device: its roster row, roster file and roster key. */
function clearActiveMesh(nodeHome: string): void {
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
  rmSync(activeMetaPath(nodeHome), { force: true })
  deleteRosterKey(nodeHome)
}

export interface MeshProfile {
  meshId: string
  archivedAt: number
  ownerFingerprint?: string
  ownerName?: string
  memberCount: number
}

const PROFILE_META = 'profile.json'

function profilesRoot(nodeHome: string): string {
  return join(paths(nodeHome).secretsDir, 'mesh-profiles')
}

/**
 * An archived mesh lives in its own directory shaped like a node home, so the
 * roster file and the roster key (in the keychain store when one is registered)
 * use the same paths and stores as the active mesh.
 */
function profileHome(nodeHome: string, meshId: string): string {
  if (!/^[0-9a-f]{16,128}$/i.test(meshId)) throw new Error('invalid mesh id')
  return join(profilesRoot(nodeHome), meshId.toLowerCase())
}

function readProfileMeta(home: string): ActiveMeshMeta & { archivedAt: number } {
  try {
    const parsed = JSON.parse(readFileSync(join(home, PROFILE_META), 'utf8')) as ActiveMeshMeta & { archivedAt?: number }
    return {
      archivedAt: Number(parsed.archivedAt) || 0,
      ...(Array.isArray(parsed.brought) ? { brought: parsed.brought } : {}),
      ...(typeof parsed.movedBy === 'string' ? { movedBy: parsed.movedBy } : {}),
    }
  } catch {
    return { archivedAt: 0 }
  }
}

function readProfile(nodeHome: string, meshId: string): (MeshProfile & { document: MeshRosterDocument }) | null {
  const home = profileHome(nodeHome, meshId)
  const document = readRosterFile(home)?.document
  if (!document) return null
  const { archivedAt } = readProfileMeta(home)
  const merged = mergeMeshDocument(document)
  const owner = merged?.members.find((member) => member.owner)
  return {
    meshId: document.meshId,
    archivedAt,
    ...(owner ? { ownerFingerprint: owner.key, ownerName: owner.name } : {}),
    memberCount: merged?.members.length ?? 0,
    document,
  }
}

/** Meshes this device was in and can return to, most recently archived first. */
export function listMeshProfiles(nodeHome: string): MeshProfile[] {
  const root = profilesRoot(nodeHome)
  if (!existsSync(root)) return []
  const profiles: MeshProfile[] = []
  for (const name of readdirSync(root)) {
    try {
      const profile = readProfile(nodeHome, name)
      if (!profile) continue
      const { document: _document, ...summary } = profile
      profiles.push(summary)
    } catch {
      // skip unreadable profiles
    }
  }
  return profiles.sort((left, right) => right.archivedAt - left.archivedAt)
}

/** Keep the active mesh as a profile, then drop it from the active slot. */
function archiveActiveMesh(nodeHome: string): void {
  const document = readMeshDocument(nodeHome)
  if (document) {
    const home = profileHome(nodeHome, document.meshId)
    writeRosterFile(home, document)
    const pem = loadRosterKey(nodeHome)
    if (pem) saveRosterKey(home, pem)
    const meta = { meshId: document.meshId, archivedAt: Date.now(), ...readActiveMeshMeta(nodeHome) }
    writeSecretFile(join(home, PROFILE_META), `${JSON.stringify(meta)}\n`)
  }
  clearActiveMesh(nodeHome)
}

function dropProfile(nodeHome: string, meshId: string): void {
  const home = profileHome(nodeHome, meshId)
  if (!existsSync(home)) return
  deleteRosterKey(home)
  rmSync(home, { recursive: true, force: true })
}

/** Make an archived profile the active mesh: its roster, and its roster key when this device held one. */
function restoreProfile(nodeHome: string, meshId: string): MeshStatus {
  const profile = readProfile(nodeHome, meshId)
  if (!profile) throw new Error('no such mesh profile')
  const home = profileHome(nodeHome, meshId)
  const pem = loadRosterKey(home)
  const { archivedAt: _archivedAt, ...meta } = readProfileMeta(home)
  installMeshDocument(nodeHome, profile.document)
  if (pem) saveRosterKey(nodeHome, pem)
  writeActiveMeshMeta(nodeHome, meta)
  dropProfile(nodeHome, meshId)
  enableMeshSetting(nodeHome)
  return meshStatus(nodeHome)
}

/** An archived mesh's roster and the roster key this device holds there, if any. */
export function readMeshProfile(nodeHome: string, meshId: string): { document: MeshRosterDocument; rosterPem: string } | null {
  const profile = readProfile(nodeHome, meshId)
  return profile ? { document: profile.document, rosterPem: loadRosterKey(profileHome(nodeHome, meshId)) } : null
}

/** Keep the roster key this device offered when it joined the active mesh. */
export function storeRosterKey(nodeHome: string, pem: string): MeshStatus {
  saveRosterKey(nodeHome, pem)
  return meshStatus(nodeHome)
}

/** This device's roster signing key for the active mesh; empty when it holds none. */
export function activeRosterKey(nodeHome: string): string {
  return loadRosterKey(nodeHome)
}

/** Return to the most recent archived mesh, or to no mesh. */
function restoreLatestProfile(nodeHome: string, except?: string): MeshStatus {
  const next = listMeshProfiles(nodeHome).find((profile) => profile.meshId !== except)
  return next ? restoreProfile(nodeHome, next.meshId) : meshStatus(nodeHome)
}

/**
 * Leave the active mesh alone. It stays as a profile (leaving removes no roster
 * entry, so the device can return without a code), and the most recently
 * archived mesh becomes active again.
 */
export function leaveMesh(nodeHome: string): MeshStatus {
  const left = readMeshDocument(nodeHome)?.meshId
  archiveActiveMesh(nodeHome)
  return restoreLatestProfile(nodeHome, left)
}

/** Switch to an archived mesh; the active one is archived. */
export function switchMeshProfile(nodeHome: string, meshId: string): MeshStatus {
  if (!readProfile(nodeHome, meshId)) throw new Error('no such mesh profile')
  archiveActiveMesh(nodeHome)
  return restoreProfile(nodeHome, meshId)
}

/** Forget an archived mesh, with its roster key. */
export function forgetMeshProfile(nodeHome: string, meshId: string): MeshProfile[] {
  dropProfile(nodeHome, meshId)
  return listMeshProfiles(nodeHome)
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
  routes?: MeshRouteHint[]
  /** Personal mesh: whether the device controls the others. Such a desktop or phone with a roster key also manages the mesh. */
  controller?: boolean
}

/** A date after every record known here, whatever this device's clock says: a personal roster is replayed in that order. */
function nextIssuedAt(records: readonly MeshRecord[]): number {
  return records.reduce((latest, record) => Math.max(latest, record.issuedAt + 1), Date.now())
}

/** The records a device signed that still count, for the record that takes its rights away. */
function countedRecordsOf(merged: MergedRoster, key: string): string[] {
  const verifier = nodeMeshVerifier()
  const uncounted = new Set(merged.rejected.map((row) => row.id))
  return merged.records
    .filter((row) => row.typ !== 'delegation' && row.issuer.toLowerCase() === key)
    .map((row) => rosterRecordId(verifier, row))
    .filter((id) => !uncounted.has(id))
}

/** `givesUp`: this device gives up its own controller role, the one change of itself it may sign. */
function stageMeshEntry(nodeHome: string, input: MeshMemberInput, givesUp = false): { document: MeshRosterDocument; merged: MergedRoster } {
  const { document, merged, rosterPem } = requireDocument(nodeHome)
  const identity = loadOrCreateIdentity(nodeHome)
  const self = merged.members.find((member) => member.key === identity.publicKeyFingerprint)
  if (!self?.admin && !self?.owner) throw new Error('this device cannot change the roster')
  const personal = merged.type === 'personal'
  const controller = personal && input.controller === true
  const admin = personal ? controller && (input.kind === 'desktop' || input.kind === 'phone') && !!input.rosterKey : input.admin === true
  if (personal && input.key.toLowerCase() === self.key && !givesUp) throw new Error('a device cannot change its own role')
  if (!personal && input.admin && !self.owner) throw new Error('an admin cannot issue an admin')
  if (input.admin && !input.rosterKey) throw new Error('an admin entry requires a rosterKey')
  const normalizedKey = input.key.toLowerCase()
  if (merged.members.some((member) => member.environmentId === input.environmentId && member.key !== normalizedKey)) {
    throw new Error('environmentId is already used by another member')
  }
  // An entry without the role settles what the device signed while it had it, given up since or not.
  const kept = personal && !controller && !givesUp ? countedRecordsOf(merged, normalizedKey) : []
  const record = signMeshRecord(rosterPem, {
    typ: 'entry' as const,
    meshId: document.meshId,
    issuer: identity.publicKeyFingerprint,
    issuedAt: personal ? nextIssuedAt(document.records) : Date.now(),
    key: normalizedKey,
    publicKey: input.publicKey.toLowerCase(),
    environmentId: input.environmentId,
    name: input.name,
    kind: input.kind || 'node',
    admin,
    ...(personal ? { controller } : {}),
    ...(kept.length ? { keep: kept } : {}),
    epoch: nextEntryEpoch(document.records, normalizedKey),
    // A member's roster key is kept even while it is not an admin, so the owner can make it one.
    ...(input.rosterKey ? { rosterKey: input.rosterKey.toLowerCase() } : {}),
    ...(input.routes?.length ? { routes: input.routes.map((route) => ({ url: route.url })) } : {}),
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
  const personal = merged.type === 'personal'
  if (personal && targetKey === self.key) throw new Error('a device leaves a mesh instead of removing itself')
  if (!personal && (target?.admin || target?.owner) && !self.owner) throw new Error('an admin cannot remove an admin')
  const resolvedKeep = input.keep ?? (personal || target?.admin ? countedRecordsOf(merged, targetKey) : undefined)
  const record = signMeshRecord(rosterPem, {
    typ: 'removal' as const,
    meshId: document.meshId,
    issuer: identity.publicKeyFingerprint,
    issuedAt: personal ? nextIssuedAt(document.records) : Date.now(),
    key: targetKey,
    epoch: input.epoch,
    ...(resolvedKeep !== undefined ? { keep: resolvedKeep } : {}),
  })
  const status = commit(nodeHome, document, [...document.records, record])
  cleanupRemovedMember(nodeHome, targetKey)
  return status
}

/** What a member's next entry says when only its role changes. */
function memberInput(member: RosterMember): MeshMemberInput {
  return {
    key: member.key,
    publicKey: member.publicKey,
    environmentId: member.environmentId,
    name: member.name,
    kind: member.kind,
    ...(member.rosterKey ? { rosterKey: member.rosterKey } : {}),
    ...(member.routes.length ? { routes: member.routes } : {}),
  }
}

/**
 * The owner makes a member an admin with the roster key on its entry, or
 * makes an admin a plain member again. Demotion removes the admin entry with
 * `keep` (what it signed stays valid, as for a removal) and readmits the
 * device at the next epoch; its grants on this device stay.
 */
export function setMeshMemberAdmin(nodeHome: string, key: string, admin: boolean): MeshStatus {
  const { merged } = requireDocument(nodeHome)
  const identity = loadOrCreateIdentity(nodeHome)
  if (merged.ownerKey !== identity.publicKeyFingerprint) throw new Error('only the owner can change admins')
  const target = merged.members.find((member) => member.key === key.toLowerCase())
  if (!target || target.owner) throw new Error('member not found')
  if (target.admin === admin) return meshStatus(nodeHome)
  if (admin && !target.rosterKey) throw new Error('this member has no roster key; it must join again from an app that offers one')
  const input = { ...memberInput(target), admin }
  if (!admin) {
    const { document, rosterPem } = requireDocument(nodeHome)
    const keep = countedRecordsOf(merged, target.key)
    const removal = signMeshRecord(rosterPem, {
      typ: 'removal' as const,
      meshId: document.meshId,
      issuer: identity.publicKeyFingerprint,
      issuedAt: Date.now(),
      key: target.key,
      epoch: target.epoch,
      keep,
    })
    commit(nodeHome, document, [...document.records, removal])
  }
  return addMeshMember(nodeHome, input)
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
  } catch {
    // best effort: removal proceeds even if grant cleanup fails
  }
  try {
    // The same device may still be in another mesh this one is in.
    if (!findMeshMember(nodeHome, (member) => member.key === targetKey)) openPeerArtifacts(deviceHome(nodeHome)).markRemoved(targetKey)
  } catch {
    // best effort: removal proceeds even if artifact cleanup fails
  }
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
  const self = loadOrCreateIdentity(nodeHome).publicKeyFingerprint
  if (beforeMembers.has(self) && !afterMembers.has(self)) {
    if (isPersonalMeshHome(nodeHome)) {
      forgetPersonalMesh(nodeHome)
      return { inMesh: false, message: 'not in a mesh' }
    }
    // Removed from the mesh: it is dropped, not archived, and the latest profile becomes active.
    clearActiveMesh(nodeHome)
    return restoreLatestProfile(nodeHome, document.meshId)
  }
  return status
}

function commit(nodeHome: string, document: MeshRosterDocument, records: MeshRecord[]): MeshStatus {
  const previous = readMeshDocument(nodeHome)
  const candidate = { ...document, records }
  const merged = mergeMeshDocument(candidate)
  if (!merged) throw new Error('roster document is not valid')
  const sanitized: MeshRosterDocument = {
    meshId: document.meshId,
    ownerRosterPublicKey: document.ownerRosterPublicKey,
    records: merged.records,
  }
  const beforeMerged = merged.type === 'personal' && previous ? mergeMeshDocument(previous) : null
  const before = beforeMerged?.members ?? []
  writeDocument(nodeHome, sanitized, merged)
  if (merged.type === 'personal') {
    const controls = new Set(merged.members.filter((member) => member.controller).map((member) => member.key))
    const had = new Set(before.filter((member) => member.controller).map((member) => member.key))
    for (const key of had) if (!controls.has(key)) notifyMeshGrantsRevoked(nodeHome, key)
    if (beforeMerged?.rosterHash !== merged.rosterHash) notifyMeshOffersChanged(nodeHome)
  }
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
  return meshStatus(nodeHome)
}

/**
 * Install the roster a join returned as this device's active mesh. A different
 * mesh the device was in is archived only now, once that roster was accepted,
 * so a join that fails earlier leaves the current mesh as it was. Returning to
 * an archived mesh restores the roster key this device held there.
 */
export function replaceMeshDocument(nodeHome: string, document: MeshRosterDocument): MeshStatus {
  const merged = mergeMeshDocument(document)
  if (!merged || merged.members.length === 0) throw new Error('roster document is not valid')
  const previous = readMeshDocument(nodeHome)
  if (!previous || previous.meshId === document.meshId) return installMeshDocument(nodeHome, document)
  archiveActiveMesh(nodeHome)
  const archived = readProfile(nodeHome, document.meshId)
  const pem = archived ? loadRosterKey(profileHome(nodeHome, document.meshId)) : ''
  const status = installMeshDocument(nodeHome, document)
  if (pem) saveRosterKey(nodeHome, pem)
  if (archived) dropProfile(nodeHome, document.meshId)
  return pem ? meshStatus(nodeHome) : status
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

/**
 * Create a personal mesh with this desktop as its first controller. It gets
 * a home of its own, next to every other mesh this device is in.
 */
export function createPersonalMesh(nodeHome: string, input: { meshName: string; name?: string; routes?: MeshRouteHint[] }): { home: string; status: MeshStatus } {
  const meshName = input.meshName.trim().slice(0, 64)
  if (!meshName) throw new Error('a mesh needs a name')
  const identity = loadOrCreateIdentity(nodeHome, input.name)
  const roster = generateEd25519KeyPair()
  const rosterHex = Buffer.from(roster.publicKeyRaw).toString('hex')
  const meshId = personalMeshId(nodeMeshVerifier(), identity.publicKeyFingerprint, rosterHex)
  const record = signMeshRecord(roster.privateKeyPem, {
    typ: 'entry' as const,
    meshId,
    issuer: identity.publicKeyFingerprint,
    issuedAt: Date.now(),
    key: identity.publicKeyFingerprint,
    publicKey: Buffer.from(rawPublicKeyFromPem(identity.publicKeyPem)).toString('hex'),
    environmentId: identity.environmentId,
    name: input.name || identity.label || 'device',
    kind: 'desktop',
    admin: true,
    controller: true,
    epoch: 1,
    rosterKey: rosterHex,
    meshName,
    ...(input.routes?.length ? { routes: input.routes.map((route) => ({ url: route.url })) } : {}),
  })
  return installPersonalMesh(nodeHome, { meshId, ownerRosterPublicKey: rosterHex, records: [record] }, {
    rosterPem: roster.privateKeyPem,
    worker: true,
  })
}

/** Keep a personal mesh this device created or joined, and go online in it. */
export function installPersonalMesh(nodeHome: string, document: MeshRosterDocument, input: { rosterPem?: string; worker: boolean }): { home: string; status: MeshStatus } {
  const merged = mergeMeshDocument(document)
  const self = loadOrCreateIdentity(nodeHome).publicKeyFingerprint
  if (merged?.type !== 'personal' || !merged.members.some((member) => member.key === self)) throw new Error('roster document is not valid')
  const home = personalMeshHome(nodeHome, merged.meshId)
  if (input.rosterPem) saveRosterKey(home, input.rosterPem)
  // A device keeps at least one role, whatever the two ends chose.
  const controller = merged.members.some((member) => member.key === self && member.controller === true)
  writePersonalMeshSettings(home, { worker: input.worker || !controller, left: false })
  const status = installMeshDocument(home, document)
  enableMeshSetting(nodeHome)
  return { home, status }
}

/**
 * Give a device of a personal mesh the controller role, or take it away. This
 * device can only give up its own: getting it back takes another controller.
 */
export function setMeshMemberController(home: string, key: string, controller: boolean): MeshStatus {
  const { merged } = requireDocument(home)
  if (merged.type !== 'personal') throw new Error('this mesh has no roles')
  const target = merged.members.find((member) => member.key === key.toLowerCase())
  if (!target) throw new Error('member not found')
  if (target.controller === controller) return meshStatus(home)
  if (target.kind === 'phone' && !controller) throw new Error('a phone only controls')
  const input = { ...memberInput(target), controller }
  if (target.key !== loadOrCreateIdentity(home).publicKeyFingerprint) return addMeshMember(home, input)

  if (controller) throw new Error('only another controller can make this device a controller')
  if (!readPersonalMeshSettings(home).worker) throw new Error('a device keeps at least one role')
  if (!merged.members.some((member) => member.admin && member.key !== target.key)) throw new Error('the mesh needs another controller to manage it')
  // The old key goes, so whoever takes this device over later finds nothing that ever signed for the mesh.
  const roster = generateEd25519KeyPair()
  const staged = stageMeshEntry(home, { ...input, rosterKey: Buffer.from(roster.publicKeyRaw).toString('hex') }, true)
  const status = commit(home, staged.document, staged.document.records)
  deleteRosterKey(home)
  saveRosterKey(home, roster.privateKeyPem)
  return status
}

/** Let the controllers of a personal mesh use this device, or stop it. Decided here only. */
export function setPersonalMeshWorker(home: string, worker: boolean): void {
  if (!isPersonalMeshHome(home)) throw new Error('this mesh has no roles')
  if (readPersonalMeshSettings(home).worker === worker) return
  const self = loadOrCreateIdentity(home).publicKeyFingerprint
  const member = meshStatus(home).members?.find((row) => row.key === self)
  if (!worker && member?.controller !== true) throw new Error('a device keeps at least one role')
  writePersonalMeshSettings(home, { worker })
  if (!worker) notifyAllMeshGrantsRevoked(home, 'this device is no longer a worker')
  notifyMeshOffersChanged(home)
}

/**
 * Keep a promise made before the worker role alone decided who uses this
 * device: with Allow Control off nobody could, so the role is taken away
 * once in every mesh written back then. A device that is no controller there
 * leaves that mesh instead, since it keeps at least one role.
 */
export function settlePersonalMeshWorker(nodeHome: string, controlAllowed: boolean): void {
  for (const home of personalMeshHomes(nodeHome)) {
    const { worker, settled } = readPersonalMeshSettings(home)
    if (settled) continue
    const self = loadOrCreateIdentity(home).publicKeyFingerprint
    const controller = meshStatus(home).members?.some((row) => row.key === self && row.controller === true)
    writePersonalMeshSettings(home, !worker || controlAllowed ? {} : controller ? { worker: false } : { left: true })
  }
}

/** Go offline in a personal mesh. Its state is kept, and the other devices keep this one until it is removed there. */
export function leavePersonalMesh(home: string): void {
  if (!isPersonalMeshHome(home)) throw new Error('not a personal mesh')
  writePersonalMeshSettings(home, { left: true })
  notifyAllMeshGrantsRevoked(home, 'this device left the mesh')
}

export function returnToPersonalMesh(home: string): MeshStatus {
  if (!isPersonalMeshHome(home)) throw new Error('not a personal mesh')
  writePersonalMeshSettings(home, { left: false })
  return meshStatus(home)
}

/** Drop a personal mesh from this device, with its roster key. */
export function forgetPersonalMesh(home: string): void {
  if (!isPersonalMeshHome(home)) throw new Error('not a personal mesh')
  notifyAllMeshGrantsRevoked(home, 'this device is no longer in the mesh')
  deleteRosterKey(home)
  rmSync(home, { recursive: true, force: true })
}

/** Every mesh this device is in or may return to without a code: the managed one, then the personal ones. */
export function listMeshes(nodeHome: string): MeshSummaryView[] {
  return [deviceHome(nodeHome), ...personalMeshHomes(nodeHome)].flatMap((home) => {
    const status = meshStatus(home)
    if (!status.inMesh || !status.meshId || !status.type) return []
    const owner = status.members?.find((member) => member.owner)?.name
    const name = status.name ?? owner
    return [{
      meshId: status.meshId,
      type: status.type,
      ...(name ? { name } : {}),
      memberCount: status.members?.length ?? 0,
      left: isPersonalMeshHome(home) && readPersonalMeshSettings(home).left,
    }]
  })
}
