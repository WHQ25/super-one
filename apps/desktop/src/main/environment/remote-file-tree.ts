/**
 * File-tree listing + mutations for remote projects (`remote:<connectionId>:<hostPath>`).
 *
 * Sidebar Files uses `app.listDir` / move / rename / delete IPC. Local paths use
 * disk APIs; remote keys go through EnvironmentHost workspace + git RPC.
 *
 * Drag (rows of a remote tree drag in-page as `remote:` keys, never downloaded first):
 * - local (or Finder) → remote: copy/move via workspace.writeFile/mkdir
 * - remote → local tree: `exportRemotePath` through the preview cache
 * - within one remote project: workspace.move
 * - between remote projects: unsupported
 */

import { randomUUID } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs'
import { basename, dirname, extname, join } from 'node:path'
import type {
  GitFileContent,
  GitFileDiff,
  GitInfo,
  GitInfoOptions,
  GitInfoResult,
  WorktreeEntry,
  WorktreeInfo,
} from '@superone/shared/agent-types'
import type { FileEntryKind, FileOpResult, FileTreeEntry } from '@superone/shared/agent-types'
import type { WorkspaceEntry } from '@superone/shared/environment'
import { parseRemoteProjectKey } from '@superone/shared/remote-resource-key'
import {
  GIT_MENTION_CAPABILITIES_UNKNOWN,
  parseGitMentionCapabilities,
  type GitMentionCapabilities,
  type GitMentionRefKind,
  type GitMentionRefsResult,
} from '@superone/shared/git-mention-query'
import { AUDIO_EXTENSIONS, BINARY_IMAGE_EXTENSIONS, MODEL_EXTENSIONS, MODEL_MIME, OFFICE_MIME, OFFICE_PREVIEW_MAX_BYTES, PDF_EXTENSIONS, VIDEO_EXTENSIONS, officePreviewKind } from '@superone/shared/file-preview'
import {
  EMPTY_PAIR,
  parseGitStatusFiles,
  parseGitStatusOutput,
  resolveEntryStatusPair,
  type ParsedGitStatus,
  type ParsedGitStatusFile,
  localBranchList,
  type LocalBranchList,
} from '@superone/runtime/git'
import { AsyncCoalescer } from '@superone/runtime/async-coalescer'
import { createKeyedGitReadCache } from '../git/keyed-git-read-cache'
import { isFileReadOnly } from '../file-read-limits'
import type { EnvironmentHost } from './environment-host'
import { RemoteEnvironmentGateway } from './remote-environment-gateway'
import { localRepoTwins, type LocalBlobSource } from './local-repo-twins'
import { materializeRemoteProjectFile, remoteProjectCacheRoot, resolveSessionFile, resolverDepsFor, type RemoteProjectFileSource } from './session-file-resolver'
import { parseNodeZonePath } from './sync-zone-paths'
import { toLocalFileUrl } from '@superone/shared/path-display'
import { mediaFileGrants } from '../media/media-file-grants'

/** Coalesce status-bar + file-tree git.status RPCs (same as local 1.5s window). */
const REMOTE_GIT_STATUS_TTL_MS = 1_500
const remoteGitStatusCoalescer = new AsyncCoalescer<{
  isRepo?: boolean
  branch?: string | null
  dirty?: boolean
  porcelain?: string
  insertions?: number
  deletions?: number
}>(REMOTE_GIT_STATUS_TTL_MS)

/** Drop cached remote git.status (after checkout / worktree switch, or tests). */
export function invalidateRemoteGitStatusCache(key?: string): void {
  if (key) remoteGitStatusCoalescer.invalidate(key)
  else remoteGitStatusCoalescer.clear()
}

/**
 * B does not push worktree or `@git` changes. Reuse a burst of session
 * switches, then read again. `not-repo` and a missing project are not stored:
 * the next open may have registered the checkout. `unsupported` is a failed
 * probe, not a stable answer.
 */
const REMOTE_GIT_READ_TTL_MS = 30_000
const remoteGitReads = createKeyedGitReadCache<WorktreeInfo | null, GitMentionCapabilities>({
  worktreeTtlMs: REMOTE_GIT_READ_TTL_MS,
  mentionTtlMs: REMOTE_GIT_READ_TTL_MS,
  unstableWorktree: (value) => value == null,
  unstableMention: (value) => value.repo === 'unsupported' || value.repo === 'not-repo',
})

/** Host path → project that owns it. A worktree is not its own project, so the first successful probe is reused. */
const branchOwnerByPath = new Map<string, string>()

/** Drop cached worktree and mention reads for one remote folder, or every folder. */
export function invalidateRemoteGitReads(folderPath?: string): void {
  remoteGitReads.invalidate(folderPath)
  invalidateRemoteGitStatusCache()
  if (folderPath) branchOwnerByPath.delete(folderPath)
  else branchOwnerByPath.clear()
}

/** Drop cached git reads for one node. Keys are `remote:<connectionId>:<path>` and `<connectionId>:<projectId>:<cwd>`. */
export function invalidateRemoteGitReadsForConnection(connectionId: string): void {
  const folderPrefix = `remote:${connectionId}:`
  remoteGitReads.invalidateMatching((key) => key.startsWith(folderPrefix))
  remoteGitStatusCoalescer.invalidateMatching((key) => key.startsWith(`${connectionId}:`))
  for (const key of branchOwnerByPath.keys()) {
    if (key.startsWith(folderPrefix)) branchOwnerByPath.delete(key)
  }
}

const SKIP_NAMES = new Set(['.git', '.DS_Store'])
/** Match node workspace.writeFile / readFile payload cap. */
export const MAX_TRANSFER_BYTES = 10 * 1024 * 1024
/** Largest project media file copied to this desktop for preview; past the payload cap it arrives in windows. */
export const MAX_MEDIA_TRANSFER_BYTES = 256 * 1024 * 1024

const REMOTE_IMAGE_EXTS = BINARY_IMAGE_EXTENSIONS
const REMOTE_PDF_EXTS = PDF_EXTENSIONS
const REMOTE_VIDEO_EXTS = VIDEO_EXTENSIONS
const REMOTE_AUDIO_EXTS = AUDIO_EXTENSIONS
const REMOTE_MODEL_EXTS = MODEL_EXTENSIONS
const REMOTE_MIME: Record<string, string> = {
  ...MODEL_MIME,
  ...OFFICE_MIME,
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.pdf': 'application/pdf',
  '.mp4': 'video/mp4',
  '.m4v': 'video/x-m4v',
  '.webm': 'video/webm',
  '.ogg': 'video/ogg',
  '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.flac': 'audio/flac',
  '.aac': 'audio/aac',
  '.m4a': 'audio/mp4',
}
const REMOTE_EXT_LANG: Record<string, string> = {
  '.ts': 'typescript',
  '.tsx': 'tsx',
  '.js': 'javascript',
  '.jsx': 'jsx',
  '.py': 'python',
  '.rb': 'ruby',
  '.rs': 'rust',
  '.go': 'go',
  '.java': 'java',
  '.json': 'json',
  '.ipynb': 'json',
  '.yaml': 'yaml',
  '.yml': 'yaml',
  '.toml': 'toml',
  '.html': 'html',
  '.css': 'css',
  '.scss': 'scss',
  '.md': 'markdown',
  '.sh': 'bash',
  '.sql': 'sql',
  '.swift': 'swift',
  '.kt': 'kotlin',
  '.c': 'c',
  '.cpp': 'cpp',
  '.cs': 'csharp',
  '.php': 'php',
}

