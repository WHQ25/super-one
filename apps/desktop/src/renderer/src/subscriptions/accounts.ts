import { useCallback, useEffect } from 'react'
import { create, createStore, useStore } from 'zustand'
import type { SubscriptionHarness } from '@superone/shared/environment'
import { remoteUsage } from './readings'

type Mode = 'summary' | 'live' | 'force'
interface Snapshot<T> {
  data?: T
  /** Only a confirmed host result may enable management actions. */
  live: boolean
  receivedAt?: number
  loading: boolean
  error?: string
}
type Usage =
  | { kind: 'quota'; limits: Invalidatable; totals?: Invalidatable }
  | { kind: 'agent'; read: (id: string) => Promise<unknown> }
  | { kind: 'none' }

interface Invalidatable {
  invalidate: (scope: string, id?: string) => void
}

interface AccountSource<T> {
  kind: SubscriptionHarness
  platformId: string
  remote: 'none' | 'read' | 'manage'
  projectScoped?: boolean
  /** Local index-only reads cannot authorize management or replace verified accounts. */
  summaryIsIndex?: boolean
  read: (scope: string, path: string, mode: Mode) => Promise<T>
  summary: (raw: unknown) => T | undefined
  count: (data: T) => number
  identities?: (data: T) => Map<string, string>
  defaultId?: (data: T) => string | undefined
}

export const useCatalogVersion = create<number>(() => 0)
const PREFIX = 'superone:subscription-cache:v2:'
const SUMMARY_TTL = 24 * 60 * 60_000
const DISCOVERY_TTL = 30_000

