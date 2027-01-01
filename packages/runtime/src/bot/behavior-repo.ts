import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs, {
  accessSync,
  chmodSync,
  constants as fsConstants,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  type Dirent,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, relative } from 'node:path'
import * as isoGit from 'isomorphic-git'
import type {
  BotBehaviorMode,
  BotBehaviorRepoStatus,
  BotBehaviorRevision,
  BotBehaviorViewRef,
} from '@superone/shared/bot-program'
import { botActionsDir, botBehaviorsDir, defaultBehaviorFiles } from './behaviors'

const UPSTREAM_REF = 'refs/heads/upstream'
const MAIN_REF = 'refs/heads/main'
const DEPLOYED_REF = 'refs/heads/deployed'
const RUNTIME_CACHE_DIR = '.behaviors-runtime'
const ACTIONS_RUNTIME_CACHE_DIR = '.actions-runtime'
const READY_MARKER = '.ready'

const GIT_AUTHOR_NAME = 'SuperOne'
const GIT_AUTHOR_EMAIL = 'bot@superone.local'

const GIT_AUTHOR_ENV: Record<string, string> = {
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

const inFlightBehaviorEnsure = new Map<string, Promise<{ behaviorsDir: string; upstreamCommit: string; mainCommit: string; deployedCommit: string }>>()
const inFlightActionsEnsure = new Map<string, Promise<{ actionsDir: string }>>()

// Every Bot event resolves the same few branches. Remember what Git last
// verified; the ref itself is still read each time, so external moves are seen.
const verifiedBranches = new Map<string, string>()
const syncedUpstreams = new Map<string, { templateHash: string; commitHash: string }>()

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
      } catch { /* Keep searching the executable path. */ }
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
    } catch { /* Use the inherited PATH if shell initialization failed. */ }
  }
  if (!detectedBackend) {
    const probe = probeSystemGit()
    detectedBackend = probe.backend
    detectedGitBin = probe.bin
  }
  return detectedBackend
}

function runSystemGit(cwd: string, args: string[], extraEnv?: Record<string, string>): string {
  const bin = detectedGitBin ?? 'git'
  return execFileSync(bin, args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, ...GIT_AUTHOR_ENV, ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
}

function isoAuthor() {
  return {
    name: GIT_AUTHOR_NAME,
    email: GIT_AUTHOR_EMAIL,
    timestamp: Math.floor(Date.now() / 1000),
    timezoneOffset: 0,
  }
}

async function isoResolveCommitOid(dir: string, ref: string): Promise<string | null> {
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

async function isoWriteNestedTree(dir: string, files: Record<string, string>): Promise<string> {
  interface TreeNode {
    files: Map<string, string>
    dirs: Map<string, TreeNode>
  }
  const root: TreeNode = { files: new Map(), dirs: new Map() }
  for (const [rawRel, content] of Object.entries(files)) {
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

async function isoExportTreeToDir(repoDir: string, commitHash: string, workDir: string): Promise<void> {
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
    } catch { /* A shallow repository may omit parent commits. */ }
  }
  return visited
}

async function isoCountBehind(dir: string, baseOid: string, targetOid: string): Promise<number> {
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
    } catch { /* A shallow repository may omit parent commits. */ }
  }
  return counted.size
}

