import { mkdirSync } from 'node:fs'
import { afterAll, vi } from 'vitest'
import { MOD_UI_UNAVAILABLE } from '@superone/shared/mod-ui'

// Home events open the app database through this stub path. A fresh machine
// does not have the directory, and better-sqlite3 will not create it.
const testUserData = '/tmp/superone-test-userData'
mkdirSync(testUserData, { recursive: true })

// A SuperOne-launched shell (e.g. a chat session inside the alpha app) exports
// SUPERONE_HOME / SUPERONE_VARIANT, and resolveSuperoneHome honours them ahead of
// the mocked Electron home. Strip them so path assertions match CI.
delete process.env.SUPERONE_HOME
delete process.env.SUPERONE_VARIANT

// Default stubs so files that import electron / @electron-toolkit/utils
// (via harness/home.ts) can load under vitest. Per-file vi.mock() still wins.
vi.mock('electron', () => ({
  app: {
    getPath: (name: string) => (name === 'userData' ? testUserData : '/tmp'),
    getVersion: () => '0.0.0-test',
  },
  BrowserWindow: class BrowserWindow {},
  ipcMain: { handle: () => undefined, on: () => undefined, removeHandler: () => undefined, removeListener: () => undefined },
  session: { defaultSession: {} },
  net: {
    fetch: (input: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(input, init),
  },
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: (s: string) => Buffer.from(s),
    decryptString: (buf: Buffer) => buf.toString(),
  },
}))
vi.mock('@electron-toolkit/utils', () => ({ is: { dev: false } }))
// Spawners await the login-shell PATH; tests must never run the user's shell.
vi.mock('./src/main/shell-path', () => ({
  ensureShellPath: () => Promise.resolve(),
  refreshShellPath: () => Promise.resolve(),
  isShellPathReady: () => true,
  withShellPath: <F>(fn: F) => fn,
}))

// This setup file re-runs in every test file (the forks pool shares no module
// cache), so anything imported here is paid 600+ times. jest-dom's matchers and
// the react-i18next bootstrap — which parses every translation bundle — are only
// reachable from tests that render, so they load lazily under jsdom only.
const isDom = typeof document !== 'undefined'

if (isDom) {
  // @tiptap/react destroys an unmounted editor in a 1ms timeout that reads
  // `document`. Vitest removes the jsdom globals without waiting for timers, so a
  // file whose last test unmounts an editor can fail the run after every test
  // passed. Timers of equal delay fire in order, so this one runs after it. Hooks
  // registered here run after the file's own; `setTimeout` is captured now because
  // a file may leave fake timers installed.
  const realSetTimeout = globalThis.setTimeout
  afterAll(() => new Promise<void>((resolve) => { realSetTimeout(resolve, 1) }))

  await import('@testing-library/jest-dom/vitest')

  // jsdom has no native text editing commands. Undo/redo is verified in browser stories.
  Object.defineProperty(document, 'execCommand', {
    configurable: true,
    writable: true,
    value: (command: string, _showUI: boolean, text?: string): boolean => {
      const field = document.activeElement
      if (command !== 'insertText' || typeof text !== 'string' || !(field instanceof HTMLTextAreaElement)) return false
      field.setRangeText(text, field.selectionStart, field.selectionEnd, 'end')
      field.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }))
      return true
    },
  })

  const [{ default: i18n }, { initReactI18next }, { resources }] = await Promise.all([
    import('i18next'),
    import('react-i18next'),
    import('@superone/shared/i18n'),
  ])

  if (!i18n.isInitialized) {
    await i18n
      .use(initReactI18next)
      .init({
        resources,
        lng: 'en',
        fallbackLng: 'en',
        interpolation: { escapeValue: false },
        returnNull: false,
      })
  }
}

if (typeof (globalThis as unknown as { self?: unknown }).self === 'undefined') {
  Object.defineProperty(globalThis, 'self', { configurable: true, writable: true, value: globalThis })
}

