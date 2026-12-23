import { omitHeldRestoreData, omitHeldState } from '@superone/shared/transcript-window/restore-data'
import { OPERATION_SCOPES } from '@superone/shared/environment'
import {
  DESKTOP_WINDOW_HOLDER_PREFIX,
  TRANSCRIPT_FOLD_METHOD,
  TRANSCRIPT_WINDOW_METHOD,
  TRANSCRIPT_WINDOW_SCHEMA,
  type TranscriptWindowAnchor,
  type TranscriptWindowBudget,
  type TranscriptWindowRequest,
  type TranscriptWindowResult,
} from '@superone/shared/environment/transcript-window'
import { windowBudget } from '@superone/shared/transcript-window/select-window'
import { WindowViews } from '../stream/delivery/window-views'
import { arrayTranscript } from '../stream/delivery/transcript-access'
import type { RpcContext, RpcResult, TranscriptWindowView } from './rpc-context'
import { asRecord, mapThrown, requireScopes } from './rpc-helpers'
import { readSessionRecord, readSessionTarget } from './rpc-session-reads'
import { deliverLoad } from './session-delivery'
import { unsupportedMethodError } from './unsupported'

const MAX_HOLDER_LENGTH = 128
type RpcFailure = Required<Pick<RpcResult, 'error'>>
const invalid = (message: string): RpcFailure => ({ error: { code: 'invalid_argument', message } })

/**
 * `session.transcriptWindow`: a bounded fragment window of a session, read at
 * the same position as its state and cursor. The connection records the
 * window so its live frames carry `transcript_window` patches for it.
 */
export async function handleSessionTranscriptWindow(payload: unknown, ctx: RpcContext, historyNavigation?: boolean): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.readSession)
  if (denied) return denied
  const sessions = ctx.sessions
  if (!sessions) return mapThrown(unsupportedMethodError(TRANSCRIPT_WINDOW_METHOD))
  const p = asRecord(payload)
  const target = readSessionTarget(p, sessions)
  if ('error' in target) return target
  const parsed = parseWindowRequest(p)
  if ('error' in parsed) return parsed
  const { anchor, direction, viewport, budget, have, holder, folds, cutRows, keepHeld } = parsed
  const includeState = parsed.includeState ?? !anchor
  const request = { anchor, direction, have, folds, cutRows, keepHeld, haveRestore: typeof p.haveRestore === 'string' ? p.haveRestore : undefined, haveState: p.haveState as TranscriptWindowRequest['haveState'], includeSessionRow: p.includeSessionRow === true && includeState }
  const limits = windowBudget({ budget, viewport })
  try {
    if (sessions.readTranscriptWindow) {
      // The host reads rows inside `read`, after prepare and before this turn awaits again.
      return await sessions.readTranscriptWindow({
        sessionId: target.sessionId,
        includeState,
        read: (view) => windowResult(ctx, target.sessionId, holder, request, limits, view, includeState, historyNavigation),
      })
    }
    const loaded = await sessions.load({ sessionId: target.sessionId, includeState, full: true })
    return windowResult(ctx, target.sessionId, holder, request, limits, {
      transcript: arrayTranscript(loaded.messages),
      state: loaded.state,
      restore: loaded.restore,
      cursor: loaded.cursor,
    }, includeState, historyNavigation)
  } catch (err) {
    return mapThrown(err)
  }
}

function windowResult(
  ctx: RpcContext,
  sessionId: string,
  holder: string,
  request: Pick<TranscriptWindowRequest, 'anchor' | 'direction' | 'have' | 'folds' | 'cutRows' | 'keepHeld' | 'includeSessionRow' | 'haveRestore' | 'haveState'>,
  budget: TranscriptWindowBudget,
  view: TranscriptWindowView,
  includeState: boolean,
  historyNavigation?: boolean,
): RpcResult {
  const delivery = ctx.streams?.delivery
  const selected = (delivery?.windows ?? new WindowViews()).serve({
    sessionId,
    holder,
    transcript: view.transcript,
    request,
    budget,
  })
  // The desktop paints this window and loads a row's body when it is opened.
  // The view shells live rows only. `deliverLoad` does not summarize a direct
  // link, so the window result says so itself.
  const desktopWindow = Boolean(delivery) && holder.startsWith(DESKTOP_WINDOW_HOLDER_PREFIX)
  if (desktopWindow && !delivery?.views.has(sessionId)) delivery?.views.open(sessionId, true)
  const shaped = deliverLoad({
    sessionId,
    state: view.state,
    messages: [],
    ...(view.restore ? { restore: view.restore } : {}),
    cursor: view.cursor,
    before: null,
  }, delivery)
  const sessionRow = request.includeSessionRow ? chatSessionRow(ctx, sessionId) : null
  const result: TranscriptWindowResult = {
    ...(sessionRow ? { sessionRow } : {}),
    sessionId,
    schema: TRANSCRIPT_WINDOW_SCHEMA,
    compactRows: true,
    ...(selected.cutRows ? { cutRows: true as const } : {}),
    messages: selected.messages,
    older: selected.older,
    newer: selected.newer,
    total: selected.total,
    ...(includeState ? { state: shaped.state, ...(shaped.restore ? { restore: shaped.restore } : {}) } : {}),
    cursor: view.cursor,
    ...(includeState && historyNavigation !== undefined ? { historyNavigation } : {}),
    ...(shaped.summarized || desktopWindow ? { summarized: true as const } : {}),
  }
  // The restore data goes first: it owns `realtimeSegments`, which the state claims then skip.
  return { result: omitHeldState(omitHeldRestoreData(result, request.haveRestore), request.haveState) }
}

