import {
  createMeshChannelAccept,
  meshStatus,
  pemFromRawPublicKey,
  syncMeshRecords,
  type MeshChannelAccept,
} from '@superone/runtime/mesh'
import type { PhoneMeshAccept } from './phone-link-host'

export interface PhoneMeshDomain {
  nodeHome: string
  identity: { privateKeyPem: string }
  experimentalMeshEnabled(): boolean
  auth: {
    meshSessionHold(fingerprint: string): { suspended: boolean; paused: boolean } | null
    upsertMeshSession(input: { fingerprint: string; publicKeyPem: string; kind: string }): { clientSessionId: string }
  }
}

let bound: PhoneMeshDomain | null = null
let cachedHome: string | null = null
let cached: MeshChannelAccept | null = null

export function bindPhoneMeshDomain(domain: PhoneMeshDomain | null): void {
  if (!domain || domain.nodeHome !== cachedHome) {
    cached = null
    cachedHome = domain?.nodeHome ?? null
  }
  bound = domain
}

export function currentPhoneMeshAccept(): PhoneMeshAccept | undefined {
  const domain = bound
  if (!domain) return undefined
  if (!cached || cachedHome !== domain.nodeHome) {
    cachedHome = domain.nodeHome
    cached = createMeshChannelAccept({
      nodeHome: domain.nodeHome,
      privateKeyPem: domain.identity.privateKeyPem,
      enabled: () => domain.experimentalMeshEnabled(),
      hold: (fingerprint) => domain.auth.meshSessionHold(fingerprint),
      onAccepted: (decision) => {
        if (!decision.fingerprint) return
        const member = meshStatus(domain.nodeHome).members?.find((row) => row.key === decision.fingerprint)
        if (!member) return
        domain.auth.upsertMeshSession({
          fingerprint: decision.fingerprint,
          publicKeyPem: pemFromRawPublicKey(Buffer.from(member.publicKey, 'hex')),
          kind: member.kind,
        })
      },
      onClientRoster: (roster) => {
        syncMeshRecords(domain.nodeHome, Array.isArray(roster) ? roster as never : [])
      },
    })
  }
  return cached
}
