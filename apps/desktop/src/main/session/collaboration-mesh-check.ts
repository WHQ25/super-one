/**
 * Whether a session on a node may launch agents on this desktop, or on other
 * machines through it (docs/architecture/remote-node-service.md §19). Every check
 * fails closed: outside a mesh, for a caller that is not a member, and for a
 * machine the caller may not use `agent` on or this desktop cannot launch on.
 */

import { grantCoversCall, type ScopedGrant } from '@superone/shared/environment/capability-scope'
import { effectiveCapabilityGrants } from '@superone/runtime/mesh/local-limits'
import { meshGrantingMost } from '@superone/runtime/mesh/online-meshes'
import { meshTargetMembers, verifiedPaths } from '@superone/runtime/mesh/peer-links'
import { meshStatus } from '@superone/runtime/mesh/store'
import { targetAccepts } from '@superone/runtime/mesh/target'
import log from '../logger'
import { meshActiveDomain } from '../node-host/mesh-domain-ref'

export type NodeAgentLaunchDecision = { ok: true } | { ok: false; message: string }

/** One launch or link to decide on. */
export interface NodeAgentLaunchTarget {
  /** The machine it runs on; null is this desktop. */
  environmentId: string | null
  /** The harness it runs; absent asks about the machine alone. */
  harness?: string
}

export type NodeAgentLaunchCheck = (launches: readonly NodeAgentLaunchTarget[]) => NodeAgentLaunchDecision

/** A member that does not answer in this time counts as granting the caller nothing. */
const CHAINS_TIMEOUT_MS = 5_000

const refuse = (message: string): NodeAgentLaunchDecision => ({ ok: false, message })

const isAgentGrant = (grant: ScopedGrant) => grant.capability === 'agent' || grant.capability === '*'

const coversAgent = (grants: readonly ScopedGrant[], harness?: string) =>
  grants.some((grant) => isAgentGrant(grant) && (!harness || grantCoversCall(grant, 'agent', { harness })))

/**
 * What the caller may use of each other member now, by provider key: each
 * connected member says what it offers the caller, its own capabilities and
 * those it passes on, in chains this desktop verifies. The caller is not
 * asked, since a chain it kept outlives the grant it came from.
 */
async function callerHolds(
  nodeHome: string,
  caller: string,
  members: ReadonlyArray<{ key: string; environmentId: string }>,
): Promise<Map<string, ScopedGrant[]>> {
  const { getEnvironmentHost } = await import('../environment/environment-host')
  const host = getEnvironmentHost()
  const held = new Map<string, ScopedGrant[]>()
  await Promise.all(members.map(async (member) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const reply = await Promise.race([
        host.rpcInMesh<{ chains?: unknown } | null>(member.environmentId, nodeHome, 'mesh.chainsFor', { member: caller }),
        new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), CHAINS_TIMEOUT_MS) }),
      ])
      for (const path of verifiedPaths(nodeHome, member.key, reply?.chains, caller)) {
        held.set(path.origin, [...held.get(path.origin) ?? [], path])
      }
    } catch {
      // Not connected here, or too old to answer: it gives the caller nothing this desktop knows of.
    } finally {
      clearTimeout(timer)
    }
  }))
  return held
}

/**
 * The decision for launches of a session on `callerEnvironmentId`, the node
 * behind the Host Action's connection, as the grants stand now. One on this
 * desktop needs this desktop's own `agent` grant to the caller. One on
 * another machine needs that machine to let this desktop, which launches it,
 * use `agent`, and needs the caller to hold `agent`: on that machine,
 * directly or passed on, or on this desktop, which then launches on its
 * behalf. A grant narrowed to some harnesses covers only those.
 */
export async function nodeAgentLaunchCheck(callerEnvironmentId: string | null): Promise<NodeAgentLaunchCheck> {
  const domain = meshActiveDomain()
  if (!domain) {
    return () => refuse('A session on another machine launches agents through this desktop only with the experimental mesh on and this desktop in a mesh.')
  }
  try {
    // Judged in one mesh, the one that lets the caller do the most here: what it holds in another never adds to it.
    const found = callerEnvironmentId ? meshGrantingMost(domain.nodeHome, (member) => member.environmentId === callerEnvironmentId) : null
    if (!found) return () => refuse('Only a member of this desktop\'s mesh launches agents through it.')
    const { home, member: caller } = found
    const members = meshStatus(home).members ?? []
    const name = caller.name || caller.environmentId
    const grants = effectiveCapabilityGrants(home, caller.key)
    const others = members.filter((member) => member.key !== caller.key && member.key !== domain.memberFingerprint.toLowerCase())
    // A whole grant here covers every machine, so no other member has to be asked.
    const whole = grants.some((grant) => isAgentGrant(grant) && Object.keys(grant.scope ?? {}).length === 0)
    const held = whole ? new Map<string, ScopedGrant[]>() : await callerHolds(home, caller.key, others)
    const targets = meshTargetMembers(home, domain.memberFingerprint)
    return (launches) => {
      for (const { environmentId, harness } of launches) {
        if (environmentId === callerEnvironmentId) continue
        const agent = harness ? `Agent for ${harness}` : 'Agent'
        const granted = coversAgent(grants, harness)
        if (environmentId === null) {
          if (!granted) return refuse(`This desktop has not granted ${name} ${agent}. Allow it on the Devices page first.`)
          continue
        }
        const decision = targetAccepts({ capability: 'agent', target: environmentId, members: targets })
        if (!decision.ok) return refuse(`Cannot launch there: ${decision.message}.`)
        const target = others.find((member) => member.environmentId === environmentId)
        if (!granted && !coversAgent(target ? held.get(target.key) ?? [] : [], harness)) {
          return refuse(`${target?.name || environmentId} has not granted ${name} ${agent}, directly or passed on. Allow it on the Devices page there first.`)
        }
      }
      return { ok: true }
    }
  } catch (error) {
    log.warn('[collaboration] mesh agent check failed; refusing', error)
    return () => refuse('The mesh grant check failed.')
  }
}
