import type { BrowserWindow, WebContents } from 'electron'
import { randomUUID } from 'crypto'
import { AgentIpcChannels } from '@superone/shared/agent-types'
import { isChromeTabId } from '@superone/shared/chrome-bridge-protocol'
import log from '../logger'
import { currentHostActionConnection } from '../mcp/artifact-registry'
import { rememberTabDriver } from './browser-tab-drivers'
import { chromeBridgeIsConnected, chromeWebContentsId, ownerChromeCookieBrowser, tryChromeBrowserCall } from './chrome-browser'
import { holdHostPainting, withHostPainting } from './host-paint-lease'
import { remoteSessionKey } from '@superone/shared/remote-resource-key'

export type BrowserAutomationOp =
  | 'snapshot'
  | 'query'
  | 'inspect'
  | 'screenshot'
  | 'click'
  | 'hover'
  | 'type'
  | 'navigate'
  | 'wait_for'
  | 'press'
  | 'scroll'
  | 'drag'
  | 'select'
  | 'open'
  | 'close'
  | 'evaluate'
  | 'tabs'
  | 'resolveWebContentsId'
  | 'ownedWebContentsIds'
  | 'resolvePoint'
  | 'emulateViewport'
  | 'focusView'
  | 'focusGuardBegin'
  | 'focusGuardEnd'
  | 'recordStart'
  | 'recordStop'
  | 'miniappPreview'
  | 'miniappReload'
  | 'miniappOpen'
  // Desktop layout control (layout_snapshot / layout_act) rides the same renderer call channel.
  | 'layoutSnapshot'
  | 'layoutAct'
  | 'tabPresentation'

interface PendingCall {
  cleanup?: () => void
  resolve: (result: unknown) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
  op: BrowserAutomationOp
  contents: WebContents
}

const BROWSER_CALL_TIMEOUT_MS = 30_000

/** How a failed call names itself to the agent: layout ops are not browser automation. */
function callLabel(op: BrowserAutomationOp): string {
  return op === 'layoutSnapshot' || op === 'layoutAct' || op === 'tabPresentation' ? 'Layout control' : 'Browser automation'
}

const pendingCalls = new Map<string, PendingCall>()

/**
 * A call the renderer was running when its document went away can never be
 * answered: a reload or crash takes the automation host and its in-flight work
 * with it. Fail those calls at once with the reason instead of leaving the agent
 * waiting out the timeout. No retry here: an action may have partly run.
 */
const watchedRenderers = new WeakSet<WebContents>()

function failCallsOnRendererLoss(contents: WebContents): void {
  if (watchedRenderers.has(contents)) return
  watchedRenderers.add(contents)
  const failInFlight = (reason: string) => {
    for (const [callId, pending] of pendingCalls) {
      if (pending.contents !== contents) continue
      clearTimeout(pending.timer)
      pending.cleanup?.()
      pendingCalls.delete(callId)
      pending.reject(new Error(
        `${callLabel(pending.op)} '${pending.op}' was interrupted: ${reason}. It may have partly run; check the page before retrying.`,
      ))
    }
  }
  // did-navigate, not did-start-navigation: only a committed navigation has
  // replaced the document that was running the call.
  contents.on('did-navigate', () => failInFlight('the SuperOne window reloaded while it ran'))
  contents.on('render-process-gone', (_event, details) => failInFlight(`the SuperOne window's renderer exited (${details.reason})`))
  contents.once('destroyed', () => failInFlight('the SuperOne window closed'))
}

let getMainWindow: (() => BrowserWindow | null) | null = null

export function initBrowserAutomation(windowGetter: () => BrowserWindow | null): void {
  getMainWindow = windowGetter
}

/**
 * A recording reads the guest's pixels from recordStart until recordStop, so the
 * app window keeps compositing for that whole span (see host-paint-lease). The
 * renderer caps a recording at 60s; the timer releases a lease whose recordStop
 * never arrives.
 */
const RECORDING_LEASE_MAX_MS = 70_000
const recordingLeases = new Map<string, { release: () => void; timer: ReturnType<typeof setTimeout> }>()

