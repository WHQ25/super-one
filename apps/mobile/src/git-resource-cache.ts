import type { WorktreeInfo } from '@superone/shared/agent-types'
import type { ShellGitInfo } from './project-types'
import { projectRpc, type ProjectRpcClient } from './project-rpc'

type Resources = {
  'git.status': ShellGitInfo
  'git.worktreeInfo': WorktreeInfo
  'git.branches': { branches?: string[] }
  'git.worktreeCheckedOutBranches': { branches?: string[] }
}
type Client = ProjectRpcClient
type Entry = { pending: Promise<unknown>; expires: number }
const clients = new WeakMap<Client, Map<string, Entry>>()
/** The last value each read returned. Expiry and invalidation leave it, so a revisit can paint it while the read runs again. */
const latest = new WeakMap<Client, Map<string, unknown>>()
const keyFor = (type: string, project: string, cwd?: string) =>
  cwd ? JSON.stringify([project, type, cwd]) : JSON.stringify([project, type])

export function requestGitResource<T extends keyof Resources>(client: Client, type: T, projectPath: string, cwd?: string): Promise<Resources[T]> {
  let cache = clients.get(client)
  if (!cache) { cache = new Map(); clients.set(client, cache) }
  const key = keyFor(type, projectPath, cwd)
  const previous = cache.get(key)
  if (previous && previous.expires > Date.now()) return previous.pending as Promise<Resources[T]>
  const entry: Entry = { pending: Promise.resolve(), expires: Infinity }
  entry.pending = projectRpc(client, projectPath, type, cwd ? { cwd } : {}).then(value => {
    if (!value || (value as { error?: string }).error) throw new Error((value as { error?: string })?.error || 'Git info unavailable')
    entry.expires = Date.now() + (type === 'git.status' ? 5_000 : 30_000)
    let result: unknown = value
    if (type === 'git.status') {
      const status = value as { branch: string | null; head?: string; ahead?: number; behind?: number; porcelain?: string; insertions?: number; deletions?: number }
      result = { branch: status.branch, ...(status.head ? { head: status.head } : {}), ahead: status.ahead ?? 0, behind: status.behind ?? 0,
        dirty: { files: status.porcelain?.split('\n').filter(Boolean).length ?? 0, insertions: status.insertions ?? 0, deletions: status.deletions ?? 0 } } satisfies ShellGitInfo
    }
    let last = latest.get(client)
    if (!last) latest.set(client, last = new Map())
    last.delete(key)
    last.set(key, result)
    if (last.size > 256) last.delete(last.keys().next().value!)
    return result
  }).catch(error => {
    if (cache.get(key) === entry) cache.delete(key)
    throw error
  })
  cache.set(key, entry)
  // The UI can visit many projects during one long-lived connection.
  if (cache.size > 256) cache.delete(cache.keys().next().value!)
  return entry.pending as Promise<Resources[T]>
}

export function peekGitResource<T extends keyof Resources>(client: Client, type: T, projectPath: string, cwd?: string): Resources[T] | undefined {
  return latest.get(client)?.get(keyFor(type, projectPath, cwd)) as Resources[T] | undefined
}

export function invalidateGitResources(client: Client, projectPath?: string, type?: keyof Resources): void {
  const cache = clients.get(client)
  if (!cache) return
  if (!projectPath && !type) { cache.clear(); return }
  for (const key of cache.keys()) {
    const [keyProject, keyType] = JSON.parse(key) as [string, string]
    if ((!projectPath || keyProject === projectPath) && (!type || keyType === type)) cache.delete(key)
  }
}
