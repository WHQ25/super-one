import type { RelayClient } from '@superone/relay-client'
import type { HarnessId, Locale } from '@superone/shared/agent-types'
import type { EnvironmentListItem } from '@superone/shared/environment/client-view'
import type { ProjectSnapshot } from '@superone/shared/environment/events'
import { isUnservedMethod } from '@superone/shared/environment/transcript-window'
import { parseRemoteProjectKey } from '@superone/shared/remote-resource-key'
import type { SessionTitleSearchOptions } from '@superone/shared/session-title-search'
import { projectRpc } from '../project-rpc'
import type { SessionListRow } from '../session-list-state'

export type SessionPage = { sessions: SessionListRow[]; totalCount: number }

export type EnvironmentListResult = {
  environmentId: string | null
  environments: EnvironmentListItem[]
}

export interface MeshRosterReply {
  inMesh?: boolean
  meshId?: string
  meshName?: string
  name?: string
  ownerFingerprint?: string
  members?: ReadonlyArray<{
    key?: string
    name?: string
    owner?: boolean
  }>
}

export const SESSION_PAGE_SIZE = 30

export const SETTLED_PAGE_SIZE = 20

const DEFAULT_ENVIRONMENT_TIMEOUT_MS = 12_000

function isRemoteTarget(client: RelayClient, environmentId?: string): environmentId is string {
  return Boolean(environmentId && client.environmentId && environmentId !== client.environmentId)
}

function isoTimestamp(value: unknown): string | undefined {
  if (typeof value === 'string' && value) return value
  if (typeof value === 'number' && Number.isFinite(value)) return new Date(value).toISOString()
  return undefined
}

function normalizeUniversalSessionRow(raw: Record<string, unknown>): SessionListRow {
  const provider = (typeof raw.provider === 'string' && raw.provider
    ? raw.provider
    : typeof raw.harnessId === 'string' && raw.harnessId
      ? raw.harnessId
      : undefined) as HarnessId | undefined
  const lastActiveAt = isoTimestamp(raw.lastActiveAt ?? raw.updatedAt ?? raw.createdAt)
  return {
    sessionId: String(raw.sessionId ?? ''),
    title: typeof raw.title === 'string' ? raw.title : '',
    ...(lastActiveAt ? { lastActiveAt } : {}),
    ...(provider ? { provider } : {}),
    ...(raw.acpAgentId !== undefined ? { acpAgentId: (raw.acpAgentId as string | null) } : {}),
    ...(typeof raw.messageCount === 'number' ? { messageCount: raw.messageCount } : {}),
    ...(typeof raw.gitBranch === 'string' ? { gitBranch: raw.gitBranch } : {}),
    ...(raw.selectedModel !== undefined ? { selectedModel: (raw.selectedModel as string | null) } : {}),
    ...(typeof raw.isUnseen === 'boolean'
      ? { isUnseen: raw.isUnseen }
      : typeof raw.unread === 'boolean'
        ? { isUnseen: raw.unread }
        : {}),
    ...(typeof raw.pendingCount === 'number' ? { pendingCount: raw.pendingCount } : {}),
    ...(typeof raw.status === 'string' ? { status: raw.status } : {}),
    ...(Array.isArray(raw.tags) ? { tags: raw.tags.filter((tag): tag is string => typeof tag === 'string') } : {}),
    ...(raw.parentSessionId !== undefined ? { parentSessionId: (raw.parentSessionId as string | null) } : {}),
    ...(typeof raw.isPinned === 'boolean' ? { isPinned: raw.isPinned } : {}),
    ...(typeof raw.isHidden === 'boolean' ? { isHidden: raw.isHidden } : {}),
    ...(typeof raw.isSettled === 'boolean' ? { isSettled: raw.isSettled } : {}),
    ...(typeof raw.isAutomation === 'boolean' ? { isAutomation: raw.isAutomation } : {}),
    ...(raw.scheduledSendAt !== undefined ? { scheduledSendAt: (raw.scheduledSendAt as number | null) } : {}),
    ...(typeof raw.projectPath === 'string' && raw.projectPath ? { projectPath: raw.projectPath } : {}),
    ...(typeof raw.projectName === 'string' && raw.projectName ? { projectName: raw.projectName } : {}),
  }
}

