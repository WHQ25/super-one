import { createHash, createPrivateKey, createPublicKey, verify } from 'node:crypto'
import { meshSigningBytes, type MeshVerifier } from '@superone/shared/mesh/roster'
import { signPayload } from '../crypto/crypto-util'

const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex')
const ED25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex')

export function rawPublicKeyFromPem(pem: string): Uint8Array {
  const der = createPublicKey(pem).export({ type: 'spki', format: 'der' }) as Buffer
  if (der.length !== 44 || !der.subarray(0, 12).equals(ED25519_SPKI_PREFIX)) {
    throw new Error('expected an Ed25519 public key')
  }
  return new Uint8Array(der.subarray(12))
}

export function rawPrivateKeyFromPem(pem: string): Uint8Array {
  const der = createPrivateKey(pem).export({ type: 'pkcs8', format: 'der' }) as Buffer
  if (der.length !== 48 || !der.subarray(0, 16).equals(ED25519_PKCS8_PREFIX)) {
    throw new Error('expected an Ed25519 private key')
  }
  return new Uint8Array(der.subarray(16))
}

export function pemFromRawPublicKey(raw: Uint8Array): string {
  const der = Buffer.concat([ED25519_SPKI_PREFIX, Buffer.from(raw)])
  return createPublicKey({ key: der, format: 'der', type: 'spki' }).export({ type: 'spki', format: 'pem' }).toString()
}

/** Ed25519 verify and SHA-256 for the shared roster merger. */
export function nodeMeshVerifier(): MeshVerifier {
  return {
    verify(publicKey, message, signature) {
      try {
        return verify(null, Buffer.from(message), pemFromRawPublicKey(publicKey), Buffer.from(signature))
      } catch {
        return false
      }
    },
    sha256(data) {
      return new Uint8Array(createHash('sha256').update(data).digest())
    },
  }
}

export function signMeshRecord<T extends object>(privateKeyPem: string, record: T): T & { sig: string } {
  const sig = signPayload(privateKeyPem, Buffer.from(meshSigningBytes(record)))
  return { ...record, sig }
}

/** Confirm a private key can be parsed before it is written. */
export function assertEd25519PrivateKey(pem: string): void {
  createPrivateKey(pem)
}