export function createAccounts<T, K extends SubscriptionHarness, A, U extends Usage>(
  source: AccountSource<T> & { kind: K; actions: A; usage: U },
) {
  const store = createStore<Record<string, Snapshot<T>>>(() => ({}))
  store.subscribe(() => useCatalogVersion.setState(n => n + 1))
  const storageKey = (scope: string) => PREFIX + JSON.stringify([source.kind, scope])
  const initial = new Map<string, Snapshot<T>>()
  const requests = new Map<string, { mode: Mode; task: Promise<T | undefined> }>()
  const observers = new Map<string, Set<{ path: string }>>()
  const event = source.kind + '-accounts-changed'
  const supported = (scope: string) => scope === 'local' || source.remote !== 'none'
  function hydrate(scope: string): Snapshot<T> {
    const cached = initial.get(scope)
    if (cached) return cached
    const snapshot: Snapshot<T> = { live: false, loading: false }
    try {
      const raw = localStorage.getItem(storageKey(scope))
      if (raw) {
        const { at, data } = JSON.parse(raw)
        const age = Date.now() - at
        if (Number.isFinite(at) && age >= 0 && age < SUMMARY_TTL) snapshot.data = source.summary(data)
        else localStorage.removeItem(storageKey(scope))
      }
    } catch { /* the host remains authoritative */ }
    initial.set(scope, snapshot)
    return snapshot
  }
  const current = (scope: string) => store.getState()[scope] ?? hydrate(scope)
  function invalidate(scope: string, id?: string) {
    if (source.usage.kind === 'quota') {
      source.usage.limits.invalidate(scope, id)
      source.usage.totals?.invalidate(scope, id)
    }
    if (scope !== 'local') remoteUsage.invalidate(scope)
  }
  function publish(scope: string, data: T, live = true) {
    requests.delete(scope)
    const previous = current(scope).data
    if (source.identities && previous) {
      const next = source.identities(data)
      for (const [id, identity] of source.identities(previous)) {
        if (next.get(id) !== identity) {
          invalidate(scope, id)
          if (id && source.defaultId?.(previous) === id) invalidate(scope, '')
        }
      }
    }
    if (source.defaultId && previous && source.defaultId(previous) !== source.defaultId(data)) invalidate(scope, '')
    store.setState({ [scope]: { data, live, receivedAt: Date.now(), loading: false } })
    const summary = source.summary(data)
    if (summary !== undefined) {
      try {
        localStorage.setItem(storageKey(scope), JSON.stringify({ at: Date.now(), data: summary }))
      } catch { /* storage is optional */ }
    }
  }
  function load(scope: string, path: string, mode: Mode = 'live'): Promise<T | undefined> {
    if (!supported(scope) || (source.projectScoped && !path && scope !== 'local')) {
      return Promise.resolve(undefined)
    }
    const indexOnly = source.summaryIsIndex && scope === 'local'
    const pending = requests.get(scope)
    if (mode !== 'force' && pending && (mode === 'summary' || pending.mode !== 'summary' || !indexOnly)) return pending.task
    const before = current(scope)
    // Summary subscribers share host discovery. A stored Codex index cannot downgrade a verified list.
    if (mode === 'summary' && before.receivedAt != null && !before.error) {
      if (Date.now() - before.receivedAt < DISCOVERY_TTL) return Promise.resolve(before.data)
      if (indexOnly && before.live) mode = 'live'
    }
    store.setState({ [scope]: { ...before, loading: true, error: undefined } })
    const request = { mode, task: Promise.resolve<T | undefined>(undefined) }
    requests.set(scope, request)
    request.task = (async () => {
      try {
        const next = await source.read(scope, path, mode)
        if (request !== requests.get(scope)) return
        if (next == null) throw new Error('Account status unavailable')
        publish(scope, next, mode !== 'summary' || !indexOnly)
        return next
      } catch (error) {
        if (request === requests.get(scope)) {
          requests.delete(scope)
          store.setState({ [scope]: { ...before, live: false, loading: false, error: error instanceof Error ? error.message : String(error) } })
        }
      }
    })()
    return request.task
  }
  function onChange(e: Event) {
    const detail = e instanceof CustomEvent ? e.detail : undefined
    if (detail?.published) return
    const scope = detail?.connectionId ?? 'local'
    const watchers = observers.get(scope)
    if (!watchers) return
    const path = Array.from(watchers).find(w => w.path)?.path ?? ''
    invalidate(scope)
    void load(scope, path, 'force')
  }
  function observe(scope: string, path: string, mode: Mode) {
    if (!supported(scope)) return
    if (!observers.size) window.addEventListener(event, onChange)
    const watchers = observers.get(scope) ?? new Set<{ path: string }>()
    const observer = { path }
    watchers.add(observer)
    observers.set(scope, watchers)
    void load(scope, path, mode)
    return () => {
      watchers.delete(observer)
      if (!watchers.size) {
        observers.delete(scope)
        requests.delete(scope)
        if (current(scope).loading) store.setState({ [scope]: { ...current(scope), loading: false } })
      }
      if (!observers.size) window.removeEventListener(event, onChange)
    }
  }
  function useSnapshot(scope = 'local') {
    return useStore(store, state => state[scope] ?? hydrate(scope))
  }
  const inactive: Snapshot<T> = { live: false, loading: false }
  function useAccounts(scope = 'local', path = '', enabled = true, mode: Mode = 'live') {
    const state = useStore(store, state => enabled && supported(scope) ? state[scope] ?? hydrate(scope) : inactive)
    useEffect(() => enabled ? observe(scope, path, mode) : undefined, [scope, path, enabled, mode])
    const refresh = useCallback((force = true) => load(scope, path, force ? 'force' : 'live'), [scope, path])
    return { ...state, refresh }
  }
  function accountCount(scope: string) {
    if (!supported(scope)) return 0
    const { data } = current(scope)
    return data ? source.count(data) : 0
  }
  function notify(scope = 'local') {
    window.dispatchEvent(new CustomEvent(event, { detail: { connectionId: scope, published: true } }))
  }
  function reset(clearStorage: boolean) {
    requests.clear()
    if (clearStorage) {
      try {
        for (const scope of initial.keys()) localStorage.removeItem(storageKey(scope))
      } catch { /* optional */ }
    }
    initial.clear()
    store.setState({}, true)
  }
  return { ...source, invalidate, current, observe, supported, publish, notify, load, useAccounts, accountCount, useSnapshot, reset, storageKey }
}
