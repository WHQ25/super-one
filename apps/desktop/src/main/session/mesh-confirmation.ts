import type { PermissionRequest } from '@superone/shared/agent-types'
import { HostConfirmRegistry, type HostConfirmEmitter } from './host-confirm-registry'

const pending = new HostConfirmRegistry<{ approved: boolean }>({ idPrefix: 'meshconfirm' })

/**
 * A provider confirmation is the session's permission prompt. No deadline:
 * the host-action timer is paused until the controller answers.
 */
export function openMeshConfirmation(
  session: HostConfirmEmitter,
  input: { question: string; member: string; actionId: string },
): Promise<{ approved: boolean }> {
  return pending.open(session, (requestId): PermissionRequest => ({
    requestId,
    toolName: 'invocation.raiseInteraction',
    input: { member: input.member, actionId: input.actionId },
    allowAlwaysAllow: false,
    requiresHumanApproval: true,
    message: input.question,
    requestKind: 'mesh_confirmation',
    serverName: 'superone',
  }))
}

/** Allow resolves; deny settles `{ approved: false }` and does not reject the waiter. */
export function resolveMeshConfirmation(requestId: string, allow: boolean): boolean {
  return pending.settle(requestId, allow, { approved: allow })
}

/** Cancel settles deny. `fail()` would resume the confirmation and throw. */
export function rejectMeshConfirmation(requestId: string): boolean {
  return pending.settle(requestId, false, { approved: false })
}
