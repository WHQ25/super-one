/** @vitest-environment jsdom */
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import { HELPERS, runBrowserOp, useBrowserAutomationHost } from './browser-automation-runtime'
import { isBrowserFocusIsolationActive, _resetBrowserFocusIsolationForTests } from './browser-focus-isolation'
import { registerBrowserWebview } from './browser-host-api'
import { selectViewfinderTarget, useAgentViewfinderStore } from '@/stores/agent-viewfinder'
import { useBrowserStore } from '@/stores/browser'
import { useBrowserProfilesStore } from '@/stores/browser-profiles'

interface Sone {
  selectorOf(el: Element): string | null
  dynamicToken(v: string): boolean
  stableSelector(el: Element): string | null
}

if (!(globalThis as { CSS?: unknown }).CSS) {
  ;(globalThis as { CSS?: unknown }).CSS = { escape: (v: string) => String(v).replace(/[^a-zA-Z0-9_-]/g, (c) => '\\' + c) }
}

function makeSone(): Sone {
  return new Function(HELPERS + '\nreturn __sone;')() as Sone
}

describe('selectorOf', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })

  it('prefers a stable id', () => {
    document.body.innerHTML = '<button id="save">Save</button>'
    expect(makeSone().selectorOf(document.querySelector('#save')!)).toBe('#save')
  })

  it('skips framework-generated ids and falls back to a stable attribute', () => {
    document.body.innerHTML = '<button id="radix-:r3:" data-testid="submit">Go</button>'
    expect(makeSone().selectorOf(document.querySelector('[data-testid=submit]')!)).toBe('button[data-testid="submit"]')
  })

  it('drops CSS-in-JS hash classes from the path but keeps semantic ones', () => {
    document.body.innerHTML = '<section><div class="css-1a2b3c card"><span>x</span></div></section>'
    const sel = makeSone().selectorOf(document.querySelector('.card')!)!
    expect(sel).toContain('.card')
    expect(sel).not.toContain('css-1a2b3c')
  })

  it('uses a unique name attribute', () => {
    document.body.innerHTML = '<form><input name="email"><input name="password"></form>'
    expect(makeSone().selectorOf(document.querySelector('[name=email]')!)).toBe('input[name="email"]')
  })

  it('does not use a non-unique attribute', () => {
    document.body.innerHTML = '<div data-testid="row"></div><div data-testid="row"></div>'
    const sel = makeSone().selectorOf(document.querySelectorAll('[data-testid=row]')[0]!)!
    expect(sel).not.toContain('data-testid')
    expect(sel).toContain(':nth-of-type(1)')
  })
})

describe('dynamicToken', () => {
  it('flags generated tokens and spares stable ones', () => {
    const sone = makeSone()
    expect(sone.dynamicToken('css-1a2b3c')).toBe(true)
    expect(sone.dynamicToken('radix-:r3:')).toBe(true)
    expect(sone.dynamicToken('e1a2b3c4')).toBe(true)
    expect(sone.dynamicToken('a1b2c3d4e5f6')).toBe(true)
    expect(sone.dynamicToken('btn-primary')).toBe(false)
    expect(sone.dynamicToken('card')).toBe(false)
    expect(sone.dynamicToken('px-4')).toBe(false)
  })
})

