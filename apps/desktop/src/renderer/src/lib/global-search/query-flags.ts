import type {
  EnvironmentFilterValue,
  GlobalSearchEnvironmentOption,
  GlobalSearchProjectOption,
  ProjectFilterValue,
} from './types'

export type SearchFlagKind = 'env' | 'project'

export interface ParsedFlagSegment {
  raw: string
  value: string
  start: number
  end: number
  quoted: boolean
}

export interface ParsedSearchFlag {
  kind: SearchFlagKind
  flagName: string
  flagStart: number
  flagEnd: number
  separator: ' ' | '=' | ''
  valueStart: number
  valueEnd: number
  hasValueToken: boolean
  segments: ParsedFlagSegment[]
  end: number
}

export interface ParsedGlobalSearchQuery {
  rawQuery: string
  textQuery: string
  flags: ParsedSearchFlag[]
  envValues: string[]
  projectValues: string[]
  hasEnvFlagWithValue: boolean
  hasProjectFlagWithValue: boolean
}

export interface ResolvedQueryFlags {
  parsed: ParsedGlobalSearchQuery
  hasEnvOverride: boolean
  hasProjectOverride: boolean
  environmentIds: string[]
  projectPathKeys: string[]
  envUnmatched: boolean
  projectUnmatched: boolean
}

const FLAG_NAME_TO_KIND: Record<string, SearchFlagKind> = {
  '-e': 'env',
  '--env': 'env',
  '-p': 'project',
  '--project': 'project',
}

export function isWhitespace(ch: string): boolean {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r'
}

function matchFlagToken(token: string): { kind: SearchFlagKind; flagName: string; inlineValueStartOffset: number } | null {
  const eqIndex = token.indexOf('=')
  if (eqIndex !== -1) {
    const flagName = token.slice(0, eqIndex)
    const kind = FLAG_NAME_TO_KIND[flagName]
    if (!kind) return null
    return { kind, flagName, inlineValueStartOffset: eqIndex + 1 }
  }
  const kind = FLAG_NAME_TO_KIND[token]
  if (!kind) return null
  return { kind, flagName: token, inlineValueStartOffset: -1 }
}

function readUnquotedAwareTokenEnd(input: string, start: number): number {
  let i = start
  let quote: '"' | "'" | null = null
  while (i < input.length) {
    const ch = input[i]!
    if (quote) {
      if (ch === '\\' && i + 1 < input.length) {
        i += 2
        continue
      }
      if (ch === quote) quote = null
      i += 1
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      i += 1
      continue
    }
    if (isWhitespace(ch)) break
    i += 1
  }
  return i
}

