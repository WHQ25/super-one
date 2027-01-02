import type { AuthService } from '../server/auth-service'
import { findMeshMember } from './store'

/** A client session's name: its pairing label, or for a mesh member its roster name. */
export function clientSessionLabel(
  auth: Pick<AuthService, 'listClientSessions' | 'meshFingerprint'>,
  nodeHome: string,
  clientSessionId: string,
): string | null {
  const label = auth.listClientSessions().find((c) => c.clientSessionId === clientSessionId)?.label
  if (label) return label
  const fingerprint = auth.meshFingerprint(clientSessionId)
  return fingerprint ? findMeshMember(nodeHome, (member) => member.key === fingerprint)?.member.name ?? null : null
}
