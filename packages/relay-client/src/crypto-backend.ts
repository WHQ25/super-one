import { gcm } from '@noble/ciphers/aes.js'
import { ed25519, x25519 } from '@noble/curves/ed25519.js'

/**
 * The two primitives every relay frame goes through, and the only ones worth
 * making native. Pure-JS AES-GCM (`@noble/ciphers`) runs at roughly 1 MB/s on
 * Hermes and blocks the JS thread while it does, so a picture attached to a
 * message costs seconds per crossing; the phone installs an OpenSSL-backed
 * implementation at startup (`apps/mobile/src/native-crypto.ts`). Tests and
 * Node keep the default.
 */
export interface AesGcm {
  /** Returns ciphertext followed by the 16-byte tag, as WebCrypto and noble do. */
  seal(key: Uint8Array, iv: Uint8Array, plaintext: Uint8Array, aad?: Uint8Array): Uint8Array
  /** Takes ciphertext followed by the tag; throws on a bad tag. */
  open(key: Uint8Array, iv: Uint8Array, sealed: Uint8Array, aad?: Uint8Array): Uint8Array
}

export interface Base64Codec {
  encode(bytes: Uint8Array): string
  decode(text: string): Uint8Array
}

export interface X25519 {
  keygen(): { secretKey: Uint8Array; publicKey: Uint8Array }
  getPublicKey(secretKey: Uint8Array): Uint8Array
  sharedSecret(secretKey: Uint8Array, publicKey: Uint8Array): Uint8Array
}

export interface Ed25519 {
  keygen(): { secretKey: Uint8Array; publicKey: Uint8Array }
  sign(message: Uint8Array, secretKey: Uint8Array): Uint8Array
  verify(signature: Uint8Array, message: Uint8Array, publicKey: Uint8Array): boolean
}

export interface CryptoBackend {
  aesGcm?: AesGcm
  base64?: Base64Codec
  x25519?: X25519
  ed25519?: Ed25519
}

export const nobleAesGcm: AesGcm = {
  seal: (key, iv, plaintext, aad) => gcm(key, iv, aad).encrypt(plaintext),
  open: (key, iv, sealed, aad) => gcm(key, iv, aad).decrypt(sealed),
}

export const jsBase64: Base64Codec = {
  encode(bytes) {
    if (typeof Buffer !== 'undefined') return Buffer.from(bytes).toString('base64')
    // Chunked apply: a per-byte concatenation is ~10× slower on Hermes.
    const parts: string[] = []
    for (let offset = 0; offset < bytes.length; offset += 8192) {
      parts.push(String.fromCharCode.apply(null, bytes.subarray(offset, offset + 8192) as unknown as number[]))
    }
    return btoa(parts.join(''))
  },
  decode(text) {
    if (typeof Buffer !== 'undefined') return new Uint8Array(Buffer.from(text, 'base64'))
    const binary = atob(text)
    const out = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
    return out
  },
}

export const nobleX25519: X25519 = {
  keygen: () => x25519.keygen(),
  getPublicKey: (secretKey) => x25519.getPublicKey(secretKey),
  sharedSecret: (secretKey, publicKey) => x25519.getSharedSecret(secretKey, publicKey),
}

export const nobleEd25519: Ed25519 = {
  keygen: () => ed25519.keygen(),
  sign: (message, secretKey) => ed25519.sign(message, secretKey),
  verify: (signature, message, publicKey) => ed25519.verify(signature, message, publicKey),
}

let backend: Required<CryptoBackend> = {
  aesGcm: nobleAesGcm,
  base64: jsBase64,
  x25519: nobleX25519,
  ed25519: nobleEd25519,
}

/** Swap in native primitives; a missing field keeps the JS default. */
export function setCryptoBackend(next: CryptoBackend | null): void {
  backend = {
    aesGcm: next?.aesGcm ?? nobleAesGcm,
    base64: next?.base64 ?? jsBase64,
    x25519: next?.x25519 ?? nobleX25519,
    ed25519: next?.ed25519 ?? nobleEd25519,
  }
}

export function aesGcm(): AesGcm {
  return backend.aesGcm
}

export function base64(): Base64Codec {
  return backend.base64
}

export function x25519Key(): X25519 {
  return backend.x25519
}

export function ed25519Key(): Ed25519 {
  return backend.ed25519
}
