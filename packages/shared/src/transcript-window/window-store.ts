import type { ChatMessage, ContentBlock, ImageAttachment } from '../agent-types'
import type {
  TranscriptFragmentBody,
  TranscriptWindowAnchor,
  TranscriptWindowCoverage,
  TranscriptWindowMessage,
  TranscriptWindowMeta,
  TranscriptWindowPatch,
  TranscriptWindowResult,
} from '../environment/transcript-window'
import { contentKeyStamp, stampContentKey } from '../transcript-boundary'
import { utf8Length } from './content-digest'
import { fragmentDigest } from './fragment-message'
import { MAX_COVERAGE_PAIRS, MAX_PREFIX_FRAGMENTS, MIN_PREFIX_FRAGMENTS, olderWindowAnchor, windowRowDigest, windowRunDigest } from './select-window'
import { textContextPrefix } from './text-cuts'

export interface WindowStoreFragment {
  key: string
  digest: string
  body: TranscriptFragmentBody
  /** A fold shown past its first pages: the last inner fragment it follows. */
  after?: string
  /** Content key of this fragment's block in the whole message. */
  contentKey?: string
}

/** A message as a client holds it: a contiguous run of its fragments. */
export interface WindowStoreMessage {
  id: string
  index: number
  metaDigest: string
  meta: TranscriptWindowMeta
  fragments: WindowStoreFragment[]
  omittedBefore: number
  omittedAfter: number
}

/** The contiguous window a client holds. */
export interface TranscriptWindowState {
  compactRows?: true
  /** The host serves contiguous windows that may start with a turn's compaction rows. */
  cutRows?: true
  messages: WindowStoreMessage[]
  older: TranscriptWindowAnchor | null
  newer: TranscriptWindowAnchor | null
  total: number
}

/** Bodies a client kept from earlier windows (its cache), addressed by digest. */
export interface WindowBodyLookup {
  message?(id: string): WindowStoreMessage | undefined
  /** `count` held fragments of a message from key `first`, matching manifest `digest`. */
  run?(messageId: string, first: string, count: number, digest: string): WindowStoreFragment[] | undefined
  body(messageId: string, key: string, digest: string): TranscriptFragmentBody | undefined
  meta(messageId: string, digest: string): TranscriptWindowMeta | undefined
}

export const EMPTY_WINDOW_LOOKUP: WindowBodyLookup = { body: () => undefined, meta: () => undefined }

/** Looks bodies up in a held window first, then in `fallback`. */
export function windowLookup(state: TranscriptWindowState | null, fallback: WindowBodyLookup = EMPTY_WINDOW_LOOKUP): WindowBodyLookup {
  const byId = new Map(state?.messages.map((message) => [message.id, message]))
  return {
    message: (id) => byId.get(id) ?? fallback.message?.(id),
    run: (messageId, first, count, digest) => heldRun(byId.get(messageId), first, count, digest) ?? fallback.run?.(messageId, first, count, digest),
    body: (messageId, key, digest) => byId.get(messageId)?.fragments.find((f) => f.key === key && f.digest === digest)?.body
      ?? fallback.body(messageId, key, digest),
    meta: (messageId, digest) => {
      const held = byId.get(messageId)
      return held?.metaDigest === digest ? held.meta : fallback.meta(messageId, digest)
    },
  }
}

export interface WindowApplyResult {
  state: TranscriptWindowState
  /** Messages whose bodies the client lacked: the window must be fetched again without claiming them. */
  missing: string[]
}

/**
 * Take a window result in. `replace` adopts it as the held window; `older`
 * and `newer` join it to the held window's start or end, merging the message
 * the two share.
 */
export function applyWindowResult(
  state: TranscriptWindowState | null,
  result: Pick<TranscriptWindowResult, 'messages' | 'older' | 'newer' | 'total' | 'compactRows' | 'cutRows'>,
  lookup: WindowBodyLookup,
  placement: 'replace' | 'older' | 'newer' = 'replace',
): WindowApplyResult {
  const missing: string[] = []
  const resolved = result.messages.flatMap((message) => {
    const held = resolveMessage(message, lookup.message?.(message.id), lookup)
    if (!held) missing.push(message.id)
    return held ? [held] : []
  })
  const capability = { ...(result.compactRows ? { compactRows: true as const } : {}), ...(result.cutRows ? { cutRows: true as const } : {}) }
  if (missing.length || !state || placement === 'replace') {
    return { state: { ...capability, messages: resolved, older: result.older, newer: result.newer, total: result.total }, missing }
  }
  if (placement === 'older') {
    const messages = joinMessages(resolved, state.messages, 'after')
    // The page's anchor is its own first row. Once it completes a cut turn, the
    // compaction rows held ahead of that turn are already here: continue above them.
    const older = capability.cutRows && result.older ? olderWindowAnchor(messages, true) : result.older
    return { state: { ...capability, messages, older, newer: state.newer, total: result.total }, missing }
  }
  return { state: { ...capability, messages: joinMessages(state.messages, resolved, 'before'), older: state.older, newer: result.newer, total: result.total }, missing }
}

