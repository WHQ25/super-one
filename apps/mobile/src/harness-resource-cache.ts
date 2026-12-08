import type { PersistedWorkspace } from './persisted-workspace'
import type { MobileRpcClient } from './runtime-session-rpc'
import type { RemoteSystemInfo } from '@superone/shared/agent-types'
import { acpAgentIdForHarness, isAcpProtocolHarness, resolveLegacyHarnessId } from '@superone/shared/acp-brand'

export type HarnessResourceClient = Pick<MobileRpcClient, 'rpc' | 'resolveProject'>
type Client = HarnessResourceClient
type ProjectResources = { workspaceDirs?: string[]; projectSlashCommands?: unknown[]; skills?: unknown[] }
type Resources = { get_system_info: RemoteSystemInfo; get_project_resources: ProjectResources }
type Entry = { value?: unknown; pending: Promise<unknown>; updatedAt: number; refreshing: boolean }
// A new device connection gets a new client. Never share its catalogs with another host.
const persistence = new WeakMap<Client, PersistedWorkspace>()
type ResourceListener = (type: keyof Resources, projectPath: string, provider: string, value: unknown, acpAgentId?: string | null) => void
const listeners = new WeakMap<Client, Set<ResourceListener>>()
export function subscribeHarnessResources(client: Client, listener: ResourceListener): () => void {
  let subscriptions = listeners.get(client)
  if (!subscriptions) { subscriptions = new Set(); listeners.set(client, subscriptions) }
  subscriptions.add(listener)
  return () => { subscriptions.delete(listener) }
}

const connections = new WeakMap<Client, Map<string, Entry>>()

function entries(client: Client) {
  let cache = connections.get(client)
  if (!cache) { cache = new Map(); connections.set(client, cache) }
  return cache
}

function splitProviderKey(type: keyof Resources, provider: string, acpAgentId?: string | null): {
  harnessId: string
  acpAgentId: string | null
  cacheProvider: string
} {
  const fromKey = provider.startsWith('acp:') ? provider.slice(4).trim() || null : null
  const hintedAgent = fromKey ?? acpAgentId?.trim() ?? null
  const resolved = resolveLegacyHarnessId(fromKey ? 'acp' : provider, { acpAgentId: hintedAgent }) ?? provider
  const agent = isAcpProtocolHarness(resolved)
    ? (hintedAgent || acpAgentIdForHarness(resolved))
    : null
  const cacheProvider = type === 'get_system_info' && agent ? `acp:${agent}` : resolved
  return { harnessId: resolved, acpAgentId: agent, cacheProvider }
}

const keyFor = (type: keyof Resources, projectPath: string, cacheProvider: string) => JSON.stringify([type, projectPath, cacheProvider])

/** The entry for `key`, seeded from what an earlier launch saved when this connection has not read it yet. */
function entryFor(client: Client, key: string): Entry | undefined {
  const cache = entries(client)
  if (!cache.has(key)) {
    const value = persistence.get(client)?.get(`catalog:${key}`)
    if (value !== undefined) cache.set(key, { value, pending: Promise.resolve(value), updatedAt: 0, refreshing: false })
  }
  return cache.get(key)
}

export function peekHarnessResource<T extends keyof Resources>(
  client: Client, type: T, projectPath: string, provider: string, acpAgentId?: string | null,
): Resources[T] | undefined {
  const { cacheProvider } = splitProviderKey(type, provider, acpAgentId)
  return entryFor(client, keyFor(type, projectPath, cacheProvider))?.value as Resources[T] | undefined
}

