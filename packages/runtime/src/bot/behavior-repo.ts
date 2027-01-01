import fs, { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as isoGit from 'isomorphic-git'
import type {
  BotBehaviorCatalog,
  BotBehaviorMode,
  BotBehaviorReleaseLock,
  BotBehaviorReleaseMetadata,
  BotBehaviorRepoStatus,
  BotBehaviorRevision,
  BotBehaviorViewRef,
} from '@superone/shared/bot-program'
import {
  BOT_LOCK_FILE,
  BOT_RELEASE_METADATA_FILE,
  compareCodeUnits,
  computeCatalogDigest,
  computeFilesDigest,
  defaultBehaviorDeclaration,
  getBuiltinBehaviorCatalog,
} from './behavior-catalog'
import {
  DEFAULT_VERIFIED_REF,
  DEPLOYED_REF,
  MAIN_REF,
  RELEASE_REF_PREFIX,
  UPSTREAM_REF,
  checkoutMainForce,
  getBehaviorGitBackend,
  initRepo,
  isBehaviorRepoInitialized,
  isGeneratedBehaviorPath,
  isoAuthor,
  isoCountBehind,
  isoExportTreeToDir,
  isoStageAll,
  isoWriteNestedTree,
  readCommitFileText,
  readCommitFiles,
  readCommitInfo,
  runSystemGit,
  runSystemGitRaw,
  tryResolveRef,
  updateRef,
  withRepoRefLock,
} from './behavior-git-backend'
import { resolveBotPipeline } from './behavior-resolver'
import { BOT_PIPELINE_FILE, botActionsDir, botBehaviorsDir } from './behaviors'
import {
  ACTIONS_RUNTIME_CACHE_DIR,
  RUNTIME_CACHE_DIR,
  applyNonDestructiveTreeDiff,
  fileMapsByteEqual,
  materializeReadOnlySnapshot,
  readNonGeneratedDiskFiles,
  writeSnapshotFilesToDir,
} from './behavior-snapshot-cache'

export {
  getBehaviorGitBackend,
  isBehaviorRepoInitialized,
  readCommitFileText,
  readCommitFiles,
  setBehaviorGitBackendForTests,
  setBehaviorGitPathResolver,
  type BehaviorGitBackend,
} from './behavior-git-backend'
export { removeBehaviorTreeForce, snapshotRevision } from './behavior-snapshot-cache'

const inFlightBehaviorEnsure = new Map<string, Promise<{ behaviorsDir: string; upstreamCommit: string; mainCommit: string; deployedCommit: string }>>()
const inFlightActionsEnsure = new Map<string, Promise<{ actionsDir: string }>>()
const upstreamSyncCache = new Map<string, { digest: string; commit: string }>()
const upstreamCatalogCache = new Map<string, { catalogDigest: string; commit: string }>()

function hasNonGitEntries(dir: string): boolean {
  if (!existsSync(dir)) return false
  return readdirSync(dir).some((name) => name !== '.git')
}

async function syncUpstreamRef(behaviorsDir: string, files: Record<string, string>): Promise<string> {
  const filesDigest = computeFilesDigest(files)
  const prevCommit = await tryResolveRef(behaviorsDir, UPSTREAM_REF)
  const cached = upstreamSyncCache.get(behaviorsDir)
  if (cached && cached.digest === filesDigest && prevCommit && cached.commit === prevCommit) {
    return prevCommit
  }
  const backend = await getBehaviorGitBackend()
  if (backend === 'system') {
    const tmpDir = mkdtempSync(join(tmpdir(), 'superone-behaviors-upstream-'))
    const workTree = join(tmpDir, 'tree')
    const indexFile = join(tmpDir, 'index')
    try {
      mkdirSync(workTree, { recursive: true })
      writeSnapshotFilesToDir(workTree, files)
      runSystemGit(behaviorsDir, ['add', '-A'], { GIT_WORK_TREE: workTree, GIT_INDEX_FILE: indexFile })
      const treeHash = runSystemGit(behaviorsDir, ['write-tree'], { GIT_INDEX_FILE: indexFile })
      if (prevCommit) {
        const prevTree = runSystemGit(behaviorsDir, ['rev-parse', `${prevCommit}^{tree}`])
        if (prevTree === treeHash) {
          upstreamSyncCache.set(behaviorsDir, { digest: filesDigest, commit: prevCommit })
          return prevCommit
        }
      }
      const commitArgs = prevCommit
        ? ['commit-tree', treeHash, '-p', prevCommit, '-m', 'Update SuperOne default behaviors']
        : ['commit-tree', treeHash, '-m', 'Initial SuperOne default behaviors']
      const commitHash = runSystemGit(behaviorsDir, commitArgs)
      runSystemGit(behaviorsDir, ['update-ref', UPSTREAM_REF, commitHash])
      upstreamSyncCache.set(behaviorsDir, { digest: filesDigest, commit: commitHash })
      return commitHash
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  }
  const treeHash = await isoWriteNestedTree(behaviorsDir, files)
  if (prevCommit) {
    const prevTree = (await isoGit.readCommit({ fs, dir: behaviorsDir, oid: prevCommit })).commit.tree
    if (prevTree === treeHash) {
      upstreamSyncCache.set(behaviorsDir, { digest: filesDigest, commit: prevCommit })
      return prevCommit
    }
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
  upstreamSyncCache.set(behaviorsDir, { digest: filesDigest, commit: commitHash })
  return commitHash
}

export function defaultResolvedUpstreamFiles(catalog: BotBehaviorCatalog = getBuiltinBehaviorCatalog()): Record<string, string> {
  const resolved = resolveBotPipeline({ declaration: defaultBehaviorDeclaration(), catalog })
  if (!resolved.ok) {
    throw Object.assign(new Error(`Failed to resolve default upstream pipeline: ${resolved.error.message}`), {
      resolutionError: resolved.error,
    })
  }
  return resolved.value.files
}

export async function getBehaviorRefCommit(behaviorsDir: string, ref: string): Promise<string | null> {
  if (!isBehaviorRepoInitialized(behaviorsDir)) return null
  return tryResolveRef(behaviorsDir, ref)
}

export async function findBehaviorMergeBase(behaviorsDir: string, commitA: string, commitB: string): Promise<string | null> {
  if (!isBehaviorRepoInitialized(behaviorsDir)) return null
  const backend = await getBehaviorGitBackend()
  if (backend === 'system') {
    try {
      return runSystemGit(behaviorsDir, ['merge-base', commitA, commitB]) || null
    } catch {
      return null
    }
  }
  try {
    const bases = await isoGit.findMergeBase({ fs, dir: behaviorsDir, oids: [commitA, commitB] })
    return bases[0] ?? null
  } catch {
    return null
  }
}

async function readCommitReleaseMetadata(behaviorsDir: string, commitHash: string): Promise<BotBehaviorReleaseMetadata | null> {
  const raw = await readCommitFileText(behaviorsDir, commitHash, BOT_RELEASE_METADATA_FILE)
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as BotBehaviorReleaseMetadata
    return parsed && typeof parsed === 'object' && typeof parsed.origin === 'string' ? parsed : null
  } catch {
    return null
  }
}

async function readCommitLock(behaviorsDir: string, commitHash: string): Promise<BotBehaviorReleaseLock | null> {
  const raw = await readCommitFileText(behaviorsDir, commitHash, BOT_LOCK_FILE)
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as BotBehaviorReleaseLock
    return parsed && typeof parsed === 'object' && parsed.lockVersion === 1 ? parsed : null
  } catch {
    return null
  }
}

export async function createBehaviorSnapshotCommit(
  behaviorsDir: string,
  files: Record<string, string>,
  message: string,
  parents: string[] = [],
): Promise<string> {
  if (!isBehaviorRepoInitialized(behaviorsDir)) throw new Error('Behaviors git repository is not initialized.')
  const commitMsg = message.trim() || 'Snapshot behaviors'
  const uniqueParents = [...new Set(parents.filter((p) => typeof p === 'string' && /^[a-f0-9]{40}$/i.test(p)))]
  const backend = await getBehaviorGitBackend()
  if (backend === 'system') {
    const tmpDir = mkdtempSync(join(tmpdir(), 'superone-behaviors-snapshot-'))
    const workTree = join(tmpDir, 'tree')
    const indexFile = join(tmpDir, 'index')
    try {
      mkdirSync(workTree, { recursive: true })
      writeSnapshotFilesToDir(workTree, files)
      runSystemGit(behaviorsDir, ['add', '-A'], { GIT_WORK_TREE: workTree, GIT_INDEX_FILE: indexFile })
      const treeHash = runSystemGit(behaviorsDir, ['write-tree'], { GIT_INDEX_FILE: indexFile })
      const args = ['commit-tree', treeHash]
      for (const parent of uniqueParents) args.push('-p', parent)
      args.push('-m', commitMsg)
      return runSystemGit(behaviorsDir, args)
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  }
  const treeHash = await isoWriteNestedTree(behaviorsDir, files)
  const author = isoAuthor()
  return isoGit.writeCommit({
    fs,
    dir: behaviorsDir,
    commit: { tree: treeHash, parent: uniqueParents, author, committer: author, message: `${commitMsg}\n` },
  })
}

export async function pinBehaviorReleaseRef(behaviorsDir: string, commitHash: string): Promise<void> {
  const resolved = await tryResolveRef(behaviorsDir, commitHash)
  if (!resolved) throw new Error(`Behavior revision "${commitHash}" not found.`)
  await updateRef(behaviorsDir, `${RELEASE_REF_PREFIX}${resolved}`, resolved)
}

export async function setVerifiedDefaultRef(behaviorsDir: string, commitHash: string): Promise<void> {
  const resolved = await tryResolveRef(behaviorsDir, commitHash)
  if (!resolved) throw new Error(`Behavior revision "${commitHash}" not found.`)
  await pinBehaviorReleaseRef(behaviorsDir, resolved)
  await updateRef(behaviorsDir, DEFAULT_VERIFIED_REF, resolved)
}

export async function listPinnedReleaseRefs(behaviorsDir: string): Promise<string[]> {
  if (!isBehaviorRepoInitialized(behaviorsDir)) return []
  const backend = await getBehaviorGitBackend()
  if (backend === 'system') {
    try {
      const raw = runSystemGit(behaviorsDir, ['for-each-ref', '--format=%(objectname)', RELEASE_REF_PREFIX])
      return raw ? raw.split('\n').filter(Boolean) : []
    } catch {
      return []
    }
  }
  const refsDir = join(behaviorsDir, '.git', 'refs', 'superone', 'releases')
  if (!existsSync(refsDir)) return []
  const out: string[] = []
  for (const entry of readdirSync(refsDir, { withFileTypes: true })) {
    if (!entry.isFile()) continue
    const resolved = await tryResolveRef(behaviorsDir, `${RELEASE_REF_PREFIX}${entry.name}`)
    if (resolved) out.push(resolved)
  }
  return [...new Set(out)]
}

async function ensureBehaviorRepoInternal(
  botHomePath: string,
  templateFiles: Record<string, string> | undefined,
  catalog?: BotBehaviorCatalog,
): Promise<{ behaviorsDir: string; upstreamCommit: string; mainCommit: string; deployedCommit: string }> {
  const behaviorsDir = botBehaviorsDir(botHomePath)
  mkdirSync(behaviorsDir, { recursive: true })
  const isDefaultCatalogInit = templateFiles === undefined
  const activeCatalog = catalog ?? getBuiltinBehaviorCatalog()

  if (!isBehaviorRepoInitialized(behaviorsDir)) {
    const upstreamFiles = templateFiles ?? defaultResolvedUpstreamFiles(activeCatalog)
    const hadExistingFiles = hasNonGitEntries(behaviorsDir)
    await initRepo(behaviorsDir)
    const upstreamCommit = await syncUpstreamRef(behaviorsDir, upstreamFiles)
    if (isDefaultCatalogInit) {
      upstreamCatalogCache.set(behaviorsDir, { catalogDigest: computeCatalogDigest(activeCatalog), commit: upstreamCommit })
    }
    if (hadExistingFiles) {
      const committed = await commitBehaviorRepo(behaviorsDir, 'Import existing behaviors')
      if (committed.committed) {
        const tree = async (oid: string) => (await isoGit.readCommit({ fs, dir: behaviorsDir, oid })).commit.tree
        if ((await tree(committed.commitHash)) === (await tree(upstreamCommit))) {
          await updateRef(behaviorsDir, MAIN_REF, upstreamCommit)
        }
      } else {
        await updateRef(behaviorsDir, MAIN_REF, upstreamCommit)
        await checkoutMainForce(behaviorsDir)
      }
      const mainCommit = (await tryResolveRef(behaviorsDir, MAIN_REF)) ?? upstreamCommit
      await updateRef(behaviorsDir, DEPLOYED_REF, upstreamCommit)
      if (isDefaultCatalogInit) await setVerifiedDefaultRef(behaviorsDir, upstreamCommit)
      return { behaviorsDir, upstreamCommit, mainCommit, deployedCommit: upstreamCommit }
    }

    if (isDefaultCatalogInit) {
      const v2DraftCommit = await createBehaviorSnapshotCommit(
        behaviorsDir,
        { [BOT_PIPELINE_FILE]: `${JSON.stringify(defaultBehaviorDeclaration(), null, 2)}\n` },
        'Initial SuperOne default behaviors',
        [upstreamCommit],
      )
      await updateRef(behaviorsDir, MAIN_REF, v2DraftCommit)
      await checkoutMainForce(behaviorsDir)
      const initialMeta: BotBehaviorReleaseMetadata = {
        origin: 'initial',
        reason: 'Initial SuperOne default behaviors',
        sourceCommit: v2DraftCommit,
        baseVersion: activeCatalog.bases[0]?.version ?? '1.0.0',
        changedSummary: 'Initial official default release',
        createdAt: new Date().toISOString(),
      }
      const initialReleaseCommit = await createBehaviorSnapshotCommit(
        behaviorsDir,
        { ...upstreamFiles, [BOT_RELEASE_METADATA_FILE]: `${JSON.stringify(initialMeta, null, 2)}\n` },
        'Initial SuperOne default behaviors',
        [upstreamCommit],
      )
      await updateRef(behaviorsDir, DEPLOYED_REF, initialReleaseCommit)
      await pinBehaviorReleaseRef(behaviorsDir, initialReleaseCommit)
      await setVerifiedDefaultRef(behaviorsDir, upstreamCommit)
      return { behaviorsDir, upstreamCommit, mainCommit: v2DraftCommit, deployedCommit: initialReleaseCommit }
    }

    await updateRef(behaviorsDir, MAIN_REF, upstreamCommit)
    await checkoutMainForce(behaviorsDir)
    const mainCommit = (await tryResolveRef(behaviorsDir, MAIN_REF)) ?? upstreamCommit
    await updateRef(behaviorsDir, DEPLOYED_REF, upstreamCommit)
    await pinBehaviorReleaseRef(behaviorsDir, upstreamCommit)
    return { behaviorsDir, upstreamCommit, mainCommit, deployedCommit: upstreamCommit }
  }

  const prevUpstream = await tryResolveRef(behaviorsDir, UPSTREAM_REF)
  let upstreamCommit: string
  if (isDefaultCatalogInit) {
    const catalogDigest = computeCatalogDigest(activeCatalog)
    const cached = upstreamCatalogCache.get(behaviorsDir)
    if (cached && cached.catalogDigest === catalogDigest && prevUpstream && cached.commit === prevUpstream) {
      upstreamCommit = prevUpstream
    } else {
      const upstreamFiles = defaultResolvedUpstreamFiles(activeCatalog)
      upstreamCommit = await syncUpstreamRef(behaviorsDir, upstreamFiles)
      upstreamCatalogCache.set(behaviorsDir, { catalogDigest, commit: upstreamCommit })
    }
  } else {
    upstreamCommit = await syncUpstreamRef(behaviorsDir, templateFiles)
  }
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
  if (isDefaultCatalogInit && !(await tryResolveRef(behaviorsDir, DEFAULT_VERIFIED_REF))) {
    const safeBaseline = prevUpstream ?? deployedCommit
    if (safeBaseline) await setVerifiedDefaultRef(behaviorsDir, safeBaseline)
  }
  return { behaviorsDir, upstreamCommit, mainCommit, deployedCommit }
}

export async function ensureBehaviorRepo(
  botHomePath: string,
  templateFiles?: Record<string, string>,
  catalog?: BotBehaviorCatalog,
): Promise<{ behaviorsDir: string; upstreamCommit: string; mainCommit: string; deployedCommit: string }> {
  const key = botBehaviorsDir(botHomePath)
  const existing = inFlightBehaviorEnsure.get(key)
  if (existing) return existing
  const promise = ensureBehaviorRepoInternal(botHomePath, templateFiles, catalog).finally(() => {
    if (inFlightBehaviorEnsure.get(key) === promise) inFlightBehaviorEnsure.delete(key)
  })
  inFlightBehaviorEnsure.set(key, promise)
  return promise
}

async function listReachableRevisions(
  behaviorsDir: string,
  deployedCommit: string | null,
  mainCommit: string | null,
): Promise<BotBehaviorRevision[]> {
  interface RawRev {
    hash: string
    shortHash: string
    message: string
    createdAt: string
    timestamp: number
    order: number
    meta: BotBehaviorReleaseMetadata | null
  }
  const mainOrder = new Map<string, RawRev>()
  if (mainCommit) {
    const backend = await getBehaviorGitBackend()
    if (backend === 'system') {
      const raw = runSystemGit(behaviorsDir, ['log', mainCommit, '--format=%H%x1f%h%x1f%s%x1f%cI%x1f%ct', '-n', '50'])
      const lines = raw ? raw.split('\n').filter(Boolean) : []
      for (let index = 0; index < lines.length; index += 1) {
        const [hash, shortHash, message, createdAt, ts] = lines[index]!.split('\x1f')
        if (!hash) continue
        mainOrder.set(hash, {
          hash,
          shortHash: shortHash ?? hash.slice(0, 7),
          message: message ?? '',
          createdAt: createdAt ?? '',
          timestamp: Number.parseInt(ts ?? '0', 10) || 0,
          order: index,
          meta: null,
        })
      }
    } else {
      const commits = await isoGit.log({ fs, dir: behaviorsDir, ref: mainCommit, depth: 50 })
      for (let index = 0; index < commits.length; index += 1) {
        const entry = commits[index]!
        mainOrder.set(entry.oid, {
          hash: entry.oid,
          shortHash: entry.oid.slice(0, 7),
          message: (entry.commit.message.split('\n')[0] ?? '').trim(),
          createdAt: new Date(entry.commit.committer.timestamp * 1000).toISOString(),
          timestamp: entry.commit.committer.timestamp,
          order: index,
          meta: null,
        })
      }
    }
  }

  const upstreamCommit = await tryResolveRef(behaviorsDir, UPSTREAM_REF)
  const pinnedHashes = await listPinnedReleaseRefs(behaviorsDir)
  const extraHashes = new Set<string>(pinnedHashes)
  if (deployedCommit) extraHashes.add(deployedCommit)

  const extraRevs: RawRev[] = []
  const replacedDraftCommits = new Map<string, RawRev>()
  for (const hash of extraHashes) {
    if (mainOrder.has(hash)) {
      const existing = mainOrder.get(hash)!
      existing.meta = await readCommitReleaseMetadata(behaviorsDir, hash)
      continue
    }
    const info = await readCommitInfo(behaviorsDir, hash)
    if (!info) continue
    const meta = await readCommitReleaseMetadata(behaviorsDir, hash)
    if (!meta && hash === upstreamCommit && hash !== deployedCommit) continue
    const rev: RawRev = { ...info, order: Number.MAX_SAFE_INTEGER, meta }
    if (
      meta &&
      meta.origin !== 'auto_update' &&
      meta.origin !== 'restore_default' &&
      meta.origin !== 'migration' &&
      meta.sourceCommit &&
      mainOrder.has(meta.sourceCommit)
    ) {
      const prev = replacedDraftCommits.get(meta.sourceCommit)
      if (!prev || hash === deployedCommit || rev.timestamp >= prev.timestamp) {
        replacedDraftCommits.set(meta.sourceCommit, rev)
      }
    } else {
      extraRevs.push(rev)
    }
  }

  const combined: Array<{ rev: RawRev; representsMainHead: boolean }> = []
  for (const [hash, draftRev] of mainOrder.entries()) {
    const replacement = replacedDraftCommits.get(hash)
    if (replacement) {
      combined.push({
        rev: replacement,
        representsMainHead: Boolean(mainCommit && hash === mainCommit),
      })
    } else if (hash === upstreamCommit && replacedDraftCommits.size > 0 && hash !== deployedCommit) {
      continue
    } else {
      combined.push({ rev: draftRev, representsMainHead: Boolean(mainCommit && hash === mainCommit) })
    }
  }
  for (const extra of extraRevs) {
    const representsMainHead = Boolean(
      mainCommit &&
        (extra.hash === mainCommit || (extra.meta?.sourceCommit === mainCommit && extra.hash === deployedCommit)),
    )
    combined.push({ rev: extra, representsMainHead })
  }

  combined.sort((a, b) => {
    if (a.rev.order !== Number.MAX_SAFE_INTEGER && b.rev.order !== Number.MAX_SAFE_INTEGER) return a.rev.order - b.rev.order
    if (b.rev.timestamp !== a.rev.timestamp) return b.rev.timestamp - a.rev.timestamp
    if (a.rev.hash === deployedCommit) return -1
    if (b.rev.hash === deployedCommit) return 1
    return compareCodeUnits(a.rev.hash, b.rev.hash)
  })

  return combined.map(({ rev, representsMainHead }, index) => ({
    hash: rev.hash,
    shortHash: rev.shortHash,
    label: `v${combined.length - index}`,
    message: rev.message,
    createdAt: rev.createdAt,
    isDeployed: Boolean(deployedCommit && rev.hash === deployedCommit),
    isHead: representsMainHead || Boolean(mainCommit && rev.hash === mainCommit),
    ...(rev.meta?.origin ? { origin: rev.meta.origin } : {}),
    ...(rev.meta?.reason ? { reason: rev.meta.reason } : {}),
    ...(rev.meta?.baseVersion !== undefined ? { baseVersion: rev.meta.baseVersion } : {}),
    ...(rev.meta?.changedSummary ? { changedSummary: rev.meta.changedSummary } : {}),
  }))
}

export async function isBehaviorDraftDirty(behaviorsDir: string): Promise<boolean> {
  if (!isBehaviorRepoInitialized(behaviorsDir)) return false
  const backend = await getBehaviorGitBackend()
  if (backend === 'system') {
    const raw = runSystemGitRaw(behaviorsDir, ['status', '--porcelain', '-uall']).toString('utf8')
    if (!raw) return false
    return raw
      .split('\n')
      .filter((line) => line.length >= 4)
      .some((line) => !isGeneratedBehaviorPath(line.slice(3).trim().replace(/^"|"$/g, '')))
  }
  const matrix = await isoGit.statusMatrix({ fs, dir: behaviorsDir })
  return matrix.some(([filepath, headStatus, workdirStatus, stageStatus]) => {
    if (isGeneratedBehaviorPath(filepath)) return false
    return headStatus !== workdirStatus || headStatus !== stageStatus
  })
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
      runningRevision: null,
      sourceBaselineCommit: null,
    }
  }
  const backend = await getBehaviorGitBackend()
  const upstreamCommit = await tryResolveRef(behaviorsDir, UPSTREAM_REF)
  const verifiedDefault = await tryResolveRef(behaviorsDir, DEFAULT_VERIFIED_REF)
  const mainCommit = await tryResolveRef(behaviorsDir, MAIN_REF)
  const deployedCommit = await tryResolveRef(behaviorsDir, DEPLOYED_REF)
  const runningRevision = mode === 'default' ? (verifiedDefault ?? upstreamCommit) : deployedCommit
  const dirty = await isBehaviorDraftDirty(behaviorsDir)

  const deployedMeta = deployedCommit ? await readCommitReleaseMetadata(behaviorsDir, deployedCommit) : null
  const activeLock = runningRevision ? await readCommitLock(behaviorsDir, runningRevision) : null
  const sourceBaselineCommit = deployedMeta?.sourceCommit ?? activeLock?.sourceCommit ?? deployedCommit
  const undeployedChanges = dirty || Boolean(mainCommit && sourceBaselineCommit && mainCommit !== sourceBaselineCommit)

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
    revisions: await listReachableRevisions(behaviorsDir, deployedCommit, mainCommit),
    runningRevision,
    sourceBaselineCommit,
    baseId: activeLock?.base?.id ?? null,
    baseVersion: activeLock?.base?.version ?? null,
    baseSelector: activeLock?.base?.selector ?? null,
    ...(activeLock?.blockedUpgrades?.length ? { blockedUpgrades: activeLock.blockedUpgrades } : {}),
  }
}

