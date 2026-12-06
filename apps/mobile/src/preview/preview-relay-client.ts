import type { RelayClient } from '@superone/relay-client'
import type { ProjectSnapshot } from '@superone/shared/environment/events'
import type { SessionListRow } from '../session-list-state'

/**
 * Answers native session-list RPCs from fixtures so the drawer, the pinned
 * section and the search screen all render offline. Everything else rejects —
 * the preview must never look like it reached a desktop. `mesh` lets remote
 * hosts answer too, each with its own copy of the rows.
 */
export function previewRelayClient(
  sessions: SessionListRow[],
  mesh?: { localEnvironmentId: string; remoteProjects: Readonly<Record<string, ProjectSnapshot[]>> },
): RelayClient {
  const remoteProjects = mesh?.remoteProjects ?? {}
  const active = sessions.filter((row) => !row.isSettled)
  const settled = sessions.filter((row) => row.isSettled)
  const onHost = (rows: SessionListRow[], environmentId: string) => rows.map((row) => ({ ...row, sessionId: `${environmentId}:${row.sessionId}` }))
  const rpc = async (method: string, payload: { query?: string; limit?: number } = {}, options: { environmentId?: string } = {}) => {
    const host = options.environmentId
    if (host && remoteProjects[host]) {
      if (method === 'project.list') return remoteProjects[host]
      if (method === 'session.list') return onHost(active.slice(0, 3), host)
      if (method === 'session.listSettled') return { sessions: onHost(settled, host), total: settled.length }
    }
    if (method === 'sessionList.page') {
      // A relay round trip takes a beat; answering synchronously would make
      // the project row's loading state impossible to review.
      await new Promise((resolve) => setTimeout(resolve, 1500))
      return { sessions: active, totalCount: active.length }
    }
    if (method === 'sessionList.pinned') {
      return { sessions: sessions.filter((row) => row.isPinned) }
    }
    if (method === 'sessionList.settled') {
      return { sessions: settled, totalCount: settled.length }
    }
    if (method === 'sessionList.search') {
      const needle = (payload.query ?? '').trim().toLowerCase()
      return { sessions: sessions.filter((row) => row.title.toLowerCase().includes(needle)) }
    }
    throw new Error(`preview client cannot answer ${method}`)
  }
  const environmentId = mesh?.localEnvironmentId ?? 'preview'
  return { rpc, environmentId, resolveProject: async () => ({ environmentId, projectId: 'project' }) } as unknown as RelayClient
}
