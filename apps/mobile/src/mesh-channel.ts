import { ed25519Key, sha256Bytes, type HostLink, type Kv } from '@superone/relay-client'
import type { MeshChannelCredential } from '@superone/relay-client/mesh-channel'
import { mergeRoster, type MeshVerifier } from '@superone/shared/mesh/roster'
import { EXPERIMENTAL_MESH_STORAGE_KEY, experimentalMeshFromStored, experimentalMeshStoredValue } from './mesh-setting'

function hexToBytes(hex: string): Uint8Array {
  if (hex.length % 2 !== 0 || /[^0-9a-f]/i.test(hex)) throw new Error('bad hex')
  const out = new Uint8Array(hex.length / 2)
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  return out
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = ''
  for (const byte of bytes) hex += byte.toString(16).padStart(2, '0')
  return hex
}

export function mobileMeshVerifier(): MeshVerifier {
  return {
    verify: (publicKey, message, signature) => ed25519Key().verify(signature, message, publicKey),
    sha256: (bytes) => sha256Bytes(bytes),
  }
}

export const PHONE_MESH_CHANNEL_KEY = 'phoneMeshChannel'

/**
 * What this phone keeps of each mesh it joined, the latest first. The latest
 * is the stored record itself and the earlier ones are in its `others`, so a
 * record from before a phone could be in several meshes reads the same.
 */
export function phoneMeshRecords(raw: string | null | undefined): Array<Record<string, unknown>> {
  try {
    const parsed = JSON.parse(raw ?? '') as Record<string, unknown>
    if (!parsed || typeof parsed !== 'object') return []
    const { others, ...latest } = parsed
    const head = Object.keys(latest).length > 0 ? [latest] : []
    return [...head, ...(Array.isArray(others) ? others.filter((row): row is Record<string, unknown> => Boolean(row) && typeof row === 'object') : [])]
  } catch {
    return []
  }
}

export interface StoredPhoneMesh {
  meshId: string
  name?: string
  meshName?: string
  ownerName?: string
  primaryTargetId: string
  targetIds: string[]
}

function readChainNames(chain: unknown, meshId: string): { meshName?: string; ownerName?: string } {
  if (!Array.isArray(chain)) return {}
  let meshName: string | undefined
  let ownerKey = meshId.toLowerCase()
  let highestHandover = -1
  for (const row of chain) {
    if (!row || typeof row !== 'object') continue
    const rec = row as Record<string, unknown>
    if (rec.typ === 'handover' && typeof rec.number === 'number' && typeof rec.toKey === 'string' && rec.number > highestHandover) {
      highestHandover = rec.number
      ownerKey = rec.toKey.toLowerCase()
    }
  }
  let ownerName: string | undefined
  let ownerEpoch = -1
  for (const row of chain) {
    if (!row || typeof row !== 'object') continue
    const rec = row as Record<string, unknown>
    if (rec.typ !== 'entry') continue
    if (!meshName && typeof rec.meshName === 'string' && rec.meshName.trim()) {
      meshName = rec.meshName.trim()
    }
    if (typeof rec.key === 'string' && rec.key.toLowerCase() === ownerKey && typeof rec.name === 'string' && rec.name.trim()) {
      const epoch = typeof rec.epoch === 'number' ? rec.epoch : 0
      if (epoch >= ownerEpoch) {
        ownerEpoch = epoch
        ownerName = rec.name.trim()
      }
    }
  }
  return {
    ...(meshName ? { meshName } : {}),
    ...(ownerName ? { ownerName } : {}),
  }
}

export function storedPhoneMeshes(raw: string | null | undefined): StoredPhoneMesh[] {
  const result: StoredPhoneMesh[] = []
  const seenMeshes = new Set<string>()
  for (const record of phoneMeshRecords(raw)) {
    if (record.v !== 2 || typeof record.meshId !== 'string' || !record.meshId || typeof record.to !== 'string' || !record.to) continue
    if (seenMeshes.has(record.meshId)) continue
    seenMeshes.add(record.meshId)
    const targetIds: string[] = [record.to]
    const seenTargets = new Set<string>([record.to.toLowerCase()])
    if (record.targets && typeof record.targets === 'object') {
      for (const [key, value] of Object.entries(record.targets as Record<string, { to?: unknown }>)) {
        const id = typeof value?.to === 'string' && value.to ? value.to : key
        const lower = id.toLowerCase()
        if (!id || seenTargets.has(lower)) continue
        seenTargets.add(lower)
        targetIds.push(id)
      }
    }
    const chainNames = readChainNames(record.chain, record.meshId)
    const name = typeof record.name === 'string' && record.name.trim() ? record.name.trim() : undefined
    const meshName = typeof record.meshName === 'string' && record.meshName.trim() ? record.meshName.trim() : chainNames.meshName
    const ownerName = typeof record.ownerName === 'string' && record.ownerName.trim() ? record.ownerName.trim() : chainNames.ownerName
    result.push({
      meshId: record.meshId,
      ...(name ? { name } : {}),
      ...(meshName ? { meshName } : {}),
      ...(ownerName ? { ownerName } : {}),
      primaryTargetId: record.to,
      targetIds,
    })
  }
  return result
}

