import type { ClaimHostActionResult } from '@superone/shared/environment'
import { capabilityOfTool } from '@superone/shared/environment/capability-registry'
import { recordCapabilityActivity } from '@superone/runtime/mesh/grants'
import { effectiveCapabilityGrants } from '@superone/runtime/mesh/local-limits'
import { meshGrantingMost } from '@superone/runtime/mesh/online-meshes'
import { findMeshMember, inAnyMesh } from '@superone/runtime/mesh/store'
import { invocationDigest, runMemberTool } from '@superone/runtime/mesh/target'
import log from '../logger'
import { getActiveMeshDomain } from '../node-host/mesh-domain-ref'

export type MeshPeerGrantDecision = { ok: true } | { ok: false; message: string }

/**
 * Whether this desktop runs a tool for the mesh member behind `connectionId`:
 * on what it grants that member now, after its own limits, or because a
 * member it grants the capability now asked it to run this action for that
 * member (`invocation.wake` sent on to this desktop). The member is the one
 * the connection reaches, never one the claim names. A caller this device
 * cannot place in its mesh is refused, and so is any tool that belongs to
 * no capability.
 */
export async function checkLocalMeshPeerGrants(
  claimed: ClaimHostActionResult,
  connectionId: string,
): Promise<MeshPeerGrantDecision> {
  const refused = (message: string): MeshPeerGrantDecision => ({ ok: false, message })
  const domain = getActiveMeshDomain()
  if (!domain || !domain.experimentalMeshEnabled()) return refused('this device takes no calls from mesh members')
  let peerKey: string
  let home: string
  let decision: ReturnType<typeof runMemberTool>
  let reported: readonly string[] = []
  try {
    if (!inAnyMesh(domain.nodeHome)) return refused('this device is in no mesh')
    const { getEnvironmentHost } = await import('./environment-host')
    const host = getEnvironmentHost()
    const envId = host.environmentIdOf(connectionId)
    const found = envId ? meshGrantingMost(domain.nodeHome, (member) => member.environmentId === envId) : null
    if (!found) return refused('the caller is no member of this mesh')
    peerKey = found.member.key
    home = found.home
    // What the action is, as it was received: a later claim of this id is taken only for the same action.
    const named = host.claimMemberInvocation(peerKey, claimed.actionId, invocationDigest(claimed))
    reported = named?.reported ?? []
    decision = runMemberTool({
      tool: claimed.toolName,
      grants: effectiveCapabilityGrants(home, peerKey),
      named,
      grantsOf: (member) => effectiveCapabilityGrants(home, member),
    })
  } catch (err) {
    log.warn('[host-action] mesh grant check failed; refusing', err)
    return refused('mesh grant check failed')
  }
  try {
    // Run because another member asked: that member is the caller this desktop answers to, and the session
    // host is who it says asked first.
    const via = decision.ok ? decision.via : null
    recordCapabilityActivity(home, {
      directCaller: via ?? peerKey,
      reported: via ? reported : [peerKey],
      capability: capabilityOfTool(claimed.toolName) ?? claimed.toolName,
      outcome: decision.ok ? 'allowed' : 'denied',
    })
  } catch (err) {
    // Best effort: the activity log is informational and must not change the decision.
    log.warn('[host-action] recording mesh capability activity failed', err)
  }
  return decision.ok ? { ok: true } : decision
}

/** The run of an action for another member ended, answered or not: what a member asked for it is no longer kept. */
export async function forgetMeshNamedAction(claimed: ClaimHostActionResult, connectionId: string): Promise<void> {
  const domain = getActiveMeshDomain()
  if (!domain) return
  try {
    const { getEnvironmentHost } = await import('./environment-host')
    const host = getEnvironmentHost()
    const envId = host.environmentIdOf(connectionId)
    const peer = envId ? findMeshMember(domain.nodeHome, (member) => member.environmentId === envId)?.member : undefined
    if (peer) host.forgetMemberInvocation(peer.key, claimed.actionId)
  } catch {
    // Kept until it expires.
  }
}
