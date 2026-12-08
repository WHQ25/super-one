import type { RelayClient } from '@superone/relay-client'
import type { HarnessId } from '@superone/shared/agent-types'
import { isUnservedMethod } from '@superone/shared/environment/transcript-window'
import { fuzzyMatch } from '@superone/shared/fuzzy-match'
import { findAllHighlightIndices, scoreTextMatch, stripMarkdownForSearch, tokenizeSearchQuery } from '@superone/shared/search-match'
import {
  computeNameMatchIndices,
  isBucketSearchable,
  splitFilePath,
  type GlobalSearchFileItem,
  type GlobalSearchSessionContentItem,
  type GlobalSearchSessionTitleItem,
  type SessionSearchTarget,
} from '../global-search-state'
import { environmentProjectKey, type MobileEnvironmentBucket, type MobileEnvironmentProject } from '../multi-device-state'
import type { SessionListRow } from '../session-list-state'
import { searchSessions } from './workspace-data'

interface RawArchiveResult {
  isError?: boolean
  content?: Array<{ type?: string; text?: string }>
}

interface RawFileSearchEntry {
  path?: unknown
  isDirectory?: unknown
  score?: unknown
  matchIndices?: unknown
  line?: unknown
  preview?: unknown
}

function pathBasename(input: string): string {
  const cleaned = input.replace(/\/+$/, '')
  const idx = cleaned.lastIndexOf('/')
  return idx === -1 ? cleaned : cleaned.slice(idx + 1)
}

function parseScalarValue(raw: string): unknown {
  const trimmed = raw.trim()
  if (trimmed === 'null') return null
  if (trimmed === 'true') return true
  if (trimmed === 'false') return false
  if (trimmed === '[]') return []
  if (trimmed.length >= 2 && trimmed[0] === '"' && trimmed[trimmed.length - 1] === '"') {
    try { return JSON.parse(trimmed) } catch { return trimmed.slice(1, -1) }
  }
  return trimmed
}

function splitCsvRow(line: string): string[] {
  const cells: string[] = []
  let current = ''
  let inQuotes = false
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!
    if (inQuotes) {
      if (ch === '\\' && i + 1 < line.length) {
        current += ch + line[i + 1]!
        i += 1
      } else if (ch === '"') {
        current += ch
        inQuotes = false
      } else {
        current += ch
      }
      continue
    }
    if (ch === '"') { inQuotes = true; current += ch; continue }
    if (ch === ',') { cells.push(current); current = ''; continue }
    current += ch
  }
  cells.push(current)
  return cells
}

export function decodeArchiveHitsPayload(text: string): Array<Record<string, unknown>> {
  const trimmed = text.trim()
  if (!trimmed) return []
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed) as { hits?: unknown } | unknown[]
      if (Array.isArray(parsed)) return parsed.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
      if (parsed && typeof parsed === 'object' && Array.isArray(parsed.hits)) {
        return parsed.hits.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
      }
    } catch {
      return []
    }
  }

  const lines = trimmed.split(/\r?\n/)
  const hitsHeaderIndex = lines.findIndex((line) => /^hits\[\d+\](?:\{[^}]+\})?:$/.test(line.trim()))
  if (hitsHeaderIndex === -1) return []
  const header = lines[hitsHeaderIndex]!.trim()
  const tabularMatch = /^hits\[\d+\]\{([^}]+)\}:$/.exec(header)

  if (tabularMatch) {
    const cols = tabularMatch[1]!.split(',').map((c) => c.trim())
    const rows: Array<Record<string, unknown>> = []
    for (let i = hitsHeaderIndex + 1; i < lines.length; i += 1) {
      const line = lines[i]!
      if (!line.startsWith(' ') && line.trim()) break
      const content = line.trim()
      if (!content) continue
      const cells = splitCsvRow(content)
      const record: Record<string, unknown> = {}
      cols.forEach((col, idx) => { record[col] = parseScalarValue(cells[idx] ?? '') })
      rows.push(record)
    }
    return rows
  }

  const rows: Array<Record<string, unknown>> = []
  let current: Record<string, unknown> | null = null
  for (let i = hitsHeaderIndex + 1; i < lines.length; i += 1) {
    const line = lines[i]!
    if (!line.startsWith(' ') && line.trim()) break
    const trimmedLine = line.trim()
    if (!trimmedLine) continue
    if (trimmedLine.startsWith('- ')) {
      if (current) rows.push(current)
      current = {}
      const pair = trimmedLine.slice(2)
      const sep = pair.indexOf(':')
      if (sep !== -1) current[pair.slice(0, sep).trim()] = parseScalarValue(pair.slice(sep + 1))
      continue
    }
    if (!current) continue
    const sep = trimmedLine.indexOf(':')
    if (sep === -1) continue
    const rawKey = trimmedLine.slice(0, sep).trim()
    const key = rawKey.replace(/\[\d+\]$/, '')
    current[key] = parseScalarValue(trimmedLine.slice(sep + 1))
  }
  if (current) rows.push(current)
  return rows
}

