import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type Database from 'better-sqlite3'
import {
  flattenPipelineNodes,
  isPipelineDeclaration,
  type BotActionItemView,
  type BotBehaviorCatalog,
  type BotBehaviorItemView,
  type BotBehaviorMode,
  type BotBehaviorReleaseLock,
  type BotBehaviorRunLog,
  type BotBehaviorUpdateDiagnostic,
  type BotBehaviorUserConstraint,
  type BotBehaviorViewRef,
  type BotBehaviorsView,
  type BotPipelineDeclaration,
  type BotPipelineManifest,
} from '@superone/shared/bot-program'
import {
  BOT_PIPELINE_EVENTS,
  BOT_PIPELINE_FILE,
  behaviorEntryPath,
  behaviorEntryRelPath,
  extractRetainedCatalogFromLock,
  getBehaviorRepoStatus,
  listScriptEntries,
  readExtraBehaviorFiles,
  readLocalBehaviorFiles,
  readPipelineInput,
  readSnapshotDeclaration,
  readSnapshotLock,
  resolveActionView,
  resolveBehaviorEventView,
  resolveBehaviorRefDir,
  resolveBehaviorRuntimeDir,
  resolveBotPipeline,
} from '@superone/runtime/bot'
import { listBotBehaviorLogs } from '../db/db-bot-home'
import { actionsChanged } from './bot-program-release'

function countAgentSkills(homePath: string): number {
  const dir = join(homePath, '.agents', 'skills')
  if (!existsSync(dir)) return 0
  try {
    return readdirSync(dir, { withFileTypes: true }).filter(
      (entry) => entry.isDirectory() && !entry.name.startsWith('.'),
    ).length
  } catch {
    return 0
  }
}

