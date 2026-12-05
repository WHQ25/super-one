import type { ClaimHostActionResult } from '@superone/shared/environment'
import { capabilityOfTool } from '@superone/shared/environment/capability-registry'
import { recordCapabilityActivity } from '@superone/runtime/mesh/grants'
import { effectiveCapabilityGrants } from '@superone/runtime/mesh/local-limits'
import { meshStatus } from '@superone/runtime/mesh/store'
import { runTargetedTool } from '@superone/runtime/mesh/target'
import log from '../logger'
import { getActiveMeshDomain } from '../node-host/mesh-domain-ref'

export type MeshPeerGrantDecision = { ok: true } | { ok: false; message: string }

/**
 * Applies this desktop's own limits for the mesh peer behind `connectionId` on top of
 * the grants the caller claimed. A peer that this device cannot evaluate is refused.
 */
export async function checkLocalMeshPeerGrants(
  claimed: ClaimHostActionResult,
  connectionId: string,
): Promise<MeshPeerGrantDecision> {
  const domain = getActiveMeshDomain()
  if (!domain || !domain.experimentalMeshEnabled()) return { ok: true }
  const status = meshStatus(domain.nodeHome)
  if (!status.inMesh) return { ok: true }
  let peerKey: string
  try {
    const { getEnvironmentHost } = await import('./environment-host')
    const envId = getEnvironmentHost().environmentIdOf(connectionId)
    if (!envId) return { ok: true }
    const peer = status.members?.find((member) => member.environmentId === envId)
    if (!peer) return { ok: true }
    peerKey = peer.key
    const localDecision = runTargetedTool({
      tool: claimed.toolName,
      grants: effectiveCapabilityGrants(domain.nodeHome, peerKey),
    })
    if (!localDecision.ok) return localDecision
  } catch (err) {
    log.warn('[host-action] mesh grant check failed; refusing', err)
    return { ok: false, message: 'mesh grant check failed' }
  }
  try {
    recordCapabilityActivity(domain.nodeHome, {
      directCaller: peerKey,
      reported: [peerKey],
      capability: capabilityOfTool(claimed.toolName) ?? claimed.toolName,
      outcome: 'allowed',
    })
  } catch (err) {
    // Best effort: the activity log is informational and must not block an allowed call.
    log.warn('[host-action] recording mesh capability activity failed', err)
  }
  return { ok: true }
}