function releaseRecordingLease(recordingId: unknown): void {
  if (typeof recordingId !== 'string') return
  const lease = recordingLeases.get(recordingId)
  if (!lease) return
  recordingLeases.delete(recordingId)
  clearTimeout(lease.timer)
  lease.release()
}

async function startRecording(win: BrowserWindow, call: () => Promise<unknown>): Promise<unknown> {
  const release = holdHostPainting(win)
  try {
    const started = await call()
    const recordingId = (started as { recordingId?: unknown } | null)?.recordingId
    if (typeof recordingId !== 'string') {
      release()
      return started
    }
    const timer = setTimeout(() => releaseRecordingLease(recordingId), RECORDING_LEASE_MAX_MS)
    recordingLeases.set(recordingId, { release, timer })
    return started
  } catch (error) {
    release()
    throw error
  }
}

function ownerFor(sessionId: string): { owner: string; connectionId: string | null } {
  const connectionId = currentHostActionConnection()
  return { owner: connectionId ? remoteSessionKey(connectionId, sessionId) : sessionId, connectionId }
}

/**
 * What a session is held to in the browser, beyond owning its tabs: the one
 * built-in profile its tabs live in, and whether it may drive the user's own
 * Chrome through the extension. Null for a session held to nothing more.
 */
export interface BrowserSessionPolicy {
  profileId: string
  userChrome: boolean
}

/** Set by the bots feature, whose sessions browse in a profile of their own. */
let sessionPolicy: ((sessionId: string) => Promise<BrowserSessionPolicy | null>) | null = null

export function setBrowserSessionPolicy(policy: ((sessionId: string) => Promise<BrowserSessionPolicy | null>) | null): void {
  sessionPolicy = policy
}

function dispatchOwned(sessionId: string, op: BrowserAutomationOp, input: unknown, signal?: AbortSignal): Promise<unknown> {
  const send = (pin?: string): Promise<unknown> => {
    const win = getMainWindow?.()
    if (!win || win.isDestroyed()) return Promise.reject(new Error('No renderer window available for browser automation'))
    const { owner, connectionId } = ownerFor(sessionId)
    const routedInput = connectionId || pin
      // The renderer opens the session's tabs in the pinned profile and shows it no tab outside it.
      ? { ...(input as object), ...(connectionId ? { __layoutOwnerKey: owner } : {}), ...(pin ? { __profilePin: pin } : {}) }
      : input
    return dispatchBrowserAutomation(win, sessionId, op, routedInput, signal)
  }
  if (!sessionPolicy) return send()
  return sessionPolicy(sessionId).then((policy) => send(policy?.profileId))
}

export interface PinnedLayoutDispatchOptions {
  expectedWindowId: string
  beforeDispatch?: () => { ok: boolean; reason?: string }
  signal?: AbortSignal
}

export function pinnedLayoutAutomationCall(
  sessionId: string,
  op: 'layoutSnapshot' | 'layoutAct',
  input: unknown,
  options: PinnedLayoutDispatchOptions,
): Promise<unknown> {
  const send = (pin?: string): Promise<unknown> => {
    if (options.signal?.aborted) {
      return Promise.reject(new Error(`${callLabel(op)} '${op}' was cancelled`))
    }
    const win = getMainWindow?.()
    if (!win || win.isDestroyed()) {
      return Promise.reject(new Error('No renderer window available for layout control'))
    }
    if (String(win.id) !== options.expectedWindowId) {
      return Promise.reject(new Error('Layout target window changed before dispatch'))
    }
    if (options.beforeDispatch) {
      const gate = options.beforeDispatch()
      if (!gate.ok) {
        return Promise.reject(new Error(gate.reason ?? 'Layout dispatch check failed'))
      }
    }
    if (options.signal?.aborted) {
      return Promise.reject(new Error(`${callLabel(op)} '${op}' was cancelled`))
    }
    const { owner, connectionId } = ownerFor(sessionId)
    const routedInput = connectionId || pin
      ? { ...(input as object), ...(connectionId ? { __layoutOwnerKey: owner } : {}), ...(pin ? { __profilePin: pin } : {}) }
      : input
    return dispatchBrowserAutomation(win, sessionId, op, routedInput, options.signal)
  }
  if (options.signal?.aborted) {
    return Promise.reject(new Error(`${callLabel(op)} '${op}' was cancelled`))
  }
  if (!sessionPolicy) return send()
  return sessionPolicy(sessionId).then((policy) => send(policy?.profileId))
}