/**
 * Two adjacent runs. Each message they share stays where the held run has
 * it, keeps the held meta, as the host records it, and gains the page's
 * fragments; the page's other rows go on the far side of the held run. A
 * shared message need not sit at the seam: compaction rows held ahead of a
 * partial turn come back with the page that completes it. Positions, not
 * held indexes, order the result: an insertion moves indexes without a patch.
 */
function joinMessages(before: WindowStoreMessage[], after: WindowStoreMessage[], held: 'before' | 'after'): WindowStoreMessage[] {
  const [heldRun, page] = held === 'before' ? [before, after] : [after, before]
  const paged = new Map(page.map((message) => [message.id, message]))
  const merged = heldRun.map((kept) => {
    const other = paged.get(kept.id)
    if (!other) return kept
    const [earlier, later] = held === 'before' ? [kept, other] : [other, kept]
    const keys = new Set(kept.fragments.map((fragment) => fragment.key))
    const added = other.fragments.filter((fragment) => !keys.has(fragment.key))
    if (!added.length && earlier.omittedBefore === kept.omittedBefore && later.omittedAfter === kept.omittedAfter) return kept
    return {
      ...kept,
      fragments: held === 'before' ? [...kept.fragments, ...added] : [...added, ...kept.fragments],
      omittedBefore: earlier.omittedBefore,
      omittedAfter: later.omittedAfter,
    }
  })
  const heldIds = new Set(heldRun.map((message) => message.id))
  const rest = page.filter((message) => !heldIds.has(message.id))
  return held === 'before' ? [...merged, ...rest] : [...rest, ...merged]
}

export interface WindowPatchResult {
  state: TranscriptWindowState
  /** A fragment or meta could not be rebuilt: the held window must be fetched again. */
  stale: boolean
}

/** Apply a live patch to the held window; digests make a repeated patch a no-op. */
export function applyWindowPatch(state: TranscriptWindowState, patch: TranscriptWindowPatch, lookup: WindowBodyLookup = EMPTY_WINDOW_LOOKUP): WindowPatchResult {
  let stale = false
  const removed = new Set(patch.removed ?? [])
  const byId = new Map(state.messages.filter((message) => !removed.has(message.id)).map((message) => [message.id, message]))
  const added: WindowStoreMessage[] = []
  for (const message of patch.messages) {
    const existing = byId.get(message.id)
    const next = resolveMessage(message, existing, lookup)
    if (!next) { stale = true; continue }
    if (!existing) added.push(next)
    byId.set(message.id, next)
  }
  let messages: WindowStoreMessage[]
  if (patch.order) {
    messages = patch.order.flatMap((id) => {
      const message = byId.get(id)
      if (!message) stale = true
      return message ? [message] : []
    })
  } else {
    messages = state.messages.filter((message) => !removed.has(message.id)).map((message) => byId.get(message.id)!)
    messages.push(...added.sort((a, b) => a.index - b.index))
  }
  // A message that entered with only its newest fragments, or a removed first message, moves where older pages start.
  const older = messages.length ? olderWindowAnchor(messages, state.cutRows) : state.older
  return { state: { ...state, messages, older, total: patch.total }, stale }
}

function heldRun(message: WindowStoreMessage | undefined, first: string, count: number, digest: string): WindowStoreFragment[] | undefined {
  const at = message ? message.fragments.findIndex((fragment) => fragment.key === first) : -1
  const run = at < 0 ? [] : message!.fragments.slice(at, at + count)
  return run.length === count && windowRunDigest(run) === digest ? run : undefined
}

