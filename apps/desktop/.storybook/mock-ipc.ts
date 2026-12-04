type AnyFn = (...args: unknown[]) => unknown

const overrides: Record<string, Record<string, AnyFn>> = {}

/**
 * Register a mock for `window.<ns>.<key>()` for the current story. Call from a
 * meta or story `beforeEach`, a decorator, or a render effect — never at module
 * top level: `resetIpcMocks` clears every registration before each story, so a
 * top-level call would only apply until the first story renders.
 */
export function mockIpc(ns: string, key: string, fn: AnyFn): void {
  ;(overrides[ns] ??= {})[key] = fn
}

const warnCache = new Map<string, AnyFn>()

/**
 * The unmocked fallback for `window.<ns>.<key>`, one function per key. A stable
 * identity matters: hooks default a parameter to `window.app.<ns>` and list it
 * as an effect dependency, so a fresh function per read re-runs the effect on
 * every render.
 */
const warn = (ns: string, key: string): AnyFn => {
  const id = `${ns}.${key}`
  let fn = warnCache.get(id)
  if (!fn) {
    fn = (...args: unknown[]) => {
      console.warn(`[storybook] window.${id}() called without mock`, args)
      return Promise.resolve(undefined)
    }
    warnCache.set(id, fn)
  }
  return fn
}

const offNoop = () => {}

/**
 * Properties read as VALUES rather than called as IPC.
 *
 * The proxy answers every key with a function, which silently defeats any
 * feature gate that inspects a field instead of awaiting a call —
 * `shouldApplyLiquidGlassClass` checks `typeof app.supportsLiquidGlass ===
 * 'boolean'` and `app.platform === 'darwin'`, so glass could never turn on in
 * Storybook no matter what the store said. Values win over the function
 * fallback; stories still opt in through the store, so nothing changes for a
 * story that leaves `liquidGlass` at its default `false`.
 */
const values: Record<string, Record<string, unknown>> = {
  app: { platform: 'darwin', supportsLiquidGlass: true,
    collaborationMailbox: { list: async () => [], onChanged: () => offNoop },
    // Every expanded project row lists its automations.
    listAutomations: async () => [],
    // A namespace, not a call: bot hooks treat a missing `bots` as "feature off".
    // Stories that need bots register one with `mockIpc('app', 'bots', ...)`.
    bots: undefined,
  },
  environment: { callAutomation: async (_connection: unknown, method: unknown) => method === 'automation.list' ? { automations: [] } : Promise.reject(new Error('No automation mutation mock')) },
  // The mini-app store reads this at module init, before any story mock runs,
  // and stores the result as its `hosts` array.
  miniapp: { hostList: async () => [] },
}

const proxyFor = (ns: string): Record<string, AnyFn> => {
  return new Proxy(
    {},
    {
      get(_target, prop: string) {
        if (prop === 'then') return undefined
        if (overrides[ns]?.[prop]) return overrides[ns][prop]
        if (values[ns] && prop in values[ns]) return values[ns][prop] as AnyFn
        if (prop.startsWith('on')) {
          return (..._args: unknown[]) => offNoop
        }
        return warn(ns, prop)
      },
    }
  ) as Record<string, AnyFn>
}

const GLOBALS = ['agent', 'environment', 'app', 'miniapp', 'terminal', 'electron'] as const
const baseline = new Map<string, unknown>()

export function installIpcMocks(): void {
  const w = window as unknown as Record<string, unknown>
  if (!w.agent) w.agent = proxyFor('agent')
  if (!w.environment) w.environment = proxyFor('environment')
  if (!w.app) w.app = proxyFor('app')
  if (!w.miniapp) w.miniapp = proxyFor('miniapp')
  if (!w.terminal) w.terminal = proxyFor('terminal')
  if (!w.electron) {
    w.electron = {
      ipcRenderer: {
        send: warn('electron.ipcRenderer', 'send'),
        invoke: warn('electron.ipcRenderer', 'invoke'),
        on: () => offNoop,
        once: () => offNoop,
        removeListener: offNoop,
        removeAllListeners: offNoop,
      },
      process: { platform: 'darwin', versions: {} },
    }
  }
  for (const key of GLOBALS) if (!baseline.has(key)) baseline.set(key, w[key])
}

/**
 * Drop every `mockIpc` registration and put back the `window.*` IPC objects a
 * story replaced, so no story sees mocks left behind by the one rendered before
 * it. Runs from the preview's global `beforeEach`.
 */
export function resetIpcMocks(): void {
  for (const ns of Object.keys(overrides)) delete overrides[ns]
  const w = window as unknown as Record<string, unknown>
  for (const [key, value] of baseline) w[key] = value
}

// Renderer modules subscribe to IPC at *module init* (e.g. chat-store's prefs cache calls
// `window.app.onAppSettingsChange` top-level). Preview's own `installIpcMocks()` call runs
// after its imports have already been evaluated, so the mocks must land as an import-time
// side effect of this module — it is imported before any renderer store.
installIpcMocks()
