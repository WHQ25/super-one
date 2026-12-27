import { afterEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'events'

vi.mock('../logger', () => ({ default: { warn: vi.fn() } }))
const { mockConnection } = vi.hoisted(() => ({ mockConnection: vi.fn<() => string | null>(() => null) }))
vi.mock('../mcp/artifact-registry', () => ({ currentHostActionConnection: mockConnection }))
vi.mock('./browser-tab-drivers', () => ({ rememberTabDriver: vi.fn() }))
/** The user's Chrome through the extension: not connected unless a test says so. */
const chrome = vi.hoisted(() => ({ connected: false, call: vi.fn(async () => ({ routed: true, result: { via: 'chrome' } })) }))
vi.mock('./chrome-browser', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./chrome-browser')>()),
  chromeBridgeIsConnected: () => chrome.connected,
  tryChromeBrowserCall: chrome.call,
}))

import type { BrowserWindow } from 'electron'
import { AgentIpcChannels } from '@superone/shared/agent-types'
import {
  browserAutomationCall,
  initBrowserAutomation,
  pinnedLayoutAutomationCall,
  rejectBrowserAutomation,
  resolveBrowserAutomation,
  sessionChromeCookieBrowser,
  setBrowserSessionPolicy,
} from './browser-automation-bridge'

interface SentCall { callId: string; sessionId: string; op: string; input: unknown }

function fakeWindow() {
  const sent: SentCall[] = []
  const webContents = Object.assign(new EventEmitter(), {
    send: vi.fn((channel: string, payload: SentCall) => {
      expect(channel).toBe(AgentIpcChannels.BROWSER_AUTOMATION_CALL)
      sent.push(payload)
    }),
    setBackgroundThrottling: vi.fn(),
    capturePage: vi.fn(async () => ({})),
  })
  const win = { webContents, isDestroyed: () => false, isFocused: () => true } as unknown as BrowserWindow
  initBrowserAutomation(() => win)
  return { sent, webContents }
}

describe('the user\'s Chrome', () => {
  afterEach(() => {
    chrome.connected = false
    chrome.call.mockClear()
    setBrowserSessionPolicy(null)
    mockConnection.mockReturnValue(null)
  })

  it('pins a session to its profile on every call, the remote owner key beside it', async () => {
    setBrowserSessionPolicy(async (sessionId) => (sessionId === 'bot-session' ? { profileId: 'bot-4f2a9c1e', userChrome: true } : null))
    const { sent } = fakeWindow()
    const settle = async (index: number) => {
      await vi.waitFor(() => expect(sent).toHaveLength(index + 1))
      resolveBrowserAutomation(sent[index]!.callId, {})
    }
    const local = browserAutomationCall('bot-session', 'tabs', { max: 3 })
    await settle(0)
    await local
    expect(sent[0]!.input).toEqual({ max: 3, __profilePin: 'bot-4f2a9c1e' })

    mockConnection.mockReturnValue('node-route')
    const remote = browserAutomationCall('bot-session', 'open', { url: 'about:blank' })
    await settle(1)
    await remote
    expect(sent[1]!.input).toMatchObject({ __profilePin: 'bot-4f2a9c1e', __layoutOwnerKey: 'remote-session:node-route:bot-session' })

    mockConnection.mockReturnValue(null)
    const plain = browserAutomationCall('users-session', 'tabs', { max: 3 })
    await settle(2)
    await plain
    expect(sent[2]!.input).toEqual({ max: 3 })
  })

  it('is never reached by a session its policy turns away: its calls go to the built-in browser', async () => {
    chrome.connected = true
    setBrowserSessionPolicy(async (sessionId) => (sessionId === 'sandbox-bot' ? { profileId: 'bot-4f2a9c1e', userChrome: false } : null))
    const { sent } = fakeWindow()

    expect(await browserAutomationCall('users-session', 'tabs', {})).toEqual({ via: 'chrome' })
    expect(chrome.call).toHaveBeenCalledTimes(1)

    const call = browserAutomationCall('sandbox-bot', 'tabs', {})
    await vi.waitFor(() => expect(sent).toHaveLength(1))
    resolveBrowserAutomation(sent[0]!.callId, { tabs: [] })
    expect(await call).toEqual({ tabs: [] })
    expect(chrome.call).toHaveBeenCalledTimes(1)
    // Nor are its downloads fetched with the user's Chrome cookies.
    expect(await sessionChromeCookieBrowser('sandbox-bot')).toBeNull()
  })

  it('fails loudly instead of falling back to embedded when host is chrome and no extension is connected', async () => {
    chrome.connected = false
    const { sent } = fakeWindow()

    await expect(browserAutomationCall('users-session', 'open', { host: 'chrome', url: 'https://example.com' })).rejects.toThrow(
      /Chrome extension is not connected/,
    )
    await expect(browserAutomationCall('users-session', 'navigate', { tab: 'chrome:chrome:4', url: 'https://example.com' })).rejects.toThrow(
      /Chrome extension is not connected/,
    )
    expect(sent).toHaveLength(0)
  })
})

