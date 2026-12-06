import { LIST_FILES_EXCLUDED } from '@superone/shared/list-files-excluded'
import { isUnservedMethod } from '@superone/shared/environment/transcript-window'
import { parseRemoteProjectKey } from '@superone/shared/remote-resource-key'
import { projectRpc, type ProjectRpcClient } from './project-rpc'
import { resolveBrowsePath } from './mention-browse-state'
import type { MentionItem } from './mentions'

export interface BrowseEntry {
  name: string
  isDirectory: boolean
}

export interface BrowseResult {
  items: MentionItem[]
  error?: string
}

type ListDirectoryReply = {
  items?: unknown
  appliedIgnoreMode?: unknown
  error?: unknown
}

function parseEntries(raw: unknown): BrowseEntry[] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap((row): BrowseEntry[] => {
    if (!row || typeof row !== 'object') return []
    const value = row as Record<string, unknown>
    if (typeof value.name !== 'string' || !value.name) return []
    return [{ name: value.name, isDirectory: value.isDirectory === true }]
  })
}

/**
 * Turn a directory listing into rows the composer can insert or descend into.
 *
 * `dir-entry` is the kind that means "still navigable text": inserting a
 * directory row appends its separator and keeps the query open, rather than
 * committing a chip the user cannot type past.
 */
export function browseItems(entries: BrowseEntry[], dir: string): MentionItem[] {
  return entries.map((entry) => ({
    kind: 'dir-entry',
    path: `${dir}${entry.name}`,
    isDirectory: entry.isDirectory,
    label: entry.name,
  }))
}

/**
 * List one directory under the session's checkout.
 *
 * `ignoreMode: 'gitignore'` is a **deliberate divergence from the desktop file
 * picker**, which applies only the fixed exclusion set. A phone has no keyboard
 * to type past a project's generated output. A host that predates the option
 * answers unfiltered and says so, and the fixed set is then applied here so the
 * listing is at least never a wall of dependencies.
 */
export async function requestDirectory(
  client: ProjectRpcClient,
  projectPath: string,
  root: string,
  dir: string,
): Promise<BrowseResult> {
  let reply: ListDirectoryReply
  try {
    reply = await projectRpc(client, projectPath, 'files.listDir', {
      path: resolveBrowsePath(root, dir),
      showHidden: true,
      ignoreMode: 'gitignore',
    }) as ListDirectoryReply
  } catch (error) {
    if (!isUnservedMethod(error)) throw error
    return { items: browseItems(await listCheckoutDirectory(client, projectPath, root, dir), dir) }
  }
  if (typeof reply?.error === 'string' && reply.error) return { items: [], error: reply.error }
  const entries = parseEntries(reply?.items)
  const filtered = reply?.appliedIgnoreMode === 'gitignore'
    ? entries
    : entries.filter((entry) => !LIST_FILES_EXCLUDED.has(entry.name))
  return { items: browseItems(filtered, dir) }
}

/** Client-side match for a directory the host could not scope-search for us. */
export function filterBrowseItems(items: MentionItem[], needle: string): MentionItem[] {
  const lowered = needle.trim().toLowerCase()
  if (!lowered) return items
  return items.filter((item) => (item.label ?? item.path).toLowerCase().includes(lowered))
}

/**
 * A node lists by project and checkout, not by host path (`workspace.listDir`).
 * It applies no ignore rules, so the fixed exclusion set stands in for them.
 */
async function listCheckoutDirectory(client: ProjectRpcClient, projectPath: string, root: string, dir: string): Promise<BrowseEntry[]> {
  const projectRoot = parseRemoteProjectKey(projectPath)?.path ?? projectPath
  const checkout = root && root !== projectPath && root !== projectRoot ? { cwd: root } : {}
  const relativePath = dir.replace(/^[/\\]+/, '').replace(/[/\\]+$/, '') || '.'
  const rows = await projectRpc<unknown>(client, projectPath, 'workspace.listDir', { relativePath, ...checkout })
  if (!Array.isArray(rows)) return []
  return rows.flatMap((row): BrowseEntry[] => {
    const value = row && typeof row === 'object' ? row as Record<string, unknown> : null
    if (typeof value?.name !== 'string' || !value.name || LIST_FILES_EXCLUDED.has(value.name)) return []
    return [{ name: value.name, isDirectory: value.type === 'directory' }]
  })
}
