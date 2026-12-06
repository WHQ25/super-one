import { MAX_ATTACHMENT_BYTES } from '@superone/shared/attachment-validation'
import type { WorkspaceEntry } from '@superone/shared/environment'
import { parseRemoteProjectKey } from '@superone/shared/remote-resource-key'
import { hostProjectRoot, projectRpc, type ProjectRpcClient } from './project-rpc'
import { joinRemotePath, repoRelativePath, type RemoteDirectoryEntry } from './shell-state'

/**
 * A node project's files live on the node, which serves them through
 * `workspace.*` relative to the project root. The paired desktop's `files.*`
 * methods only reach its own disk, so they must never see a node folder.
 */

/** Largest upload sent inline to a node: what a chat attachment already carries over the same route. */
export const NODE_UPLOAD_MAX_BYTES = MAX_ATTACHMENT_BYTES
const NODE_WRITE_TIMEOUT_MS = 120_000

/** A browser folder as the node addresses it, or null when the project is on the desktop. */
export function nodeFolder(projectPath: string | null | undefined, path: string): { projectKey: string; relativePath: string } | null {
  if (!projectPath || !parseRemoteProjectKey(projectPath)) return null
  const relativePath = repoRelativePath(hostProjectRoot(projectPath), path)
  if (relativePath === null) throw new Error('This folder is outside the node project')
  return { projectKey: projectPath, relativePath }
}

const childPath = (relativePath: string, name: string) => relativePath ? `${relativePath}/${name}` : name

/** A node folder's entries as the node returns them; `cwd` lists another checkout, such as a worktree. */
export async function listNodeFolder(client: ProjectRpcClient, projectKey: string, relativePath: string, cwd?: string): Promise<RemoteDirectoryEntry[]> {
  const rows = await projectRpc<unknown>(client, projectKey, 'workspace.listDir', { relativePath: relativePath || '.', ...(cwd ? { cwd } : {}) })
  if (!Array.isArray(rows)) return []
  return rows.flatMap((row): RemoteDirectoryEntry[] => {
    const entry = row && typeof row === 'object' ? row as Partial<WorkspaceEntry> : null
    return typeof entry?.name === 'string' && entry.name ? [{ name: entry.name, isDirectory: entry.type === 'directory' }] : []
  })
}

/** Entries of a browser folder, directories first — the order the desktop lists them in. */
export async function listDirectory(client: ProjectRpcClient, path: string, projectPath: string | null): Promise<RemoteDirectoryEntry[]> {
  const node = nodeFolder(projectPath, path)
  if (!node) {
    // Always on: a dotfile is a normal part of a repo (`.github`, `.claude`), and
    // hiding them by default made the browser disagree with what the agent sees.
    const result = await client.rpc('files.listDir', { path, showHidden: true }) as { items?: RemoteDirectoryEntry[]; error?: string }
    if (result.error) throw new Error(result.error)
    return result.items ?? []
  }
  return (await listNodeFolder(client, node.projectKey, node.relativePath))
    .sort((a, b) => a.isDirectory === b.isDirectory ? a.name.localeCompare(b.name) : a.isDirectory ? -1 : 1)
}

/** Creates `name` inside a browser folder; resolves to the host error message, if any. */
export async function makeDirectory(client: ProjectRpcClient, parent: string, name: string, projectPath: string | null): Promise<string | undefined> {
  const node = nodeFolder(projectPath, parent)
  if (!node) return (await client.rpc('files.mkdir', { path: parent, name }) as { error?: string }).error
  if (!isPlainName(name)) return 'Invalid directory name'
  await projectRpc(client, node.projectKey, 'workspace.mkdir', { relativePath: childPath(node.relativePath, name) })
}

function isPlainName(name: string): boolean {
  return !!name && name !== '.' && name !== '..' && !/[\\/]/.test(name)
}

/** `name`, or `stem (n).ext` when taken — the desktop upload's naming, so nothing is overwritten. */
export function freeFileName(name: string, taken: ReadonlySet<string>): string {
  if (!taken.has(name)) return name
  const dot = name.lastIndexOf('.')
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, '']
  for (let i = 1; i < 10_000; i++) {
    const candidate = `${stem} (${i})${ext}`
    if (!taken.has(candidate)) return candidate
  }
  throw new Error('Could not find a free file name')
}

/**
 * Writes a picked file into a node project folder and returns its host path.
 * `workspace.writeFile` overwrites, so the name is chosen against a fresh
 * listing; a file created in between those two calls can still be replaced.
 */
export async function uploadToNodeProject(client: ProjectRpcClient, projectPath: string, folder: string,
  file: { name: string; size: number; base64(): Promise<string> }): Promise<string> {
  const node = nodeFolder(projectPath, folder)
  if (!node) throw new Error('Not a node project')
  const picked = file.name.split(/[\\/]/).pop() ?? ''
  if (!isPlainName(picked)) throw new Error('Invalid file name')
  if (file.size > NODE_UPLOAD_MAX_BYTES) throw new Error(`File too large to upload to a node (max ${NODE_UPLOAD_MAX_BYTES / 1_000_000} MB)`)
  const entries = await listDirectory(client, folder, projectPath)
  const name = freeFileName(picked, new Set(entries.map(entry => entry.name)))
  await projectRpc(client, node.projectKey, 'workspace.writeFile', {
    relativePath: childPath(node.relativePath, name), content: await file.base64(), encoding: 'base64',
  }, { timeoutMs: NODE_WRITE_TIMEOUT_MS })
  return joinRemotePath(folder, name)
}
