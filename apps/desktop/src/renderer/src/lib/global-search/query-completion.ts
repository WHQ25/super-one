import type {
  EnvironmentFilterValue,
  GlobalSearchEnvironmentOption,
  GlobalSearchProjectOption,
  ProjectFilterValue,
} from './types'
import {
  formatFlagValueToken,
  isWhitespace,
  matchEnvironmentToken,
  matchProjectToken,
  parseGlobalSearchQuery,
  unquoteSegment,
  type ParsedGlobalSearchQuery,
  type SearchFlagKind,
} from './query-flags'

export type CompletionContext =
  | {
      kind: 'flag'
      replaceStart: number
      replaceEnd: number
      prefix: string
      longForm: boolean
    }
  | {
      kind: 'env' | 'project'
      replaceStart: number
      replaceEnd: number
      prefix: string
      selectedValues: string[]
      flagStart: number
    }

export type CompletionSuggestion =
  | {
      kind: 'flag'
      key: string
      flagKind: SearchFlagKind
      primaryFlag: string
      aliasFlag: string
      insertText: string
    }
  | {
      kind: 'env'
      key: string
      env: GlobalSearchEnvironmentOption
      insertText: string
    }
  | {
      kind: 'project'
      key: string
      project: GlobalSearchProjectOption
      insertText: string
    }

export function detectCompletionContext(
  rawQuery: string,
  cursorPos: number,
  parsed: ParsedGlobalSearchQuery = parseGlobalSearchQuery(rawQuery),
): CompletionContext | null {
  const clamped = Math.max(0, Math.min(cursorPos, rawQuery.length))

  for (const flag of parsed.flags) {
    if (flag.separator === '' && clamped >= flag.flagStart && clamped <= flag.flagEnd) {
      const token = rawQuery.slice(flag.flagStart, clamped)
      return {
        kind: 'flag',
        replaceStart: flag.flagStart,
        replaceEnd: flag.flagEnd,
        prefix: token,
        longForm: token.startsWith('--'),
      }
    }

    if (flag.separator === ' ' && !flag.hasValueToken && clamped > flag.flagEnd && clamped <= flag.end) {
      return {
        kind: flag.kind,
        replaceStart: clamped,
        replaceEnd: clamped,
        prefix: '',
        selectedValues: flag.kind === 'env' ? parsed.envValues : parsed.projectValues,
        flagStart: flag.flagStart,
      }
    }

    if (flag.separator === '=' && !flag.hasValueToken && clamped === flag.valueStart) {
      return {
        kind: flag.kind,
        replaceStart: clamped,
        replaceEnd: clamped,
        prefix: '',
        selectedValues: flag.kind === 'env' ? parsed.envValues : parsed.projectValues,
        flagStart: flag.flagStart,
      }
    }

    if (flag.hasValueToken && clamped >= flag.valueStart && clamped <= flag.valueEnd) {
      const seg = flag.segments.find((s) => clamped >= s.start && clamped <= s.end)
        ?? flag.segments[flag.segments.length - 1]
      if (!seg) return null
      const beforeCursorRaw = rawQuery.slice(seg.start, clamped)
      const { value: prefix } = unquoteSegment(beforeCursorRaw)
      const otherSelectedValues: string[] = []
      for (const f of parsed.flags) {
        if (f.kind !== flag.kind) continue
        for (const s of f.segments) {
          if (s === seg) continue
          const cleaned = s.value.trim()
          if (cleaned) otherSelectedValues.push(cleaned)
        }
      }
      return {
        kind: flag.kind,
        replaceStart: seg.start,
        replaceEnd: seg.end,
        prefix,
        selectedValues: otherSelectedValues,
        flagStart: flag.flagStart,
      }
    }
  }

  let tokenStart = clamped
  while (tokenStart > 0 && !isWhitespace(rawQuery[tokenStart - 1]!)) {
    tokenStart -= 1
  }
  let tokenEnd = clamped
  while (tokenEnd < rawQuery.length && !isWhitespace(rawQuery[tokenEnd]!)) {
    tokenEnd += 1
  }

  const tokenBeforeCursor = rawQuery.slice(tokenStart, clamped)
  if (tokenBeforeCursor.startsWith('-')) {
    const lower = tokenBeforeCursor.toLowerCase()
    const flagCandidates = ['-e', '--env', '-p', '--project']
    if (flagCandidates.some((c) => c.startsWith(lower))) {
      return {
        kind: 'flag',
        replaceStart: tokenStart,
        replaceEnd: tokenEnd,
        prefix: lower,
        longForm: lower.startsWith('--'),
      }
    }
  }

  return null
}

