import { capabilityIsNarrowed, capabilityOfTool, type CapabilityId } from '@superone/shared/environment/capability-registry'
import { scopeEnforceable, type ScopedGrant } from '@superone/shared/environment/capability-scope'
import { isMeshTargetedTool, withMeshTargets } from '@superone/shared/environment/host-action-superone-descriptors'

export interface MeshTargetMember {
  id: string
  offers: readonly string[]
  grantsCaller: readonly string[]
}

const ROUTED: Record<string, CapabilityId> = {
  files_read: 'agent',
  files_write: 'agent',
}

export function capabilityForTargetedTool(tool: string): CapabilityId | null {
  if (ROUTED[tool]) return ROUTED[tool]
  if (tool.startsWith('terminal_')) return 'agent'
  return capabilityOfTool(tool)
}

/**
 * Whether a tool's `environmentId` names the mesh member that runs it. Other
 * tools (archive, `environment_get_info`) take `environmentId` as an ordinary
 * argument their executor resolves.
 */
export function isMemberSelectedTool(tool: string): boolean {
  return isMeshTargetedTool(tool) || tool in ROUTED || tool.startsWith('terminal_')
}

/**
 * The `environmentId` of a call that names a member other than this host, or
 * null when it names this host (one of `hostEnvironmentIds`, or `localhost`)
 * or none.
 */
export function namedOtherMember(args: unknown, hostEnvironmentIds: readonly string[] = []): string | null {
  const member = args && typeof args === 'object' ? (args as { environmentId?: unknown }).environmentId : undefined
  if (typeof member !== 'string' || !member || member === 'localhost') return null
  return hostEnvironmentIds.includes(member) ? null : member
}

export function workspaceRouteCap(toolOrCapability: string): string | null {
  if (toolOrCapability.startsWith('terminal_') || toolOrCapability === 'terminal') return 'terminal:operate'
  if (toolOrCapability === 'files_read' || toolOrCapability === 'fs.read') return 'workspace:read'
  if (toolOrCapability === 'files_write' || toolOrCapability === 'fs.write') return 'workspace:write'
  return null
}

export function routeWorkspaceTool(input: {
  tool: string
  environmentId: string | null
  sessionHostId: string
  members: readonly MeshTargetMember[]
}): { ok: true; member: string; capability: CapabilityId; cap: string | null } | { ok: false; message: string } {
  const capability = capabilityForTargetedTool(input.tool)
  if (!capability) return { ok: false, message: `not a routed tool: ${input.tool}` }
  const member = input.environmentId && input.environmentId !== input.sessionHostId ? input.environmentId : input.sessionHostId
  if (member === input.sessionHostId) {
    return { ok: true, member, capability, cap: workspaceRouteCap(input.tool) }
  }
  const decision = targetAccepts({ capability, target: member, members: input.members })
  if (!decision.ok) return decision
  return { ok: true, member, capability, cap: workspaceRouteCap(input.tool) }
}

function memberGrantsCapability(grantsCaller: readonly string[], capability: string): boolean {
  if (grantsCaller.includes(capability)) return true
  return capability !== 'access' && grantsCaller.includes('*')
}

export function targetAccepts(input: {
  capability: string
  target: string
  members: readonly MeshTargetMember[]
}): { ok: true } | { ok: false; message: string } {
  const covers = (member: MeshTargetMember) =>
    member.offers.includes(input.capability) && memberGrantsCapability(member.grantsCaller, input.capability)
  const target = input.members.find((member) => member.id === input.target)
  if (target && covers(target)) return { ok: true }
  const acceptors = input.members.filter(covers).map((member) => member.id)
  const who = acceptors.length > 0 ? acceptors.join(', ') : 'none'
  return { ok: false, message: `${input.target} does not offer ${input.capability}; would accept: ${who}` }
}

export function advertiseMeshTool(input: {
  tool: string
  description: string
  hostOffers: boolean
  members: readonly { id: string; offers: readonly string[]; grantsHost: boolean; grantsCaller?: readonly string[] }[]
}): { advertise: boolean; description: string; environmentIdRequired: boolean } {
  const capability = capabilityForTargetedTool(input.tool)
  if (input.hostOffers || !capability) {
    return { advertise: true, description: input.description, environmentIdRequired: false }
  }
  const offered = input.members.some((member) => {
    if (!member.offers.includes(capability)) return false
    if (member.grantsCaller) return memberGrantsCapability(member.grantsCaller, capability)
    return member.grantsHost
  })
  if (!offered) return { advertise: false, description: input.description, environmentIdRequired: false }
  return {
    advertise: true,
    environmentIdRequired: true,
    description: `${input.description} environmentId is required.`,
  }
}

/**
 * The host tools an agent sees. Without `mesh` (setting off, or not in a
 * mesh) they are `tools` unchanged; with it, targeted tools take
 * `environmentId` and a tool only a member offers says it is required.
 */