export function parseSessionArchiveHits(
  result: RawArchiveResult | null | undefined,
  bucket: MobileEnvironmentBucket,
  allowedHostPaths?: readonly string[],
  limit = 12,
): GlobalSearchSessionContentItem[] {
  if (!result || result.isError) return []
  const text = result.content?.[0]?.text
  if (typeof text !== 'string' || !text.trim()) return []
  const rawHits = decodeArchiveHitsPayload(text)
  if (rawHits.length === 0) return []

  const projectsById = new Map<string, MobileEnvironmentProject>()
  for (const proj of bucket.projects) {
    if (proj.project.projectId) projectsById.set(proj.project.projectId, proj)
  }
  const allowedSet = allowedHostPaths && allowedHostPaths.length > 0 ? new Set(allowedHostPaths) : null
  const hits: GlobalSearchSessionContentItem[] = []

  for (const raw of rawHits) {
    const sessionId = typeof raw.sessionId === 'string' ? raw.sessionId : ''
    const snippet = typeof raw.snippet === 'string' ? raw.snippet.trim() : ''
    if (!sessionId || !snippet) continue

    const projectId = typeof raw.projectId === 'string' ? raw.projectId : ''
    const project = projectId ? projectsById.get(projectId) : undefined
    if (allowedSet && (!project || !allowedSet.has(project.project.path))) continue

    const hostPath = project?.project.path ?? ''
    const folderPath = project?.key ?? (hostPath ? environmentProjectKey(bucket.connectionId, hostPath, bucket.isLocalHost) : '')
    const folderName = project?.project.name || (hostPath ? pathBasename(hostPath) : bucket.label)
    const title = typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim() : 'Untitled'
    const messageId = typeof raw.messageId === 'string' && raw.messageId ? raw.messageId : `${sessionId}-${hits.length}`
    const role: 'user' | 'assistant' = raw.role === 'user' ? 'user' : 'assistant'
    const provider = (typeof raw.harness === 'string' && raw.harness ? raw.harness : 'claude') as HarnessId
    const acpAgentId = typeof raw.acpAgentId === 'string' && raw.acpAgentId.trim() ? raw.acpAgentId.trim() : null
    const createdAt = typeof raw.createdAt === 'string' && raw.createdAt ? raw.createdAt : ''

    const row: SessionListRow = {
      sessionId,
      title,
      provider,
      ...(acpAgentId ? { acpAgentId } : {}),
      ...(createdAt ? { lastActiveAt: createdAt } : {}),
      ...(folderPath ? { projectPath: folderPath } : {}),
      ...(folderName ? { projectName: folderName } : {}),
    }

    hits.push({
      kind: 'session-content',
      key: `session-content:${bucket.environmentId}:${sessionId}:${messageId}`,
      sessionId,
      title,
      folderPath,
      folderName,
      environmentId: bucket.environmentId,
      connectionId: bucket.connectionId,
      environmentLabel: bucket.label,
      environmentKind: bucket.kind,
      environmentActivePath: bucket.activePath,
      provider,
      acpAgentId,
      messageId,
      role,
      snippet,
      createdAt,
      row,
    })
    if (hits.length >= limit) break
  }

  return hits
}

