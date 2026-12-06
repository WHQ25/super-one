import type { HarnessId } from '@superone/shared/agent-types'
import { findAllHighlightIndices, scoreTextMatch, tokenizeSearchQuery } from '@superone/shared/search-match'
import {
  canLoadBucketProjects,
  isBucketUnreachable,
  parseEnvironmentProjectKey,
  type MobileEnvironmentBucket,
  type MobileEnvironmentProject,
} from './multi-device-state'
import type { SessionListRow } from './session-list-state'

export const MAX_MULTI_PROJECT_FILE_SEARCH = 6
export const GLOBAL_SEARCH_LRU_CAPACITY = 64

export type GlobalSearchScope = 'all' | 'sessions' | 'files' | 'settings' | 'bots'
export type EnvironmentFilterValue = 'all' | string[]
export type ProjectFilterValue = 'default' | 'current' | 'all' | string[]
export type SearchFlagKind = 'env' | 'project'
export type FilterSheetTab = 'selected' | 'environments' | 'projects'
export type GlobalSearchSettingId = 'appearance' | 'language' | 'devices-mesh' | 'pairing' | 'voice-notifications' | 'about'
export type GlobalSearchSettingIconKey = 'appearance' | 'language' | 'mesh' | 'devices' | 'voice' | 'about'

export interface GlobalSearchInitialScope {
  scope?: GlobalSearchScope
  environmentId?: 'all' | string | string[]
  projectPath?: 'default' | 'current' | 'all' | string | string[]
  query?: string
}

export interface GlobalSearchBotInput { id: string; name: string; description?: string; slug?: string }

interface GlobalSearchSessionBase {
  key: string; sessionId: string; title: string; folderPath: string; folderName: string
  environmentId: string; connectionId: string; environmentLabel: string
  provider?: HarnessId; acpAgentId?: string | null; row: SessionListRow
}

export interface GlobalSearchSessionTitleItem extends GlobalSearchSessionBase {
  kind: 'session-title'; lastActiveAt?: string; isPinned?: boolean; isSettled?: boolean
}

export interface GlobalSearchSessionContentItem extends GlobalSearchSessionBase {
  kind: 'session-content'; messageId: string; role: 'user' | 'assistant'; snippet: string; createdAt: string; score?: number
}

export interface GlobalSearchFileItem {
  kind: 'file'; key: string; path: string; name: string; parentDir: string; isDirectory: boolean; matchIndices: number[]
  projectKey: string; projectPath: string; projectName: string; projectId?: string
  environmentId: string; connectionId: string; environmentLabel: string; line?: number; preview?: string; score?: number
}

export interface GlobalSearchBotItem { kind: 'bot'; key: string; botId: string; name: string; description?: string }

export interface GlobalSearchSettingItem {
  kind: 'setting'; key: string; settingId: GlobalSearchSettingId; title: string; parentLabel: string; description: string; iconKey: GlobalSearchSettingIconKey
}

export type GlobalSearchResultItem =
  | GlobalSearchSessionTitleItem
  | GlobalSearchSessionContentItem
  | GlobalSearchFileItem
  | GlobalSearchBotItem
  | GlobalSearchSettingItem

export interface GlobalSearchResultGroup {
  id: 'sessions' | 'session-content' | 'files' | 'bots' | 'settings'
  labelKey: string
  loading?: boolean
  items: GlobalSearchResultItem[]
}

export interface HighlightSegment { text: string; matched: boolean }
export interface ParsedFlagSpan { kind: SearchFlagKind; start: number; end: number; values: string[] }
export interface ParsedGlobalSearchQuery {
  rawQuery: string; textQuery: string; envTokens: string[]; projectTokens: string[]
  hasEnvFlag: boolean; hasProjectFlag: boolean; flags: ParsedFlagSpan[]
}
export interface EffectiveGlobalSearchFilters {
  parsed: ParsedGlobalSearchQuery; textQuery: string; environmentFilter: EnvironmentFilterValue
  projectFilter: ProjectFilterValue; envUnmatched: boolean; projectUnmatched: boolean; filterUnmatched: boolean
}
export interface SessionSearchTarget { bucket: MobileEnvironmentBucket; hostPaths: string[] | undefined }
export interface BoundedLruCache<T> { get: (key: string) => T | undefined; set: (key: string, value: T) => void; clear: () => void; readonly size: number }

