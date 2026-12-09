/**
 * Pure session-status predicates, kept in a leaf module with no store imports.
 *
 * `lifecycle.ts` re-exports these, but importing them from here lets modules
 * that only need the predicate stay out of the `helpers → app store →
 * chat-store/index` import cycle.
 */

import type { PerSessionState } from '../types'
import type { ChatMessage } from '@superone/shared/agent-types'

/** A failed first turn can be the only record of a conversation the node never created. */
export function hasFailedFirstSend(session: { messages?: readonly ChatMessage[] } | undefined): boolean {
  const messages = session?.messages
  return messages?.length === 1 && messages[0].role === 'user' && !!messages[0].metadata?.sendFailure
}

export function hasCachedFirstSend(session: PerSessionState | undefined): boolean {
  return !!session?.firstSendDraft || hasFailedFirstSend(session)
}

export function _isBusyStatus(status: PerSessionState['status']): boolean {
  return status === 'streaming' || status === 'background'
}

/**
 * True when the session has no conversation on any host yet.
 * Side chats already forked a host conversation even when their visible
 * transcript is empty; their temporary composer must never become a draft.
 *
 * Lives here rather than in `draft-promote` so a component can ask "has this
 * conversation started?" without dragging the whole draft pipeline — and the
 * stores it imports — into its module graph.
 */
export function isUnsentSession(session: PerSessionState | undefined): boolean {
  return !!session && !session._sideChatParentId && session.messages.length === 0 && !_isLiveSession(session)
}

/** A row the host accepted. A local optimistic bubble is not one. */
export function sessionHasHostedTurn(session: { messages: readonly { providerId?: string }[] }): boolean {
  return session.messages.some((message) => message.providerId !== 'local')
}

/**
 * A session its host has taken no turn in: an unsent draft, or one whose first
 * turn is painted but still on its way to being created there.
 */
export function isUnhostedSession(session: PerSessionState | undefined): boolean {
  return isUnsentSession(session)
    || (!!session && !session._sideChatParentId && session.messages.length > 0 && !sessionHasHostedTurn(session))
}

/**
 * The directory hint sent with a prewarm or send. A chosen worktree always goes;
 * an unsent, hydrated session also sends its own cwd so a cleared selection moves
 * a prewarmed runtime back. A started or still-loading session sends none: its
 * host owns the directory, and a stub's placeholder cwd must not move it.
 */
export function sessionDirectoryHint(session: PerSessionState, fallback?: string): string | undefined {
  if (session._worktreePath) return session._worktreePath
  return isUnsentSession(session) && session._historyHydrated ? (session.cwd || fallback) : undefined
}

/** A session with a backend turn, or anything waiting on the user, in flight. */
export function _isLiveSession(session: PerSessionState | undefined): boolean {
  return !!session && (
    _isBusyStatus(session.status)
    || session.pendingPermissions.length > 0
    || !!session.pendingQuestion
    || !!session.pendingPlanApproval
    || !!session.awaitingAssistantReply
  )
}