function bufferFromWorkspaceContent(content: string | Uint8Array): Buffer {
  if (typeof content === 'string') return Buffer.from(content, 'utf8')
  return Buffer.from(content)
}

export function normalizeHostPath(path: string): string {
  return path.replace(/\\/g, '/').replace(/\/+$/, '') || '/'
}

/** macOS binds these directories through /private. Git reports that form. */
function macosSystemPath(path: string): string {
  const normalized = normalizeHostPath(path)
  const short = normalized.startsWith('/private/') ? normalized.slice('/private'.length) : normalized
  if (
    short === '/tmp' || short.startsWith('/tmp/')
    || short === '/var' || short.startsWith('/var/')
    || short === '/etc' || short.startsWith('/etc/')
  ) return short
  return normalized
}

export function hostPathsEqual(a: string, b: string): boolean {
  return macosSystemPath(a) === macosSystemPath(b)
}

/**
 * Project-relative path for a remote file op.
 *
 * Callers may hand us a host-absolute path — chat file chips cite the path the
 * agent wrote (`/root/workspace/proj/a.md`), and the renderer cannot always
 * relativize it. Stripping only the leading slash would resolve it against the
 * project root a second time (`/root/workspace/proj/root/workspace/proj/a.md`),
 * so strip the project's host path first.
 */
export function toRemoteRelativePath(hostPath: string, filePath: string): string {
  const p = filePath.replace(/\\/g, '/')
  const root = normalizeHostPath(hostPath)
  if (root !== '/' && p.startsWith(root + '/')) return p.slice(root.length + 1)
  return p.replace(/^\/+/, '')
}

export interface RemoteProjectContext {
  connectionId: string
  environmentId: string
  projectId: string
  hostPath: string
  /** Linked checkout under the owning project, never a separately registered project. */
  cwd?: string
}

/** Map node workspace.listDir entries into the renderer FileTreeEntry shape. */
export function mapWorkspaceEntriesToFileTree(
  entries: WorkspaceEntry[],
  parsed?: ParsedGitStatus | null,
): FileTreeEntry[] {
  const mapped: FileTreeEntry[] = []
  for (const entry of entries) {
    if (SKIP_NAMES.has(entry.name)) continue
    // Workspace paths are project-root-relative; keep them as the tree keys.
    const path = entry.path === '.' ? entry.name : entry.path.replace(/\\/g, '/')
    const isDirectory = entry.type === 'directory'
    const pair = parsed ? resolveEntryStatusPair(path, isDirectory, parsed) : EMPTY_PAIR
    mapped.push({
      name: entry.name,
      path,
      isDirectory,
      children: undefined,
      gitIndex: pair.index,
      gitWorktree: pair.worktree,
    })
  }
  mapped.sort((a, b) => {
    if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1
    return a.name.localeCompare(b.name)
  })
  return mapped
}

export async function resolveRemoteProjectContext(
  host: EnvironmentHost,
  folderPath: string,
  opts?: {
    /**
     * When true (default for file-tree open), resolve linked checkouts under
     * their owning project before registering an ordinary missing folder.
     * False only looks up registered project roots (used by git probes).
     */
    registerIfMissing?: boolean
  },
): Promise<RemoteProjectContext | null> {
  const remote = parseRemoteProjectKey(folderPath)
  if (!remote) return null

  const known = host.connections.listKnown().find((k) => k.connectionId === remote.connectionId)
  if (!known) {
    throw new Error(`unknown remote connection ${remote.connectionId}`)
  }

  const projects = await host.listProjects(remote.connectionId)
  let project = projects.find((p) => hostPathsEqual(p.path, remote.path))
  if (!project) {
    if (opts?.registerIfMissing === false) return null
    const gw = asRemoteGitGateway(host.getGateway(known.environmentId))
    if (gw?.gitWorktrees) {
      for (const candidate of projects) {
        const worktrees = await gw.gitWorktrees(candidate.projectId)
        if (Array.isArray(worktrees) && worktrees.some(wt => typeof wt.path === 'string' && hostPathsEqual(wt.path, remote.path))) {
          if (!gw.resolveWorkspaceCwd) throw new Error('Update the node to browse worktree files without registering another project.')
          let cwd: string
          try {
            cwd = (await gw.resolveWorkspaceCwd(candidate.projectId, remote.path)).cwd
          } catch (error) {
            if (/unknown method|not found|unsupported/i.test((error as Error).message)) {
              throw new Error('Update the node to browse worktree files without registering another project.')
            }
            throw error
          }
          return {
            connectionId: remote.connectionId,
            environmentId: known.environmentId,
            projectId: candidate.projectId,
            hostPath: remote.path,
            cwd,
          }
        }
      }
    }
    project = await host.openProject(remote.connectionId, remote.path)
  }

  return {
    connectionId: remote.connectionId,
    environmentId: known.environmentId,
    projectId: project.projectId,
    hostPath: remote.path,
  }
}

async function fetchRemoteGitStatusRaw(
  host: EnvironmentHost,
  ctx: RemoteProjectContext,
  statusCwd?: string,
  opts?: GitInfoOptions,
): Promise<{
  isRepo?: boolean
  branch?: string | null
  dirty?: boolean
  porcelain?: string
  insertions?: number
  deletions?: number
} | null> {
  statusCwd ??= ctx.cwd
  const gw = asRemoteGitGateway(host.getGateway(ctx.environmentId))
  if (!gw) return null
  const includeStats = opts?.stats !== false
  const cacheKey = `${ctx.connectionId}:${ctx.projectId}:${statusCwd ?? ''}:${includeStats ? 'full' : 'fast'}`
  return remoteGitStatusCoalescer.get(cacheKey, async () => {
    const rpcOpts = {
      ...(statusCwd ? { cwd: statusCwd } : {}),
      ...(includeStats ? {} : { stats: false }),
    }
    return (await gw.gitStatus(
      ctx.projectId,
      Object.keys(rpcOpts).length > 0 ? rpcOpts : undefined,
    )) as {
      isRepo?: boolean
      branch?: string | null
      dirty?: boolean
      porcelain?: string
      insertions?: number
      deletions?: number
    }
  })
}

async function fetchRemoteGitParsed(
  host: EnvironmentHost,
  ctx: RemoteProjectContext,
): Promise<ParsedGitStatus | null> {
  try {
    const status = await fetchRemoteGitStatusRaw(host, ctx)
    if (!status?.isRepo || typeof status.porcelain !== 'string') return null
    return parseGitStatusOutput(status.porcelain)
  } catch {
    return null
  }
}

/**
 * List one directory of a remote project for the file tree.
 * Returns `null` when `folderPath` is not a remote project key (caller uses local FS).
 */
export async function listRemoteFileTreeDir(
  host: EnvironmentHost,
  folderPath: string,
  dirRelPath: string,
): Promise<FileTreeEntry[] | null> {
  const ctx = await resolveRemoteProjectContext(host, folderPath)
  if (!ctx) return null

  const relativePath = dirRelPath.trim() === '' ? '.' : dirRelPath.replace(/\\/g, '/')
  const [entries, parsed] = await Promise.all([
    host.workspace().listDir({
      project: projectRef(ctx),
      relativePath,
    }),
    fetchRemoteGitParsed(host, ctx),
  ])
  return mapWorkspaceEntriesToFileTree(entries, parsed)
}