/** Only the metadata the desktop uses to adopt a remote row. */
function chatSessionRow(ctx: RpcContext, sessionId: string) {
  const row = readSessionRecord(ctx, sessionId, false)
  if (!row) return null
  const { title, status, harnessId, providerId, acpAgentId, model, effort, permissionMode,
    sandboxMode, apiProviderId, cwd, controlReleased, controlHolder, parentSessionId, continuedFrom, continuedIn } = row
  return { sessionId, title, status, harnessId, providerId, acpAgentId, model, effort,
    permissionMode, sandboxMode, apiProviderId, cwd, controlReleased, controlHolder, parentSessionId,
    ...(continuedFrom ? { continuedFrom } : {}),
    ...(continuedIn ? { continuedIn } : {}),
  }
}

/**
 * `session.transcriptFold`: the next page behind a fold of a window this
 * client holds, read by message id. Folds and their pages are cut the same
 * way on every connection, so any connection may read them.
 */
export async function handleSessionTranscriptFold(payload: unknown, ctx: RpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.readSession)
  if (denied) return denied
  const sessions = ctx.sessions
  if (!sessions) return mapThrown(unsupportedMethodError(TRANSCRIPT_FOLD_METHOD))
  const p = asRecord(payload)
  const target = readSessionTarget(p, sessions)
  if ('error' in target) return target
  if (typeof p.messageId !== 'string' || !p.messageId) return invalid('messageId must be a non-empty string')
  if (typeof p.fold !== 'string' || !p.fold) return invalid('fold must be a non-empty string')
  if (typeof p.revision !== 'string' || !p.revision) return invalid('revision must be a non-empty string')
  if (p.after !== undefined && typeof p.after !== 'string') return invalid('after must be a string')
  const limits = parseBudget(p)
  if ('error' in limits) return limits
  try {
    const message = sessions.detailMessage
      ? sessions.detailMessage(target.sessionId, p.messageId)
      : sessions.messages(target.sessionId).find((candidate) => candidate.id === p.messageId)
    if (!message) return { error: { code: 'not_found', message: 'History message no longer exists' } }
    const result = (ctx.streams?.delivery?.windows ?? new WindowViews()).fold(target.sessionId, message, {
      fold: p.fold, revision: p.revision, ...(typeof p.after === 'string' ? { after: p.after } : {}),
    }, windowBudget(limits))
    return { result }
  } catch (err) {
    return mapThrown(err)
  }
}

type ParsedWindowRequest = Pick<TranscriptWindowRequest, 'anchor' | 'direction' | 'viewport' | 'have' | 'includeState' | 'folds' | 'cutRows' | 'keepHeld'> & {
  budget?: Partial<TranscriptWindowBudget>
  holder: string
}

/** A request's `viewport` and `budget`, checked. */
function parseBudget(p: Record<string, unknown>): Pick<TranscriptWindowRequest, 'viewport' | 'budget'> | RpcFailure {
  let viewport: TranscriptWindowRequest['viewport']
  if (p.viewport !== undefined) {
    const v = asRecord(p.viewport)
    if (!isFiniteNumber(v.width) || !isFiniteNumber(v.height)) return invalid('viewport needs numeric width and height')
    viewport = { width: v.width, height: v.height }
  }
  let budget: Partial<TranscriptWindowBudget> | undefined
  if (p.budget !== undefined) {
    const b = asRecord(p.budget)
    for (const key of ['maxBytes', 'maxFragments', 'targetChars'] as const) {
      if (b[key] !== undefined && !isFiniteNumber(b[key])) return invalid(`budget.${key} must be a number`)
    }
    budget = { maxBytes: b.maxBytes as number | undefined, maxFragments: b.maxFragments as number | undefined, targetChars: b.targetChars as number | undefined }
  }
  return { ...(viewport ? { viewport } : {}), ...(budget ? { budget } : {}) }
}

function parseWindowRequest(p: Record<string, unknown>): ParsedWindowRequest | RpcFailure {
  let anchor: TranscriptWindowAnchor | undefined
  if (p.anchor !== undefined) {
    const a = asRecord(p.anchor)
    if (typeof a.messageId !== 'string' || !a.messageId) return invalid('anchor.messageId must be a non-empty string')
    if (a.key !== undefined && typeof a.key !== 'string') return invalid('anchor.key must be a string')
    anchor = { messageId: a.messageId, ...(typeof a.key === 'string' ? { key: a.key } : {}) }
  }
  if (p.direction !== undefined && p.direction !== 'before' && p.direction !== 'after' && p.direction !== 'around') {
    return invalid('direction must be before|after|around')
  }
  if (p.direction !== undefined && !anchor) return invalid('direction requires an anchor')
  const limits = parseBudget(p)
  if ('error' in limits) return limits
  if (p.have !== undefined && !Array.isArray(p.have)) return invalid('have must be a list')
  if (p.includeState !== undefined && typeof p.includeState !== 'boolean') return invalid('includeState must be boolean')
  if (p.folds !== undefined && typeof p.folds !== 'boolean') return invalid('folds must be boolean')
  if (p.cutRows !== undefined && typeof p.cutRows !== 'boolean') return invalid('cutRows must be boolean')
  if (p.keepHeld !== undefined && typeof p.keepHeld !== 'boolean') return invalid('keepHeld must be boolean')
  if (p.holder !== undefined && (typeof p.holder !== 'string' || p.holder.length > MAX_HOLDER_LENGTH)) return invalid('holder must be a short string')
  return {
    anchor,
    direction: p.direction as ParsedWindowRequest['direction'],
    ...limits,
    have: p.have as TranscriptWindowRequest['have'],
    includeState: p.includeState as boolean | undefined,
    folds: p.folds === true,
    cutRows: p.cutRows === true,
    keepHeld: p.keepHeld === true,
    holder: typeof p.holder === 'string' ? p.holder : '',
  }
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}
