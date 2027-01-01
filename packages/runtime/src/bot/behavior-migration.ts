import { existsSync } from 'node:fs'
import type {
  BotBehaviorCatalog,
  BotBehaviorCatalogEntry,
  BotBehaviorDependencySpec,
  BotBehaviorMode,
  BotBehaviorReleaseLock,
  BotBehaviorReleaseMetadata,
  BotPipelineBaseCatalogEntry,
  BotPipelineDeclaration,
  BotPipelineEventOverride,
  BotPipelineEventType,
  BotPipelineManifest,
} from '@superone/shared/bot-program'
import {
  BOT_PIPELINE_EVENT_TYPES,
  flattenPipelineNodes,
  isPipelineDeclaration,
} from '@superone/shared/bot-program'
import {
  BOT_ACTION_SNAPSHOTS_DIR,
  BOT_DECLARATION_FILE,
  BOT_DEFAULT_BASE_ID,
  BOT_LOCK_FILE,
  BOT_RELEASE_METADATA_FILE,
  buildCatalogBaseEntry,
  buildCatalogBehaviorEntry,
  compareCodeUnits,
  computeActionSnapshotFilesDigest,
  computeFilesDigest,
  getBuiltinBehaviorCatalog,
} from './behavior-catalog'
import {
  effectivePipelinesSemanticallyEqual,
  inferPipelineEventOverride,
} from './behavior-declaration'
import {
  activateBehaviorReleaseRefs,
  createBehaviorSnapshotCommit,
  findBehaviorMergeBase,
  getBehaviorRefCommit,
  isBehaviorDraftDirty,
  isBehaviorRepoInitialized,
  pinBehaviorReleaseRef,
  readCommitFiles,
  syncCleanDraftToCommit,
} from './behavior-repo'
import { resolveBotPipeline } from './behavior-resolver'
import {
  BOT_PIPELINE_FILE,
  botBehaviorsDir,
  extractExtraBehaviorFilesFromMap,
  readLocalBehaviorFiles,
  readPipelineInput,
  validatePipelineManifest,
} from './behaviors'

export interface BotBehaviorMigrationClassification {
  alreadyMigrated: boolean
  mode: BotBehaviorMode | 'unset'
  effectiveMode: BotBehaviorMode
  deployedCommit: string | null
  mainCommit: string | null
  upstreamCommit: string | null
  mergeBase: string | null
  hasReliableBaseline: boolean
  hasDivergentDraft: boolean
  hasUncommittedDraft: boolean
  matchedBaseId: string | null
  matchedBaseVersion: string | null
  unchangedBuiltins: string[]
  modifiedBuiltins: string[]
  localBehaviors: string[]
  inheritedEvents: BotPipelineEventType[]
  editedEvents: BotPipelineEventType[]
  replacedEvents: BotPipelineEventType[]
  declaration: BotPipelineDeclaration | null
  reason: string
}

export interface BotBehaviorMigrationResult {
  status: 'migrated' | 'already_migrated' | 'deferred'
  previousDeployedCommit: string | null
  migratedCommit?: string
  classification: BotBehaviorMigrationClassification
  reason?: string
}

function extractBehaviorDirsFromFiles(files: Record<string, string>): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {}
  for (const relPath of Object.keys(files).sort(compareCodeUnits)) {
    const slash = relPath.indexOf('/')
    if (slash <= 0) continue
    const top = relPath.slice(0, slash)
    if (top.startsWith('.') || top === 'node_modules') continue
    const inner = relPath.slice(slash + 1)
    if (!inner) continue
    out[top] ??= {}
    out[top]![inner] = files[relPath]!
  }
  return out
}

function extractActionFilesFromFiles(files: Record<string, string>): Record<string, string> {
  const prefix = `${BOT_ACTION_SNAPSHOTS_DIR}/`
  const out: Record<string, string> = {}
  for (const relPath of Object.keys(files).sort(compareCodeUnits)) {
    if (relPath.startsWith(prefix)) out[relPath] = files[relPath]!
  }
  return out
}

