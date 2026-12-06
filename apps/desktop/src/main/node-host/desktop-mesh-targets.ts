import { boundMeshClient, meshTargetMembers } from '@superone/runtime/mesh/peer-links'
import { meshStatus, pemFromRawPublicKey } from '@superone/runtime/mesh'
import type { HostActionChannelDeps } from '@superone/runtime/session'

export function desktopMeshTargets(domain: {
  nodeHome: string
  identity: { environmentId: string; publicKeyFingerprint: string }
  experimentalMeshEnabled(): boolean
  auth: {
    upsertMeshSession(input: { fingerprint: string; publicKeyPem: string; kind: string }): { clientSessionId: string }
    meshSessionHold(fingerprint: string): { suspended: boolean; paused: boolean } | null
  }
}): NonNullable<HostActionChannelDeps['meshTargets']> {
  return {
    sessionHostId: domain.identity.environmentId,
    enabled: () => domain.experimentalMeshEnabled() && meshStatus(domain.nodeHome).inMesh === true,
    resolve(member) {
      const status = meshStatus(domain.nodeHome)
      const row = status.members?.find(
        (item) => (item.environmentId === member || item.key === member) && item.key !== domain.identity.publicKeyFingerprint,
      )
      if (!row) return null
      const hold = domain.auth.meshSessionHold(row.key)
      if (hold?.suspended || hold?.paused) return null
      const tag = row.key.slice(0, 16)
      const bound = boundMeshClient(domain.nodeHome, row.key)
      if (bound) return { clientSessionId: bound, providerDirectory: `download/${tag}`, tag, fingerprint: row.key }
      try {
        const clientSessionId = domain.auth.upsertMeshSession({
          fingerprint: row.key,
          publicKeyPem: pemFromRawPublicKey(Buffer.from(row.publicKey, 'hex')),
          kind: row.kind,
        }).clientSessionId
        return { clientSessionId, providerDirectory: `download/${tag}`, tag, fingerprint: row.key }
      } catch {
        return null
      }
    },
    members() {
      return meshTargetMembers(domain.nodeHome, domain.identity.publicKeyFingerprint)
    },
  }
}
