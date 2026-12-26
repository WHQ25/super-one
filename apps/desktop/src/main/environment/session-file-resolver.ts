/**
 * `resolveSessionFile(root, path)` — the one place every desktop reader of a
 * session file goes through (`docs/architecture/session-sync-zone.md` §4.2).
 *
 *   remote root + path under the node zone   → desktop mirror (fetched / refreshed via artifact.*)
 *   remote root + path under the desktop zone → that path (a desktop-produced file)
 *   remote root + any other absolute path     → a local cache copy (fs.readTempFile)
 *   remote root + anything else               → a node project file (workspace.readFile)
 *   local root                                → the path itself
 *
 * A node project file is not a zone artifact and never lands in the zone; a
 * reader gets a transient copy under the OS temp directory instead
 * (`materializeRemoteProjectFile`), revalidated against the node on every read.
 */
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, renameSync, rmSync, statSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join } from 'node:path'
import type { ArtifactGetRequest, ArtifactGetResult, ArtifactStatResult } from '@superone/shared/environment'
import { parseRemoteProjectKey } from '@superone/shared/remote-resource-key'
import { pathIsLocalToMember, producerOfPath } from '@superone/runtime/mesh/produced-path'
import type { EnvironmentHost } from './environment-host'
import { meshActiveDomain } from '../node-host/mesh-domain-ref'
import { isUnderSyncZone, zoneRelativePath } from '../media/media-output-paths'
import { mirrorNodeArtifact } from './session-file-mirror'
import { parseNodeZonePath, type NodeSyncZone } from './sync-zone-paths'
import type { LocalBlobSource } from './local-repo-twins'
import { writeRemoteFileChunked, type RemoteFileChunkSource, type RemoteTempFileResolution } from './remote-temp-files'

export type SessionFileResolution =
  | { kind: 'local'; path: string }
  | { kind: 'remote-project'; connectionId: string; folderPath: string; relativePath: string }
  | { kind: 'missing' }
  | { kind: 'held'; provider: string }

export interface SessionFileResolverDeps {
  resolveRemoteTempFile?: (connectionId: string, path: string) => Promise<RemoteTempFileResolution>
  getSyncZone: (connectionId: string) => NodeSyncZone | null
  artifactStat: (connectionId: string, sessionId: string, relativePath: string) => Promise<ArtifactStatResult>
  artifactGet: (connectionId: string, input: ArtifactGetRequest) => Promise<ArtifactGetResult>
  /**
   * This desktop's mesh fingerprint. With `producedBy`, a zone path is local
   * only when that member produced it for the session.
   */
  memberFingerprint?: string
  producedBy?: (sessionId: string, path: string) => string | null
}

/** The resolver's view of an EnvironmentHost (structural, so test fakes need only what they use). */
export type SessionFileHost = Pick<EnvironmentHost, 'getSyncZone' | 'artifactStat' | 'artifactGet' | 'resolveRemoteTempFile'>

export function resolverDepsFor(host: Partial<SessionFileHost>): SessionFileResolverDeps {
  return {
    resolveRemoteTempFile: host.resolveRemoteTempFile?.bind(host),
    getSyncZone: (connectionId) => host.getSyncZone?.(connectionId) ?? null,
    artifactStat: (connectionId, sessionId, relativePath) => {
      if (!host.artifactStat) throw new Error('artifact.stat unavailable')
      return host.artifactStat(connectionId, sessionId, relativePath)
    },
    artifactGet: (connectionId, input) => {
      if (!host.artifactGet) throw new Error('artifact.get unavailable')
      return host.artifactGet(connectionId, input)
    },
  }
}

async function defaultDeps(): Promise<SessionFileResolverDeps> {
  const { getEnvironmentHost } = await import('./environment-host')
  const base = resolverDepsFor(getEnvironmentHost())
  const domain = meshActiveDomain()
  if (domain) {
    return {
      ...base,
      memberFingerprint: domain.memberFingerprint,
      producedBy: (sessionId, filePath) => producerOfPath(domain.nodeHome, sessionId, filePath),
    }
  }
  return base
}

/**
 * Project-relative form of `path` under the remote project `hostPath`, or
 * null for an absolute path outside it — `/etc/hosts` is not
 * `<project>/etc/hosts`, and stripping the slash would show that file.
 */
const ZONE_PRODUCERS = new Set([
  'browser', 'computer-use', 'ios-simulator', 'android', 'ios-mirror', 'recording', 'media-gen', 'download', 'agent', 'attachment',
])

/** `<producer>/<providerTag>/<file>` that the host does not have is still on that provider. */
function providerHolding(relativePath: string): string | null {
  const parts = relativePath.split('/').filter((part) => part.length > 0)
  if (parts.length < 3) return null
  const [producer, tag, name] = parts
  if (!producer || !tag || !name || !ZONE_PRODUCERS.has(producer)) return null
  if (tag === '.owner' || tag === '.parts' || name === '.owner' || name === '.parts') return null
  if (producer === 'recording' && tag === 'web') return null
  return tag
}