const FLAG_KIND: Record<string, SearchFlagKind> = {
  '-e': 'env',
  '--env': 'env',
  '-p': 'project',
  '--project': 'project',
}

const MOBILE_SETTINGS_CATALOG: ReadonlyArray<{
  id: GlobalSearchSettingId
  parentKey: string
  titleKey: string
  descriptionKey: string
  iconKey: GlobalSearchSettingIconKey
  keywords: readonly string[]
}> = [
  { id: 'appearance', parentKey: 'Appearance', titleKey: 'Theme', descriptionKey: 'Choose how SuperOne looks on this device.', iconKey: 'appearance', keywords: ['theme', 'dark', 'light', 'system', 'appearance', '外观', '主题', '深色', '浅色'] },
  { id: 'language', parentKey: 'Language & Region', titleKey: 'Language', descriptionKey: 'Interface language for SuperOne. Takes effect immediately.', iconKey: 'language', keywords: ['language', 'locale', 'english', 'chinese', 'region', '语言', '中文', '英文'] },
  { id: 'devices-mesh', parentKey: 'Devices & Mesh', titleKey: 'Device Mesh', descriptionKey: 'Share sessions and tools across your devices.', iconKey: 'mesh', keywords: ['mesh', 'device', 'devices', 'remote', 'node', 'environment', '设备', '远程', '节点'] },
  { id: 'pairing', parentKey: 'Devices & Mesh', titleKey: 'My Devices', descriptionKey: 'Pair and switch connected desktop or node devices.', iconKey: 'devices', keywords: ['pair', 'pairing', 'qr', 'desktop', 'connect', 'devices', '配对', '扫码', '桌面'] },
  { id: 'voice-notifications', parentKey: 'Voice & Notifications', titleKey: 'Voice & Notifications', descriptionKey: 'Manage voice input and notification alerts.', iconKey: 'voice', keywords: ['voice', 'audio', 'mic', 'dictation', 'notification', 'notifications', 'alert', '语音', '通知'] },
  { id: 'about', parentKey: 'About', titleKey: 'Version & Updates', descriptionKey: 'Check the app version and look for updates.', iconKey: 'about', keywords: ['about', 'version', 'build', 'update', 'updates', '关于', '版本', '更新'] },
]

const isWs = (ch: string) => ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r'

function matchFlagToken(token: string): { kind: SearchFlagKind; inlineOffset: number } | null {
  const eq = token.indexOf('=')
  const kind = FLAG_KIND[eq === -1 ? token : token.slice(0, eq)]
  return kind ? { kind, inlineOffset: eq === -1 ? -1 : eq + 1 } : null
}

function readTokenEnd(input: string, start: number): number {
  let i = start
  let quote: '"' | "'" | null = null
  for (; i < input.length; i += 1) {
    const ch = input[i]!
    if (quote) {
      if (ch === '\\' && i + 1 < input.length) i += 1
      else if (ch === quote) quote = null
    } else if (ch === '"' || ch === "'") {
      quote = ch
    } else if (isWs(ch)) {
      break
    }
  }
  return i
}