function projectRef(ctx: RemoteProjectContext) {
  return { environmentId: ctx.environmentId, projectId: ctx.projectId, ...(ctx.cwd ? { cwd: ctx.cwd } : {}) }
}

export async function renameRemoteFile(
  host: EnvironmentHost,
  folderPath: string,
  relPath: string,
  newName: string,
): Promise<FileOpResult | null> {
  const ctx = await resolveRemoteProjectContext(host, folderPath)
  if (!ctx) return null
  try {
    if (newName.includes('/') || newName.includes('\\')) {
      return { ok: false, error: 'Name cannot contain path separators' }
    }
    await host.workspace().rename({
      project: projectRef(ctx),
      relativePath: relPath,
      newName,
    })
    return { ok: true }
  } catch (err) {
    return { ok: false, error: (err as Error).message }
  }
}

export async function moveRemoteFile(
  host: EnvironmentHost,
  folderPath: string,
  srcRelPath: string,
  destDirRelPath: string,
): Promise<FileOpResult | null> {
  const ctx = await resolveRemoteProjectContext(host, folderPath)
  if (!ctx) return null
  try {
    await host.workspace().move({
      project: projectRef(ctx),
      fromPath: srcRelPath,
      destDirPath: destDirRelPath.trim() === '' ? '.' : destDirRelPath,
    })
    return { ok: true }
  } catch (err) {
    return { ok: false, error: (err as Error).message }
  }
}

export async function deleteRemoteFile(
  host: EnvironmentHost,
  folderPath: string,
  relPath: string,
): Promise<FileOpResult | null> {
  const ctx = await resolveRemoteProjectContext(host, folderPath)
  if (!ctx) return null
  try {
    await host.workspace().delete({
      project: projectRef(ctx),
      relativePath: relPath,
    })
    return { ok: true }
  } catch (err) {
    return { ok: false, error: (err as Error).message }
  }
}

/**
 * Create an empty file or directory under `parentRelPath` ('' = project root).
 * The node's writeFile overwrites silently, so existence is checked against the
 * parent listing first — the same guard the local handler gets from `wx`.
 */
export async function createRemoteEntry(
  host: EnvironmentHost,
  folderPath: string,
  parentRelPath: string,
  name: string,
  kind: FileEntryKind,
): Promise<FileOpResult | null> {
  const ctx = await resolveRemoteProjectContext(host, folderPath)
  if (!ctx) return null
  try {
    if (await remoteNameTaken(host, ctx, parentRelPath, name)) return targetExists(name)
    const relativePath = joinProjectRel(parentRelPath, name)
    if (kind === 'directory') {
      await host.workspace().mkdir({ project: projectRef(ctx), relativePath })
    } else {
      await host.workspace().writeFile({ project: projectRef(ctx), relativePath, content: '' })
    }
    return { ok: true }
  } catch (err) {
    return { ok: false, error: (err as Error).message }
  }
}

/** The node's writeFile overwrites silently, so a name is checked against its parent listing first. */
async function remoteNameTaken(host: EnvironmentHost, ctx: RemoteProjectContext, parentRelPath: string, name: string): Promise<boolean> {
  const siblings = await host.workspace().listDir({ project: projectRef(ctx), relativePath: parentRelPath || '.' })
  return siblings.some((e) => e.name === name)
}

/** The refusal the local file handlers give for a taken name. */
function targetExists(name: string): FileOpResult {
  return { ok: false, error: `Target already exists: ${name}` }
}

function joinProjectRel(destDir: string, name: string): string {
  const dir = destDir.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
  if (!dir || dir === '.') return name
  return `${dir}/${name}`
}

/**
 * Convert a drag path into a project-relative path when it belongs to this remote
 * project. Accepts either `remote:<conn>:<hostAbs>` keys or `folderPath/rel` joins.
 */
export function relativePathUnderRemoteProject(
  folderPath: string,
  dragPath: string,
): string | null {
  const project = parseRemoteProjectKey(folderPath)
  if (!project) return null

  const asRemote = parseRemoteProjectKey(dragPath)
  if (asRemote) {
    if (asRemote.connectionId !== project.connectionId) return null
    const root = normalizeHostPath(project.path)
    const full = normalizeHostPath(asRemote.path)
    if (full === root) return null
    if (!full.startsWith(`${root}/`)) return null
    return full.slice(root.length + 1)
  }

  const prefix = folderPath.endsWith('/') ? folderPath : `${folderPath}/`
  if (dragPath.startsWith(prefix)) {
    const rel = dragPath.slice(prefix.length).replace(/\\/g, '/')
    return rel || null
  }
  return null
}

async function copyLocalPathIntoRemote(
  host: EnvironmentHost,
  ctx: RemoteProjectContext,
  localAbs: string,
  destRel: string,
): Promise<void> {
  const st = statSync(localAbs)
  const ref = projectRef(ctx)
  if (st.isDirectory()) {
    await host.workspace().mkdir({ project: ref, relativePath: destRel })
    const entries = readdirSync(localAbs, { withFileTypes: true })
    for (const ent of entries) {
      if (SKIP_NAMES.has(ent.name)) continue
      await copyLocalPathIntoRemote(
        host,
        ctx,
        join(localAbs, ent.name),
        joinProjectRel(destRel, ent.name),
      )
    }
    return
  }
  if (!st.isFile()) return
  if (st.size > MAX_TRANSFER_BYTES) {
    throw new Error(
      `file too large for remote transfer (${basename(localAbs)}, max ${MAX_TRANSFER_BYTES} bytes)`,
    )
  }
  const content = readFileSync(localAbs)
  await host.workspace().writeFile({
    project: ref,
    relativePath: destRel,
    content,
  })
}

const BETWEEN_REMOTE_PROJECTS = 'moving files between remote projects is not supported'

/**
 * Check every local source of a drop before anything is written, so a taken
 * name or a missing source refuses the whole drop instead of half of it.
 */
async function checkLocalSources(
  host: EnvironmentHost,
  ctx: RemoteProjectContext,
  destDir: string,
  paths: string[],
): Promise<FileOpResult | null> {
  if (paths.length === 0) return null
  for (const p of paths) {
    if (parseRemoteProjectKey(p)) return { ok: false, error: BETWEEN_REMOTE_PROJECTS }
    if (!existsSync(p)) return { ok: false, error: `source not found: ${p}` }
  }
  const siblings = await host.workspace().listDir({ project: projectRef(ctx), relativePath: destDir || '.' })
  const taken = new Set(siblings.map((e) => e.name))
  const name = paths.map((p) => basename(p)).find((n) => taken.has(n))
  return name ? targetExists(name) : null
}

/**
 * Copy local filesystem paths into a remote project (FILE_COPY_IN).
 * Returns null when folderPath is not remote.
 */