async function isoStageAll(dir: string): Promise<boolean> {
  const matrix = await isoGit.statusMatrix({ fs, dir })
  let changed = false
  for (const [filepath, headStatus, workdirStatus, stageStatus] of matrix) {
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
  return after.some(([, headStatus, , stageStatus]) => stageStatus !== headStatus)
}

async function readBranchOid(dir: string, ref: string): Promise<string | null> {
  if (!ref.startsWith('refs/heads/')) return null
  try {
    return await isoGit.resolveRef({ fs, dir, ref })
  } catch {
    return null // Missing, or a ref storage format only system Git can read.
  }
}

async function tryResolveRef(cwd: string, ref: string): Promise<string | null> {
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

function hasNonGitEntries(dir: string): boolean {
  if (!existsSync(dir)) return false
  return readdirSync(dir).some((name) => name !== '.git')
}

function writeFilesToDir(dir: string, files: Record<string, string>): void {
  for (const [relPath, content] of Object.entries(files)) {
    const abs = join(dir, relPath)
    mkdirSync(dirname(abs), { recursive: true })
    writeFileSync(abs, content, 'utf8')
  }
}

async function syncUpstreamRef(behaviorsDir: string, files: Record<string, string>): Promise<string> {
  const templateHash = createHash('sha256').update(JSON.stringify(files)).digest('hex')
  const synced = syncedUpstreams.get(behaviorsDir)
  if (synced?.templateHash === templateHash && await tryResolveRef(behaviorsDir, UPSTREAM_REF) === synced.commitHash) {
    return synced.commitHash
  }
  const commitHash = await writeUpstreamRef(behaviorsDir, files)
  syncedUpstreams.set(behaviorsDir, { templateHash, commitHash })
  return commitHash
}

async function writeUpstreamRef(behaviorsDir: string, files: Record<string, string>): Promise<string> {
  const backend = await getBehaviorGitBackend()
  if (backend === 'system') {
    const tmpDir = mkdtempSync(join(tmpdir(), 'superone-behaviors-upstream-'))
    const workTree = join(tmpDir, 'tree')
    const indexFile = join(tmpDir, 'index')
    try {
      mkdirSync(workTree, { recursive: true })
      writeFilesToDir(workTree, files)
      runSystemGit(behaviorsDir, ['add', '-A'], { GIT_WORK_TREE: workTree, GIT_INDEX_FILE: indexFile })
      const treeHash = runSystemGit(behaviorsDir, ['write-tree'], { GIT_INDEX_FILE: indexFile })
      const prevCommit = await tryResolveRef(behaviorsDir, UPSTREAM_REF)
      if (prevCommit) {
        const prevTree = runSystemGit(behaviorsDir, ['rev-parse', `${prevCommit}^{tree}`])
        if (prevTree === treeHash) return prevCommit
      }
      const commitArgs = prevCommit
        ? ['commit-tree', treeHash, '-p', prevCommit, '-m', 'Update SuperOne default behaviors']
        : ['commit-tree', treeHash, '-m', 'Initial SuperOne default behaviors']
      const commitHash = runSystemGit(behaviorsDir, commitArgs)
      runSystemGit(behaviorsDir, ['update-ref', UPSTREAM_REF, commitHash])
      return commitHash
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  }

  const treeHash = await isoWriteNestedTree(behaviorsDir, files)
  const prevCommit = await tryResolveRef(behaviorsDir, UPSTREAM_REF)
  if (prevCommit) {
    const prevTree = (await isoGit.readCommit({ fs, dir: behaviorsDir, oid: prevCommit })).commit.tree
    if (prevTree === treeHash) return prevCommit
  }
  const author = isoAuthor()
  const commitHash = await isoGit.writeCommit({
    fs,
    dir: behaviorsDir,
    commit: {
      tree: treeHash,
      parent: prevCommit ? [prevCommit] : [],
      author,
      committer: author,
      message: prevCommit ? 'Update SuperOne default behaviors\n' : 'Initial SuperOne default behaviors\n',
    },
  })
  await isoGit.writeRef({ fs, dir: behaviorsDir, ref: UPSTREAM_REF, value: commitHash, force: true })
  return commitHash
}

async function updateRef(dir: string, ref: string, commitHash: string): Promise<void> {
  const backend = await getBehaviorGitBackend()
  if (backend === 'system') {
    runSystemGit(dir, ['update-ref', ref, commitHash])
    return
  }
  await isoGit.writeRef({ fs, dir, ref, value: commitHash, force: true })
}

async function checkoutMainForce(dir: string): Promise<void> {
  const backend = await getBehaviorGitBackend()
  if (backend === 'system') {
    runSystemGit(dir, ['checkout', '-f', 'main'])
    return
  }
  await isoGit.checkout({ fs, dir, ref: 'main', force: true })
}

async function initRepo(dir: string): Promise<void> {
  const backend = await getBehaviorGitBackend()
  if (backend === 'system') {
    runSystemGit(dir, ['init', '-b', 'main'])
    return
  }
  await isoGit.init({ fs, dir, defaultBranch: 'main' })
}

export function isBehaviorRepoInitialized(behaviorsDir: string): boolean {
  return existsSync(join(behaviorsDir, '.git'))
}

async function ensureBehaviorRepoInternal(
  botHomePath: string,
  templateFiles: Record<string, string>,
): Promise<{ behaviorsDir: string; upstreamCommit: string; mainCommit: string; deployedCommit: string }> {
  const behaviorsDir = botBehaviorsDir(botHomePath)
  mkdirSync(behaviorsDir, { recursive: true })

  if (!isBehaviorRepoInitialized(behaviorsDir)) {
    const hadExistingFiles = hasNonGitEntries(behaviorsDir)
    await initRepo(behaviorsDir)
    const upstreamCommit = await syncUpstreamRef(behaviorsDir, templateFiles)
    if (hadExistingFiles) {
      const committed = await commitBehaviorRepo(behaviorsDir, 'Import existing behaviors')
      if (committed.committed) {
        const tree = async (oid:string) => (await isoGit.readCommit({fs,dir:behaviorsDir,oid})).commit.tree
        if (await tree(committed.commitHash) === await tree(upstreamCommit)) {
          await updateRef(behaviorsDir, MAIN_REF, upstreamCommit)
        }
      } else {
        await updateRef(behaviorsDir, MAIN_REF, upstreamCommit)
        await checkoutMainForce(behaviorsDir)
      }
    } else {
      await updateRef(behaviorsDir, MAIN_REF, upstreamCommit)
      await checkoutMainForce(behaviorsDir)
    }
    const mainCommit = (await tryResolveRef(behaviorsDir, MAIN_REF)) ?? upstreamCommit
    await updateRef(behaviorsDir, DEPLOYED_REF, upstreamCommit)
    return { behaviorsDir, upstreamCommit, mainCommit, deployedCommit: upstreamCommit }
  }

  const upstreamCommit = await syncUpstreamRef(behaviorsDir, templateFiles)
  let mainCommit = await tryResolveRef(behaviorsDir, MAIN_REF)
  if (!mainCommit) {
    await updateRef(behaviorsDir, MAIN_REF, upstreamCommit)
    await checkoutMainForce(behaviorsDir)
    mainCommit = upstreamCommit
  }
  let deployedCommit = await tryResolveRef(behaviorsDir, DEPLOYED_REF)
  if (!deployedCommit) {
    await updateRef(behaviorsDir, DEPLOYED_REF, upstreamCommit)
    deployedCommit = upstreamCommit
  }
  return { behaviorsDir, upstreamCommit, mainCommit, deployedCommit }
}

export async function ensureBehaviorRepo(
  botHomePath: string,
  templateFiles: Record<string, string> = defaultBehaviorFiles(),
): Promise<{ behaviorsDir: string; upstreamCommit: string; mainCommit: string; deployedCommit: string }> {
  const key = botBehaviorsDir(botHomePath)
  const existing = inFlightBehaviorEnsure.get(key)
  if (existing) return existing
  const promise = ensureBehaviorRepoInternal(botHomePath, templateFiles).finally(() => {
    if (inFlightBehaviorEnsure.get(key) === promise) inFlightBehaviorEnsure.delete(key)
  })
  inFlightBehaviorEnsure.set(key, promise)
  return promise
}

async function listMainRevisions(
  behaviorsDir: string,
  deployedCommit: string | null,
  mainCommit: string | null,
): Promise<BotBehaviorRevision[]> {
  if (!mainCommit) return []
  const backend = await getBehaviorGitBackend()
  if (backend === 'system') {
    const raw = runSystemGit(behaviorsDir, ['log', mainCommit, '--format=%H%x1f%h%x1f%s%x1f%cI', '-n', '50'])
    if (!raw) return []
    const lines = raw.split('\n').filter(Boolean)
    return lines.map((line, index) => {
      const [hash, shortHash, message, createdAt] = line.split('\x1f')
      return {
        hash: hash ?? '',
        shortHash: shortHash ?? '',
        label: `v${lines.length - index}`,
        message: message ?? '',
        createdAt: createdAt ?? '',
        isDeployed: Boolean(deployedCommit && hash === deployedCommit),
        isHead: Boolean(mainCommit && hash === mainCommit),
      }
    })
  }

  const commits = await isoGit.log({ fs, dir: behaviorsDir, ref: mainCommit, depth: 50 })
  return commits.map((entry, index) => ({
    hash: entry.oid,
    shortHash: entry.oid.slice(0, 7),
    label: `v${commits.length - index}`,
    message: (entry.commit.message.split('\n')[0] ?? '').trim(),
    createdAt: new Date(entry.commit.committer.timestamp * 1000).toISOString(),
    isDeployed: Boolean(deployedCommit && entry.oid === deployedCommit),
    isHead: Boolean(mainCommit && entry.oid === mainCommit),
  }))
}

export async function getBehaviorRepoStatus(behaviorsDir: string, mode: BotBehaviorMode): Promise<BotBehaviorRepoStatus> {
  if (!isBehaviorRepoInitialized(behaviorsDir)) {
    return {
      mode,
      initialized: false,
      upstreamCommit: null,
      mainCommit: null,
      deployedCommit: null,
      dirty: false,
      undeployedChanges: false,
      upstreamBehindCount: 0,
      hasUpstreamUpdate: false,
      revisions: [],
    }
  }
  const backend = await getBehaviorGitBackend()
  const upstreamCommit = await tryResolveRef(behaviorsDir, UPSTREAM_REF)
  const mainCommit = await tryResolveRef(behaviorsDir, MAIN_REF)
  const deployedCommit = await tryResolveRef(behaviorsDir, DEPLOYED_REF)
  const dirty = backend === 'system'
    ? runSystemGit(behaviorsDir, ['status', '--porcelain']).length > 0
    : (await isoGit.statusMatrix({ fs, dir: behaviorsDir })).some(
        ([, headStatus, workdirStatus, stageStatus]) => headStatus !== workdirStatus || headStatus !== stageStatus,
      )
  const undeployedChanges = dirty || Boolean(mainCommit && deployedCommit && mainCommit !== deployedCommit)
  let upstreamBehindCount = 0
  if (mainCommit && upstreamCommit) {
    if (backend === 'system') {
      const countRaw = runSystemGit(behaviorsDir, ['rev-list', '--count', `${mainCommit}..${upstreamCommit}`])
      upstreamBehindCount = Number.parseInt(countRaw, 10) || 0
    } else {
      upstreamBehindCount = await isoCountBehind(behaviorsDir, mainCommit, upstreamCommit)
    }
  }
  return {
    mode,
    initialized: true,
    upstreamCommit,
    mainCommit,
    deployedCommit,
    dirty,
    undeployedChanges,
    upstreamBehindCount,
    hasUpstreamUpdate: upstreamBehindCount > 0,
    revisions: await listMainRevisions(behaviorsDir, deployedCommit, mainCommit),
  }
}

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

function verifySnapshot(targetDir: string, commitHash: string): boolean {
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
  for (const sub of subdirs) {
    setTreeReadOnly(sub)
  }
  chmodSync(dir, 0o555)
}

function setTreeWritable(dir: string): void {
  if (!existsSync(dir)) return
  try {
    chmodSync(dir, 0o755)
  } catch { /* The directory may already be writable. */ }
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
      } catch { /* Removal may still succeed on a writable directory. */ }
    }
  }
}

