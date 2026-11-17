const encoder = new TextEncoder()

export const MESH_OWNER_DOMAIN = 'superone-mesh/v1|relay-owner'
export const MESH_PENDING_TAG = 'mesh-pending'
export const MESH_HELLO_LIMIT = 8
export const MESH_HELLO_WINDOW_MS = 60_000
export const MESH_HELLO_MAX_SOURCES = 1024

export function isMeshRoomId(room: string | null | undefined): boolean {
  return typeof room === 'string' && /^[0-9a-fA-F]{64}$/.test(room)
}

export function meshOwnerMessage(roomId: string, nonceHex: string): Uint8Array {
  return encoder.encode(`${MESH_OWNER_DOMAIN}|${roomId}|${nonceHex}`)
}

export function meshHelloSource(request: Request): string {
  const cfIp = request.headers.get('cf-connecting-ip')?.trim()
  if (cfIp) return cfIp
  const header = request.headers.get('x-forwarded-for')
  if (!header) return 'unknown'
  const hop = header.split(',')[0]?.trim()
  return hop || 'unknown'
}

function hexToBytes(hex: string): Uint8Array | null {
  if (hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) return null
  const out = new Uint8Array(hex.length / 2)
  for (let i = 0; i < out.length; i += 1) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  return out
}

function bytesToHex(bytes: ArrayBuffer): string {
  return [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

export async function meshRoomId(publicKey: Uint8Array): Promise<string> {
  return bytesToHex(await crypto.subtle.digest('SHA-256', publicKey))
}

export async function verifyMeshOwnerProof(input: {
  roomId: string
  nonceHex: string
  publicKeyHex: string
  signatureHex: string
}): Promise<boolean> {
  const publicKey = hexToBytes(input.publicKeyHex)
  const signature = hexToBytes(input.signatureHex)
  if (!publicKey || publicKey.length !== 32 || !signature || signature.length !== 64) return false
  const room = await meshRoomId(publicKey)
  if (room !== input.roomId.toLowerCase()) return false
  try {
    const key = await crypto.subtle.importKey('raw', publicKey, { name: 'Ed25519' }, false, ['verify'])
    return crypto.subtle.verify('Ed25519', key, signature, meshOwnerMessage(input.roomId, input.nonceHex))
  } catch {
    return false
  }
}