export async function copyLocalPathsIntoRemote(
  host: EnvironmentHost,
  folderPath: string,
  destDirRelPath: string,
  absolutePaths: string[],
): Promise<FileOpResult | null> {
  const ctx = await resolveRemoteProjectContext(host, folderPath)
  if (!ctx) return null
  try {
    const destDir = destDirRelPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
    // Paths that already belong to this remote project should use move, not copy-in.
    if (absolutePaths.some((p) => relativePathUnderRemoteProject(folderPath, p) != null)) {
      return { ok: false, error: 'use move for paths already inside this remote project' }
    }
    const refused = await checkLocalSources(host, ctx, destDir, absolutePaths)
    if (refused) return refused
    for (const abs of absolutePaths) {
      await copyLocalPathIntoRemote(host, ctx, abs, joinProjectRel(destDir, basename(abs)))
    }
    return { ok: true }
  } catch (err) {
    return { ok: false, error: (err as Error).message }
  }
}

/**
 * Move into remote project:
 * - local host paths → copy then delete local
 * - same-project remote paths → workspace.move
 */
export async function movePathsIntoRemote(
  host: EnvironmentHost,
  folderPath: string,
  destDirRelPath: string,
  paths: string[],
): Promise<FileOpResult | null> {
  const ctx = await resolveRemoteProjectContext(host, folderPath)
  if (!ctx) return null
  try {
    const destDir = destDirRelPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '') || '.'
    const local = paths.filter((p) => relativePathUnderRemoteProject(folderPath, p) == null)
    const refused = await checkLocalSources(host, ctx, destDir === '.' ? '' : destDir, local)
    if (refused) return refused
    for (const p of paths) {
      const rel = relativePathUnderRemoteProject(folderPath, p)
      if (rel != null) {
        await host.workspace().move({
          project: projectRef(ctx),
          fromPath: rel,
          destDirPath: destDir,
        })
        continue
      }
      await copyLocalPathIntoRemote(host, ctx, p, joinProjectRel(destDir === '.' ? '' : destDir, basename(p)))
      rmSync(p, { recursive: true, force: true })
    }
    return { ok: true }
  } catch (err) {
    return { ok: false, error: (err as Error).message }
  }
}

/** The registered project a `remote:` path key falls under, as its folder key and relative path. */
async function remoteProjectOfPath(
  host: EnvironmentHost,
  key: string,
): Promise<{ folderPath: string; relativePath: string } | null> {
  const remote = parseRemoteProjectKey(key)
  if (!remote) return null
  const full = normalizeHostPath(remote.path)
  // Nested projects: the innermost root owns the path, as it does for the preview cache key.
  let owner: { folderPath: string; relativePath: string; rootLength: number } | null = null
  for (const project of await host.listProjects(remote.connectionId)) {
    const root = normalizeHostPath(project.path)
    if (full.startsWith(`${root}/`) && root.length > (owner?.rootLength ?? -1)) {
      owner = { folderPath: `remote:${remote.connectionId}:${project.path}`, relativePath: full.slice(root.length + 1), rootLength: root.length }
    }
  }
  return owner && { folderPath: owner.folderPath, relativePath: owner.relativePath }
}

export interface RemotePathHandle {
  name: string
  isDirectory: boolean
  /**
   * Visit the entry and everything under it, parents first; `sub` is relative
   * to the entry ('' for the entry itself). Files arrive as a local copy from
   * the preview cache, so a file already opened is not sent again.
   */
  walk(visit: {
    directory?: (sub: string) => Promise<void> | void
    file: (sub: string, localPath: string) => Promise<void> | void
  }): Promise<void>
}

/** The node file or directory at a `remote:` path key. */
export async function openRemotePath(host: EnvironmentHost, key: string): Promise<RemotePathHandle> {
  const owner = await remoteProjectOfPath(host, key)
  const ctx = owner && await resolveRemoteProjectContext(host, owner.folderPath)
  if (!owner || !ctx) throw new Error(`not in a remote project: ${key}`)
  const { folderPath, relativePath } = owner
  const project = projectRef(ctx)
  const slash = relativePath.lastIndexOf('/')
  const name = relativePath.slice(slash + 1)
  const siblings = await host.workspace().listDir({ project, relativePath: slash > 0 ? relativePath.slice(0, slash) : '.' })
  const self = siblings.find((e) => e.name === name)
  if (!self) throw new Error(`path not found on remote: ${relativePath}`)
  const isDirectory = self.type === 'directory'
  return {
    name,
    isDirectory,
    walk: async (visit) => {
      const source = await remoteProjectFileSource(host, ctx)
      const step = async (rel: string, sub: string, dir: boolean): Promise<void> => {
        if (dir) {
          await visit.directory?.(sub)
          for (const child of await host.workspace().listDir({ project, relativePath: rel })) {
            if (SKIP_NAMES.has(child.name)) continue
            await step(joinProjectRel(rel, child.name), sub ? `${sub}/${child.name}` : child.name, child.type === 'directory')
          }
          return
        }
        const local = await materializeRemoteProjectFile(ctx.connectionId, folderPath, rel, source)
        if (!local) throw new Error(`path not found on remote: ${rel}`)
        await visit.file(sub, local.path)
      }
      await step(relativePath, '', isDirectory)
    },
  }
}

/** Copy the node file or directory at a `remote:` path key to `localAbs`. */
export async function exportRemotePath(host: EnvironmentHost, key: string, localAbs: string): Promise<void> {
  await exportEntry(await openRemotePath(host, key), localAbs)
}

function exportEntry(entry: RemotePathHandle, localAbs: string): Promise<void> {
  return entry.walk({
    directory: (sub) => { mkdirSync(join(localAbs, sub), { recursive: true }) },
    file: (sub, localPath) => {
      const target = join(localAbs, sub)
      mkdirSync(dirname(target), { recursive: true })
      copyFileSync(localPath, target)
    },
  })
}

/**
 * A local path for a remote row dropped on a target that needs a real file: a
 * file is its preview-cache copy, a folder is exported beside the cache. Both
 * are removed when the app exits.
 */
export async function localCopyOfRemotePath(host: EnvironmentHost, key: string): Promise<string> {
  const entry = await openRemotePath(host, key)
  if (entry.isDirectory) {
    const target = join(remoteProjectCacheRoot(), 'drops', randomUUID(), entry.name)
    await exportEntry(entry, target)
    return target
  }
  let copy = ''
  await entry.walk({ file: (_sub, localPath) => { copy = localPath } })
  return copy
}

type MediaLanguage = 'image' | 'pdf' | 'video' | 'audio' | 'model' | 'office'

/** The preview language of a media file by extension, or null for anything else. */
function mediaLanguage(filePath: string): MediaLanguage | null {
  const ext = extname(filePath).toLowerCase()
  if (REMOTE_IMAGE_EXTS.has(ext)) return 'image'
  if (REMOTE_PDF_EXTS.has(ext)) return 'pdf'
  if (REMOTE_VIDEO_EXTS.has(ext)) return 'video'
  if (REMOTE_AUDIO_EXTS.has(ext)) return 'audio'
  if (REMOTE_MODEL_EXTS.has(ext)) return 'model'
  if (officePreviewKind(filePath)) return 'office'
  return null
}

const MEDIA_FALLBACK_MIME: Record<MediaLanguage, string> = {
  image: 'application/octet-stream',
  pdf: 'application/pdf',
  video: 'video/mp4',
  audio: 'audio/mpeg',
  model: 'application/octet-stream',
  office: 'application/octet-stream',
}

/**
 * A zone Office file over the viewer cap. Checked before `resolveSessionFile`
 * so the mirror does not download a deck the viewer would then refuse.
 */