function parseManifestFromFiles(files: Record<string, string>): BotPipelineManifest | null {
  const raw = files[BOT_PIPELINE_FILE]
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as unknown
    if (isPipelineDeclaration(parsed)) return null
    const checked = validatePipelineManifest(parsed)
    return checked.ok ? checked.value : null
  } catch {
    return null
  }
}

function buildBaselineCatalogFromCommit(
  baselineFiles: Record<string, string>,
  knownCatalogs: BotBehaviorCatalog[],
): {
  catalog: BotBehaviorCatalog
  base: BotPipelineBaseCatalogEntry
  behaviors: Map<string, BotBehaviorCatalogEntry>
} | null {
  if (baselineFiles[BOT_LOCK_FILE]) {
    try {
      const lock = JSON.parse(baselineFiles[BOT_LOCK_FILE]!) as BotBehaviorReleaseLock
      if (lock && lock.lockVersion === 1 && lock.base && lock.base.events && lock.base.defaultDependencies) {
        const base: BotPipelineBaseCatalogEntry = {
          id: lock.base.id,
          version: lock.base.version,
          digest: lock.base.digest,
          hostApiVersion: lock.base.hostApiVersion,
          events: lock.base.events,
          defaultDependencies: lock.base.defaultDependencies,
        }
        const behaviors = new Map<string, BotBehaviorCatalogEntry>()
        for (const dep of Object.values(lock.dependencies)) {
          if (dep.source !== 'builtin' || !dep.version) continue
          behaviors.set(dep.id, {
            id: dep.catalogId ?? dep.id,
            version: dep.version,
            digest: dep.digest,
            hostApiVersion: dep.hostApiVersion ?? '^1.0.0',
            supportedEvents: dep.supportedEvents ?? [],
            ...(dep.peerRequirements ? { peerRequirements: dep.peerRequirements } : {}),
            ...(dep.stateContract ? { stateContract: dep.stateContract } : {}),
            files: dep.files,
          })
        }
        return {
          catalog: { hostApiVersion: lock.hostApiVersion, bases: [base], behaviors: [...behaviors.values()] },
          base,
          behaviors,
        }
      }
    } catch {
      return null
    }
  }

  const manifest = parseManifestFromFiles(baselineFiles)
  if (!manifest) return null
  const dirs = extractBehaviorDirsFromFiles(baselineFiles)
  const dirDigests = new Map<string, string>()
  for (const [id, files] of Object.entries(dirs)) dirDigests.set(id, computeFilesDigest(files))

  for (const catalog of knownCatalogs) {
    for (const base of catalog.bases) {
      if (!effectivePipelinesSemanticallyEqual(base.events, manifest)) continue
      const matchedBehaviors = new Map<string, BotBehaviorCatalogEntry>()
      let allMatched = true
      for (const [depId, depSpec] of Object.entries(base.defaultDependencies)) {
        const digest = dirDigests.get(depId)
        if (!digest) {
          allMatched = false
          break
        }
        const catalogId = depSpec.catalogId ?? depId
        const entry = catalog.behaviors.find((b) => b.id === catalogId && b.digest === digest)
        if (!entry) {
          allMatched = false
          break
        }
        matchedBehaviors.set(depId, entry)
      }
      if (allMatched) {
        return {
          catalog: { hostApiVersion: catalog.hostApiVersion, bases: [base], behaviors: [...matchedBehaviors.values()] },
          base,
          behaviors: matchedBehaviors,
        }
      }
    }
  }

  const referencedIds = new Set<string>()
  for (const eventType of BOT_PIPELINE_EVENT_TYPES) {
    for (const node of flattenPipelineNodes(manifest[eventType] ?? [])) referencedIds.add(node.id)
  }
  if (referencedIds.size === 0) return null
  const behaviors = new Map<string, BotBehaviorCatalogEntry>()
  const defaultDependencies: Record<string, { version: string }> = {}
  for (const id of [...referencedIds].sort(compareCodeUnits)) {
    const files = dirs[id]
    if (!files || !('index.ts' in files)) return null
    const supportedEvents = BOT_PIPELINE_EVENT_TYPES.filter((evt) =>
      flattenPipelineNodes(manifest[evt] ?? []).some((n) => n.id === id),
    )
    const entry = buildCatalogBehaviorEntry({
      id,
      version: '0.1.0',
      hostApiVersion: '^1.0.0',
      supportedEvents: supportedEvents.length > 0 ? supportedEvents : ['message_received'],
      files,
    })
    behaviors.set(id, entry)
    defaultDependencies[id] = { version: 'latest' }
  }
  const syntheticBase = buildCatalogBaseEntry({
    id: BOT_DEFAULT_BASE_ID,
    version: '0.1.0',
    hostApiVersion: '^1.0.0',
    events: manifest,
    defaultDependencies,
  })
  return {
    catalog: { hostApiVersion: '1.0.0', bases: [syntheticBase], behaviors: [...behaviors.values()] },
    base: syntheticBase,
    behaviors,
  }
}

