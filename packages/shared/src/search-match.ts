const MAX_SEARCH_TERMS = 8
const DEFAULT_SNIPPET_RADIUS = 56
const SNIPPET_WINDOW_WIDTH = 160

export const SEARCH_TIER_EXACT_PHRASE = 3_000_000
export const SEARCH_TIER_ALL_TERMS = 2_000_000
export const SEARCH_TIER_PARTIAL = 1_000_000

const TERM_COUNT_STEP = 50_000
const MAX_BM25_BONUS = 20_000

export interface TextMatchScore {
  score: number
  tier: 1 | 2 | 3
  matchedTerms: number
  totalMatches: number
  exactPhraseMatch: boolean
  anchorStart: number
  anchorEnd: number
}

export interface MultiTermSnippetResult {
  snippet: string
  score: number
  tier: 1 | 2 | 3
  matchedTerms: number
  exactPhraseMatch: boolean
}

export function stripMarkdownForSearch(markdown: string): string {
  if (!markdown) return ''
  let text = markdown.replace(/\r\n?/g, '\n')
  text = text.replace(/^[ \t]*(?:```|~~~)[^\n]*$/gm, ' ')
  text = text.replace(/^[ \t]*\[[^\]]+\]:[ \t]+\S+[^\n]*$/gm, ' ')
  text = text.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
  text = text.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
  text = text.replace(/\[([^\]]+)\]\[[^\]]*\]/g, '$1')
  text = text.replace(/`+([^`\n]+)`+/g, '$1')
  text = text.replace(/^[ \t]*#{1,6}[ \t]+/gm, '')
  text = text.replace(/^[ \t]*(?:>[ \t]?)+/gm, '')
  text = text.replace(/^[ \t]*(?:[-*_][ \t]*){3,}$/gm, ' ')
  text = text.replace(/^[ \t]*\|?(?:[ \t]*:?-{3,}:?[ \t]*\|)+[ \t]*:?-{3,}:?[ \t]*\|?[ \t]*$/gm, ' ')
  text = text.replace(/^[ \t]*(?:[-*+]|\d+\.)[ \t]+(?:\[[ xX]\][ \t]+)?/gm, '')
  text = text.replace(/\*\*([^*\n]+)\*\*/g, '$1')
  text = text.replace(/~~([^~\n]+)~~/g, '$1')
  text = text.replace(/(^|[^\w])__([^_\n]+)__(?=[^\w]|$)/g, '$1$2')
  text = text.replace(/(^|[^\w*])\*([^*\n]+)\*(?=[^\w*]|$)/g, '$1$2')
  text = text.replace(/(^|[^\w])_([^_\n]+)_(?=[^\w]|$)/g, '$1$2')
  text = text.replace(/\|/g, ' ')
  text = text.replace(/<\/?(?:br|p|div|span|details|summary|strong|em|b|i|code|pre|ul|ol|li|a|img|h[1-6]|blockquote|table|thead|tbody|tr|th|td|hr|sup|sub|mark|del|ins)\b[^>]*>/gi, ' ')
  return text.replace(/\s+/g, ' ').trim()
}

export function normalizeSearchPhrase(query: string): string {
  return query.trim().toLowerCase().replace(/\s+/g, ' ')
}

export function tokenizeSearchQuery(query: string): string[] {
  const parts = normalizeSearchPhrase(query).split(' ').filter(Boolean)
  const unique: string[] = []
  const seen = new Set<string>()
  for (const part of parts) {
    if (seen.has(part)) continue
    seen.add(part)
    unique.push(part)
    if (unique.length >= MAX_SEARCH_TERMS) break
  }
  return unique
}

interface TermOccurrence {
  start: number
  end: number
  termIndex: number
}

function collectOccurrences(lower: string, terms: readonly string[]): {
  occurrences: TermOccurrence[]
  matchedTermSet: Set<number>
  matchedChars: number
} {
  const occurrences: TermOccurrence[] = []
  const matchedTermSet = new Set<number>()
  let matchedChars = 0

  for (let termIndex = 0; termIndex < terms.length; termIndex += 1) {
    const term = terms[termIndex]!
    if (!term) continue
    let from = 0
    let found = false
    while (from <= lower.length - term.length) {
      const idx = lower.indexOf(term, from)
      if (idx === -1) break
      occurrences.push({ start: idx, end: idx + term.length, termIndex })
      found = true
      from = idx + Math.max(1, term.length)
      if (occurrences.length >= 256) break
    }
    if (found) {
      matchedTermSet.add(termIndex)
      matchedChars += term.length
    }
  }

  occurrences.sort((a, b) => a.start - b.start || a.end - b.end)
  return { occurrences, matchedTermSet, matchedChars }
}

function findBestWindow(occurrences: readonly TermOccurrence[], windowWidth: number): {
  distinct: number
  span: number
  start: number
  end: number
} {
  const counts = new Map<number, number>()
  let left = 0
  let bestDistinct = 0
  let bestSpan = Number.POSITIVE_INFINITY
  let bestStart = occurrences[0]!.start
  let bestEnd = occurrences[0]!.end

  for (let right = 0; right < occurrences.length; right += 1) {
    const rightOcc = occurrences[right]!
    counts.set(rightOcc.termIndex, (counts.get(rightOcc.termIndex) ?? 0) + 1)

    while (left < right && rightOcc.end - occurrences[left]!.start > windowWidth) {
      const leftOcc = occurrences[left]!
      const nextCount = (counts.get(leftOcc.termIndex) ?? 1) - 1
      if (nextCount <= 0) counts.delete(leftOcc.termIndex)
      else counts.set(leftOcc.termIndex, nextCount)
      left += 1
    }

    while (left < right && (counts.get(occurrences[left]!.termIndex) ?? 0) > 1) {
      const leftOcc = occurrences[left]!
      counts.set(leftOcc.termIndex, (counts.get(leftOcc.termIndex) ?? 1) - 1)
      left += 1
    }

    const distinct = counts.size
    const start = occurrences[left]!.start
    const end = rightOcc.end
    const span = end - start
    if (distinct > bestDistinct || (distinct === bestDistinct && span < bestSpan)) {
      bestDistinct = distinct
      bestSpan = span
      bestStart = start
      bestEnd = end
    }
  }

  return { distinct: bestDistinct, span: bestSpan, start: bestStart, end: bestEnd }
}

function normalizeBm25Bonus(ftsRank: number | undefined): number {
  if (typeof ftsRank !== 'number' || !Number.isFinite(ftsRank)) return 0
  const magnitude = Math.max(0, -ftsRank)
  if (magnitude <= 0) return 0
  return Math.round(MAX_BM25_BONUS * (magnitude / (magnitude + 2)))
}

export function scoreTextMatch(
  text: string,
  terms: readonly string[],
  fullQuery?: string,
  ftsRank?: number,
): TextMatchScore | null {
  if (!text || terms.length === 0) return null
  const lower = text.toLowerCase()
  const { occurrences, matchedTermSet, matchedChars } = collectOccurrences(lower, terms)
  if (matchedTermSet.size === 0 || occurrences.length === 0) return null

  const normalizedFull = fullQuery ? normalizeSearchPhrase(fullQuery) : terms.join(' ')
  const phraseIdx = normalizedFull ? lower.indexOf(normalizedFull) : -1
  const exactPhraseMatch = phraseIdx !== -1
  const allTermsMatched = matchedTermSet.size === terms.length
  const bestWindow = findBestWindow(occurrences, SNIPPET_WINDOW_WIDTH)

  const anchorStart = exactPhraseMatch ? phraseIdx : bestWindow.start
  const anchorEnd = exactPhraseMatch ? phraseIdx + normalizedFull.length : bestWindow.end

  const bm25Bonus = normalizeBm25Bonus(ftsRank)
  const proximityBonus = bestWindow.distinct > 1
    ? Math.max(0, 12_000 - Math.min(12_000, bestWindow.span * 60))
    : 0
  const windowDistinctBonus = bestWindow.distinct * 1_500
  const countBonus = Math.min(occurrences.length, 16) * 250
  const charBonus = Math.min(matchedChars, 40) * 100

  let tier: 1 | 2 | 3
  let score: number
  if (exactPhraseMatch) {
    tier = 3
    score = SEARCH_TIER_EXACT_PHRASE + bm25Bonus + countBonus + charBonus
  } else if (allTermsMatched) {
    tier = 2
    score = SEARCH_TIER_ALL_TERMS + windowDistinctBonus + proximityBonus + bm25Bonus + countBonus + charBonus
  } else {
    tier = 1
    const secondary = Math.min(
      TERM_COUNT_STEP - 1,
      bm25Bonus + Math.floor(proximityBonus / 2) + countBonus + charBonus,
    )
    score = SEARCH_TIER_PARTIAL + matchedTermSet.size * TERM_COUNT_STEP + secondary
  }

  return {
    score,
    tier,
    matchedTerms: matchedTermSet.size,
    totalMatches: occurrences.length,
    exactPhraseMatch,
    anchorStart,
    anchorEnd,
  }
}

export function buildMultiTermSnippet(
  text: string,
  terms: readonly string[],
  options?: { fullQuery?: string; radius?: number; ftsRank?: number; alreadyStripped?: boolean },
): MultiTermSnippetResult | null {
  const normalized = options?.alreadyStripped
    ? text.replace(/\s+/g, ' ').trim()
    : stripMarkdownForSearch(text)
  if (!normalized || terms.length === 0) return null
  const match = scoreTextMatch(normalized, terms, options?.fullQuery, options?.ftsRank)
  if (!match) return null

  const radius = options?.radius ?? DEFAULT_SNIPPET_RADIUS
  const maxWidth = radius * 3
  const anchorSpan = match.anchorEnd - match.anchorStart
  const paddingBefore = anchorSpan >= maxWidth ? 16 : Math.min(radius, Math.floor((maxWidth - anchorSpan) / 2))
  const start = Math.max(0, match.anchorStart - paddingBefore)
  const end = Math.min(normalized.length, Math.max(match.anchorEnd + Math.floor(radius / 2), start + maxWidth))
  const prefix = start > 0 ? '…' : ''
  const suffix = end < normalized.length ? '…' : ''

  return {
    snippet: `${prefix}${normalized.slice(start, end).trim()}${suffix}`,
    score: match.score,
    tier: match.tier,
    matchedTerms: match.matchedTerms,
    exactPhraseMatch: match.exactPhraseMatch,
  }
}

function addAllSubstringIndices(lower: string, needle: string, indices: Set<number>): void {
  if (!needle) return
  let from = 0
  while (from <= lower.length - needle.length) {
    const idx = lower.indexOf(needle, from)
    if (idx === -1) break
    for (let offset = 0; offset < needle.length; offset += 1) {
      indices.add(idx + offset)
    }
    from = idx + Math.max(1, needle.length)
  }
}

export function findAllHighlightIndices(
  text: string,
  terms: readonly string[],
  fullQuery?: string,
): number[] {
  if (!text || (terms.length === 0 && !fullQuery)) return []
  const lower = text.toLowerCase()
  const indices = new Set<number>()

  if (fullQuery) {
    const phrase = normalizeSearchPhrase(fullQuery)
    if (phrase.includes(' ')) {
      addAllSubstringIndices(lower, phrase, indices)
    }
  }

  for (const rawTerm of terms) {
    addAllSubstringIndices(lower, rawTerm.toLowerCase(), indices)
  }

  return Array.from(indices).sort((a, b) => a - b)
}