async function officeZoneTooLarge(host: EnvironmentHost, folderPath: string, filePath: string): Promise<boolean> {
  if (!officePreviewKind(filePath)) return false
  const remote = parseRemoteProjectKey(folderPath)
  if (!remote || !host.getSyncZone || !host.artifactStat) return false
  const zone = host.getSyncZone(remote.connectionId)
  const parsed = zone ? parseNodeZonePath(zone, filePath) : null
  if (!parsed) return false
  try {
    const st = await host.artifactStat(remote.connectionId, parsed.sessionId, parsed.relativePath)
    return st.exists && st.size > OFFICE_PREVIEW_MAX_BYTES
  } catch {
    return false
  }
}

/** `GitFileContent` for bytes already in hand — the shape the panel and the previewer read. */
export function fileContentFromBuffer(filePath: string, buf: Buffer): GitFileContent {
  const ext = extname(filePath).toLowerCase()
  if (buf.length > MAX_TRANSFER_BYTES) {
    return { path: filePath, content: '', language: 'too-large' }
  }
  const media = mediaLanguage(filePath)
  if (media) {
    const mime = REMOTE_MIME[ext] ?? MEDIA_FALLBACK_MIME[media]
    return { path: filePath, content: `data:${mime};base64,${buf.toString('base64')}`, language: media }
  }
  // Sniff binary vs text (nul byte in first 8 KiB).
  const sniff = buf.subarray(0, Math.min(8192, buf.length))
  if (sniff.includes(0)) {
    return { path: filePath, content: '', language: 'binary' }
  }
  const text = buf.toString('utf8')
  if (ext === '.svg') return { path: filePath, content: text, language: 'svg' }
  return { path: filePath, content: text, language: REMOTE_EXT_LANG[ext] ?? 'text' }
}

/**
 * Read a file for FilePreview / source control under a remote root.
 * A project file is read from a local cache copy that one conditional round
 * trip revalidates. Media returns that copy's `local-file://` URL, so it
 * streams, and galleries can preview, download and edit a real file;
 * session-zone media streams from its desktop mirror.
 *
 * The path goes through `resolveSessionFile` first (session-sync-zone.md §4.2):
 * a node-zone artifact is served from the desktop mirror, a desktop-zone path
 * from disk, and only a genuine project path crosses to `workspace.readFile`.
 */
export async function readRemoteProjectFile(
  host: EnvironmentHost,
  folderPath: string,
  filePath: string,
): Promise<GitFileContent | null> {
  if (await officeZoneTooLarge(host, folderPath, filePath)) {
    return { path: filePath, content: '', language: 'too-large' }
  }
  const resolution = await resolveSessionFile(folderPath, filePath, resolverDepsFor(host))
  if (resolution.kind === 'missing') {
    return { path: filePath, content: '', language: 'text', error: 'missing' }
  }
  if (resolution.kind === 'local') {
    // Media is handed over as the mirror's URL, not its bytes. The local-file
    // protocol already serves the zone with range requests; a data URI would
    // carry a whole recording through IPC and into the DOM, which is why it
    // had a cap that a screen recording clears without trying.
    const media = mediaLanguage(filePath)
    if (media) {
      if (!existsSync(resolution.path)) return { path: filePath, content: '', language: 'text', error: 'missing' }
      // Video streams at any size. An Office package is parsed in the renderer,
      // so a mirror past the viewer cap is refused before that fetch.
      if (media === 'office' && statSync(resolution.path).size > OFFICE_PREVIEW_MAX_BYTES) {
        return { path: filePath, content: '', language: 'too-large' }
      }
      return { path: filePath, content: toLocalFileUrl(resolution.path), language: media }
    }
    try {
      // Size first. Reading a 4 GB recording into the main process only to
      // report `too-large` from its length blocks every window and can take
      // the process with it.
      if (statSync(resolution.path).size > MAX_TRANSFER_BYTES) {
        return { path: filePath, content: '', language: 'too-large' }
      }
      const result = fileContentFromBuffer(filePath, readFileSync(resolution.path))
      if (result.language !== 'binary' && result.language !== 'too-large' && await isFileReadOnly(resolution.path)) {
        return { ...result, readOnly: true }
      }
      return result
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      return { path: filePath, content: '', language: 'text', error: code === 'ENOENT' ? 'missing' : (err as Error).message || 'io' }
    }
  }
  if (resolution.kind === 'held') {
    return { path: filePath, content: '', language: 'text', error: `held on ${resolution.provider}` }
  }
  const ctx = await resolveRemoteProjectContext(host, folderPath)
  if (!ctx) return null
  const media = mediaLanguage(filePath)
  const started = performance.now()
  try {
    const local = await materializeRemoteProjectFile(
      ctx.connectionId,
      folderPath,
      resolution.relativePath,
      await remoteProjectFileSource(host, ctx),
      media === 'office' ? OFFICE_PREVIEW_MAX_BYTES : media ? MAX_MEDIA_TRANSFER_BYTES : MAX_TRANSFER_BYTES,
    )
    logProjectRead({ ext: extname(filePath).toLowerCase(), origin: local?.origin ?? 'missing', bytes: local?.size ?? 0, ms: Math.round(performance.now() - started) })
    if (!local) return { path: filePath, content: '', language: 'text', error: 'missing' }
    if (media) {
      // Grant the completed copy, never its containing directory or partials.
      mediaFileGrants().add(local.path)
      return { path: filePath, content: toLocalFileUrl(local.path), language: media }
    }
    const result = fileContentFromBuffer(filePath, readFileSync(local.path))
    if (local.readOnly && result.language !== 'binary' && result.language !== 'too-large') {
      return { ...result, readOnly: true }
    }
    return result
  } catch (err) {
    const code = (err as { code?: string }).code
    if (code === 'too_large') return { path: filePath, content: '', language: 'too-large' }
    // An unreadable remote file used to fall through as empty text, which the
    // preview renders as a blank editor — indistinguishable from an empty file.
    console.warn(`[remote-file] read failed: ${folderPath} :: ${filePath}`, err)
    return {
      path: filePath,
      content: '',
      language: 'text',
      error: code === 'not_found' ? 'missing' : (err as Error).message || 'remote read failed',
    }
  }
}

/**
 * One line per project file read in the main log: where the bytes came from
 * (`cache`, `twin`, `node`), how many, and how long the read took. No path.
 */
function logProjectRead(entry: { ext: string; origin: string; bytes: number; ms: number }): void {
  void import('../logger').then(({ default: log }) => log.info('[remote-file.diagnostic]', JSON.stringify(entry))).catch(() => {})
}

/** What `materializeRemoteProjectFile` needs of one node project: its reads, its listing, and local clones of its repository. */
export async function remoteProjectFileSource(host: EnvironmentHost, ctx: RemoteProjectContext): Promise<RemoteProjectFileSource> {
  const project = projectRef(ctx)
  return {
    read: async (relativePath, opts) => {
      const raw = await host.workspace().readFile({ project, relativePath, ...opts })
      return { ...raw, content: bufferFromWorkspaceContent(raw.content) }
    },
    stat: async (relativePath) => {
      const slash = relativePath.lastIndexOf('/')
      const entries = await host.workspace().listDir({ project, relativePath: slash > 0 ? relativePath.slice(0, slash) : '.' })
      const entry = entries.find((file) => file.name === relativePath.slice(slash + 1))
      return entry && entry.type !== 'directory' ? { size: entry.size ?? NaN, mtimeMs: entry.mtimeMs ?? NaN } : null
    },
    twins: await localTwinsOf(host, ctx),
  }
}

