import type { SessionRef } from '@superone/shared/environment'
import { buildSessionLink } from '@superone/shared/session-link'
import { findMeshMembers } from '@superone/runtime/mesh/store'
import { getEnvironmentHost } from '../environment/environment-host'
import { resolveSessionLinkTarget, sessionLinkMetadata } from '../environment/session-links'

function sessionRef(value: unknown): SessionRef {
  try {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid session reference')
    const ref = value as SessionRef
    buildSessionLink(ref)
    return { environmentId: ref.environmentId, sessionId: ref.sessionId }
  } catch {
    throw Object.assign(new Error('Invalid session reference'), { code: 'invalid_argument' })
  }
}

/**
 * The environments a phone sees. A phone that came in by a mesh (`meshHome`)
 * sees the devices of that one; an environment this desktop has only through
 * another mesh is left out, and one paired outside every mesh stays.
 */
export async function readPhoneEnvironments(meshHome?: string) {
  const items = await getEnvironmentHost().listEnvironments({ includeDescriptors: true })
  const local = items.find(item => item.kind === 'local')
  if (!meshHome) return { environmentId: local?.environmentId, environments: items }
  const here = new Set<string>()
  const elsewhere = new Set<string>()
  for (const { home, member } of findMeshMembers(meshHome, () => true)) (home === meshHome ? here : elsewhere).add(member.environmentId)
  const environments = items.filter(item => {
    if (item.kind === 'local') return true
    const ids = [item.environmentId, ...(item.environmentAliases ?? [])]
    return ids.some(id => here.has(id)) || (!item.meshOnly && !ids.some(id => elsewhere.has(id)))
  })
  return { environmentId: local?.environmentId, environments }
}

export async function readPhoneSessionLinkMetadata(value: unknown) {
  if (!Array.isArray(value) || value.length > 50) throw Object.assign(new Error('At most 50 session references are allowed'), { code: 'invalid_argument' })
  return { metadata: await sessionLinkMetadata(value.map(sessionRef)) }
}

export async function readPhoneSessionLinkTarget(value: unknown) {
  return { target: await resolveSessionLinkTarget(sessionRef(value)) }
}