export async function classifyBotBehaviorMigration(options: {
  botHomePath: string
  mode?: BotBehaviorMode | null
  catalog?: BotBehaviorCatalog
  historicalCatalogs?: BotBehaviorCatalog[]
}): Promise<BotBehaviorMigrationClassification> {
  const behaviorsDir = botBehaviorsDir(options.botHomePath)
  const rawMode: BotBehaviorMode | 'unset' = options.mode ?? 'unset'
  const effectiveMode: BotBehaviorMode = options.mode === 'default' ? 'default' : 'custom'

  const empty = (
    reason: string,
    extra?: Partial<BotBehaviorMigrationClassification>,
  ): BotBehaviorMigrationClassification => ({
    alreadyMigrated: false,
    mode: rawMode,
    effectiveMode,
    deployedCommit: null,
    mainCommit: null,
    upstreamCommit: null,
    mergeBase: null,
    hasReliableBaseline: false,
    hasDivergentDraft: false,
    hasUncommittedDraft: false,
    matchedBaseId: null,
    matchedBaseVersion: null,
    unchangedBuiltins: [],
    modifiedBuiltins: [],
    localBehaviors: [],
    inheritedEvents: [],
    editedEvents: [],
    replacedEvents: [],
    declaration: null,
    reason,
    ...extra,
  })

  if (!existsSync(behaviorsDir) || !isBehaviorRepoInitialized(behaviorsDir)) {
    return empty('Behaviors repository is not initialized.')
  }

  const upstreamCommit = await getBehaviorRefCommit(behaviorsDir, 'refs/heads/upstream')
  const mainCommit = await getBehaviorRefCommit(behaviorsDir, 'refs/heads/main')
  const deployedCommit = await getBehaviorRefCommit(behaviorsDir, 'refs/heads/deployed')
  const hasUncommittedDraft = await isBehaviorDraftDirty(behaviorsDir)
  const hasDivergentDraft = Boolean(hasUncommittedDraft || (mainCommit && deployedCommit && mainCommit !== deployedCommit))

  if (!deployedCommit) {
    return empty('No deployed commit found.', { mainCommit, upstreamCommit, hasDivergentDraft, hasUncommittedDraft })
  }

  const deployedFiles = await readCommitFiles(behaviorsDir, deployedCommit)
  if (deployedFiles[BOT_LOCK_FILE] && deployedFiles[BOT_DECLARATION_FILE]) {
    let existingDecl: BotPipelineDeclaration | null = null
    try {
      const parsed = JSON.parse(deployedFiles[BOT_DECLARATION_FILE]!) as unknown
      if (isPipelineDeclaration(parsed)) existingDecl = parsed
    } catch {
      existingDecl = null
    }
    if (existingDecl) {
      return empty('Deployed release already uses v2 declaration and lock.', {
        alreadyMigrated: true,
        deployedCommit,
        mainCommit,
        upstreamCommit,
        mergeBase: upstreamCommit ? await findBehaviorMergeBase(behaviorsDir, deployedCommit, upstreamCommit) : null,
        hasReliableBaseline: true,
        hasDivergentDraft,
        hasUncommittedDraft,
        matchedBaseId: existingDecl.extends?.id ?? null,
        matchedBaseVersion: existingDecl.extends?.version ?? null,
        declaration: existingDecl,
      })
    }
  }

  const deployedManifest = parseManifestFromFiles(deployedFiles)
  if (!deployedManifest) {
    return empty('Deployed pipeline.json is missing or invalid.', {
      deployedCommit,
      mainCommit,
      upstreamCommit,
      hasDivergentDraft,
      hasUncommittedDraft,
    })
  }

  const deployedDirs = extractBehaviorDirsFromFiles(deployedFiles)
  const mergeBase = upstreamCommit ? await findBehaviorMergeBase(behaviorsDir, deployedCommit, upstreamCommit) : null
  const knownCatalogs = [options.catalog ?? getBuiltinBehaviorCatalog(), ...(options.historicalCatalogs ?? [])]
  const baselineInfo = mergeBase
    ? buildBaselineCatalogFromCommit(await readCommitFiles(behaviorsDir, mergeBase), knownCatalogs)
    : null

  if (!mergeBase || !baselineInfo) {
    const dependencies: Record<string, BotBehaviorDependencySpec> = {}
    const localBehaviors: string[] = []
    for (const id of Object.keys(deployedDirs).sort(compareCodeUnits)) {
      if (!('index.ts' in deployedDirs[id]!)) continue
      dependencies[id] = { source: 'local' }
      localBehaviors.push(id)
    }
    const events: Partial<Record<BotPipelineEventType, BotPipelineEventOverride>> = {}
    const replacedEvents: BotPipelineEventType[] = []
    for (const eventType of BOT_PIPELINE_EVENT_TYPES) {
      if (deployedManifest[eventType] !== undefined) {
        events[eventType] = { replace: deployedManifest[eventType]! }
        replacedEvents.push(eventType)
      }
    }
    return empty('No provable upstream merge base; preserving exact local tree and explicit event map.', {
      deployedCommit,
      mainCommit,
      upstreamCommit,
      mergeBase,
      hasDivergentDraft,
      hasUncommittedDraft,
      localBehaviors,
      replacedEvents,
      declaration: {
        schemaVersion: 2,
        extends: null,
        ...(Object.keys(dependencies).length > 0 ? { dependencies } : {}),
        ...(Object.keys(events).length > 0 ? { events } : {}),
      },
    })
  }

  const unchangedBuiltins: string[] = []
  const modifiedBuiltins: string[] = []
  const localBehaviors: string[] = []
  const dependencies: Record<string, BotBehaviorDependencySpec> = {}

  const allIds = new Set<string>([...Object.keys(deployedDirs), ...Object.keys(baselineInfo.base.defaultDependencies)])
  for (const id of [...allIds].sort(compareCodeUnits)) {
    const deployedDir = deployedDirs[id]
    const baselineBehavior = baselineInfo.behaviors.get(id)
    if (baselineBehavior) {
      if (!deployedDir) continue
      if (computeFilesDigest(deployedDir) === baselineBehavior.digest) {
        unchangedBuiltins.push(id)
      } else {
        modifiedBuiltins.push(id)
        dependencies[id] = {
          source: 'local',
          provenance: {
            upstreamId: baselineBehavior.id,
            upstreamVersion: baselineBehavior.version,
            upstreamDigest: baselineBehavior.digest,
          },
        }
      }
    } else if (deployedDir && 'index.ts' in deployedDir) {
      localBehaviors.push(id)
      dependencies[id] = { source: 'local' }
    }
  }

  const events: Partial<Record<BotPipelineEventType, BotPipelineEventOverride>> = {}
  const inheritedEvents: BotPipelineEventType[] = []
  const editedEvents: BotPipelineEventType[] = []
  const replacedEvents: BotPipelineEventType[] = []

  for (const eventType of BOT_PIPELINE_EVENT_TYPES) {
    const baseSteps = baselineInfo.base.events[eventType]
    const targetSteps = deployedManifest[eventType]
    if ((baseSteps ?? []).length === 0 && (targetSteps ?? []).length === 0) {
      if (baseSteps !== undefined || targetSteps !== undefined) inheritedEvents.push(eventType)
      continue
    }
    const inferred = inferPipelineEventOverride(eventType, baseSteps, targetSteps)
    if (inferred.kind === 'inherit') {
      inheritedEvents.push(eventType)
    } else if (inferred.kind === 'edits') {
      editedEvents.push(eventType)
      events[eventType] = inferred.override
    } else {
      replacedEvents.push(eventType)
      events[eventType] = inferred.override
    }
  }

  const declaration: BotPipelineDeclaration = {
    schemaVersion: 2,
    extends: { id: baselineInfo.base.id, version: 'latest' },
    ...(Object.keys(dependencies).length > 0 ? { dependencies } : {}),
    ...(Object.keys(events).length > 0 ? { events } : {}),
  }

  return empty('Classified deployed release against provable upstream merge base.', {
    deployedCommit,
    mainCommit,
    upstreamCommit,
    mergeBase,
    hasReliableBaseline: true,
    hasDivergentDraft,
    hasUncommittedDraft,
    matchedBaseId: baselineInfo.base.id,
    matchedBaseVersion: baselineInfo.base.version,
    unchangedBuiltins,
    modifiedBuiltins,
    localBehaviors,
    inheritedEvents,
    editedEvents,
    replacedEvents,
    declaration,
  })
}

