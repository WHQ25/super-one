import { ed25519Key, sha256Bytes, type HostLink, type Kv } from '@superone/relay-client'
import type { MeshChannelCredential } from '@superone/relay-client/mesh-channel'
import { fingerprintRaw, mergeRoster, type MeshVerifier } from '@superone/shared/mesh/roster'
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

/** The member key a public key stands for; null when it is no key. */
export function phoneMeshMemberKeyOf(publicKeyHex: string): string | null {
  try {
    const raw = hexToBytes(publicKeyHex)
    return raw.length === 32 ? fingerprintRaw(mobileMeshVerifier(), raw) : null
  } catch {
    return null
  }
}

export const PHONE_MESH_CHANNEL_KEY = 'phoneMeshChannel'

/** The mesh this phone dials members of: the one it joined, while the mesh setting is on. */
export async function storedPhoneMeshId(kv: Kv): Promise<string | null> {
  if (!experimentalMeshFromStored(await kv.get(EXPERIMENTAL_MESH_STORAGE_KEY))) return null
  try {
    const parsed = JSON.parse((await kv.get(PHONE_MESH_CHANNEL_KEY)) ?? '') as Record<string, unknown>
    return parsed.v === 2 && typeof parsed.meshId === 'string' ? parsed.meshId : null
  } catch {
    return null
  }
}

/**
 * The mesh credential to dial `link` with, or null to stay on its pairing key.
 * A mesh link names its desktop by room; a pairing link by `pairingTargetId`.
 */
export async function storedPhoneMeshCredential(kv: Kv, link: HostLink, pairingTargetId?: string): Promise<MeshChannelCredential | null> {
  return phoneMeshCredentialFromStored(
    await kv.get(PHONE_MESH_CHANNEL_KEY),
    experimentalMeshFromStored(await kv.get(EXPERIMENTAL_MESH_STORAGE_KEY)),
    link.credential.keyId.startsWith('mesh:') ? link.roomId : pairingTargetId,
  )
}

export function phoneMeshCredentialFromStored(
  raw: string | null | undefined,
  enabled: boolean,
  targetDesktopId?: string,
): MeshChannelCredential | null {
  if (!enabled || !raw) return null
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>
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
    const raw = await store.get(PHONE_MESH_CHANNEL_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Record<string, unknown>
    if (parsed.v !== 2 || parsed.meshId !== meshId) return null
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
  clientPrivateKey?: Uint8Array
  publicKey?: Uint8Array
  chain: unknown[]
  rosterHead?: string
  /** The roster key pair this phone offered, so the owner can make it an admin (docs/proposals/device-mesh.md §5). */
  rosterKeyPair?: { secretKey: Uint8Array; publicKey: Uint8Array }
}

/** The roster key pair this phone offered in a mesh, kept so a rejoin offers the same one. */
export async function readStoredPhoneRosterKeyPair(
  meshId: string,
  kv?: Kv,
): Promise<{ secretKey: Uint8Array; publicKey: Uint8Array } | null> {
  try {
    const store = kv ?? (await import('./storage')).mobileKv
    const parsed = JSON.parse((await store.get(PHONE_MESH_CHANNEL_KEY)) ?? '') as Record<string, unknown>
    if (parsed.meshId !== meshId || typeof parsed.rosterPrivateKey !== 'string' || typeof parsed.rosterPublicKey !== 'string') return null
    return { secretKey: hexToBytes(parsed.rosterPrivateKey), publicKey: hexToBytes(parsed.rosterPublicKey) }
  } catch {
    return null
  }
}

/**
 * Remember how to reach other members of this phone's mesh: each serves a
 * relay room named by its key, so the phone dials it directly instead of
 * through the desktop it joined by.
 */
export async function addPhoneMeshTargets(
  meshId: string,
  desktops: ReadonlyArray<{ key: string; publicKey: string }>,
  kv?: Kv,
): Promise<void> {
  const store = kv ?? (await import('./storage')).mobileKv
  const raw = await store.get(PHONE_MESH_CHANNEL_KEY)
  if (!raw) return
  const record = JSON.parse(raw) as Record<string, unknown>
  if (record.meshId !== meshId) return
  const targets = { ...((record.targets ?? {}) as Record<string, { to: string; serverPublicKey: string }>) }
  for (const desktop of desktops) targets[desktop.key] = { to: desktop.key, serverPublicKey: desktop.publicKey.toLowerCase() }
  await store.set(PHONE_MESH_CHANNEL_KEY, JSON.stringify({ ...record, targets }))
}

export async function persistPhoneMeshJoin(input: PhoneMeshJoin, kv?: Kv): Promise<void> {
  const store = kv ?? (await import('./storage')).mobileKv
  const generated = input.clientPrivateKey ? null : ed25519Key().keygen()
  const clientPrivateKey = input.clientPrivateKey ?? generated!.secretKey
  const publicKey = input.publicKey ?? generated?.publicKey
  let existingTargets: Record<string, { to: string; serverPublicKey: string }> = {}
  try {
    const existingRaw = await store.get(PHONE_MESH_CHANNEL_KEY)
    if (existingRaw) {
      const prev = JSON.parse(existingRaw) as Record<string, unknown>
      if (prev.meshId === input.meshId && prev.targets && typeof prev.targets === 'object') {
        existingTargets = prev.targets as Record<string, { to: string; serverPublicKey: string }>
      }
    }
  } catch {
    // An unreadable or malformed record starts the join without earlier targets.
  }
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
  if (publicKey) record.publicKey = bytesToHex(publicKey)
  if (input.rosterHead) record.rosterHead = input.rosterHead
  if (input.ownerRosterPublicKey) record.ownerRosterPublicKey = input.ownerRosterPublicKey
  if (input.rosterKeyPair) {
    record.rosterPrivateKey = bytesToHex(input.rosterKeyPair.secretKey)
    record.rosterPublicKey = bytesToHex(input.rosterKeyPair.publicKey)
  }
  await store.set(PHONE_MESH_CHANNEL_KEY, JSON.stringify(record))
  await store.set(EXPERIMENTAL_MESH_STORAGE_KEY, experimentalMeshStoredValue(true))
}
