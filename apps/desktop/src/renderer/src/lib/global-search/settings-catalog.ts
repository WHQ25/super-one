import type { TFunction } from 'i18next'
import type { GlobalSearchResultItem } from './types'
import { SETTINGS_CATALOG, type SettingsCatalogEntry } from './settings-catalog-data'

export { SETTINGS_CATALOG, type SettingsCatalogEntry }

function scoreSettingMatch(
  title: string,
  parentLabel: string | undefined,
  description: string | undefined,
  keywords: readonly string[],
  terms: readonly string[],
  level: 1 | 2 | 3,
): number {
  const titleLower = title.toLowerCase()
  const parentLower = (parentLabel ?? '').toLowerCase()
  const descLower = (description ?? '').toLowerCase()
  const joinedKeywords = keywords.join(' ').toLowerCase()
  const haystack = `${titleLower} ${parentLower} ${descLower} ${joinedKeywords}`
  if (!terms.every((term) => haystack.includes(term))) return 0

  let score = 10
  const first = terms[0]!
  if (titleLower === first) score += 120
  else if (titleLower.startsWith(first)) score += 75
  else if (titleLower.includes(first)) score += 50
  else if (keywords.some((kw) => kw.toLowerCase() === first)) score += 45
  else if (keywords.some((kw) => kw.toLowerCase().startsWith(first))) score += 30
  else if (descLower.includes(first)) score += 20

  if (terms.every((term) => titleLower.includes(term))) score += 25
  if (level === 1) score += 4
  return score
}

export function searchSettingsCatalog(
  query: string,
  t: TFunction,
  options: { botsEnabled: boolean; computerUseSupported: boolean; limit?: number },
): Array<Extract<GlobalSearchResultItem, { kind: 'setting' }>> {
  const limit = options.limit ?? 12
  const isMac = typeof window !== 'undefined' ? window.app?.platform !== 'win32' && window.app?.platform !== 'linux' : true
  const visible = SETTINGS_CATALOG.filter((entry) => {
    if (entry.requiresBots && !options.botsEnabled) return false
    if (entry.requiresComputerUse && !options.computerUseSupported) return false
    if (entry.macOnly && !isMac) return false
    return true
  })

  const toItem = (entry: SettingsCatalogEntry): Extract<GlobalSearchResultItem, { kind: 'setting' }> => {
    const title = t(entry.titleKey as never)
    const parentLabel = entry.parentTitleKeys?.length
      ? entry.parentTitleKeys.map((key) => t(key as never)).join(' / ')
      : undefined
    const description = entry.descriptionKey ? t(entry.descriptionKey as never) : undefined
    return {
      kind: 'setting',
      key: `setting:${entry.id}`,
      tab: entry.tab,
      sectionId: entry.sectionId,
      title,
      parentLabel,
      description,
      iconKey: entry.iconKey,
    }
  }

  const trimmed = query.trim().toLowerCase()
  if (!trimmed) {
    if (limit <= 8) {
      return visible
        .filter((entry) => entry.level === 1)
        .slice(0, limit)
        .map(toItem)
    }
    return visible.slice(0, limit).map(toItem)
  }

  const terms = trimmed.split(/\s+/).filter(Boolean)
  const scored: Array<{ item: Extract<GlobalSearchResultItem, { kind: 'setting' }>; score: number }> = []

  for (const entry of visible) {
    const item = toItem(entry)
    const score = scoreSettingMatch(
      item.title,
      item.parentLabel,
      item.description,
      entry.keywords,
      terms,
      entry.level,
    )
    if (score <= 0) continue
    scored.push({ score, item })
  }

  scored.sort((a, b) => b.score - a.score)
  return scored.slice(0, limit).map((entry) => entry.item)
}
