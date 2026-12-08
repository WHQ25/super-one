/**
 * Whether a session on a node may launch agents on this desktop, or on other
 * machines through it (docs/architecture/remote-node-service.md §19). Every check
 * fails closed: outside a mesh, for a caller that is not a member, and for a
 * target whose own report does not let this desktop use `agent`.
 */

import { grantCoversCall } from '@superone/shared/environment/capability-scope'
import { effectiveCapabilityGrants } from '@superone/runtime/mesh/local-limits'
import { meshTargetMembers } from '@superone/runtime/mesh/peer-links'
import { meshStatus } from '@superone/runtime/mesh/store'
import { targetAccepts } from '@superone/runtime/mesh/target'
import log from '../logger'
import { meshActiveDomain } from '../node-host/mesh-domain-ref'

export type NodeAgentLaunchDecision = { ok: true } | { ok: false; message: string }

/**
 * `callerEnvironmentId` is the node behind the Host Action's connection. This
 * desktop must have granted it `agent` for every one of `harnesses` (a grant
 * narrowed to some harnesses admits only those), which alone covers a launch
 * or link on this desktop (callers leave it out of `targets`). Each of
 * `targets` (other than the caller itself, which this desktop already
 * controls) must offer `agent` and grant it to this desktop.
 */
export function checkNodeAgentLaunch(
  callerEnvironmentId: string | null,
  targets: readonly string[] = [],
  harnesses: readonly string[] = [],
): NodeAgentLaunchDecision {
  const domain = meshActiveDomain()
  if (!domain) {
    return {
      ok: false,
      message: 'A session on another machine launches agents through this desktop only with the experimental mesh on and this desktop in a mesh.',
    }
  }
  try {
    const caller = callerEnvironmentId
      ? meshStatus(domain.nodeHome).members?.find((member) => member.environmentId === callerEnvironmentId)
      : undefined
    if (!caller) return { ok: false, message: 'Only a member of this desktop\'s mesh launches agents through it.' }
    const name = caller.name || caller.environmentId
    const grants = effectiveCapabilityGrants(domain.nodeHome, caller.key)
      .filter((grant) => grant.capability === 'agent' || grant.capability === '*')
    if (grants.length === 0) return { ok: false, message: `This desktop has not granted ${name} Agent. Allow it on the Devices page first.` }
    const refused = [...new Set(harnesses)].filter((harness) => !grants.some((grant) => grantCoversCall(grant, 'agent', { harness })))
    if (refused.length > 0) {
      return { ok: false, message: `This desktop has not granted ${name} Agent for ${refused.join(', ')}. Allow it on the Devices page first.` }
    }
    const members = meshTargetMembers(domain.nodeHome, domain.memberFingerprint)
    for (const target of new Set(targets)) {
      if (target === callerEnvironmentId) continue
      const decision = targetAccepts({ capability: 'agent', target, members })
      if (!decision.ok) return { ok: false, message: `Cannot launch there: ${decision.message}.` }
    }
    return { ok: true }
  } catch (error) {
    log.warn('[collaboration] mesh agent check failed; refusing', error)
    return { ok: false, message: 'The mesh grant check failed.' }
  }
}
