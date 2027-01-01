import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve, sep } from 'node:path'
import {
  BOT_BEHAVIOR_EVENT_BY_TYPE,
  flattenPipelineNodes,
  isPipelineDeclaration,
  type BotBehaviorCatalog,
  type BotBehaviorChangeOrigin,
  type BotBehaviorReleaseLock,
  type BotBehaviorReleaseMetadata,
  type BotBehaviorTestFileResult,
  type BotBehaviorUserConstraint,
  type BotPipelineInput,
  type BotPipelineManifest,
} from '@superone/shared/bot-program'
import {
  BOT_ACTION_SNAPSHOTS_DIR,
  BOT_DECLARATION_FILE,
  BOT_LOCK_FILE,
  BOT_PIPELINE_EVENTS,
  BOT_PIPELINE_FILE,
  BOT_RELEASE_METADATA_FILE,
  behaviorEntryPath,
  botActionsDir,
  botBehaviorsDir,
  checkBotScript,
  checkLockConstraints,
  compareCodeUnits,
  commitBehaviorRepo,
  computeActionSnapshotFilesDigest,
  computeFilesDigest,
  computePipelineDigest,
  createBehaviorSnapshotCommit,
  defaultBehaviorDeclaration,
  dryRunBehaviorPipeline,
  extractExtraBehaviorFilesFromMap,
  extractRetainedCatalogFromLock,
  getBuiltinBehaviorCatalog,
  isTestFileName,
  listScriptEntries,
  readCommitFiles,
  readExtraBehaviorFiles,
  readLocalBehaviorFiles,
  readPipelineInput,
  readPipelineManifest,
  readSnapshotLock,
  resolveActionsRuntimeDir,
  resolveBehaviorEventView,
  resolveBehaviorRefDir,
  resolveBotPipeline,
  runBehaviorTestFiles,
  validatePipelineDeclaration,
  validatePipelineManifest,
} from '@superone/runtime/bot'

const releaseDir = BOT_ACTION_SNAPSHOTS_DIR

export function releasedActions(dir: string, revision?: string) {
  const key = revision ? createHash('sha256').update(revision).digest('hex') : 'default'
  const path = join(dir, releaseDir, key)
  if (revision && !existsSync(path)) throw new Error(`Action revision "${revision}" was not included in this release`)
  return path
}

export function resolveActionPath(actionsDir: string, name: string): { actionName: string; absPath: string } {
  const cleaned = name.trim().replace(/\\/g, '/')
  if (!cleaned || cleaned.includes('..') || cleaned.includes('/') || basename(cleaned) !== cleaned) {
    throw Object.assign(new Error(`Invalid action name: ${name}`), { code: 'invalid_argument' })
  }
  const file = /\.(ts|mts|cts|js|mjs|cjs)$/i.test(cleaned) ? cleaned : `${cleaned}.ts`
  const absPath = resolve(join(actionsDir, file))
  const root = resolve(actionsDir)
  if (!absPath.startsWith(`${root}${sep}`)) {
    throw Object.assign(new Error(`Action path escapes actions directory: ${name}`), { code: 'invalid_argument' })
  }
  if (isTestFileName(file) || !existsSync(absPath) || !lstatSync(absPath).isFile()) {
    throw Object.assign(new Error(`Action not found: actions/${file}`), { code: 'not_found' })
  }
  return { actionName: file.replace(/\.(ts|mts|cts|js|mjs|cjs)$/i, ''), absPath }
}

function scripts(dir: string, prefix = '', out = new Map<string, string>()) {
  if (!existsSync(dir)) return out
  if (lstatSync(dir).isSymbolicLink()) throw new Error('Unsupported program directory link')
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue
    const path = join(dir, entry.name)
    const file = join(prefix, entry.name)
    if (entry.isSymbolicLink()) throw new Error(`Unsupported program link: ${file}`)
    if (entry.isDirectory()) scripts(path, file, out)
    if (entry.isFile() && /\.[cm]?[jt]s$/i.test(file)) out.set(file.replace(/\\/g, '/'), readFileSync(path, 'utf8'))
  }
  return out
}

