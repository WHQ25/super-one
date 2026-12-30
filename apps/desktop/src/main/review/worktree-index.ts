import { watch, type FSWatcher } from 'node:fs'
import { lstat, mkdir, open, readdir, realpath, rm, unlink } from 'node:fs/promises'
import { dirname, extname, join, sep } from 'node:path'
import {
  AUDIO_EXTENSIONS, BINARY_IMAGE_EXTENSIONS, OFFICE_EXTENSIONS, PDF_EXTENSIONS, VIDEO_EXTENSIONS,
} from '@superone/shared/file-preview'
import type { ReviewFileDiff } from '@superone/shared/review-types'
import type { GitRepoInfo } from './git-private-snapshot'
import { gitOutput, privateEnv } from './review-git'
import { newSnapshotDirectory, removeSnapshotDirectory } from './snapshot-storage'

const MEDIA = new Set([...AUDIO_EXTENSIONS, ...BINARY_IMAGE_EXTENSIONS, ...OFFICE_EXTENSIONS,
  ...PDF_EXTENSIONS, ...VIDEO_EXTENSIONS, '.avi', '.mkv', '.flv', '.wmv', '.heic', '.avif', '.tiff',
  '.zip', '.gz', '.rar', '.7z', '.xz', '.bz2', '.tar', '.dmg', '.iso', '.exe', '.dll', '.so',
  '.woff', '.woff2', '.ttf', '.safetensors', '.gguf', '.onnx', '.wasm', '.glb'])

export function mediaPath(path: string): boolean {
  return MEDIA.has(extname(path).toLowerCase())
}

export async function binaryFile(path: string): Promise<boolean> {
  if (mediaPath(path)) return true
  const handle = await open(path, 'r')
  try {
    const data = Buffer.allocUnsafe(8192)
    const { bytesRead } = await handle.read(data, 0, data.length, 0)
    const sample = data.subarray(0, bytesRead)
    if (sample[0] === 255 && sample[1] === 254 || sample[0] === 254 && sample[1] === 255) return false
    return sample.includes(0)
  } finally {
    await handle.close()
  }
}

interface BinaryEntry { stamp: string; size: number }
export type BinaryIndex = Map<string, BinaryEntry>
export interface CaptureIndex {
  binary: BinaryIndex
  tracked: Set<string>
  dirty: Set<string>
  initialized: boolean
  latestTree?: string
  writes: number
  writtenBytes: number
}

export function emptyIndex(): CaptureIndex {
  return { binary: new Map(), tracked: new Set(), dirty: new Set(), initialized: false, writes: 0, writtenBytes: 0 }
}

function paths(output: string): string[] {
  return output.split('\0').filter(Boolean)
}

function stdin(names: string[]): string {
  return names.join('\0') + '\0'
}