export async function migrateBotBehaviorRepo(options: {
  botHomePath: string
  mode?: BotBehaviorMode | null
  catalog?: BotBehaviorCatalog
  historicalCatalogs?: BotBehaviorCatalog[]
  verifyBeforeActivate?: (candidateHash: string) => Promise<void>
}): Promise<BotBehaviorMigrationResult> {
  const behaviorsDir = botBehaviorsDir(options.botHomePath)
  const classification = await classifyBotBehaviorMigration(options)

  if (classification.alreadyMigrated) {
    if (
      !classification.hasUncommittedDraft &&
      !classification.hasDivergentDraft &&
      classification.mainCommit &&
      classification.declaration
    ) {
      const currentDraftInput = readPipelineInput(behaviorsDir)
      if (currentDraftInput.ok && !isPipelineDeclaration(currentDraftInput.value)) {
        const draftFiles: Record<string, string> = {
          [BOT_PIPELINE_FILE]: `${JSON.stringify(classification.declaration, null, 2)}\n`,
        }
        const deployedFiles = classification.deployedCommit
          ? await readCommitFiles(behaviorsDir, classification.deployedCommit)
          : {}
        const deployedDirs = extractBehaviorDirsFromFiles(deployedFiles)
        for (const [id, spec] of Object.entries(classification.declaration.dependencies ?? {})) {
          if (spec.source !== 'local' || !deployedDirs[id]) continue
          for (const [relPath, content] of Object.entries(deployedDirs[id]!)) {
            draftFiles[`${id}/${relPath}`] = content
          }
        }
        const draftCommit = await createBehaviorSnapshotCommit(
          behaviorsDir,
          draftFiles,
          'Sync clean draft to v2 behavior declaration',
          [classification.mainCommit],
        )
        await syncCleanDraftToCommit(behaviorsDir, draftCommit, classification.mainCommit)
      }
    }
    return {
      status: 'already_migrated',
      previousDeployedCommit: classification.deployedCommit,
      migratedCommit: classification.deployedCommit ?? undefined,
      classification,
      reason: classification.reason,
    }
  }

  if (!classification.deployedCommit || !classification.declaration) {
    return {
      status: 'deferred',
      previousDeployedCommit: classification.deployedCommit,
      classification,
      reason: classification.reason,
    }
  }

  const expectedDeployed = classification.deployedCommit
  const preFiles = await readCommitFiles(behaviorsDir, expectedDeployed)
  const preManifest = parseManifestFromFiles(preFiles)
  if (!preManifest) {
    return {
      status: 'deferred',
      previousDeployedCommit: expectedDeployed,
      classification,
      reason: 'Pre-conversion deployed manifest is invalid.',
    }
  }
  const preDirs = extractBehaviorDirsFromFiles(preFiles)
  const preActions = extractActionFilesFromFiles(preFiles)

  const knownCatalogs = [options.catalog ?? getBuiltinBehaviorCatalog(), ...(options.historicalCatalogs ?? [])]
  const baselineInfo =
    classification.mergeBase && classification.hasReliableBaseline
      ? buildBaselineCatalogFromCommit(await readCommitFiles(behaviorsDir, classification.mergeBase), knownCatalogs)
      : null

  const migrationCatalog: BotBehaviorCatalog = baselineInfo?.catalog ?? (options.catalog ?? getBuiltinBehaviorCatalog())
  const localFiles: Record<string, Record<string, string>> = {}
  for (const [id, spec] of Object.entries(classification.declaration.dependencies ?? {})) {
    if (spec.source === 'local' && preDirs[id]) localFiles[id] = preDirs[id]!
  }

  const resolved = resolveBotPipeline({
    declaration: classification.declaration,
    catalog: migrationCatalog,
    localFiles,
    requireMessageReceived: false,
  })
  if (!resolved.ok) {
    return {
      status: 'deferred',
      previousDeployedCommit: expectedDeployed,
      classification,
      reason: `Migration resolution failed: ${resolved.error.message}`,
    }
  }

  if (!effectivePipelinesSemanticallyEqual(resolved.value.effectivePipeline, preManifest)) {
    return {
      status: 'deferred',
      previousDeployedCommit: expectedDeployed,
      classification,
      reason: 'Migrated effective pipeline does not match pre-conversion snapshot.',
    }
  }

  const referencedIds = new Set<string>()
  for (const eventType of BOT_PIPELINE_EVENT_TYPES) {
    for (const node of flattenPipelineNodes(preManifest[eventType] ?? [])) referencedIds.add(node.id)
  }
  for (const id of [...referencedIds].sort(compareCodeUnits)) {
    const beforeFiles = preDirs[id]
    const afterDep = resolved.value.lock.dependencies[id]
    if (!beforeFiles || !afterDep) {
      return {
        status: 'deferred',
        previousDeployedCommit: expectedDeployed,
        classification,
        reason: `Migrated snapshot is missing behavior "${id}".`,
      }
    }
    if (computeFilesDigest(beforeFiles) !== computeFilesDigest(afterDep.files)) {
      return {
        status: 'deferred',
        previousDeployedCommit: expectedDeployed,
        classification,
        reason: `Migrated files for behavior "${id}" do not match pre-conversion snapshot.`,
      }
    }
  }

  const resolvedDepIds = new Set<string>(Object.keys(resolved.value.lock.dependencies))
  const preExtras = extractExtraBehaviorFilesFromMap(preFiles, resolvedDepIds)
  for (const relPath of Object.keys(preExtras)) {
    if (Object.prototype.hasOwnProperty.call(resolved.value.files, relPath)) {
      return {
        status: 'deferred',
        previousDeployedCommit: expectedDeployed,
        classification,
        reason: `Migrated snapshot cannot preserve extra file "${relPath}" due to path collision.`,
      }
    }
  }

  const actionsDigest = computeActionSnapshotFilesDigest(preActions)
  let nextMainCommit: string | null = null
  const shouldSyncCleanDraft =
    !classification.hasUncommittedDraft &&
    !classification.hasDivergentDraft &&
    Boolean(classification.mainCommit && classification.mainCommit === expectedDeployed)

  if (shouldSyncCleanDraft && classification.mainCommit) {
    const draftFiles: Record<string, string> = {
      [BOT_PIPELINE_FILE]: `${JSON.stringify(classification.declaration, null, 2)}\n`,
      ...preExtras,
    }
    for (const [id, files] of Object.entries(localFiles)) {
      for (const [relPath, content] of Object.entries(files)) {
        draftFiles[`${id}/${relPath}`] = content
      }
    }
    nextMainCommit = await createBehaviorSnapshotCommit(
      behaviorsDir,
      draftFiles,
      'Migrate draft to v2 behavior declaration',
      [classification.mainCommit],
    )
  }

  const sourceCommit = nextMainCommit ?? expectedDeployed
  const finalLock: BotBehaviorReleaseLock = {
    ...resolved.value.lock,
    actionsDigest,
    origin: 'migration',
    reason: 'Migrate legacy Bot behaviors to versioned declaration without upgrading',
    sourceCommit,
  }
  const metadata: BotBehaviorReleaseMetadata = {
    origin: 'migration',
    reason: 'Migrate legacy Bot behaviors without upgrading',
    sourceCommit,
    baseVersion: finalLock.base?.version ?? null,
    changedSummary: classification.hasReliableBaseline
      ? `Migrated from baseline ${classification.matchedBaseId}@${classification.matchedBaseVersion}`
      : 'Migrated legacy local tree as explicit snapshot',
    createdAt: new Date().toISOString(),
  }

  const stagedFiles: Record<string, string> = {
    ...resolved.value.files,
    ...preExtras,
    [BOT_LOCK_FILE]: `${JSON.stringify(finalLock, null, 2)}\n`,
    [BOT_RELEASE_METADATA_FILE]: `${JSON.stringify(metadata, null, 2)}\n`,
    ...preActions,
  }

  for (const [relPath, content] of Object.entries(preFiles)) {
    if (relPath === BOT_PIPELINE_FILE || relPath.startsWith(`${BOT_ACTION_SNAPSHOTS_DIR}/`)) continue
    const top = relPath.split('/')[0] ?? ''
    if (top.startsWith('.')) continue
    if (stagedFiles[relPath] !== content) {
      return {
        status: 'deferred',
        previousDeployedCommit: expectedDeployed,
        classification,
        reason: `Migrated snapshot could not equivalently preserve "${relPath}".`,
      }
    }
  }

  if (computeActionSnapshotFilesDigest(extractActionFilesFromFiles(stagedFiles)) !== actionsDigest) {
    return {
      status: 'deferred',
      previousDeployedCommit: expectedDeployed,
      classification,
      reason: 'Migrated Action snapshots do not match pre-conversion snapshot.',
    }
  }

  const currentBeforeCommit = await getBehaviorRefCommit(behaviorsDir, 'refs/heads/deployed')
  if (currentBeforeCommit !== expectedDeployed) {
    return {
      status: 'deferred',
      previousDeployedCommit: expectedDeployed,
      classification,
      reason: 'Concurrent deployed update detected during migration staging.',
    }
  }

  await pinBehaviorReleaseRef(behaviorsDir, expectedDeployed)
  const migratedCommit = await createBehaviorSnapshotCommit(
    behaviorsDir,
    stagedFiles,
    'Migrate Bot behaviors to versioned declaration',
    [expectedDeployed],
  )

  if (options.verifyBeforeActivate) {
    try {
      await options.verifyBeforeActivate(migratedCommit)
    } catch (err) {
      return {
        status: 'deferred',
        previousDeployedCommit: expectedDeployed,
        classification,
        reason: err instanceof Error ? err.message : String(err),
      }
    }
  }

  try {
    await activateBehaviorReleaseRefs(behaviorsDir, {
      deployedCommit: migratedCommit,
      expectedDeployed,
      ...(nextMainCommit && classification.mainCommit
        ? { mainCommit: nextMainCommit, expectedMain: classification.mainCommit, syncWorkingTree: true }
        : {}),
    })
  } catch (err) {
    return {
      status: 'deferred',
      previousDeployedCommit: expectedDeployed,
      classification,
      reason: err instanceof Error ? err.message : String(err),
    }
  }

  return {
    status: 'migrated',
    previousDeployedCommit: expectedDeployed,
    migratedCommit,
    classification,
  }
}

export function classifyDraftWorkspace(behaviorsDir: string): {
  isV2: boolean
  localIds: string[]
  valid: boolean
  error?: string
} {
  const input = readPipelineInput(behaviorsDir)
  const locals = Object.keys(readLocalBehaviorFiles(behaviorsDir)).sort(compareCodeUnits)
  if (!input.ok) return { isV2: false, localIds: locals, valid: false, error: input.error }
  return {
    isV2: isPipelineDeclaration(input.value),
    localIds: locals,
    valid: true,
  }
}
