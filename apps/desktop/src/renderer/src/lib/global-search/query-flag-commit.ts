import type {
  EnvironmentFilterValue,
  GlobalSearchEnvironmentOption,
  GlobalSearchProjectOption,
  ProjectFilterValue,
} from './types'
import {
  applyCompletionSuggestion,
  type CompletionContext,
  type CompletionSuggestion,
} from './query-completion'
import {
  isWhitespace,
  matchEnvironmentToken,
  matchProjectToken,
  normalizeEnvironmentFilter,
  normalizeProjectFilter,
  parseGlobalSearchQuery,
  type ParsedSearchFlag,
} from './query-flags'

export interface CommittedFlagsResult {
  committed: boolean
  nextQuery: string
  nextCursor: number
  nextEnvironmentId: EnvironmentFilterValue
  nextProjectPath: ProjectFilterValue
}

function isFlagTerminatedByWhitespace(rawQuery: string, flag: ParsedSearchFlag): boolean {
  return flag.hasValueToken && flag.end < rawQuery.length && isWhitespace(rawQuery[flag.end]!)
}

export function extractCommittedFlags(
  rawQuery: string,
  cursorPos: number,
  currentEnvironmentId: EnvironmentFilterValue,
  currentProjectPath: ProjectFilterValue,
  environments: readonly GlobalSearchEnvironmentOption[],
  projects: readonly GlobalSearchProjectOption[],
): CommittedFlagsResult {
  const parsed = parseGlobalSearchQuery(rawQuery)
  if (parsed.flags.length === 0) {
    return {
      committed: false,
      nextQuery: rawQuery,
      nextCursor: cursorPos,
      nextEnvironmentId: currentEnvironmentId,
      nextProjectPath: currentProjectPath,
    }
  }

  const removalRanges: Array<{ start: number; end: number }> = []
  const addedEnvIds: string[] = []
  const addedProjectKeys: string[] = []
  const existingEnvIds = currentEnvironmentId === 'all' ? [] : currentEnvironmentId

  for (const flag of parsed.flags) {
    if (!isFlagTerminatedByWhitespace(rawQuery, flag)) continue
    const nonEmptyValues = flag.segments.map((s) => s.value.trim()).filter(Boolean)
    if (nonEmptyValues.length === 0) continue

    if (flag.kind === 'env') {
      const matchedIds: string[] = []
      let allMatched = true
      for (const token of nonEmptyValues) {
        const matched = matchEnvironmentToken(token, environments)
        if (!matched) {
          allMatched = false
          break
        }
        matchedIds.push(matched.connectionId)
      }
      if (!allMatched || matchedIds.length === 0) continue
      addedEnvIds.push(...matchedIds)
      removalRanges.push({ start: flag.flagStart, end: flag.end + 1 })
      continue
    }

    const activeEnvIds = [...existingEnvIds, ...addedEnvIds]
    const activeEnvSet = activeEnvIds.length > 0 ? new Set(activeEnvIds) : null
    const projectPool = activeEnvSet
      ? projects.filter((p) => activeEnvSet.has(p.connectionId))
      : projects

    const matchedKeys: string[] = []
    let allMatched = true
    for (const token of nonEmptyValues) {
      const matchedList = matchProjectToken(token, projectPool)
      if (matchedList.length === 0) {
        allMatched = false
        break
      }
      for (const project of matchedList) {
        matchedKeys.push(project.pathKey)
      }
    }
    if (!allMatched || matchedKeys.length === 0) continue
    addedProjectKeys.push(...matchedKeys)
    removalRanges.push({ start: flag.flagStart, end: flag.end + 1 })
  }

  if (removalRanges.length === 0) {
    return {
      committed: false,
      nextQuery: rawQuery,
      nextCursor: cursorPos,
      nextEnvironmentId: currentEnvironmentId,
      nextProjectPath: currentProjectPath,
    }
  }

  let nextQuery = ''
  let lastIdx = 0
  let removedBeforeCursor = 0

  for (const range of removalRanges) {
    nextQuery += rawQuery.slice(lastIdx, range.start)
    if (cursorPos >= range.end) {
      removedBeforeCursor += range.end - range.start
    } else if (cursorPos > range.start) {
      removedBeforeCursor += cursorPos - range.start
    }
    lastIdx = range.end
  }
  nextQuery += rawQuery.slice(lastIdx)
  const nextCursor = Math.max(0, Math.min(nextQuery.length, cursorPos - removedBeforeCursor))

  const nextEnvironmentId = addedEnvIds.length > 0
    ? normalizeEnvironmentFilter([...existingEnvIds, ...addedEnvIds])
    : currentEnvironmentId

  let nextProjectPath: ProjectFilterValue = currentProjectPath
  if (addedProjectKeys.length > 0) {
    const existingKeys = Array.isArray(currentProjectPath) ? currentProjectPath : []
    nextProjectPath = normalizeProjectFilter([...existingKeys, ...addedProjectKeys])
  } else if (addedEnvIds.length > 0 && nextEnvironmentId !== 'all' && Array.isArray(currentProjectPath)) {
    const allowedSet = new Set(nextEnvironmentId)
    const kept = currentProjectPath.filter((key) => {
      const found = projects.find((p) => p.pathKey === key)
      return found ? allowedSet.has(found.connectionId) : true
    })
    nextProjectPath = kept.length === 0 ? 'default' : kept
  }

  return {
    committed: true,
    nextQuery,
    nextCursor,
    nextEnvironmentId,
    nextProjectPath,
  }
}

