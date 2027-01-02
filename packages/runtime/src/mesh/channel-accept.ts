import { createPublicKey } from 'node:crypto'
import type { MeshClientDecision } from '@superone/relay-client/mesh-channel'
import { fingerprintPublicKey, loadPrivateKey, publicKeyToRaw } from '../crypto/crypto-util'
import { decideMeshClient, type MeshProof, type MeshSessionHold } from './channel-decision'
import { pemFromRawPublicKey, rawPrivateKeyFromPem } from './sign'
import { onlineMeshHomes } from './homes'
import { meshHomeById, meshStatus, readMeshDocument, syncMeshRecords } from './store'
import type { MeshRecord } from '@superone/shared/mesh/roster'

const NONCE_TTL_MS = 5 * 60_000
const MAX_SEEN_NONCES = 4_096

export interface MeshChannelAccept {
  enabled(): boolean
  serverPrivateKey(): Uint8Array
  expectedTo?(): string | undefined
  /** The mesh a hello that names `asked` must be for: that one when this device is in it. */
  expectedMeshId?(asked?: string): string | undefined
  seenNonce(nonceHex: string): boolean
  decide(proof: MeshProof): MeshClientDecision
  /** Whether a member still belongs to the mesh it connected in. */
  admits(fingerprint: string, meshId?: string): boolean
  /** Told of an admitted client with its roster entry in the mesh it came for. */
  onAccepted?(decision: MeshClientDecision): void
  /** A client's roster, merged into the mesh its records name. */
  onClientRoster?(roster: unknown[]): void
}

/** Merge a roster a peer sent into the mesh its records name. */
function takeRoster(nodeHome: string, roster: unknown[]): void {
  const records = roster.filter((record): record is MeshRecord => !!record && typeof (record as MeshRecord).meshId === 'string')
  const meshId = records[0]?.meshId.toLowerCase()
  if (!meshId) return
  const home = meshHomeById(nodeHome, meshId)
  if (home) syncMeshRecords(home, records)
}

export function createMeshChannelAccept(input: {
  nodeHome: string
  privateKeyPem: string
  enabled(): boolean
  /** Whether a member is kept out of the mesh at `home`. */
  hold?(fingerprint: string, home: string): MeshSessionHold | null
  /** Keeps a client session for each admitted member. */
  sessions?: { upsertMeshSession(input: { fingerprint: string; publicKeyPem: string; kind: string }): unknown }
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
  const memberIn = (meshId: string | undefined, fingerprint: string | undefined) => {
    const home = meshHomeById(input.nodeHome, meshId)
    return home ? meshStatus(home).members?.find((row) => row.key === fingerprint?.toLowerCase()) : undefined
  }
  return {
    enabled: input.enabled,
    serverPrivateKey: () => rawPrivateKeyFromPem(input.privateKeyPem),
    expectedTo: resolveServerFingerprint,
    expectedMeshId: (asked) => asked !== undefined && meshHomeById(input.nodeHome, asked)
      ? asked
      // An id of none of them must still match one this device is in.
      : onlineMeshHomes(input.nodeHome).map((home) => readMeshDocument(home)?.meshId).find((id) => id !== undefined),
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
    decide: (proof) => {
      const home = meshHomeById(input.nodeHome, proof.meshId)
      const decision: MeshClientDecision = home ? decideMeshClient(home, proof, input.hold) : { status: 'unknown_member' }
      return proof.meshId ? { ...decision, meshId: proof.meshId.toLowerCase() } : decision
    },
    admits(fingerprint, meshId) {
      if (!input.enabled()) return false
      const home = meshHomeById(input.nodeHome, meshId)
      if (!home || !memberIn(meshId, fingerprint)) return false
      const hold = input.hold?.(fingerprint.toLowerCase(), home) ?? null
      return hold?.suspended !== true && hold?.paused !== true
    },
    onAccepted(decision) {
      const member = memberIn(decision.meshId, decision.fingerprint)
      if (!member) return
      input.sessions?.upsertMeshSession({
        fingerprint: member.key,
        publicKeyPem: pemFromRawPublicKey(Buffer.from(member.publicKey, 'hex')),
        kind: member.kind,
      })
    },
    onClientRoster: (roster) => takeRoster(input.nodeHome, roster),
  }
}
