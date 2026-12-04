import { basename } from 'path'
import { decode as toonDecode } from '@toon-format/toon'
import type { HarnessId, SessionContentSearchHit } from '@superone/shared/agent-types'
import { resolveLegacyHarnessId } from '@superone/shared/acp-brand'
import { remoteProjectKey } from '@superone/shared/remote-resource-key'
import type { ArchiveToolResult } from '@superone/shared/session-archive'

interface RemoteProjectRef {
  projectId: string
  path: string
  name: string
}

interface RawRemoteArchiveHit {
  sessionId?: unknown
  title?: unknown
  harness?: unknown
  acpAgentId?: unknown
  projectId?: unknown
  messageId?: unknown
  role?: unknown
  createdAt?: unknown
  snippet?: unknown
}

export function parseRemoteSessionContentHits(
  result: ArchiveToolResult | null | undefined,
  connectionId: string,
  projects: readonly RemoteProjectRef[],
  projectPaths?: readonly string[],
  limit = 20,
): SessionContentSearchHit[] {
  if (!result || result.isError) return []
  const text = result.content?.[0]?.text
  if (typeof text !== 'string' || !text.trim()) return []

  let decoded: unknown
  try {
    decoded = toonDecode(text)
  } catch {
    try {
      decoded = JSON.parse(text)
    } catch {
      return []
    }
  }

  if (!decoded || typeof decoded !== 'object') return []
  const rawHits = (decoded as { hits?: unknown }).hits
  if (!Array.isArray(rawHits)) return []

  const projectsById = new Map(projects.map((p) => [p.projectId, p]))
  const allowedPaths = projectPaths && projectPaths.length > 0 ? new Set(projectPaths) : null
  const hits: SessionContentSearchHit[] = []

  for (const item of rawHits as RawRemoteArchiveHit[]) {
    const sessionId = typeof item.sessionId === 'string' ? item.sessionId : ''
    const messageId = typeof item.messageId === 'string' ? item.messageId : ''
    const snippet = typeof item.snippet === 'string' ? item.snippet.trim() : ''
    if (!sessionId || !snippet) continue

    const projectId = typeof item.projectId === 'string' ? item.projectId : ''
    const project = projectId ? projectsById.get(projectId) : undefined
    if (!project) continue
    if (allowedPaths && !allowedPaths.has(project.path)) continue

    const acpAgentId = typeof item.acpAgentId === 'string' && item.acpAgentId.trim()
      ? item.acpAgentId.trim()
      : undefined
    const rawHarness = typeof item.harness === 'string' && item.harness ? item.harness : 'claude'
    const provider = (resolveLegacyHarnessId(rawHarness, { acpAgentId: acpAgentId ?? null }) ?? rawHarness) as HarnessId
    const role: 'user' | 'assistant' = item.role === 'user' ? 'user' : 'assistant'

    hits.push({
      sessionId,
      title: typeof item.title === 'string' && item.title.trim() ? item.title.trim() : 'Untitled',
      folderPath: remoteProjectKey(connectionId, project.path),
      folderName: project.name || basename(project.path),
      provider,
      ...(acpAgentId ? { acpAgentId } : {}),
      messageId: messageId || `${sessionId}-${hits.length}`,
      role,
      snippet,
      createdAt: typeof item.createdAt === 'string' ? item.createdAt : new Date().toISOString(),
    })

    if (hits.length >= limit) break
  }

  return hits
}
