/**
 * A collaboration child launched here by a session on another machine. Its
 * mailbox belongs to that parent, so its `session_collab_send/retrieve` run on
 * the parent's machine as Host Actions, and it may not launch children itself.
 */

import type { HostActionToolReply } from '@superone/shared/environment'
import { getDb } from '../db/database'
import { parseRemoteController } from '../db/db-remote-controlled-sessions'

export function hasExternalParent(sessionId: string): boolean {
  const row = getDb().prepare('SELECT remote_controller_json FROM sessions WHERE id = ?')
    .get(sessionId) as { remote_controller_json: string | null } | undefined
  return !!parseRemoteController(row?.remote_controller_json)?.externalParent
}

/** The parent machine's reply to a mailbox tool call of `sessionId`; null when its parent is local. */
export async function forwardToExternalParent(
  sessionId: string,
  toolName: 'session_collab_send' | 'session_collab_retrieve',
  args: unknown,
  signal?: AbortSignal,
): Promise<HostActionToolReply | null> {
  if (!hasExternalParent(sessionId)) return null
  const { hostActionReply } = await import('../mcp/mesh-target-route')
  return hostActionReply({ sessionId, toolName, args, signal })
}
