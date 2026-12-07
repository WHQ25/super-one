import type { ClaimHostActionResult } from '@superone/shared/environment'
import { capabilityOfTool } from '@superone/shared/environment/capability-registry'
import { recordCapabilityActivity } from '@superone/runtime/mesh/grants'
import { effectiveCapabilityGrants } from '@superone/runtime/mesh/local-limits'
import { meshStatus } from '@superone/runtime/mesh/store'
import { runMemberTool } from '@superone/runtime/mesh/target'
import { meshMemberLeaseGrants } from '@superone/runtime/mesh/vouchers'
import log from '../logger'
import { getActiveMeshDomain } from '../node-host/mesh-domain-ref'

export type MeshPeerGrantDecision = { ok: true } | { ok: false; message: string }

/**
 * Whether this desktop runs a tool for the mesh member behind `connectionId`:
 * on what it grants that member now, after its own limits, or on a signed
 * chain the member presented to this desktop that still stands. The member
 * is the one the connection reaches, never one the claim names. A caller
 * this device cannot place in its mesh is refused, and so is any tool that
 * belongs to no capability.
 */
export async function checkLocalMeshPeerGrants(
  claimed: ClaimHostActionResult,
  connectionId: string,
): Promise<MeshPeerGrantDecision> {
  const refused = (message: string): MeshPeerGrantDecision => ({ ok: false, message })
  const domain = getActiveMeshDomain()
  if (!domain || !domain.experimentalMeshEnabled()) return refused('this device takes no calls from mesh members')
  let peerKey: string
  let decision: ReturnType<typeof runMemberTool>
  try {
    const status = meshStatus(domain.nodeHome)
    if (!status.inMesh) return refused('this device is in no mesh')
    const { getEnvironmentHost } = await import('./environment-host')
    const envId = getEnvironmentHost().environmentIdOf(connectionId)
    const peer = envId ? status.members?.find((member) => member.environmentId === envId) : undefined
    if (!peer) return refused('the caller is no member of this mesh')
    peerKey = peer.key
    decision = runMemberTool({
      tool: claimed.toolName,
      grants: effectiveCapabilityGrants(domain.nodeHome, peerKey),
      leases: meshMemberLeaseGrants(domain.nodeHome, peerKey),
    })
  } catch (err) {
    log.warn('[host-action] mesh grant check failed; refusing', err)
    return refused('mesh grant check failed')
  }
  try {
    recordCapabilityActivity(domain.nodeHome, {
      directCaller: peerKey,
      reported: [peerKey],
      // The members of the chain this desktop checked, when the tool ran on one.
      ...(decision.ok && decision.verified.length > 0 ? { verified: decision.verified } : {}),
      capability: capabilityOfTool(claimed.toolName) ?? claimed.toolName,
      outcome: decision.ok ? 'allowed' : 'denied',
    })
  } catch (err) {
    // Best effort: the activity log is informational and must not change the decision.
    log.warn('[host-action] recording mesh capability activity failed', err)
  }
  return decision.ok ? { ok: true } : decision
}