export function pinnedDesktopLayoutCall(
  op: 'layoutSnapshot' | 'layoutAct',
  input: unknown,
  options?: { expectedWindowId?: string; beforeDispatch?: () => { ok: boolean; reason?: string }; signal?: AbortSignal },
): Promise<unknown> {
  if (options?.signal?.aborted) {
    return Promise.reject(new Error(`${callLabel(op)} '${op}' was cancelled`))
  }
  const win = getMainWindow?.()
  if (!win || win.isDestroyed()) {
    return Promise.reject(new Error('No renderer window available for layout control'))
  }
  if (options?.expectedWindowId && String(win.id) !== options.expectedWindowId) {
    return Promise.reject(new Error('Layout target window changed before dispatch'))
  }
  if (options?.beforeDispatch) {
    const gate = options.beforeDispatch()
    if (!gate.ok) {
      return Promise.reject(new Error(gate.reason ?? 'Layout dispatch check failed'))
    }
  }
  return dispatchBrowserAutomation(win, `desktop-window:${win.id}`, op, input, options?.signal)
}

const CHROME_EXTENSION_NOT_CONNECTED_ERROR =
  'Chrome extension is not connected. Connect the SuperOne Chrome extension in Chrome, or omit host to use the embedded browser.'

function requiresChromeBridge(input: unknown): boolean {
  if (!input || typeof input !== 'object') return false
  const record = input as { host?: unknown; tab?: unknown }
  if (record.host === 'chrome') return true
  if (typeof record.tab === 'string' && isChromeTabId(record.tab)) return true
  if (Array.isArray(record.tab) && record.tab.some((id) => typeof id === 'string' && isChromeTabId(id))) return true
  return false
}

export function browserAutomationCall(sessionId: string, op: BrowserAutomationOp, input: unknown, signal?: AbortSignal): Promise<unknown> {
  if (chromeBridgeIsConnected()) return browserAutomationCallWithChrome(sessionId, op, input, signal)
  if (requiresChromeBridge(input)) return Promise.reject(new Error(CHROME_EXTENSION_NOT_CONNECTED_ERROR))
  return dispatchLocal(sessionId, op, input, signal)
}

/** False for a session whose policy keeps it out of the user's Chrome. */
async function mayUseUserChrome(sessionId: string): Promise<boolean> {
  return (await sessionPolicy?.(sessionId))?.userChrome !== false
}

async function browserAutomationCallWithChrome(sessionId: string, op: BrowserAutomationOp, input: unknown, signal?: AbortSignal): Promise<unknown> {
  if (!(await mayUseUserChrome(sessionId))) {
    if (requiresChromeBridge(input)) {
      throw new Error('This session is not allowed to use the Chrome extension.')
    }
    return dispatchLocal(sessionId, op, input, signal)
  }
  const { owner } = ownerFor(sessionId)
  const chrome = await tryChromeBrowserCall(owner, op, input, signal, (innerOp, innerInput, innerSignal) => (
    dispatchOwned(sessionId, innerOp as BrowserAutomationOp, innerInput, innerSignal)
  ))
  if (chrome.routed) return chrome.result
  if (requiresChromeBridge(input)) {
    throw new Error(CHROME_EXTENSION_NOT_CONNECTED_ERROR)
  }
  return dispatchLocal(sessionId, op, input, signal)
}