describe('browser automation presentation activity', () => {
  it('marks the operated tab active for the duration of a browser call', async () => {
    useAgentViewfinderStore.setState({ activeBySession: {} })
    useBrowserStore.setState({
      tabs: {},
      automationCounts: {},
      activeAutomationId: null,
      pendingPreviewBrowserId: null,
      automationPreviewBrowserId: null,
    })
    useBrowserStore.getState().ensure('browser-a', 'https://example.com', 'session-a')
    const begin = vi.spyOn(useBrowserStore.getState(), 'beginAutomation')
    const end = vi.spyOn(useBrowserStore.getState(), 'endAutomation')

    await runBrowserOp('session-a', 'emulateViewport', {
      tab: 'browser-a',
      width: 390,
      height: 844,
    })

    expect(begin).toHaveBeenCalledWith('browser-a')
    expect(end).toHaveBeenCalledWith('browser-a')
    expect(useBrowserStore.getState().activeAutomationId).toBeNull()
    expect(useBrowserStore.getState().automationPreviewBrowserId).toBe('browser-a')
    expect(selectViewfinderTarget(useAgentViewfinderStore.getState(), 'session-a'))
      .toEqual({ kind: 'browser', targetId: 'browser-a' })
  })

  it('marks content injected into about:blank as visible guest content', async () => {
    useBrowserStore.setState({
      tabs: {},
      automationCounts: {},
      activeAutomationId: null,
      pendingPreviewBrowserId: null,
      automationPreviewBrowserId: null,
    })
    useBrowserStore.getState().ensure('browser-blank', 'about:blank', 'session-a')
    const executeJavaScript = vi.fn()
      .mockResolvedValueOnce({ installed: true })
      .mockResolvedValueOnce(true)
    const unregister = registerBrowserWebview('browser-blank', {
      executeJavaScript,
    } as unknown as Electron.WebviewTag)

    try {
      await runBrowserOp('session-a', 'evaluate', {
        tab: 'browser-blank',
        expression: 'document.body.innerHTML = "<button>Start</button>"',
      })

      expect(useBrowserStore.getState().tabs['browser-blank']?.hasCustomBlankContent).toBe(true)
      expect(executeJavaScript).toHaveBeenCalledTimes(2)
    } finally {
      unregister()
    }
  })
})

describe('automation host focus guard', () => {
  afterEach(() => {
    _resetBrowserFocusIsolationForTests()
    delete (window as { browserHost?: unknown }).browserHost
  })

  it('opens and closes host focus isolation for the main-process guard ops', async () => {
    let handler: ((req: { callId: string; sessionId: string; op: string; input: unknown }) => void) | null = null
    const sendAutomationResult = vi.fn()
    ;(window as { browserHost?: unknown }).browserHost = {
      onAutomationCall: (cb: typeof handler) => {
        handler = cb
        return () => {}
      },
      sendAutomationResult,
    }

    const { unmount } = renderHook(() => useBrowserAutomationHost())
    expect(handler).not.toBeNull()

    // CDP input runs in the main process, so it brackets its own dispatch with
    // these two calls instead of relying on a renderer op's isolation window.
    await handler!({ callId: 'c1', sessionId: 'session-a', op: 'focusGuardBegin', input: {} })
    expect(isBrowserFocusIsolationActive()).toBe(true)
    expect(sendAutomationResult).toHaveBeenCalledWith('c1', true, { ok: true })

    await handler!({ callId: 'c2', sessionId: 'session-a', op: 'focusGuardEnd', input: {} })
    expect(isBrowserFocusIsolationActive()).toBe(false)

    unmount()
  })

  it('aborts the named in-flight call when the main process cancels it', async () => {
    let handler: ((req: { callId: string; sessionId: string; op: string; input: unknown }) => Promise<void>) | null = null
    const sendAutomationResult = vi.fn()
    ;(window as { browserHost?: unknown }).browserHost = {
      onAutomationCall: (cb: typeof handler) => {
        handler = cb
        return () => {}
      },
      sendAutomationResult,
    }
    useBrowserStore.setState({ tabs: {}, captureRefs: {}, fullResolutionCaptureRefs: {}, automationCounts: {} })
    useBrowserStore.getState().ensure('browser-stuck', 'https://example.com', 'session-a')
    const executeJavaScript = vi.fn(async () => true)
    const unregister = registerBrowserWebview('browser-stuck', {
      executeJavaScript,
      capturePage: () => new Promise(() => {}),
    } as unknown as Electron.WebviewTag)
    const { unmount } = renderHook(() => useBrowserAutomationHost())

    try {
      const screenshot = handler!({ callId: 'shot', sessionId: 'session-a', op: 'screenshot', input: { tab: 'browser-stuck' } })
      await vi.waitFor(() => expect(executeJavaScript).toHaveBeenCalledTimes(1))
      await handler!({ callId: 'cancel-1', sessionId: 'session-a', op: 'cancel', input: { callId: 'shot' } })
      await screenshot

      expect(sendAutomationResult).toHaveBeenCalledTimes(1)
      expect(sendAutomationResult).toHaveBeenCalledWith('shot', false, undefined, 'Cancelled after the main process timed out')
      expect(useBrowserStore.getState().fullResolutionCaptureRefs['browser-stuck']).toBeUndefined()
      expect(useBrowserStore.getState().automationCounts['browser-stuck']).toBeUndefined()
    } finally {
      unregister()
      unmount()
    }
  })
})

