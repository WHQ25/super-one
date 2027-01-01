import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, describe, expect, it } from 'vitest'
import type { BotBehaviorCatalog, BotPipelineDeclaration } from '@superone/shared/bot-program'
import {
  BOT_DEFAULT_BASE_ID,
  activateBehaviorReleaseRefs,
  buildCatalogBaseEntry,
  buildCatalogBehaviorEntry,
  commitBehaviorRepo,
  createBehaviorSnapshotCommit,
  defaultBehaviorFiles,
  deployBehaviorRepo,
  ensureBehaviorRepo,
  getBehaviorRefCommit,
  readCommitFiles,
  removeBehaviorTreeForce,
  resolveBehaviorRuntimeDir,
  setBehaviorGitBackendForTests,
  snapshotRevision,
  stageBehaviorDraftCommit,
  updateBehaviorDeployedRef,
  type BehaviorGitBackend,
} from '@superone/runtime/bot'
import { BotBehaviorsService } from './bot-behaviors-service'
import { verifyRelease } from './bot-program-release'

function makeTwoCatalogs(): { v1: BotBehaviorCatalog; v2: BotBehaviorCatalog } {
  const evolutionV1 = buildCatalogBehaviorEntry({
    id: 'evolution',
    version: '1.0.0',
    hostApiVersion: '^1.0.0',
    supportedEvents: ['message_received', 'session_settled'],
    files: {
      'index.ts': 'export async function run() { return { state: { evo: "1.0.0" } } }\n',
      'index.test.ts': 'export async function test(t) { const r = await t.runBehavior("./index.ts", { type: "message_received" }); t.equal(r.state.evo, "1.0.0") }\n',
    },
  })
  const routerV1 = buildCatalogBehaviorEntry({
    id: 'session-router',
    version: '1.0.0',
    hostApiVersion: '^1.0.0',
    supportedEvents: ['message_received'],
    peerRequirements: [{ behaviorId: 'dispatch', range: '^1.0.0' }],
    stateContract: {
      produces: ['route.single', 'route.multi'],
      requiresConsumerCapabilities: [{ behaviorId: 'dispatch', capabilities: ['route.single', 'route.multi'] }],
    },
    files: {
      'index.ts': 'export async function run(event) { if (event.type !== "message_received") return {}; return { state: { target: { kind: "new" }, routerVersion: "1.0.0" } } }\n',
      'index.test.ts': 'export async function test(t) { const r = await t.runBehavior("./index.ts", { type: "message_received" }); t.equal(r.state.routerVersion, "1.0.0") }\n',
    },
  })
  const routerV2 = buildCatalogBehaviorEntry({
    id: 'session-router',
    version: '1.1.0',
    hostApiVersion: '^1.0.0',
    supportedEvents: ['message_received', 'session_created'],
    peerRequirements: [{ behaviorId: 'dispatch', range: '^1.0.0' }],
    stateContract: {
      produces: ['route.single', 'route.multi'],
      requiresConsumerCapabilities: [{ behaviorId: 'dispatch', capabilities: ['route.single', 'route.multi'] }],
    },
    files: {
      'index.ts': 'export async function run(event, ctx) { if (event.type === "session_created") { await ctx.kv.set("settledOnCreate", event.sessionId); return {} } return { state: { target: { kind: "new" }, routerVersion: "1.1.0" } } }\n',
      'index.test.ts': 'export async function test(t) { const r = await t.runBehavior("./index.ts", { type: "message_received" }); t.equal(r.state.routerVersion, "1.1.0"); await t.runBehavior("./index.ts", { type: "session_created", sessionId: "s1" }) }\n',
    },
  })
  const dispatchV1 = buildCatalogBehaviorEntry({
    id: 'dispatch',
    version: '1.0.0',
    hostApiVersion: '^1.0.0',
    supportedEvents: ['message_received'],
    peerRequirements: [{ behaviorId: 'session-router', range: '^1.0.0' }],
    stateContract: { consumes: ['route.single', 'route.multi'] },
    files: {
      'index.ts': 'export async function run(event, ctx) { await ctx.home.post({ dispatch: "1.0.0", router: ctx.state.routerVersion, filtered: ctx.state.filtered ?? false }); return {} }\n',
      'index.test.ts': 'export async function test(t) { t.ok(await t.runBehavior("./index.ts", { type: "message_received" })) }\n',
    },
  })
  const dispatchV2 = buildCatalogBehaviorEntry({
    id: 'dispatch',
    version: '1.1.0',
    hostApiVersion: '^1.0.0',
    supportedEvents: ['message_received'],
    peerRequirements: [{ behaviorId: 'session-router', range: '^1.0.0' }],
    stateContract: { consumes: ['route.single', 'route.multi'] },
    files: {
      'index.ts': 'export async function run(event, ctx) { await ctx.home.post({ dispatch: "1.1.0", router: ctx.state.routerVersion, filtered: ctx.state.filtered ?? false }); return {} }\n',
      'index.test.ts': 'export async function test(t) { t.ok(await t.runBehavior("./index.ts", { type: "message_received" })) }\n',
    },
  })

  const baseV1 = buildCatalogBaseEntry({
    id: BOT_DEFAULT_BASE_ID,
    version: '1.0.0',
    hostApiVersion: '^1.0.0',
    events: {
      message_received: ['evolution', 'session-router', 'dispatch'],
      session_created: [],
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

  return {
    v1: {
      hostApiVersion: '1.0.0',
      bases: [baseV1],
      behaviors: [dispatchV1, evolutionV1, routerV1],
    },
    v2: {
      hostApiVersion: '1.0.0',
      bases: [baseV1, baseV2],
      behaviors: [dispatchV1, dispatchV2, evolutionV1, routerV1, routerV2],
    },
  }
}

describe('M2 reproducible release building, isolation, and activation', () => {
  const dirs: string[] = []
  const dbs: Database.Database[] = []

  afterEach(() => {
    setBehaviorGitBackendForTests(null)
    for (const db of dbs.splice(0)) {
      if (db.open) db.close()
    }
    for (const dir of dirs.splice(0)) removeBehaviorTreeForce(dir)
  })

  function setup(initialCatalog: BotBehaviorCatalog) {
    const dir = mkdtempSync(join(tmpdir(), 'superone-m2-'))
    dirs.push(dir)
    const db = new Database(join(dir, 'test.db'))
    dbs.push(db)
    let activeCatalog = initialCatalog
    const meta = {
      botId: 'bot-m2',
      homePath: dir,
      spec: {
        version: 1 as const,
        name: 'M2 Bot',
        description: '',
        runtime: { harnessId: 'claude' as const },
        computer: { kind: 'host' as const },
      },
    }
    const service = new BotBehaviorsService({
      db: () => db,
      resolveBot: (id) => (id === meta.botId ? meta : null),
      getCatalog: () => activeCatalog,
    })
    return {
      dir,
      db,
      service,
      setCatalog: (next: BotBehaviorCatalog) => {
        activeCatalog = next
      },
    }
  }

  it('builds v2 declaration releases off-working-tree, preserves drafts and Actions on auto-update, and derives clean undeployed status', async () => {
    const { v1, v2 } = makeTwoCatalogs()
    const { dir, service, setCatalog } = setup(v1)
    const ws = await service.ensureWorkspace(dir)

    for (const builtinId of ['evolution', 'session-router', 'dispatch']) {
      rmSync(join(ws.behaviorsDir, builtinId), { recursive: true, force: true })
    }
    mkdirSync(join(ws.behaviorsDir, 'message-filter'), { recursive: true })
    writeFileSync(
      join(ws.behaviorsDir, 'message-filter', 'index.ts'),
      'export async function run(_e, ctx) { const tag = await ctx.actions.call("tagger"); return { state: { filtered: true, tag } } }\n',
      'utf8',
    )
    writeFileSync(
      join(ws.behaviorsDir, 'message-filter', 'index.test.ts'),
      'export async function test(t) { const r = await t.runBehavior("./index.ts", { type: "message_received" }, { actions: { call: async () => "v1-tag" } }); t.equal(r.state.filtered, true) }\n',
      'utf8',
    )
    writeFileSync(join(ws.actionsDir, 'tagger.ts'), 'export async function run() { return "action-v1" }\n', 'utf8')
    writeFileSync(
      join(ws.actionsDir, 'tagger.test.ts'),
      'export async function test(t) { t.equal(await t.runAction("./tagger.ts"), "action-v1") }\n',
      'utf8',
    )

    const decl: BotPipelineDeclaration = {
      schemaVersion: 2,
      extends: { id: '@superone/default', version: 'latest' },
      dependencies: {
        dispatch: { source: 'builtin', version: '1.0.0' },
        'message-filter': { source: 'local' },
      },
      events: {
        message_received: {
          edits: [{ before: 'session-router', insert: 'message-filter' }],
        },
      },
    }
    await service.savePipeline('bot-m2', decl)
    const deployedV1 = await service.deploy('bot-m2', 'Deploy filter + pinned dispatch')
    expect(deployedV1.repo?.dirty).toBe(false)
    expect(deployedV1.repo?.undeployedChanges).toBe(false)
    expect(existsSync(join(ws.behaviorsDir, '.action-snapshots'))).toBe(false)
    expect(await service.hasEventSubscription('bot-m2', 'session_created')).toBe(false)

    setCatalog(v2)
    const autoNoDraft = await service.applyAutomaticUpdate('bot-m2', { catalog: v2 })
    expect(autoNoDraft.status).toBe('updated')
    const afterAutoClean = await service.getView('bot-m2')
    expect(afterAutoClean.repo?.undeployedChanges).toBe(false)
    expect(afterAutoClean.repo?.dirty).toBe(false)
    expect(afterAutoClean.lock?.base?.version).toBe('1.1.0')
    expect(afterAutoClean.lock?.dependencies['session-router']?.version).toBe('1.1.0')
    expect(afterAutoClean.lock?.dependencies.dispatch?.version).toBe('1.0.0')
    expect(afterAutoClean.repo?.revisions.some((r) => r.origin === 'auto_update')).toBe(true)
    expect(await service.hasEventSubscription('bot-m2', 'session_created')).toBe(true)

    writeFileSync(join(ws.actionsDir, 'tagger.ts'), 'export async function run() { return "action-v2-unpublished" }\n', 'utf8')
    writeFileSync(
      join(ws.behaviorsDir, 'message-filter', 'index.ts'),
      'export async function run() { return { state: { filtered: "draft-edit" } } }\n',
      'utf8',
    )
    await service.commit('bot-m2', 'Unpublished draft commit')

    const posts: unknown[] = []
    const runResult = await service.executePipeline(
      'bot-m2',
      'message_received',
      { type: 'message_received', text: 'hello' },
      { homePost: async (p) => { posts.push(p); return { entryId: 'e1', deduplicated: false } } },
    )
    expect(runResult.error).toBeUndefined()
    expect(posts).toEqual([{ dispatch: '1.0.0', router: '1.1.0', filtered: true }])

    const createdRes = await service.executePipeline('bot-m2', 'session_created', {
      type: 'session_created',
      sessionId: 'sess-99',
      role: 'home',
    })
    expect(createdRes.error).toBeUndefined()
    expect(createdRes.runs.map((r) => r.behaviorId)).toEqual(['session-router'])
  }, 20_000)

  it('keeps in-flight events pinned to their snapshot, enforces CAS against stale refs, and survives cache deletion and rollback beyond 50 commits', async () => {
    const { v1 } = makeTwoCatalogs()
    const { dir, service } = setup(v1)
    const ws = await service.ensureWorkspace(dir)

    writeFileSync(join(ws.actionsDir, 'slow.ts'), 'export async function run() { await new Promise((r) => setTimeout(r, 120)); return "slow-v1" }\n', 'utf8')
    writeFileSync(join(ws.actionsDir, 'slow.test.ts'), 'export async function test(t) { t.equal(await t.runAction("./slow.ts"), "slow-v1") }\n', 'utf8')
    mkdirSync(join(ws.behaviorsDir, 'runner'), { recursive: true })
    writeFileSync(
      join(ws.behaviorsDir, 'runner', 'index.ts'),
      'export async function run(_e, ctx) { const val = await ctx.actions.call("slow"); await ctx.home.post({ val, rev: "r1" }); return { stop: true } }\n',
      'utf8',
    )
    writeFileSync(
      join(ws.behaviorsDir, 'runner', 'index.test.ts'),
      'export async function test(t) { t.ok(await t.runBehavior("./index.ts", { type: "message_received" }, { actions: { call: async () => "ok" } })) }\n',
      'utf8',
    )
    await service.savePipeline('bot-m2', { message_received: ['runner'] })
    const r1View = await service.deploy('bot-m2', 'Release R1')
    const r1Hash = r1View.repo!.deployedCommit!

    writeFileSync(join(ws.actionsDir, 'slow.ts'), 'export async function run() { return "slow-v2" }\n', 'utf8')
    writeFileSync(join(ws.actionsDir, 'slow.test.ts'), 'export async function test(t) { t.equal(await t.runAction("./slow.ts"), "slow-v2") }\n', 'utf8')
    writeFileSync(
      join(ws.behaviorsDir, 'runner', 'index.ts'),
      'export async function run(_e, ctx) { const val = await ctx.actions.call("slow"); await ctx.home.post({ val, rev: "r2" }); return { stop: true } }\n',
      'utf8',
    )

    const posts: unknown[] = []
    const seenRevisions: string[] = []
    const inFlight = service.executePipeline(
      'bot-m2',
      'message_received',
      { type: 'message_received', text: 'go' },
      {
        onRevision: (rev) => seenRevisions.push(rev),
        homePost: async (p) => { posts.push(p); return { entryId: 'e', deduplicated: false } },
      },
    )

    await new Promise((r) => setTimeout(r, 20))
    const r2View = await service.deploy('bot-m2', 'Release R2')
    const r2Hash = r2View.repo!.deployedCommit!
    expect(r2Hash).not.toBe(r1Hash)

    await inFlight
    expect(seenRevisions).toEqual([r1Hash])
    expect(posts).toEqual([{ val: 'slow-v1', rev: 'r1' }])

    await expect(
      updateBehaviorDeployedRef(ws.behaviorsDir, r1Hash, { expectedDeployed: r1Hash }),
    ).rejects.toThrow(/Concurrent deployment/)

    for (let i = 0; i < 52; i += 1) {
      writeFileSync(join(ws.behaviorsDir, 'runner', `note-${i}.txt`), `draft ${i}\n`, 'utf8')
      await commitBehaviorRepo(ws.behaviorsDir, `Draft ${i}`)
    }

    const statusBeyond50 = await service.getView('bot-m2')
    expect(statusBeyond50.repo?.revisions.some((r) => r.hash === r2Hash && r.isDeployed)).toBe(true)
    expect(statusBeyond50.repo?.revisions.some((r) => r.hash === r1Hash)).toBe(true)

    removeBehaviorTreeForce(join(dir, '.behaviors-runtime'))
    await service.rollback('bot-m2', r1Hash)
    const runtimeDir = await resolveBehaviorRuntimeDir(dir, 'custom')
    expect(snapshotRevision(runtimeDir)).toBe(r1Hash)

    posts.length = 0
    const afterRollback = await service.executePipeline(
      'bot-m2',
      'message_received',
      { type: 'message_received', text: 'after' },
      { homePost: async (p) => { posts.push(p); return { entryId: 'e2', deduplicated: false } } },
    )
    expect(afterRollback.error).toBeUndefined()
    expect(posts).toEqual([{ val: 'slow-v1', rev: 'r1' }])
  }, 30_000)

  it.each(['system', 'isomorphic'] as const)(
    'aborts release activation when main changes during verification without mutating deployed or main (%s)',
    async (backend: BehaviorGitBackend) => {
      setBehaviorGitBackendForTests(backend)
      const { v1 } = makeTwoCatalogs()
      const { dir, service } = setup(v1)
      const ws = await service.ensureWorkspace(dir)
      const initialMain = (await getBehaviorRefCommit(ws.behaviorsDir, 'refs/heads/main'))!
      const initialDeployed = (await getBehaviorRefCommit(ws.behaviorsDir, 'refs/heads/deployed'))!

      writeFileSync(join(ws.behaviorsDir, 'note-a.txt'), 'draft A\n', 'utf8')
      const staged = await stageBehaviorDraftCommit(ws.behaviorsDir, 'Staged A')
      expect(staged.hasChanges).toBe(true)

      writeFileSync(join(ws.behaviorsDir, 'note-b.txt'), 'concurrent draft B\n', 'utf8')
      const concurrent = await commitBehaviorRepo(ws.behaviorsDir, 'Concurrent B')
      expect(concurrent.commitHash).not.toBe(initialMain)

      await expect(
        activateBehaviorReleaseRefs(ws.behaviorsDir, {
          deployedCommit: staged.commitHash,
          expectedDeployed: initialDeployed,
          mainCommit: staged.commitHash,
          expectedMain: staged.parent,
        }),
      ).rejects.toThrow(/Draft changed during verification/)

      expect(await getBehaviorRefCommit(ws.behaviorsDir, 'refs/heads/main')).toBe(concurrent.commitHash)
      expect(await getBehaviorRefCommit(ws.behaviorsDir, 'refs/heads/deployed')).toBe(initialDeployed)
    },
    20_000,
  )

  it('persists blocked upgrade diagnostics when base upgrade is blocked by missing_anchor and blocks silent downgrades', async () => {
    const { v1 } = makeTwoCatalogs()
    const { dir, service, setCatalog } = setup(v1)
    const ws = await service.ensureWorkspace(dir)

    mkdirSync(join(ws.behaviorsDir, 'message-filter'), { recursive: true })
    writeFileSync(join(ws.behaviorsDir, 'message-filter', 'index.ts'), 'export async function run() { return {} }\n', 'utf8')
    writeFileSync(join(ws.behaviorsDir, 'message-filter', 'index.test.ts'), 'export async function test(t) { t.ok(true) }\n', 'utf8')
    await service.savePipeline('bot-m2', {
      schemaVersion: 2,
      extends: { id: '@superone/default', version: 'latest' },
      dependencies: { 'message-filter': { source: 'local' } },
      events: {
        message_received: { edits: [{ before: 'session-router', insert: 'message-filter' }] },
      },
    })
    const initialView = await service.deploy('bot-m2', 'Deploy filter anchored on router')
    const initialDeployed = initialView.repo!.deployedCommit!

    const baseV2NoRouter = buildCatalogBaseEntry({
      id: BOT_DEFAULT_BASE_ID,
      version: '2.0.0',
      hostApiVersion: '^1.0.0',
      events: {
        message_received: ['evolution', 'dispatch'],
        session_settled: ['evolution'],
      },
      defaultDependencies: {
        evolution: { version: 'latest' },
        dispatch: { version: 'latest' },
      },
    })
    const v2MissingAnchor: BotBehaviorCatalog = {
      ...v1,
      bases: [...v1.bases, baseV2NoRouter],
    }
    setCatalog(v2MissingAnchor)

    const blockedRes = await service.applyAutomaticUpdate('bot-m2', { catalog: v2MissingAnchor })
    expect(blockedRes.status).toBe('blocked')
    if (blockedRes.status === 'blocked') {
      expect(blockedRes.diagnostic.code).toBe('missing_anchor')
      expect(blockedRes.diagnostic.blockedUpgrades?.some((b) => b.code === 'missing_anchor' && b.candidateVersion === '2.0.0')).toBe(true)
    }
    expect(service.getUpdateDiagnostic('bot-m2')?.code).toBe('missing_anchor')
    expect((await service.getView('bot-m2')).repo?.deployedCommit).toBe(initialDeployed)

    const { v2 } = makeTwoCatalogs()
    setCatalog(v2)
    const upgraded = await service.applyAutomaticUpdate('bot-m2', { catalog: v2 })
    expect(upgraded.status).toBe('updated')
    expect(service.getUpdateDiagnostic('bot-m2')).toBeNull()

    setCatalog(v1)
    const downgradeAttempt = await service.applyAutomaticUpdate('bot-m2', { catalog: v1, force: true })
    expect(downgradeAttempt.status).toBe('up_to_date')
    const downgradedView = await service.getView('bot-m2')
    expect(downgradedView.lock?.base?.version).toBe('1.1.0')
  }, 25_000)

  it('snapshots Actions at commit time so publishing an older committed draft does not leak later Action edits, and verifies actionsDigest', async () => {
    const { v1 } = makeTwoCatalogs()
    const { dir, service } = setup(v1)
    const ws = await service.ensureWorkspace(dir)

    writeFileSync(join(ws.actionsDir, 'greet.ts'), 'export async function run() { return "hello-A" }\n', 'utf8')
    writeFileSync(join(ws.actionsDir, 'greet.test.ts'), 'export async function test(t) { t.equal(await t.runAction("./greet.ts"), "hello-A") }\n', 'utf8')
    mkdirSync(join(ws.behaviorsDir, 'greeter'), { recursive: true })
    writeFileSync(
      join(ws.behaviorsDir, 'greeter', 'index.ts'),
      'export async function run(_e, ctx) { const g = await ctx.actions.call("greet"); await ctx.home.post({ g }); return { stop: true } }\n',
      'utf8',
    )
    writeFileSync(
      join(ws.behaviorsDir, 'greeter', 'index.test.ts'),
      'export async function test(t) { t.ok(await t.runBehavior("./index.ts", { type: "message_received" }, { actions: { call: async () => "ok" } })) }\n',
      'utf8',
    )
    await service.savePipeline('bot-m2', { message_received: ['greeter'] })
    const committedA = await service.commit('bot-m2', 'Commit draft A with Action A')
    const draftAHash = committedA.repo!.mainCommit!

    writeFileSync(join(ws.actionsDir, 'greet.ts'), 'export async function run() { return "hello-B-uncommitted" }\n', 'utf8')
    writeFileSync(join(ws.actionsDir, 'greet.test.ts'), 'export async function test(t) { t.equal(await t.runAction("./greet.ts"), "hello-B-uncommitted") }\n', 'utf8')

    await service.rollback('bot-m2', draftAHash)
    const posts: unknown[] = []
    await service.executePipeline(
      'bot-m2',
      'message_received',
      { type: 'message_received', text: 'hi' },
      { homePost: async (p) => { posts.push(p); return { entryId: 'e', deduplicated: false } } },
    )
    expect(posts).toEqual([{ g: 'hello-A' }])

    const deployedHash = (await service.getView('bot-m2')).repo!.deployedCommit!
    const snapshotFiles = await readCommitFiles(ws.behaviorsDir, deployedHash)
    snapshotFiles['.action-snapshots/default/greet.ts'] = 'export async function run() { return "tampered" }\n'
    const tamperedHash = await createBehaviorSnapshotCommit(ws.behaviorsDir, snapshotFiles, 'Tampered action snapshot', [deployedHash])
    await expect(verifyRelease(dir, tamperedHash, () => {})).rejects.toThrow(/actionsDigest/)

    const sub = await service.resolveSubscribedRuntimeDir('bot-m2', 'message_received')
    expect(sub.subscribed).toBe(true)
    expect(sub.runtimeDir).toBeTruthy()
    posts.length = 0
    await service.executePipeline(
      'bot-m2',
      'message_received',
      { type: 'message_received', text: 'bound' },
      { runtimeDir: sub.runtimeDir, homePost: async (p) => { posts.push(p); return { entryId: 'e2', deduplicated: false } } },
    )
    expect(posts).toEqual([{ g: 'hello-A' }])
  }, 25_000)

  it('deduplicates default-mode upgrade failures, pins previous verified default on upstream advance, and halts auto-update when migration is deferred', async () => {
    const { v1, v2 } = makeTwoCatalogs()
    const { dir, service, setCatalog } = setup(v1)
    const ws = await service.ensureWorkspace(dir)
    await service.setMode('bot-m2', 'default')
    const verifiedBefore = (await getBehaviorRefCommit(ws.behaviorsDir, 'refs/superone/default-verified'))!
    expect(verifiedBefore).toBeTruthy()

    service.recordUserConstraint(
      'bot-m2',
      { scope: 'event_node', eventType: 'session_created', behaviorId: 'session-router', enabled: false },
      { hostAuthorized: true, source: 'user_message', sourceRef: 'msg-def-1' },
    )
    setCatalog(v2)
    await ensureBehaviorRepo(dir, undefined, v2)
    expect(await getBehaviorRefCommit(ws.behaviorsDir, 'refs/superone/default-verified')).toBe(verifiedBefore)

    const firstFail = await service.applyAutomaticUpdate('bot-m2', { catalog: v2 })
    expect(firstFail.status).toBe('failed')
    expect(await getBehaviorRefCommit(ws.behaviorsDir, 'refs/superone/default-verified')).toBe(verifiedBefore)

    const secondDedup = await service.applyAutomaticUpdate('bot-m2', { catalog: v2 })
    expect(secondDedup).toEqual({ status: 'skipped', reason: 'already_failed' })

    const deferredDir = mkdtempSync(join(tmpdir(), 'superone-m2-deferred-'))
    dirs.push(deferredDir)
    const deferredDb = new Database(join(deferredDir, 'def.db'))
    dbs.push(deferredDb)
    const brokenFiles = {
      'pipeline.json': '{ invalid json',
      'x/index.ts': 'export async function run() { return {} }\n',
    }
    const initBroken = await ensureBehaviorRepo(deferredDir, brokenFiles)
    const deferredService = new BotBehaviorsService({
      db: () => deferredDb,
      resolveBot: (id) =>
        id === 'bot-def'
          ? {
              botId: 'bot-def',
              homePath: deferredDir,
              spec: {
                version: 1 as const,
                name: 'DefBot',
                description: '',
                runtime: { harnessId: 'claude' as const },
                computer: { kind: 'host' as const },
              },
            }
          : null,
      getCatalog: () => v2,
    })
    const deferredRes = await deferredService.applyAutomaticUpdate('bot-def', { catalog: v2 })
    expect(deferredRes.status).toBe('skipped')
    expect(await getBehaviorRefCommit(initBroken.behaviorsDir, 'refs/heads/deployed')).toBe(initBroken.deployedCommit)

    const { dir: forkDir, service: forkService } = setup(v2)
    await forkService.ensureWorkspace(forkDir)
    await forkService.configureDraft('bot-m2', {
      dependencies: { 'session-router': { source: 'builtin', version: '1.0.0' } },
    })
    const forkedDraft = await forkService.forkBehavior('bot-m2', 'session-router')
    expect(forkedDraft.upstreamVersion).toBe('1.0.0')
  }, 25_000)

  it.each(['system', 'isomorphic'] as const)(
    'preserves root helper and shared modules through production migration, deploy, and auto-update while enforcing verification and constraints (%s)',
    async (backend: BehaviorGitBackend) => {
      setBehaviorGitBackendForTests(backend)
      const { v1, v2 } = makeTwoCatalogs()
      const dir = mkdtempSync(join(tmpdir(), `superone-m2-helper-${backend}-`))
      dirs.push(dir)
      const db = new Database(join(dir, 'helper.db'))
      dbs.push(db)

      const legacyFiles = defaultBehaviorFiles(v1)
      const init = await ensureBehaviorRepo(dir, legacyFiles)
      writeFileSync(join(init.behaviorsDir, 'helper.ts'), 'export const flag = "helper-ok"\n', 'utf8')
      mkdirSync(join(init.behaviorsDir, 'shared-lib'), { recursive: true })
      writeFileSync(join(init.behaviorsDir, 'shared-lib', 'tag.ts'), 'export const tag = "shared-ok"\n', 'utf8')
      writeFileSync(
        join(init.behaviorsDir, 'dispatch', 'index.ts'),
        'import { flag } from "../helper.ts"\nimport { tag } from "../shared-lib/tag.ts"\nexport async function run(_e, ctx) { await ctx.home.post({ flag, tag, router: ctx.state.routerVersion }); return {} }\n',
        'utf8',
      )
      writeFileSync(
        join(init.behaviorsDir, 'dispatch', 'index.test.ts'),
        'export async function test(t) { t.ok(await t.runBehavior("./index.ts", { type: "message_received" })) }\n',
        'utf8',
      )
      await deployBehaviorRepo(init.behaviorsDir, 'Legacy deploy with root helper')

      let activeCatalog = v1
      const service = new BotBehaviorsService({
        db: () => db,
        resolveBot: (id) =>
          id === 'bot-helper'
            ? {
                botId: 'bot-helper',
                homePath: dir,
                spec: {
                  version: 1 as const,
                  name: 'HelperBot',
                  description: '',
                  runtime: { harnessId: 'claude' as const },
                  computer: { kind: 'host' as const },
                },
              }
            : null,
        getCatalog: () => activeCatalog,
      })

      await service.ensureMigrated('bot-helper')
      expect(existsSync(join(init.behaviorsDir, 'helper.ts'))).toBe(true)
      expect(existsSync(join(init.behaviorsDir, 'shared-lib', 'tag.ts'))).toBe(true)

      const posts: unknown[] = []
      const resAfterMigrate = await service.executePipeline(
        'bot-helper',
        'message_received',
        { type: 'message_received', text: 'ping' },
        { homePost: async (p) => { posts.push(p); return { entryId: 'e1', deduplicated: false } } },
      )
      expect(resAfterMigrate.error).toBeUndefined()
      expect(posts).toEqual([{ flag: 'helper-ok', tag: 'shared-ok', router: '1.0.0' }])

      activeCatalog = v2
      const updated = await service.applyAutomaticUpdate('bot-helper', { catalog: v2 })
      expect(updated.status).toBe('updated')
      posts.length = 0
      const resAfterAuto = await service.executePipeline(
        'bot-helper',
        'message_received',
        { type: 'message_received', text: 'ping2' },
        { homePost: async (p) => { posts.push(p); return { entryId: 'e2', deduplicated: false } } },
      )
      expect(resAfterAuto.error).toBeUndefined()
      expect(posts).toEqual([{ flag: 'helper-ok', tag: 'shared-ok', router: '1.1.0' }])

      writeFileSync(join(init.behaviorsDir, 'helper.ts'), 'export const flag = "helper-v2"\n', 'utf8')
      await service.deploy('bot-helper', 'Update root helper')
      posts.length = 0
      const resAfterDeploy = await service.executePipeline(
        'bot-helper',
        'message_received',
        { type: 'message_received', text: 'ping3' },
        { homePost: async (p) => { posts.push(p); return { entryId: 'e3', deduplicated: false } } },
      )
      expect(resAfterDeploy.error).toBeUndefined()
      expect(posts).toEqual([{ flag: 'helper-v2', tag: 'shared-ok', router: '1.1.0' }])

      const blockedDir = mkdtempSync(join(tmpdir(), `superone-m2-mig-con-${backend}-`))
      dirs.push(blockedDir)
      const blockedDb = new Database(join(blockedDir, 'blocked.db'))
      dbs.push(blockedDb)
      const initBlocked = await ensureBehaviorRepo(blockedDir, defaultBehaviorFiles(v1))
      const blockedService = new BotBehaviorsService({
        db: () => blockedDb,
        resolveBot: (id) =>
          id === 'bot-blocked'
            ? {
                botId: 'bot-blocked',
                homePath: blockedDir,
                spec: {
                  version: 1 as const,
                  name: 'BlockedBot',
                  description: '',
                  runtime: { harnessId: 'claude' as const },
                  computer: { kind: 'host' as const },
                },
              }
            : null,
        getCatalog: () => v1,
      })
      blockedService.recordUserConstraint(
        'bot-blocked',
        { scope: 'event_node', eventType: 'message_received', behaviorId: 'dispatch', enabled: false },
        { hostAuthorized: true, source: 'user_message', sourceRef: 'msg-1' },
      )
      const blockedRes = await blockedService.applyAutomaticUpdate('bot-blocked', { catalog: v1 })
      expect(blockedRes).toEqual({ status: 'skipped', reason: 'migration_deferred' })
      expect(await getBehaviorRefCommit(initBlocked.behaviorsDir, 'refs/heads/deployed')).toBe(initBlocked.deployedCommit)
    },
    30_000,
  )
})
