/**
 * Continuing a spawn child, a linked peer or a parent that runs on another
 * machine (docs/features/session-continuation.md). Its node creates the
 * successor and moves the session's parent, links and mailbox host to it; this
 * desktop holds the grants, so it moves the channels and points a child watch
 * at the successor's events.
 */

import {
  assertContinuable,
  CollaborationError,
  collaborationSystemPrompt,
  continueCollaboration,
  parseGrantConfig,
  type ContinuedSessionState,
} from '@superone/runtime/collaboration'
import type { SessionAgentLaunchConfig } from '@superone/shared/agent-types'
import { getDb } from '../db/database'
import { createSession as createSessionRecord, hideSession } from '../db/db-sessions'
import { collaborationStore, notifyCollaborationMailboxChanged } from './collaboration-mailbox'
import { notifyCollaborationSessionsChanged } from './collaboration-host'
import { remoteChildState, remoteCollabTarget, remotePort } from './collaboration-remote'
import { startedCollaborationWakeQueue } from './collaboration-wakes'

/** What the node's create needs so the successor runs as the child; nothing for a linked peer. */
export type RemoteChildLaunch = {
  systemPromptAppend: string
  externalParent: { sessionId: string }
} | Record<string, never>

function wakes() {
  const queue = startedCollaborationWakeQueue()
  if (!queue) throw new CollaborationError('Collaboration is still starting; try again', 'failed_precondition')
  return queue
}

/**
 * Continue remote child or linked peer `from` through `create` on its machine
 * (`connectionId`), then move its channels to the created session. Checks
 * before creating.
 */
export async function continueRemoteChild<T extends { sessionId: string }>(
  connectionId: string,
  from: string,
  create: (launch: RemoteChildLaunch) => Promise<T>,
): Promise<T> {
  const store = collaborationStore()
  const target = remoteCollabTarget(from)
  if (!target) throw new CollaborationError(`${from} is not a remote collaboration session`, 'failed_precondition')
  const spawn = store.spawnGrantForChild(from)
  const remote = spawn ? parseGrantConfig(spawn.config_json).remote : undefined
  const grant = spawn && remote ? spawn : null
  const node = await remoteChildState(from)
  if (!node) throw new CollaborationError(`${target.label} cannot be reached; continue the session once it is back`, 'failed_precondition')
  const state: ContinuedSessionState = { busy: node.status === 'streaming' || node.pendingInteraction != null }
  assertContinuable(store, wakes(), from, state)

  // Successor events start after this point; the old child's run stays with it.
  const eventCursor = grant ? await (await remotePort()).eventHead(connectionId) : undefined
  const created = await create(grant
    ? {
        systemPromptAppend: collaborationSystemPrompt(grant.parent_session_id),
        externalParent: { sessionId: grant.parent_session_id },
      }
    : {})
  // The mailbox keys endpoints by local rows: a hidden one, as for the child it continues.
  const row = getDb().prepare(`
    SELECT s.title, p.path AS project_path FROM sessions s JOIN projects p ON p.id = s.project_id WHERE s.id = ?
  `).get(from) as { title: string | null; project_path: string } | undefined
  if (row) {
    createSessionRecord(row.project_path, created.sessionId, row.title ?? undefined)
    hideSession(created.sessionId, true)
  }
  continueCollaboration(store, wakes(), from, created.sessionId, state)
  // A child's watch sees the successor run and lets its mail through; nothing
  // here watches a parent or a linked peer on another machine, so its mail does not wait.
  if (!grant) wakes().resume(created.sessionId)
  // Read the grant again: the parent may have detached the child while this awaited.
  const current = grant ? store.grantById(grant.grant_id) : null
  if (remote && current?.child_session_id === created.sessionId) {
    const { run: _run, ...rest } = remote
    store.updateConfig(current.grant_id, { ...parseGrantConfig<SessionAgentLaunchConfig>(current.config_json), remote: { ...rest, eventCursor } })
  }
  notifyCollaborationSessionsChanged()
  notifyCollaborationMailboxChanged(from)
  notifyCollaborationMailboxChanged(created.sessionId)
  return created
}
