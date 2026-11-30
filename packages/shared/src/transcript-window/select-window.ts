import type {
  TranscriptWindowAnchor,
  TranscriptWindowBudget,
  TranscriptWindowCoverage,
  TranscriptWindowFragment,
  TranscriptWindowMessage,
  TranscriptWindowRequest,
} from '../environment/transcript-window'

export type { TranscriptWindowBudget }
import { contentDigest } from './content-digest'
import { MAX_FRAGMENT_BYTES, MAX_META_BYTES, type FragmentEntry, type MessageFragments } from './fragment-message'

export const DEFAULT_WINDOW_BUDGET: TranscriptWindowBudget = { maxBytes: 128 * 1024, maxFragments: 48, targetChars: 6000 }
/** A window always fits one fragment and its meta. */
export const MIN_WINDOW_BYTES = MAX_FRAGMENT_BYTES + MAX_META_BYTES + 1024
export const MAX_WINDOW_BYTES = 1024 * 1024
const MAX_WINDOW_FRAGMENTS = 256
const MAX_TARGET_CHARS = 200_000
/** Screens of text a window aims for: the visible one plus overscan. */
const VIEWPORT_SCREENS = 3
/** Rough phone body text cell, CSS px. */
const CHAR_WIDTH = 8
const LINE_HEIGHT = 22
/** Serialized cost of a fragment sent without its body. */
const REF_BYTES = 48

/** Visible characters that fill `screens` screens of a viewport; undefined when it has no area. */
export function viewportChars(viewport: TranscriptWindowRequest['viewport'], screens = VIEWPORT_SCREENS): number | undefined {
  if (!viewport || !(viewport.width > 0) || !(viewport.height > 0)) return undefined
  return Math.round((viewport.width / CHAR_WIDTH) * (viewport.height / LINE_HEIGHT) * screens)
}

/** A request's budget, clamped to the host's limits. */
export function windowBudget(request: Pick<TranscriptWindowRequest, 'budget' | 'viewport'>): TranscriptWindowBudget {
  const asked = request.budget ?? {}
  return {
    maxBytes: clamp(asked.maxBytes ?? DEFAULT_WINDOW_BUDGET.maxBytes, MIN_WINDOW_BYTES, MAX_WINDOW_BYTES),
    maxFragments: clamp(asked.maxFragments ?? DEFAULT_WINDOW_BUDGET.maxFragments, 1, MAX_WINDOW_FRAGMENTS),
    targetChars: clamp(asked.targetChars ?? viewportChars(request.viewport) ?? DEFAULT_WINDOW_BUDGET.targetChars, 1, MAX_TARGET_CHARS),
  }
}

export interface WindowSource {
  /** Messages in the transcript. */
  count: number
  /** Projected, fragmented message at an index; called lazily, newest first for a tail window. */
  at(index: number): MessageFragments
  /** Index of a message id, or -1. */
  indexOf(messageId: string): number
}

export interface SelectedWindow {
  messages: TranscriptWindowMessage[]
  older: TranscriptWindowAnchor | null
  newer: TranscriptWindowAnchor | null
}

/** A unit of a window: one fragment, or a message that has none. */
interface Position { message: number; fragment: number }

/**
 * The fragments a window request covers, under its budget. A tail or `before`
 * window walks back from its anchor, `after` walks forward, and `around` starts
 * at the anchor's message and fills forward, then back. Fragments the client
 * holds with the same digest cost a reference instead of a body, and count
 * toward the visible-text target like any other. With `keepHeld` they never
 * end the walk: it stops before the first unheld fragment past the target.
 */