describe('browserAutomationCall', () => {
  it('qualifies remote browser ownership without changing the authenticated actor id', async () => {
    mockConnection.mockReturnValue('node-route')
    const { sent } = fakeWindow()
    const call = browserAutomationCall('same-id', 'open', { url: 'about:blank' })
    expect(sent[0]).toMatchObject({ sessionId: 'same-id', input: { __layoutOwnerKey: 'remote-session:node-route:same-id' } })
    resolveBrowserAutomation(sent[0].callId, {})
    await call
  })
  it('cancels an explicit layout navigation when its turn is interrupted', async () => {
    const { sent } = fakeWindow()
    const controller = new AbortController()
    const call = browserAutomationCall('session-a', 'layoutAct', { request: { action: 'focus_session' } }, controller.signal)
    controller.abort()
    resolveBrowserAutomation(sent[0]!.callId, { status: 'applied' })
    await expect(call).rejects.toThrow(/cancelled/)
    expect(sent[1]).toMatchObject({ op: 'cancel', input: { callId: sent[0]!.callId } })
  })
  afterEach(() => {
    mockConnection.mockReturnValue(null)
    vi.useRealTimers()
  })

  it('cancels the renderer-side call when the main process stops waiting', async () => {
    vi.useFakeTimers()
    const { sent } = fakeWindow()

    const call = browserAutomationCall('session-a', 'screenshot', { tab: 'browser-a' })
    const failure = expect(call).rejects.toThrow(/'screenshot' timed out after 30000ms; the renderer-side work was cancelled/)
    await vi.advanceTimersByTimeAsync(30_000)
    await failure

    expect(sent).toHaveLength(2)
    expect(sent[1]).toMatchObject({ sessionId: 'session-a', op: 'cancel', input: { callId: sent[0]!.callId } })
    expect(sent[1]!.callId).not.toBe(sent[0]!.callId)
  })

  it('keeps the window compositing for a screenshot and not for other ops', async () => {
    const { sent, webContents } = fakeWindow()

    const shot = browserAutomationCall('session-a', 'screenshot', {})
    expect(webContents.setBackgroundThrottling).toHaveBeenCalledWith(false)
    resolveBrowserAutomation(sent[0]!.callId, { ok: true })
    await shot
    expect(webContents.setBackgroundThrottling).toHaveBeenLastCalledWith(true)

    webContents.setBackgroundThrottling.mockClear()
    const snapshot = browserAutomationCall('session-a', 'snapshot', {})
    resolveBrowserAutomation(sent[1]!.callId, { ok: true })
    await snapshot
    expect(webContents.setBackgroundThrottling).not.toHaveBeenCalled()
  })

  it('keeps the window compositing from recordStart until recordStop', async () => {
    const { sent, webContents } = fakeWindow()

    const start = browserAutomationCall('session-a', 'recordStart', { tab: 'browser-a' })
    expect(webContents.setBackgroundThrottling).toHaveBeenLastCalledWith(false)
    resolveBrowserAutomation(sent[0]!.callId, { recordingId: 'rec-1', tab: 'browser-a' })
    await start
    expect(webContents.setBackgroundThrottling).toHaveBeenLastCalledWith(false)

    const stop = browserAutomationCall('session-a', 'recordStop', { tab: 'browser-a', recordingId: 'rec-1' })
    expect(webContents.setBackgroundThrottling).toHaveBeenCalledTimes(1)
    rejectBrowserAutomation(sent[1]!.callId, 'encoder failed')
    await expect(stop).rejects.toThrow('encoder failed')
    expect(webContents.setBackgroundThrottling).toHaveBeenLastCalledWith(true)
  })

  it('releases the recording lease when recordStart fails', async () => {
    const { sent, webContents } = fakeWindow()

    const start = browserAutomationCall('session-a', 'recordStart', { tab: 'browser-a' })
    rejectBrowserAutomation(sent[0]!.callId, 'This browser tab is already recording')
    await expect(start).rejects.toThrow('already recording')

    expect(webContents.setBackgroundThrottling.mock.calls).toEqual([[false], [true]])
  })

  it('releases a recording lease whose recordStop never arrives', async () => {
    vi.useFakeTimers()
    const { sent, webContents } = fakeWindow()

    const start = browserAutomationCall('session-a', 'recordStart', { tab: 'browser-a' })
    resolveBrowserAutomation(sent[0]!.callId, { recordingId: 'rec-orphan', tab: 'browser-a' })
    await start
    await vi.advanceTimersByTimeAsync(70_000)

    expect(webContents.setBackgroundThrottling).toHaveBeenLastCalledWith(true)
  })

  it('fails a call at once when the renderer reloads under it, naming the reason', async () => {
    const { webContents } = fakeWindow()

    const call = browserAutomationCall('session-a', 'snapshot', {})
    webContents.emit('did-navigate')

    await expect(call).rejects.toThrow(
      "Browser automation 'snapshot' was interrupted: the SuperOne window reloaded while it ran. It may have partly run",
    )
  })

  it('fails a call at once when the renderer process exits, and keeps serving the next one', async () => {
    const { sent, webContents } = fakeWindow()

    const call = browserAutomationCall('session-a', 'click', {})
    webContents.emit('render-process-gone', {}, { reason: 'crashed' })
    await expect(call).rejects.toThrow("the SuperOne window's renderer exited (crashed)")

    const next = browserAutomationCall('session-a', 'snapshot', {})
    resolveBrowserAutomation(sent[1]!.callId, { ok: true })
    await expect(next).resolves.toEqual({ ok: true })
  })
})

