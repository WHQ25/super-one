import { providerSessionIdFromResume } from '@superone/shared/environment'
import type { NodeSessionRecord } from '../session/index'

/**
 * A session as `session.list` returns it. The node's list notices send the
 * same row on `session_list_changed`, so a client patches what a re-read
 * would have returned.
 */
export function nodeSessionListRow(s: NodeSessionRecord, messageCount: number) {
  const providerResume = s.providerResume ?? null
  const providerSessionId = providerSessionIdFromResume(providerResume)
  return {
    sessionId: s.sessionId,
    projectId: s.projectId,
    harnessId: s.harnessId,
    providerId: s.providerId,
    title: s.title,
    status: s.status,
    messageCount,
    cwd: s.cwd,
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,
    isPinned: s.isPinned,
    isHidden: s.isHidden,
    ...(s.isSettled ? { isSettled: true } : {}),
    ...(s.unread ? { unread: true } : {}),
    isAutomation: s.isAutomation === true,
    automationId: s.automationId ?? null,
    providerResume,
    ...(providerSessionId ? { providerSessionId } : {}),
    ...(s.parentSessionId ? { parentSessionId: s.parentSessionId } : {}),
    ...(s.continuedFrom ? { continuedFrom: s.continuedFrom } : {}),
    ...(typeof s.childCount === 'number' && s.childCount > 0 ? { childCount: s.childCount } : {}),
    ...(typeof s.acpAgentId === 'string' && s.acpAgentId ? { acpAgentId: s.acpAgentId } : {}),
    tags: Array.isArray(s.tags) ? s.tags : [],
  }
}
