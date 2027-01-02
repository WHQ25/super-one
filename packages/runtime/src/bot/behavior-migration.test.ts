import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { BotBehaviorCatalog } from '@superone/shared/bot-program'
import {
  BOT_DEFAULT_BASE_ID,
  BOT_LOCK_FILE,
  buildCatalogBaseEntry,
  buildCatalogBehaviorEntry,
  canonicalJson,
  computeFilesDigest,
} from './behavior-catalog'
import { defaultBehaviorFiles } from './behaviors'
import { classifyBotBehaviorMigration, migrateBotBehaviorRepo } from './behavior-migration'
import {
  commitBehaviorRepo,
  deployBehaviorRepo,
  ensureBehaviorRepo,
  getBehaviorRefCommit,
  readCommitFiles,
  removeBehaviorTreeForce,
  resolveBehaviorRuntimeDir,
  rollbackBehaviorRepo,
  setBehaviorGitBackendForTests,
  type BehaviorGitBackend,
} from './behavior-repo'

const tempDirs: string[] = []

afterEach(() => {
  setBehaviorGitBackendForTests(null)
  for (const dir of tempDirs.splice(0)) removeBehaviorTreeForce(dir)
})

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'superone-m3-migration-'))
  tempDirs.push(dir)
  return dir
}

function makeHistoricalCatalogs(): { v1: BotBehaviorCatalog; v2: BotBehaviorCatalog; v1LegacyFiles: Record<string, string> } {
  const routerV1 = buildCatalogBehaviorEntry({
    id: 'session-router',
    version: '1.0.0',
    hostApiVersion: '^1.0.0',
    supportedEvents: ['message_received'],
    files: {
      'index.ts': 'export async function run() { return { state: { router: "v1" } } }\n',
      'index.test.ts': 'export async function test(t) { t.ok(true) }\n',
    },
  })
  const dispatchV1 = buildCatalogBehaviorEntry({
    id: 'dispatch',
    version: '1.0.0',
    hostApiVersion: '^1.0.0',
    supportedEvents: ['message_received'],
    files: {
      'index.ts': 'export async function run() { return {} }\n',
      'index.test.ts': 'export async function test(t) { t.ok(true) }\n',
    },
  })
  const evolutionV1 = buildCatalogBehaviorEntry({
    id: 'evolution',
    version: '1.0.0',
    hostApiVersion: '^1.0.0',
    supportedEvents: ['message_received', 'session_settled'],
    files: {
      'index.ts': 'export async function run() { return {} }\n',
      'shared.ts': 'export const helper = "v1"\n',
      'index.test.ts': 'export async function test(t) { t.ok(true) }\n',
    },
  })
  const routerV2 = buildCatalogBehaviorEntry({
    id: 'session-router',
    version: '1.1.0',
    hostApiVersion: '^1.0.0',
    supportedEvents: ['message_received', 'session_created'],
    files: {
      'index.ts': 'export async function run() { return { state: { router: "v2" } } }\n',
      'index.test.ts': 'export async function test(t) { t.ok(true) }\n',
    },
  })
  const baseV1 = buildCatalogBaseEntry({
    id: BOT_DEFAULT_BASE_ID,
    version: '1.0.0',
    hostApiVersion: '^1.0.0',
    events: {
      message_received: ['evolution', 'session-router', 'dispatch'],
      session_settled: ['evolution'],
    },
    defaultDependencies: {
      evolution: { version: 'latest' },
      'session-router': { version: 'latest' },
      dispatch: { version: 'latest' },
    },
  })
  const baseV2 = buildCatalogBaseEntry({
    id: BOT_DEFAULT_BASE_ID,
    version: '1.1.0',
    hostApiVersion: '^1.0.0',
    events: {
      message_received: ['evolution', 'session-router', 'dispatch'],
      session_created: ['session-router'],
      session_settled: ['evolution'],
    },
    defaultDependencies: {
      evolution: { version: 'latest' },
      'session-router': { version: 'latest' },
      dispatch: { version: 'latest' },
    },
  })
  const v1: BotBehaviorCatalog = {
    hostApiVersion: '1.0.0',
    bases: [baseV1],
    behaviors: [dispatchV1, evolutionV1, routerV1],
  }
  const v2: BotBehaviorCatalog = {
    hostApiVersion: '1.0.0',
    bases: [baseV1, baseV2],
    behaviors: [dispatchV1, evolutionV1, routerV1, routerV2],
  }
  const v1LegacyFiles: Record<string, string> = {
    'pipeline.json': `${JSON.stringify(baseV1.events, null, 2)}\n`,
    'session-router/index.ts': routerV1.files['index.ts']!,
    'session-router/index.test.ts': routerV1.files['index.test.ts']!,
    'dispatch/index.ts': dispatchV1.files['index.ts']!,
    'dispatch/index.test.ts': dispatchV1.files['index.test.ts']!,
    'evolution/index.ts': evolutionV1.files['index.ts']!,
    'evolution/shared.ts': evolutionV1.files['shared.ts']!,
    'evolution/index.test.ts': evolutionV1.files['index.test.ts']!,
  }
  return { v1, v2, v1LegacyFiles }
}

