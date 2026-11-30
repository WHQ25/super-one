import { heldStateDigests, holdRestoreData, restoreHeldData, restoreHeldState, type HeldRestoreData } from '@superone/shared/transcript-window/restore-data'
import type { AgentEvent } from '@superone/shared/agent-types'
import type { SessionLoadResult } from '@superone/shared/environment'
import {
  desktopWindowHolder,
  isUnservedMethod,
  type TranscriptWindowAnchor,
  type TranscriptWindowBudget,
  type TranscriptWindowRequest,
  type TranscriptWindowResult,
} from '@superone/shared/environment/transcript-window'
import { viewportChars } from '@superone/shared/transcript-window/select-window'
import { TranscriptWindowSync } from '@superone/shared/transcript-window/window-sync'
import {
  applyWindowPatch,
  applyWindowResult,
  windowCoverage,
  windowLookup,
  type TranscriptWindowState,
  type WindowStoreMessage,
} from '@superone/shared/transcript-window/window-store'

/**
 * The most one read of a desktop transcript carries: about three wide
 * screens, not the phone's one short screen. Fold pages stay on DESKTOP_FOLD_BUDGET.
 */
export const DESKTOP_WINDOW_BUDGET: TranscriptWindowBudget = {
  maxBytes: 512 * 1024,
  maxFragments: 160,
  targetChars: 18_000,
}

/** One wide screen, for a pane that is not mounted yet. */
const UNMEASURED_SCREEN_CHARS = DESKTOP_WINDOW_BUDGET.targetChars / 3

/**
 * What one read asks for, sized to the pane. Opening a chat reads the screen
 * it shows, so it paints after the least the link can carry; the chat pages
 * the rows above in once its top edge is within a screen, which a one-screen
 * tail always is. A page of history is the three screens kept around the
 * scrollport, as on the phone.
 */
export function desktopWindowBudget(input: Pick<DesktopWindowOpen, 'anchor' | 'viewport'>): TranscriptWindowBudget {
  const chars = input.anchor ? viewportChars(input.viewport) : viewportChars(input.viewport, 1) ?? UNMEASURED_SCREEN_CHARS
  return { ...DESKTOP_WINDOW_BUDGET, targetChars: Math.min(DESKTOP_WINDOW_BUDGET.targetChars, chars ?? DESKTOP_WINDOW_BUDGET.targetChars) }
}

/**
 * One page behind a fold: about two dozen tool rows, not the transcript
 * window. Opening Detail and each scroll down read another page.
 */
export const DESKTOP_FOLD_BUDGET: TranscriptWindowBudget = {
  maxBytes: 128 * 1024,
  maxFragments: 48,
  targetChars: 6_000,
}

export interface DesktopWindowOpen {
  viewport?: { width: number; height: number }
  sessionId: string
  anchor?: TranscriptWindowAnchor
  direction?: 'before' | 'after' | 'around'
}

const auxiliaryByWindow = new WeakMap<TranscriptWindowSync, HeldRestoreData>()
/** The state of each held window's last tail read, so the next one names what it still holds. */
const stateByWindow = new WeakMap<TranscriptWindowSync, Record<string, unknown>>()
/**
 * The window a tail read let go of when it stopped inside a message (coverage
 * holds at most `MAX_COVERAGE_PAIRS` fragments). Older pages name what it
 * held before their anchor and take the bodies back from it.
 */
const droppedByWindow = new WeakMap<TranscriptWindowSync, TranscriptWindowState>()
/** The cursor of each held window's last read, for a page answered from what main holds. */
const cursorByWindow = new WeakMap<TranscriptWindowSync, Pick<SessionLoadResult, 'cursor' | 'summarized'>>()

type WindowCall = (request: TranscriptWindowRequest & { holder: string }) => Promise<TranscriptWindowResult>