function resolveMessage(message: TranscriptWindowMessage, existing: WindowStoreMessage | undefined, lookup: WindowBodyLookup): WindowStoreMessage | null {
  if (message.reuseRow !== undefined) {
    if (!existing || existing.omittedBefore || existing.omittedAfter
      || windowRowDigest(existing) !== message.reuseRow) return null
    return existing.index === message.index ? existing : { ...existing, index: message.index }
  }
  if (message.metaDigest === undefined) return null
  const meta = message.meta ?? (existing?.metaDigest === message.metaDigest ? existing.meta : lookup.meta(message.id, message.metaDigest))
  if (!meta) return null
  const fragments: WindowStoreFragment[] = []
  if (message.reusePrefix) {
    const [count, digest, first] = message.reusePrefix
    // A page back can name a run the held window let go of; the lookup still has it.
    const run = heldRun(existing, first, count, digest) ?? lookup.run?.(message.id, first, count, digest)
    if (!run) return null
    fragments.push(...run)
  }
  for (const fragment of message.fragments) {
    const held = existing?.fragments.find((candidate) => candidate.key === fragment.key)
    let body = fragment.body
    if (!body && fragment.append !== undefined && held?.body.kind === 'text') {
      const grown: TranscriptFragmentBody = { ...held.body, text: held.body.text + fragment.append }
      if (fragmentDigest(grown) === fragment.digest) body = grown
    }
    if (!body && held?.digest === fragment.digest) body = held.body
    body ??= lookup.body(message.id, fragment.key, fragment.digest)
    if (!body) return null
    const reused = held?.digest === fragment.digest ? held : undefined
    const contentKey = fragment.contentKey ?? reused?.contentKey
    fragments.push(reused && reused.contentKey === contentKey ? reused
      : { ...(reused ?? { key: fragment.key, digest: fragment.digest, body }), ...(contentKey ? { contentKey } : {}) })
  }
  const unchanged = existing && existing.metaDigest === message.metaDigest && existing.index === message.index
    && existing.omittedBefore === message.omittedBefore && existing.omittedAfter === message.omittedAfter
    && existing.fragments.length === fragments.length && fragments.every((fragment, i) => fragment === existing.fragments[i])
  if (unchanged) return existing
  return {
    id: message.id,
    index: message.index,
    metaDigest: message.metaDigest,
    meta,
    fragments,
    omittedBefore: message.omittedBefore,
    omittedAfter: message.omittedAfter,
  }
}

const materialized = new WeakMap<WindowStoreMessage, ChatMessage>()

function copyContentKey(from: ContentBlock, to: ContentBlock): void {
  const stamp = contentKeyStamp(from)
  if (stamp) stampContentKey(to, stamp.key, stamp.start, stamp.prefix)
}

/**
 * The renderable message for a held one. A partial message is marked with
 * `metadata.window` and never mistaken for the complete one: copy and export
 * fetch the whole message. The same held object yields the same message, so
 * identity-based paint diffs still see only what changed.
 */
export function materializeWindowMessage(message: WindowStoreMessage): ChatMessage {
  const cached = materialized.get(message)
  if (cached) return cached
  const content: ContentBlock[] = []
  const attachments: ImageAttachment[] = []
  let textBlock: string | null = null
  for (const fragment of message.fragments) {
    const body = fragment.body
    if (body.kind === 'attachment') { attachments.push(body.attachment); textBlock = null; continue }
    if (body.kind === 'block') {
      const block = fragment.contentKey ? { ...body.block } as ContentBlock : body.block
      if (fragment.contentKey) stampContentKey(block, fragment.contentKey)
      content.push(block)
      textBlock = null
      continue
    }
    if (body.kind === 'omitted') {
      content.push({ type: 'notice', id: `window:${fragment.key}`, level: 'info', kind: 'omitted', text: '', ...(body.toolBody ? { toolBody: body.toolBody } : {}) })
      textBlock = null
      continue
    }
    if (body.kind === 'fold') {
      content.push({ type: 'notice', id: `window:${fragment.key}`, level: 'info', kind: 'fold', text: '',
        fold: { ...body.summary, messageId: message.id, key: fragment.key, revision: body.revision, ...(fragment.after ? { after: fragment.after } : {}) } })
      textBlock = null
      continue
    }
    const block = fragment.key.slice(0, fragment.key.lastIndexOf('~'))
    const last = content[content.length - 1]
    if (textBlock === block && last && (last.type === 'text' || last.type === 'plan')) {
      const merged = { ...last, text: last.text + body.text }
      content[content.length - 1] = merged
      copyContentKey(last, merged)
    } else {
      const prefix = textContextPrefix(body.context)
      const created = { ...body.head, text: prefix + body.text } as ContentBlock
      content.push(created)
      if (fragment.contentKey) stampContentKey(created, fragment.contentKey, body.offset, prefix.length)
      textBlock = block
    }
  }
  // Without its head, a row's blocks no longer sit where their keys say: the stamps travel with them.
  if (message.omittedBefore > 0) {
    for (const block of content) {
      const stamp = contentKeyStamp(block)
      if (stamp) block.windowKey = stamp
    }
  }
  const partial = message.omittedBefore > 0 || message.omittedAfter > 0
  const metadata = message.meta.metadata && partial
    ? (({ transcriptBoundary: _boundary, ...rest }) => rest)(message.meta.metadata)
    : message.meta.metadata
  const result: ChatMessage = {
    ...message.meta,
    content,
    ...(attachments.length ? { attachments } : {}),
    ...(metadata || partial ? {
      metadata: { ...metadata, ...(partial ? { window: { omittedBefore: message.omittedBefore, omittedAfter: message.omittedAfter } } : {}) },
    } : {}),
  }
  if (!result.metadata) delete result.metadata
  materialized.set(message, result)
  return result
}