export function requestHarnessResource<T extends keyof Resources>(
  client: Client,
  type: T,
  projectPath: string,
  provider: string,
  refresh: boolean | { force?: boolean; acpAgentId?: string | null } = false,
  acpAgentId?: string | null,
): Promise<Resources[T]> {
  const cache = entries(client)
  const effectiveAcpAgentId = acpAgentId !== undefined
    ? acpAgentId
    : (typeof refresh === 'object' ? refresh.acpAgentId : undefined)
  const isRefresh = typeof refresh === 'boolean' ? refresh : Boolean(refresh.force)
  const { harnessId, acpAgentId: resolvedAcpAgentId, cacheProvider } = splitProviderKey(type, provider, effectiveAcpAgentId)
  const key = keyFor(type, projectPath, cacheProvider)
  const existing = entryFor(client, key)
  if (existing && !isRefresh) {
    if (existing.value !== undefined && Date.now() - existing.updatedAt > 60_000 && !existing.refreshing) {
      void requestHarnessResource(client, type, projectPath, cacheProvider, true).catch(() => {})
      return Promise.resolve(existing.value as Resources[T])
    }
    return existing.value !== undefined ? Promise.resolve(existing.value as Resources[T]) : existing.pending as Promise<Resources[T]>
  }
  // A refresh keeps the last known value readable until the new one lands, so
  // a peek during reconnect serves the catalog it had instead of nothing.
  const entry: Entry = { value: existing?.value, pending: Promise.resolve(), updatedAt: existing?.updatedAt ?? 0, refreshing: true }
  entry.pending = Promise.resolve().then(async () => {
    const project = await client.resolveProject(projectPath)
    return client.rpc(type === 'get_system_info' ? 'harness.systemInfo' : 'harness.projectResources', {
      projectId: project.projectId, harnessId,
      ...(type === 'get_system_info' && resolvedAcpAgentId ? { acpAgentId: resolvedAcpAgentId } : {}),
      ...(type === 'get_system_info' && typeof refresh === 'object' && refresh.force ? { force: refresh.force } : {}),
    // A cold catalog spawns the harness to probe it; the hosts allow 40s for that.
    }, { environmentId: project.environmentId, ...(type === 'get_system_info' ? { timeoutMs: 45_000 } : {}) })
  }).then((value) => {
    if (!value || (value as { error?: string }).error) {
      throw new Error((value as { error?: string } | null)?.error || 'Could not load harness resources')
    }
    const current = connections.get(client) === cache && cache.get(key) === entry
    if (current) persistence.get(client)?.set(`catalog:${key}`, value)
    entry.value = value
    entry.updatedAt = Date.now()
    entry.refreshing = false
    if (current) for (const listener of listeners.get(client) ?? []) {
      try { listener(type, projectPath, harnessId, value, resolvedAcpAgentId) } catch { /* one consumer cannot fail the shared read */ }
    }
    return value
  }).catch((error) => {
    entry.refreshing = false
    if (cache.get(key) === entry) {
      if (entry.value !== undefined) entry.pending = Promise.resolve(entry.value)
      else cache.delete(key)
    }
    throw error
  })
  cache.set(key, entry)
  return entry.pending as Promise<Resources[T]>
}

export async function preloadHarnessResources(client: Client, projectPath: string, providers: readonly string[]) {
  await Promise.allSettled([...new Set(providers)].flatMap((provider) => [
    requestHarnessResource(client, 'get_system_info', projectPath, provider),
    requestHarnessResource(client, 'get_project_resources', projectPath, provider),
  ]))
}

export function clearHarnessResources(client: Client) { connections.delete(client) }

/** Refresh the connected host's known catalogs after transport/session restore. */
export async function refreshHarnessResources(client: Client) {
  const keys = [...entries(client).keys()]
  await Promise.allSettled(keys.map((key) => {
    const [type, projectPath, provider] = JSON.parse(key) as [keyof Resources, string, string]
    return requestHarnessResource(client, type, projectPath, provider, true)
  }))
}

/** Reconnect invalidates freshness without launching unused harnesses. */
export function markHarnessResourcesStale(client: Client): void {
  for (const entry of entries(client).values()) entry.updatedAt = 0
}

export function bindHarnessPersistence(client: Client, cache: PersistedWorkspace): void { persistence.set(client, cache) }