function dispatchLocal(sessionId: string, op: BrowserAutomationOp, input: unknown, signal?: AbortSignal): Promise<unknown> {
  const win = getMainWindow?.()
  if (!win || win.isDestroyed()) {
    return Promise.reject(new Error('No renderer window available for browser automation'))
  }
  const call = () => dispatchOwned(sessionId, op, input, signal)
  // Ops that read the guest's pixels, which only exist while the app window composites.
  switch (op) {
    case 'screenshot':
      return withHostPainting(win, call)
    case 'recordStart':
      return startRecording(win, call)
    case 'recordStop':
      return call().finally(() => releaseRecordingLease((input as { recordingId?: unknown } | null)?.recordingId))
    default:
      return call()
  }
}

function dispatchBrowserAutomation(
  win: BrowserWindow,
  sessionId: string,
  op: BrowserAutomationOp,
  input: unknown,
  signal?: AbortSignal,
): Promise<unknown> {
  failCallsOnRendererLoss(win.webContents)
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error(`${callLabel(op)} '${op}' was cancelled`))
    const callId = randomUUID()
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', cancel)
      pendingCalls.delete(callId)
      // Stop the renderer too: a call nobody waits for must not keep holding
      // capture state on the tab and poison the next call.
      if (!win.isDestroyed()) {
        win.webContents.send(AgentIpcChannels.BROWSER_AUTOMATION_CALL, {
          callId: randomUUID(),
          sessionId,
          op: 'cancel',
          input: { callId },
        })
      }
      reject(new Error(`${callLabel(op)} '${op}' timed out after ${BROWSER_CALL_TIMEOUT_MS}ms; the renderer-side work was cancelled`))
    }, BROWSER_CALL_TIMEOUT_MS)
    const cancel = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', cancel)
      pendingCalls.delete(callId)
      if (!win.isDestroyed()) win.webContents.send(AgentIpcChannels.BROWSER_AUTOMATION_CALL, { callId: randomUUID(), sessionId, op: 'cancel', input: { callId } })
      reject(new Error(`${callLabel(op)} '${op}' was cancelled`))
    }
    pendingCalls.set(callId, { resolve, reject, timer, op, contents: win.webContents, cleanup: () => signal?.removeEventListener('abort', cancel) })
    signal?.addEventListener('abort', cancel, { once: true })
    const connectionId = currentHostActionConnection()
    const routedInput = connectionId ? { ...(input as object), __layoutOwnerKey: remoteSessionKey(connectionId, sessionId) } : input
    win.webContents.send(AgentIpcChannels.BROWSER_AUTOMATION_CALL, { callId, sessionId, op, input: routedInput })
  })
}

/**
 * Record which session (and, for a Host Action, which node) is driving a view,
 * so a download the page starts moments later is filed under it (§6). Called at
 * every action's target resolution — before the action runs, because a
 * synthetic click can start the download before its result returns — so a tab
 * handed from one session to another is re-attributed to the second.
 */
function recordDriver(webContentsId: number, sessionId: string): void {
  rememberTabDriver(webContentsId, sessionId, currentHostActionConnection())
}

/** Extension browser whose cookies this session should use, or null when it is not the only jar. */
export async function sessionChromeCookieBrowser(sessionId: string): Promise<string | null> {
  if (!chromeBridgeIsConnected()) return null
  if (!(await mayUseUserChrome(sessionId))) return null
  const { owner } = ownerFor(sessionId)
  return ownerChromeCookieBrowser(owner, (op, input, signal) => dispatchOwned(sessionId, op as BrowserAutomationOp, input, signal))
}

export async function resolveBrowserWebContentsId(sessionId: string, tab?: string): Promise<number> {
  const { owner } = ownerFor(sessionId)
  const chromeId = !(await mayUseUserChrome(sessionId)) ? null : await chromeWebContentsId(owner, tab, (op, input, signal) => (
    dispatchOwned(sessionId, op as BrowserAutomationOp, input, signal)
  ))
  if (chromeId != null) {
    recordDriver(chromeId, sessionId)
    return chromeId
  }
  const result = await browserAutomationCall(sessionId, 'resolveWebContentsId', { tab }) as {
    webContentsId?: number
  }
  if (typeof result.webContentsId !== 'number' || result.webContentsId < 0) {
    throw new Error('Could not resolve the target browser view')
  }
  recordDriver(result.webContentsId, sessionId)
  return result.webContentsId
}

