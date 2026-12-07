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

/** A member that asked this device to run one action of a capability for a session host, and the members it says the call came through. */
export interface NamedInvocation {
  capability: string
  via: string
  reported: readonly string[]
}

/** How long an action a member named may still be claimed: past the longest deadline of a tool run for another member. */
const NAMED_TTL_MS = 5 * 60_000
const NAMED_LIMIT = 256

/**
 * The actions this device was asked to run for a session host it grants
 * nothing itself (`invocation.wake` sent on by the members between them).
 * Each names one action of one host and the member that asked. It is kept
 * until that action is answered, at most `ttlMs`, so an action claimed
 * again after a lost claim still runs; `limit` bounds how many are kept.
 */
export class NamedInvocations {
  private readonly named = new Map<string, NamedInvocation & { until: number }>()
  private readonly ttlMs: number
  private readonly limit: number
  private readonly now: () => number

  constructor(options: { ttlMs?: number; limit?: number; now?: () => number } = {}) {
    this.ttlMs = options.ttlMs ?? NAMED_TTL_MS
    this.limit = options.limit ?? NAMED_LIMIT
    this.now = options.now ?? Date.now
  }

  private key(host: string, actionId: string): string {
    return `${host.toLowerCase()}\0${actionId}`
  }

  name(host: string, actionId: string, asked: { capability: string; via: string; reported?: readonly string[] }): void {
    const now = this.now()
    for (const [key, entry] of this.named) if (entry.until <= now) this.named.delete(key)
    const key = this.key(host, actionId)
    this.named.delete(key)
    // The oldest goes first: a host that names more than it has answered loses the ones it named first.
    while (this.named.size >= this.limit) this.named.delete(this.named.keys().next().value!)
    this.named.set(key, { capability: asked.capability, via: asked.via.toLowerCase(), reported: [...asked.reported ?? []], until: now + this.ttlMs })
  }

  of(host: string, actionId: string): NamedInvocation | null {
    const entry = this.named.get(this.key(host, actionId))
    if (!entry || entry.until <= this.now()) return null
    return { capability: entry.capability, via: entry.via, reported: entry.reported }
  }

  forget(host: string, actionId: string): void {
    this.named.delete(this.key(host, actionId))
  }
}

/**
 * Whether this device runs a tool for a session host: on what it grants the
 * host itself, else because a member it grants the tool's capability asked
 * it to run this action, for that capability, for that host. `grantsOf` is
 * read now, so a grant taken from that member since it asked stops the
 * action. An action named for one capability runs no tool of another.
 * `via` is that member; null for the host's own grant.
 */
export function runMemberTool(input: {
  tool: string
  grants: readonly ScopedGrant[]
  named: NamedInvocation | null
  grantsOf(member: string): readonly ScopedGrant[]
}): { ok: true; capability: string; via: string | null } | { ok: false; message: string } {
  const own = runTargetedTool({ tool: input.tool, grants: input.grants })
  if (own.ok) return { ...own, via: null }
  if (!input.named) return own
  const asked = runTargetedTool({ tool: input.tool, grants: input.grantsOf(input.named.via) })
  return asked.ok && asked.capability === input.named.capability ? { ...asked, via: input.named.via } : own
}

export function acceptInvocationWake(input: {
  capability: string
  grants: readonly ScopedGrant[]
}): { connect: true } | { connect: false; reason: 'not_granted' } {
  if (!input.capability) return { connect: false, reason: 'not_granted' }
  return grantsInvocation(input.grants, input.capability) ? { connect: true } : { connect: false, reason: 'not_granted' }
}