async function materializeGitRef(
  cacheRoot: string,
  repoDir: string,
  refName: 'upstream' | 'deployed' | 'revision',
  commitHash: string,
): Promise<string> {
  return materializeReadOnlySnapshot(cacheRoot, refName, commitHash, async (workDir, tmpDir) => {
    const backend = await getBehaviorGitBackend()
    if (backend === 'system') {
      const tmpIndex = join(tmpDir, '.git-index')
      runSystemGit(repoDir, ['read-tree', commitHash], { GIT_INDEX_FILE: tmpIndex })
      runSystemGit(repoDir, ['checkout-index', '-a', '-f'], { GIT_INDEX_FILE: tmpIndex, GIT_WORK_TREE: workDir })
    } else {
      await isoExportTreeToDir(repoDir, commitHash, workDir)
    }
  })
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
  if (!isActionsRepoInitialized(actionsDir)) await initRepo(actionsDir)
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
  if (!cleaned || cleaned.startsWith('-') || /\s/.test(cleaned)) throw new Error(`Invalid actionsRevision "${revision}".`)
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
    const verifiedDefault = await tryResolveRef(behaviorsDir, DEFAULT_VERIFIED_REF)
    if (verifiedDefault) return materializeRef(botHomePath, behaviorsDir, 'upstream', verifiedDefault)
    const deployed = await tryResolveRef(behaviorsDir, DEPLOYED_REF)
    if (deployed) return materializeRef(botHomePath, behaviorsDir, 'deployed', deployed)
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

export async function stageBehaviorDraftCommit(
  behaviorsDir: string,
  message = 'Commit behaviors',
  extraFiles?: Record<string, string>,
): Promise<{ commitHash: string; parent: string | null; hasChanges: boolean }> {
  if (!isBehaviorRepoInitialized(behaviorsDir)) throw new Error('Behaviors git repository is not initialized.')
  const commitMsg = message.trim() || 'Commit behaviors'
  const parent = await tryResolveRef(behaviorsDir, MAIN_REF)
  const files: Record<string, string> = {}
  const walk = (dir: string, prefix: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === '.git' || entry.name === 'node_modules') continue
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name
      if (isGeneratedBehaviorPath(rel)) continue
      const abs = join(dir, entry.name)
      if (entry.isDirectory()) walk(abs, rel)
      else if (entry.isFile()) files[rel] = fs.readFileSync(abs, 'utf8')
    }
  }
  walk(behaviorsDir, '')
  if (extraFiles) {
    for (const [rel, content] of Object.entries(extraFiles)) files[rel] = content
  }

  const backend = await getBehaviorGitBackend()
  if (backend === 'system') {
    const tmpDir = mkdtempSync(join(tmpdir(), 'superone-behaviors-stage-'))
    const workTree = join(tmpDir, 'tree')
    const indexFile = join(tmpDir, 'index')
    try {
      mkdirSync(workTree, { recursive: true })
      writeSnapshotFilesToDir(workTree, files)
      runSystemGit(behaviorsDir, ['add', '-A'], { GIT_WORK_TREE: workTree, GIT_INDEX_FILE: indexFile })
      const treeHash = runSystemGit(behaviorsDir, ['write-tree'], { GIT_INDEX_FILE: indexFile })
      if (parent) {
        const parentTree = runSystemGit(behaviorsDir, ['rev-parse', `${parent}^{tree}`])
        if (parentTree === treeHash) return { commitHash: parent, parent, hasChanges: false }
      }
      const args = ['commit-tree', treeHash]
      if (parent) args.push('-p', parent)
      args.push('-m', commitMsg)
      return { commitHash: runSystemGit(behaviorsDir, args), parent, hasChanges: true }
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  }

  const treeHash = await isoWriteNestedTree(behaviorsDir, files)
  if (parent) {
    const parentTree = (await isoGit.readCommit({ fs, dir: behaviorsDir, oid: parent })).commit.tree
    if (parentTree === treeHash) return { commitHash: parent, parent, hasChanges: false }
  }
  const author = isoAuthor()
  const commitHash = await isoGit.writeCommit({
    fs,
    dir: behaviorsDir,
    commit: { tree: treeHash, parent: parent ? [parent] : [], author, committer: author, message: `${commitMsg}\n` },
  })
  return { commitHash, parent, hasChanges: true }
}

