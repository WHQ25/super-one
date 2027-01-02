export const MESH_DOMAIN = 'superone-mesh/v1'

export const MESH_RECORD_TYPES = ['entry', 'removal', 'handover', 'delegation'] as const

export type MeshRecordType = (typeof MESH_RECORD_TYPES)[number]

export interface MeshVerifier {
  verify(publicKey: Uint8Array, message: Uint8Array, signature: Uint8Array): boolean
  sha256(data: Uint8Array): Uint8Array
}

export interface MeshRouteHint {
  url: string
}

interface MeshSigned {
  typ: MeshRecordType
  meshId: string
  issuer: string
  issuedAt: number
  sig: string
}

export interface MeshEntry extends MeshSigned {
  typ: 'entry'
  key: string
  publicKey: string
  environmentId: string
  name: string
  kind: string
  admin: boolean
  epoch: number
  rosterKey?: string
  routes?: MeshRouteHint[]
  /** Personal mesh: whether the device controls the others. */
  controller?: boolean
  /** Personal mesh: the mesh's name, on its first entry. */
  meshName?: string
  /** Personal mesh: on an entry that takes the controller role away, as `MeshRemoval.keep`. */
  keep?: string[]
}

export interface MeshRemoval extends MeshSigned {
  typ: 'removal'
  key: string
  epoch: number
  keep?: string[]
}

export interface MeshHandover extends MeshSigned {
  typ: 'handover'
  number: number
  fromKey: string
  toKey: string
  toRosterKey: string
  keep?: string[]
}

export interface MeshDelegation extends MeshSigned {
  typ: 'delegation'
  from: string
  to: string
  capability: string
  scope?: Record<string, unknown> | null
}

export type MeshRecord = MeshEntry | MeshRemoval | MeshHandover | MeshDelegation

export interface RosterMember {
  key: string
  publicKey: string
  environmentId: string
  name: string
  kind: string
  admin: boolean
  owner: boolean
  /** Personal mesh: controls the other devices. Absent in a managed mesh, where grants decide. */
  controller?: boolean
  epoch: number
  rosterKey?: string
  routes: MeshRouteHint[]
  entryId: string
}

export interface RosterRejection {
  id: string
  reason: string
}

/**
 * Who decides what a member may do. `personal`: its signed role, the same
 * for every device, and every controller desktop or phone manages the mesh.
 * `managed`: each device's own grants, under one owner and its admins.
 */
export type MeshType = 'personal' | 'managed'
/** Mesh types this version reads, named with a join request: an older version would be admitted and then refuse the roster. */
export const MESH_TYPES: readonly MeshType[] = ['managed', 'personal']

/** Managed meshes that exist keep working; creating one waits for the features of a company's mesh. */
export const MANAGED_MESH_CREATION: boolean = false

export interface MergedRoster {
  meshId: string
  type: MeshType
  /** Personal mesh: its name. */
  name?: string
  members: RosterMember[]
  rosterHash: string
  frozen: boolean
  ownerKey: string
  ownerRosterPublicKey: string
  records: MeshRecord[]
  delegations: MeshDelegation[]
  rejected: RosterRejection[]
}

export interface MergeRosterInput {
  meshId: string
  ownerRosterPublicKey: Uint8Array
  verifier: MeshVerifier
}

const textEncoder = new TextEncoder()

export function encodeUtf8(value: string): Uint8Array {
  return textEncoder.encode(value)
}

export function bytesToHex(bytes: Uint8Array): string {
  let hex = ''
  for (const byte of bytes) hex += byte.toString(16).padStart(2, '0')
  return hex
}

export function hexToBytes(hex: string): Uint8Array | null {
  if (hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) return null
  const out = new Uint8Array(hex.length / 2)
  for (let i = 0; i < out.length; i += 1) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  return out
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i] ?? 0
    const b1 = i + 1 < bytes.length ? bytes[i + 1]! : 0
    const b2 = i + 2 < bytes.length ? bytes[i + 2]! : 0
    const n = (b0 << 16) | (b1 << 8) | b2
    out += alphabet[(n >> 18) & 63]!
    out += alphabet[(n >> 12) & 63]!
    out += i + 1 < bytes.length ? alphabet[(n >> 6) & 63]! : ''
    out += i + 2 < bytes.length ? alphabet[n & 63]! : ''
  }
  return out.replaceAll('+', '-').replaceAll('/', '_')
}