export function unquoteSegment(raw: string): { value: string; quoted: boolean } {
  if (raw.length === 0) return { value: '', quoted: false }
  const first = raw[0]
  if (first === '"' || first === "'") {
    let end = raw.length
    if (raw.length >= 2 && raw[raw.length - 1] === first && raw[raw.length - 2] !== '\\') {
      end = raw.length - 1
    }
    const inner = raw.slice(1, end).replace(/\\(["'\\])/g, '$1')
    return { value: inner, quoted: true }
  }
  return { value: raw, quoted: false }
}

function splitValueSegments(input: string, valueStart: number, valueEnd: number): ParsedFlagSegment[] {
  const segments: ParsedFlagSegment[] = []
  let segStart = valueStart
  let quote: '"' | "'" | null = null

  for (let i = valueStart; i < valueEnd; i++) {
    const ch = input[i]!
    if (quote) {
      if (ch === '\\' && i + 1 < valueEnd) {
        i += 1
        continue
      }
      if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (ch === ',') {
      const raw = input.slice(segStart, i)
      const { value, quoted } = unquoteSegment(raw)
      segments.push({ raw, value, start: segStart, end: i, quoted })
      segStart = i + 1
    }
  }

  const raw = input.slice(segStart, valueEnd)
  const { value, quoted } = unquoteSegment(raw)
  segments.push({ raw, value, start: segStart, end: valueEnd, quoted })
  return segments
}

export function formatFlagValueToken(value: string): string {
  if (!/[\s,"'\\]/.test(value)) return value
  return `"${value.replace(/([\\"])/g, '\\$1')}"`
}

export function parseGlobalSearchQuery(rawQuery: string): ParsedGlobalSearchQuery {
  const flags: ParsedSearchFlag[] = []
  const textParts: string[] = []
  const len = rawQuery.length
  let i = 0

  while (i < len) {
    while (i < len && isWhitespace(rawQuery[i]!)) i += 1
    if (i >= len) break

    const tokenStart = i
    const tokenEnd = readUnquotedAwareTokenEnd(rawQuery, tokenStart)
    const token = rawQuery.slice(tokenStart, tokenEnd)
    const matched = matchFlagToken(token)

    if (!matched) {
      textParts.push(token)
      i = tokenEnd
      continue
    }

    if (matched.inlineValueStartOffset !== -1) {
      const flagEnd = tokenStart + matched.flagName.length
      const valueStart = tokenStart + matched.inlineValueStartOffset
      const valueEnd = tokenEnd
      const segments = valueEnd > valueStart
        ? splitValueSegments(rawQuery, valueStart, valueEnd)
        : []
      flags.push({
        kind: matched.kind,
        flagName: matched.flagName,
        flagStart: tokenStart,
        flagEnd,
        separator: '=',
        valueStart,
        valueEnd,
        hasValueToken: valueEnd > valueStart,
        segments,
        end: valueEnd,
      })
      i = tokenEnd
      continue
    }

    const flagEnd = tokenEnd
    let nextPos = flagEnd
    while (nextPos < len && isWhitespace(rawQuery[nextPos]!)) nextPos += 1

    if (nextPos === flagEnd) {
      flags.push({
        kind: matched.kind,
        flagName: matched.flagName,
        flagStart: tokenStart,
        flagEnd,
        separator: '',
        valueStart: flagEnd,
        valueEnd: flagEnd,
        hasValueToken: false,
        segments: [],
        end: flagEnd,
      })
      i = flagEnd
      continue
    }

    if (nextPos >= len) {
      flags.push({
        kind: matched.kind,
        flagName: matched.flagName,
        flagStart: tokenStart,
        flagEnd,
        separator: ' ',
        valueStart: nextPos,
        valueEnd: nextPos,
        hasValueToken: false,
        segments: [],
        end: nextPos,
      })
      i = nextPos
      continue
    }

    const nextTokenEnd = readUnquotedAwareTokenEnd(rawQuery, nextPos)
    const nextToken = rawQuery.slice(nextPos, nextTokenEnd)
    if (matchFlagToken(nextToken)) {
      flags.push({
        kind: matched.kind,
        flagName: matched.flagName,
        flagStart: tokenStart,
        flagEnd,
        separator: ' ',
        valueStart: flagEnd + 1,
        valueEnd: flagEnd + 1,
        hasValueToken: false,
        segments: [],
        end: flagEnd + 1,
      })
      i = nextPos
      continue
    }

    const segments = splitValueSegments(rawQuery, nextPos, nextTokenEnd)
    flags.push({
      kind: matched.kind,
      flagName: matched.flagName,
      flagStart: tokenStart,
      flagEnd,
      separator: ' ',
      valueStart: nextPos,
      valueEnd: nextTokenEnd,
      hasValueToken: true,
      segments,
      end: nextTokenEnd,
    })
    i = nextTokenEnd
  }

  const envValues: string[] = []
  const projectValues: string[] = []

  for (const flag of flags) {
    for (const seg of flag.segments) {
      const cleaned = seg.value.trim()
      if (!cleaned) continue
      if (flag.kind === 'env') envValues.push(cleaned)
      else projectValues.push(cleaned)
    }
  }

  return {
    rawQuery,
    textQuery: textParts.join(' '),
    flags,
    envValues,
    projectValues,
    hasEnvFlagWithValue: envValues.length > 0,
    hasProjectFlagWithValue: projectValues.length > 0,
  }
}

export function matchEnvironmentToken(
  token: string,
  environments: readonly GlobalSearchEnvironmentOption[],
): GlobalSearchEnvironmentOption | null {
  const needle = token.trim().toLowerCase()
  if (!needle) return null
  return (
    environments.find((env) => env.connectionId.toLowerCase() === needle)
    ?? environments.find((env) => env.label.toLowerCase() === needle)
    ?? null
  )
}

export function matchProjectToken(
  token: string,
  projects: readonly GlobalSearchProjectOption[],
): GlobalSearchProjectOption[] {
  const needle = token.trim().toLowerCase()
  if (!needle) return []
  const byKey = projects.filter((p) => p.pathKey.toLowerCase() === needle)
  if (byKey.length > 0) return byKey
  const byHostPath = projects.filter((p) => p.hostPath.toLowerCase() === needle)
  if (byHostPath.length > 0) return byHostPath
  return projects.filter((p) => p.name.toLowerCase() === needle)
}

export function resolveQueryFlags(
  parsed: ParsedGlobalSearchQuery,
  environments: readonly GlobalSearchEnvironmentOption[],
  projects: readonly GlobalSearchProjectOption[],
  fallbackEnvironmentFilter: EnvironmentFilterValue,
): ResolvedQueryFlags {
  const envIds: string[] = []
  const seenEnv = new Set<string>()
  for (const token of parsed.envValues) {
    const matched = matchEnvironmentToken(token, environments)
    if (matched && !seenEnv.has(matched.connectionId)) {
      seenEnv.add(matched.connectionId)
      envIds.push(matched.connectionId)
    }
  }

  const hasEnvOverride = parsed.hasEnvFlagWithValue
  const envUnmatched = hasEnvOverride && envIds.length === 0

  const existingEnvIds = fallbackEnvironmentFilter === 'all' ? [] : fallbackEnvironmentFilter
  const activeEnvSet = hasEnvOverride
    ? new Set([...existingEnvIds, ...envIds])
    : fallbackEnvironmentFilter === 'all'
      ? null
      : new Set(fallbackEnvironmentFilter)

  const projectPool = activeEnvSet
    ? projects.filter((p) => activeEnvSet.has(p.connectionId))
    : projects

  const projectPathKeys: string[] = []
  const seenProject = new Set<string>()
  for (const token of parsed.projectValues) {
    const matchedList = matchProjectToken(token, projectPool)
    for (const project of matchedList) {
      if (!seenProject.has(project.pathKey)) {
        seenProject.add(project.pathKey)
        projectPathKeys.push(project.pathKey)
      }
    }
  }

  const hasProjectOverride = parsed.hasProjectFlagWithValue
  const projectUnmatched = hasProjectOverride && projectPathKeys.length === 0

  return {
    parsed,
    hasEnvOverride,
    hasProjectOverride,
    environmentIds: envIds,
    projectPathKeys,
    envUnmatched,
    projectUnmatched,
  }
}

export function syncFlagInQuery(
  rawQuery: string,
  kind: SearchFlagKind,
  formattedValues: string[],
): string {
  const parsed = parseGlobalSearchQuery(rawQuery)
  const matchingFlags = parsed.flags.filter((f) => f.kind === kind)
  if (matchingFlags.length === 0) return rawQuery

  const replacement = formattedValues.length > 0
    ? `${matchingFlags[0]!.flagName}${matchingFlags[0]!.separator === '=' ? '=' : ' '}${formattedValues.map(formatFlagValueToken).join(',')}`
    : ''

  let result = ''
  let lastIndex = 0

  matchingFlags.forEach((flag, idx) => {
    result += rawQuery.slice(lastIndex, flag.flagStart)
    if (idx === 0 && replacement) {
      result += replacement
    }
    lastIndex = flag.end
  })

  result += rawQuery.slice(lastIndex)
  return result.replace(/\s{2,}/g, ' ').trim()
}

export interface EffectiveGlobalSearchFilters {
  parsed: ParsedGlobalSearchQuery
  resolved: ResolvedQueryFlags
  textQuery: string
  environmentId: EnvironmentFilterValue
  projectPath: ProjectFilterValue
  filterUnmatched: boolean
}

export function resolveEffectiveFilters(
  rawQuery: string,
  dropdownEnvironmentId: EnvironmentFilterValue,
  dropdownProjectPath: ProjectFilterValue,
  environments: readonly GlobalSearchEnvironmentOption[],
  projects: readonly GlobalSearchProjectOption[],
): EffectiveGlobalSearchFilters {
  const parsed = parseGlobalSearchQuery(rawQuery)
  const resolved = resolveQueryFlags(parsed, environments, projects, dropdownEnvironmentId)
  const existingEnvIds = dropdownEnvironmentId === 'all' ? [] : dropdownEnvironmentId
  const environmentId: EnvironmentFilterValue = resolved.hasEnvOverride
    ? normalizeEnvironmentFilter([...existingEnvIds, ...resolved.environmentIds])
    : dropdownEnvironmentId
  const existingProjectKeys = Array.isArray(dropdownProjectPath) ? dropdownProjectPath : []
  const projectPath: ProjectFilterValue = resolved.hasProjectOverride
    ? (resolved.projectPathKeys.length > 0
        ? normalizeProjectFilter([...existingProjectKeys, ...resolved.projectPathKeys])
        : dropdownProjectPath)
    : dropdownProjectPath
  return {
    parsed,
    resolved,
    textQuery: parsed.textQuery,
    environmentId,
    projectPath,
    filterUnmatched: resolved.envUnmatched || resolved.projectUnmatched,
  }
}

export function normalizeEnvironmentFilter(
  input?: 'all' | string | string[],
): EnvironmentFilterValue {
  if (!input || input === 'all') return 'all'
  const list = Array.isArray(input) ? input : [input]
  const deduped = [...new Set(list.filter((id) => id && id !== 'all'))]
  return deduped.length === 0 ? 'all' : deduped
}

export function normalizeProjectFilter(
  input?: 'default' | 'current' | 'all' | string | string[],
): ProjectFilterValue {
  if (!input || input === 'default') return 'default'
  if (input === 'current' || input === 'all') return input
  const list = Array.isArray(input) ? input : [input]
  const deduped = [...new Set(list.filter((p) => p && p !== 'default' && p !== 'current' && p !== 'all'))]
  return deduped.length === 0 ? 'default' : deduped
}