function normalizeUniversalRows(rows: unknown): SessionListRow[] {
  if (!Array.isArray(rows)) return []
  return rows
    .filter((row): row is Record<string, unknown> => Boolean(row) && typeof row === 'object')
    .map(normalizeUniversalSessionRow)
    .filter((row) => row.sessionId.length > 0)
}

async function resolveProjectIdForHost(
  client: RelayClient,
  projectPath: string,
  environmentId: string,
): Promise<string> {
  const remote = parseRemoteProjectKey(projectPath)
  const hostPath = remote?.path ?? projectPath
  const list = await readEnvironmentProjects(client, environmentId)
  const match = list.find((item) => item.path === hostPath)
  if (!match) throw Object.assign(new Error('Project is no longer registered'), { code: 'not_found' })
  return match.projectId
}

export function resolveMeshNameFromRoster(
  roster: MeshRosterReply | null | undefined,
  locale: Locale = 'en',
): string | null {
  if (!roster || typeof roster !== 'object' || roster.inMesh === false) return null
  if (typeof roster.meshName === 'string' && roster.meshName.trim()) return roster.meshName.trim()
  if (typeof roster.name === 'string' && roster.name.trim()) return roster.name.trim()
  if (Array.isArray(roster.members)) {
    const ownerFp = typeof roster.ownerFingerprint === 'string' ? roster.ownerFingerprint.toLowerCase() : null
    const owner = roster.members.find((member) => member?.owner === true)
      ?? (ownerFp ? roster.members.find((member) => typeof member?.key === 'string' && member.key.toLowerCase() === ownerFp) : undefined)
    const ownerName = typeof owner?.name === 'string' ? owner.name.trim() : ''
    if (ownerName) return locale === 'zh' ? `${ownerName} 的 Mesh` : `${ownerName}'s mesh`
  }
  return null
}

export async function readMeshRoster(
  client: RelayClient,
  timeoutMs = DEFAULT_ENVIRONMENT_TIMEOUT_MS,
): Promise<MeshRosterReply | null> {
  try {
    const result = await client.rpc<MeshRosterReply>('mesh.roster', {}, { timeoutMs })
    return result && typeof result === 'object' ? result : null
  } catch {
    return null
  }
}

export async function readMeshName(
  client: RelayClient,
  timeoutMs = DEFAULT_ENVIRONMENT_TIMEOUT_MS,
  locale: Locale = 'en',
): Promise<string | null> {
  return resolveMeshNameFromRoster(await readMeshRoster(client, timeoutMs), locale)
}

export async function readEnvironmentList(
  client: RelayClient,
  timeoutMs = DEFAULT_ENVIRONMENT_TIMEOUT_MS,
): Promise<EnvironmentListResult> {
  const result = await client.rpc<{
    environmentId?: string
    environments?: EnvironmentListItem[]
    error?: string
  }>('environment.list', {}, { timeoutMs })
  if (result?.error) throw new Error(result.error)
  return {
    environmentId: result?.environmentId ?? client.environmentId ?? null,
    environments: Array.isArray(result?.environments) ? result.environments : [],
  }
}

export async function readEnvironmentProjects(
  client: RelayClient,
  environmentId?: string,
  timeoutMs = DEFAULT_ENVIRONMENT_TIMEOUT_MS,
): Promise<ProjectSnapshot[]> {
  const result = await client.rpc<ProjectSnapshot[]>(
    'project.list',
    {},
    { timeoutMs, ...(environmentId ? { environmentId } : {}) },
  )
  return Array.isArray(result) ? result : []
}

export async function readProjectSessions(
  client: RelayClient,
  projectPath: string,
  {
    limit = SESSION_PAGE_SIZE,
    offset = 0,
    environmentId,
  }: { limit?: number; offset?: number; environmentId?: string } = {},
): Promise<SessionPage> {
  if (isRemoteTarget(client, environmentId)) {
    const projectId = await resolveProjectIdForHost(client, projectPath, environmentId)
    // A node's `session.list` has no total. One row past the page says whether
    // more follow; guessing from a full page instead made every refresh (which
    // asks for exactly the rows already loaded) report one more row, and the
    // list then paged for it and drew its loading row again each time.
    const rows = normalizeUniversalRows(await client.rpc<unknown[]>(
      'session.list',
      { projectId, limit: limit + 1, offset },
      { environmentId },
    ))
    const sessions = rows.slice(0, limit)
    return {
      sessions,
      totalCount: offset + sessions.length + (rows.length > limit ? 1 : 0),
    }
  }
  const result = await projectRpc(client, projectPath, 'sessionList.page', { limit, offset }) as {
    sessions?: SessionListRow[]
    totalCount?: number
    error?: string
  }
  if (result.error) throw new Error(result.error)
  const sessions = result.sessions ?? []
  return {
    sessions,
    totalCount: result.totalCount ?? offset + sessions.length + (sessions.length === limit ? 1 : 0),
  }
}