/** Local clones of the node project's repository, matched by origin. */
async function localTwinsOf(host: EnvironmentHost, ctx: RemoteProjectContext): Promise<LocalBlobSource | null> {
  try {
    const [remote, local] = await Promise.all([host.listProjects(ctx.connectionId), host.listProjects('local')])
    const identity = remote.find((project) => project.projectId === ctx.projectId)?.repoIdentity
    return await localRepoTwins(identity, local.map((project) => project.path))
  } catch {
    return null
  }
}

export async function saveRemoteProjectFile(
  host: EnvironmentHost,
  folderPath: string,
  filePath: string,
  content: string,
): Promise<FileOpResult | null> {
  const ctx = await resolveRemoteProjectContext(host, folderPath)
  if (!ctx) return null
  try {
    const rel = toRemoteRelativePath(ctx.hostPath, filePath)
    const bytes = Buffer.byteLength(content, 'utf8')
    if (bytes > MAX_TRANSFER_BYTES) {
      return { ok: false, error: `file too large to save (max ${MAX_TRANSFER_BYTES} bytes)` }
    }
    await host.workspace().writeFile({
      project: projectRef(ctx),
      relativePath: rel,
      content,
    })
    return { ok: true }
  } catch (err) {
    return { ok: false, error: (err as Error).message }
  }
}

/**
 * Status-bar GitInfo for a remote project key (branch + dirty file count).
 * Insertions/deletions are not computed remotely (no shortstat RPC yet) — 0 when dirty.
 */
type RemoteGitGateway = {
  resolveWorkspaceCwd?: (projectId: string, cwd: string) => Promise<{ cwd: string }>
  gitStatus: (projectId: string, opts?: { cwd?: string; stats?: boolean }) => Promise<unknown>
  gitHeadWatchStart?: (projectId: string, opts?: { cwd?: string }) => Promise<{ watchId: string } | null>
  gitHeadWatchWait?: (watchId: string, waitMs?: number) => Promise<{ changed: boolean; closed?: boolean }>
  gitHeadWatchStop?: (watchId: string) => Promise<void>
  gitBranches?: (projectId: string, opts?: { cwd?: string }) => Promise<unknown>
  gitInit?: (projectId: string) => Promise<unknown>
  gitWorktrees?: (projectId: string) => Promise<unknown>
  gitMentionRefs?: (
    projectId: string,
    kind: GitMentionRefKind,
    query: string,
    opts?: { cwd?: string },
  ) => Promise<unknown>
  gitMentionCapabilities?: (projectId: string, opts?: { cwd?: string }) => Promise<unknown>
  gitRefStates?: (
    projectId: string,
    repoIdentity: string | null | undefined,
    refs: ReadonlyArray<{ kind: 'issue' | 'pr'; number: string }>,
    opts?: { cwd?: string },
  ) => Promise<unknown>
}

function asRemoteGitGateway(gw: unknown): RemoteGitGateway | null {
  if (gw instanceof RemoteEnvironmentGateway) return gw
  if (
    gw &&
    typeof gw === 'object' &&
    typeof (gw as RemoteGitGateway).gitStatus === 'function'
  ) {
    return gw as RemoteGitGateway
  }
  return null
}

function mapStatusToGitInfo(status: {
  isRepo?: boolean
  branch?: string | null
  dirty?: boolean
  porcelain?: string
  insertions?: number
  deletions?: number
} | null): GitInfo | null {
  if (!status?.isRepo) return null
  const branch =
    (typeof status.branch === 'string' && status.branch.trim()) || 'HEAD'
  const porcelain = typeof status.porcelain === 'string' ? status.porcelain : ''
  const files = porcelain
    ? porcelain.split('\n').filter((line) => line.trim().length > 0).length
    : status.dirty
      ? 1
      : 0
  const insertions =
    typeof status.insertions === 'number' && Number.isFinite(status.insertions)
      ? Math.max(0, status.insertions)
      : 0
  const deletions =
    typeof status.deletions === 'number' && Number.isFinite(status.deletions)
      ? Math.max(0, status.deletions)
      : 0
  return {
    branch,
    ...(files > 0 ? { dirty: { files, insertions, deletions } } : {}),
  }
}

type RemoteGitStatusPayload = {
  isRepo?: boolean
  branch?: string | null
  dirty?: boolean
  porcelain?: string
  insertions?: number
  deletions?: number
}

async function fetchRemoteGitStatusForFolder(
  host: EnvironmentHost,
  folderPath: string,
  opts?: GitInfoOptions,
): Promise<RemoteGitStatusPayload | null> {
  const remote = parseRemoteProjectKey(folderPath)
  if (!remote) return null
  const ctx = await resolveRemoteProjectContext(host, folderPath, { registerIfMissing: false })
  if (ctx) {
    return fetchRemoteGitStatusRaw(host, ctx, undefined, opts)
  }
  const known = host.connections.listKnown().find((k) => k.connectionId === remote.connectionId)
  if (!known) return null
  const gw = asRemoteGitGateway(host.getGateway(known.environmentId))
  if (!gw) return null
  const projects = await host.listProjects(remote.connectionId)
  const rpcOpts = opts?.stats === false ? { cwd: remote.path, stats: false } : { cwd: remote.path }
  for (const p of projects) {
    try {
      const status = (await gw.gitStatus(p.projectId, rpcOpts)) as RemoteGitStatusPayload
      if (status?.isRepo) return status
    } catch {
      // this project could not answer; try the next one
    }
  }
  return null
}

export async function getRemoteGitInfo(
  host: EnvironmentHost,
  folderPath: string,
  opts?: GitInfoOptions,
): Promise<GitInfoResult> {
  if (!parseRemoteProjectKey(folderPath)) return null
  try {
    return mapStatusToGitInfo(await fetchRemoteGitStatusForFolder(host, folderPath, opts))
  } catch (err) {
    // The node answers `isRepo: false` for a plain folder and throws when git
    // itself fails (see cli git-service `statusForCwd`) — keep that distinction
    // so the status bar does not offer "Init Git" for a repo git cannot read.
    return { branch: null, error: (err as Error)?.message || 'git status failed' }
  }
}

export async function getRemoteGitStatusFiles(
  host: EnvironmentHost,
  folderPath: string,
): Promise<ParsedGitStatusFile[] | null> {
  if (!parseRemoteProjectKey(folderPath)) return null
  try {
    const status = await fetchRemoteGitStatusForFolder(host, folderPath)
    if (!status?.isRepo || typeof status.porcelain !== 'string' || !status.porcelain) {
      return []
    }
    return parseGitStatusFiles(status.porcelain)
  } catch {
    return []
  }
}

export async function getRemoteGitIsRepo(
  host: EnvironmentHost,
  folderPath: string,
): Promise<boolean | null> {
  const info = await getRemoteGitInfo(host, folderPath)
  if (info) return true
  if (!parseRemoteProjectKey(folderPath)) return null
  return false
}

function gitError(err: unknown): string {
  return err instanceof Error && err.message ? err.message : 'git branch failed'
}