export function advertisedHostTools<T extends { name: string; description?: string; inputSchema: Record<string, unknown> }>(
  tools: readonly T[],
  mesh?: {
    hostOffers: readonly string[]
    members: readonly { id: string; offers: readonly string[]; grantsHost: boolean; grantsCaller?: readonly string[] }[]
  },
): Array<T & { description?: string }> {
  if (!mesh) return [...tools]
  const listed: Array<T & { description?: string }> = []
  for (const tool of withMeshTargets(tools)) {
    const capability = capabilityForTargetedTool(tool.name)
    const baseDescription = tool.description ?? ''
    const ad = advertiseMeshTool({
      tool: tool.name,
      description: baseDescription,
      hostOffers: !capability || mesh.hostOffers.includes(capability),
      members: mesh.members,
    })
    if (!ad.advertise) continue
    listed.push(ad.description === baseDescription ? tool : { ...tool, description: ad.description })
  }
  return listed
}

export function refuseAgentOutputDir(
  args: Record<string, unknown>,
  providerDirectory: string,
): { ok: true } | { ok: false; message: string } {
  const chosen = args.outputDir ?? args.outputDirectory ?? args.directory
  if (typeof chosen !== 'string' || chosen.length === 0) return { ok: true }
  return { ok: false, message: `output directory is refused; outputs land in ${providerDirectory}` }
}

export function zonePathsInArgs(args: Record<string, unknown>, sessionZonePrefix?: string): string[] {
  const found = new Set<string>()
  const prefix = sessionZonePrefix ? sessionZonePrefix.replace(/\\/g, '/').replace(/\/+$/, '') + '/' : null
  const take = (value: unknown) => {
    if (typeof value !== 'string' || value.length === 0) return
    const normalized = value.replace(/\\/g, '/')
    if (prefix && normalized.startsWith(prefix)) {
      const rel = normalized.slice(prefix.length)
      if (rel) found.add(rel)
      return
    }
    if (!prefix || !normalized.startsWith('/')) {
      found.add(normalized)
    }
  }
  take(args.relativePath)
  take(args.path)
  take(args.outputPath)
  take(args.screenshotPath)
  if (Array.isArray(args.paths)) for (const entry of args.paths) take(entry)
  if (Array.isArray(args.files)) for (const entry of args.files) take(entry)
  return [...found]
}

export function providerConfirmation(input: { hasRoute: boolean }): { ok: true } | { ok: false; reason: 'closed' } {
  return input.hasRoute ? { ok: true } : { ok: false, reason: 'closed' }
}

export function confirmationDeadlineRuns(pending: boolean): boolean {
  return !pending
}

/**
 * Whether grants let their holder have a tool of a capability run on this
 * device: by name or by `*`, and not narrowed. A tool run for another member
 * is not held to a harness or a device kind, so a grant narrowed to one
 * covers no tool.
 */
function grantsInvocation(grants: readonly ScopedGrant[], capability: string): boolean {
  // A grant whose scope cannot be enforced covers nothing.
  const covering = grants.filter((grant) => (grant.capability === capability || (grant.capability === '*' && capability !== 'access'))
    && scopeEnforceable(grant.capability, grant.scope))
  return covering.length > 0 && !capabilityIsNarrowed(covering, capability)
}

export function runTargetedTool(input: {
  tool: string
  grants: readonly ScopedGrant[]
}): { ok: true; capability: string } | { ok: false; message: string } {
  const capability = capabilityForTargetedTool(input.tool)
  if (!capability) return { ok: false, message: `not granted: ${input.tool}` }
  if (!grantsInvocation(input.grants, capability)) return { ok: false, message: `not granted: ${capability}` }
  return { ok: true, capability }
}

/**
 * Whether this device runs a tool for a member: on what it grants the member
 * itself, else on a chain the member presented that covers the tool by
 * itself. `verified` names the members of that chain between this device and
 * the caller; it is empty for the member's own grant.
 */
export function runMemberTool(input: {
  tool: string
  grants: readonly ScopedGrant[]
  leases: readonly { capability: string; scope?: Record<string, unknown> | null; path: readonly string[] }[]
}): { ok: true; capability: string; verified: string[] } | { ok: false; message: string } {
  const own = runTargetedTool({ tool: input.tool, grants: input.grants })
  if (own.ok) return { ...own, verified: [] }
  for (const lease of input.leases) {
    const leased = runTargetedTool({ tool: input.tool, grants: [{ capability: lease.capability, ...(lease.scope ? { scope: lease.scope } : {}) }] })
    if (leased.ok) return { ...leased, verified: lease.path.slice(1, -1) }
  }
  return own
}

export function acceptInvocationWake(input: {
  capability: string
  grants: readonly ScopedGrant[]
}): { connect: true } | { connect: false; reason: 'not_granted' } {
  if (!input.capability) return { connect: false, reason: 'not_granted' }
  return grantsInvocation(input.grants, input.capability) ? { connect: true } : { connect: false, reason: 'not_granted' }
}