export async function readSettledSessions(
  client: RelayClient,
  projectPath: string,
  {
    limit = SETTLED_PAGE_SIZE,
    offset = 0,
    environmentId,
  }: { limit?: number; offset?: number; environmentId?: string } = {},
): Promise<SessionPage> {
  try {
    if (isRemoteTarget(client, environmentId)) {
      const hostPath = parseRemoteProjectKey(projectPath)?.path ?? projectPath
      const result = await client.rpc<{ sessions?: unknown[]; total?: number; totalCount?: number; error?: string }>(
        'session.listSettled',
        { projectPath: hostPath, limit, offset },
        { environmentId },
      )
      if (result.error) throw new Error(result.error)
      const sessions = normalizeUniversalRows(result.sessions)
      return {
        sessions,
        totalCount: result.total ?? result.totalCount ?? offset + sessions.length,
      }
    }
    const result = await projectRpc(client, projectPath, 'sessionList.settled', { limit, offset }) as {
      sessions?: SessionListRow[]
      totalCount?: number
      error?: string
    }
    if (result.error) throw new Error(result.error)
    const sessions = result.sessions ?? []
    return { sessions, totalCount: result.totalCount ?? offset + sessions.length }
  } catch (error) {
    if (isUnservedMethod(error)) return { sessions: [], totalCount: 0 }
    throw error
  }
}

export async function readPinnedSessions(
  client: RelayClient,
  environmentId?: string,
): Promise<SessionListRow[]> {
  if (isRemoteTarget(client, environmentId)) {
    try {
      const rows = await client.rpc<unknown[]>('session.listPinned', {}, { environmentId })
      return normalizeUniversalRows(rows)
    } catch (error) {
      if (isUnservedMethod(error)) return []
      throw error
    }
  }
  return crossProjectSessions(client, 'sessionList.pinned', {}, environmentId)
}

export async function searchSessions(
  client: RelayClient,
  query: string,
  limit = 50,
  projectPaths?: readonly string[],
  environmentId?: string,
  options: SessionTitleSearchOptions = {},
): Promise<SessionListRow[]> {
  const payload = {
    query,
    limit,
    ...(projectPaths && projectPaths.length > 0 ? { projectPaths } : {}),
    ...(options.matchTags ? { matchTags: true } : {}),
  }
  if (isRemoteTarget(client, environmentId)) {
    try {
      const rows = await client.rpc<unknown[]>('session.searchTitle', payload, { environmentId })
      return normalizeUniversalRows(rows)
    } catch (error) {
      if (isUnservedMethod(error)) return []
      throw error
    }
  }
  return crossProjectSessions(client, 'sessionList.search', payload, environmentId)
}

export async function findSession(
  client: RelayClient,
  sessionId: string,
  environmentId?: string,
): Promise<SessionListRow | null> {
  if (isRemoteTarget(client, environmentId)) {
    try {
      const row = await client.rpc<Record<string, unknown> | null>(
        'session.get',
        { sessionId },
        { environmentId },
      )
      return row && typeof row === 'object' ? normalizeUniversalSessionRow(row) : null
    } catch (error) {
      if (isUnservedMethod(error)) return null
      throw error
    }
  }
  const result = await client.rpc('sessionList.find', { sessionId }, environmentId ? { environmentId } : {}) as {
    session?: SessionListRow | null
    error?: string
  }
  if (result.error) throw new Error(result.error)
  return result.session ?? null
}

async function crossProjectSessions(
  client: RelayClient,
  method: string,
  payload: Record<string, unknown> = {},
  environmentId?: string,
): Promise<SessionListRow[]> {
  const result = await client.rpc(method, payload, environmentId ? { environmentId } : {}) as {
    sessions?: SessionListRow[]
    error?: string
  }
  if (result.error) throw new Error(result.error)
  return result.sessions ?? []
}
