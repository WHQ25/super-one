import { createStore, useStore } from 'zustand'
import { USAGE_POLL_MS } from '@superone/shared/subscription-usage'
import type { ClaudeRateLimits, CodexAccountUsage, CodexRateLimits, ProviderRateLimits } from '@superone/shared/agent-types'
import type { EnvironmentUsageReport } from '@superone/shared/environment'
import { codexAccountProviderId } from '@superone/shared/codex-accounts'
import { antigravityAccountProviderId } from '@superone/shared/antigravity-auth'

interface Reading<T> {
  value?: T
  fetchedAt?: number
  loading?: boolean
  error?: boolean
  pending?: Promise<void>
  forced?: boolean
}

export interface ReadOptions {
  force?: boolean
  preferCached?: boolean
  revalidate?: boolean
}

/** One request owner per resource. Replacing the entry detaches any obsolete completion. */
export function createReadings<T>(read: (scope: string, id: string, path: string, options: ReadOptions) => Promise<T | null>) {
  const store = createStore<Record<string, Record<string, Reading<T>>>>(() => ({}))
  const empty: Record<string, Reading<T>> = {}
  const get = (scope: string) => store.getState()[scope] ?? empty
  const useScope = (scope: string) => useStore(store, state => state[scope] ?? empty)
  const put = (scope: string, id: string, entry: Reading<T>) =>
    store.setState({ [scope]: { ...get(scope), [id]: entry } })
  function invalidate(scope: string, id?: string) {
    if (id == null) { store.setState({ [scope]: {} }); return }
    const next = { ...get(scope) }
    delete next[id]
    store.setState({ [scope]: next })
  }
  function load(scope: string, id: string, path: string, options: ReadOptions = {}): Promise<void> {
    const last = get(scope)[id]
    if (last?.pending && (!options.force || last.forced)) return last.pending
    if (!options.force && !options.revalidate && !last?.error && last?.fetchedAt != null &&
        Date.now() - last.fetchedAt < USAGE_POLL_MS) return Promise.resolve()
    const entry: Reading<T> = { ...last, loading: true, forced: options.force }
    const run = async () => {
      let value: T | null = null
      try { value = await read(scope, id, path, options) } catch { /* retain last successful sample */ }
      if (get(scope)[id] !== entry) return
      const meta = value as { fetchedAt?: number | null; error?: unknown } | null
      const error = !value || !!meta?.error
      put(scope, id, {
        value: value ?? last?.value, loading: false, error,
        fetchedAt: meta?.fetchedAt ?? (error ? last?.fetchedAt : Date.now()),
      })
    }
    put(scope, id, entry)
    entry.pending = run()
    return entry.pending
  }
  return { useScope, get, invalidate, load, clear: () => store.setState({}, true) }
}

export const claudeLimits = createReadings<ClaudeRateLimits>((scope, id, _, { force = false, preferCached }) => {
  if (scope !== 'local') return Promise.resolve(null)
  const dir = id === '__cli__' ? null : id
  return preferCached === undefined ? window.app.claudeGetRateLimits(force, dir)
    : window.app.claudeGetRateLimits(force, dir, preferCached)
})

export const codexLimits = createReadings<CodexRateLimits>((_, id, path, { force = false, preferCached }) => {
  const provider = id.startsWith('external:') ? id.slice('external:'.length) : id ? codexAccountProviderId(id) : null
  return preferCached === undefined ? window.app.codexGetRateLimits(path, provider, force)
    : window.app.codexGetRateLimits(path, provider, force, preferCached)
})

export const codexTotals = createReadings<CodexAccountUsage>((_, id, path, { force = false, preferCached }) =>
  window.app.codexGetAccountUsage(path, id === '' ? null : codexAccountProviderId(id), null, force, preferCached ?? false))

function acpLimits(agentId: string) {
  return createReadings<ProviderRateLimits>((scope, id, path, { force = false }) => {
    if (scope !== 'local') return Promise.resolve(null)
    return id ? window.app.acpGetRateLimits(path, agentId, force, antigravityAccountProviderId(id))
      : window.app.acpGetRateLimits(path, agentId, force)
  })
}
export const antigravityLimits = acpLimits('antigravity')
export const grokLimits = acpLimits('grok-build')
export const remoteUsage = createReadings<EnvironmentUsageReport>((scope, _id, _path, { force = false }) =>
  window.environment.getUsage(scope, force))

export function resetProviderUsageCache() {
  for (const source of [claudeLimits, codexLimits, codexTotals, antigravityLimits, grokLimits, remoteUsage]) source.clear()
}