export async function loadPhoneMeshes(kv?: Kv): Promise<StoredPhoneMesh[]> {
  const store = kv ?? (await import('./storage')).mobileKv
  return storedPhoneMeshes(await store.get(PHONE_MESH_CHANNEL_KEY))
}

export async function renamePhoneMesh(meshId: string, name: string, kv?: Kv): Promise<StoredPhoneMesh[]> {
  const store = kv ?? (await import('./storage')).mobileKv
  const trimmed = name.trim()
  const records = phoneMeshRecords(await store.get(PHONE_MESH_CHANNEL_KEY))
  const next = records.map((record) => {
    if (record.meshId !== meshId) return record
    if (!trimmed) {
      const { name: _dropped, ...rest } = record
      return rest
    }
    return { ...record, name: trimmed }
  })
  const serialized = storedRecords(next)
  await store.set(PHONE_MESH_CHANNEL_KEY, serialized)
  return storedPhoneMeshes(serialized)
}

export async function updatePhoneMeshMetadata(
  meshId: string,
  meta: { meshName?: string; ownerName?: string },
  kv?: Kv,
): Promise<StoredPhoneMesh[] | null> {
  const store = kv ?? (await import('./storage')).mobileKv
  const records = phoneMeshRecords(await store.get(PHONE_MESH_CHANNEL_KEY))
  let changed = false
  const next = records.map((record) => {
    if (record.meshId !== meshId) return record
    const updated = { ...record }
    const nextMeshName = meta.meshName?.trim()
    const nextOwnerName = meta.ownerName?.trim()
    if (nextMeshName && updated.meshName !== nextMeshName) {
      updated.meshName = nextMeshName
      changed = true
    }
    if (nextOwnerName && updated.ownerName !== nextOwnerName) {
      updated.ownerName = nextOwnerName
      changed = true
    }
    return updated
  })
  if (!changed) return null
  const serialized = storedRecords(next)
  await store.set(PHONE_MESH_CHANNEL_KEY, serialized)
  return storedPhoneMeshes(serialized)
}

export async function removePhoneMesh(meshId: string, kv?: Kv): Promise<StoredPhoneMesh[]> {
  const store = kv ?? (await import('./storage')).mobileKv
  const remaining = phoneMeshRecords(await store.get(PHONE_MESH_CHANNEL_KEY)).filter((record) => record.meshId !== meshId)
  const serialized = storedRecords(remaining)
  await store.set(PHONE_MESH_CHANNEL_KEY, serialized)
  return storedPhoneMeshes(serialized)
}

/** What this phone keeps of one mesh. */
export async function storedPhoneMesh(kv: Kv, meshId: string | undefined): Promise<Record<string, unknown> | undefined> {
  return phoneMeshRecords(await kv.get(PHONE_MESH_CHANNEL_KEY)).find((record) => record.meshId === meshId)
}

function storedRecords(records: Array<Record<string, unknown>>): string {
  if (records.length === 0) return ''
  const [latest, ...others] = records
  return JSON.stringify({ ...latest, ...(others.length ? { others } : {}) })
}

/**
 * The mesh credential to dial `link` with, or null to stay on its pairing key.
 * A mesh link names its desktop by room; a pairing link by `pairingTargetId`.
 * `meshId` is the mesh the user chose: a desktop in several is dialed in that one.
 */