export function toggleEnvironmentSelection(
  connectionId: string,
  environmentId: EnvironmentFilterValue,
  projectPath: ProjectFilterValue,
  projects: readonly GlobalSearchProjectOption[],
  currentProject: GlobalSearchProjectOption | null,
): { nextEnvironmentId: EnvironmentFilterValue; nextProjectPath: ProjectFilterValue } {
  const existing = environmentId === 'all' ? [] : environmentId
  const nextList = existing.includes(connectionId)
    ? existing.filter((id) => id !== connectionId)
    : [...existing, connectionId]
  const nextEnvironmentId: EnvironmentFilterValue = nextList.length === 0 ? 'all' : nextList

  let nextProjectPath = projectPath
  if (nextEnvironmentId !== 'all') {
    const nextSet = new Set(nextEnvironmentId)
    if (Array.isArray(projectPath)) {
      const kept = projectPath.filter((key) => {
        const found = projects.find((p) => p.pathKey === key)
        return found ? nextSet.has(found.connectionId) : true
      })
      nextProjectPath = kept.length === 0 ? 'default' : kept
    } else if (projectPath === 'current' && currentProject && !nextSet.has(currentProject.connectionId)) {
      nextProjectPath = 'default'
    }
  }

  return { nextEnvironmentId, nextProjectPath }
}

export function toggleProjectSelection(
  pathKey: string,
  projectPath: ProjectFilterValue,
  currentProject: GlobalSearchProjectOption | null,
): ProjectFilterValue {
  const existing = Array.isArray(projectPath)
    ? projectPath
    : projectPath === 'current' && currentProject
      ? [currentProject.pathKey]
      : []
  const nextList = existing.includes(pathKey)
    ? existing.filter((key) => key !== pathKey)
    : [...existing, pathKey]
  return nextList.length === 0 ? 'default' : nextList
}

export function commitCompletionSuggestion(
  rawQuery: string,
  context: CompletionContext,
  suggestion: CompletionSuggestion,
  currentEnvironmentId: EnvironmentFilterValue,
  currentProjectPath: ProjectFilterValue,
  environments: readonly GlobalSearchEnvironmentOption[],
  projects: readonly GlobalSearchProjectOption[],
): CommittedFlagsResult {
  const applied = applyCompletionSuggestion(rawQuery, context, suggestion)
  if (suggestion.kind === 'flag' || context.kind === 'flag') {
    return {
      committed: false,
      nextQuery: applied.nextQuery,
      nextCursor: applied.nextCursor,
      nextEnvironmentId: currentEnvironmentId,
      nextProjectPath: currentProjectPath,
    }
  }

  const parsed = parseGlobalSearchQuery(applied.nextQuery)
  const targetFlag = parsed.flags.find((f) => f.flagStart === context.flagStart)
  if (!targetFlag) {
    return {
      committed: false,
      nextQuery: applied.nextQuery,
      nextCursor: applied.nextCursor,
      nextEnvironmentId: currentEnvironmentId,
      nextProjectPath: currentProjectPath,
    }
  }

  let removeStart = targetFlag.flagStart
  let removeEnd = targetFlag.end
  if (removeEnd < applied.nextQuery.length && isWhitespace(applied.nextQuery[removeEnd]!)) {
    removeEnd += 1
  } else if (removeStart > 0 && isWhitespace(applied.nextQuery[removeStart - 1]!)) {
    removeStart -= 1
  }

  const nextQuery = `${applied.nextQuery.slice(0, removeStart)}${applied.nextQuery.slice(removeEnd)}`
  const nextCursor = Math.max(0, Math.min(nextQuery.length, removeStart))

  const existingEnvIds = currentEnvironmentId === 'all' ? [] : currentEnvironmentId
  const nonEmptyValues = targetFlag.segments.map((s) => s.value.trim()).filter(Boolean)

  if (suggestion.kind === 'env') {
    const addedEnvIds: string[] = []
    for (const token of nonEmptyValues) {
      const matched = matchEnvironmentToken(token, environments)
      if (matched) addedEnvIds.push(matched.connectionId)
    }
    addedEnvIds.push(suggestion.env.connectionId)
    const nextEnvironmentId = normalizeEnvironmentFilter([...existingEnvIds, ...addedEnvIds])

    let nextProjectPath = currentProjectPath
    if (nextEnvironmentId !== 'all' && Array.isArray(currentProjectPath)) {
      const allowedSet = new Set(nextEnvironmentId)
      const kept = currentProjectPath.filter((key) => {
        const found = projects.find((p) => p.pathKey === key)
        return found ? allowedSet.has(found.connectionId) : true
      })
      nextProjectPath = kept.length === 0 ? 'default' : kept
    }

    return {
      committed: true,
      nextQuery,
      nextCursor,
      nextEnvironmentId,
      nextProjectPath,
    }
  }

  const activeEnvSet = existingEnvIds.length > 0 ? new Set(existingEnvIds) : null
  const projectPool = activeEnvSet
    ? projects.filter((p) => activeEnvSet.has(p.connectionId))
    : projects
  const addedProjectKeys: string[] = []
  for (const token of nonEmptyValues) {
    for (const p of matchProjectToken(token, projectPool)) {
      addedProjectKeys.push(p.pathKey)
    }
  }
  addedProjectKeys.push(suggestion.project.pathKey)
  const existingKeys = Array.isArray(currentProjectPath) ? currentProjectPath : []
  const nextProjectPath = normalizeProjectFilter([...existingKeys, ...addedProjectKeys])

  return {
    committed: true,
    nextQuery,
    nextCursor,
    nextEnvironmentId: currentEnvironmentId,
    nextProjectPath,
  }
}