async function branchesAt(
  gw: RemoteGitGateway,
  projectId: string,
  cwd: string,
): Promise<LocalBranchList | null> {
  if (!gw.gitBranches) return null
  const result = await gw.gitBranches(projectId, { cwd })
  return localBranchList(result)
}

/**
 * Local branches for a remote checkout. `cwd` is the host path, including a
 * worktree that is not its own project. A failed read returns `error` instead
 * of an empty list.
 */
export async function getRemoteGitBranches(
  host: EnvironmentHost,
  folderPath: string,
): Promise<LocalBranchList | null> {
  const remote = parseRemoteProjectKey(folderPath)
  if (!remote) return null
  try {
    const ctx = await resolveRemoteProjectContext(host, folderPath, { registerIfMissing: false })
    const known = ctx
      ? null
      : host.connections.listKnown().find((item) => item.connectionId === remote.connectionId)
    const environmentId = ctx?.environmentId ?? known?.environmentId
    if (!environmentId) return null
    const gw = asRemoteGitGateway(host.getGateway(environmentId))
    if (!gw) return { local: [], error: 'environment is not connected' }
    if (!gw.gitBranches) return { local: [], error: 'branches are not available' }

    const read = async (projectId: string): Promise<LocalBranchList> => {
      const lists = await branchesAt(gw, projectId, remote.path)
      if (!lists) return { local: [], error: 'branches are not available' }
      branchOwnerByPath.set(folderPath, projectId)
      return lists
    }

    if (ctx) return await read(ctx.projectId)

    const cached = branchOwnerByPath.get(folderPath)
    if (cached) {
      try {
        return await read(cached)
      } catch {
        branchOwnerByPath.delete(folderPath)
      }
    }

    const projects = await host.listProjects(remote.connectionId)
    type Probe = { projectId: string; lists: LocalBranchList } | { projectId: string; error: string }
    const probed = await Promise.all(projects.map(async (project): Promise<Probe> => {
      try {
        const lists = await branchesAt(gw, project.projectId, remote.path)
        return {
          projectId: project.projectId,
          lists: lists ?? { local: [], error: 'branches are not available' },
        }
      } catch (err) {
        return { projectId: project.projectId, error: gitError(err) }
      }
    }))
    const hit = probed.find((item): item is Extract<Probe, { lists: LocalBranchList }> => 'lists' in item)
    if (hit) {
      branchOwnerByPath.set(folderPath, hit.projectId)
      return hit.lists
    }
    const failed = probed.find((item): item is Extract<Probe, { error: string }> => 'error' in item)
    return failed ? { local: [], error: failed.error } : null
  } catch (err) {
    return { local: [], error: gitError(err) }
  }
}

export async function remoteGitInit(
  host: EnvironmentHost,
  folderPath: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const ctx = await resolveRemoteProjectContext(host, folderPath)
    if (!ctx) return { ok: false, error: 'not a remote project' }
    const gw = asRemoteGitGateway(host.getGateway(ctx.environmentId))
    if (!gw?.gitInit) return { ok: false, error: 'git init is not available' }
    await gw.gitInit(ctx.projectId)
    return { ok: true }
  } catch (err) {
    return { ok: false, error: (err as Error).message || 'git init failed' }
  }
}

function asGitMentionRefsResult(value: unknown): GitMentionRefsResult {
  const v = value as GitMentionRefsResult | null | undefined
  if (v && typeof v === 'object' && 'ok' in v) return v
  return { ok: false, reason: 'error', error: 'malformed git.mentionRefs reply' }
}

/**
 * `@git` popup rows from a remote node. A worktree host path under a
 * registered project is answered with `cwd`, never by registering the path.
 * A node too old to know `git.mentionRefs` reports `unsupported`.
 */
export async function getRemoteGitMentionRefs(
  host: EnvironmentHost,
  folderPath: string,
  kind: GitMentionRefKind,
  query: string,
): Promise<GitMentionRefsResult> {
  const remote = parseRemoteProjectKey(folderPath)
  if (!remote) return { ok: false, reason: 'error', error: 'not a remote project key' }
  try {
    const known = host.connections.listKnown().find((k) => k.connectionId === remote.connectionId)
    if (!known) return { ok: false, reason: 'error', error: `unknown remote connection ${remote.connectionId}` }
    const gw = asRemoteGitGateway(host.getGateway(known.environmentId))
    if (!gw?.gitMentionRefs) return { ok: false, reason: 'unsupported' }

    const ctx = await resolveRemoteProjectContext(host, folderPath, { registerIfMissing: false })
    if (ctx) return asGitMentionRefsResult(await gw.gitMentionRefs(ctx.projectId, kind, query))

    const projects = await host.listProjects(remote.connectionId)
    for (const p of projects) {
      try {
        return asGitMentionRefsResult(await gw.gitMentionRefs(p.projectId, kind, query, { cwd: remote.path }))
      } catch {
        /* not a worktree of this project */
      }
    }
    return { ok: false, reason: 'not-repo' }
  } catch (err) {
    const message = (err as Error)?.message || 'git.mentionRefs failed'
    // The node rejects unknown methods; treat that as an old node, not a repo error.
    if (/unknown method|not found|unsupported/i.test(message)) return { ok: false, reason: 'unsupported' }
    return { ok: false, reason: 'error', error: message }
  }
}

export async function getRemoteGitHubRefStates(
  host: EnvironmentHost,
  folderPath: string,
  repoIdentity: string | null | undefined,
  refs: ReadonlyArray<{ kind: 'issue' | 'pr'; number: string }>,
): Promise<Record<string, 'open' | 'closed' | 'merged' | 'draft'> | null> {
  const remote = parseRemoteProjectKey(folderPath)
  if (!remote) return null
  const known = host.connections.listKnown().find((k) => k.connectionId === remote.connectionId)
  if (!known) return null
  const gw = asRemoteGitGateway(host.getGateway(known.environmentId))
  if (!gw?.gitRefStates) return null

  const asStateMap = (raw: unknown): Record<string, 'open' | 'closed' | 'merged' | 'draft'> => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
    const out: Record<string, 'open' | 'closed' | 'merged' | 'draft'> = {}
    for (const [k, v] of Object.entries(raw)) {
      if (v === 'open' || v === 'closed' || v === 'merged' || v === 'draft') out[k] = v
    }
    return out
  }

  try {
    const ctx = await resolveRemoteProjectContext(host, folderPath, { registerIfMissing: false })
    if (ctx) return asStateMap(await gw.gitRefStates(ctx.projectId, repoIdentity, refs))

    const projects = await host.listProjects(remote.connectionId)
    for (const p of projects) {
      try {
        return asStateMap(await gw.gitRefStates(p.projectId, repoIdentity, refs, { cwd: remote.path }))
      } catch {
        /* not a worktree of this project */
      }
    }
    return {}
  } catch (err) {
    const message = (err as Error)?.message || ''
    if (/unknown method|not found|unsupported/i.test(message)) return null
    throw err
  }
}

/**
 * Status-bar workdir / worktree chip for remote projects.
 * Maps node `git.worktrees` + `git.status` into the same WorktreeInfo shape
 * local `getWorktreeInfo` returns so WorkDirIndicator can show Monitor/"Local"
 * (or a worktree label when the project path is a linked worktree).
 */
