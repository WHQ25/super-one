import { createPublicKey } from 'node:crypto'
import type { MeshClientDecision } from '@superone/relay-client/mesh-channel'
import { fingerprintPublicKey, loadPrivateKey, publicKeyToRaw } from '../crypto/crypto-util'
import { decideMeshClient, type MeshProof, type MeshSessionHold } from './channel-decision'
import { legacyKeyRefused } from './legacy-refusals'
import { rawPrivateKeyFromPem } from './sign'
import { meshStatus, readMeshDocument } from './store'

const NONCE_TTL_MS = 5 * 60_000
const MAX_SEEN_NONCES = 4_096

export interface MeshChannelAccept {
  enabled(): boolean
  serverPrivateKey(): Uint8Array
  expectedTo?(): string | undefined
  expectedMeshId?(): string | undefined
  seenNonce(nonceHex: string): boolean
  decide(proof: MeshProof): MeshClientDecision
  admits(fingerprint: string): boolean
  onAccepted?(decision: MeshClientDecision): void
  onClientRoster?(roster: unknown[]): void
  refuseLegacyKey?(keyId: string): boolean
}

export function createMeshChannelAccept(input: {
  nodeHome: string
  privateKeyPem: string
  enabled(): boolean
  hold?(fingerprint: string): MeshSessionHold | null
  onAccepted?(decision: MeshClientDecision): void
  onClientRoster?(roster: unknown[]): void
}): MeshChannelAccept {
  const seen = new Map<string, number>()
  let cachedServerFingerprint: string | null | undefined
  const resolveServerFingerprint = (): string | undefined => {
    if (cachedServerFingerprint === undefined) {
      try {
        cachedServerFingerprint = fingerprintPublicKey(publicKeyToRaw(createPublicKey(loadPrivateKey(input.privateKeyPem))))
      } catch {
        cachedServerFingerprint = null
      }
    }
    return cachedServerFingerprint ?? undefined
  }
  return {
    enabled: input.enabled,
    serverPrivateKey: () => rawPrivateKeyFromPem(input.privateKeyPem),
    expectedTo: resolveServerFingerprint,
    expectedMeshId: () => readMeshDocument(input.nodeHome)?.meshId,
    seenNonce(nonceHex) {
      const now = Date.now()
      const existing = seen.get(nonceHex)
      if (existing !== undefined && now - existing < NONCE_TTL_MS) return true
      if (seen.size >= MAX_SEEN_NONCES) {
        for (const [key, at] of seen) {
          if (now - at >= NONCE_TTL_MS) seen.delete(key)
        }
        if (seen.size >= MAX_SEEN_NONCES) {
          const oldest = seen.keys().next().value
          if (oldest !== undefined) seen.delete(oldest)
        }
      }
      seen.set(nonceHex, now)
      return false
    },
    decide: (proof) => decideMeshClient(input.nodeHome, proof, input.hold),
    admits(fingerprint) {
      if (!input.enabled()) return false
      const member = meshStatus(input.nodeHome).members?.find((row) => row.key === fingerprint.toLowerCase())
      if (!member) return false
      const hold = input.hold?.(fingerprint.toLowerCase()) ?? null
      return hold?.suspended !== true && hold?.paused !== true
    },
    onAccepted: input.onAccepted,
    onClientRoster: input.onClientRoster,
    refuseLegacyKey(keyId) {
      if (!input.enabled()) return false
      return legacyKeyRefused(input.nodeHome, keyId)
    },
  }
}