/**
 * Coverage of the held window, newest first, bounded to what a host reads.
 * With `prefixes` (a host that serves `cutRows`), a run that is not a whole
 * settled row is named by one manifest, all but its last fragment, which a
 * streaming reply is still growing.
 */
export function windowCoverage(messages: readonly WindowStoreMessage[], compactRows = false, prefixes = false): TranscriptWindowCoverage[] {
  const coverage: TranscriptWindowCoverage[] = []
  let pairs = 0
  let prefixed = 0
  for (let i = messages.length - 1; i >= 0 && pairs < MAX_COVERAGE_PAIRS; i--) {
    const message = messages[i]
    const count = message.fragments.length
    if (compactRows && message.meta.status !== 'streaming' && !message.omittedBefore && !message.omittedAfter
      && count > 0 && count <= MAX_COVERAGE_PAIRS - pairs) {
      coverage.push({ id: message.id, meta: message.metaDigest, f: [], row: [count, windowRowDigest(message)] })
      pairs += count
      continue
    }
    const run = Math.min(count - 1, MAX_PREFIX_FRAGMENTS - prefixed)
    if (prefixes && run >= MIN_PREFIX_FRAGMENTS && pairs + 2 <= MAX_COVERAGE_PAIRS) {
      // The newest part of a run longer than what is left; the rest pages back in.
      const named = message.fragments.slice(count - 1 - run, count - 1)
      const last = message.fragments[count - 1]
      coverage.push({ id: message.id, meta: message.metaDigest, f: [[last.key, last.digest]], prefix: [run, windowRunDigest(named), named[0].key] })
      prefixed += run
      pairs += 2
      continue
    }
    const f: Array<[string, string]> = []
    for (let j = message.fragments.length - 1; j >= 0 && pairs < MAX_COVERAGE_PAIRS; j--, pairs++) {
      f.unshift([message.fragments[j].key, message.fragments[j].digest])
    }
    coverage.push({ id: message.id, meta: message.metaDigest, f })
  }
  return coverage
}

/**
 * Drop the oldest held fragments until the bodies fit `maxBytes`. The newest
 * fragment always stays; the window's start moves to the first one kept.
 */
export function trimWindowState(state: TranscriptWindowState, maxBytes: number): TranscriptWindowState {
  let bytes = 0
  const kept: WindowStoreMessage[] = []
  for (let i = state.messages.length - 1; i >= 0; i--) {
    const message = state.messages[i]
    bytes += utf8Length(JSON.stringify(message.meta))
    let start = message.fragments.length
    while (start > 0) {
      const size = utf8Length(JSON.stringify(message.fragments[start - 1].body))
      if (bytes + size > maxBytes && (kept.length || start < message.fragments.length)) break
      bytes += size
      start--
    }
    if (start === 0) { kept.unshift(message); continue }
    if (start < message.fragments.length) {
      kept.unshift({ ...message, fragments: message.fragments.slice(start), omittedBefore: message.omittedBefore + start })
    }
    const first = kept[0]
    return { ...state, messages: kept, older: first ? olderWindowAnchor(kept, state.cutRows) : state.older }
  }
  return state
}
