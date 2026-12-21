import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import { registerMiniAppOrigin, resetMiniAppOriginRegistry } from './miniapp-origin-registry'

vi.mock('electron', () => ({
  session: { fromPartition: vi.fn(() => ({ protocol: {} })) },
  shell: { openExternal: vi.fn() },
}))
vi.mock('../logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('./miniapp-protocol', () => ({ registerMiniAppProtocolHandlers: vi.fn() }))
vi.mock('./miniapp-loopback-route', () => ({ ensureMiniAppLoopbackRoute: vi.fn(async () => {}) }))

const { attachMiniAppWebviewGuards, evaluateWebviewAttach, miniAppPreloadPath } = await import('./miniapp-webview-guard')

const PRELOAD = '/app/out/preload/miniapp-preload.js'

function registeredDemo() {
  return registerMiniAppOrigin({ environmentId: 'env-local', projectId: 'proj1', appId: 'demo' })
}

function attach(overrides: Partial<Parameters<typeof evaluateWebviewAttach>[0]> = {}) {
  const demo = registeredDemo()
  return evaluateWebviewAttach({
    src: `superone-app://${demo.originHost}/index.html`,
    partition: demo.partition,
    preload: PRELOAD,
    expectedPreload: PRELOAD,
    ...overrides,
  })
}

beforeEach(() => {
  resetMiniAppOriginRegistry()
})

describe('mini-app webview attach policy v2', () => {
  it('accepts a registered app loading its own scoped origin, partition, and preload', () => {
    const demo = registeredDemo()
    const decision = evaluateWebviewAttach({
      src: `superone-app://${demo.originHost}/index.html`,
      partition: demo.partition,
      preload: PRELOAD,
      expectedPreload: PRELOAD,
    })
    expect(decision).toMatchObject({
      kind: 'miniapp',
      appId: 'demo',
      environmentId: 'env-local',
      partition: demo.partition,
    })
  })

  it('blocks an unregistered mini-app origin', () => {
    const decision = evaluateWebviewAttach({
      src: 'superone-app://demo.deadbeef00000000/index.html',
      partition: 'persist:miniapp-demo-000000000000',
      preload: PRELOAD,
      expectedPreload: PRELOAD,
    })
    expect(decision.kind).toBe('blocked')
  })

  it('accepts a non-normalized preload path pointing at the same file', () => {
    expect(attach({ preload: '/app/out/preload/../preload/miniapp-preload.js' }).kind).toBe('miniapp')
  })

  it('rejects a partition belonging to another app or environment', () => {
    expect(attach({ partition: 'persist:miniapp-other-000000000000' }).kind).toBe('blocked')
  })

  it('rejects a mini-app origin loaded into a shared partition', () => {
    expect(attach({ partition: '' }).kind).toBe('blocked')
    expect(attach({ partition: 'persist:browser' }).kind).toBe('blocked')
  })

  it('rejects a mini-app attach carrying any other preload', () => {
    expect(attach({ preload: '/app/out/preload/index.js' }).kind).toBe('blocked')
    expect(attach({ preload: '' }).kind).toBe('blocked')
  })

  it('rejects a foreign src smuggled into a mini-app partition', () => {
    expect(attach({ src: 'https://evil.example/index.html' }).kind).toBe('blocked')
    expect(attach({ src: 'file:///etc/passwd' }).kind).toBe('blocked')
    expect(attach({ src: 'not a url' }).kind).toBe('blocked')
    expect(attach({ src: '' }).kind).toBe('blocked')
  })

  it('has no opinion on a webview that never claimed to be a mini-app', () => {
    const browser = { partition: 'persist:browser', preload: '', expectedPreload: PRELOAD }
    expect(attach({ ...browser, src: 'http://localhost:6006/' }).kind).toBe('foreign')
    expect(attach({ ...browser, src: 'https://example.com/' }).kind).toBe('foreign')
    expect(attach({ ...browser, src: 'about:blank' }).kind).toBe('foreign')
    expect(attach({ ...browser, src: '' }).kind).toBe('foreign')
  })

  it('blocks a foreign webview that asks for a preload of its own', () => {
    const decision = attach({
      src: 'https://evil.example/',
      partition: 'persist:browser',
      preload: '/app/out/preload/index.js',
    })
    expect(decision.kind).toBe('blocked')
  })
})

interface FakeAttach {
  webPreferences: Record<string, unknown>
  params: Record<string, unknown>
  prevented: boolean
}

function attachWindow() {
  const emitter = new EventEmitter()
  const win = { webContents: emitter } as unknown as BrowserWindow
  attachMiniAppWebviewGuards(win)
  return (params: Record<string, unknown>, webPreferences: Record<string, unknown> = {}): FakeAttach => {
    const state: FakeAttach = { webPreferences, params, prevented: false }
    emitter.emit(
      'will-attach-webview',
      { preventDefault: () => { state.prevented = true } },
      webPreferences,
      params,
    )
    return state
  }
}

describe('mini-app webview guards on a shared window', () => {
  it('lets the built-in browser attach its own webview', () => {
    const result = attachWindow()({ src: 'http://localhost:6006/', partition: 'persist:browser' })
    expect(result.prevented).toBe(false)
  })

  it('hardens a foreign webview without reshaping it into a mini-app', () => {
    const result = attachWindow()({ src: 'https://example.com/', partition: 'persist:browser' }, {})
    expect(result.webPreferences).toMatchObject({
      nodeIntegration: false,
      contextIsolation: true,
      webviewTag: false,
    })
    expect(result.webPreferences).not.toHaveProperty('sandbox')
  })

  it('hardens and admits a genuine registered mini-app webview', () => {
    const demo = registeredDemo()
    const result = attachWindow()(
      { src: `superone-app://${demo.originHost}/index.html`, partition: demo.partition },
      { preload: miniAppPreloadPath() },
    )
    expect(result.prevented).toBe(false)
    expect(result.webPreferences).toMatchObject({
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webviewTag: false,
    })
  })

  it('blocks a webview impersonating a mini-app', () => {
    const demo = registeredDemo()
    const result = attachWindow()(
      { src: `superone-app://${demo.originHost}/index.html`, partition: 'persist:miniapp-other' },
      { preload: miniAppPreloadPath() },
    )
    expect(result.prevented).toBe(true)
  })
})
