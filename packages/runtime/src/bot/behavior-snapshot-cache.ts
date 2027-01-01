import { createHash } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  unlinkSync,
  writeFileSync,
  type Dirent,
} from 'node:fs'
import { dirname, join, relative } from 'node:path'

export const RUNTIME_CACHE_DIR = '.behaviors-runtime'
export const ACTIONS_RUNTIME_CACHE_DIR = '.actions-runtime'
const READY_MARKER = '.ready'

interface SnapshotManifest {
  commitHash: string
  files: Record<string, string>
}

function hashFile(filePath: string): string {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex')
}

function collectSnapshotFiles(rootDir: string, currentDir = rootDir, out: Record<string, string> = {}): Record<string, string> {
  for (const entry of readdirSync(currentDir, { withFileTypes: true })) {
    const abs = join(currentDir, entry.name)
    if (entry.isDirectory()) {
      collectSnapshotFiles(rootDir, abs, out)
      continue
    }
    if (!entry.isFile()) throw new Error('Invalid file in Bot program snapshot')
    const rel = relative(rootDir, abs).replace(/\\/g, '/')
    if (rel === READY_MARKER) continue
    out[rel] = hashFile(abs)
  }
  return out
}

export function snapshotRevision(dir: string): string {
  return JSON.parse(readFileSync(join(dir, READY_MARKER), 'utf8')).commitHash
}

export function verifySnapshotDir(targetDir: string, commitHash: string): boolean {
  const markerPath = join(targetDir, READY_MARKER)
  if (!existsSync(markerPath)) return false
  try {
    const parsed = JSON.parse(readFileSync(markerPath, 'utf8')) as Partial<SnapshotManifest>
    if (parsed.commitHash !== commitHash || !parsed.files || typeof parsed.files !== 'object' || Array.isArray(parsed.files)) {
      return false
    }
    const expected = parsed.files
    const actual = collectSnapshotFiles(targetDir)
    const expectedKeys = Object.keys(expected)
    const actualKeys = Object.keys(actual)
    if (expectedKeys.length !== actualKeys.length) return false
    for (const key of expectedKeys) {
      if (actual[key] !== expected[key]) return false
    }
    return true
  } catch {
    return false
  }
}

function setTreeReadOnly(dir: string): void {
  if (!existsSync(dir)) return
  const subdirs: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name)
    if (entry.isDirectory()) {
      subdirs.push(abs)
      continue
    }
    chmodSync(abs, 0o444)
  }
  for (const sub of subdirs) setTreeReadOnly(sub)
  chmodSync(dir, 0o555)
}

function setTreeWritable(dir: string): void {
  if (!existsSync(dir)) return
  try {
    chmodSync(dir, 0o755)
  } catch {
    void 0
  }
  let entries: Dirent[]
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    const abs = join(dir, entry.name)
    if (entry.isDirectory()) setTreeWritable(abs)
    else if (entry.isFile()) {
      try {
        chmodSync(abs, 0o644)
      } catch {
        void 0
      }
    }
  }
}

export function removeBehaviorTreeForce(dir: string): void {
  if (!existsSync(dir)) return
  setTreeWritable(dir)
  rmSync(dir, { recursive: true, force: true })
}

export function writeSnapshotFilesToDir(dir: string, files: Record<string, string>): void {
  for (const [relPath, content] of Object.entries(files)) {
    const abs = join(dir, relPath)
    mkdirSync(dirname(abs), { recursive: true })
    writeFileSync(abs, content, 'utf8')
  }
}

export function readNonGeneratedDiskFiles(
  dir: string,
  isGenerated: (relPath: string) => boolean,
): Record<string, string> {
  const out: Record<string, string> = {}
  if (!existsSync(dir)) return out
  const walk = (current: string, prefix: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (entry.name === '.git' || entry.name === 'node_modules') continue
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name
      if (isGenerated(rel)) continue
      const abs = join(current, entry.name)
      if (entry.isDirectory()) walk(abs, rel)
      else if (entry.isFile()) out[rel] = readFileSync(abs, 'utf8')
    }
  }
  walk(dir, '')
  return out
}