describe.each(['system', 'isomorphic'] as const)('M3 behavior migration (%s backend)', (backend: BehaviorGitBackend) => {
  beforeEach(() => {
    setBehaviorGitBackendForTests(backend)
  })

  it('classifies modified helpers/tests, local additions, disabled nodes, deletions, and reordered branches without upgrading in place', async () => {
    const { v1, v2, v1LegacyFiles } = makeHistoricalCatalogs()
    const home = makeTempDir()
    const init = await ensureBehaviorRepo(home, v1LegacyFiles)

    mkdirSync(join(init.behaviorsDir, 'message-filter'), { recursive: true })
    writeFileSync(join(init.behaviorsDir, 'message-filter', 'index.ts'), 'export async function run() { return {} }\n', 'utf8')
    writeFileSync(join(init.behaviorsDir, 'message-filter', 'index.test.ts'), 'export async function test(t) { t.ok(true) }\n', 'utf8')
    writeFileSync(join(init.behaviorsDir, 'evolution', 'shared.ts'), 'export const helper = "custom-helper"\n', 'utf8')
    writeFileSync(
      join(init.behaviorsDir, 'pipeline.json'),
      `${JSON.stringify({
        message_received: ['evolution', 'message-filter', { id: 'session-router', enabled: false }, 'dispatch'],
        session_settled: [],
      }, null, 2)}\n`,
      'utf8',
    )
    const deployedLegacy = await deployBehaviorRepo(init.behaviorsDir, 'Legacy custom deploy')

    writeFileSync(join(init.behaviorsDir, 'message-filter', 'index.ts'), 'export async function run() { return { state: { uncommitted: true } } }\n', 'utf8')

    const classification = await classifyBotBehaviorMigration({
      botHomePath: home,
      mode: null,
      catalog: v2,
      historicalCatalogs: [v1],
    })
    expect(classification.alreadyMigrated).toBe(false)
    expect(classification.mode).toBe('unset')
    expect(classification.effectiveMode).toBe('custom')
    expect(classification.hasReliableBaseline).toBe(true)
    expect(classification.hasUncommittedDraft).toBe(true)
    expect(classification.unchangedBuiltins.sort()).toEqual(['dispatch', 'session-router'])
    expect(classification.modifiedBuiltins).toEqual(['evolution'])
    expect(classification.localBehaviors).toEqual(['message-filter'])
    expect(classification.editedEvents).toEqual(['message_received'])
    expect(classification.replacedEvents).toEqual(['session_settled'])
    expect(classification.declaration?.dependencies?.evolution?.source).toBe('local')
    expect(classification.declaration?.events?.session_settled).toEqual({ replace: [] })

    const migrated = await migrateBotBehaviorRepo({
      botHomePath: home,
      mode: null,
      catalog: v2,
      historicalCatalogs: [v1],
    })
    expect(migrated.status).toBe('migrated')
    expect(migrated.previousDeployedCommit).toBe(deployedLegacy.commitHash)
    expect(migrated.migratedCommit).toBeDefined()

    const preFiles = await readCommitFiles(init.behaviorsDir, deployedLegacy.commitHash)
    const postFiles = await readCommitFiles(init.behaviorsDir, migrated.migratedCommit!)
    expect(canonicalJson(JSON.parse(postFiles['pipeline.json']!))).toBe(canonicalJson(JSON.parse(preFiles['pipeline.json']!)))
    expect(postFiles['session-router/index.ts']).toBe(preFiles['session-router/index.ts'])
    expect(postFiles['evolution/shared.ts']).toBe('export const helper = "custom-helper"\n')
    expect(postFiles['message-filter/index.ts']).toBe('export async function run() { return {} }\n')
    expect(JSON.parse(postFiles[BOT_LOCK_FILE]!).base.version).toBe('1.0.0')

    expect(readFileSync(join(init.behaviorsDir, 'message-filter', 'index.ts'), 'utf8')).toContain('uncommitted: true')

    const secondRun = await migrateBotBehaviorRepo({
      botHomePath: home,
      mode: null,
      catalog: v2,
      historicalCatalogs: [v1],
    })
    expect(secondRun.status).toBe('already_migrated')

    await rollbackBehaviorRepo(init.behaviorsDir, deployedLegacy.commitHash)
    const restoredDir = await resolveBehaviorRuntimeDir(home, 'custom')
    expect(readFileSync(join(restoredDir, 'evolution', 'shared.ts'), 'utf8')).toBe('export const helper = "custom-helper"\n')
  }, 15_000)

  it('preserves exact local tree and explicit event map when merge base is missing (imported directory)', async () => {
    const { v1, v2, v1LegacyFiles } = makeHistoricalCatalogs()
    const home = makeTempDir()
    const behaviorsDir = join(home, 'behaviors')
    for (const [rel, content] of Object.entries(v1LegacyFiles)) {
      const target = join(behaviorsDir, rel)
      mkdirSync(join(target, '..'), { recursive: true })
      writeFileSync(target, content, 'utf8')
    }
    const init = await ensureBehaviorRepo(home, {
      ...v1LegacyFiles,
      'dispatch/index.ts': 'export async function run() { return { state: { differentUpstream: true } } }\n',
    })
    const mainHead = (await getBehaviorRefCommit(init.behaviorsDir, 'refs/heads/main'))!
    await rollbackBehaviorRepo(init.behaviorsDir, mainHead)

    const classification = await classifyBotBehaviorMigration({
      botHomePath: home,
      mode: 'custom',
      catalog: v2,
      historicalCatalogs: [v1],
    })
    expect(classification.hasReliableBaseline).toBe(false)
    expect(classification.mergeBase).toBeNull()
    expect(classification.declaration?.extends).toBeNull()
    expect(classification.localBehaviors.sort()).toEqual(['dispatch', 'evolution', 'session-router'])
    expect(classification.replacedEvents.sort()).toEqual(['message_received', 'session_settled'])

    const migrated = await migrateBotBehaviorRepo({
      botHomePath: home,
      mode: 'custom',
      catalog: v2,
      historicalCatalogs: [v1],
    })
    expect(migrated.status).toBe('migrated')
    const postFiles = await readCommitFiles(init.behaviorsDir, migrated.migratedCommit!)
    expect(JSON.parse(postFiles[BOT_LOCK_FILE]!).base).toBeNull()
    expect(computeFilesDigest({ 'index.ts': postFiles['dispatch/index.ts']! })).toBe(
      computeFilesDigest({ 'index.ts': v1LegacyFiles['dispatch/index.ts']! }),
    )
  }, 15_000)

  it('defers conversion on verification interruption or concurrent deployed edit and resumes safely', async () => {
    const { v1, v2, v1LegacyFiles } = makeHistoricalCatalogs()
    const home = makeTempDir()
    const init = await ensureBehaviorRepo(home, v1LegacyFiles)

    writeFileSync(
      join(init.behaviorsDir, 'pipeline.json'),
      `${JSON.stringify({
        message_received: ['dispatch', 'session-router', 'evolution'],
        session_settled: ['evolution'],
      }, null, 2)}\n`,
      'utf8',
    )
    const deployedLegacy = await deployBehaviorRepo(init.behaviorsDir, 'Reordered pipeline')

    const interrupted = await migrateBotBehaviorRepo({
      botHomePath: home,
      mode: 'custom',
      catalog: v2,
      historicalCatalogs: [v1],
      verifyBeforeActivate: async () => {
        throw new Error('simulated crash before activation')
      },
    })
    expect(interrupted.status).toBe('deferred')
    expect(await getBehaviorRefCommit(init.behaviorsDir, 'refs/heads/deployed')).toBe(deployedLegacy.commitHash)

    const concurrent = await migrateBotBehaviorRepo({
      botHomePath: home,
      mode: 'custom',
      catalog: v2,
      historicalCatalogs: [v1],
      verifyBeforeActivate: async () => {
        writeFileSync(join(init.behaviorsDir, 'evolution', 'shared.ts'), 'export const helper = "concurrent"\n', 'utf8')
        const next = await commitBehaviorRepo(init.behaviorsDir, 'Concurrent commit')
        await rollbackBehaviorRepo(init.behaviorsDir, next.commitHash)
      },
    })
    expect(concurrent.status).toBe('deferred')
    expect(concurrent.reason).toContain('Concurrent deployment')

    const resumed = await migrateBotBehaviorRepo({
      botHomePath: home,
      mode: 'custom',
      catalog: v2,
      historicalCatalogs: [v1],
    })
    expect(resumed.status).toBe('migrated')
    expect(resumed.classification.replacedEvents).toContain('message_received')
    expect(resumed.classification.modifiedBuiltins).toContain('evolution')

    rmSync(join(home, '.behaviors-runtime'), { recursive: true, force: true })
    const runtimeAfter = await resolveBehaviorRuntimeDir(home, 'custom')
    expect(readFileSync(join(runtimeAfter, 'evolution', 'shared.ts'), 'utf8')).toContain('concurrent')
  }, 15_000)

  it('migrates cleanly when explicit empty events are added or omitted and syncs clean main draft to v2 inheritance', async () => {
    const { v1, v2, v1LegacyFiles } = makeHistoricalCatalogs()
    const home = makeTempDir()
    const init = await ensureBehaviorRepo(home, v1LegacyFiles)

    writeFileSync(
      join(init.behaviorsDir, 'pipeline.json'),
      `${JSON.stringify({
        message_received: ['evolution', 'session-router', 'dispatch'],
        session_settled: ['evolution'],
        bot_resumed: [],
      }, null, 2)}\n`,
      'utf8',
    )
    await deployBehaviorRepo(init.behaviorsDir, 'Legacy with explicit empty bot_resumed')

    const migrated = await migrateBotBehaviorRepo({
      botHomePath: home,
      mode: 'custom',
      catalog: v2,
      historicalCatalogs: [v1],
    })
    expect(migrated.status).toBe('migrated')
    const draftJson = JSON.parse(readFileSync(join(init.behaviorsDir, 'pipeline.json'), 'utf8'))
    expect(draftJson.schemaVersion).toBe(2)
    expect(draftJson.extends?.id).toBe(BOT_DEFAULT_BASE_ID)
    expect(draftJson.extends?.version).toBe('latest')
  }, 15_000)

  it('defers migration without losing untracked or uncommitted working-tree edits created during verification', async () => {
    const home = makeTempDir()
    const init = await ensureBehaviorRepo(home, defaultBehaviorFiles())
    const beforeMain = await getBehaviorRefCommit(init.behaviorsDir, 'refs/heads/main')
    const beforeDeployed = await getBehaviorRefCommit(init.behaviorsDir, 'refs/heads/deployed')

    const res = await migrateBotBehaviorRepo({
      botHomePath: home,
      verifyBeforeActivate: async () => {
        writeFileSync(join(init.behaviorsDir, 'draft-note.md'), 'my draft', 'utf8')
        writeFileSync(join(init.behaviorsDir, 'pipeline.json'), '{}', 'utf8')
      },
    })

    expect(res.status).toBe('deferred')
    expect(await getBehaviorRefCommit(init.behaviorsDir, 'refs/heads/main')).toBe(beforeMain)
    expect(await getBehaviorRefCommit(init.behaviorsDir, 'refs/heads/deployed')).toBe(beforeDeployed)
    expect(readFileSync(join(init.behaviorsDir, 'draft-note.md'), 'utf8')).toBe('my draft')
    expect(readFileSync(join(init.behaviorsDir, 'pipeline.json'), 'utf8')).toBe('{}')
  })

  it('preserves root-level helper files and non-node shared modules in both workspace and migrated snapshot', async () => {
    const home = makeTempDir()
    const init = await ensureBehaviorRepo(home, defaultBehaviorFiles())
    writeFileSync(join(init.behaviorsDir, 'helper.ts'), 'export const flag = true\n', 'utf8')
    mkdirSync(join(init.behaviorsDir, 'shared-utils'), { recursive: true })
    writeFileSync(join(init.behaviorsDir, 'shared-utils', 'util.ts'), 'export const tag = "shared"\n', 'utf8')
    const dispatchPath = join(init.behaviorsDir, 'dispatch', 'index.ts')
    const origDispatch = readFileSync(dispatchPath, 'utf8')
    writeFileSync(
      dispatchPath,
      `import { flag } from '../helper.ts'\nimport { tag } from '../shared-utils/util.ts'\nvoid flag\nvoid tag\n${origDispatch}`,
      'utf8',
    )
    await deployBehaviorRepo(init.behaviorsDir, 'add helper')

    const migrated = await migrateBotBehaviorRepo({ botHomePath: home })
    expect(migrated.status).toBe('migrated')
    expect(migrated.migratedCommit).toBeTruthy()

    expect(readFileSync(join(init.behaviorsDir, 'helper.ts'), 'utf8')).toBe('export const flag = true\n')
    expect(readFileSync(join(init.behaviorsDir, 'shared-utils', 'util.ts'), 'utf8')).toBe('export const tag = "shared"\n')

    const snapshotFiles = await readCommitFiles(init.behaviorsDir, migrated.migratedCommit!)
    expect(snapshotFiles['helper.ts']).toBe('export const flag = true\n')
    expect(snapshotFiles['shared-utils/util.ts']).toBe('export const tag = "shared"\n')

    const runtimeDir = await resolveBehaviorRuntimeDir(home, 'custom')
    expect(readFileSync(join(runtimeDir, 'helper.ts'), 'utf8')).toBe('export const flag = true\n')
    expect(readFileSync(join(runtimeDir, 'shared-utils', 'util.ts'), 'utf8')).toBe('export const tag = "shared"\n')
  }, 15_000)
})