export function selectTranscriptWindow(
  source: WindowSource,
  request: Pick<TranscriptWindowRequest, 'anchor' | 'direction' | 'have' | 'keepHeld'>,
  budget: TranscriptWindowBudget,
  have = coverageMap(request.have),
): SelectedWindow {
  if (source.count === 0) return { messages: [], older: null, newer: null }
  const units = (index: number) => Math.max(1, source.at(index).fragments.length)
  const selected = new Map<number, { first: number; last: number }>()
  const keepHeld = request.keepHeld === true
  let bytes = 0
  let chars = 0
  let count = 0
  /** Fragments sent with a body, or every fragment without `keepHeld`. */
  let fresh = 0
  const take = (position: Position): boolean => {
    const message = source.at(position.message)
    const held = matchWindowCoverage(have, message)
    const fragment = message.fragments[position.fragment]
    // A message without fragments is held when its meta is.
    const covered = fragment ? held?.f.get(fragment.key) === fragment.digest : held?.meta === message.metaDigest
    let cost = fragment ? (covered ? REF_BYTES : fragment.bytes + REF_BYTES) : 0
    if (!selected.has(position.message)) cost += held?.meta === message.metaDigest ? REF_BYTES : message.metaBytes + REF_BYTES
    const kept = keepHeld && covered
    if (count > 0 && (bytes + cost > budget.maxBytes
      || (!kept && (fresh >= budget.maxFragments || (keepHeld && chars >= budget.targetChars))))) return false
    const range = selected.get(position.message)
    selected.set(position.message, range
      ? { first: Math.min(range.first, position.fragment), last: Math.max(range.last, position.fragment) }
      : { first: position.fragment, last: position.fragment })
    bytes += cost
    chars += fragment?.chars ?? 0
    count++
    if (!kept) fresh++
    return keepHeld || chars < budget.targetChars
  }
  const walk = (from: Position | null, step: (position: Position) => Position | null): boolean => {
    for (let position = from; position; position = step(position)) if (!take(position)) return false
    return true
  }
  const previous = (position: Position): Position | null => position.fragment > 0
    ? { message: position.message, fragment: position.fragment - 1 }
    : position.message > 0 ? { message: position.message - 1, fragment: units(position.message - 1) - 1 } : null
  const next = (position: Position): Position | null => position.fragment < units(position.message) - 1
    ? { message: position.message, fragment: position.fragment + 1 }
    : position.message < source.count - 1 ? { message: position.message + 1, fragment: 0 } : null

  const direction = request.direction ?? 'before'
  if (!request.anchor) {
    const last = source.count - 1
    walk({ message: last, fragment: units(last) - 1 }, previous)
  } else {
    const index = source.indexOf(request.anchor.messageId)
    if (index < 0) throw Object.assign(new Error('History message no longer exists'), { code: 'not_found' })
    const key = request.anchor.key
    const keyed = key === undefined ? -1 : source.at(index).fragments.findIndex((f) => f.key === key)
    // Without a key the anchor is the message's edge; a key that no longer exists (the message
    // was rewritten) pages from the message's far edge, so none of it is skipped.
    const lost = key !== undefined && keyed < 0
    if (direction === 'before') walk(previous({ message: index, fragment: keyed >= 0 ? keyed : lost ? units(index) : 0 }), previous)
    else if (direction === 'after') walk(next({ message: index, fragment: keyed >= 0 ? keyed : lost ? -1 : units(index) - 1 }), next)
    else if (walk({ message: index, fragment: 0 }, next)) walk(previous({ message: index, fragment: 0 }), previous)
  }

  const indexes = [...selected.keys()].sort((a, b) => a - b)
  const messages = indexes.map((index): TranscriptWindowMessage => {
    const message = source.at(index)
    const range = selected.get(index)!
    const held = have.get(message.id)
    const fragments = message.fragments.slice(range.first, range.last + 1)
      .map((fragment) => wireWindowFragment(fragment, held?.f.get(fragment.key)))
    const total = message.fragments.length
    return {
      id: message.id,
      index,
      metaDigest: message.metaDigest,
      ...(held?.meta === message.metaDigest ? {} : { meta: message.meta }),
      fragments,
      omittedBefore: total ? range.first : 0,
      omittedAfter: total ? total - range.last - 1 : 0,
    }
  })
  const last = messages[messages.length - 1]
  if (!last) return { messages: [], older: null, newer: null }
  const endsAtTail = last.index === source.count - 1 && last.omittedAfter === 0
  return {
    messages,
    older: olderWindowAnchor(messages, false),
    newer: endsAtTail ? null : windowAnchor(last, 'last'),
  }
}

/**
 * Where an older page continues a contiguous window: the start of its first
 * message, or with `cutRows` of its partial message, which only the
 * compaction rows of that turn may precede. Null at the transcript start.
 */
export function olderWindowAnchor(
  messages: ReadonlyArray<{ id: string; index: number; omittedBefore: number; fragments: ReadonlyArray<{ key: string }> }>,
  cutRows: boolean | undefined,
): TranscriptWindowAnchor | null {
  const first = messages[0]
  if (!first) return null
  const partial = cutRows ? messages.find((message) => message.omittedBefore > 0) : undefined
  if (!partial && first.index === 0 && first.omittedBefore === 0) return null
  return windowAnchor(partial ?? first, 'first')
}

/** Where a window continues from at one edge of `message`: its first or last held fragment. */
export function windowAnchor(message: { id: string; fragments: ReadonlyArray<{ key: string }> }, edge: 'first' | 'last'): TranscriptWindowAnchor {
  const fragment = edge === 'first' ? message.fragments[0] : message.fragments[message.fragments.length - 1]
  return fragment ? { messageId: message.id, key: fragment.key } : { messageId: message.id }
}

/** Coverage a host reads; a client sends its held window, which never needs more. */
export const MAX_COVERAGE_PAIRS = 2 * MAX_WINDOW_FRAGMENTS
/** Fragments all coverage `prefix` runs of one read may name together. */
export const MAX_PREFIX_FRAGMENTS = 16 * MAX_WINDOW_FRAGMENTS
/** Shortest run worth a manifest instead of its references. */
export const MIN_PREFIX_FRAGMENTS = 8

