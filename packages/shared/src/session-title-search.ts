/**
 * Host-side session title search shared by the desktop database and the node.
 *
 * A title matches when the query is a case-insensitive subsequence of it.
 * {@link sessionTitleLikePatterns} is the SQL form of `mentionMatchTier`:
 * prefix, then a word separator, then a substring, then subsequence-only.
 * The caller breaks ties by recency. An empty query is the recent list and
 * does not use these patterns.
 */

import { MENTION_WORD_SEPARATORS, mentionMatchTier, type MentionMatchTier } from './mention-match-tier'

function escapeLike(char: string): string {
  return char.replace(/[\\%_]/g, '\\$&')
}

/**
 * SQL `LIKE` patterns for `mentionMatchTier`, already lowercased.
 * Callers compare them to `LOWER(title)` with `ESCAPE '\'`.
 * `wordPrefix` is one pattern per {@link MENTION_WORD_SEPARATORS} entry.
 * The subsequence pattern is one code point at a time so a CJK query stays
 * one character per slot.
 */
export function sessionTitleLikePatterns(query: string): {
  prefix: string
  wordPrefix: string[]
  contains: string
  subsequence: string
} {
  const chars = Array.from(query.trim().toLowerCase()).map(escapeLike)
  const body = chars.join('')
  return {
    prefix: `${body}%`,
    wordPrefix: MENTION_WORD_SEPARATORS.map((separator) => `%${escapeLike(separator)}${body}%`),
    contains: `%${body}%`,
    subsequence: `%${chars.join('%')}%`,
  }
}

/** How many host folder paths one title search may name. */
export const MAX_SESSION_SEARCH_PATHS = 64

/** One path stays a folder path, not a pasted document. */
const MAX_SESSION_SEARCH_PATH_LENGTH = 4096

/**
 * `projectPaths` for a session title search.
 * `undefined` (also a missing or null value) means every project.
 * `null` means the value is not a short list of non-empty paths.
 */
export function parseSessionSearchProjectPaths(value: unknown): string[] | undefined | null {
  if (value === undefined || value === null) return undefined
  if (!Array.isArray(value) || value.length > MAX_SESSION_SEARCH_PATHS) return null
  const paths: string[] = []
  for (const item of value) {
    if (typeof item !== 'string' || item.length === 0 || item.length > MAX_SESSION_SEARCH_PATH_LENGTH) return null
    paths.push(item)
  }
  return paths
}

/**
 * Session tags in title search.
 *
 * Plain query words also match tags, with no extra syntax. A word hits a tag
 * it prefixes (`remote` → `remote-node`). `#123` hits exactly `issue-123` and
 * `pr-123`, and a `#` before any other word is dropped. A session matches
 * through its tags when every word hits a tag or appears in the title, and at
 * least one word hits a tag. That tag match is tier 0 when the whole query is
 * one word that names a tag exactly, otherwise tier 2, on the
 * `mentionMatchTier` scale. A session keeps the better of its title tier and
 * its tag tier. The desktop database builds the same rule in SQL from
 * {@link sessionTagTerms} and {@link sessionTagTermLikePatterns}.
 */

/**
 * Callers that show why a row matched (global search, with tag chips) opt in.
 * `@` mentions only show titles, so they leave tags out.
 */
export interface SessionTitleSearchOptions {
  matchTags?: boolean
}

/** A longer query is a sentence, not a tag list: it only matches titles. */
const MAX_SESSION_TAG_TERMS = 8

const REF_TERM = /^#(\d+)$/

/** One query word for tag search, lowercased. */
export interface SessionTagTerm {
  text: string
  /** Set for `#123`: the tracker tags it names exactly. */
  refTags?: readonly [string, string]
}

export function sessionTagTerms(query: string): SessionTagTerm[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length > MAX_SESSION_TAG_TERMS) return []
  const terms: SessionTagTerm[] = []
  for (const word of words) {
    const ref = REF_TERM.exec(word)
    if (ref) {
      terms.push({ text: ref[1]!, refTags: [`issue-${ref[1]}`, `pr-${ref[1]}`] })
      continue
    }
    const text = word.replace(/^#+/, '')
    if (text) terms.push({ text })
  }
  return terms
}

/**
 * SQL `LIKE` patterns for one term, with `ESCAPE '\'`: `tagPrefix` against a
 * tag value (unused for a `#123` term), `titleContains` against `LOWER(title)`.
 */
export function sessionTagTermLikePatterns(term: SessionTagTerm): { tagPrefix: string; titleContains: string } {
  const body = Array.from(term.text).map(escapeLike).join('')
  return { tagPrefix: `${body}%`, titleContains: `%${body}%` }
}

function termHitsTag(term: SessionTagTerm, tag: string): boolean {
  return term.refTags ? term.refTags.includes(tag) : tag.startsWith(term.text)
}

/**
 * The tags some word of `query` hits, in their stored order, each with how
 * many leading characters the longest hit covers: a word its own length,
 * `#123` the whole tag. Callers highlight that prefix.
 */
export function sessionTagHits(tags: readonly string[], query: string): Map<string, number> {
  const terms = sessionTagTerms(query)
  const hits = new Map<string, number>()
  for (const tag of tags) {
    let length = 0
    for (const term of terms) {
      if (termHitsTag(term, tag)) length = Math.max(length, term.refTags ? tag.length : term.text.length)
    }
    if (length > 0) hits.set(tag, length)
  }
  return hits
}

/** The tag tier of a session, or `null` when its tags do not match. */
export function sessionTagMatchTier(
  title: string,
  tags: readonly string[],
  query: string,
): 0 | 2 | null {
  const terms = sessionTagTerms(query)
  if (terms.length === 0 || tags.length === 0) return null
  const lowerTitle = title.toLowerCase()
  let tagHit = false
  for (const term of terms) {
    if (tags.some((tag) => termHitsTag(term, tag))) tagHit = true
    else if (!lowerTitle.includes(term.text)) return null
  }
  if (!tagHit) return null
  const only = terms.length === 1 ? terms[0]! : null
  return only && (only.refTags || tags.includes(only.text)) ? 0 : 2
}

/** Best of the title tier and the tag tier; `null` when neither matches. */
export function sessionSearchTier(
  title: string,
  tags: readonly string[],
  query: string,
): MentionMatchTier | null {
  const byTitle = mentionMatchTier(title, query)
  const byTags = sessionTagMatchTier(title, tags, query)
  if (byTitle == null) return byTags
  if (byTags == null) return byTitle
  return Math.min(byTitle, byTags) as MentionMatchTier
}