export async function buildBotBehaviorsView(params: {
  db: Database.Database
  botId: string
  homePath: string
  behaviorsDir: string
  actionsDir: string
  mode: BotBehaviorMode
  catalog: BotBehaviorCatalog
  constraints: BotBehaviorUserConstraint[]
  diagnostic: BotBehaviorUpdateDiagnostic | null
  activeError?: string
  lastTests: Map<string, { ok: boolean; error?: string }>
  ref?: BotBehaviorViewRef
}): Promise<BotBehaviorsView> {
  const { db, botId, homePath, behaviorsDir, actionsDir, mode, catalog, constraints, diagnostic, activeError, lastTests, ref } = params
  const repo = await getBehaviorRepoStatus(behaviorsDir, mode)
  const deployedDir = repo.deployedCommit
    ? await resolveBehaviorRefDir(homePath, { kind: 'revision', hash: repo.deployedCommit }).catch(() => behaviorsDir)
    : behaviorsDir
  if (actionsChanged(homePath, deployedDir)) repo.undeployedChanges = true
  if (diagnostic) repo.updateDiagnostic = diagnostic
  const selectedRef: BotBehaviorViewRef =
    ref ??
    (mode === 'default'
      ? { kind: 'default' }
      : repo.dirty
        ? { kind: 'draft' }
        : repo.deployedCommit
          ? { kind: 'revision', hash: repo.deployedCommit }
          : repo.revisions[0]
            ? { kind: 'revision', hash: repo.revisions[0].hash }
            : { kind: 'draft' })
  let displayDir = behaviorsDir
  try {
    displayDir = await resolveBehaviorRefDir(homePath, selectedRef)
  } catch {
    displayDir = behaviorsDir
  }
  const isDraftView = selectedRef.kind === 'draft'

  let pipeline: BotPipelineManifest = {}
  let pipelineError: string | undefined
  let declaration: BotPipelineDeclaration | null = null
  let lock: BotBehaviorReleaseLock | null = isDraftView ? null : readSnapshotLock(displayDir)
  let tempInspectDir: string | null = null
  let inspectDir = displayDir

  const rawInput = readPipelineInput(displayDir)
  if (!rawInput.ok) {
    pipelineError = rawInput.error
  } else if (isPipelineDeclaration(rawInput.value)) {
    declaration = rawInput.value
    let runningLock: BotBehaviorReleaseLock | null = null
    try {
      runningLock = readSnapshotLock(await resolveBehaviorRuntimeDir(homePath, mode))
    } catch {
      runningLock = null
    }
    const resolved = resolveBotPipeline({
      declaration: rawInput.value,
      catalog,
      retainedCatalog: extractRetainedCatalogFromLock(runningLock),
      localFiles: readLocalBehaviorFiles(displayDir),
      requireMessageReceived: false,
    })
    if (!resolved.ok) {
      pipelineError = resolved.error.message
    } else {
      pipeline = resolved.value.effectivePipeline
      lock = resolved.value.lock
      tempInspectDir = mkdtempSync(join(tmpdir(), 'superone-behavior-view-'))
      const extraFiles = readExtraBehaviorFiles(displayDir, new Set(Object.keys(resolved.value.lock.dependencies)))
      for (const [relPath, content] of Object.entries({ ...extraFiles, ...resolved.value.files })) {
        const abs = join(tempInspectDir, relPath)
        mkdirSync(dirname(abs), { recursive: true })
        writeFileSync(abs, content, 'utf8')
      }
      inspectDir = tempInspectDir
    }
  } else {
    pipeline = rawInput.value
    if (!isDraftView) {
      const snapshotDecl = readSnapshotDeclaration(displayDir)
      if (snapshotDecl && isPipelineDeclaration(snapshotDecl)) declaration = snapshotDecl
    }
  }

  try {
    const logs = listBotBehaviorLogs(db, botId, { limit: 200 })
    const latestByEventAndId = new Map<string, BotBehaviorRunLog>()
    for (const log of logs) {
      const key = `${log.eventType}:${log.behaviorId}`
      if (!latestByEventAndId.has(key)) latestByEventAndId.set(key, log)
    }
    const blockedById = new Map(
      (lock?.blockedUpgrades ?? []).filter((item) => item.kind === 'behavior').map((item) => [item.id, item]),
    )
    const behaviors: BotBehaviorItemView[] = []
    for (const eventType of BOT_PIPELINE_EVENTS) {
      for (const node of flattenPipelineNodes(pipeline[eventType] ?? [])) {
        const rel = behaviorEntryRelPath(node.id)
        const eventView = resolveBehaviorEventView(inspectDir, node.id, eventType)
        const testRel = eventView.testFile
        const latest = latestByEventAndId.get(`${eventType}:${node.id}`)
        const testState = testRel ? lastTests.get(`${botId}:behaviors:${testRel}`) : undefined
        const depLock = lock?.dependencies[node.id]
        const sourceKind = depLock
          ? depLock.source === 'builtin'
            ? 'builtin'
            : depLock.provenance
              ? 'fork'
              : 'local'
          : undefined
        const blockedUpgrade = blockedById.get(node.id)
        const constrainedDisabled = constraints.some(
          (c) => c.scope === 'event_node' && c.eventType === eventType && c.behaviorId === node.id && c.enabled === false,
        )
        const absBase = isDraftView && sourceKind !== 'builtin' ? behaviorsDir : displayDir
        behaviors.push({
          id: node.id,
          file: rel,
          ...(eventView.name ? { name: eventView.name } : {}),
          ...(eventView.description ? { description: eventView.description } : {}),
          ...(eventView.actionsRevision ? { actionsRevision: eventView.actionsRevision } : {}),
          ...(eventView.timeoutMs !== undefined ? { timeoutMs: eventView.timeoutMs } : {}),
          absPath: behaviorEntryPath(behaviorsDir, node.id),
          handlerFile: eventView.handlerFile,
          handlerAbsPath: join(absBase, eventView.handlerFile),
          ...(eventView.source !== undefined ? { source: eventView.source } : {}),
          eventType,
          enabled: node.enabled !== false,
          ...(testRel
            ? {
                testFile: testRel,
                testAbsPath: join(absBase, testRel),
                ...(eventView.testSource !== undefined ? { testSource: eventView.testSource } : {}),
              }
            : {}),
          ...(latest
            ? {
                lastStatus: latest.status,
                lastRunAt: latest.createdAt,
                lastDurationMs: latest.durationMs,
                ...(latest.error ? { lastError: latest.error } : {}),
                ...(latest.action ? { lastAction: latest.action } : {}),
              }
            : {}),
          ...(testState
            ? { lastTestOk: testState.ok, ...(testState.error ? { lastTestError: testState.error } : {}) }
            : {}),
          ...(sourceKind ? { sourceKind } : {}),
          ...(depLock?.version ? { version: depLock.version } : {}),
          ...(depLock?.selector ? { selector: depLock.selector } : {}),
          ...(depLock?.provenance ? { provenance: depLock.provenance } : {}),
          ...(blockedUpgrade ? { blockedUpgrade } : {}),
          ...(constrainedDisabled ? { constrainedDisabled: true } : {}),
        })
      }
    }
    const actions: BotActionItemView[] = listScriptEntries(actionsDir).map((item) => {
      const testState = item.testFile ? lastTests.get(`${botId}:actions:${item.testFile}`) : undefined
      const detail = resolveActionView(actionsDir, item.file, item.testFile)
      return {
        name: item.file.replace(/\.(ts|mts|cts|js|mjs|cjs)$/i, ''),
        ...(detail.displayName ? { displayName: detail.displayName } : {}),
        ...(detail.description ? { description: detail.description } : {}),
        file: item.file,
        absPath: join(actionsDir, item.file),
        ...(detail.source !== undefined ? { source: detail.source } : {}),
        ...(item.testFile
          ? {
              testFile: item.testFile,
              testAbsPath: join(actionsDir, item.testFile),
              ...(detail.testSource !== undefined ? { testSource: detail.testSource } : {}),
            }
          : {}),
        ...(testState
          ? { lastTestOk: testState.ok, ...(testState.error ? { lastTestError: testState.error } : {}) }
          : {}),
      }
    })
    return {
      botId,
      homePath,
      behaviorsDir,
      actionsDir,
      pipelinePath: join(displayDir, BOT_PIPELINE_FILE),
      pipeline,
      ...(pipelineError ? { pipelineError } : {}),
      ...(activeError ? { activeError } : {}),
      behaviors,
      actions,
      logs,
      skillCount: countAgentSkills(homePath),
      repo,
      selectedRef,
      declaration,
      lock,
      ...(constraints.length > 0 ? { constraints } : {}),
      ...(diagnostic ? { updateDiagnostic: diagnostic } : {}),
      runningRevision: repo.runningRevision ?? null,
      readOnly: !isDraftView,
    }
  } finally {
    if (tempInspectDir) rmSync(tempInspectDir, { recursive: true, force: true })
  }
}