function scoreMatch(needle: string, target: string): number {
  if (!needle) return 1
  const lower = target.toLowerCase()
  if (lower === needle) return 4
  if (lower.startsWith(needle)) return 3
  if (lower.includes(needle)) return 2
  return 0
}

export function buildCompletionSuggestions(
  context: CompletionContext | null,
  environments: readonly GlobalSearchEnvironmentOption[],
  projects: readonly GlobalSearchProjectOption[],
  activeEnvironmentFilter: EnvironmentFilterValue,
  committedEnvironmentFilter: EnvironmentFilterValue = 'all',
  committedProjectFilter: ProjectFilterValue = 'default',
): CompletionSuggestion[] {
  if (!context) return []

  if (context.kind === 'flag') {
    const items: Array<{ flagKind: SearchFlagKind; shortFlag: string; longFlag: string }> = [
      { flagKind: 'env', shortFlag: '-e', longFlag: '--env' },
      { flagKind: 'project', shortFlag: '-p', longFlag: '--project' },
    ]
    const needle = context.prefix.toLowerCase()
    return items
      .filter((item) => item.shortFlag.startsWith(needle) || item.longFlag.startsWith(needle))
      .map((item) => {
        const primary = context.longForm ? item.longFlag : item.shortFlag
        const alias = context.longForm ? item.shortFlag : item.longFlag
        return {
          kind: 'flag',
          key: `flag:${item.flagKind}`,
          flagKind: item.flagKind,
          primaryFlag: primary,
          aliasFlag: alias,
          insertText: `${primary} `,
        }
      })
  }

  const needle = context.prefix.trim().toLowerCase()

  if (context.kind === 'env') {
    const selectedIds = new Set<string>(
      committedEnvironmentFilter === 'all' ? [] : committedEnvironmentFilter,
    )
    for (const token of context.selectedValues) {
      const matched = matchEnvironmentToken(token, environments)
      if (matched) selectedIds.add(matched.connectionId)
    }

    return environments
      .filter((env) => env.connected && !selectedIds.has(env.connectionId))
      .map((env) => {
        const score = Math.max(scoreMatch(needle, env.label), scoreMatch(needle, env.connectionId))
        return { env, score }
      })
      .filter((entry) => entry.score > 0)
      .sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score
        return a.env.label.localeCompare(b.env.label)
      })
      .map(({ env }) => ({
        kind: 'env',
        key: `env:${env.connectionId}`,
        env,
        insertText: formatFlagValueToken(env.label),
      }))
  }

  const allowedEnvSet = activeEnvironmentFilter === 'all' ? null : new Set(activeEnvironmentFilter)
  const scopedProjects = allowedEnvSet
    ? projects.filter((p) => allowedEnvSet.has(p.connectionId))
    : projects

  const selectedKeys = new Set<string>(
    Array.isArray(committedProjectFilter) ? committedProjectFilter : [],
  )
  for (const token of context.selectedValues) {
    for (const p of matchProjectToken(token, scopedProjects)) {
      selectedKeys.add(p.pathKey)
    }
  }

  return scopedProjects
    .filter((project) => !project.missing && !selectedKeys.has(project.pathKey))
    .map((project) => {
      const score = Math.max(
        scoreMatch(needle, project.name) * 2,
        scoreMatch(needle, project.hostPath),
      )
      return { project, score }
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score
      return a.project.name.localeCompare(b.project.name)
    })
    .slice(0, 12)
    .map(({ project }) => ({
      kind: 'project',
      key: `project:${project.pathKey}`,
      project,
      insertText: formatFlagValueToken(project.name),
    }))
}

export function applyCompletionSuggestion(
  rawQuery: string,
  context: CompletionContext,
  suggestion: CompletionSuggestion,
): { nextQuery: string; nextCursor: number } {
  const before = rawQuery.slice(0, context.replaceStart)
  const after = rawQuery.slice(context.replaceEnd)

  let insertText = suggestion.insertText
  if (suggestion.kind === 'flag' && after.startsWith(' ')) {
    insertText = insertText.trimEnd()
  }

  const nextQuery = `${before}${insertText}${after}`
  const nextCursor = suggestion.kind === 'flag' && after.startsWith(' ')
    ? before.length + insertText.length + 1
    : before.length + insertText.length
  return { nextQuery, nextCursor }
}