/** A resolved click/hover/drag point, driver recorded — the CDP action paths' target resolution. */
export async function resolvePointForSession(sessionId: string, args: unknown): Promise<Record<string, unknown>> {
  const point = await browserAutomationCall(sessionId, 'resolvePoint', args) as Record<string, unknown>
  if (typeof point.webContentsId === 'number' && point.webContentsId >= 0) recordDriver(point.webContentsId, sessionId)
  return point
}

/**
 * Record the driver for an action the renderer will run itself (a synthetic
 * click, a navigate). The renderer resolves the tab and may start a download
 * during the action, before any result comes back — so the driver is set here,
 * before the action is dispatched. A resolution failure is swallowed; the real
 * action reports it.
 */
export async function noteTabDriver(sessionId: string, tab?: string): Promise<void> {
  try {
    await resolveBrowserWebContentsId(sessionId, tab)
  } catch {
    /* the action that follows surfaces the real error */
  }
}

/** How long a freshly opened tab may take to acquire a webContents. */
const DRIVER_ATTACH_TIMEOUT_MS = 3000
const DRIVER_ATTACH_POLL_MS = 25

/**
 * Record the driver for a tab that must be attributed *before* anything runs
 * in it, waiting out the gap between a view being registered and its
 * webContents existing.
 *
 * `noteTabDriver` is best-effort on purpose: the action behind it reports its
 * own failure, so a swallowed resolve costs nothing. This one is not. A tab
 * opened cold is registered by a renderer effect before `webContentsIdForBrowser`
 * can answer for it, so the first resolve can fail with "Browser view is not
 * attached yet" and then succeed a moment later. Navigating in between is what
 * loses the attribution: the page may start a download on first paint, and an
 * unattributed download goes to this machine's Downloads folder — somewhere a
 * remote agent cannot read, with no error raised anywhere.
 *
 * Returns whether the tab is attributed. A caller that cannot proceed without
 * it must not navigate.
 */
export async function requireTabDriver(sessionId: string, tab: string): Promise<boolean> {
  const deadline = Date.now() + DRIVER_ATTACH_TIMEOUT_MS
  for (;;) {
    try {
      await resolveBrowserWebContentsId(sessionId, tab)
      return true
    } catch (err) {
      if (Date.now() >= deadline) {
        log.warn('[browser-automation] tab %s never became attributable: %s', tab, err instanceof Error ? err.message : String(err))
        return false
      }
      await new Promise((resolve) => setTimeout(resolve, DRIVER_ATTACH_POLL_MS))
    }
  }
}

/**
 * Hold (or release) the renderer's host-focus guard around agent-driven input.
 *
 * CDP input is dispatched from THIS process straight to the guest webContents,
 * so the renderer never sees the op and its own isolation window (which only
 * wraps renderer-side ops) is already closed by then. Without this the guest
 * keeps keyboard focus after a click and the user's typing lands in the page.
 *
 * Best-effort: a guard failure must never fail the tool call.
 */
export async function browserFocusGuard(sessionId: string, active: boolean): Promise<void> {
  try {
    await browserAutomationCall(sessionId, active ? 'focusGuardBegin' : 'focusGuardEnd', {})
  } catch (err) {
    log.warn('[browser-automation] focus guard %s failed: %s', active ? 'begin' : 'end', err instanceof Error ? err.message : String(err))
  }
}

export function resolveBrowserAutomation(callId: string, result: unknown): void {
  const pending = pendingCalls.get(callId)
  if (!pending) {
    log.warn('[browser-automation] resolve miss callId=%s', callId)
    return
  }
  clearTimeout(pending.timer)
  pending.cleanup?.()
  pendingCalls.delete(callId)
  pending.resolve(result)
}

export function rejectBrowserAutomation(callId: string, error: string): void {
  const pending = pendingCalls.get(callId)
  if (!pending) {
    log.warn('[browser-automation] reject miss callId=%s', callId)
    return
  }
  clearTimeout(pending.timer)
  pending.cleanup?.()
  pendingCalls.delete(callId)
  pending.reject(new Error(error))
}