async function filterNonGeneratedCommitFiles(behaviorsDir: string, commitHash: string): Promise<Record<string, string>> {
  const all = await readCommitFiles(behaviorsDir, commitHash)
  const out: Record<string, string> = {}
  for (const [relPath, content] of Object.entries(all)) {
    if (!isGeneratedBehaviorPath(relPath)) out[relPath] = content
  }
  return out
}

export async function syncCleanDraftToCommit(behaviorsDir: string, commitHash: string, expectedMain: string): Promise<void> {
  await withRepoRefLock(behaviorsDir, async () => {
    if (await isBehaviorDraftDirty(behaviorsDir)) throw new Error('Draft working tree is dirty.')
    const currentMain = await tryResolveRef(behaviorsDir, MAIN_REF)
    if (currentMain !== expectedMain) throw new Error('Draft changed concurrently.')
    const prevFiles = await filterNonGeneratedCommitFiles(behaviorsDir, expectedMain)
    const diskFiles = readNonGeneratedDiskFiles(behaviorsDir, isGeneratedBehaviorPath)
    if (!fileMapsByteEqual(diskFiles, prevFiles)) {
      throw new Error('Draft working tree changed during verification')
    }
    const nextFiles = await filterNonGeneratedCommitFiles(behaviorsDir, commitHash)
    const backend = await getBehaviorGitBackend()
    if (backend === 'system') {
      runSystemGit(behaviorsDir, ['update-ref', MAIN_REF, commitHash, expectedMain])
    } else {
      await updateRef(behaviorsDir, MAIN_REF, commitHash)
    }
    let rollbackFiles: (() => void) | null = null
    try {
      const diff = applyNonDestructiveTreeDiff(behaviorsDir, prevFiles, nextFiles)
      rollbackFiles = diff.rollback
      if (backend === 'system') {
        runSystemGit(behaviorsDir, ['reset', '--mixed', commitHash])
      } else {
        await isoStageAll(behaviorsDir, true)
      }
    } catch (err) {
      rollbackFiles?.()
      if (backend === 'system') {
        try {
          runSystemGit(behaviorsDir, ['update-ref', MAIN_REF, expectedMain])
          runSystemGit(behaviorsDir, ['reset', '--mixed', expectedMain])
        } catch {
          void 0
        }
      } else {
        await updateRef(behaviorsDir, MAIN_REF, expectedMain).catch(() => {})
        await isoStageAll(behaviorsDir, true).catch(() => {})
      }
      throw err
    }
  })
}

