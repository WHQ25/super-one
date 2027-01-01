import { execFileSync } from 'node:child_process'
import fs, {
  accessSync,
  constants as fsConstants,
  existsSync,
  mkdirSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { delimiter, dirname, join } from 'node:path'
import * as isoGit from 'isomorphic-git'
import { BOT_GENERATED_BEHAVIOR_ENTRIES, compareCodeUnits } from './behavior-catalog'
import { removeBehaviorTreeForce } from './behavior-snapshot-cache'

export const UPSTREAM_REF = 'refs/heads/upstream'
export const MAIN_REF = 'refs/heads/main'
export const DEPLOYED_REF = 'refs/heads/deployed'
export const DEFAULT_VERIFIED_REF = 'refs/superone/default-verified'
export const RELEASE_REF_PREFIX = 'refs/superone/releases/'

const GIT_AUTHOR_NAME = 'SuperOne'
const GIT_AUTHOR_EMAIL = 'bot@superone.local'

export const GIT_AUTHOR_ENV: Record<string, string> = {
  GIT_AUTHOR_NAME,
  GIT_AUTHOR_EMAIL,
  GIT_COMMITTER_NAME: GIT_AUTHOR_NAME,
  GIT_COMMITTER_EMAIL: GIT_AUTHOR_EMAIL,
}

export type BehaviorGitBackend = 'system' | 'isomorphic'

let forcedBackend: BehaviorGitBackend | null = null
let detectedBackend: BehaviorGitBackend | null = null
let detectedGitBin: string | null = null
let pathResolver: (() => Promise<void>) | null = null
let pathResolved = false

const repoRefLocks = new Map<string, Promise<unknown>>()

// The ref is still read on every lookup so external branch moves are seen.
const verifiedBranches = new Map<string, string>()

export function withRepoRefLock<T>(repoDir: string, work: () => Promise<T>): Promise<T> {
  const prev = repoRefLocks.get(repoDir)
  const task = Promise.resolve(prev)
    .catch(() => {})
    .then(work)
    .finally(() => {
      if (repoRefLocks.get(repoDir) === task) repoRefLocks.delete(repoDir)
    })
  repoRefLocks.set(repoDir, task)
  return task
}

export function setBehaviorGitPathResolver(resolver: (() => Promise<void>) | null): void {
  pathResolver = resolver
  pathResolved = false
  detectedBackend = null
  detectedGitBin = null
}

export function setBehaviorGitBackendForTests(backend: BehaviorGitBackend | null): void {
  forcedBackend = backend
  detectedBackend = null
  detectedGitBin = null
}

function findGitOnPath(): string | null {
  const pathEnv = process.env.PATH ?? ''
  const exts = process.platform === 'win32'
    ? (process.env.PATHEXT ?? '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean)
    : ['']
  for (const rawDir of pathEnv.split(delimiter)) {
    const dir = rawDir.trim()
    if (!dir) continue
    for (const ext of exts) {
      const candidate = join(dir, `git${ext}`)
      try {
        if (!statSync(candidate).isFile()) continue
        accessSync(candidate, process.platform === 'win32' ? fsConstants.F_OK : fsConstants.X_OK)
        return candidate
      } catch {
        continue
      }
    }
  }
  return null
}

function hasDarwinDeveloperTools(): boolean {
  try {
    execFileSync('/usr/bin/xcode-select', ['-p'], { stdio: ['ignore', 'pipe', 'pipe'], timeout: 2000 })
    return true
  } catch {
    return false
  }
}

function probeSystemGit(): { backend: BehaviorGitBackend; bin: string | null } {
  const gitBin = findGitOnPath()
  if (!gitBin) return { backend: 'isomorphic', bin: null }
  if (process.platform === 'darwin' && gitBin === '/usr/bin/git' && !hasDarwinDeveloperTools()) {
    return { backend: 'isomorphic', bin: null }
  }
  try {
    execFileSync(gitBin, ['--version'], { stdio: ['ignore', 'pipe', 'pipe'], timeout: 2000 })
    return { backend: 'system', bin: gitBin }
  } catch {
    return { backend: 'isomorphic', bin: null }
  }
}

export async function getBehaviorGitBackend(): Promise<BehaviorGitBackend> {
  if (forcedBackend) return forcedBackend
  if (pathResolver && !pathResolved) {
    pathResolved = true
    try {
      await pathResolver()
    } catch {
      void 0
    }
  }
  if (!detectedBackend) {
    const probe = probeSystemGit()
    detectedBackend = probe.backend
    detectedGitBin = probe.bin
  }
  return detectedBackend
}

export function runSystemGitRaw(
  cwd: string,
  args: string[],
  extraEnv?: Record<string, string>,
  input?: string,
): Buffer {
  const bin = detectedGitBin ?? 'git'
  return execFileSync(bin, args, {
    cwd,
    ...(input !== undefined ? { input } : {}),
    env: { ...process.env, ...GIT_AUTHOR_ENV, ...extraEnv },
    stdio: [input !== undefined ? 'pipe' : 'ignore', 'pipe', 'pipe'],
  })
}

export function runSystemGit(
  cwd: string,
  args: string[],
  extraEnv?: Record<string, string>,
  input?: string,
): string {
  return runSystemGitRaw(cwd, args, extraEnv, input).toString('utf8').trim()
}

export function isoAuthor() {
  return {
    name: GIT_AUTHOR_NAME,
    email: GIT_AUTHOR_EMAIL,
    timestamp: Math.floor(Date.now() / 1000),
    timezoneOffset: 0,
  }
}

export function isGeneratedBehaviorPath(relPath: string): boolean {
  const normalized = relPath.replace(/\\/g, '/').replace(/^\.\//, '')
  const top = normalized.split('/')[0] ?? ''
  return BOT_GENERATED_BEHAVIOR_ENTRIES.has(top)
}

export async function isoResolveCommitOid(dir: string, ref: string): Promise<string | null> {
  let oid: string | null = null
  try {
    oid = await isoGit.resolveRef({ fs, dir, ref })
  } catch {
    if (/^[0-9a-f]{4,40}$/i.test(ref)) {
      try {
        oid = await isoGit.expandOid({ fs, dir, oid: ref.toLowerCase() })
      } catch {
        oid = null
      }
    }
  }
  if (!oid) return null
  for (let depth = 0; depth < 8; depth += 1) {
    try {
      await isoGit.readCommit({ fs, dir, oid })
      return oid
    } catch {
      try {
        const tag = await isoGit.readTag({ fs, dir, oid })
        oid = tag.tag.object
      } catch {
        return null
      }
    }
  }
  return null
}

export async function isoWriteNestedTree(dir: string, files: Record<string, string>): Promise<string> {
  interface TreeNode {
    files: Map<string, string>
    dirs: Map<string, TreeNode>
  }
  const root: TreeNode = { files: new Map(), dirs: new Map() }
  for (const rawRel of Object.keys(files).sort(compareCodeUnits)) {
    const content = files[rawRel]!
    const parts = rawRel.replace(/\\/g, '/').split('/').filter(Boolean)
    if (parts.length === 0) continue
    let node = root
    for (let i = 0; i < parts.length - 1; i += 1) {
      const segment = parts[i]!
      let child = node.dirs.get(segment)
      if (!child) {
        child = { files: new Map(), dirs: new Map() }
        node.dirs.set(segment, child)
      }
      node = child
    }
    node.files.set(parts[parts.length - 1]!, content)
  }
  const buildNode = async (node: TreeNode): Promise<string> => {
    const entries: Array<{ mode: string; path: string; oid: string; type: 'blob' | 'tree' }> = []
    for (const [name, content] of node.files.entries()) {
      const oid = await isoGit.writeBlob({ fs, dir, blob: Buffer.from(content, 'utf8') })
      entries.push({ mode: '100644', path: name, oid, type: 'blob' })
    }
    for (const [name, child] of node.dirs.entries()) {
      const oid = await buildNode(child)
      entries.push({ mode: '040000', path: name, oid, type: 'tree' })
    }
    return isoGit.writeTree({ fs, dir, tree: entries })
  }
  return buildNode(root)
}

export async function isoExportTreeToDir(repoDir: string, commitHash: string, workDir: string): Promise<void> {
  const { commit } = await isoGit.readCommit({ fs, dir: repoDir, oid: commitHash })
  const walk = async (treeOid: string, prefix: string): Promise<void> => {
    const { tree } = await isoGit.readTree({ fs, dir: repoDir, oid: treeOid })
    for (const entry of tree) {
      const rel = prefix ? `${prefix}/${entry.path}` : entry.path
      if (entry.type === 'tree') {
        await walk(entry.oid, rel)
      } else if (entry.type === 'blob') {
        const { blob } = await isoGit.readBlob({ fs, dir: repoDir, oid: entry.oid })
        const abs = join(workDir, rel)
        mkdirSync(dirname(abs), { recursive: true })
        writeFileSync(abs, blob)
      }
    }
  }
  await walk(commit.tree, '')
}

async function isoCollectAncestors(dir: string, startOid: string): Promise<Set<string>> {
  const visited = new Set<string>()
  const queue = [startOid]
  while (queue.length > 0) {
    const current = queue.shift()!
    if (visited.has(current)) continue
    visited.add(current)
    try {
      const { commit } = await isoGit.readCommit({ fs, dir, oid: current })
      for (const parent of commit.parent) {
        if (!visited.has(parent)) queue.push(parent)
      }
    } catch {
      continue
    }
  }
  return visited
}

export async function isoCountBehind(dir: string, baseOid: string, targetOid: string): Promise<number> {
  const baseAncestors = await isoCollectAncestors(dir, baseOid)
  const counted = new Set<string>()
  const queue = [targetOid]
  while (queue.length > 0) {
    const current = queue.shift()!
    if (baseAncestors.has(current) || counted.has(current)) continue
    counted.add(current)
    try {
      const { commit } = await isoGit.readCommit({ fs, dir, oid: current })
      for (const parent of commit.parent) {
        if (!baseAncestors.has(parent) && !counted.has(parent)) queue.push(parent)
      }
    } catch {
      continue
    }
  }
  return counted.size
}

export async function isoStageAll(dir: string, ignoreGenerated = false): Promise<boolean> {
  const matrix = await isoGit.statusMatrix({ fs, dir })
  let changed = false
  for (const [filepath, headStatus, workdirStatus, stageStatus] of matrix) {
    if (ignoreGenerated && isGeneratedBehaviorPath(filepath)) continue
    if (workdirStatus === 0) {
      if (headStatus !== 0 || stageStatus !== 0) {
        await isoGit.remove({ fs, dir, filepath })
        changed = true
      }
    } else if (workdirStatus !== headStatus || stageStatus !== workdirStatus) {
      await isoGit.add({ fs, dir, filepath })
      changed = true
    } else if (stageStatus !== headStatus) {
      changed = true
    }
  }
  if (!changed) return false
  const after = await isoGit.statusMatrix({ fs, dir })
  return after.some(([filepath, headStatus, , stageStatus]) => {
    if (ignoreGenerated && isGeneratedBehaviorPath(filepath)) return false
    return stageStatus !== headStatus
  })
}

async function readBranchOid(dir: string, ref: string): Promise<string | null> {
  if (!ref.startsWith('refs/heads/')) return null
  try {
    return await isoGit.resolveRef({ fs, dir, ref })
  } catch {
    return null // Missing, or a ref storage format only system Git can read.
  }
}

export async function tryResolveRef(cwd: string, ref: string): Promise<string | null> {
  const key = `${cwd}\0${ref}`
  const oid = await readBranchOid(cwd, ref)
  if (oid && verifiedBranches.get(key) === oid) return oid
  const commitHash = await resolveCommit(cwd, ref)
  if (commitHash && commitHash === oid) verifiedBranches.set(key, oid)
  return commitHash
}

async function resolveCommit(cwd: string, ref: string): Promise<string | null> {
  const backend = await getBehaviorGitBackend()
  if (backend === 'system') {
    try {
      return runSystemGit(cwd, ['rev-parse', '--verify', `${ref}^{commit}`]) || null
    } catch {
      return null
    }
  }
  return isoResolveCommitOid(cwd, ref)
}

export async function updateRef(dir: string, ref: string, commitHash: string): Promise<void> {
  const backend = await getBehaviorGitBackend()
  if (backend === 'system') {
    runSystemGit(dir, ['update-ref', ref, commitHash])
    return
  }
  await isoGit.writeRef({ fs, dir, ref, value: commitHash, force: true })
}

export async function checkoutMainForce(dir: string): Promise<void> {
  const backend = await getBehaviorGitBackend()
  if (backend === 'system') {
    runSystemGit(dir, ['checkout', '-f', 'main'])
    runSystemGit(dir, ['clean', '-fd'])
    return
  }
  const mainCommit = await tryResolveRef(dir, MAIN_REF)
  if (mainCommit) {
    for (const entry of readdirSync(dir)) {
      if (entry === '.git') continue
      removeBehaviorTreeForce(join(dir, entry))
    }
  }
  await isoGit.checkout({ fs, dir, ref: 'main', force: true })
}

export async function initRepo(dir: string): Promise<void> {
  const backend = await getBehaviorGitBackend()
  if (backend === 'system') {
    runSystemGit(dir, ['init', '-b', 'main'])
    return
  }
  await isoGit.init({ fs, dir, defaultBranch: 'main' })
}

export async function readCommitFiles(behaviorsDir: string, commitHash: string): Promise<Record<string, string>> {
  const resolved = await tryResolveRef(behaviorsDir, commitHash)
  if (!resolved) throw new Error(`Behavior revision "${commitHash}" not found.`)
  const backend = await getBehaviorGitBackend()
  if (backend === 'system') {
    const out: Record<string, string> = {}
    const listBuf = runSystemGitRaw(behaviorsDir, ['ls-tree', '-r', '-z', resolved])
    if (listBuf.length === 0) return out
    const entries: Array<{ oid: string; relPath: string }> = []
    for (const raw of listBuf.toString('utf8').split('\0').filter(Boolean)) {
      const tabIdx = raw.indexOf('\t')
      if (tabIdx <= 0) continue
      const metaParts = raw.slice(0, tabIdx).split(' ')
      const oid = metaParts[2]
      const relPath = raw.slice(tabIdx + 1)
      if (oid && relPath) entries.push({ oid, relPath })
    }
    if (entries.length === 0) return out
    const batchInput = entries.map((e) => e.oid).join('\n') + '\n'
    const batchBuf = runSystemGitRaw(behaviorsDir, ['cat-file', '--batch'], undefined, batchInput)
    let offset = 0
    for (const entry of entries) {
      const nl = batchBuf.indexOf(0x0a, offset)
      if (nl < 0) break
      const header = batchBuf.subarray(offset, nl).toString('utf8')
      const parts = header.split(' ')
      const size = Number.parseInt(parts[2] ?? '0', 10)
      offset = nl + 1
      out[entry.relPath] = batchBuf.subarray(offset, offset + size).toString('utf8')
      offset += size + 1
    }
    return out
  }
  const { commit } = await isoGit.readCommit({ fs, dir: behaviorsDir, oid: resolved })
  const out: Record<string, string> = {}
  const walk = async (treeOid: string, prefix: string): Promise<void> => {
    const { tree } = await isoGit.readTree({ fs, dir: behaviorsDir, oid: treeOid })
    for (const entry of tree) {
      const rel = prefix ? `${prefix}/${entry.path}` : entry.path
      if (entry.type === 'tree') {
        await walk(entry.oid, rel)
      } else if (entry.type === 'blob') {
        const { blob } = await isoGit.readBlob({ fs, dir: behaviorsDir, oid: entry.oid })
        out[rel] = Buffer.from(blob).toString('utf8')
      }
    }
  }
  await walk(commit.tree, '')
  return out
}

export async function readCommitFileText(behaviorsDir: string, commitHash: string, relPath: string): Promise<string | null> {
  const resolved = await tryResolveRef(behaviorsDir, commitHash)
  if (!resolved) return null
  const backend = await getBehaviorGitBackend()
  if (backend === 'system') {
    try {
      return runSystemGitRaw(behaviorsDir, ['show', `${resolved}:${relPath}`]).toString('utf8')
    } catch {
      return null
    }
  }
  try {
    const { blob } = await isoGit.readBlob({ fs, dir: behaviorsDir, oid: resolved, filepath: relPath })
    return Buffer.from(blob).toString('utf8')
  } catch {
    return null
  }
}

export async function readCommitInfo(
  behaviorsDir: string,
  commitHash: string,
): Promise<{ hash: string; shortHash: string; message: string; createdAt: string; timestamp: number } | null> {
  const resolved = await tryResolveRef(behaviorsDir, commitHash)
  if (!resolved) return null
  const backend = await getBehaviorGitBackend()
  if (backend === 'system') {
    try {
      const raw = runSystemGit(behaviorsDir, ['show', '-s', '--format=%H%x1f%h%x1f%s%x1f%cI%x1f%ct', resolved])
      const [hash, shortHash, message, createdAt, ts] = raw.split('\x1f')
      return {
        hash: hash ?? resolved,
        shortHash: shortHash ?? resolved.slice(0, 7),
        message: message ?? '',
        createdAt: createdAt ?? '',
        timestamp: Number.parseInt(ts ?? '0', 10) || 0,
      }
    } catch {
      return null
    }
  }
  try {
    const { commit } = await isoGit.readCommit({ fs, dir: behaviorsDir, oid: resolved })
    const timestamp = commit.committer.timestamp
    return {
      hash: resolved,
      shortHash: resolved.slice(0, 7),
      message: (commit.message.split('\n')[0] ?? '').trim(),
      createdAt: new Date(timestamp * 1000).toISOString(),
      timestamp,
    }
  } catch {
    return null
  }
}

export function isBehaviorRepoInitialized(behaviorsDir: string): boolean {
  return existsSync(join(behaviorsDir, '.git'))
}