if (typeof globalThis.window !== 'undefined' && !(globalThis.window as unknown as Record<string, unknown>).app) {
  const noop = () => Promise.resolve(undefined)
  const w = globalThis.window as unknown as Record<string, unknown>
  // `on*` is a subscription everywhere in the preload API: it returns the
  // unsubscribe synchronously, and a component's effect cleanup calls it. A flat
  // promise-returning stub makes every such cleanup throw, so the default has to
  // know that much about the shape.
  const shaped = (fallback: () => unknown) =>
    new Proxy({} as Record<string | symbol, unknown>, {
      // Own properties win, so a test can `Object.assign(window.app, { … })` to
      // stub one call and keep every default. Reassigning with a spread cannot
      // work — a proxy over an empty target enumerates nothing.
      get: (target, prop) =>
        prop in target
          ? target[prop]
          : typeof prop === 'string' && prop.startsWith('on') ? () => () => {} : fallback,
    })
  w.app = shaped(noop)
  w.agent = shaped(noop)
  // `window.environment` needs a shape-aware default: `on*` subscriptions hand
  // back a synchronous unsubscribe, while every query resolves to an empty list
  // so components can render their list state without a per-test stub.
  w.environment = shaped(() => Promise.resolve([]))
  // A session no test stubbed is unknown to its host, as a renderer draft is.
  ;(w.environment as Record<string, unknown>).getSession = () => Promise.resolve(null)
  // No test session draws Claude mods: the gateway answers as for any other harness.
  ;(w.environment as Record<string, unknown>).modUi = () => Promise.reject(Object.assign(new Error(MOD_UI_UNAVAILABLE), { name: MOD_UI_UNAVAILABLE }))
  w.superonePlugin = {
    listClientPlugins: () => Promise.resolve({ entries: [], problems: [] }),
    invoke: () => Promise.resolve({ ok: false, error: { code: 'runtime_not_running', message: 'DeepSeek runtime is not running' } }),
    on: () => () => {},
    onPluginsChanged: () => () => {},
  }
}

if (typeof (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver === 'undefined') {
  class ResizeObserverMock {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
  Object.defineProperty(globalThis, 'ResizeObserver', { configurable: true, writable: true, value: ResizeObserverMock })
}

if (typeof (globalThis as unknown as { IntersectionObserver?: unknown }).IntersectionObserver === 'undefined') {
  class IntersectionObserverMock {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
    takeRecords(): never[] { return [] }
  }
  Object.defineProperty(globalThis, 'IntersectionObserver', { configurable: true, writable: true, value: IntersectionObserverMock })
}

if (typeof (globalThis as unknown as { requestIdleCallback?: unknown }).requestIdleCallback === 'undefined') {
  const ric = (cb: (deadline: { didTimeout: boolean; timeRemaining: () => number }) => void): number =>
    setTimeout(() => cb({ didTimeout: false, timeRemaining: () => 0 }), 0) as unknown as number
  const cic = (id: number): void => clearTimeout(id)
  Object.defineProperty(globalThis, 'requestIdleCallback', { configurable: true, writable: true, value: ric })
  Object.defineProperty(globalThis, 'cancelIdleCallback', { configurable: true, writable: true, value: cic })
}

if (typeof globalThis.Element !== 'undefined' && typeof globalThis.Element.prototype.scrollIntoView !== 'function') {
  Object.defineProperty(globalThis.Element.prototype, 'scrollIntoView', { configurable: true, writable: true, value: () => {} })
}

if (typeof globalThis.localStorage === 'undefined' || typeof globalThis.localStorage.setItem !== 'function') {
  const store = new Map<string, string>()
  const localStorage = {
    get length() {
      return store.size
    },
    clear() {
      store.clear()
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null
    },
    removeItem(key: string) {
      store.delete(key)
    },
    setItem(key: string, value: string) {
      store.set(key, String(value))
    },
  }
  Object.defineProperty(globalThis, 'localStorage', {
    value: localStorage,
    configurable: true,
    writable: true,
  })
}