export async function activateBehaviorReleaseRefs(
  behaviorsDir: string,
  options: {
    deployedCommit: string
    expectedDeployed?: string | null
    mainCommit?: string
    expectedMain?: string | null
    syncWorkingTree?: boolean
    assertActive?: () => void
  },
): Promise<{ deployedCommit: string; mainCommit?: string }> {
  return withRepoRefLock(behaviorsDir, async () => {
    if (!isBehaviorRepoInitialized(behaviorsDir)) throw new Error('Behaviors git repository is not initialized.')
    const resolvedDeployed = await tryResolveRef(behaviorsDir, options.deployedCommit)
    if (!resolvedDeployed) throw new Error(`Behavior revision "${options.deployedCommit}" not found.`)
    const resolvedMain = options.mainCommit ? await tryResolveRef(behaviorsDir, options.mainCommit) : null
    if (options.mainCommit && !resolvedMain) throw new Error(`Behavior revision "${options.mainCommit}" not found.`)

    await pinBehaviorReleaseRef(behaviorsDir, resolvedDeployed)

    const currentDeployed = await tryResolveRef(behaviorsDir, DEPLOYED_REF)
    if (options.expectedDeployed !== undefined && currentDeployed !== options.expectedDeployed) {
      throw new Error('Concurrent deployment detected; stale release candidate aborted.')
    }
    const currentMain = await tryResolveRef(behaviorsDir, MAIN_REF)
    if (options.expectedMain !== undefined && currentMain !== options.expectedMain) {
      throw new Error('Draft changed during verification')
    }

    let prevMainFiles: Record<string, string> | null = null
    let nextMainFiles: Record<string, string> | null = null
    if (resolvedMain && options.syncWorkingTree) {
      if (await isBehaviorDraftDirty(behaviorsDir)) {
        throw new Error('Draft working tree changed during verification')
      }
      if (!currentMain) {
        throw new Error('Draft working tree baseline missing during verification')
      }
      prevMainFiles = await filterNonGeneratedCommitFiles(behaviorsDir, currentMain)
      const diskFiles = readNonGeneratedDiskFiles(behaviorsDir, isGeneratedBehaviorPath)
      if (!fileMapsByteEqual(diskFiles, prevMainFiles)) {
        throw new Error('Draft working tree changed during verification')
      }
      nextMainFiles = await filterNonGeneratedCommitFiles(behaviorsDir, resolvedMain)
    }

    options.assertActive?.()

    const backend = await getBehaviorGitBackend()
    if (backend === 'system') {
      const tx: string[] = ['start']
      if (resolvedMain) {
        tx.push(options.expectedMain ? `update ${MAIN_REF} ${resolvedMain} ${options.expectedMain}` : `update ${MAIN_REF} ${resolvedMain}`)
      } else if (options.expectedMain) {
        tx.push(`verify ${MAIN_REF} ${options.expectedMain}`)
      }
      tx.push(options.expectedDeployed ? `update ${DEPLOYED_REF} ${resolvedDeployed} ${options.expectedDeployed}` : `update ${DEPLOYED_REF} ${resolvedDeployed}`)
      tx.push('prepare', 'commit')
      runSystemGit(behaviorsDir, ['update-ref', '--stdin'], undefined, `${tx.join('\n')}\n`)
    } else {
      if (resolvedMain) await updateRef(behaviorsDir, MAIN_REF, resolvedMain)
      try {
        await updateRef(behaviorsDir, DEPLOYED_REF, resolvedDeployed)
      } catch (err) {
        if (resolvedMain && currentMain) await updateRef(behaviorsDir, MAIN_REF, currentMain).catch(() => {})
        throw err
      }
    }

    if (resolvedMain && options.syncWorkingTree && prevMainFiles && nextMainFiles) {
      let rollbackFiles: (() => void) | null = null
      try {
        const diff = applyNonDestructiveTreeDiff(behaviorsDir, prevMainFiles, nextMainFiles)
        rollbackFiles = diff.rollback
        if (backend === 'system') {
          runSystemGit(behaviorsDir, ['reset', '--mixed', resolvedMain])
        } else {
          await isoStageAll(behaviorsDir, true)
        }
      } catch (err) {
        rollbackFiles?.()
        if (backend === 'system') {
          try {
            const revertTx: string[] = ['start']
            if (currentMain) revertTx.push(`update ${MAIN_REF} ${currentMain}`)
            if (currentDeployed) revertTx.push(`update ${DEPLOYED_REF} ${currentDeployed}`)
            revertTx.push('prepare', 'commit')
            runSystemGit(behaviorsDir, ['update-ref', '--stdin'], undefined, `${revertTx.join('\n')}\n`)
            if (currentMain) runSystemGit(behaviorsDir, ['reset', '--mixed', currentMain])
          } catch {
            void 0
          }
        } else {
          if (currentMain) await updateRef(behaviorsDir, MAIN_REF, currentMain).catch(() => {})
          if (currentDeployed) await updateRef(behaviorsDir, DEPLOYED_REF, currentDeployed).catch(() => {})
          await isoStageAll(behaviorsDir, true).catch(() => {})
        }
        throw err
      }
    } else if (resolvedMain && backend === 'system') {
      runSystemGit(behaviorsDir, ['reset', '--mixed', resolvedMain])
    } else if (resolvedMain) {
      await isoStageAll(behaviorsDir, true).catch(() => {})
    }

    return { deployedCommit: resolvedDeployed, ...(resolvedMain ? { mainCommit: resolvedMain } : {}) }
  })
}