/**
 * Read one remote session's window and fold it into the window main already
 * holds. A tail read keeps pages loaded earlier. Bodies the held window
 * already has are requested by coverage (`have`); a host that lost them is
 * read once more without that claim. A tail read also names the state it
 * holds (`haveState`), so an unchanged session sends neither again.
 */
export async function loadRemoteTranscriptWindow(
  call: WindowCall,
  held: TranscriptWindowSync | null,
  input: DesktopWindowOpen,
): Promise<{ snapshot: SessionLoadResult; held: TranscriptWindowSync }> {
  const placement = input.direction === 'before' ? 'older' : input.direction === 'after' ? 'newer' : 'replace'
  // A patch can move the window start after the chat read its edge: an older
  // page continues from where main's window starts now.
  if (placement === 'older' && held) {
    if (!held.current.older) return { held, snapshot: heldSnapshot(held, input.sessionId) }
    input = { ...input, anchor: held.current.older }
  }
  const auxiliary = !input.anchor && held ? auxiliaryByWindow.get(held) : undefined
  const heldState = !input.anchor && held ? stateByWindow.get(held) : undefined
  const haveState = heldStateDigests(heldState)
  const dropped = held ? droppedByWindow.get(held) : undefined
  const anchorIndex = input.anchor && held?.current.messages.find((message) => message.id === input.anchor!.messageId)?.index
  const covered = held && held.current.messages.length
    ? (placement === 'older' && dropped && input.anchor && heldBefore(dropped.messages, input.anchor, anchorIndex)) || held.current.messages
    : null
  const budget = desktopWindowBudget(input)
  const request = (have: boolean): TranscriptWindowRequest & { holder: string } => ({
    sessionId: input.sessionId,
    holder: desktopWindowHolder(input.sessionId),
    budget,
    includeState: !input.anchor,
    ...(auxiliary ? { haveRestore: auxiliary.revision } : {}),
    ...(haveState ? { haveState } : {}),
    ...(!input.anchor ? { includeSessionRow: true } : {}),
    folds: true,
    cutRows: true,
    keepHeld: true,
    ...(input.anchor ? { anchor: input.anchor, direction: input.direction } : {}),
    ...(have && held && covered ? { have: windowCoverage(covered, held.current.compactRows, held.current.cutRows) } : {}),
  })
  const startedAt = held?.current.older
  let result = await call(request(true))
  // A patch moved the start while the page was read: joining it would leave a gap.
  if (placement === 'older' && held && !sameAnchor(held.current.older, startedAt)) return { held, snapshot: heldSnapshot(held, input.sessionId) }
  let applied = mergeDesktopWindow(held?.current ?? null, result, placement, dropped)
  if (applied.missing.length) {
    result = await call(request(false))
    applied = mergeDesktopWindow(placement === 'replace' ? null : held?.current ?? null, result, placement)
  }
  if (applied.missing.length) throw new Error('Transcript window is missing bodies')
  // Keep the sync the fold pages were loaded into. A new one would drop them.
  const sync = held ?? new TranscriptWindowSync(applied.state)
  if (held) {
    if (!input.anchor) rememberDropped(sync, held.current, applied.state)
    sync.replace(applied.state)
  }
  if (!sync.current.older) droppedByWindow.delete(sync)
  if (!input.anchor) {
    // State first: the restore data's digest covers `realtimeSegments`, which a state claim may have kept.
    result = restoreHeldState(result, heldState)
    const next = result.reusedRestore ? auxiliary : holdRestoreData(result)
    result = restoreHeldData(result, auxiliary)
    if (next) auxiliaryByWindow.set(sync, next)
    else auxiliaryByWindow.delete(sync)
    if (result.state) stateByWindow.set(sync, result.state)
    else stateByWindow.delete(sync)
  }
  cursorByWindow.set(sync, { cursor: result.cursor, ...(result.summarized ? { summarized: true as const } : {}) })
  return {
    held: sync,
    snapshot: windowSnapshot(sync, {
      sessionId: result.sessionId,
      state: result.state ?? {},
      ...(result.sessionRow ? { sessionRow: result.sessionRow } : {}),
      before: null,
      cursor: result.cursor,
      ...(result.restore ? { restore: result.restore } : {}),
      ...(result.summarized ? { summarized: true as const } : {}),
    }),
  }
}

