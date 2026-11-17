import { capabilitiesInEverything } from '@superone/shared/environment/capability-registry'
import { listCapabilityGrants } from '@superone/runtime/mesh/grants'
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
      try {
        const clientSessionId = domain.auth.upsertMeshSession({
          fingerprint: row.key,
          publicKeyPem: pemFromRawPublicKey(Buffer.from(row.publicKey, 'hex')),
          kind: row.kind,
        }).clientSessionId
        const tag = row.key.slice(0, 16)
        return { clientSessionId, providerDirectory: `download/${tag}`, tag, fingerprint: row.key }
      } catch {
        return null
      }
    },
    members() {
      const status = meshStatus(domain.nodeHome)
      const grants = listCapabilityGrants(domain.nodeHome)
      const everything = capabilitiesInEverything()
      return (status.members ?? [])
        .filter((member) => member.key !== domain.identity.publicKeyFingerprint)
        .map((member) => {
          const raw = grants.filter((grant) => grant.memberFingerprint === member.key).map((grant) => grant.capability)
          const offers = [...new Set(raw.flatMap((cap) => (cap === '*' ? everything : [cap])))]
          return { id: member.environmentId, offers, grantsCaller: offers }
        })
    },
  }
}