export type WindowCoverageMap = Map<string, {
  meta?: string
  f: Map<string, string>
  row?: [number, string]
  matchesFragments?: boolean
  prefix?: [number, string, string]
  /** Fragment index the prefix starts at once checked; -1 when it did not match. */
  prefixAt?: number
}>

type RowManifest = { metaDigest: string; fragments: ReadonlyArray<Pick<TranscriptWindowFragment, 'key' | 'digest' | 'contentKey'>> }

/** Identical manifests imply identical bodies, order, content-key stamps and metadata. */
export function windowRowDigest(row: RowManifest, metaDigest = row.metaDigest): string {
  return contentDigest(JSON.stringify([metaDigest, row.fragments.map((f) => [f.key, f.digest, f.contentKey])]))
}

/** Manifest of a run of fragments: identical digests imply the same keys, bodies and content-key stamps in order. */
export function windowRunDigest(fragments: RowManifest['fragments']): string {
  return contentDigest(JSON.stringify(fragments.map((f) => [f.key, f.digest, f.contentKey])))
}

/**
 * `message` with its first `count` fragments, references the client holds,
 * named by their manifest instead. Unchanged when the run is too short or
 * carries a body.
 */
export function withReusedPrefix(message: TranscriptWindowMessage, count: number): TranscriptWindowMessage {
  if (count < MIN_PREFIX_FRAGMENTS || count > message.fragments.length) return message
  const run = message.fragments.slice(0, count)
  if (run.some((fragment) => fragment.body || fragment.append !== undefined)) return message
  return { ...message, reusePrefix: [count, windowRunDigest(run), run[0].key], fragments: message.fragments.slice(count) }
}

export function matchWindowCoverage(have: WindowCoverageMap, message: MessageFragments) {
  const held = have.get(message.id)
  if (held?.prefix && held.prefixAt === undefined) {
    const [count, digest, first] = held.prefix
    const at = message.fragments.findIndex((fragment) => fragment.key === first)
    const run = at < 0 ? [] : message.fragments.slice(at, at + count)
    held.prefixAt = run.length === count && windowRunDigest(run) === digest ? at : -1
    if (held.prefixAt >= 0) for (const fragment of run) held.f.set(fragment.key, fragment.digest)
  }
  if (held?.row && held.matchesFragments === undefined) {
    // Rebuild the client's manifest using its cached metadata and the host's current fragments.
    // Older readers supplied only the combined digest, so they need an exact whole-row match.
    held.matchesFragments = message.fragments.length === held.row[0] && windowRowDigest(message, held.meta) === held.row[1]
    if (held.matchesFragments) {
      held.meta ??= message.metaDigest
      for (const fragment of message.fragments) held.f.set(fragment.key, fragment.digest)
    }
  }
  return held
}

/** Reopen reads send each changed visible fragment whole. */
export function wireWindowFragment(fragment: FragmentEntry, heldDigest?: string): TranscriptWindowFragment {
  return {
    key: fragment.key,
    digest: fragment.digest,
    ...(fragment.contentKey ? { contentKey: fragment.contentKey } : {}),
    ...(heldDigest === fragment.digest ? {} : { body: fragment.body }),
  }
}

export function coverageMap(have: TranscriptWindowCoverage[] | undefined): WindowCoverageMap {
  const map: WindowCoverageMap = new Map()
  let pairs = 0
  let prefixed = 0
  for (const entry of Array.isArray(have) ? have : []) {
    if (pairs >= MAX_COVERAGE_PAIRS) break
    if (!entry || typeof entry.id !== 'string' || !Array.isArray(entry.f)) continue
    const f = new Map<string, string>()
    for (const pair of entry.f) {
      if (++pairs > MAX_COVERAGE_PAIRS) break
      if (!Array.isArray(pair) || typeof pair[0] !== 'string' || typeof pair[1] !== 'string') continue
      f.set(pair[0], pair[1])
    }
    const meta = typeof entry.meta === 'string' ? entry.meta : undefined
    const row = entry.row
    const prefix = entry.prefix
    const named = Array.isArray(prefix) && Number.isSafeInteger(prefix[0]) && prefix[0] > 0 && prefix[0] <= MAX_PREFIX_FRAGMENTS - prefixed
      && typeof prefix[1] === 'string' && typeof prefix[2] === 'string'
      ? { prefix: [prefix[0], prefix[1], prefix[2]] as [number, string, string] } : {}
    if (named.prefix) { prefixed += named.prefix[0]; pairs++ }
    if (Array.isArray(row) && Number.isSafeInteger(row[0]) && row[0] > 0 && row[0] <= MAX_COVERAGE_PAIRS - pairs
      && typeof row[1] === 'string') {
      pairs += row[0]
      map.set(entry.id, { f, meta, row, ...named })
    } else map.set(entry.id, { f, meta, ...named })
  }
  return map
}

function clamp(value: number, min: number, max: number): number {
  return Number.isFinite(value) ? Math.min(max, Math.max(min, Math.floor(value))) : min
}