export function actionsChanged(home: string, deployedDir?: string) {
  const draft = scripts(botActionsDir(home))
  const saved = scripts(releasedActions(deployedDir ?? botBehaviorsDir(home)))
  return saved.size !== draft.size || [...draft].some(([file, source]) => saved.get(file) !== source)
}

function collectActionPinsFromResolved(
  effectivePipeline: BotPipelineManifest,
  resolvedFiles: Record<string, string>,
): Set<string> {
  const pins = new Set<string>()
  const tmp = mkdtempSync(join(tmpdir(), 'superone-action-pins-'))
  try {
    for (const [relPath, content] of Object.entries(resolvedFiles)) {
      const abs = join(tmp, relPath)
      mkdirSync(dirname(abs), { recursive: true })
      writeFileSync(abs, content, 'utf8')
    }
    for (const type of BOT_PIPELINE_EVENTS) {
      for (const node of flattenPipelineNodes(effectivePipeline[type] ?? [])) {
        if (node.enabled === false) continue
        const view = resolveBehaviorEventView(tmp, node.id, type)
        if (view.actionsRevision) pins.add(view.actionsRevision)
        for (const match of view.source?.matchAll(/\brevision\s*:\s*['"]([^'"]+)['"]/g) ?? []) {
          if (match[1]) pins.add(match[1])
        }
      }
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
  return pins
}

function extractActionsFromCommitFiles(files: Record<string, string>): Map<string, Map<string, string>> {
  const versions = new Map<string, Map<string, string>>()
  const prefix = `${releaseDir}/`
  for (const [relPath, content] of Object.entries(files)) {
    if (!relPath.startsWith(prefix)) continue
    const rest = relPath.slice(prefix.length)
    const slash = rest.indexOf('/')
    if (slash <= 0) continue
    const key = rest.slice(0, slash)
    const file = rest.slice(slash + 1)
    if (!/^(default|[a-f0-9]{64})$/.test(key) || !file) continue
    let bucket = versions.get(key)
    if (!bucket) {
      bucket = new Map<string, string>()
      versions.set(key, bucket)
    }
    bucket.set(file, content)
  }
  return versions
}

async function collectDraftActionsSnapshots(
  home: string,
  effectivePipeline: BotPipelineManifest,
  resolvedFiles: Record<string, string>,
  fallbackSnapshots?: Map<string, Map<string, string>>,
): Promise<Map<string, Map<string, string>>> {
  const dir = botBehaviorsDir(home)
  const versions = new Map<string, Map<string, string>>()
  const current = scripts(botActionsDir(home))
  if (current.size > 0) {
    versions.set('default', current)
  }
  const pins = collectActionPinsFromResolved(effectivePipeline, resolvedFiles)
  for (const pin of pins) {
    const key = createHash('sha256').update(pin).digest('hex')
    let files: Map<string, string> | null = null
    try {
      const sourceDir = await resolveActionsRuntimeDir(home, pin)
      files = scripts(sourceDir)
    } catch (error) {
      const localFallback = join(dir, releaseDir, key)
      if (existsSync(localFallback)) {
        files = scripts(localFallback)
      } else if (fallbackSnapshots?.has(key)) {
        files = new Map(fallbackSnapshots.get(key)!)
      } else {
        throw error
      }
    }
    versions.set(key, files)
  }
  return versions
}

function computeActionsDigest(versions: Map<string, Map<string, string>>): string {
  const flat: Record<string, string> = {}
  for (const [key, files] of versions.entries()) {
    for (const [file, content] of files.entries()) {
      flat[`${key}/${file}`] = content
    }
  }
  return computeActionSnapshotFilesDigest(flat)
}

function attachActionsToFiles(
  files: Record<string, string>,
  versions: Map<string, Map<string, string>>,
): Record<string, string> {
  const out = { ...files }
  for (const [key, bucket] of versions.entries()) {
    for (const [file, content] of bucket.entries()) {
      out[`${releaseDir}/${key}/${file}`] = content
    }
  }
  return out
}

function extractCommitDeclarationAndLocals(
  commitFiles: Record<string, string>,
  fromSnapshot: boolean,
): {
  declaration: BotPipelineInput
  localFiles: Record<string, Record<string, string>>
  rawExtraFiles: Record<string, string>
  builtinLockedIds: Set<string>
  lock: BotBehaviorReleaseLock | null
  releaseMeta: BotBehaviorReleaseMetadata | null
} {
  let lock: BotBehaviorReleaseLock | null = null
  if (fromSnapshot && commitFiles[BOT_LOCK_FILE]) {
    try {
      const parsed = JSON.parse(commitFiles[BOT_LOCK_FILE]!) as BotBehaviorReleaseLock
      if (parsed && typeof parsed === 'object' && parsed.lockVersion === 1) lock = parsed
    } catch {
      lock = null
    }
  }
  let releaseMeta: BotBehaviorReleaseMetadata | null = null
  if (fromSnapshot && commitFiles[BOT_RELEASE_METADATA_FILE]) {
    try {
      const parsed = JSON.parse(commitFiles[BOT_RELEASE_METADATA_FILE]!) as BotBehaviorReleaseMetadata
      if (parsed && typeof parsed === 'object' && typeof parsed.origin === 'string') releaseMeta = parsed
    } catch {
      releaseMeta = null
    }
  }

  const declSource = fromSnapshot
    ? (commitFiles[BOT_DECLARATION_FILE] ?? commitFiles[BOT_PIPELINE_FILE])
    : commitFiles[BOT_PIPELINE_FILE]
  if (!declSource) {
    throw new Error('pipeline.json is missing from behavior revision.')
  }
  let parsedDecl: unknown
  try {
    parsedDecl = JSON.parse(declSource)
  } catch (err) {
    throw new Error(`pipeline.json: ${err instanceof Error ? err.message : String(err)}`)
  }
  let declaration: BotPipelineInput
  if (isPipelineDeclaration(parsedDecl)) {
    const checked = validatePipelineDeclaration(parsedDecl)
    if (!checked.ok) throw new Error(checked.error.message)
    declaration = checked.value
  } else {
    const checked = validatePipelineManifest(parsedDecl)
    if (!checked.ok) throw new Error(`pipeline.json: ${checked.error}`)
    declaration = checked.value
  }

  const localFiles: Record<string, Record<string, string>> = {}
  const builtinLockedIds = new Set<string>()
  if (lock && isPipelineDeclaration(declaration)) {
    for (const [id, dep] of Object.entries(lock.dependencies)) {
      if (dep.source === 'builtin') builtinLockedIds.add(id)
    }
  }
  for (const [relPath, content] of Object.entries(commitFiles)) {
    const slash = relPath.indexOf('/')
    if (slash <= 0) continue
    const top = relPath.slice(0, slash)
    if (top.startsWith('.') || top === 'node_modules') continue
    if (builtinLockedIds.has(top)) continue
    const inner = relPath.slice(slash + 1)
    if (!inner) continue
    localFiles[top] ??= {}
    localFiles[top]![inner] = content
  }

  const rawExtraFiles = extractExtraBehaviorFilesFromMap(commitFiles, builtinLockedIds)
  return { declaration, localFiles, rawExtraFiles, builtinLockedIds, lock, releaseMeta }
}

function summarizeChanges(
  previousLock: BotBehaviorReleaseLock | null,
  nextLock: BotBehaviorReleaseLock,
  origin: BotBehaviorChangeOrigin,
): string {
  const parts: string[] = []
  if (previousLock?.base?.version !== nextLock.base?.version) {
    if (nextLock.base) {
      parts.push(
        previousLock?.base
          ? `base ${previousLock.base.version} -> ${nextLock.base.version}`
          : `base ${nextLock.base.version}`,
      )
    } else if (previousLock?.base) {
      parts.push('base detached')
    }
  }
  const allIds = new Set<string>([
    ...Object.keys(previousLock?.dependencies ?? {}),
    ...Object.keys(nextLock.dependencies),
  ])
  for (const id of [...allIds].sort(compareCodeUnits)) {
    const prev = previousLock?.dependencies[id]
    const next = nextLock.dependencies[id]
    if (!prev && next) {
      parts.push(`+${id}${next.version ? `@${next.version}` : ' (local)'}`)
    } else if (prev && !next) {
      parts.push(`-${id}`)
    } else if (prev && next && prev.digest !== next.digest) {
      if (prev.source === 'builtin' && next.source === 'builtin' && prev.version !== next.version) {
        parts.push(`${id} ${prev.version} -> ${next.version}`)
      } else {
        parts.push(`~${id}`)
      }
    }
  }
  if (parts.length === 0) {
    return origin === 'auto_update' ? 'No dependency changes' : 'Updated release'
  }
  return parts.join(', ')
}

export interface BuildReleaseCandidateOptions {
  homePath: string
  source:
    | { kind: 'draft'; sourceCommit?: string | null; message?: string; fallbackActionsCommit?: string | null }
    | { kind: 'commit'; commitHash: string; fromSnapshot?: boolean; reuseActionsFromCommit?: string | null; message?: string }
    | { kind: 'snapshot'; commitHash: string; message?: string }
    | { kind: 'default'; message?: string; reuseActionsFromCommit?: string | null }
  catalog?: BotBehaviorCatalog
  retainedCatalog?: Partial<BotBehaviorCatalog>
  previousLock?: BotBehaviorReleaseLock | null
  constraints?: BotBehaviorUserConstraint[]
  origin: BotBehaviorChangeOrigin
  reason?: string
  parents?: string[]
}

export interface BuiltReleaseCandidate {
  commitHash: string
  lock: BotBehaviorReleaseLock | null
  effectivePipeline: BotPipelineManifest
  metadata?: BotBehaviorReleaseMetadata
  reusedSnapshot: boolean
}

export async function buildReleaseCandidate(options: BuildReleaseCandidateOptions): Promise<BuiltReleaseCandidate> {
  const behaviorsDir = botBehaviorsDir(options.homePath)
  const catalog = options.catalog ?? getBuiltinBehaviorCatalog()

  if (options.source.kind === 'snapshot') {
    const commitFiles = await readCommitFiles(behaviorsDir, options.source.commitHash)
    const rawPipeline = commitFiles[BOT_PIPELINE_FILE]
    if (!rawPipeline) throw new Error('pipeline.json is missing from target revision.')
    const parsedPipeline = JSON.parse(rawPipeline) as unknown
    let isRecordedRelease = Boolean(commitFiles[BOT_RELEASE_METADATA_FILE])
    if (!isRecordedRelease && !isPipelineDeclaration(parsedPipeline)) {
      const manifestCheck = validatePipelineManifest(parsedPipeline)
      if (!manifestCheck.ok) throw new Error(`pipeline.json: ${manifestCheck.error}`)
      let lock: BotBehaviorReleaseLock | null = null
      if (commitFiles[BOT_LOCK_FILE]) {
        try {
          const parsedLock = JSON.parse(commitFiles[BOT_LOCK_FILE]!) as BotBehaviorReleaseLock
          if (
            parsedLock &&
            parsedLock.lockVersion === 1 &&
            computePipelineDigest(manifestCheck.value) === parsedLock.effectivePipelineDigest
          ) {
            lock = parsedLock
            isRecordedRelease = true
          }
        } catch {
          lock = null
        }
      }
      if (!commitFiles[BOT_LOCK_FILE]) {
        isRecordedRelease = true
      }
      if (isRecordedRelease) {
        const constraintErr = checkLockConstraints(manifestCheck.value, lock, options.constraints)
        if (constraintErr) {
          throw Object.assign(new Error(constraintErr.message), { resolutionError: constraintErr })
        }
        return {
          commitHash: options.source.commitHash,
          lock,
          effectivePipeline: manifestCheck.value,
          reusedSnapshot: true,
        }
      }
    }
    if (isRecordedRelease && !isPipelineDeclaration(parsedPipeline)) {
      const manifestCheck = validatePipelineManifest(parsedPipeline)
      if (!manifestCheck.ok) throw new Error(`pipeline.json: ${manifestCheck.error}`)
      const lock = commitFiles[BOT_LOCK_FILE]
        ? (JSON.parse(commitFiles[BOT_LOCK_FILE]!) as BotBehaviorReleaseLock)
        : null
      const constraintErr = checkLockConstraints(manifestCheck.value, lock, options.constraints)
      if (constraintErr) {
        throw Object.assign(new Error(constraintErr.message), { resolutionError: constraintErr })
      }
      return {
        commitHash: options.source.commitHash,
        lock,
        effectivePipeline: manifestCheck.value,
        reusedSnapshot: true,
      }
    }
    return buildReleaseCandidate({
      ...options,
      source: {
        kind: 'commit',
        commitHash: options.source.commitHash,
        fromSnapshot: false,
        reuseActionsFromCommit: extractActionsFromCommitFiles(commitFiles).size > 0 ? options.source.commitHash : null,
        message: options.source.message,
      },
    })
  }

  let declaration: BotPipelineInput
  let localFiles: Record<string, Record<string, string>>
  let rawExtraFiles: Record<string, string> = {}
  let sourceCommit: string | null = null
  let retained = options.retainedCatalog
  let fallbackActions: Map<string, Map<string, string>> | undefined
  let reuseActions: Map<string, Map<string, string>> | undefined
  const message = options.source.message

  if (options.source.kind === 'draft') {
    const input = readPipelineInput(behaviorsDir)
    if (!input.ok) throw new Error(`pipeline.json: ${input.error}`)
    declaration = input.value
    localFiles = readLocalBehaviorFiles(behaviorsDir)
    rawExtraFiles = readExtraBehaviorFiles(behaviorsDir)
    sourceCommit = options.source.sourceCommit ?? null
    if (options.source.fallbackActionsCommit) {
      try {
        const prevFiles = await readCommitFiles(behaviorsDir, options.source.fallbackActionsCommit)
        fallbackActions = extractActionsFromCommitFiles(prevFiles)
      } catch {
        fallbackActions = undefined
      }
    }
  } else if (options.source.kind === 'commit') {
    const commitFiles = await readCommitFiles(behaviorsDir, options.source.commitHash)
    const fromSnapshot = Boolean(options.source.fromSnapshot)
    const extracted = extractCommitDeclarationAndLocals(commitFiles, fromSnapshot)
    declaration = extracted.declaration
    localFiles = extracted.localFiles
    rawExtraFiles = extracted.rawExtraFiles
    sourceCommit = extracted.releaseMeta?.sourceCommit ?? extracted.lock?.sourceCommit ?? options.source.commitHash
    if (!retained && extracted.lock) {
      retained = extractRetainedCatalogFromLock(extracted.lock)
    }
    if (options.source.reuseActionsFromCommit) {
      const actionCommitFiles = await readCommitFiles(behaviorsDir, options.source.reuseActionsFromCommit)
      reuseActions = extractActionsFromCommitFiles(actionCommitFiles)
      const actionMeta = extractCommitDeclarationAndLocals(actionCommitFiles, true).releaseMeta
      if (actionMeta?.sourceCommit) sourceCommit = actionMeta.sourceCommit
    } else {
      fallbackActions = extractActionsFromCommitFiles(commitFiles)
    }
  } else {
    declaration = defaultBehaviorDeclaration()
    localFiles = {}
    sourceCommit = null
    if (options.source.reuseActionsFromCommit) {
      try {
        const actionCommitFiles = await readCommitFiles(behaviorsDir, options.source.reuseActionsFromCommit)
        reuseActions = extractActionsFromCommitFiles(actionCommitFiles)
      } catch {
        reuseActions = new Map()
      }
    } else {
      reuseActions = new Map()
    }
  }

  const resolved = resolveBotPipeline({
    declaration,
    catalog,
    retainedCatalog: retained,
    localFiles,
    constraints: options.constraints,
  })
  if (!resolved.ok) {
    throw Object.assign(new Error(resolved.error.message), { resolutionError: resolved.error })
  }

  const actionSnapshots =
    reuseActions ??
    (await collectDraftActionsSnapshots(
      options.homePath,
      resolved.value.effectivePipeline,
      resolved.value.files,
      fallbackActions,
    ))
  const actionsDigest = computeActionsDigest(actionSnapshots)
  const changedSummary = summarizeChanges(options.previousLock ?? null, resolved.value.lock, options.origin)
  const finalLock: BotBehaviorReleaseLock = {
    ...resolved.value.lock,
    actionsDigest,
    origin: options.origin,
    ...(options.reason ? { reason: options.reason } : {}),
    sourceCommit,
  }
  const metadata: BotBehaviorReleaseMetadata = {
    origin: options.origin,
    ...(options.reason ? { reason: options.reason } : {}),
    sourceCommit,
    baseVersion: finalLock.base?.version ?? null,
    changedSummary,
    createdAt: new Date().toISOString(),
  }

  const resolvedDepIds = new Set<string>(Object.keys(resolved.value.lock.dependencies))
  const preservedExtraFiles = extractExtraBehaviorFilesFromMap(rawExtraFiles, resolvedDepIds)
  const mergedResolvedFiles: Record<string, string> = {
    ...preservedExtraFiles,
    ...resolved.value.files,
  }

  const snapshotFiles = attachActionsToFiles(
    {
      ...mergedResolvedFiles,
      [BOT_LOCK_FILE]: `${JSON.stringify(finalLock, null, 2)}\n`,
      [BOT_RELEASE_METADATA_FILE]: `${JSON.stringify(metadata, null, 2)}\n`,
    },
    actionSnapshots,
  )

  const commitMessage =
    message?.trim() ||
    (options.origin === 'auto_update'
      ? `Auto-update behaviors (${changedSummary})`
      : options.origin === 'restore_default'
        ? 'Restore official default behaviors'
        : 'Deploy behaviors')

  const commitHash = await createBehaviorSnapshotCommit(
    behaviorsDir,
    snapshotFiles,
    commitMessage,
    options.parents ?? (sourceCommit ? [sourceCommit] : []),
  )

  return {
    commitHash,
    lock: finalLock,
    effectivePipeline: resolved.value.effectivePipeline,
    metadata,
    reusedSnapshot: false,
  }
}

export async function commitPrograms(
  home: string,
  message?: string,
  catalog: BotBehaviorCatalog = getBuiltinBehaviorCatalog(),
): Promise<{ commitHash: string; committed: boolean }> {
  const dir = botBehaviorsDir(home)
  const input = readPipelineInput(dir)
  if (!input.ok) throw new Error('pipeline.json: ' + input.error)
  const localFiles = readLocalBehaviorFiles(dir)
  const extraFiles: Record<string, string> = {}
  const resolved = resolveBotPipeline({
    declaration: input.value,
    catalog,
    localFiles,
    requireMessageReceived: false,
  })
  const actionSnapshots = resolved.ok
    ? await collectDraftActionsSnapshots(home, resolved.value.effectivePipeline, resolved.value.files)
    : (() => {
        const current = scripts(botActionsDir(home))
        const m = new Map<string, Map<string, string>>()
        if (current.size > 0) m.set('default', current)
        return m
      })()
  for (const [key, bucket] of actionSnapshots.entries()) {
    for (const [file, content] of bucket.entries()) {
      extraFiles[`${releaseDir}/${key}/${file}`] = content
    }
  }
  return commitBehaviorRepo(dir, message, undefined, Object.keys(extraFiles).length > 0 ? extraFiles : undefined)
}

function collectMaterializedActionFiles(dir: string): Record<string, string> {
  const root = join(dir, releaseDir)
  const out: Record<string, string> = {}
  if (!existsSync(root)) return out
  const walk = (current: string, prefix: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const abs = join(current, entry.name)
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name
      if (entry.isDirectory()) walk(abs, rel)
      else if (entry.isFile()) out[rel] = readFileSync(abs, 'utf8')
    }
  }
  walk(root, '')
  return out
}

export async function verifyRelease(
  home: string,
  hash: string,
  record: (scope: 'behaviors' | 'actions', file: BotBehaviorTestFileResult) => void,
  options?: {
    constraints?: BotBehaviorUserConstraint[]
  },
) {
  const dir = await resolveBehaviorRefDir(home, { kind: 'revision', hash })
  const manifest = readPipelineManifest(dir)
  if (!manifest.ok) throw new Error('pipeline.json: ' + manifest.error)

  const lock = readSnapshotLock(dir)
  if (lock) {
    if (computePipelineDigest(manifest.value) !== lock.effectivePipelineDigest) {
      throw new Error('Release snapshot integrity mismatch: effectivePipelineDigest does not match pipeline.json')
    }
    for (const [id, dep] of Object.entries(lock.dependencies)) {
      const actualFiles: Record<string, string> = {}
      for (const relPath of Object.keys(dep.files)) {
        const absPath = join(dir, id, relPath)
        if (!existsSync(absPath)) {
          throw new Error(`Release snapshot integrity mismatch: missing ${id}/${relPath}`)
        }
        actualFiles[relPath] = readFileSync(absPath, 'utf8')
      }
      if (computeFilesDigest(actualFiles) !== dep.digest) {
        throw new Error(`Release snapshot integrity mismatch: digest changed for behavior "${id}"`)
      }
    }
    if (lock.actionsDigest !== undefined) {
      const actualActionsDigest = computeActionSnapshotFilesDigest(collectMaterializedActionFiles(dir))
      if (actualActionsDigest !== lock.actionsDigest) {
        throw new Error('Release snapshot integrity mismatch: actionsDigest does not match .action-snapshots')
      }
    }
  }

  const constraintErr = checkLockConstraints(manifest.value, lock, options?.constraints)
  if (constraintErr) {
    throw Object.assign(new Error(constraintErr.message), { resolutionError: constraintErr })
  }

  const validateCalls = (base?: string) => (name: string, revision?: string) => {
    resolveActionPath(revision ? releasedActions(dir, revision) : (base ?? releasedActions(dir)), name)
  }
  const validateTests = async (scope: 'behaviors' | 'actions', baseDir: string) => {
    const tests = await runBehaviorTestFiles({
      botHomePath: home,
      scope,
      baseDir,
      validateAction: validateCalls(scope === 'actions' ? baseDir : undefined),
    })
    for (const file of tests.files) record(scope, file)
    const failed = tests.files.find((file) => !file.ok)
    if (failed) throw new Error(`${scope}/${failed.file}: ${failed.error ?? 'test failed'}`)
    if (!tests.files.length) throw new Error(`No tests in ${scope}`)
  }
  const root = join(dir, releaseDir)
  for (const key of existsSync(root) ? readdirSync(root) : []) {
    const baseDir = join(root, key)
    const entries = listScriptEntries(baseDir)
    if (entries.length === 0) continue
    for (const script of entries) {
      if (!script.testFile) throw new Error(`Missing paired test: actions/${script.file}`)
      await checkBotScript(baseDir, join(baseDir, script.file), { event: {}, validateAction: validateCalls(baseDir) })
    }
    await validateTests('actions', baseDir)
  }
  for (const type of BOT_PIPELINE_EVENTS) {
    const nodes = flattenPipelineNodes(manifest.value[type] ?? []).filter((node) => node.enabled !== false)
    if (type === 'message_received' && !nodes.length) throw new Error('Missing message_received behavior')
    for (const node of nodes) {
      const view = resolveBehaviorEventView(dir, node.id, type)
      if (view.source === undefined) throw new Error('Missing behavior file: ' + view.handlerFile)
      if (!view.testFile) throw new Error(`Missing paired test: ${view.handlerFile}`)
      if (view.actionsRevision) releasedActions(dir, view.actionsRevision)
    }
  }
  await validateTests('behaviors', dir)
  for (const type of BOT_PIPELINE_EVENTS) {
    const nodes = flattenPipelineNodes(manifest.value[type] ?? []).filter((node) => node.enabled !== false)
    if (nodes.length === 0) continue
    const dry = await dryRunBehaviorPipeline({
      botHomePath: home,
      baseDir: dir,
      eventType: type,
      validateAction: validateCalls(),
    })
    if (!dry.ok) throw new Error(dry.error)
    for (const node of nodes) {
      if (!dry.steps.some((step) => step.behaviorId === node.id)) {
        const checked = await checkBotScript(dir, behaviorEntryPath(dir, node.id), {
          type,
          validateAction: validateCalls(),
          event: BOT_BEHAVIOR_EVENT_BY_TYPE[type].examplePayload,
        })
        if (checked.actionsRevision) releasedActions(dir, checked.actionsRevision)
      }
    }
  }
}
