import type { PermissionRequest } from '@superone/shared/agent-types'
import { HostConfirmRegistry, type HostConfirmEmitter } from './host-confirm-registry'

const pending = new HostConfirmRegistry<{ approved: boolean }>({ idPrefix: 'meshconfirm' })

/**
 * A provider confirmation is the session's permission prompt. No deadline:
 * the host-action timer is paused until the controller answers.
 */
export function openMeshConfirmation(
  session: HostConfirmEmitter,
  input: { question: string; member: string; actionId: string; signal?: AbortSignal },
): Promise<{ approved: boolean }> {
  // Withdrawn (the action ended, the member disconnected): nothing is approved.
  return pending.open(session, (requestId): PermissionRequest => ({
    requestId,
    toolName: 'invocation.raiseInteraction',
    input: { member: input.member, actionId: input.actionId },
    allowAlwaysAllow: false,
    requiresHumanApproval: true,
    message: input.question,
    requestKind: 'mesh_confirmation',
    serverName: 'superone',
  }), input.signal ? { signal: input.signal, abortError: () => new Error('confirmation withdrawn') } : {})
    .catch(() => ({ approved: false }))
}

/** Allow resolves; deny settles `{ approved: false }` and does not reject the waiter. */
export function resolveMeshConfirmation(requestId: string, allow: boolean): boolean {
  return pending.settle(requestId, allow, { approved: allow })
}

/** Cancel settles deny. `fail()` would resume the confirmation and throw. */
export function rejectMeshConfirmation(requestId: string): boolean {
  return pending.settle(requestId, false, { approved: false })
}