export async function commitBehaviorRepo(
  behaviorsDir: string,
  message = 'Commit behaviors',
  verify?: (hash: string) => Promise<void>,
  extraFiles?: Record<string, string>,
): Promise<{ commitHash: string; committed: boolean }> {
  if (!isBehaviorRepoInitialized(behaviorsDir)) throw new Error('Behaviors git repository is not initialized.')
  const staged = await stageBehaviorDraftCommit(behaviorsDir, message, extraFiles)
  if (verify) await verify(staged.commitHash)
  if (!staged.hasChanges) return { commitHash: staged.commitHash, committed: false }
  await withRepoRefLock(behaviorsDir, async () => {
    const currentMain = await tryResolveRef(behaviorsDir, MAIN_REF)
    if (staged.parent && currentMain !== staged.parent) throw new Error('Draft changed during verification')
    const backend = await getBehaviorGitBackend()
    if (backend === 'system') {
      if (staged.parent) runSystemGit(behaviorsDir, ['update-ref', MAIN_REF, staged.commitHash, staged.parent])
      else runSystemGit(behaviorsDir, ['update-ref', MAIN_REF, staged.commitHash])
      runSystemGit(behaviorsDir, ['reset', '--mixed', staged.commitHash])
    } else {
      await updateRef(behaviorsDir, MAIN_REF, staged.commitHash)
      await isoStageAll(behaviorsDir, true).catch(() => {})
    }
  })
  return { commitHash: staged.commitHash, committed: true }
}

