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

export function withMeshEnvironmentId<T extends Schemed>(descriptors: readonly T[], force = false): T[] {
  return descriptors.map((descriptor) => {
    const schema = descriptor.inputSchema
    if (!schema || schema.type !== 'object' || !schema.properties || typeof schema.properties !== 'object') return descriptor
    const properties = schema.properties as Record<string, unknown>
    if (!force && Object.prototype.hasOwnProperty.call(properties, 'environmentId')) return descriptor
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
    const memberDirect = expandGrantCapabilities(
      input.grants
        .filter((grant) => grant.memberFingerprint === member.key && !grant.originMember)
        .map((grant) => grant.capability),
    )
    const offered = member.offered
      ? [...member.offered]
      : passedFromMember.length > 0
        ? [...new Set([...memberDirect, ...passedFromMember])]
        : input.hostKey && member.key === input.hostKey && input.hostOffered && memberDirect.length === 0
          ? [...input.hostOffered]
          : memberDirect
    const passedSet = new Set(passedFromMember)
    const callerGrants = offered.filter((capability) => callerSet.has(capability) || passedSet.has(capability))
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