export async function storedPhoneMeshCredential(kv: Kv, link: HostLink, pairingTargetId?: string, meshId?: string | null): Promise<MeshChannelCredential | null> {
  const target = link.credential.keyId.startsWith('mesh:') ? link.roomId : pairingTargetId
  const credentials = storedCredentials(
    await kv.get(PHONE_MESH_CHANNEL_KEY),
    experimentalMeshFromStored(await kv.get(EXPERIMENTAL_MESH_STORAGE_KEY)),
    target,
  )
  if (credentials.length < 2) return credentials[0] ?? null
  const chosen = meshId ? credentials.find((credential) => credential.meshId === meshId) : undefined
  // Being removed from one mesh does not end the pairing while another is left.
  if (chosen) return { ...chosen, verifyRemoval: () => false }
  // The desktop may have left one of the meshes, or the phone been removed from it: the next dial tries another.
  const tried = unanswered.get(target ?? '') ?? new Set<string>()
  unanswered.set(target ?? '', tried)
  let next = credentials.find(({ meshId }) => !tried.has(meshId))
  if (!next) {
    tried.clear()
    next = credentials[0]!
  }
  const nextId = next.meshId
  tried.add(nextId)
  return { ...next, verifyRemoval: () => false, onAccepted: () => { tried.delete(nextId) } }
}

/** By desktop, the meshes whose last dial it has not accepted. */
const unanswered = new Map<string, Set<string>>()

/** A credential for each mesh this phone shares with the desktop, the latest joined first. */
export function storedCredentials(raw: string | null | undefined, enabled: boolean, targetDesktopId?: string): MeshChannelCredential[] {
  return enabled ? phoneMeshRecords(raw).flatMap((record) => credentialOfRecord(record, targetDesktopId) ?? []) : []
}

function credentialOfRecord(parsed: Record<string, unknown>, targetDesktopId?: string): MeshChannelCredential | null {
  try {
    if (parsed.v !== 2 || typeof parsed.meshId !== 'string' || typeof parsed.to !== 'string') return null
    if (typeof parsed.serverPublicKey !== 'string' || typeof parsed.clientPrivateKey !== 'string') return null
    if (!Array.isArray(parsed.chain)) return null
    let to = parsed.to
    let serverPubHex = parsed.serverPublicKey
    if (targetDesktopId && parsed.targets && typeof parsed.targets === 'object') {
      const targets = parsed.targets as Record<string, { to?: unknown; serverPublicKey?: unknown }>
      const entry = targets[targetDesktopId]
      if (entry && typeof entry.to === 'string' && typeof entry.serverPublicKey === 'string') {
        to = entry.to
        serverPubHex = entry.serverPublicKey
      } else if (parsed.to !== targetDesktopId) {
        return null
      }
    }
    const ownerHex = typeof parsed.ownerRosterPublicKey === 'string' && /^[0-9a-f]{64}$/i.test(parsed.ownerRosterPublicKey)
      ? parsed.ownerRosterPublicKey
      : null
    const selfPubHex = typeof parsed.publicKey === 'string' ? parsed.publicKey.toLowerCase() : null
    const verifyRemoval = ownerHex && selfPubHex
      ? (records: unknown): boolean => {
          if (!Array.isArray(records)) return false
          const merged = mergeRoster(records, {
            meshId: parsed.meshId as string,
            ownerRosterPublicKey: hexToBytes(ownerHex),
            verifier: mobileMeshVerifier(),
          })
          return merged !== null && !merged.members.some((member) => member.publicKey.toLowerCase() === selfPubHex)
        }
      : undefined
    return {
      v: 2,
      meshId: parsed.meshId,
      to,
      serverPublicKey: hexToBytes(serverPubHex),
      clientPrivateKey: hexToBytes(parsed.clientPrivateKey),
      chain: parsed.chain,
      ...(typeof parsed.rosterHead === 'string' ? { rosterHead: parsed.rosterHead } : {}),
      ...(verifyRemoval ? { verifyRemoval } : {}),
    }
  } catch {
    return null
  }
}

export async function readStoredPhoneMeshKeyPair(
  meshId: string,
  kv?: Kv,
): Promise<{ secretKey: Uint8Array; publicKey: Uint8Array } | null> {
  try {
    const store = kv ?? (await import('./storage')).mobileKv
    const parsed = await storedPhoneMesh(store, meshId)
    if (parsed?.v !== 2) return null
    if (typeof parsed.clientPrivateKey !== 'string' || typeof parsed.publicKey !== 'string') return null
    const secretKey = hexToBytes(parsed.clientPrivateKey)
    const publicKey = hexToBytes(parsed.publicKey)
    if (secretKey.length !== 32 || publicKey.length !== 32) return null
    return { secretKey, publicKey }
  } catch {
    return null
  }
}

