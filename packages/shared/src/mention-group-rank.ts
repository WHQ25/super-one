/**
 * Section order for the `@` popup, shared by the desktop and mobile composers.
 *
 * A section is placed by the match key of the row at its top, so the row that
 * ranks a section is the row the user sees first. Rows whose order nobody
 * ranked (files in fzf order, apps in catalog order) are re-sorted by key
 * inside their section first. Other producers already rank their own rows and
 * keep that order. A query with a separator names a path, which fzf scored
 * against the scope-relative needle the popup no longer has, so its rows keep
 * their order too.
 *
 * Equal keys keep the direct-search slot order (see `orderDirectSearchGroups`),
 * then `base`. A section with no key sorts last. An empty query keeps `base`.
 */

import { compareMentionMatchKeys, type MentionMatchKey } from './mention-match-tier'
import { orderDirectSearchGroups, shouldDirectSearch } from './mention-direct-search'
import { groupItems, type PopupGroup } from './popup-groups'

export function rankMentionGroups<T>(params: {
  items: readonly T[]
  /** Fixed section order: the empty-query order and the tie-breaker. */
  base: readonly string[]
  query: string
  groupOf: (item: T) => string
  matchKey: (item: T, query: string) => MentionMatchKey | null
  /** A section is re-sorted by key only when every row in it is sortable. */
  sortable: (item: T) => boolean
}): PopupGroup<T>[] {
  const { items, base, groupOf, matchKey, sortable } = params
  const query = params.query.trim()
  if (!query) return groupItems(items, groupOf, base)

  const sections = new Map<string, Array<{ item: T; key: MentionMatchKey | null }>>()
  for (const item of items) {
    const group = groupOf(item)
    const rows = sections.get(group) ?? []
    rows.push({ item, key: matchKey(item, query) })
    sections.set(group, rows)
  }
  const pathQuery = /[/\\]/.test(query)
  const leads: Record<string, MentionMatchKey | null> = {}
  for (const [group, rows] of sections) {
    // Array.prototype.sort is stable: equal keys keep the producer's order.
    if (!pathQuery && rows.every((row) => sortable(row.item))) rows.sort((a, b) => compareMentionMatchKeys(a.key, b.key))
    leads[group] = rows[0]!.key
  }

  const seed = shouldDirectSearch(query) ? orderDirectSearchGroups(base, leads) : [...base]
  const seedIndex = new Map(seed.map((key, index) => [key, index]))
  const order = seed.sort((a, b) =>
    compareMentionMatchKeys(leads[a], leads[b]) || seedIndex.get(a)! - seedIndex.get(b)!)
  const ranked = [...sections.values()].flatMap((rows) => rows.map((row) => row.item))
  return groupItems(ranked, groupOf, order)
}