export async function refreshIndex(repo: GitRepoInfo, dir: string, index: CaptureIndex): Promise<string> {
  const root = repo.repoRoot
  const env = privateEnv(repo, dir)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  await mkdir(env.GIT_OBJECT_DIRECTORY, { recursive: true })
  if (!index.initialized) await rm(env.GIT_INDEX_FILE, { force: true })
  const dirty = index.dirty
  index.dirty = new Set()
  // Reconcile even if the watcher overflowed, was unsupported, or missed an
  // atomic rename. Only the real index knows which ignored paths are tracked.
  const [all, modified] = await Promise.all([
    gitOutput(root, ['ls-files', '--cached', '--others', '--exclude-standard', '-z']),
    index.initialized ? gitOutput(root, ['ls-files', '--modified', '--deleted', '-z'], env) : '',
  ])
  for (const path of paths(modified)) dirty.add(path)
  const names = new Set(paths(all))
  const binary: BinaryIndex = new Map()
  const tracked = new Set<string>()
  const check: string[] = []
  for (const name of names) {
    if (index.initialized && index.tracked.has(name) && !dirty.has(name)) tracked.add(name)
    else check.push(name)
  }
  const update: string[] = []
  const checkedParents = new Map<string, Promise<boolean>>()
  let bytes = 0
  let next = 0
  await Promise.all(Array.from({ length: Math.min(check.length, 24) }, async () => {
    while (next < check.length) {
      const name = check[next++]
      const path = join(root, name)
      try {
        // A tracked directory may have been replaced with an external symlink.
        const parent = dirname(path)
        if (parent !== root) {
          let safe = checkedParents.get(parent)
          if (!safe) {
            safe = realpath(parent).then(actual => actual === parent)
            checkedParents.set(parent, safe)
          }
          if (!await safe) continue
        }
        const stat = await lstat(path, { bigint: true })
        if (stat.isDirectory()) continue // never descend into a gitlink
        if (!stat.isFile() && !stat.isSymbolicLink()) continue
        const stamp = [stat.dev, stat.ino, stat.ctimeNs, stat.mtimeNs, stat.size, stat.mode].join('-')
        const previous = index.binary.get(name)
        if (stat.isFile() && (previous?.stamp === stamp || await binaryFile(path))) {
          binary.set(name, { stamp, size: Number(stat.size) })
        } else {
          tracked.add(name)
          update.push(name)
          bytes += Number(stat.size)
        }
      } catch (error) {
        if (!['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
      }
    }
  }))
  const remove = [...index.tracked].filter((name) => !tracked.has(name))
  if (!remove.length && !update.length && index.initialized && index.latestTree) {
    index.binary = binary
    return index.latestTree
  }
  index.initialized = false // rebuild after an interrupted write
  if (remove.length) await gitOutput(root, ['update-index', '--force-remove', '-z', '--stdin'], env, stdin(remove))
  if (update.length) await gitOutput(root, ['update-index', '--add', '--remove', '-z', '--stdin'], env, stdin(update))
  const tree = (await gitOutput(root, ['write-tree'], env)).trim()
  if (index.latestTree !== tree) {
    index.writes++
    index.writtenBytes += bytes
    index.latestTree = tree
  }
  index.initialized = true
  index.binary = binary
  index.tracked = tracked
  return tree
}

export function includeBinaryChanges(files: ReviewFileDiff[], before: BinaryIndex, after: BinaryIndex): ReviewFileDiff[] {
  const changes = new Map(files.map((file) => [file.path, file]))
  for (const name of new Set([...before.keys(), ...after.keys()])) {
    const old = before.get(name)
    const current = after.get(name)
    if (old?.stamp === current?.stamp) continue
    const text = changes.get(name)
    changes.set(name, {
      path: name, status: old && current || text ? 'modified' : old ? 'deleted' : 'added',
      isBinary: true, size: (current ?? old)?.size, source: 'git-snapshot', patch: '', additions: 0, deletions: 0,
    })
  }
  return [...changes.values()].sort((a, b) => a.path.localeCompare(b.path))
}

export class WorktreeIndex {
  readonly dir = newSnapshotDirectory()
  readonly state = emptyIndex()
  owners = 0
  private queue = Promise.resolve()
  private watcher?: FSWatcher

  constructor(readonly repo: GitRepoInfo) {
    try {
      this.watcher = watch(repo.repoRoot, { recursive: process.platform !== 'linux', persistent: false }, (_, path) => {
        if (!path || path.startsWith('.git' + sep)) return
        if (this.state.dirty.size < 50000) this.state.dirty.add(path.split(sep).join('/'))
      })
      this.watcher.on('error', () => this.watcher?.close())
    } catch { /* Git still checks the index at every boundary. */ }
  }

  run<T>(work: () => Promise<T>): Promise<T> {
    const result = this.queue.then(work)
    this.queue = result.then(() => {}, () => {})
    return result
  }

  needsCollection() {
    return this.state.writes >= 12 || this.state.writes > 1 && this.state.writtenBytes >= 32 * 1024 * 1024
  }

  // Only called when all owners have finished persisting their versions. Run
  // ahead of any subsequent capture, and never prune the repository alternate.
  collect(): Promise<void> {
    return this.run(async () => {
      const { latestTree } = this.state
      if (!latestTree || !this.state.initialized) return
      const env = privateEnv(this.repo, this.dir)
      const listing = await gitOutput(this.repo.repoRoot, ['ls-tree', '-rtz', latestTree], env)
      const keep = new Set([latestTree])
      for (const row of paths(listing)) keep.add(row.slice(0, row.indexOf('\t')).split(' ')[2])
      const objects = env.GIT_OBJECT_DIRECTORY
      for (const part of await readdir(objects)) {
        if (!/^[a-f0-9]{2}$/.test(part)) continue
        for (const name of await readdir(join(objects, part))) {
          if (/^(?:[a-f0-9]{38}|[a-f0-9]{62})$/.test(name) && !keep.has(part + name)) {
            await unlink(join(objects, part, name))
          }
        }
      }
      this.state.writes = 0
      this.state.writtenBytes = 0
    })
  }

  async dispose(): Promise<void> {
    this.watcher?.close()
    await this.queue
    await removeSnapshotDirectory(this.dir)
  }
}