/** `snapshot` with the rows and edges `sync` holds now. */
export function windowSnapshot(sync: TranscriptWindowSync, snapshot: Omit<SessionLoadResult, 'messages' | 'transcriptWindow'>): SessionLoadResult {
  return { ...snapshot, messages: sync.messages(), transcriptWindow: { older: sync.current.older, newer: sync.current.newer, total: sync.current.total } }
}

/** The window main holds, as a page read returns it, for a page that had nothing to add. */
function heldSnapshot(sync: TranscriptWindowSync, sessionId: string): SessionLoadResult {
  const read = cursorByWindow.get(sync)
  return windowSnapshot(sync, {
    sessionId,
    state: {},
    before: null,
    cursor: read?.cursor ?? { sequence: '0', epoch: '', version: 0 },
    ...(read?.summarized ? { summarized: true as const } : {}),
  })
}

function fragmentCount(state: TranscriptWindowState): number {
  return state.messages.reduce((count, message) => count + message.fragments.length, 0)
}

/**
 * Keep the window a tail read or a patch let go of: rows above its new start,
 * or the head of its first message. A smaller window does not replace a
 * larger one still being paged back in.
 */
function rememberDropped(sync: TranscriptWindowSync, previous: TranscriptWindowState, next: TranscriptWindowState): void {
  const first = previous.messages[0]
  if (!first || !next.older) return
  const kept = next.messages.find((message) => message.id === first.id)
  const firstKey = first.fragments[0]?.key
  if (kept && (firstKey === undefined || kept.fragments.some((fragment) => fragment.key === firstKey))) return
  const stashed = droppedByWindow.get(sync)
  if (stashed && fragmentCount(stashed) > fragmentCount(previous)) return
  droppedByWindow.set(sync, previous)
}

/**
 * A window page, once the session stream has handed on what arrived before it.
 * The node sends a page behind the live patches it diffed against the window
 * before the page, and both can arrive in one socket read. The reply settles
 * in a few microtasks while the stream hands each event on through its own,
 * all microtasks, so one macrotask lets those patches apply to the window they
 * were diffed against before the page joins it.
 */
export async function afterStreamedEvents<T>(reply: Promise<T>): Promise<T> {
  const result = await reply
  await new Promise<void>((resolve) => setImmediate(resolve))
  return result
}

/** Window read, or `session.load` when this host does not serve the method. */
export async function readDesktopSessionWindow(args: {
  held: TranscriptWindowSync | null
  input: DesktopWindowOpen
  window: WindowCall
  load: () => Promise<SessionLoadResult>
}): Promise<{ snapshot: SessionLoadResult; held: TranscriptWindowSync | null; via: 'window' | 'load' }> {
  try {
    const loaded = await loadRemoteTranscriptWindow(args.window, args.held, args.input)
    return { snapshot: loaded.snapshot, held: loaded.held, via: 'window' }
  } catch (error) {
    if (!isUnservedMethod(error)) throw error
    return { snapshot: await args.load(), held: null, via: 'load' }
  }
}

export type DesktopWindowPatch = Extract<AgentEvent, { type: 'transcript_window' }>

/** Apply a patch only when it matches the held window; one that does not leaves the window as it was. */
export function applyDesktopWindowPatch(sync: TranscriptWindowSync, event: DesktopWindowPatch): boolean {
  const previous = sync.current
  const { state, stale } = applyWindowPatch(previous, event.patch, windowLookup(previous))
  if (stale) return false
  sync.replace(state)
  rememberDropped(sync, previous, sync.current)
  if (!sync.current.older) droppedByWindow.delete(sync)
  return true
}