describe('pinnedLayoutAutomationCall', () => {
  afterEach(() => {
    setBrowserSessionPolicy(null)
    mockConnection.mockReturnValue(null)
  })

  it('rejects with zero sends when main window is replaced, lease fails, or signal aborts during delayed policy lookup', async () => {
    const makeIdWin = (id: number) => {
      const sent: SentCall[] = []
      const webContents = Object.assign(new EventEmitter(), {
        send: vi.fn((channel: string, payload: SentCall) => {
          expect(channel).toBe(AgentIpcChannels.BROWSER_AUTOMATION_CALL)
          sent.push(payload)
        }),
        setBackgroundThrottling: vi.fn(),
        capturePage: vi.fn(async () => ({})),
      })
      return { sent, win: { id, webContents, isDestroyed: () => false, isFocused: () => true } as unknown as BrowserWindow }
    }

    const win1 = makeIdWin(1)
    const win2 = makeIdWin(2)
    let activeWin = win1.win
    initBrowserAutomation(() => activeWin)

    let releasePolicy!: () => void
    setBrowserSessionPolicy(async () => {
      await new Promise<void>((r) => { releasePolicy = r })
      return { profileId: 'bot-prof', userChrome: false }
    })

    const swapCall = pinnedLayoutAutomationCall('home-1', 'layoutAct', { request: { action: 'hide_sidebar' } }, { expectedWindowId: '1' })
    activeWin = win2.win
    releasePolicy()
    await expect(swapCall).rejects.toThrow('Layout target window changed before dispatch')
    expect(win1.sent).toHaveLength(0)
    expect(win2.sent).toHaveLength(0)

    activeWin = win1.win
    const leaseGate = pinnedLayoutAutomationCall('home-1', 'layoutAct', { request: { action: 'hide_sidebar' } }, {
      expectedWindowId: '1',
      beforeDispatch: () => ({ ok: false, reason: 'lease_revoked' }),
    })
    releasePolicy()
    await expect(leaseGate).rejects.toThrow('lease_revoked')
    expect(win1.sent).toHaveLength(0)

    const controller = new AbortController()
    const abortCall = pinnedLayoutAutomationCall('home-1', 'layoutAct', { request: { action: 'hide_sidebar' } }, {
      expectedWindowId: '1',
      signal: controller.signal,
    })
    controller.abort(new Error('cancelled'))
    releasePolicy()
    await expect(abortCall).rejects.toThrow('cancelled')
    expect(win1.sent).toHaveLength(0)

    const okCall = pinnedLayoutAutomationCall('home-1', 'layoutAct', { request: { action: 'hide_sidebar' } }, {
      expectedWindowId: '1',
      beforeDispatch: () => ({ ok: true }),
    })
    releasePolicy()
    await vi.waitFor(() => expect(win1.sent).toHaveLength(1))
    resolveBrowserAutomation(win1.sent[0]!.callId, { status: 'applied' })
    await expect(okCall).resolves.toEqual({ status: 'applied' })
  })
})