export function base64UrlToBytes(text: string): Uint8Array | null {
  if (!text || !/^[A-Za-z0-9_-]+$/.test(text)) return null
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  const padded = text.replaceAll('-', '+').replaceAll('_', '/')
  const pad = padded.length % 4 === 0 ? 0 : 4 - (padded.length % 4)
  const src = padded + '='.repeat(pad)
  const out: number[] = []
  for (let i = 0; i < src.length; i += 4) {
    const c0 = alphabet.indexOf(src[i]!)
    const c1 = alphabet.indexOf(src[i + 1]!)
    const c2 = src[i + 2] === '=' ? -1 : alphabet.indexOf(src[i + 2]!)
    const c3 = src[i + 3] === '=' ? -1 : alphabet.indexOf(src[i + 3]!)
    if (c0 < 0 || c1 < 0 || c2 === -2 || c3 === -2) return null
    if ((c2 < 0 && src[i + 2] !== '=') || (c3 < 0 && src[i + 3] !== '=')) return null
    const n = (c0 << 18) | (c1 << 12) | ((c2 < 0 ? 0 : c2) << 6) | (c3 < 0 ? 0 : c3)
    out.push((n >> 16) & 255)
    if (c2 >= 0) out.push((n >> 8) & 255)
    if (c3 >= 0) out.push(n & 255)
  }
  return Uint8Array.from(out)
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`
  const record = value as Record<string, unknown>
  const keys = Object.keys(record).filter((key) => record[key] !== undefined).sort()
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`
}

export function meshSigningBytes(record: object): Uint8Array {
  const body = { ...(record as Record<string, unknown>) }
  delete body.sig
  const typ = typeof body.typ === 'string' ? body.typ : ''
  return textEncoder.encode(`${MESH_DOMAIN}|${typ}|${canonicalJson(body)}`)
}

export function rosterRecordId(verifier: MeshVerifier, record: object): string {
  return bytesToHex(verifier.sha256(meshSigningBytes(record)))
}

export function fingerprintRaw(verifier: MeshVerifier, raw: Uint8Array): string {
  return bytesToHex(verifier.sha256(raw))
}

export function isHex64(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-fA-F]{64}$/.test(value)
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export function verifyWith(verifier: MeshVerifier, publicKey: Uint8Array, record: object): boolean {
  const signature = base64UrlToBytes(String((record as { sig?: unknown }).sig ?? ''))
  if (!signature || publicKey.length !== 32) return false
  try {
    return verifier.verify(publicKey, meshSigningBytes(record), signature)
  } catch {
    return false
  }
}

export function validateMeshRecord(record: MeshRecord, meshId: string): string | null {
  if (record.meshId.toLowerCase() !== meshId) return 'cross_mesh'
  if (!isHex64(record.issuer) || !Number.isFinite(record.issuedAt) || typeof record.sig !== 'string' || !record.sig) {
    return 'malformed'
  }
  if (record.typ === 'entry') {
    if (!isHex64(record.key) || !isHex64(record.publicKey)) return 'malformed'
    if (typeof record.environmentId !== 'string' || !record.environmentId) return 'malformed'
    if (typeof record.name !== 'string' || !record.name) return 'malformed'
    if (typeof record.kind !== 'string' || !record.kind) return 'malformed'
    if (typeof record.admin !== 'boolean' || !Number.isInteger(record.epoch) || record.epoch < 1) return 'malformed'
    if (record.admin && !isHex64(record.rosterKey ?? '')) return 'malformed'
    if (record.controller !== undefined && typeof record.controller !== 'boolean') return 'malformed'
    if (record.meshName !== undefined && typeof record.meshName !== 'string') return 'malformed'
    if (record.keep && (!Array.isArray(record.keep) || record.keep.some((item) => typeof item !== 'string'))) return 'malformed'
    if (record.rosterKey && record.rosterKey.toLowerCase() === record.publicKey.toLowerCase()) return 'malformed'
    if (record.routes && (!Array.isArray(record.routes) || record.routes.some((item) => !isRecord(item) || typeof item.url !== 'string'))) {
      return 'malformed'
    }
    return null
  }
  if (record.typ === 'removal') {
    if (!isHex64(record.key) || !Number.isInteger(record.epoch) || record.epoch < 1) return 'malformed'
    if (record.keep && (!Array.isArray(record.keep) || record.keep.some((item) => typeof item !== 'string'))) return 'malformed'
    return null
  }
  if (record.typ === 'handover') {
    if (!Number.isInteger(record.number) || record.number < 1) return 'malformed'
    if (!isHex64(record.fromKey) || !isHex64(record.toKey) || !isHex64(record.toRosterKey)) return 'malformed'
    if (record.keep && (!Array.isArray(record.keep) || record.keep.some((item) => typeof item !== 'string'))) return 'malformed'
    return null
  }
  if (!isHex64(record.from) || !isHex64(record.to) || typeof record.capability !== 'string' || !record.capability) return 'malformed'
  if (record.scope != null && !isRecord(record.scope)) return 'malformed'
  return null
}
