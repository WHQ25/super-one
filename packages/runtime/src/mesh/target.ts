import { createHash } from 'node:crypto'
import { capabilityIsNarrowed, capabilityOfTool, grantsCoverMemberTool, type CapabilityId } from '@superone/shared/environment/capability-registry'
import type { ScopedGrant } from '@superone/shared/environment/capability-scope'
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

/** Whether grants let their holder have this tool run on this device (`grantsCoverMemberTool`). */
export function runTargetedTool(input: {
  tool: string
  grants: readonly ScopedGrant[]
}): { ok: true; capability: string } | { ok: false; message: string } {
  const capability = capabilityForTargetedTool(input.tool)
  if (!capability) return { ok: false, message: `not granted: ${input.tool}` }
  if (!grantsCoverMemberTool(input.grants, capability, input.tool)) return { ok: false, message: `not granted: ${capability}` }
  return { ok: true, capability }
}

/** A member that asked this device to run one action of a capability for a session host, and the members it says the call came through. */
export interface NamedInvocation {
  capability: string
  via: string
  reported: readonly string[]
}

/** How long an action a member asked for waits to be claimed. The host queues it as soon as it has the answer. */
const NAMED_UNCLAIMED_MS = 30_000
/** How often a session host asks again for an action that still waits to be claimed: twice may be lost before the wait runs out. */
export const NAMED_RENEW_MS = NAMED_UNCLAIMED_MS / 3
/** How long a claimed action is kept when its end is never reported. */
const NAMED_RUNNING_MS = 10 * 60_000
/** Actions kept for one session host as one member asked for them. */
const NAMED_PER_HOST = 32

interface NamedEntry extends NamedInvocation {
  host: string
  until: number
  /** What the action was when it was first claimed; unset until then. */
  claimed?: string
}

/** What an action is, to tell a later claim of the same id from another action: its session, its tool and its arguments as received. */
export function invocationDigest(action: { sessionId?: string; toolName: string; args?: unknown }): string {
  return createHash('sha256').update(JSON.stringify([action.sessionId ?? null, action.toolName, action.args ?? null])).digest('hex')
}

/**
 * The actions this device was asked to run for a session host it grants
 * nothing itself (`invocation.wake` sent on by the members between them).
 * Each names one action of one host and the member that asked.
 *
 * An action is claimed within `unclaimedMs` of the request or not at all;
 * asked for again before it is claimed, it waits that long from then.
 * The first claim binds it to what the action is (`invocationDigest`): a
 * later claim of the same id is taken only for that same action, and the
 * entry goes when the run ends, however it ends. A member takes back what
 * it asked for with `drop`. One member's requests for one host are kept up
 * to `perHost`; more push out the oldest of that member for that host and
 * nobody else's.
 */
export class NamedInvocations {
  private readonly named = new Map<string, NamedEntry>()
  private readonly unclaimedMs: number
  private readonly runningMs: number
  private readonly perHost: number
  private readonly now: () => number

  constructor(options: { unclaimedMs?: number; runningMs?: number; perHost?: number; now?: () => number } = {}) {
    this.unclaimedMs = options.unclaimedMs ?? NAMED_UNCLAIMED_MS
    this.runningMs = options.runningMs ?? NAMED_RUNNING_MS
    this.perHost = options.perHost ?? NAMED_PER_HOST
    this.now = options.now ?? Date.now
  }

  private key(host: string, actionId: string): string {
    return `${host.toLowerCase()}\0${actionId}`
  }

  name(host: string, actionId: string, asked: { capability: string; via: string; reported?: readonly string[] }): void {
    const now = this.now()
    for (const [key, entry] of this.named) if (entry.until <= now) this.named.delete(key)
    const key = this.key(host, actionId)
    // An action that is running stays what it was claimed as.
    if (this.named.get(key)?.claimed) return
    this.named.delete(key)
    const via = asked.via.toLowerCase()
    const mine = [...this.named].filter(([, entry]) => entry.via === via && entry.host === host.toLowerCase())
    for (const [oldest] of mine.slice(0, Math.max(0, mine.length - this.perHost + 1))) this.named.delete(oldest)
    this.named.set(key, { host: host.toLowerCase(), capability: asked.capability, via, reported: [...asked.reported ?? []], until: now + this.unclaimedMs })
  }

  /** Take an action for a run: the member that asked for it, or null when none did, its time is up, or it was claimed as another action. */
  claim(host: string, actionId: string, digest: string): NamedInvocation | null {
    const entry = this.named.get(this.key(host, actionId))
    const now = this.now()
    if (!entry || entry.until <= now) return null
    if (entry.claimed === undefined) {
      entry.claimed = digest
      entry.until = now + this.runningMs
    } else if (entry.claimed !== digest) {
      return null
    }
    return { capability: entry.capability, via: entry.via, reported: entry.reported }
  }

  /** The run of an action ended. */
  forget(host: string, actionId: string): void {
    this.named.delete(this.key(host, actionId))
  }

  /**
   * A member takes back what it asked for and no run has claimed: every
   * such action, or those for a member the call came through (`through`:
   * the session host, or a member its reported chain names). `route` is
   * the chain the taking back itself was reported to come through: it
   * reaches only what was asked through those same members, so a member
   * that sends a call on takes back only what it sent on. Returns how many
   * went.
   */
  drop(via: string, through: string, route: readonly string[] = []): number {
    const [caller, member] = [via.toLowerCase(), through.toLowerCase()]
    let dropped = 0
    for (const [key, entry] of this.named) {
      if (entry.via !== caller || entry.claimed !== undefined) continue
      if (member !== caller && entry.host !== member && !entry.reported.includes(member)) continue
      const sameWay = entry.reported.slice(entry.reported.length - route.length)
      if (sameWay.length !== route.length || route.some((key, at) => key.toLowerCase() !== sameWay[at])) continue
      this.named.delete(key)
      dropped += 1
    }
    return dropped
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

/**
 * Whether this device takes a member's request to run tools of a capability
 * (`invocation.wake`): on grants that cover any tool of it. The request
 * names no tool; each action is decided by its tool when it runs
 * (`runMemberTool`).
 */
export function acceptInvocationWake(input: {
  capability: string
  grants: readonly ScopedGrant[]
}): { connect: true } | { connect: false; reason: 'not_granted' } {
  if (!input.capability) return { connect: false, reason: 'not_granted' }
  return grantsCoverMemberTool(input.grants, input.capability) ? { connect: true } : { connect: false, reason: 'not_granted' }
}

/**
 * Whether a member sends such a request on for another member over a step:
 * only over a whole one. The request names no tool, and the provider holds
 * the action to what it grants this member, so a step narrowed to part of
 * the capability would let the caller ask for any tool of it.
 */
export function sendsInvocationWakeOn(input: { capability: string; grants: readonly ScopedGrant[] }): boolean {
  return acceptInvocationWake(input).connect && !capabilityIsNarrowed(input.grants, input.capability)
}