export function removeBehaviorTreeForce(dir: string): void {
  if (!existsSync(dir)) return
  setTreeWritable(dir)
  rmSync(dir, { recursive: true, force: true })
}

async function materializeGitRef(
  cacheRoot: string,
  repoDir: string,
  refName: 'upstream' | 'deployed' | 'revision',
  commitHash: string,
): Promise<string> {
  const targetDir = join(cacheRoot, `${refName}-${commitHash.slice(0, 12)}`)
  if (existsSync(targetDir) && verifySnapshot(targetDir, commitHash)) {
    return targetDir
  }
  mkdirSync(cacheRoot, { recursive: true })
  const tmpDir = mkdtempSync(join(cacheRoot, `.tmp-${refName}-`))
  const tmpIndex = join(tmpDir, '.git-index')
  const workDir = join(tmpDir, 'files')
  try {
    mkdirSync(workDir, { recursive: true })
    const backend = await getBehaviorGitBackend()
    if (backend === 'system') {
      runSystemGit(repoDir, ['read-tree', commitHash], { GIT_INDEX_FILE: tmpIndex })
      runSystemGit(repoDir, ['checkout-index', '-a', '-f'], { GIT_INDEX_FILE: tmpIndex, GIT_WORK_TREE: workDir })
    } else {
      await isoExportTreeToDir(repoDir, commitHash, workDir)
    }
    const manifest: SnapshotManifest = {
      commitHash,
      files: collectSnapshotFiles(workDir),
    }
    writeFileSync(join(workDir, READY_MARKER), `${JSON.stringify(manifest)}\n`, 'utf8')
    if (existsSync(targetDir)) {
      removeBehaviorTreeForce(targetDir)
    }
    try {
      renameSync(workDir, targetDir)
    } catch {
      if (!verifySnapshot(targetDir, commitHash)) {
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

async function materializeRef(
  botHomePath: string,
  behaviorsDir: string,
  refName: 'upstream' | 'deployed' | 'revision',
  commitHash: string,
): Promise<string> {
  return materializeGitRef(join(botHomePath, RUNTIME_CACHE_DIR), behaviorsDir, refName, commitHash)
}

export function isActionsRepoInitialized(actionsDir: string): boolean {
  return existsSync(join(actionsDir, '.git'))
}

async function ensureActionsRepoInternal(botHomePath: string): Promise<{ actionsDir: string }> {
  const actionsDir = botActionsDir(botHomePath)
  mkdirSync(actionsDir, { recursive: true })
  if (!isActionsRepoInitialized(actionsDir)) {
    await initRepo(actionsDir)
  }
  return { actionsDir }
}

export async function ensureActionsRepo(botHomePath: string): Promise<{ actionsDir: string }> {
  const key = botActionsDir(botHomePath)
  const existing = inFlightActionsEnsure.get(key)
  if (existing) return existing
  const promise = ensureActionsRepoInternal(botHomePath).finally(() => {
    if (inFlightActionsEnsure.get(key) === promise) inFlightActionsEnsure.delete(key)
  })
  inFlightActionsEnsure.set(key, promise)
  return promise
}

export async function resolveActionRevisionCommit(botHomePath: string, revision: string): Promise<string> {
  const cleaned = revision.trim()
  if (!cleaned || cleaned.startsWith('-') || /\s/.test(cleaned)) {
    throw new Error(`Invalid actionsRevision "${revision}".`)
  }
  const actionsDir = botActionsDir(botHomePath)
  if (!isActionsRepoInitialized(actionsDir)) {
    throw new Error(`Actions git repository is not initialized for actionsRevision "${cleaned}".`)
  }
  const resolved = await tryResolveRef(actionsDir, cleaned)
  if (!resolved) {
    throw new Error(`Action revision "${cleaned}" not found in actions/.git. Commit and tag it in actions/ before referencing it.`)
  }
  return resolved
}

export async function resolveActionsRuntimeDir(botHomePath: string, revision?: string): Promise<string> {
  const actionsDir = botActionsDir(botHomePath)
  if (!revision || !revision.trim()) return actionsDir
  const commitHash = await resolveActionRevisionCommit(botHomePath, revision)
  return materializeGitRef(join(botHomePath, ACTIONS_RUNTIME_CACHE_DIR), actionsDir, 'revision', commitHash)
}

export async function resolveBehaviorRuntimeDir(botHomePath: string, mode: BotBehaviorMode): Promise<string> {
  const behaviorsDir = botBehaviorsDir(botHomePath)
  if (!isBehaviorRepoInitialized(behaviorsDir)) return behaviorsDir
  if (mode === 'default') {
    const upstream = await tryResolveRef(behaviorsDir, UPSTREAM_REF)
    if (upstream) return materializeRef(botHomePath, behaviorsDir, 'upstream', upstream)
    return behaviorsDir
  }
  const deployed = await tryResolveRef(behaviorsDir, DEPLOYED_REF)
  if (deployed) return materializeRef(botHomePath, behaviorsDir, 'deployed', deployed)
  return behaviorsDir
}

export async function resolveBehaviorRefDir(botHomePath: string, ref: BotBehaviorViewRef): Promise<string> {
  const behaviorsDir = botBehaviorsDir(botHomePath)
  if (ref.kind === 'draft' || !isBehaviorRepoInitialized(behaviorsDir)) return behaviorsDir
  if (ref.kind === 'default') {
    const upstream = await tryResolveRef(behaviorsDir, UPSTREAM_REF)
    if (upstream) return materializeRef(botHomePath, behaviorsDir, 'upstream', upstream)
    return behaviorsDir
  }
  if (!/^[a-f0-9]{7,40}$/i.test(ref.hash)) throw new Error('Invalid behavior commit hash')
  const resolved = await tryResolveRef(behaviorsDir, ref.hash)
  if (!resolved) throw new Error(`Behavior revision "${ref.hash}" not found.`)
  return materializeRef(botHomePath, behaviorsDir, 'revision', resolved)
}

export async function commitBehaviorRepo(
  behaviorsDir: string,
  message = 'Commit behaviors',
  verify?: (hash: string) => Promise<void>,
): Promise<{ commitHash: string; committed: boolean }> {
  if (!isBehaviorRepoInitialized(behaviorsDir)) {
    throw new Error('Behaviors git repository is not initialized.')
  }
  const commitMsg = message.trim() || 'Commit behaviors'
  const backend = await getBehaviorGitBackend()
  if (backend === 'system') {
    runSystemGit(behaviorsDir, ['add', '-A'])
    const hasStaged = runSystemGit(behaviorsDir, ['diff', '--cached', '--name-only']).length > 0
    let committed = false
    if (verify) {
      const parent = runSystemGit(behaviorsDir, ['rev-parse', MAIN_REF])
      const commitHash = hasStaged ? runSystemGit(behaviorsDir, ['commit-tree', runSystemGit(behaviorsDir, ['write-tree']), '-p', parent, '-m', commitMsg]) : parent
      await verify(commitHash)
      if (hasStaged) runSystemGit(behaviorsDir, ['update-ref', MAIN_REF, commitHash, parent])
      return {commitHash, committed:hasStaged}
    }
    if (hasStaged) {
      runSystemGit(behaviorsDir, ['commit', '-m', commitMsg])
      committed = true
    }
    const head = (await tryResolveRef(behaviorsDir, MAIN_REF)) ?? runSystemGit(behaviorsDir, ['rev-parse', 'HEAD'])
    return { commitHash: head, committed }
  }

  const hasChanges = await isoStageAll(behaviorsDir)
  if (verify) {
    const parent = await isoGit.resolveRef({fs, dir:behaviorsDir, ref:MAIN_REF})
    const commitHash = hasChanges ? await isoGit.commit({
      fs, dir:behaviorsDir, message:commitMsg, author:isoAuthor(), noUpdateBranch:true,
    }) : parent
    await verify(commitHash)
    if (hasChanges) {
      if (await tryResolveRef(behaviorsDir, MAIN_REF) !== parent) throw new Error('Draft changed during verification')
      await updateRef(behaviorsDir, MAIN_REF, commitHash)
    }
    return {commitHash, committed:hasChanges}
  }
  let committed = false
  if (hasChanges) {
    const author = isoAuthor()
    await isoGit.commit({
      fs,
      dir: behaviorsDir,
      message: commitMsg,
      author,
      committer: author,
    })
    committed = true
  }
  const head = (await tryResolveRef(behaviorsDir, MAIN_REF)) ?? (await tryResolveRef(behaviorsDir, 'HEAD')) ?? ''
  return { commitHash: head, committed }
}

export async function deployBehaviorRepo(
  behaviorsDir: string,
  message = 'Deploy behaviors',
): Promise<{ commitHash: string; committed: boolean }> {
  const result = await commitBehaviorRepo(behaviorsDir, message)
  await updateRef(behaviorsDir, DEPLOYED_REF, result.commitHash)
  return result
}

export async function rollbackBehaviorRepo(behaviorsDir: string, commitHash: string, assertActive?: () => void): Promise<{ deployedCommit: string }> {
  if (!isBehaviorRepoInitialized(behaviorsDir)) {
    throw new Error('Behaviors git repository is not initialized.')
  }
  const resolved = await tryResolveRef(behaviorsDir, commitHash)
  if (!resolved) throw new Error(`Behavior revision "${commitHash}" not found.`)
  assertActive?.()
  await updateRef(behaviorsDir, DEPLOYED_REF, resolved)
  return { deployedCommit: resolved }
}

export async function buildBehaviorRebasePrompt(behaviorsDir: string): Promise<string> {
  const backend = await getBehaviorGitBackend()
  const upstream = (await tryResolveRef(behaviorsDir, UPSTREAM_REF)) ?? 'upstream'
  const main = (await tryResolveRef(behaviorsDir, MAIN_REF)) ?? 'main'
  let mergeBase = ''
  if (upstream !== 'upstream' && main !== 'main') {
    if (backend === 'system') {
      try {
        mergeBase = runSystemGit(behaviorsDir, ['merge-base', main, upstream])
      } catch {
        mergeBase = ''
      }
    } else {
      try {
        const bases = await isoGit.findMergeBase({ fs, dir: behaviorsDir, oids: [main, upstream] })
        mergeBase = bases[0] ?? ''
      } catch {
        mergeBase = ''
      }
    }
  }
  let behindCount = 0
  if (upstream !== 'upstream' && main !== 'main') {
    if (backend === 'system') {
      behindCount = Number.parseInt(runSystemGit(behaviorsDir, ['rev-list', '--count', `${main}..${upstream}`]), 10) || 0
    } else {
      behindCount = await isoCountBehind(behaviorsDir, main, upstream)
    }
  }
  return [
    '<superone-behaviors-rebase>',
    `You are rebasing the custom bot behaviors repository at: ${behaviorsDir}`,
    'Goal: incorporate the latest SuperOne default behaviors from branch `upstream` into branch `main` while preserving the user\'s custom behaviors and pipeline edits.',
    mergeBase
      ? `Common ancestor (merge-base): ${mergeBase}`
      : 'No common ancestor was found between `main` and `upstream` (legacy imported behaviors). Inspect both branches carefully and merge them on top of `upstream`.',
    `Commits ahead on upstream: ${behindCount}`,
    'Steps:',
    '1. Check `git status` in the behaviors directory. If there are uncommitted draft edits, commit them to `main` first (e.g. `git add -A && git commit -m "Save draft before rebase"`).',
    '2. Run `git diff ' + (mergeBase ? `${mergeBase}..upstream` : 'main..upstream') + '` to understand what changed in SuperOne defaults, and `git diff ' + (mergeBase ? `${mergeBase}..main` : 'upstream..main') + '` to understand what the user customized.',
    '3. Rebase `main` onto `upstream` (`git rebase upstream`). If there are no common ancestors, use `git rebase --onto upstream --root main` or manually merge changes onto `upstream` with clear commits.',
    '4. Resolve any conflicts by preserving user customizations while adopting upstream improvements, updated `pipeline.json` schema (serial arrays + tail `{ "parallel": [...] }`, no fan-in), and updated `evolution` guide.',
    '5. Verify every `behaviors/<id>/index.test.ts` passes and `pipeline.json` is valid.',
    '6. IMPORTANT: Do NOT move the `deployed` branch/ref. Leave the rebased result on `main` as a draft so the user can review and click Deploy in the UI.',
    '</superone-behaviors-rebase>',
  ].join('\n')
}
