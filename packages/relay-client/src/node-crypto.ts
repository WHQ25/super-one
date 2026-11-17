import {
  createCipheriv,
  createDecipheriv,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  sign,
  verify,
} from 'node:crypto'
import type { AesGcm, Ed25519, X25519 } from './crypto-backend'

const TAG_BYTES = 16

/** OpenSSL AES-GCM. Desktop and the CLI node install this beside {@link nodeMeshCrypto}. */
export const nodeAesGcm: AesGcm = {
  seal(key, iv, plaintext, aad) {
    const cipher = createCipheriv('aes-256-gcm', key, iv)
    if (aad) cipher.setAAD(aad)
    const head = cipher.update(plaintext)
    const tail = cipher.final()
    return new Uint8Array(Buffer.concat([head, tail, cipher.getAuthTag()]))
  },
  open(key, iv, sealed, aad) {
    if (sealed.length < TAG_BYTES) throw new Error('ciphertext too short')
    const decipher = createDecipheriv('aes-256-gcm', key, iv)
    if (aad) decipher.setAAD(aad)
    decipher.setAuthTag(sealed.subarray(sealed.length - TAG_BYTES))
    const head = decipher.update(sealed.subarray(0, sealed.length - TAG_BYTES))
    return new Uint8Array(Buffer.concat([head, decipher.final()]))
  },
}

const X25519_SPKI = Buffer.from('302a300506032b656e032100', 'hex')
const ED25519_SPKI = Buffer.from('302a300506032b6570032100', 'hex')

function spki(prefix: Buffer, raw: Uint8Array) {
  return createPublicKey({ key: Buffer.concat([prefix, Buffer.from(raw)]), format: 'der', type: 'spki' })
}

function x25519Private(raw: Uint8Array) {
  const der = Buffer.concat([
    Buffer.from('302e020100300506032b656e04220420', 'hex'),
    Buffer.from(raw),
  ])
  return createPrivateKey({ key: der, format: 'der', type: 'pkcs8' })
}

function ed25519Private(raw: Uint8Array) {
  const der = Buffer.concat([
    Buffer.from('302e020100300506032b657004220420', 'hex'),
    Buffer.from(raw),
  ])
  return createPrivateKey({ key: der, format: 'der', type: 'pkcs8' })
}

export const nodeX25519: X25519 = {
  keygen() {
    const { publicKey, privateKey } = generateKeyPairSync('x25519')
    return {
      publicKey: new Uint8Array((publicKey.export({ type: 'spki', format: 'der' }) as Buffer).subarray(12)),
      secretKey: new Uint8Array((privateKey.export({ type: 'pkcs8', format: 'der' }) as Buffer).subarray(16)),
    }
  },
  getPublicKey(secretKey) {
    const pub = createPublicKey(x25519Private(secretKey))
    return new Uint8Array((pub.export({ type: 'spki', format: 'der' }) as Buffer).subarray(12))
  },
  sharedSecret(secretKey, publicKey) {
    return new Uint8Array(diffieHellman({
      privateKey: x25519Private(secretKey),
      publicKey: spki(X25519_SPKI, publicKey),
    }))
  },
}

export const nodeEd25519: Ed25519 = {
  keygen() {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519')
    return {
      publicKey: new Uint8Array((publicKey.export({ type: 'spki', format: 'der' }) as Buffer).subarray(12)),
      secretKey: new Uint8Array((privateKey.export({ type: 'pkcs8', format: 'der' }) as Buffer).subarray(16)),
    }
  },
  sign(message, secretKey) {
    return new Uint8Array(sign(null, Buffer.from(message), ed25519Private(secretKey)))
  },
  verify(signature, message, publicKey) {
    return verify(null, Buffer.from(message), spki(ED25519_SPKI, publicKey), Buffer.from(signature))
  },
}

/** X25519 and Ed25519 via `node:crypto`. The phone stays on the noble defaults. */
export function nodeMeshCrypto(): { x25519: X25519; ed25519: Ed25519 } {
  return { x25519: nodeX25519, ed25519: nodeEd25519 }
}

/** What a Node process installs once, at startup, over the noble defaults. */
export function nodeChannelCrypto(): { aesGcm: AesGcm; x25519: X25519; ed25519: Ed25519 } {
  return { aesGcm: nodeAesGcm, ...nodeMeshCrypto() }
}