export async function searchSessionTitlesAcrossEnvs(
  client: RelayClient,
  targets: readonly SessionSearchTarget[],
  query: string,
  limitPerEnv = 12,
  maxResults = 12,
): Promise<{ items: GlobalSearchSessionTitleItem[]; allFailedError?: string }> {
  const liveTargets = targets.filter((target) => isBucketSearchable(target.bucket))
  if (!query.trim() || liveTargets.length === 0) return { items: [] }

  const settled = await Promise.allSettled(
    liveTargets.map(async ({ bucket, hostPaths }) => {
      const rows = await searchSessions(client, query, limitPerEnv, hostPaths, bucket.environmentId, { matchTags: true })
      return rows.map<GlobalSearchSessionTitleItem>((row) => {
        const rawPath = row.projectPath ?? ''
        const folderPath = rawPath ? environmentProjectKey(bucket.connectionId, rawPath, bucket.isLocalHost) : ''
        const folderName = row.projectName || (rawPath ? pathBasename(rawPath) : bucket.label)
        const normalizedRow: SessionListRow = {
          ...row,
          ...(folderPath ? { projectPath: folderPath } : {}),
          ...(folderName ? { projectName: folderName } : {}),
        }
        return {
          kind: 'session-title',
          key: `session-title:${bucket.environmentId}:${folderPath}:${row.sessionId}`,
          sessionId: row.sessionId,
          title: row.title || 'Untitled',
          folderPath,
          folderName,
          environmentId: bucket.environmentId,
          connectionId: bucket.connectionId,
          environmentLabel: bucket.label,
          environmentKind: bucket.kind,
          environmentActivePath: bucket.activePath,
          provider: row.provider,
          acpAgentId: row.acpAgentId,
          lastActiveAt: row.lastActiveAt,
          isPinned: row.isPinned,
          isSettled: row.isSettled,
          row: normalizedRow,
        }
      })
    }),
  )

  const items: GlobalSearchSessionTitleItem[] = []
  let firstError: string | undefined
  let succeeded = 0
  for (const outcome of settled) {
    if (outcome.status === 'fulfilled') {
      succeeded += 1
      items.push(...outcome.value)
    } else if (!firstError) {
      firstError = outcome.reason instanceof Error ? outcome.reason.message : 'Search failed'
    }
  }

  if (succeeded === 0 && firstError) return { items: [], allFailedError: firstError }
  return { items: items.slice(0, maxResults) }
}

export async function searchSessionContentAcrossEnvs(
  client: RelayClient,
  targets: readonly SessionSearchTarget[],
  query: string,
  limitPerEnv = 12,
  maxResults = 10,
): Promise<GlobalSearchSessionContentItem[]> {
  const trimmed = query.trim()
  const capableTargets = targets.filter(
    (target) => isBucketSearchable(target.bucket) && Boolean(target.bucket.capabilities?.['session.archive']),
  )
  if (!trimmed || capableTargets.length === 0) return []

  const settled = await Promise.allSettled(
    capableTargets.map(async ({ bucket, hostPaths }) => {
      const singleProject = hostPaths && hostPaths.length === 1
        ? bucket.projects.find((p) => p.project.path === hostPaths[0])
        : undefined
      const args: Record<string, unknown> = singleProject?.project.projectId
        ? { query: trimmed, projectId: singleProject.project.projectId, limit: limitPerEnv }
        : { query: trimmed, allProjects: true, limit: limitPerEnv }
      try {
        const result = await client.rpc<RawArchiveResult>(
          'session.archive',
          { tool: 'session_search', args },
          { environmentId: bucket.environmentId },
        )
        return parseSessionArchiveHits(result, bucket, hostPaths, limitPerEnv)
      } catch {
        return []
      }
    }),
  )

  const terms = tokenizeSearchQuery(trimmed)
  const merged = settled
    .flatMap((outcome) => (outcome.status === 'fulfilled' ? outcome.value : []))
    .map((item) => ({
      ...item,
      score: item.score ?? scoreTextMatch(stripMarkdownForSearch(item.snippet), terms, trimmed)?.score ?? 0,
    }))
    .sort((a, b) => (b.score ?? 0) - (a.score ?? 0) || b.createdAt.localeCompare(a.createdAt))

  return merged.slice(0, maxResults)
}

function normalizeRawFileEntries(response: unknown): RawFileSearchEntry[] {
  const list = Array.isArray(response)
    ? response
    : response && typeof response === 'object'
      ? Array.isArray((response as { results?: unknown }).results)
        ? (response as { results: unknown[] }).results
        : Array.isArray((response as { files?: unknown }).files)
          ? (response as { files: unknown[] }).files
          : null
      : null
  if (!list) return []
  return list.filter((item): item is RawFileSearchEntry => Boolean(item) && typeof item === 'object')
}

const REMOTE_FILE_LIST_LIMIT = 2000

async function fetchProjectFileEntries(
  client: RelayClient,
  proj: MobileEnvironmentProject,
  projectId: string,
  query: string,
  limitPerProject: number,
): Promise<{ entries: RawFileSearchEntry[]; filterLocally: boolean }> {
  const rpcOptions = { environmentId: proj.environmentId }
  if (proj.isLocalHost) {
    try {
      const response = await client.rpc('files.search', { projectId, query, limit: limitPerProject }, rpcOptions)
      return { entries: normalizeRawFileEntries(response), filterLocally: false }
    } catch (err) {
      if (!isUnservedMethod(err)) return { entries: [], filterLocally: false }
    }
  }
  try {
    const response = await client.rpc('workspace.listFiles', { projectId, maxFiles: REMOTE_FILE_LIST_LIMIT }, rpcOptions)
    return { entries: normalizeRawFileEntries(response), filterLocally: true }
  } catch (err) {
    if (!isUnservedMethod(err)) return { entries: [], filterLocally: false }
  }
  try {
    const response = await client.rpc('workspace.search', { projectId, query }, rpcOptions)
    return { entries: normalizeRawFileEntries(response), filterLocally: false }
  } catch {
    return { entries: [], filterLocally: false }
  }
}