function remoteRelative(hostPath: string, path: string): string | null {
  const p = path.replace(/\\/g, '/')
  const root = hostPath.replace(/\\/g, '/').replace(/\/+$/, '') || '/'
  if (root !== '/' && p.startsWith(`${root}/`)) return p.slice(root.length + 1)
  if (isAbsolute(p) || /^[A-Za-z]:\//.test(p)) return root === '/' ? p.replace(/^\/+/, '') : null
  return p
}

export async function resolveSessionFile(
  root: string | undefined,
  path: string,
  deps?: SessionFileResolverDeps,
): Promise<SessionFileResolution> {
  const remote = root ? parseRemoteProjectKey(root) : null
  if (!remote) {
    const abs = isAbsolute(path) || /^[A-Za-z]:[\\/]/.test(path) ? path : join(root ?? '', path)
    return { kind: 'local', path: abs }
  }
  const resolved = deps ?? await defaultDeps()
  const zone = resolved.getSyncZone(remote.connectionId)
  const parsed = zone ? parseNodeZonePath(zone, path) : null
  if (parsed) {
    const outcome = await mirrorNodeArtifact(parsed.sessionId, parsed.relativePath, {
      connectionId: remote.connectionId,
      stat: (input) => resolved.artifactStat(remote.connectionId, input.sessionId, input.relativePath),
      get: (input) => resolved.artifactGet(remote.connectionId, input),
    })
    if (outcome.kind === 'local') return { kind: 'local', path: outcome.path }
    // Only a mesh has peer providers; elsewhere a file the node lacks is missing.
    const provider = outcome.kind === 'missing' && meshActiveDomain() ? providerHolding(parsed.relativePath) : null
    return provider ? { kind: 'held', provider } : { kind: 'missing' }
  }
  // A desktop path in a remote session. Outside a mesh it is this desktop's
  // own file (older node, or handed out before the zone existed). In a mesh,
  // where another member's zone can have the same root, it is local only for
  // the member recorded as producing it; a path with no record is not ours.
  if ((isAbsolute(path) || /^[A-Za-z]:[\\/]/.test(path)) && isUnderSyncZone(path)) {
    if (resolved.producedBy) {
      const zonePath = zoneRelativePath(path)
      const local = zonePath
        ? pathIsLocalToMember({
            sessionId: zonePath.sessionId,
            path,
            memberFingerprint: resolved.memberFingerprint,
            producedBy: resolved.producedBy,
          })
        : false
      return local ? { kind: 'local', path } : { kind: 'missing' }
    }
    return { kind: 'local', path }
  }
  const relativePath = remoteRelative(remote.path, path)
  if (relativePath === null) {
    const temp = await resolved.resolveRemoteTempFile?.(remote.connectionId, path)
    return temp?.kind === 'local' ? { kind: 'local', path: temp.path } : { kind: 'missing' }
  }
  return { kind: 'remote-project', connectionId: remote.connectionId, folderPath: root!, relativePath }
}

let projectCacheRoot: string | undefined
const projectDownloads = new Map<string, Promise<MaterializedProjectFile | null>>()
/** Cached copies by local path, least recently used first. */
const projectStamps = new Map<string, CachedProjectFile>()
/** Nodes whose `workspace.readFile` predates conditional reads. */
const unconditionalNodes = new Set<string>()
/** Cached copies past this total are dropped, least recently used first. */
const MAX_PROJECT_CACHE_BYTES = 1024 * 1024 * 1024

/** Private copies for desktop previews and phone file consumers, removed when the app exits. */
export function remoteProjectCacheRoot(): string {
  if (!projectCacheRoot) {
    const root = projectCacheRoot = mkdtempSync(join(tmpdir(), 'super-one-remote-project-cache-'))
    process.once('exit', () => rmSync(root, { recursive: true, force: true }))
  }
  return projectCacheRoot
}

/** What the node said about a file: its size and mtime, and its git blob id when the node serves conditional reads. */
interface ProjectFileStamp {
  size: number
  mtimeMs: number
  oid?: string
}

/** A cached copy: the node's stamp, and the local mtime the copy was written with. */
interface CachedProjectFile extends ProjectFileStamp {
  localMtimeMs: number
}

export interface RemoteProjectRead {
  content: Buffer
  size?: number
  mtimeMs?: number
  oid?: string
  notModified?: boolean
  tooLarge?: boolean
  readOnly?: boolean
}

export interface RemoteProjectFileSource {
  /** `workspace.readFile`: the whole file, conditional on `ifNoneMatch`, or one `offset`/`limit` window. */
  read: (relativePath: string, opts: { ifNoneMatch?: string[]; offset?: number; limit?: number }) => Promise<RemoteProjectRead>
  /**
   * `size` / `mtimeMs` as `workspace.listDir` reports them, or null when the
   * file does not exist. Only asked of a node whose reads carry no stamp.
   */
  stat: (relativePath: string) => Promise<{ size: number; mtimeMs: number } | null>
  /** Local clones of the project's repository. */
  twins?: LocalBlobSource | null
}

export interface MaterializedProjectFile {
  path: string
  size: number
  /** Where the bytes came from: the cached copy, a local clone, or the node. */
  origin: 'cache' | 'twin' | 'node'
  readOnly?: boolean
}

/**
 * Copy one node project file to a local cache path and return it. Returns null
 * when the node has no such file, and throws `code: 'too_large'` past `maxBytes`.
 *
 * One conditional read decides it: the node compares the file's git blob id
 * with the ids this desktop can already produce, from the cached copy and from
 * local clones of the same repository, and sends content only on a miss. A file
 * past the node's read cap arrives in windows. A node that predates
 * conditional reads is validated by the size and mtime of `source.stat`.
 */
export function materializeRemoteProjectFile(
  connectionId: string,
  folderPath: string,
  relativePath: string,
  source: RemoteProjectFileSource,
  maxBytes = Number.MAX_SAFE_INTEGER,
): Promise<MaterializedProjectFile | null> {
  const key = createHash('sha1').update(`${folderPath}\0${relativePath}`).digest('hex').slice(0, 16)
  const localPath = join(remoteProjectCacheRoot(), connectionId, key, basename(relativePath))
  const running = projectDownloads.get(localPath)
  if (running) return running
  const pending = copyRemoteProjectFile(connectionId, localPath, relativePath, source, maxBytes).finally(() => projectDownloads.delete(localPath))
  projectDownloads.set(localPath, pending)
  return pending
}

async function copyRemoteProjectFile(
  connectionId: string,
  localPath: string,
  relativePath: string,
  source: RemoteProjectFileSource,
  maxBytes: number,
): Promise<MaterializedProjectFile | null> {
  if (!unconditionalNodes.has(connectionId)) {
    const copied = await copyConditional(localPath, relativePath, source, maxBytes)
    if (copied !== 'unconditional') return copied
    unconditionalNodes.add(connectionId)
  }
  const remote = await source.stat(relativePath)
  if (!remote) return null
  const cached = cachedStamp(localPath)
  if (cached?.size === remote.size && cached.mtimeMs === remote.mtimeMs) return installed(localPath, cached, 'cache')
  let stamped = false
  let readOnly: boolean | undefined
  const copied = await download(localPath, remote, maxBytes, {
    read: async (offset, limit) => {
      const window = await source.read(relativePath, { offset, limit })
      stamped ||= window.mtimeMs !== undefined
      if (window.readOnly !== undefined) readOnly = window.readOnly
      return { bytes: window.content, total: window.size ?? remote.size, mtimeMs: window.mtimeMs ?? remote.mtimeMs, eof: offset + window.content.length === remote.size }
    },
    confirm: async () => {
      const final = await source.stat(relativePath)
      return final?.size === remote.size && final.mtimeMs === remote.mtimeMs
    },
  })
  // A window that carries a stamp means the node was upgraded since; ask conditionally again.
  if (stamped) unconditionalNodes.delete(connectionId)
  return readOnly ? { ...copied, readOnly: true } : copied
}

/** One conditional round trip; `'unconditional'` when the node predates it. */
async function copyConditional(
  localPath: string,
  relativePath: string,
  source: RemoteProjectFileSource,
  maxBytes: number,
): Promise<MaterializedProjectFile | null | 'unconditional'> {
  const ask = async (ifNoneMatch: string[]): Promise<RemoteProjectRead | null | 'unconditional'> => {
    try {
      const read = await source.read(relativePath, { ifNoneMatch })
      return read.size === undefined || read.mtimeMs === undefined ? 'unconditional' : read
    } catch (err) {
      if ((err as { code?: string }).code === 'not_found') return null
      // What a node without conditional reads says about a file past its cap.
      if (/file too large/i.test((err as Error).message ?? '')) return 'unconditional'
      throw err
    }
  }
  const stampOf = (read: RemoteProjectRead): ProjectFileStamp => {
    const remote = { size: read.size!, mtimeMs: read.mtimeMs!, ...(read.oid ? { oid: read.oid } : {}) }
    validateStamp(remote)
    if (remote.size > maxBytes) throw tooLarge(remote.size)
    return remote
  }

  const cached = cachedStamp(localPath)
  const tracked = (await source.twins?.candidates(relativePath).catch(() => [])) ?? []
  let read = await ask([...new Set([...(cached?.oid ? [cached.oid] : []), ...tracked])])
  if (read === null || read === 'unconditional') return read
  let remote = stampOf(read)
  if (read.notModified) {
    if (cached && cached.oid === remote.oid) return installed(localPath, remote, 'cache', read.readOnly)
    if (await fromTwin(localPath, remote, source)) return installed(localPath, remote, 'twin', read.readOnly)
    // The node confirmed an id whose bytes the local clone no longer hands over.
    read = await ask([])
    if (read === null || read === 'unconditional') return read
    remote = stampOf(read)
  }
  if (!read.tooLarge) {
    const bytes = read.content
    return download(localPath, remote, maxBytes, {
      read: async (offset, limit) => ({ bytes: bytes.subarray(offset, offset + limit), total: remote.size, mtimeMs: remote.mtimeMs, eof: offset + limit >= bytes.length }),
    }, read.readOnly)
  }
  // The node hashes no file past its own limit; size and mtime then stand in for the id.
  if (!remote.oid && cached?.size === remote.size && cached.mtimeMs === remote.mtimeMs) return installed(localPath, cached, 'cache', read.readOnly)
  if (await fromTwin(localPath, remote, source)) return installed(localPath, remote, 'twin', read.readOnly)
  let readOnly = read.readOnly
  const copied = await download(localPath, remote, maxBytes, {
    read: async (offset, limit) => {
      const window = await source.read(relativePath, { offset, limit })
      if (window.readOnly !== undefined) readOnly = window.readOnly
      return { bytes: window.content, total: window.size ?? NaN, mtimeMs: window.mtimeMs ?? NaN, eof: offset + window.content.length === remote.size }
    },
  })
  return readOnly ? { ...copied, readOnly: true } : copied
}

function validateStamp(remote: { size: number; mtimeMs: number }): void {
  if (!Number.isSafeInteger(remote.size) || remote.size < 0 || !Number.isFinite(remote.mtimeMs)) throw new Error('invalid project file metadata')
}

function tooLarge(size: number): Error {
  return Object.assign(new Error(`project file too large (${size} bytes)`), { code: 'too_large' })
}

/**
 * The stamp of the cached copy at `localPath`, when that copy is still on disk
 * as written. The copy is handed out for file actions, so one edited in place
 * is no longer the node's content.
 */
function cachedStamp(localPath: string): CachedProjectFile | null {
  const stamp = projectStamps.get(localPath)
  if (!stamp) return null
  try {
    const st = statSync(localPath)
    return st.isFile() && st.size === stamp.size && st.mtimeMs === stamp.localMtimeMs ? stamp : null
  } catch {
    return null
  }
}

/** Record the copy at `localPath` as most recently used, and drop the oldest copies past the cache budget. */
function installed(localPath: string, stamp: ProjectFileStamp, origin: MaterializedProjectFile['origin'], readOnly?: boolean): MaterializedProjectFile {
  projectStamps.delete(localPath)
  projectStamps.set(localPath, { size: stamp.size, mtimeMs: stamp.mtimeMs, ...(stamp.oid ? { oid: stamp.oid } : {}), localMtimeMs: statSync(localPath).mtimeMs })
  let total = 0
  for (const cached of projectStamps.values()) total += cached.size
  for (const [path, cached] of projectStamps) {
    if (total <= MAX_PROJECT_CACHE_BYTES || path === localPath) break
    projectStamps.delete(path)
    rmSync(path, { force: true })
    total -= cached.size
  }
  return { path: localPath, size: stamp.size, origin, ...(readOnly ? { readOnly: true } : {}) }
}

/** Fill `localPath` with blob `remote.oid` from a local clone; false when none has it. */
async function fromTwin(localPath: string, remote: ProjectFileStamp, source: RemoteProjectFileSource): Promise<boolean> {
  if (!remote.oid || !source.twins) return false
  mkdirSync(dirname(localPath), { recursive: true })
  const part = `${localPath}.part.${randomUUID()}`
  try {
    if (!(await source.twins.write(remote.oid, part)) || statSync(part).size !== remote.size) return false
    utimesSync(part, remote.mtimeMs / 1000, remote.mtimeMs / 1000)
    renameSync(part, localPath)
    return true
  } catch {
    return false
  } finally {
    rmSync(part, { force: true })
  }
}

async function download(localPath: string, remote: ProjectFileStamp, maxBytes: number, chunks: RemoteFileChunkSource, readOnly?: boolean): Promise<MaterializedProjectFile> {
  validateStamp(remote)
  if (remote.size > maxBytes) throw tooLarge(remote.size)
  await writeRemoteFileChunked(localPath, remote, chunks)
  return installed(localPath, remote, 'node', readOnly)
}

/** Forget every cached copy and what is known about nodes (tests). */
export function resetRemoteProjectFileCache(): void {
  projectStamps.clear()
  unconditionalNodes.clear()
}