function unquoteValue(raw: string): string {
  if (!raw) return ''
  const first = raw[0]
  if (first !== '"' && first !== "'") return raw.trim()
  const end = raw.length >= 2 && raw[raw.length - 1] === first && raw[raw.length - 2] !== '\\' ? raw.length - 1 : raw.length
  return raw.slice(1, end).replace(/\\(["'\\])/g, '$1').trim()
}

function splitCommaValues(input: string, start: number, end: number): string[] {
  const values: string[] = []
  let segStart = start
  let quote: '"' | "'" | null = null
  for (let i = start; i < end; i += 1) {
    const ch = input[i]!
    if (quote) {
      if (ch === '\\' && i + 1 < end) i += 1
      else if (ch === quote) quote = null
    } else if (ch === '"' || ch === "'") {
      quote = ch
    } else if (ch === ',') {
      const cleaned = unquoteValue(input.slice(segStart, i))
      if (cleaned) values.push(cleaned)
      segStart = i + 1
    }
  }
  const last = unquoteValue(input.slice(segStart, end))
  if (last) values.push(last)
  return values
}

export function availableScopes(botsEnabled: boolean): GlobalSearchScope[] {
  return botsEnabled ? ['all', 'sessions', 'files', 'settings', 'bots'] : ['all', 'sessions', 'files', 'settings']
}

export function isBucketSearchable(bucket: Pick<MobileEnvironmentBucket, 'connection' | 'projectsStatus' | 'projectsError'>): boolean {
  return canLoadBucketProjects(bucket) && !isBucketUnreachable(bucket)
}

export function normalizeEnvironmentFilter(input?: 'all' | string | string[]): EnvironmentFilterValue {
  if (!input || input === 'all') return 'all'
  const deduped = [...new Set((Array.isArray(input) ? input : [input]).filter((id) => Boolean(id) && id !== 'all'))]
  return deduped.length === 0 ? 'all' : deduped
}

export function normalizeProjectFilter(input?: 'default' | 'current' | 'all' | string | string[]): ProjectFilterValue {
  if (!input || input === 'default') return 'default'
  if (input === 'current' || input === 'all') return input
  const deduped = [...new Set((Array.isArray(input) ? input : [input]).filter((p) => Boolean(p) && p !== 'default' && p !== 'current' && p !== 'all'))]
  return deduped.length === 0 ? 'default' : deduped
}

export function parseGlobalSearchQuery(rawQuery: string): ParsedGlobalSearchQuery {
  const flags: ParsedFlagSpan[] = []
  const textParts: string[] = []
  const envTokens: string[] = []
  const projectTokens: string[] = []
  const recordFlag = (kind: SearchFlagKind, start: number, end: number, values: string[]) => {
    flags.push({ kind, start, end, values })
    if (kind === 'env') envTokens.push(...values)
    else projectTokens.push(...values)
  }
  let i = 0
  while (i < rawQuery.length) {
    while (i < rawQuery.length && isWs(rawQuery[i]!)) i += 1
    if (i >= rawQuery.length) break
    const start = i
    const end = readTokenEnd(rawQuery, start)
    const matched = matchFlagToken(rawQuery.slice(start, end))
    if (!matched) { textParts.push(rawQuery.slice(start, end)); i = end; continue }
    if (matched.inlineOffset !== -1) {
      const valueStart = start + matched.inlineOffset
      recordFlag(matched.kind, start, end, end > valueStart ? splitCommaValues(rawQuery, valueStart, end) : [])
      i = end
      continue
    }
    let next = end
    while (next < rawQuery.length && isWs(rawQuery[next]!)) next += 1
    if (next >= rawQuery.length) { recordFlag(matched.kind, start, next, []); i = next; continue }
    const nextEnd = readTokenEnd(rawQuery, next)
    if (matchFlagToken(rawQuery.slice(next, nextEnd))) { recordFlag(matched.kind, start, end, []); i = next; continue }
    recordFlag(matched.kind, start, nextEnd, splitCommaValues(rawQuery, next, nextEnd))
    i = nextEnd
  }
  return { rawQuery, textQuery: textParts.join(' '), envTokens, projectTokens, hasEnvFlag: envTokens.length > 0, hasProjectFlag: projectTokens.length > 0, flags }
}

export function stripInlineFlagsFromQuery(rawQuery: string, kind: 'env' | 'project' | 'all'): string {
  const spans = parseGlobalSearchQuery(rawQuery).flags.filter((flag) => kind === 'all' || flag.kind === kind)
  if (spans.length === 0) return rawQuery
  let out = ''
  let cursor = 0
  for (const span of spans) {
    out += rawQuery.slice(cursor, span.start)
    cursor = span.end
  }
  return `${out}${rawQuery.slice(cursor)}`.replace(/\s{2,}/g, ' ').trim()
}

export function matchEnvironmentToken(token: string, buckets: readonly MobileEnvironmentBucket[]): MobileEnvironmentBucket | null {
  const needle = token.trim().toLowerCase()
  if (!needle) return null
  return (
    buckets.find((b) => b.environmentId.toLowerCase() === needle)
    ?? buckets.find((b) => b.connectionId.toLowerCase() === needle)
    ?? buckets.find((b) => b.label.toLowerCase() === needle)
    ?? (needle === 'local' ? buckets.find((b) => b.isLocalHost) ?? null : null)
  )
}

export function matchProjectToken(token: string, projects: readonly MobileEnvironmentProject[]): MobileEnvironmentProject[] {
  const needle = token.trim().toLowerCase()
  if (!needle) return []
  const byKey = projects.filter((p) => p.key.toLowerCase() === needle)
  if (byKey.length > 0) return byKey
  const byPath = projects.filter((p) => p.project.path.toLowerCase() === needle)
  return byPath.length > 0 ? byPath : projects.filter((p) => p.project.name.toLowerCase() === needle)
}

export function resolveEffectiveFilters(
  rawQuery: string,
  sheetEnv: EnvironmentFilterValue,
  sheetProject: ProjectFilterValue,
  buckets: readonly MobileEnvironmentBucket[],
): EffectiveGlobalSearchFilters {
  const parsed = parseGlobalSearchQuery(rawQuery)
  const flagEnvIds = [...new Set(
    parsed.envTokens.map((t) => matchEnvironmentToken(t, buckets)?.environmentId).filter((id): id is string => Boolean(id)),
  )]
  const envUnmatched = parsed.hasEnvFlag && flagEnvIds.length === 0
  const environmentFilter: EnvironmentFilterValue = parsed.hasEnvFlag
    ? normalizeEnvironmentFilter([...(sheetEnv === 'all' ? [] : sheetEnv), ...flagEnvIds])
    : sheetEnv

  const activeEnvSet = environmentFilter === 'all' ? null : new Set(environmentFilter)
  const projectPool = buckets.filter((b) => !activeEnvSet || activeEnvSet.has(b.environmentId)).flatMap((b) => b.projects)
  const flagProjectKeys = [...new Set(parsed.projectTokens.flatMap((t) => matchProjectToken(t, projectPool).map((p) => p.key)))]
  const projectUnmatched = parsed.hasProjectFlag && flagProjectKeys.length === 0
  const projectFilter: ProjectFilterValue = parsed.hasProjectFlag && flagProjectKeys.length > 0
    ? normalizeProjectFilter([...(Array.isArray(sheetProject) ? sheetProject : []), ...flagProjectKeys])
    : sheetProject

  return { parsed, textQuery: parsed.textQuery, environmentFilter, projectFilter, envUnmatched, projectUnmatched, filterUnmatched: envUnmatched || projectUnmatched }
}

function matchesEnvFilter(bucket: MobileEnvironmentBucket, allowed: ReadonlySet<string> | null): boolean {
  return !allowed || allowed.has(bucket.environmentId) || allowed.has(bucket.connectionId)
}

export function resolveTargetSessionEnvs(
  buckets: readonly MobileEnvironmentBucket[],
  environmentFilter: EnvironmentFilterValue,
  projectFilter: ProjectFilterValue,
  currentProjectKey: string | null | undefined,
  filterUnmatched = false,
): SessionSearchTarget[] {
  if (filterUnmatched) return []
  const allowed = environmentFilter === 'all' ? null : new Set(environmentFilter)
  const scoped = buckets.filter((b) => isBucketSearchable(b) && matchesEnvFilter(b, allowed))
  const byKey = new Map(scoped.flatMap((b) => b.projects.map((p) => [p.key, p] as const)))

  const resolveKey = (key: string): { envId: string; hostPath: string } | null => {
    const known = byKey.get(key)
    if (known) return { envId: known.environmentId, hostPath: known.project.path }
    const parsed = parseEnvironmentProjectKey(key)
    const bucket = scoped.find((b) => (parsed.isLocalHost ? b.isLocalHost : b.connectionId === parsed.connectionId))
    return bucket ? { envId: bucket.environmentId, hostPath: parsed.path } : null
  }

  if (Array.isArray(projectFilter)) {
    const byEnv = new Map<string, string[]>()
    for (const key of projectFilter) {
      const hit = resolveKey(key)
      if (!hit) continue
      const list = byEnv.get(hit.envId) ?? []
      if (!list.includes(hit.hostPath)) list.push(hit.hostPath)
      byEnv.set(hit.envId, list)
    }
    return scoped.flatMap((bucket) => {
      const hostPaths = byEnv.get(bucket.environmentId)
      return hostPaths?.length ? [{ bucket, hostPaths }] : []
    })
  }
  if (projectFilter === 'current') {
    const hit = currentProjectKey ? resolveKey(currentProjectKey) : null
    const bucket = hit ? scoped.find((b) => b.environmentId === hit.envId) : undefined
    return bucket && hit ? [{ bucket, hostPaths: [hit.hostPath] }] : []
  }
  return scoped.map((bucket) => ({ bucket, hostPaths: undefined }))
}

export function resolveTargetFileProjects(
  buckets: readonly MobileEnvironmentBucket[],
  environmentFilter: EnvironmentFilterValue,
  projectFilter: ProjectFilterValue,
  currentProjectKey: string | null | undefined,
  filterUnmatched = false,
): MobileEnvironmentProject[] {
  if (filterUnmatched) return []
  const allowed = environmentFilter === 'all' ? null : new Set(environmentFilter)
  const active = buckets
    .filter((b) => isBucketSearchable(b) && matchesEnvFilter(b, allowed))
    .flatMap((b) => b.projects.filter((p) => !p.project.missing))
  const current = currentProjectKey ? active.find((p) => p.key === currentProjectKey) ?? null : null

  if (Array.isArray(projectFilter)) {
    const selected = new Set(projectFilter)
    return active.filter((p) => selected.has(p.key))
  }
  if (projectFilter === 'current') return current ? [current] : []
  if (projectFilter === 'default' && environmentFilter === 'all') return current ? [current] : active.slice(0, 1)
  const prioritized = current ? [current, ...active.filter((p) => p.key !== current.key)] : active
  return prioritized.slice(0, MAX_MULTI_PROJECT_FILE_SEARCH)
}

export function meetsContentQueryThreshold(query: string): boolean {
  const trimmed = query.trim()
  if (!trimmed) return false
  if (trimmed.length >= 2) return true
  // One non-ASCII character is enough; ASCII needs a second character.
  return trimmed.charCodeAt(0) > 0x7f
}

export function splitFilePath(relPath: string): { name: string; parentDir: string } {
  const idx = relPath.lastIndexOf('/')
  return idx === -1 ? { name: relPath, parentDir: '' } : { name: relPath.slice(idx + 1), parentDir: relPath.slice(0, idx) }
}

export function computeNameMatchIndices(relPath: string, fullIndices: readonly number[]): number[] {
  const idx = relPath.lastIndexOf('/')
  return idx === -1 ? [...fullIndices] : fullIndices.filter((p) => p >= idx + 1).map((p) => p - idx - 1)
}

export function findHighlightSegments(text: string, query: string, explicitIndices?: readonly number[]): HighlightSegment[] {
  if (!text) return []
  const indices = explicitIndices
    ? [...new Set(explicitIndices.filter((i) => i >= 0 && i < text.length))].sort((a, b) => a - b)
    : findAllHighlightIndices(text, tokenizeSearchQuery(query), query)
  if (indices.length === 0) return [{ text, matched: false }]

  const segments: HighlightSegment[] = []
  let cursor = 0
  let runStart = indices[0]!
  let runEnd = runStart + 1
  const flush = (start: number, end: number) => {
    if (start > cursor) segments.push({ text: text.slice(cursor, start), matched: false })
    segments.push({ text: text.slice(start, end), matched: true })
    cursor = end
  }
  for (let i = 1; i < indices.length; i += 1) {
    const pos = indices[i]!
    if (pos === runEnd) runEnd += 1
    else { flush(runStart, runEnd); runStart = pos; runEnd = pos + 1 }
  }
  flush(runStart, runEnd)
  if (cursor < text.length) segments.push({ text: text.slice(cursor), matched: false })
  return segments
}

export function createLruCache<T>(maxEntries = GLOBAL_SEARCH_LRU_CAPACITY): BoundedLruCache<T> {
  const map = new Map<string, T>()
  return {
    get(key) {
      if (!map.has(key)) return undefined
      const value = map.get(key) as T
      map.delete(key)
      map.set(key, value)
      return value
    },
    set(key, value) {
      if (map.has(key)) map.delete(key)
      map.set(key, value)
      if (map.size > maxEntries) {
        const oldest = map.keys().next().value
        if (oldest !== undefined) map.delete(oldest)
      }
    },
    clear() { map.clear() },
    get size() { return map.size },
  }
}

export function searchMobileSettingsCatalog(query: string, t: (source: string) => string, limit = 10): GlobalSearchSettingItem[] {
  const trimmed = query.trim()
  const terms = tokenizeSearchQuery(trimmed)
  if (terms.length === 0) return []
  const scored: Array<{ score: number; item: GlobalSearchSettingItem }> = []
  for (const spec of MOBILE_SETTINGS_CATALOG) {
    const parentLabel = t(spec.parentKey)
    const title = t(spec.titleKey)
    const description = t(spec.descriptionKey)
    const haystack = [title, parentLabel, description, spec.titleKey, spec.parentKey, spec.descriptionKey, ...spec.keywords].join(' ')
    const match = scoreTextMatch(haystack, terms, trimmed)
    if (!match) continue
    scored.push({
      score: match.score + (scoreTextMatch(title, terms, trimmed) ? 100_000 : 0),
      item: { kind: 'setting', key: `setting:${spec.id}`, settingId: spec.id, title, parentLabel, description, iconKey: spec.iconKey },
    })
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, limit).map((e) => e.item)
}

export function searchMobileBots(query: string, bots: readonly GlobalSearchBotInput[], limit = 12): GlobalSearchBotItem[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return []
  return bots
    .filter((b) => b.name.toLowerCase().includes(needle) || (b.slug ?? '').toLowerCase().includes(needle) || (b.description ?? '').toLowerCase().includes(needle))
    .slice(0, limit)
    .map((b) => ({ kind: 'bot', key: `bot:${b.id}`, botId: b.id, name: b.name, ...(b.description ? { description: b.description } : {}) }))
}

export function buildGlobalSearchGroups(params: {
  scope: GlobalSearchScope
  botsEnabled: boolean
  sessionTitles: readonly GlobalSearchSessionTitleItem[]
  sessionContents: readonly GlobalSearchSessionContentItem[]
  files: readonly GlobalSearchFileItem[]
  bots: readonly GlobalSearchBotItem[]
  settings: readonly GlobalSearchSettingItem[]
  loadingSessions?: boolean
  loadingSessionContent?: boolean
  loadingFiles?: boolean
}): GlobalSearchResultGroup[] {
  const groups: GlobalSearchResultGroup[] = []
  const show = (target: GlobalSearchScope) => params.scope === 'all' || params.scope === target
  const add = (id: GlobalSearchResultGroup['id'], labelKey: string, items: readonly GlobalSearchResultItem[], loading?: boolean) => {
    if (items.length > 0 || loading) groups.push({ id, labelKey, ...(loading ? { loading } : {}), items: [...items] })
  }
  if (show('sessions')) {
    add('sessions', 'Sessions', params.sessionTitles, params.loadingSessions)
    add('session-content', 'Session Messages', params.sessionContents, params.loadingSessionContent)
  }
  if (show('files')) add('files', 'Files & Folders', params.files, params.loadingFiles)
  if (params.botsEnabled && show('bots')) add('bots', 'Bots', params.bots)
  if (show('settings')) add('settings', 'Settings', params.settings)
  return groups
}

export function countActiveFilters(
  environmentFilter: EnvironmentFilterValue,
  projectFilter: ProjectFilterValue,
  currentProjectKey?: string | null,
): { envCount: number; projectCount: number; total: number } {
  const envCount = environmentFilter === 'all' ? 0 : environmentFilter.length
  const projectCount = Array.isArray(projectFilter)
    ? projectFilter.length
    : projectFilter === 'current' && currentProjectKey ? 1 : 0
  return { envCount, projectCount, total: envCount + projectCount }
}