describe('close op', () => {
  beforeEach(() => {
    useAgentViewfinderStore.setState({ activeBySession: {} })
    useBrowserStore.setState({
      tabs: {},
      automationCounts: {},
      activeAutomationId: null,
      pendingPreviewBrowserId: null,
      automationPreviewBrowserId: null,
      automationPreviewReady: {},
    })
  })

  it('drops the tab from the store and releases the viewfinder', async () => {
    useBrowserStore.getState().ensure('browser-a', 'https://example.com', 'session-a')
    useBrowserStore.getState().ensure('browser-b', 'https://other.test', 'session-a')
    useAgentViewfinderStore.getState().activate('session-a', 'browser', 'browser-a')

    const result = await runBrowserOp('session-a', 'close', { tab: 'browser-a' })

    expect(result).toEqual({ ok: true, closed: ['browser-a'], remaining: 1 })
    expect(useBrowserStore.getState().tabs['browser-a']).toBeUndefined()
    expect(useBrowserStore.getState().tabs['browser-b']).toBeDefined()
    expect(selectViewfinderTarget(useAgentViewfinderStore.getState(), 'session-a')).toBeNull()
  })

  it('lets a bot\'s session use the tabs of its own profile, which is in no list of the user\'s', async () => {
    const before = useBrowserProfilesStore.getState()
    useBrowserProfilesStore.setState({ enabled: true, profiles: [{ id: 'default', name: 'Default', shareWithAgent: true }, { id: 'a1b2c3d4', name: 'Private', shareWithAgent: false }] })
    try {
      useBrowserStore.getState().ensure('browser-bot', 'https://example.com', 'session-a', 'bot-4f2a9c1e')
      useBrowserStore.getState().ensure('browser-private', 'https://example.com', 'session-a', 'a1b2c3d4')
      // The bot's tab closes; the one in a profile the user keeps private is still out of reach.
      expect(await runBrowserOp('session-a', 'close', { tab: 'browser-bot' })).toMatchObject({ ok: true, closed: ['browser-bot'] })
      await expect(runBrowserOp('session-a', 'close', { tab: 'browser-private' })).rejects.toThrow(/not found in this session/)

      // Pinned to its profile, a bot's session reaches the tabs in it and no other: not one the user
      // opened from its chat in the user's own profile, though the session owns that tab too.
      useBrowserStore.getState().ensure('browser-bot-2', 'https://example.com', 'session-a', 'bot-4f2a9c1e')
      useBrowserStore.getState().ensure('browser-users', 'https://mail.example', 'session-a')
      const pin = { __profilePin: 'bot-4f2a9c1e' }
      await expect(runBrowserOp('session-a', 'close', { tab: 'browser-users', ...pin })).rejects.toThrow(/not found in this session/)
      await expect(runBrowserOp('session-a', 'open', { tab: 'browser-users', ...pin })).rejects.toThrow(/private profile/)
      expect(await runBrowserOp('session-a', 'close', { tab: 'browser-bot-2', ...pin })).toMatchObject({ ok: true, closed: ['browser-bot-2'], remaining: 0 })
      // The user's own session still reaches the tab the user opened.
      expect(await runBrowserOp('session-a', 'close', { tab: 'browser-users' })).toMatchObject({ ok: true })
    } finally {
      useBrowserProfilesStore.setState({ enabled: before.enabled, profiles: before.profiles })
    }
  })

  it('refuses to close a tab owned by another session', async () => {
    useBrowserStore.getState().ensure('browser-other', 'https://example.com', 'session-b')

    await expect(runBrowserOp('session-a', 'close', { tab: 'browser-other' })).rejects.toThrow(
      /not found in this session/,
    )
    expect(useBrowserStore.getState().tabs['browser-other']).toBeDefined()
  })

  it('leaves another session-a tab addressable and keeps a stale viewfinder target', async () => {
    // Clearing is scoped to the closed tab: a viewfinder already pointing at the
    // session's *other* tab must survive, or the preview blanks for no reason.
    useBrowserStore.getState().ensure('browser-a', 'https://example.com', 'session-a')
    useBrowserStore.getState().ensure('browser-b', 'https://other.test', 'session-a')
    useAgentViewfinderStore.getState().activate('session-a', 'browser', 'browser-b')

    await runBrowserOp('session-a', 'close', { tab: 'browser-a' })

    expect(selectViewfinderTarget(useAgentViewfinderStore.getState(), 'session-a'))
      .toEqual({ kind: 'browser', targetId: 'browser-b' })
  })

  it('requires an explicit tab when the session has more than one open', async () => {
    useBrowserStore.getState().ensure('browser-a', 'https://example.com', 'session-a')
    useBrowserStore.getState().ensure('browser-b', 'https://other.test', 'session-a')

    await expect(runBrowserOp('session-a', 'close', {})).rejects.toThrow(/specify "tab"/)
    expect(Object.keys(useBrowserStore.getState().tabs)).toHaveLength(2)
  })
})