export function getRemoteWorktreeInfo(
  host: EnvironmentHost,
  folderPath: string,
): Promise<WorktreeInfo | null> {
  return remoteGitReads.worktree(folderPath, () => loadRemoteWorktreeInfo(host, folderPath))
}

async function loadRemoteWorktreeInfo(
  host: EnvironmentHost,
  folderPath: string,
): Promise<WorktreeInfo | null> {
  // Only for already-registered projects — never openProject here.
  const ctx = await resolveRemoteProjectContext(host, folderPath, { registerIfMissing: false })
  if (!ctx) return null
  try {
    const gw = asRemoteGitGateway(host.getGateway(ctx.environmentId))
    if (!gw) return null
    // Parallel: status (coalesced with status-bar) + worktree list.
    const [status, rawWts] = await Promise.all([
      fetchRemoteGitStatusRaw(host, ctx, undefined, { stats: false }),
      typeof gw.gitWorktrees === 'function'
        ? gw.gitWorktrees(ctx.projectId).catch(() => [])
        : Promise.resolve([]),
    ])
    if (!status?.isRepo) return null

    const hostPath = normalizeHostPath(ctx.hostPath)
    const remoteWts = Array.isArray(rawWts)
      ? (rawWts as Array<{ path?: string; branch?: string | null; bare?: boolean }>)
      : []

    const entries: WorktreeEntry[] = []
    for (let i = 0; i < remoteWts.length; i++) {
      const wt = remoteWts[i]!
      if (!wt.path) continue
      const path = normalizeHostPath(wt.path)
      entries.push({
        path: wt.path,
        branch: typeof wt.branch === 'string' ? wt.branch : '',
        head: '',
        isMain: i === 0,
        isCurrent: hostPathsEqual(path, hostPath),
      })
    }

    if (entries.length === 0) {
      entries.push({
        path: ctx.hostPath,
        branch: typeof status.branch === 'string' ? status.branch : '',
        head: '',
        isMain: true,
        isCurrent: true,
      })
    } else if (!entries.some((e) => e.isCurrent)) {
      // Project path not listed as a worktree row — treat as main checkout.
      entries[0] = { ...entries[0]!, isCurrent: true }
    }

    const mainEntry = entries.find((e) => e.isMain) ?? entries[0]!
    const current = entries.find((e) => e.isCurrent) ?? mainEntry
    const isWorktree = !hostPathsEqual(normalizeHostPath(mainEntry.path), hostPath)
    return {
      isWorktree,
      currentBranch:
        current.branch ||
        (typeof status.branch === 'string' ? status.branch : '') ||
        '',
      entries,
    }
  } catch {
    return null
  }
}

export async function getRemoteGitDiffFile(
  host: EnvironmentHost,
  folderPath: string,
  filePath: string,
  staged: boolean,
): Promise<GitFileDiff | null> {
  const ctx = await resolveRemoteProjectContext(host, folderPath)
  if (!ctx) return null
  try {
    const gw = host.getGateway(ctx.environmentId)
    if (!(gw instanceof RemoteEnvironmentGateway)) {
      return { path: filePath, diff: '' }
    }
    const result = (await gw.gitDiff(ctx.projectId, {
      ...(ctx.cwd ? { cwd: ctx.cwd } : {}),
      staged,
      path: toRemoteRelativePath(ctx.hostPath, filePath),
    })) as { diff?: string }
    return { path: filePath, diff: result.diff ?? '' }
  } catch {
    return { path: filePath, diff: '' }
  }
}

/**
 * What the `@git` / `@gh` portals may offer on a remote node. A node that
 * predates `git.mentionCapabilities` is asked for a branch page instead, so
 * `@git` still works there; `gh` on such a node is unknown and stays off.
 */
export function getRemoteGitMentionCapabilities(
  host: EnvironmentHost,
  folderPath: string,
): Promise<GitMentionCapabilities> {
  return remoteGitReads.mention(folderPath, () => loadRemoteGitMentionCapabilities(host, folderPath))
}

async function loadRemoteGitMentionCapabilities(
  host: EnvironmentHost,
  folderPath: string,
): Promise<GitMentionCapabilities> {
  const remote = parseRemoteProjectKey(folderPath)
  if (!remote) return GIT_MENTION_CAPABILITIES_UNKNOWN
  try {
    const known = host.connections.listKnown().find((k) => k.connectionId === remote.connectionId)
    if (!known) return GIT_MENTION_CAPABILITIES_UNKNOWN
    const gw = asRemoteGitGateway(host.getGateway(known.environmentId))
    if (!gw?.gitMentionCapabilities) return await legacyCapabilities(host, folderPath)

    const ctx = await resolveRemoteProjectContext(host, folderPath, { registerIfMissing: false })
    if (ctx) {
      const parsed = parseGitMentionCapabilities(await gw.gitMentionCapabilities(ctx.projectId))
      return parsed ?? (await legacyCapabilities(host, folderPath))
    }
    const projects = await host.listProjects(remote.connectionId)
    for (const p of projects) {
      try {
        const parsed = parseGitMentionCapabilities(await gw.gitMentionCapabilities(p.projectId, { cwd: remote.path }))
        if (parsed) return parsed
      } catch {
        /* not a worktree of this project */
      }
    }
    return { repo: 'not-repo', github: false }
  } catch (err) {
    const message = (err as Error)?.message || ''
    if (/unknown method|not found|unsupported/i.test(message)) return legacyCapabilities(host, folderPath)
    return GIT_MENTION_CAPABILITIES_UNKNOWN
  }
}

async function legacyCapabilities(host: EnvironmentHost, folderPath: string): Promise<GitMentionCapabilities> {
  const probe = await getRemoteGitMentionRefs(host, folderPath, 'branch', '')
  const repo = probe.ok || probe.reason === 'error' ? 'ready' : probe.reason === 'gh-unavailable' ? 'ready' : probe.reason
  return { repo, github: false }
}

export function startRemoteGitHeadWatch(
  host: EnvironmentHost,
  folderPath: string,
  onChange: () => void,
): () => void {
  let stopped = false
  let watchId: string | null = null
  let activeGw: RemoteGitGateway | null = null

  void (async () => {
    try {
      const ctx = await resolveRemoteProjectContext(host, folderPath, { registerIfMissing: false })
      if (stopped || !ctx) return
      const gw = asRemoteGitGateway(host.getGateway(ctx.environmentId))
      if (!gw?.gitHeadWatchStart || !gw.gitHeadWatchWait) return
      activeGw = gw
      const started = await gw.gitHeadWatchStart(ctx.projectId, ctx.cwd ? { cwd: ctx.cwd } : undefined)
      if (stopped || !started?.watchId) {
        if (started?.watchId) void gw.gitHeadWatchStop?.(started.watchId)
        return
      }
      watchId = started.watchId
      while (!stopped) {
        const res = await gw.gitHeadWatchWait(watchId, 10_000)
        if (stopped || res.closed) break
        if (res.changed) {
          invalidateRemoteGitReads(folderPath)
          onChange()
        }
      }
    } catch {
      // Older nodes without git.headWatch* or disconnected links fall back to turn-boundary refresh.
    }
  })()

  return () => {
    stopped = true
    if (watchId && activeGw?.gitHeadWatchStop) {
      const id = watchId
      watchId = null
      void activeGw.gitHeadWatchStop(id)
    }
  }
}