export async function deployBehaviorRepo(
  behaviorsDir: string,
  message = 'Deploy behaviors',
): Promise<{ commitHash: string; committed: boolean }> {
  const result = await commitBehaviorRepo(behaviorsDir, message)
  await activateBehaviorReleaseRefs(behaviorsDir, { deployedCommit: result.commitHash })
  return result
}

export async function updateBehaviorDeployedRef(
  behaviorsDir: string,
  commitHash: string,
  options?: { expectedDeployed?: string | null; assertActive?: () => void },
): Promise<{ deployedCommit: string }> {
  const res = await activateBehaviorReleaseRefs(behaviorsDir, {
    deployedCommit: commitHash,
    expectedDeployed: options?.expectedDeployed,
    assertActive: options?.assertActive,
  })
  return { deployedCommit: res.deployedCommit }
}

export async function rollbackBehaviorRepo(behaviorsDir: string, commitHash: string, assertActive?: () => void): Promise<{ deployedCommit: string }> {
  return updateBehaviorDeployedRef(behaviorsDir, commitHash, { assertActive })
}

export async function buildBehaviorRebasePrompt(behaviorsDir: string): Promise<string> {
  const backend = await getBehaviorGitBackend()
  const upstream = (await tryResolveRef(behaviorsDir, UPSTREAM_REF)) ?? 'upstream'
  const main = (await tryResolveRef(behaviorsDir, MAIN_REF)) ?? 'main'
  const mergeBase = upstream !== 'upstream' && main !== 'main' ? (await findBehaviorMergeBase(behaviorsDir, main, upstream)) ?? '' : ''
  let behindCount = 0
  if (upstream !== 'upstream' && main !== 'main') {
    if (backend === 'system') behindCount = Number.parseInt(runSystemGit(behaviorsDir, ['rev-list', '--count', `${main}..${upstream}`]), 10) || 0
    else behindCount = await isoCountBehind(behaviorsDir, main, upstream)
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