describe('close op with a list of tabs', () => {
  beforeEach(() => {
    useAgentViewfinderStore.setState({ activeBySession: {} })
    useBrowserStore.setState({
      tabs: {},
      automationCounts: {},
      activeAutomationId: null,
      pendingPreviewBrowserId: null,
      automationPreviewBrowserId: null,
      automationPreviewReady: {},
    })
  })

  it('closes every listed tab in one call', async () => {
    for (const id of ['browser-a', 'browser-b', 'browser-c']) {
      useBrowserStore.getState().ensure(id, `https://${id}.test`, 'session-a')
    }

    const result = await runBrowserOp('session-a', 'close', { tab: ['browser-a', 'browser-c'] })

    expect(result).toEqual({ ok: true, closed: ['browser-a', 'browser-c'], remaining: 1 })
    expect(Object.keys(useBrowserStore.getState().tabs)).toEqual(['browser-b'])
  })

  it('keeps closing after a bad id instead of failing the whole batch', async () => {
    useBrowserStore.getState().ensure('browser-a', 'https://a.test', 'session-a')
    useBrowserStore.getState().ensure('browser-b', 'https://b.test', 'session-a')
    useBrowserStore.getState().ensure('browser-other', 'https://c.test', 'session-b')

    const result = await runBrowserOp('session-a', 'close', {
      tab: ['browser-a', 'browser-other', 'browser-b'],
    }) as { ok: boolean; closed: string[]; failed: Array<{ tab: string }>; remaining: number }

    expect(result.ok).toBe(false)
    expect(result.closed).toEqual(['browser-a', 'browser-b'])
    expect(result.failed).toEqual([
      { tab: 'browser-other', error: expect.stringContaining('not found in this session') },
    ])
    expect(result.remaining).toBe(0)
    // The other session's tab is untouched, not just unreported.
    expect(useBrowserStore.getState().tabs['browser-other']).toBeDefined()
  })

  it('reports a repeated id once as closed and once as failed', async () => {
    useBrowserStore.getState().ensure('browser-a', 'https://a.test', 'session-a')

    const result = await runBrowserOp('session-a', 'close', { tab: ['browser-a', 'browser-a'] }) as {
      closed: string[]
      failed: Array<{ tab: string }>
    }

    expect(result.closed).toEqual(['browser-a'])
    expect(result.failed).toHaveLength(1)
  })
})
