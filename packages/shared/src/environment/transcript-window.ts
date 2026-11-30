import type { ChatMessage, ContentBlock, ImageAttachment, ProcessFoldSummary } from '../agent-types'
import type { SessionLoadCursor, SessionRestoreFacts } from './session-messages'

/**
 * `session.transcriptWindow`: a bounded window of a session transcript cut into
 * addressable fragments, for clients (the phone) that cannot afford whole
 * messages. A fragment is one atomic content block, or one prefix-stable slice
 * of a text block, so a growing reply keeps its earlier fragment keys. Its
 * `digest` hashes the projected body: a client that already holds the digest
 * gets the key without the body, whatever happened to the host's change history.
 */

/** Bumped when fragment cutting, keys or bodies change shape; cached windows of another schema are misses. */
export const TRANSCRIPT_WINDOW_SCHEMA = 1

export interface TranscriptWindowBudget {
  /** Hard ceiling on the serialized result, state and facts excluded. */
  maxBytes: number
  maxFragments: number
  /** Visible characters wanted; met by held and sent fragments alike. */
  targetChars: number
}

/** A fragment, or the start of a message when `key` is absent. */
export interface TranscriptWindowAnchor {
  messageId: string
  key?: string
}

/** Fragments a client holds for one message, so the host can omit their bodies. */
export interface TranscriptWindowCoverage {
  id: string
  /** Digest of the held message meta. With `row`, also lets the host verify cached fragments across a metadata change. */
  meta?: string
  /** `[key, digest]` per held fragment. */
  f: Array<[string, string]>
  /** A complete, settled row held at this fragment count and manifest digest. */
  row?: [count: number, digest: string]
  /**
   * A run of held fragments named by one manifest digest (`windowRunDigest`)
   * instead of a pair each: `count` fragments from key `first`. A host that
   * matches it answers with `reusePrefix`. Sent to hosts that serve `cutRows`.
   */
  prefix?: [count: number, digest: string, first: string]
}

export interface TranscriptWindowRequest {
  sessionId: string
  projectId?: string
  /** Absent: the newest content (the live tail). */
  anchor?: TranscriptWindowAnchor
  /** Relative to `anchor`; `around` starts at the anchor's message. Default `before`. */
  direction?: 'before' | 'after' | 'around'
  /** CSS pixels, to estimate how much text fills a screen. */
  viewport?: { width: number; height: number }
  budget?: Partial<TranscriptWindowBudget>
  have?: TranscriptWindowCoverage[]
  /** Restore state and facts; defaults to true for a tail window only. */
  includeState?: boolean
  /** Digest of voice history and App contexts retained for this reader. */
  haveRestore?: string
  /** Digest per top-level `state` key this reader retains from its last read of the session. */
  haveState?: Record<string, string>
  /** Include the desktop chat header at the same cursor as its transcript. */
  includeSessionRow?: boolean
  /**
   * The client renders `fold` fragments: each run of process a settled turn
   * collapses under its compact Detail header comes as one fold, read on
   * expand through `session.transcriptFold`.
   */
  folds?: boolean
  /**
   * The client anchors older pages at the window's partial message and joins
   * pages by message id, so the host may put the compaction rows that cut the
   * window's first turn ahead of it.
   */
  cutRows?: boolean
  /**
   * Fragments the client holds (`have`) neither end the walk nor count toward
   * `maxFragments`: a tail read reaches back across the held range instead of
   * cutting it to one screen.
   */
  keepHeld?: boolean
}

/** Rendering context a slice needs to start mid-block. */
export interface TextFragmentContext {
  /** Opening fence line of a code block the slice starts inside. */
  fence?: string
  /** Header and delimiter rows of a table the slice starts inside. */
  table?: string
  /** Header line of an insight the slice starts inside. */
  insight?: string
}

export type TextLikeBlock = Extract<ContentBlock, { type: 'text' | 'plan' }>
/** A text-like block's attributes without its text. */
export type TextFragmentHead = TextLikeBlock extends infer B ? B extends TextLikeBlock ? Omit<B, 'text'> : never : never

export type TranscriptFragmentBody =
  | { kind: 'text'; head: TextFragmentHead; offset: number; text: string; context?: TextFragmentContext }
  | { kind: 'block'; block: ContentBlock }
  /** One of a user message's attachments, which carry their preview bytes. */
  | { kind: 'attachment'; attachment: ImageAttachment }
  /** An atomic block whose projection alone exceeds a fragment. */
  | { kind: 'omitted'; blockType: string; bytes: number; toolBody?: import('../transcript-window/tool-body').ToolBodyRef }
  /** A run of collapsed process; `revision` hashes the fragments behind it. */
  | { kind: 'fold'; revision: string; summary: ProcessFoldSummary }

export interface TranscriptWindowFragment {
  key: string
  digest: string
  /** Absent when the client holds this digest (coverage, or a live patch's unchanged fragment). */
  body?: TranscriptFragmentBody
  /** Live patches only: text appended to the held body of this key; the result hashes to `digest`. */
  append?: string
  /** Content key of this fragment's block in the whole message. Not part of the body digest. */
  contentKey?: string
}

/** A message without content or attachments, heavy duplicates removed. */
export type TranscriptWindowMeta = Omit<ChatMessage, 'content' | 'attachments'>