async function resolveProjectIdForSearch(client: RelayClient, proj: MobileEnvironmentProject): Promise<string | null> {
  if (proj.project.projectId) return proj.project.projectId
  if (typeof client.resolveProject !== 'function') return null
  try {
    const resolved = await client.resolveProject(proj.key)
    return resolved?.projectId || null
  } catch {
    return null
  }
}

export async function searchFilesAcrossProjects(
  client: RelayClient,
  buckets: readonly MobileEnvironmentBucket[],
  projects: readonly MobileEnvironmentProject[],
  query: string,
  limitPerProject = 15,
  maxResults = 12,
): Promise<GlobalSearchFileItem[]> {
  const trimmed = query.trim()
  if (!trimmed || projects.length === 0) return []
  const bucketsById = new Map(buckets.map((bucket) => [bucket.environmentId, bucket]))
  const terms = tokenizeSearchQuery(trimmed)

  const settled = await Promise.allSettled(
    projects.map(async (proj) => {
      const bucket = bucketsById.get(proj.environmentId)
      if (bucket && !isBucketSearchable(bucket)) return []
      const projectId = await resolveProjectIdForSearch(client, proj)
      if (!projectId) return []

      const { entries, filterLocally } = await fetchProjectFileEntries(client, proj, projectId, trimmed, limitPerProject)
      const deduped = new Map<string, GlobalSearchFileItem>()
      const envLabel = bucket?.label ?? proj.environmentId

      for (const entry of entries) {
        const relPath = typeof entry.path === 'string' ? entry.path.trim() : ''
        if (!relPath || deduped.has(relPath)) continue
        const isDirectory = Boolean(entry.isDirectory)
        const { name, parentDir } = splitFilePath(relPath)

        let nameIndices: number[]
        let score: number
        if (filterLocally) {
          const nameMatch = fuzzyMatch(trimmed, name)
          const pathMatch = nameMatch.match ? null : fuzzyMatch(trimmed, relPath)
          if (!nameMatch.match && !pathMatch?.match) continue
          nameIndices = nameMatch.match ? nameMatch.indices : computeNameMatchIndices(relPath, pathMatch!.indices)
          score = nameMatch.match ? nameMatch.score + 200 : pathMatch!.score + 100
        } else {
          const explicitFullIndices = Array.isArray(entry.matchIndices)
            ? entry.matchIndices.filter((n): n is number => typeof n === 'number')
            : null
          const fuzzy = explicitFullIndices ? null : fuzzyMatch(trimmed, relPath)
          nameIndices = explicitFullIndices
            ? computeNameMatchIndices(relPath, explicitFullIndices)
            : fuzzy?.match
              ? computeNameMatchIndices(relPath, fuzzy.indices)
              : findAllHighlightIndices(name, terms, trimmed)
          score = typeof entry.score === 'number'
            ? entry.score
            : fuzzy?.match
              ? fuzzy.score + 100
              : 10
        }

        deduped.set(relPath, {
          kind: 'file',
          key: `file:${proj.key}:${relPath}:${isDirectory ? 'd' : 'f'}`,
          path: relPath,
          name,
          parentDir,
          isDirectory,
          matchIndices: nameIndices,
          projectKey: proj.key,
          projectPath: proj.project.path,
          projectName: proj.project.name,
          projectId,
          environmentId: proj.environmentId,
          connectionId: proj.connectionId,
          environmentLabel: envLabel,
          ...(bucket ? { environmentKind: bucket.kind, environmentActivePath: bucket.activePath } : {}),
          ...(typeof entry.line === 'number' ? { line: entry.line } : {}),
          ...(typeof entry.preview === 'string' && entry.preview ? { preview: entry.preview } : {}),
          score,
        })
        if (!filterLocally && deduped.size >= limitPerProject) break
      }

      const items = [...deduped.values()]
      return filterLocally
        ? items.sort((a, b) => (b.score ?? 0) - (a.score ?? 0)).slice(0, limitPerProject)
        : items
    }),
  )

  return settled
    .flatMap((outcome) => (outcome.status === 'fulfilled' ? outcome.value : []))
    .sort((a, b) => (b.score ?? 0) - (a.score ?? 0))
    .slice(0, maxResults)
}
