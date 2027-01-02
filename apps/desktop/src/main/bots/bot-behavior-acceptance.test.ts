import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, describe, expect, it } from 'vitest'
import type { BotBehaviorCatalog, BotPipelineDeclaration } from '@superone/shared/bot-program'
import {
  BOT_DEFAULT_BASE_ID,
  buildCatalogBaseEntry,
  buildCatalogBehaviorEntry,
  getBehaviorRefCommit,
  getResolveBotPipelineCallCount,
  removeBehaviorTreeForce,
  setBehaviorGitBackendForTests,
  type BehaviorGitBackend,
} from '@superone/runtime/bot'
import { BotBehaviorAutoUpdater } from './bot-behavior-updater'
import { BotBehaviorsService } from './bot-behaviors-service'
import { executeBotBehavior } from '../mcp/bot-behavior-tools'

function makeAcceptanceCatalogs(): {
  cat1: BotBehaviorCatalog
  cat2: BotBehaviorCatalog
  cat3: BotBehaviorCatalog
  catMissingAnchor: BotBehaviorCatalog
  catIncompatiblePeer: BotBehaviorCatalog
  catFailingLocal: BotBehaviorCatalog
} {
  const evolution1 = buildCatalogBehaviorEntry({
    id: 'evolution',
    version: '1.0.0',
    hostApiVersion: '^1.0.0',
    supportedEvents: ['message_received', 'session_settled'],
    files: {
      'index.ts': 'export async function run() { return {} }\n',
      'index.test.ts': 'export async function test(t) { t.ok(await t.runBehavior("./index.ts", { type: "message_received" })) }\n',
    },
  })
  const router1 = buildCatalogBehaviorEntry({
    id: 'session-router',
    version: '1.0.0',
    hostApiVersion: '^1.0.0',
    supportedEvents: ['message_received'],
    peerRequirements: [{ behaviorId: 'dispatch', range: '^1.0.0' }],
    stateContract: {
      produces: ['route.single'],
      requiresConsumerCapabilities: [{ behaviorId: 'dispatch', capabilities: ['route.single'] }],
    },
    files: {
      'index.ts': 'export async function run(event) { if (event.type !== "message_received") return {}; return { state: { router: "1.0.0" } } }\n',
      'index.test.ts': 'export async function test(t) { const r = await t.runBehavior("./index.ts", { type: "message_received" }); t.equal(r.state.router, "1.0.0") }\n',
    },
  })
  const router2 = buildCatalogBehaviorEntry({
    id: 'session-router',
    version: '1.1.0',
    hostApiVersion: '^1.0.0',
    supportedEvents: ['message_received', 'session_created'],
    peerRequirements: [{ behaviorId: 'dispatch', range: '^1.0.0' }],
    stateContract: {
      produces: ['route.single'],
      requiresConsumerCapabilities: [{ behaviorId: 'dispatch', capabilities: ['route.single'] }],
    },
    files: {
      'index.ts':
        'export async function run(event, ctx) { if (event.type === "session_created") { await ctx.kv.set("createdSession", event.sessionId); return {} } return { state: { router: "1.1.0" } } }\n',
      'index.test.ts':
        'export async function test(t) { const r = await t.runBehavior("./index.ts", { type: "message_received" }); t.equal(r.state.router, "1.1.0"); await t.runBehavior("./index.ts", { type: "session_created", sessionId: "s-1" }) }\n',
    },
  })
  const routerBadPeer = buildCatalogBehaviorEntry({
    id: 'session-router',
    version: '2.0.0',
    hostApiVersion: '^1.0.0',
    supportedEvents: ['message_received', 'session_created'],
    peerRequirements: [{ behaviorId: 'dispatch', range: '^2.0.0' }],
    files: {
      'index.ts': 'export async function run() { return { state: { router: "2.0.0" } } }\n',
      'index.test.ts': 'export async function test(t) { t.ok(true) }\n',
    },
  })
  const routerBreaksFilter = buildCatalogBehaviorEntry({
    id: 'session-router',
    version: '1.2.0',
    hostApiVersion: '^1.0.0',
    supportedEvents: ['message_received', 'session_created'],
    peerRequirements: [{ behaviorId: 'dispatch', range: '^1.0.0' }],
    files: {
      'index.ts': 'export async function run() { return { state: { router: "1.2.0" } } }\n',
      'index.test.ts': 'export async function test(t) { t.equal(1, 2) }\n',
    },
  })
  const router3 = buildCatalogBehaviorEntry({
    id: 'session-router',
    version: '1.3.0',
    hostApiVersion: '^1.0.0',
    supportedEvents: ['message_received', 'session_created'],
    peerRequirements: [{ behaviorId: 'dispatch', range: '^1.0.0' }],
    stateContract: {
      produces: ['route.single'],
      requiresConsumerCapabilities: [{ behaviorId: 'dispatch', capabilities: ['route.single'] }],
    },
    files: {
      'index.ts':
        'export async function run(event, ctx) { if (event.type === "session_created") { await ctx.kv.set("createdSession", event.sessionId); return {} } return { state: { router: "1.3.0" } } }\n',
      'index.test.ts':
        'export async function test(t) { const r = await t.runBehavior("./index.ts", { type: "message_received" }); t.equal(r.state.router, "1.3.0"); await t.runBehavior("./index.ts", { type: "session_created", sessionId: "s-3" }) }\n',
    },
  })
  const dispatch1 = buildCatalogBehaviorEntry({
    id: 'dispatch',
    version: '1.0.0',
    hostApiVersion: '^1.0.0',
    supportedEvents: ['message_received'],
    peerRequirements: [{ behaviorId: 'session-router', range: '^1.0.0' }],
    stateContract: { consumes: ['route.single'] },
    files: {
      'index.ts':
        'export async function run(_event, ctx) { const act = await ctx.actions.call("stamp", {}); await ctx.home.post({ dispatch: "1.0.0", router: ctx.state.router, filtered: ctx.state.filtered, act }); return {} }\n',
      'index.test.ts':
        'export async function test(t) { t.ok(await t.runBehavior("./index.ts", { type: "message_received" }, { actions: { call: async () => "ok" } })) }\n',
    },
  })
  const dispatch2 = buildCatalogBehaviorEntry({
    id: 'dispatch',
    version: '1.1.0',
    hostApiVersion: '^1.0.0',
    supportedEvents: ['message_received'],
    peerRequirements: [{ behaviorId: 'session-router', range: '^1.0.0' }],
    stateContract: { consumes: ['route.single'] },
    files: {
      'index.ts':
        'export async function run(_event, ctx) { await ctx.home.post({ dispatch: "1.1.0", router: ctx.state.router }); return {} }\n',
      'index.test.ts': 'export async function test(t) { t.ok(await t.runBehavior("./index.ts", { type: "message_received" })) }\n',
    },
  })

  const base1 = buildCatalogBaseEntry({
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
  const base2 = buildCatalogBaseEntry({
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
  const baseMissingAnchor = buildCatalogBaseEntry({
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

  return {
    cat1: { hostApiVersion: '1.0.0', bases: [base1], behaviors: [dispatch1, evolution1, router1] },
    cat2: { hostApiVersion: '1.0.0', bases: [base1, base2], behaviors: [dispatch1, dispatch2, evolution1, router1, router2] },
    cat3: { hostApiVersion: '1.0.0', bases: [base1, base2], behaviors: [dispatch1, dispatch2, evolution1, router1, router2, router3] },
    catMissingAnchor: {
      hostApiVersion: '1.0.0',
      bases: [base1, base2, baseMissingAnchor],
      behaviors: [dispatch1, dispatch2, evolution1, router1, router2],
    },
    catIncompatiblePeer: {
      hostApiVersion: '1.0.0',
      bases: [base1, base2],
      behaviors: [dispatch1, dispatch2, evolution1, router1, router2, routerBadPeer],
    },
    catFailingLocal: {
      hostApiVersion: '1.0.0',
      bases: [base1, base2],
      behaviors: [dispatch1, dispatch2, evolution1, router1, router2, routerBreaksFilter],
    },
  }
}

describe.each(['system', 'isomorphic'] as const)(
  'M5 full acceptance scenario (%s git backend)',
  (backend: BehaviorGitBackend) => {
    const dirs: string[] = []
    const dbs: Database.Database[] = []

    afterEach(() => {
      setBehaviorGitBackendForTests(null)
      for (const db of dbs.splice(0)) {
        if (db.open) db.close()
      }
      for (const dir of dirs.splice(0)) removeBehaviorTreeForce(dir)
    })

    it('completes all 5 acceptance steps end-to-end with zero per-event resolution and safe auto-updater', async () => {
      setBehaviorGitBackendForTests(backend)
      const { cat1, cat2, cat3, catMissingAnchor, catIncompatiblePeer, catFailingLocal } = makeAcceptanceCatalogs()
      const dir = mkdtempSync(join(tmpdir(), `superone-accept-${backend}-`))
      dirs.push(dir)
      const dbPath = join(dir, 'bot.db')
      let db = new Database(dbPath)
      dbs.push(db)

      let activeCatalog = cat1
      const meta = {
        botId: 'bot-accept',
        homePath: dir,
        spec: {
          version: 1 as const,
          name: 'AcceptBot',
          description: '',
          runtime: { harnessId: 'claude' as const },
          computer: { kind: 'host' as const },
        },
      }
      const makeService = () =>
        new BotBehaviorsService({
          db: () => db,
          resolveBot: (id) => (id === meta.botId ? meta : null),
          getCatalog: () => activeCatalog,
        })
      let service = makeService()
      const toolRuntime = () => ({
        behaviors: service,
        resolveBotForSession: (sessionId: string) =>
          sessionId === 'sess-evo' ? { botId: meta.botId, homePath: dir, role: 'work' } : null,
      })

      const ws = await service.ensureWorkspace(dir)
      writeFileSync(join(ws.actionsDir, 'stamp.ts'), 'export async function run() { return "stamp-v1" }\n', 'utf8')
      writeFileSync(
        join(ws.actionsDir, 'stamp.test.ts'),
        'export async function test(t) { t.equal(await t.runAction("./stamp.ts"), "stamp-v1") }\n',
        'utf8',
      )
      mkdirSync(join(ws.behaviorsDir, 'message-filter'), { recursive: true })
      writeFileSync(
        join(ws.behaviorsDir, 'message-filter', 'index.ts'),
        'export async function run() { return { state: { filtered: "v1" } } }\n',
        'utf8',
      )
      writeFileSync(
        join(ws.behaviorsDir, 'message-filter', 'index.test.ts'),
        'export async function test(t) { const r = await t.runBehavior("./index.ts", { type: "message_received" }); t.equal(r.state.filtered, "v1") }\n',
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
          message_received: { edits: [{ before: 'session-router', insert: 'message-filter' }] },
        },
      }
      await service.savePipeline(meta.botId, decl)
      const resolveBeforeDeploy = getResolveBotPipelineCallCount()
      const release1View = await service.deploy(meta.botId, 'Release 1: local filter + pinned dispatch')
      expect(getResolveBotPipelineCallCount()).toBeGreaterThan(resolveBeforeDeploy)
      const release1Hash = release1View.repo!.deployedCommit!
      expect(await service.hasEventSubscription(meta.botId, 'session_created')).toBe(false)

      writeFileSync(join(ws.actionsDir, 'stamp.ts'), 'export async function run() { return "stamp-v2-unpublished" }\n', 'utf8')
      writeFileSync(
        join(ws.behaviorsDir, 'message-filter', 'index.ts'),
        'export async function run() { return { state: { filtered: "committed-draft" } } }\n',
        'utf8',
      )
      await service.commit(meta.botId, 'Committed undeployed filter edit')
      writeFileSync(
        join(ws.behaviorsDir, 'message-filter', 'index.ts'),
        'export async function run() { return { state: { filtered: "uncommitted-draft" } } }\n',
        'utf8',
      )

      activeCatalog = cat2
      const updater = new BotBehaviorAutoUpdater({
        listBots: () => [
          { botId: meta.botId, computerKind: 'host', paused: false },
          { botId: 'bot-remote', computerKind: 'remote', paused: false },
        ],
        applyUpdate: (botId, opts) => service.applyAutomaticUpdate(botId, opts),
        maxConcurrency: 2,
      })
      const updateResults = await updater.reconcileNow({ catalog: cat2 })
      expect(updateResults.get(meta.botId)?.status).toBe('updated')
      expect(updateResults.has('bot-remote')).toBe(false)

      const afterAuto = await service.getView(meta.botId)
      expect(afterAuto.lock?.base?.version).toBe('1.1.0')
      expect(afterAuto.lock?.dependencies['session-router']?.version).toBe('1.1.0')
      expect(afterAuto.lock?.dependencies.dispatch?.version).toBe('1.0.0')
      expect(afterAuto.repo?.revisions.some((r) => r.origin === 'auto_update')).toBe(true)
      expect(readFileSync(join(ws.behaviorsDir, 'message-filter', 'index.ts'), 'utf8')).toContain('uncommitted-draft')

      const posts: unknown[] = []
      const resolveBeforeEvents = getResolveBotPipelineCallCount()
      const subCreated = await service.resolveSubscribedRuntimeDir(meta.botId, 'session_created')
      expect(subCreated.subscribed).toBe(true)
      await service.executePipeline(
        meta.botId,
        'session_created',
        { type: 'session_created', sessionId: 'sess-created-1', role: 'home' },
        { runtimeDir: subCreated.runtimeDir },
      )
      await service.executePipeline(
        meta.botId,
        'message_received',
        { type: 'message_received', text: 'hello' },
        {
          homePost: async (p) => { posts.push(p); return { entryId: 'e1', deduplicated: false } },
        },
      )
      expect(getResolveBotPipelineCallCount()).toBe(resolveBeforeEvents)
      expect(posts).toEqual([{ dispatch: '1.0.0', router: '1.1.0', filtered: 'v1', act: 'stamp-v1' }])

      writeFileSync(
        join(ws.behaviorsDir, 'message-filter', 'index.ts'),
        'export async function run() { return { state: { filtered: "v1" } } }\n',
        'utf8',
      )
      writeFileSync(join(ws.actionsDir, 'stamp.ts'), 'export async function run() { return "stamp-v1" }\n', 'utf8')
      await service.toggleBehaviorNode(meta.botId, 'session_created', 'session-router', false, {
        hostAuthorized: true,
        source: 'ui_toggle',
        sourceRef: 'ui:accept-3',
      })
      await service.deploy(meta.botId, 'User disables router on session_created')
      expect(await service.hasEventSubscription(meta.botId, 'session_created')).toBe(false)

      await executeBotBehavior(
        {
          action: 'configure',
          eventType: 'message_received',
          edits: [{ after: 'evolution', insert: 'message-filter' }],
        },
        'sess-evo',
        toolRuntime(),
      )
      await executeBotBehavior({ action: 'deploy', message: 'Agent adjusts message_received' }, 'sess-evo', toolRuntime())

      await expect(
        executeBotBehavior(
          { action: 'configure', eventType: 'session_created', clearEventOverride: true },
          'sess-evo',
          toolRuntime(),
        ),
      ).rejects.toThrow(/constraint/i)

      const workingBeforeErrors = (await service.getView(meta.botId)).repo!.deployedCommit!

      activeCatalog = catMissingAnchor
      const resAnchor = await service.applyAutomaticUpdate(meta.botId, { catalog: catMissingAnchor })
      expect(resAnchor.status).toBe('blocked')
      expect(service.getUpdateDiagnostic(meta.botId)?.code).toBe('missing_anchor')
      expect((await service.getView(meta.botId)).repo?.deployedCommit).toBe(workingBeforeErrors)

      const deduped = await service.applyAutomaticUpdate(meta.botId, { catalog: catMissingAnchor })
      expect(deduped.status).toBe('skipped')

      activeCatalog = catIncompatiblePeer
      const resPeer = await service.applyAutomaticUpdate(meta.botId, { catalog: catIncompatiblePeer })
      expect(resPeer.status).toBe('blocked')
      expect(service.getUpdateDiagnostic(meta.botId)?.code).toBe('incompatible_peer')
      expect((await service.getView(meta.botId)).repo?.deployedCommit).toBe(workingBeforeErrors)

      activeCatalog = catFailingLocal
      const resFailing = await service.applyAutomaticUpdate(meta.botId, { catalog: catFailingLocal })
      expect(resFailing.status).toBe('failed')
      expect(service.getUpdateDiagnostic(meta.botId)?.code).toBe('validation_failed')
      expect((await service.getView(meta.botId)).repo?.deployedCommit).toBe(workingBeforeErrors)

      activeCatalog = cat2
      await service.deploy(meta.botId, 'Repair deploy clears diagnostic')
      expect(service.getUpdateDiagnostic(meta.botId)).toBeNull()

      const autoForRollback = await service.applyAutomaticUpdate(meta.botId, { catalog: cat2 })
      expect(autoForRollback.status).toBe('up_to_date')

      const rolledBack = await service.rollback(meta.botId, release1Hash)
      expect(rolledBack.repo?.deployedCommit).toBe(release1Hash)

      db.close()
      removeBehaviorTreeForce(join(dir, '.behaviors-runtime'))
      db = new Database(dbPath)
      dbs.push(db)
      service = makeService()

      expect(await getBehaviorRefCommit(ws.behaviorsDir, 'refs/heads/deployed')).toBe(release1Hash)
      expect(await service.hasEventSubscription(meta.botId, 'session_created')).toBe(false)
      posts.length = 0
      await service.executePipeline(
        meta.botId,
        'message_received',
        { type: 'message_received', text: 'after-restart' },
        { homePost: async (p) => { posts.push(p); return { entryId: 'e2', deduplicated: false } } },
      )
      expect(posts).toEqual([{ dispatch: '1.0.0', router: '1.0.0', filtered: 'v1', act: 'stamp-v1' }])

      const postRestartUpdater = new BotBehaviorAutoUpdater({
        listBots: () => [{ botId: meta.botId, computerKind: 'host', paused: false }],
        applyUpdate: (botId, opts) => service.applyAutomaticUpdate(botId, opts),
        maxConcurrency: 2,
      })
      const sameCatResults = await postRestartUpdater.reconcileNow({ catalog: cat2 })
      expect(sameCatResults.get(meta.botId)).toEqual({ status: 'skipped', reason: 'suppressed_by_rollback' })
      expect(await getBehaviorRefCommit(ws.behaviorsDir, 'refs/heads/deployed')).toBe(release1Hash)

      activeCatalog = cat3
      const newerCatResults = await postRestartUpdater.reconcileNow({ catalog: cat3 })
      expect(newerCatResults.get(meta.botId)?.status).toBe('updated')
      const afterNewer = await service.getView(meta.botId)
      expect(afterNewer.lock?.dependencies['session-router']?.version).toBe('1.3.0')

      postRestartUpdater.suspend()
      expect(postRestartUpdater.isSuspended()).toBe(true)
      const suspendedRes = await postRestartUpdater.reconcileBot(meta.botId, { catalog: cat3 })
      expect(suspendedRes).toEqual({ status: 'skipped', reason: 'suspended' })
      expect(existsSync(join(ws.behaviorsDir, 'pipeline.json'))).toBe(true)
      postRestartUpdater.dispose()
      updater.dispose()
    }, 90_000)
  },
)