export function fileMapsByteEqual(a: Record<string, string>, b: Record<string, string>): boolean {
  const keysA = Object.keys(a)
  const keysB = Object.keys(b)
  if (keysA.length !== keysB.length) return false
  for (const key of keysA) {
    if (!Object.prototype.hasOwnProperty.call(b, key)) return false
    if (a[key] !== b[key]) return false
  }
  return true
}

function pruneEmptyParentDirs(rootDir: string, startDir: string): void {
  let current = startDir
  while (current !== rootDir && relative(rootDir, current) && !relative(rootDir, current).startsWith('..')) {
    try {
      const remaining = readdirSync(current)
      if (remaining.length > 0) break
      rmdirSync(current)
      current = dirname(current)
    } catch {
      break
    }
  }
}

export function applyNonDestructiveTreeDiff(
  dir: string,
  prevFiles: Record<string, string>,
  nextFiles: Record<string, string>,
): { rollback: () => void } {
  const toWrite: Array<[string, string]> = []
  for (const [relPath, content] of Object.entries(nextFiles)) {
    if (prevFiles[relPath] !== content) toWrite.push([relPath, content])
  }
  const toRemove: string[] = []
  for (const relPath of Object.keys(prevFiles)) {
    if (!Object.prototype.hasOwnProperty.call(nextFiles, relPath)) toRemove.push(relPath)
  }

  const backup = new Map<string, string | null>()
  for (const [relPath] of toWrite) {
    backup.set(relPath, Object.prototype.hasOwnProperty.call(prevFiles, relPath) ? prevFiles[relPath]! : null)
  }
  for (const relPath of toRemove) {
    backup.set(relPath, prevFiles[relPath]!)
  }

  const rollback = () => {
    for (const [relPath, original] of backup.entries()) {
      const abs = join(dir, relPath)
      try {
        if (original === null) {
          if (existsSync(abs)) unlinkSync(abs)
          pruneEmptyParentDirs(dir, dirname(abs))
        } else {
          mkdirSync(dirname(abs), { recursive: true })
          writeFileSync(abs, original, 'utf8')
        }
      } catch {
        void 0
      }
    }
  }

  try {
    for (const [relPath, content] of toWrite) {
      const abs = join(dir, relPath)
      mkdirSync(dirname(abs), { recursive: true })
      writeFileSync(abs, content, 'utf8')
    }
    for (const relPath of toRemove) {
      const abs = join(dir, relPath)
      if (existsSync(abs)) unlinkSync(abs)
      pruneEmptyParentDirs(dir, dirname(abs))
    }
  } catch (err) {
    rollback()
    throw err
  }
  return { rollback }
}

export async function materializeReadOnlySnapshot(
  cacheRoot: string,
  refName: 'upstream' | 'deployed' | 'revision',
  commitHash: string,
  exportTree: (workDir: string, tmpDir: string) => Promise<void>,
): Promise<string> {
  const targetDir = join(cacheRoot, `${refName}-${commitHash.slice(0, 12)}`)
  if (existsSync(targetDir) && verifySnapshotDir(targetDir, commitHash)) {
    return targetDir
  }
  mkdirSync(cacheRoot, { recursive: true })
  const tmpDir = mkdtempSync(join(cacheRoot, `.tmp-${refName}-`))
  const workDir = join(tmpDir, 'files')
  try {
    mkdirSync(workDir, { recursive: true })
    await exportTree(workDir, tmpDir)
    const manifest: SnapshotManifest = {
      commitHash,
      files: collectSnapshotFiles(workDir),
    }
    writeFileSync(join(workDir, READY_MARKER), `${JSON.stringify(manifest)}\n`, 'utf8')
    if (existsSync(targetDir)) removeBehaviorTreeForce(targetDir)
    try {
      renameSync(workDir, targetDir)
    } catch {
      if (!verifySnapshotDir(targetDir, commitHash)) {
        throw new Error(`Failed to materialize ${refName} snapshot ${commitHash}`)
      }
      return targetDir
    }
    setTreeReadOnly(targetDir)
    return targetDir
  } finally {
    removeBehaviorTreeForce(tmpDir)
  }
}