/**
 * Apply one desktop window patch and return the rows the chat should paint.
 * Null when the patch no longer matches the held window: the caller reads it again.
 * The fragment bodies stay in main; the renderer receives the materialized rows.
 */
export function presentDesktopWindowPatch(
  sync: TranscriptWindowSync,
  event: DesktopWindowPatch,
): DesktopWindowPatch | null {
  const changed = new Set(event.patch.messages.map((message) => message.id))
  if (!applyDesktopWindowPatch(sync, event)) return null
  const edges = { older: sync.current.older, newer: sync.current.newer, total: sync.current.total }
  return {
    ...event,
    patch: {
      messages: [],
      total: edges.total,
      ...(event.patch.removed?.length ? { removed: event.patch.removed } : {}),
      ...(event.patch.order ? { order: event.patch.order } : {}),
    },
    rows: sync.messages().filter((message) => changed.has(message.id)),
    edges,
  }
}

/** Patches rebuild the window state, so its start is compared by value. */
function sameAnchor(a: TranscriptWindowAnchor | null | undefined, b: TranscriptWindowAnchor | null | undefined): boolean {
  return a === b || (!!a && !!b && a.messageId === b.messageId && a.key === b.key)
}

/**
 * The run of `messages` before `anchor`, ending inside its message. Without
 * the anchor's message, the rows before its index; null when none are.
 */
function heldBefore(messages: readonly WindowStoreMessage[], anchor: TranscriptWindowAnchor, anchorIndex?: number): WindowStoreMessage[] | null {
  const at = messages.findIndex((message) => message.id === anchor.messageId)
  if (at < 0) {
    const run = anchorIndex === undefined ? [] : messages.filter((message) => message.index < anchorIndex)
    return run.length ? run : null
  }
  const message = messages[at]
  // A key main never held is newer than all of it: the reply grew while main was not patched.
  const found = anchor.key === undefined ? 0 : message.fragments.findIndex((fragment) => fragment.key === anchor.key)
  const cut = found < 0 ? message.fragments.length : found
  // A slice is partial, so its coverage lists fragments rather than a whole-row manifest.
  const head = cut > 0 ? [{ ...message, fragments: message.fragments.slice(0, cut), omittedAfter: message.omittedAfter + message.fragments.length - cut }] : []
  const run = [...messages.slice(0, at), ...head]
  return run.length ? run : null
}

function mergeDesktopWindow(
  held: TranscriptWindowState | null,
  result: Pick<TranscriptWindowResult, 'messages' | 'older' | 'newer' | 'total' | 'compactRows' | 'cutRows'>,
  placement: 'replace' | 'older' | 'newer',
  dropped?: TranscriptWindowState,
): { state: TranscriptWindowState; missing: string[] } {
  const lookup = windowLookup(held, dropped ? windowLookup(dropped) : undefined)
  if (placement !== 'replace' || !held || held.newer !== null) return applyWindowResult(held, result, lookup, placement)
  const tail = applyWindowResult(null, result, lookup, 'replace')
  if (tail.missing.length) return tail
  const first = tail.state.messages[0]
  // The tail reaches back across what main holds. One that stops inside a
  // message has a head only its own `older` pages back in: rows held above
  // it would hide that edge.
  if (!first || tail.state.messages.some((message) => message.omittedBefore > 0)) return tail
  const cut = held.messages.findIndex((message) => message.id === first.id)
  if (cut > 0) {
    return { missing: [], state: { ...tail.state, messages: [...held.messages.slice(0, cut), ...tail.state.messages], older: held.older } }
  }
  if (cut < 0) {
    // Only an adjacent tail extends the held range. Across a gap, older history
    // pages back in from the new tail; joining would hide the rows in between.
    const last = held.messages[held.messages.length - 1]
    if (last && last.index + 1 === first.index) {
      return { missing: [], state: { ...tail.state, messages: [...held.messages, ...tail.state.messages], older: held.older } }
    }
  }
  return tail
}