export interface TranscriptWindowMessage {
  /** The requested complete row matched. Its cached meta and fragments can be reused together. */
  reuseRow?: string
  id: string
  /** Absolute position in the transcript. */
  index: number
  /** A reused row's manifest already covers this digest. */
  metaDigest?: string
  /** Absent when the client holds `metaDigest`. */
  meta?: TranscriptWindowMeta
  /**
   * The listed run starts with `count` fragments the client holds from key
   * `first`, matching manifest `digest`; `fragments` lists only the ones after
   * them. A window read sends it for a coverage `prefix`, a patch for a
   * `cutRows` holder's unchanged leading fragments.
   */
  reusePrefix?: [count: number, digest: string, first: string]
  /** Contiguous, in content order. */
  fragments: TranscriptWindowFragment[]
  /** Fragments of this message before / after the listed ones. */
  omittedBefore: number
  omittedAfter: number
}

export interface TranscriptWindowResult {
  /** This host recognizes a row manifest in coverage. */
  compactRows?: true
  /** The window is contiguous and may start with the compaction rows of its first turn (request `cutRows`). */
  cutRows?: true
  sessionRow?: Record<string, unknown>
  sessionId: string
  schema: number
  /** Contiguous messages in transcript order. */
  messages: TranscriptWindowMessage[]
  /** Where an older window starts from; null at the start of the transcript. */
  older: TranscriptWindowAnchor | null
  /** Where a newer window starts from; null when the window reaches the live tail. */
  newer: TranscriptWindowAnchor | null
  total: number
  /** The host serves session.historyIndex for this reader. Included on a restore. */
  historyNavigation?: boolean
  /** Omitted auxiliary arrays match the exact haveRestore offered by this read. */
  reusedRestore?: string
  /** `state` keys left out because the reader's `haveState` digest matched; the reader keeps its copy. */
  reusedState?: string[]
  state?: Record<string, unknown>
  restore?: SessionRestoreFacts
  cursor: SessionLoadCursor
  summarized?: true
}

/**
 * Live changes to the window a connection holds, carried by the
 * `transcript_window` agent event in place of the content events it summarizes.
 * Applying one twice is harmless: fragments are digest-checked.
 */
export interface TranscriptWindowPatch {
  /** Changed or new messages; each lists every held fragment, bodies only where changed. */
  messages: TranscriptWindowMessage[]
  removed?: string[]
  /** Held message ids in order, when membership or order changed. */
  order?: string[]
  total: number
}

export const TRANSCRIPT_WINDOW_METHOD = 'session.transcriptWindow'

/** Distinct changed files a fold lists; the rest only count. */
export const MAX_FOLD_FILES = 100

/**
 * `session.transcriptFold`: the next page behind a fold, in content order,
 * bodies included. A page ends on a content-block boundary, after the results
 * of the calls it holds.
 */
export const TRANSCRIPT_FOLD_METHOD = 'session.transcriptFold'

export interface TranscriptFoldRequest {
  sessionId: string
  projectId?: string
  messageId: string
  /** The fold's fragment key. */
  fold: string
  /** The fold's revision as the client holds it; a changed fold fails `failed_precondition`. */
  revision: string
  /** Last inner fragment the client holds; absent for the first page. */
  after?: string
  viewport?: { width: number; height: number }
  budget?: Partial<TranscriptWindowBudget>
}

export interface TranscriptFoldResult {
  sessionId: string
  messageId: string
  fold: string
  revision: string
  fragments: Array<Required<Pick<TranscriptWindowFragment, 'key' | 'digest' | 'body'>>>
  /** The fold past this page; null when the page reached its end. */
  rest: ProcessFoldSummary | null
}

/** One holder per remote session a controlling desktop shows. `serve` drops a holder's other sessions, so holders are not shared across sessions. */
export const DESKTOP_WINDOW_HOLDER_PREFIX = 'desktop:'

export function desktopWindowHolder(sessionId: string): string {
  const holder = `${DESKTOP_WINDOW_HOLDER_PREFIX}${sessionId}`
  return holder.length <= 128 ? holder : holder.slice(0, 128)
}

/** True when this connection's desktop is showing the session through a transcript window. */
export function desktopShowsSession(holders: readonly string[]): boolean {
  return holders.some((holder) => holder.startsWith(DESKTOP_WINDOW_HOLDER_PREFIX))
}

/**
 * A host that does not serve a method: hosts that know of it but lack the
 * port mark the error `unsupported`; hosts older than it answer `unknown method`.
 */
export function isUnservedMethod(error: unknown): boolean {
  const { code, message, details } = (error ?? {}) as { code?: string; message?: string; details?: { unsupported?: unknown } }
  return code === 'not_found' && (details?.unsupported === true || (typeof message === 'string' && message.startsWith('unknown method:')))
}

/**
 * A `transcript_window` event envelope. It takes the session version of the
 * frame's last event for its session, so readers that skip a version they
 * already saw must still take it.
 */
export function isTranscriptWindowEnvelope(envelope: { payload: unknown }): boolean {
  return (envelope.payload as { event?: { type?: unknown } } | null)?.event?.type === 'transcript_window'
}
