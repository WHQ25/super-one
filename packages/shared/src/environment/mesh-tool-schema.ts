import { capabilitiesInEverything } from './capability-catalog'

export const MESH_ENVIRONMENT_ID_DESCRIPTION =
  'Member that runs this tool. Omit for the session host. Required when the description says environmentId is required.'

export const MESH_ENVIRONMENT_ID_SCHEMA = {
  type: 'string',
  description: MESH_ENVIRONMENT_ID_DESCRIPTION,
} as const

interface Schemed {
  inputSchema: Record<string, unknown>
}

export function withMeshEnvironmentId<T extends Schemed>(descriptors: readonly T[]): T[] {
  return descriptors.map((descriptor) => {
    const schema = descriptor.inputSchema
    if (!schema || schema.type !== 'object' || !schema.properties || typeof schema.properties !== 'object') return descriptor
    const properties = schema.properties as Record<string, unknown>
    if (Object.prototype.hasOwnProperty.call(properties, 'environmentId')) return descriptor
    return {
      ...descriptor,
      inputSchema: {
        ...schema,
        properties: { ...properties, environmentId: MESH_ENVIRONMENT_ID_SCHEMA },
      },
    }
  })
}

export interface MeshDescriptorMember {
  environmentId: string
  name: string
  kind: string
  key: string
  offered: string[]
  callerGrants: string[]
}

function expandGrantCapabilities(capabilities: readonly string[]): string[] {
  const expanded = new Set<string>()
  for (const capability of capabilities) {
    if (capability === '*') {
      for (const item of capabilitiesInEverything()) expanded.add(item)
    } else if (capability) {
      expanded.add(capability)
    }
  }
  return [...expanded]
}

/**
 * The mesh members as the host (`hostKey`) shows them to `callerKey`. A grant
 * row keyed by a member is what the host grants that member, never what the
 * member offers: another member offers what it reported to the host
 * (`offered`) and what the host passes on from it, and the caller holds of it
 * only what the host passes on.
 */
export function meshDescriptorMembers(input: {
  members: readonly { environmentId: string; name: string; kind: string; key: string; offered?: readonly string[] }[]
  grants: readonly { memberFingerprint?: string; originMember?: string; capability: string }[]
  hostKey?: string
  hostOffered?: readonly string[]
  callerKey?: string | null
}): MeshDescriptorMember[] {
  const caller = input.callerKey ?? ''
  const callerDirect = expandGrantCapabilities(
    input.grants
      .filter((grant) => grant.memberFingerprint === caller && !grant.originMember)
      .map((grant) => grant.capability),
  )
  const callerSet = new Set(callerDirect)
  return input.members.map((member) => {
    const passedFromMember = expandGrantCapabilities(
      input.grants
        .filter((grant) => grant.memberFingerprint === caller && grant.originMember === member.key)
        .map((grant) => grant.capability),
    )
    const isHost = !!input.hostKey && member.key === input.hostKey
    const offered = isHost ? hostRowOffered(input, member.key, passedFromMember) : [...new Set([...member.offered ?? [], ...passedFromMember])]
    const passedSet = new Set(passedFromMember)
    const callerGrants = offered.filter((capability) => passedSet.has(capability) || (isHost && callerSet.has(capability)))
    return {
      environmentId: member.environmentId,
      name: member.name,
      kind: member.kind,
      key: member.key,
      offered,
      callerGrants,
    }
  })
}

/** The host's own row; a member reads it as the host's report (`exchangeMeshOffers`). */
function hostRowOffered(
  input: { grants: readonly { memberFingerprint?: string; originMember?: string; capability: string }[]; hostOffered?: readonly string[] },
  hostKey: string,
  passedFromHost: readonly string[],
): string[] {
  const hostDirect = expandGrantCapabilities(
    input.grants
      .filter((grant) => grant.memberFingerprint === hostKey && !grant.originMember)
      .map((grant) => grant.capability),
  )
  if (passedFromHost.length > 0) return [...new Set([...hostDirect, ...passedFromHost])]
  return input.hostOffered && hostDirect.length === 0 ? [...input.hostOffered] : hostDirect
}