export interface PhoneMeshJoin {
  meshId: string
  to: string
  serverPublicKey: Uint8Array
  ownerRosterPublicKey?: string
  meshName?: string
  ownerName?: string
  clientPrivateKey?: Uint8Array
  publicKey?: Uint8Array
  chain: unknown[]
  rosterHead?: string
  /** The roster key pair this phone offered, so the owner can make it an admin. */
  rosterKeyPair?: { secretKey: Uint8Array; publicKey: Uint8Array }
}

/** The roster key pair this phone offered in a mesh, kept so a rejoin offers the same one. */
export async function readStoredPhoneRosterKeyPair(
  meshId: string,
  kv?: Kv,
): Promise<{ secretKey: Uint8Array; publicKey: Uint8Array } | null> {
  try {
    const store = kv ?? (await import('./storage')).mobileKv
    const parsed = await storedPhoneMesh(store, meshId)
    if (typeof parsed?.rosterPrivateKey !== 'string' || typeof parsed.rosterPublicKey !== 'string') return null
    return { secretKey: hexToBytes(parsed.rosterPrivateKey), publicKey: hexToBytes(parsed.rosterPublicKey) }
  } catch {
    return null
  }
}

/**
 * Remember how to reach other desktops of this phone's mesh: each serves a
 * relay room named by its key, so the phone dials it directly instead of
 * through the desktop it joined by.
 */
export async function addPhoneMeshTargets(
  meshId: string,
  desktops: ReadonlyArray<{ key: string; publicKey: string }>,
  kv?: Kv,
): Promise<void> {
  const store = kv ?? (await import('./storage')).mobileKv
  const records = phoneMeshRecords(await store.get(PHONE_MESH_CHANNEL_KEY))
  const record = records.find((row) => row.meshId === meshId)
  if (!record) return
  const targets = { ...((record.targets ?? {}) as Record<string, { to: string; serverPublicKey: string }>) }
  for (const desktop of desktops) targets[desktop.key] = { to: desktop.key, serverPublicKey: desktop.publicKey.toLowerCase() }
  await store.set(PHONE_MESH_CHANNEL_KEY, storedRecords(records.map((row) => (row === record ? { ...row, targets } : row))))
}

export async function persistPhoneMeshJoin(input: PhoneMeshJoin, kv?: Kv): Promise<void> {
  const store = kv ?? (await import('./storage')).mobileKv
  const generated = input.clientPrivateKey ? null : ed25519Key().keygen()
  const clientPrivateKey = input.clientPrivateKey ?? generated!.secretKey
  const publicKey = input.publicKey ?? generated?.publicKey
  // An unreadable record starts the join without earlier targets or meshes.
  const known = phoneMeshRecords(await store.get(PHONE_MESH_CHANNEL_KEY))
  const existingRecord = known.find((row) => row.meshId === input.meshId)
  const existingTargets = (existingRecord?.targets ?? {}) as Record<string, { to: string; serverPublicKey: string }>
  const serverPublicKeyHex = bytesToHex(input.serverPublicKey)
  const record: Record<string, unknown> = {
    v: 2,
    meshId: input.meshId,
    to: input.to,
    serverPublicKey: serverPublicKeyHex,
    clientPrivateKey: bytesToHex(clientPrivateKey),
    chain: input.chain,
    targets: {
      ...existingTargets,
      [input.to]: { to: input.to, serverPublicKey: serverPublicKeyHex },
    },
  }
  if (typeof existingRecord?.name === 'string' && existingRecord.name.trim()) record.name = existingRecord.name.trim()
  const meshName = input.meshName?.trim() || (typeof existingRecord?.meshName === 'string' ? existingRecord.meshName.trim() : '')
  const ownerName = input.ownerName?.trim() || (typeof existingRecord?.ownerName === 'string' ? existingRecord.ownerName.trim() : '')
  if (meshName) record.meshName = meshName
  if (ownerName) record.ownerName = ownerName
  if (publicKey) record.publicKey = bytesToHex(publicKey)
  if (input.rosterHead) record.rosterHead = input.rosterHead
  if (input.ownerRosterPublicKey) record.ownerRosterPublicKey = input.ownerRosterPublicKey
  if (input.rosterKeyPair) {
    record.rosterPrivateKey = bytesToHex(input.rosterKeyPair.secretKey)
    record.rosterPublicKey = bytesToHex(input.rosterKeyPair.publicKey)
  }
  await store.set(PHONE_MESH_CHANNEL_KEY, storedRecords([record, ...known.filter((row) => row.meshId !== input.meshId)]))
  await store.set(EXPERIMENTAL_MESH_STORAGE_KEY, experimentalMeshStoredValue(true))
}
