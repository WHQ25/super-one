import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, describe, expect, it } from 'vitest'
import type { BotSessionSendInput, BotSessionSendResult } from '@superone/shared/bot-program'
import { removeBehaviorTreeForce, setBehaviorGitBackendForTests } from '@superone/runtime/bot'
import { BotBehaviorsService } from './bot-behaviors-service'

function writeBehavior(behaviorsDir: string, id: string, source: string) {
  const dir = join(behaviorsDir, id)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'index.ts'), source, 'utf8')
  if (id !== 'skip') {
    writeFileSync(
      join(dir, 'index.test.ts'),
      "export async function test(t) { t.ok(await t.runBehavior('./index.ts', { type: 'message_received' })) }",
    )
  }
}

describe('BotBehaviorsService', () => {
  const dirs: string[] = []
  const dbs: Database.Database[] = []

  afterEach(() => {
    setBehaviorGitBackendForTests(null)
    for (const db of dbs.splice(0)) {
      if (db.open) db.close()
    }
    for (const dir of dirs.splice(0)) removeBehaviorTreeForce(dir)
  })

  function setup(
    sessionsSend?: (input: { bot: unknown; event: unknown; payload: BotSessionSendInput }) => Promise<BotSessionSendResult>,
    startRebaseSession?: (input: { bot: unknown; behaviorsDir: string; prompt: string }) => Promise<{ sessionId?: string }>,
    extra?: {
      homeRead?: (input: { bot: unknown; limit?: number }) =>
        | Array<{ role: string; text: string }>
        | { entries: Array<{ role: string; text: string }>; reactions?: Array<{ emoji: string; sentiment?: string; messageExcerpt?: string; createdAt?: string }> }
      sessionSpawn?: (input: { bot: unknown; title?: string; prompt: string; eventType?: string }) => Promise<{ sessionId?: string }>
      homePost?: (input: { bot: unknown; event: unknown; payload: unknown }) => Promise<unknown>
    },
  ) {
    const dir = mkdtempSync(join(tmpdir(), 'superone-behaviors-svc-'))
    dirs.push(dir)
    const db = new Database(join(dir, 'test.db'))
    dbs.push(db)
    const meta = {
      botId: 'bot-1',
      homePath: dir,
      spec: {
        version: 1 as const,
        name: 'Test',
        description: '',
        runtime: { harnessId: 'claude' as const },
        computer: { kind: 'host' as const },
      },
    }
    const service = new BotBehaviorsService({
      db: () => db,
      resolveBot: (id) => (id === meta.botId ? meta : null),
      sessionsSend,
      startRebaseSession,
      homeRead: extra?.homeRead,
      homePost: extra?.homePost,
      sessionSpawn: extra?.sessionSpawn,
    })
    return { dir, meta, service }
  }

  it('passes branch state down a serial array and halts downstream on stop', async () => {
    const sent: unknown[] = []
    const { dir, service } = setup(async ({ payload }) => {
      sent.push(payload)
      return {
        accepted: true,
        sessionRef: { environmentId: 'local', sessionId: 'sess-1' },
        targetKind: payload.target.kind,
        invocationId: 'inv-1',
        requestId: 'req-1',
      }
    })
    const ws = await service.ensureWorkspace(dir)
    writeBehavior(ws.behaviorsDir, 'a', `export async function run() { return { state: { target: { kind: 'new' } } } }\n`)
    writeBehavior(ws.behaviorsDir, 'b', `export async function run() { return { stop: true, reason: 'halt' } }\n`)
    await service.savePipeline('bot-1', {
      message_received: ['a', 'b', 'dispatch'],
      session_settled: [],
    })
    await service.deploy('bot-1', 'Deploy stop test')

    const result = await service.executePipeline('bot-1', 'message_received', { type: 'message_received', text: 'hi' })
    expect(result.stopped).toBe(true)
    expect(result.runs.map((r) => r.behaviorId)).toEqual(['a', 'b'])
    expect(sent).toEqual([])
  })

  it('supports ping-pong short-circuit via ctx.home.post without reaching dispatch', async () => {
    const sent: unknown[] = []
    const posts: unknown[] = []
    const { dir, service } = setup()
    const ws = await service.ensureWorkspace(dir)
    writeBehavior(
      ws.behaviorsDir,
      'ping-pong',
      `export async function run(event, ctx) { if (event.text === 'ping') { await ctx.home.post({ text: 'pong' }); return { stop: true } } return {} }\n`,
    )
    await service.savePipeline('bot-1', {
      message_received: ['ping-pong', 'dispatch'],
      session_settled: [],
    })
    await service.deploy('bot-1', 'Deploy ping-pong')

    const result = await service.executePipeline('bot-1', 'message_received', { type: 'message_received', text: 'ping' }, {
      sessionsSend: async (payload) => {
        sent.push(payload)
        return {
          accepted: true,
          sessionRef: { environmentId: 'local', sessionId: 'sess-1' },
          targetKind: payload.target.kind,
          invocationId: 'inv-1',
          requestId: 'req-1',
        }
      },
      homePost: async (payload) => { posts.push(payload); return { entryId: 'e-1', deduplicated: false } },
    })
    expect(result.stopped).toBe(true)
    expect(posts).toEqual([{ text: 'pong' }])
    expect(sent).toEqual([])
  })

  it('bypasses disabled nodes transparently and forwards state downstream', async () => {
    const sent: unknown[] = []
    const { dir, service } = setup(async ({ payload }) => {
      sent.push(payload)
      return {
        accepted: true,
        sessionRef: { environmentId: 'local', sessionId: 'sess-1' },
        targetKind: payload.target.kind,
        invocationId: 'inv-1',
        requestId: 'req-1',
      }
    })
    const ws = await service.ensureWorkspace(dir)
    writeBehavior(
      ws.behaviorsDir,
      'a',
      `export const meta = { name: 'Node A', description: 'Sets state' }\nexport async function run() { return { state: { target: { kind: 'new' }, runtime: 'fast' } } }\n`,
    )
    writeBehavior(ws.behaviorsDir, 'skip', `export async function run() { throw new Error('should not run') }\n`)
    await service.savePipeline('bot-1', {
      message_received: ['a', { id: 'skip', enabled: false }, 'dispatch'],
      session_settled: [],
    })
    await service.deploy('bot-1', 'Deploy bypass test')

    const view = await service.getView('bot-1')
    expect(view.behaviors.find((b) => b.id === 'a')?.name).toBe('Node A')
    expect(view.behaviors.find((b) => b.id === 'a')?.description).toBe('Sets state')

    const result = await service.executePipeline('bot-1', 'message_received', { type: 'message_received', text: 'hi' })
    expect(result.error).toBeUndefined()
    expect(result.runs.map((r) => r.behaviorId)).toEqual(['a', 'dispatch'])
    expect(sent).toEqual([{ event: { type: 'message_received', text: 'hi' }, target: { kind: 'new' }, runtime: 'fast' }])
  })

  it('records activeError on corrupt draft pipeline.json and rejects legacy message event key', async () => {
    const { dir, service } = setup()
    const ws = await service.ensureWorkspace(dir)
    writeFileSync(ws.pipelinePath, '{ bad json', 'utf8')

    const view = await service.getView('bot-1')
    expect(view.pipelineError).toBeTruthy()
    expect((await service.getSummary('bot-1')).hasError).toBe(true)
    await expect(service.deploy('bot-1')).rejects.toThrow('pipeline.json')

    await expect(
      service.savePipeline('bot-1', { message: ['dispatch'] } as never),
    ).rejects.toThrow(/message_received/)
  })

  it('isolates draft edits from deployed runtime, switches default mode, rolls back, and starts rebase', async () => {
    const rebasePrompts: string[] = []
    const { dir, service } = setup(
      async ({ payload }) => ({
        accepted: true,
        sessionRef: { environmentId: 'local', sessionId: 'sess-1' },
        targetKind: payload.target.kind,
        invocationId: 'inv-1',
        requestId: 'req-1',
      }),
      async ({ prompt }) => {
        rebasePrompts.push(prompt)
        return { sessionId: 'rebase-sess-1' }
      },
    )
    const ws = await service.ensureWorkspace(dir)
    const initialCommit = (await service.getView('bot-1')).repo!.deployedCommit!
    writeBehavior(ws.behaviorsDir, 'v2', `export async function run() { return { stop: true, reason: 'v2' } }\n`)
    await service.savePipeline('bot-1', { message_received: ['v2'], session_settled: [] })

    expect((await service.getView('bot-1')).repo?.undeployedChanges).toBe(true)
    const liveBeforeDeploy = await service.executePipeline('bot-1', 'message_received', { type: 'message_received', text: 'hi' })
    expect(liveBeforeDeploy.runs.map((r) => r.behaviorId)).toEqual(['evolution', 'session-router', 'dispatch'])

    await service.deploy('bot-1', 'Deploy v2')
    expect((await service.getView('bot-1')).repo?.undeployedChanges).toBe(false)
    const liveAfterDeploy = await service.executePipeline('bot-1', 'message_received', { type: 'message_received', text: 'hi' })
    expect(liveAfterDeploy.runs.map((r) => r.behaviorId)).toEqual(['v2'])

    await service.setMode('bot-1', 'default')
    const defaultRun = await service.executePipeline('bot-1', 'message_received', { type: 'message_received', text: 'hi' })
    expect(defaultRun.runs.map((r) => r.behaviorId)).toEqual(['evolution', 'session-router', 'dispatch'])

    await service.setMode('bot-1', 'custom')
    await service.rollback('bot-1', initialCommit)
    const rolledBack = await service.executePipeline('bot-1', 'message_received', { type: 'message_received', text: 'hi' })
    expect(rolledBack.runs.map((r) => r.behaviorId)).toEqual(['evolution', 'session-router', 'dispatch'])
    expect((await service.getView('bot-1')).repo?.undeployedChanges).toBe(true)

    const rebase = await service.startRebase('bot-1')
    expect(rebase).toEqual({ started: true, sessionId: 'rebase-sess-1' })
    expect(rebasePrompts[0]).toContain('<superone-behaviors-rebase>')
  }, 15000)

  it('intercepts /learn in the default evolution behavior via generic home.read, home.post and sessions.spawn', async () => {
    const sent: unknown[] = []
    const posts: unknown[] = []
    const spawns: Array<{ title?: string; prompt: string }> = []
    const { service } = setup(
      undefined,
      undefined,
      {
        homeRead: () => [{ role: 'user', text: 'earlier context' }],
        sessionSpawn: async ({ title, prompt }) => {
          spawns.push({ title, prompt })
          return { sessionId: 'evo-sess-1' }
        },
      },
    )
    const res = await service.executePipeline('bot-1', 'message_received', { type: 'message_received', text: '/learn reply pong to ping' }, {
      sessionsSend: async (payload) => {
        sent.push(payload)
        return {
          accepted: true,
          sessionRef: { environmentId: 'local', sessionId: 'sess-1' },
          targetKind: payload.target.kind,
          invocationId: 'inv-1',
          requestId: 'req-1',
        }
      },
      homePost: async (payload) => { posts.push(payload); return { entryId: 'e-1', deduplicated: false } },
    })
    expect(res.stopped).toBe(true)
    expect(res.runs.map((r) => r.behaviorId)).toEqual(['evolution'])
    expect(spawns).toHaveLength(1)
    expect(spawns[0]?.title).toBe('Evolution: reply pong to ping')
    expect(spawns[0]?.prompt).toContain('<superone-bot-evolution-guide>')
    expect(spawns[0]?.prompt).toContain('reply pong to ping')
    expect(spawns[0]?.prompt).toContain('earlier context')
    expect(posts).toEqual([{ text: 'Evolution review completed.' }])
    expect(sent).toEqual([])

    const ignored = await service.executePipeline('bot-1', 'session_settled', {
      type: 'session_settled',
      role: 'work',
      sessionId: 'evo-sess-1',
      status: 'completed',
    })
    expect(ignored.error).toBeUndefined()
    expect(spawns).toHaveLength(1)

    const view = await service.getView('bot-1')
    const evoMessage = view.behaviors.find((b) => b.id === 'evolution' && b.eventType === 'message_received')
    const evoSettled = view.behaviors.find((b) => b.id === 'evolution' && b.eventType === 'session_settled')
    expect(evoMessage?.handlerFile).toBe('evolution/message_received.ts')
    expect(evoMessage?.testFile).toBe('evolution/message_received.test.ts')
    expect(evoMessage?.testSource).toContain('./message_received.ts')
    expect(evoMessage?.description).toBe('Handle /learn commands and start a manual evolution review')
    expect(evoMessage?.source).toContain('LEARN_COMMAND_RE')
    expect(evoSettled?.handlerFile).toBe('evolution/session_settled.ts')
    expect(evoSettled?.testFile).toBe('evolution/session_settled.test.ts')
    expect(evoSettled?.testSource).toContain('./session_settled.ts')
    expect(evoSettled?.description).toBe('Queue settled sessions and trigger self-evolution every 5 sessions')
    expect(evoSettled?.source).toContain('SESSION_THRESHOLD')
  })

  it('supports single-file per-event descriptions and multi-file registered handlers together', async () => {
    const { dir, service } = setup()
    const ws = await service.ensureWorkspace(dir)
    writeBehavior(
      ws.behaviorsDir,
      'single',
      `export const meta = {\n  name: 'Single',\n  description: 'Fallback desc',\n  descriptions: {\n    message_received: 'Single message desc',\n    session_settled: 'Single settled desc',\n  },\n}\nexport async function run(event) { return { state: { seen: event.type } } }\n`,
    )
    const multiDir = join(ws.behaviorsDir, 'multi')
    mkdirSync(multiDir, { recursive: true })
    writeFileSync(join(multiDir, 'index.test.ts'), "export async function test(t) { t.ok(await t.runBehavior('./index.ts',{type:'message_received'})) }")
    writeFileSync(
      join(multiDir, 'message_received.ts'),
      `export const meta = { description: 'Multi message desc' }\nexport async function run() { return { state: { from: 'multi-message' } } }\n`,
      'utf8',
    )
    writeFileSync(
      join(multiDir, 'session_settled.ts'),
      `export const meta = { description: 'Multi settled desc' }\nexport async function run() { return { state: { from: 'multi-settled' } } }\n`,
      'utf8',
    )
    writeFileSync(
      join(multiDir, 'index.ts'),
      `import * as messageReceived from './message_received.ts'\nimport * as sessionSettled from './session_settled.ts'\nexport const meta = { name: 'Multi' }\nexport const handlers = { message_received: messageReceived, session_settled: sessionSettled }\n`,
      'utf8',
    )
    await service.savePipeline('bot-1', {
      message_received: ['single', 'multi'],
      session_settled: ['single', 'multi'],
    })
    await service.deploy('bot-1', 'Deploy hybrid test')

    const view = await service.getView('bot-1')
    expect(view.behaviors.find((b) => b.id === 'single' && b.eventType === 'message_received')?.description).toBe('Single message desc')
    expect(view.behaviors.find((b) => b.id === 'single' && b.eventType === 'message_received')?.handlerFile).toBe('single/index.ts')
    expect(view.behaviors.find((b) => b.id === 'single' && b.eventType === 'session_settled')?.description).toBe('Single settled desc')
    expect(view.behaviors.find((b) => b.id === 'multi' && b.eventType === 'message_received')?.description).toBe('Multi message desc')
    expect(view.behaviors.find((b) => b.id === 'multi' && b.eventType === 'message_received')?.handlerFile).toBe('multi/message_received.ts')
    expect(view.behaviors.find((b) => b.id === 'multi' && b.eventType === 'message_received')?.source).toContain('multi-message')
    expect(view.behaviors.find((b) => b.id === 'multi' && b.eventType === 'session_settled')?.description).toBe('Multi settled desc')
    expect(view.behaviors.find((b) => b.id === 'multi' && b.eventType === 'session_settled')?.handlerFile).toBe('multi/session_settled.ts')
    expect(view.behaviors.find((b) => b.id === 'multi' && b.eventType === 'session_settled')?.source).toContain('multi-settled')

    const msgRun = await service.executePipeline('bot-1', 'message_received', { type: 'message_received', text: 'hi' })
    expect(msgRun.error).toBeUndefined()
    expect(msgRun.runs.map((r) => r.behaviorId)).toEqual(['single', 'multi'])

    const settledRun = await service.executePipeline('bot-1', 'session_settled', { type: 'session_settled', role: 'work', sessionId: 's1', status: 'completed' })
    expect(settledRun.error).toBeUndefined()
    expect(settledRun.runs.map((r) => r.behaviorId)).toEqual(['single', 'multi'])
  })

  it('fans out parallel branches and isolates copy-on-fork state per branch', async () => {
    const { dir, service } = setup()
    const ws = await service.ensureWorkspace(dir)
    const order: string[] = []
    const seen: Record<string, unknown> = {}
    writeBehavior(ws.behaviorsDir, 'root', `export async function run() { return { state: { shared: 'from-root', branch: 'root' } } }\n`)
    writeBehavior(
      ws.behaviorsDir,
      'a1',
      `export async function run(_e, ctx) { await ctx.home.post({ at:'a-start', state:ctx.state }); await new Promise((r) => setTimeout(r, 40)); await ctx.home.post({at:'a-end'}); return { stop: true, state: { branch: 'a', onlyA: true } } }\n`,
    )
    writeBehavior(
      ws.behaviorsDir,
      'a2',
      `export async function run(_e, ctx) { await ctx.home.post({at:'a2'}); return {} }\n`,
    )
    writeBehavior(
      ws.behaviorsDir,
      'b1',
      `export async function run(_e, ctx) { await ctx.home.post({ at:'b-start', state:ctx.state }); await new Promise((r) => setTimeout(r, 10)); await ctx.home.post({at:'b-end'}); return { state: { branch: 'b', onlyB: true } } }\n`,
    )
    writeBehavior(
      ws.behaviorsDir,
      'b2',
      `export async function run(_e, ctx) { await ctx.home.post({ at:'b2', state:ctx.state }); return {} }\n`,
    )
    await service.savePipeline('bot-1', {
      message_received: [
        'root',
        {
          parallel: [
            ['a1', 'a2'],
            ['b1', 'b2'],
          ],
        },
      ],
      session_settled: [],
    })
    await service.deploy('bot-1', 'Deploy parallel test')

    // Each branch runs in its own process, and one may start much later than the other. Neither gets past
    // its start until both have started, which only branches that run at the same time can do.
    const starting = new Set(['a-start', 'b-start'])
    const bothStarted = Promise.withResolvers<void>()
    const result = await service.executePipeline('bot-1', 'message_received', { type: 'message_received', text: 'hi' }, {
      homePost: async (payload) => {
        const { at, state } = payload as { at: string; state?: unknown }
        order.push(at)
        if (state) seen[at.replace('-start', '1')] = state
        if (starting.delete(at)) {
          if (starting.size === 0) bothStarted.resolve()
          await bothStarted.promise
        }
        return { entryId: at, deduplicated: false }
      },
    })
    expect([...order.slice(0, 2)].sort()).toEqual(['a-start', 'b-start'])
    expect(order).not.toContain('a2')
    expect(order.indexOf('b2')).toBeGreaterThan(order.indexOf('b-end'))
    expect(result.stopped).toBe(true)
    expect(seen.a1).toEqual({ shared: 'from-root', branch: 'root' })
    expect(seen.b1).toEqual({ shared: 'from-root', branch: 'root' })
    expect(seen.b2).toEqual({ shared: 'from-root', branch: 'b', onlyB: true })
  }, 15000)

  it('previews draft, committed revisions, and default independently and commits without auto-deploying', async () => {
    const { dir, service } = setup()
    const ws = await service.ensureWorkspace(dir)
    const initialCommit = (await service.getView('bot-1')).repo!.deployedCommit!

    writeBehavior(ws.behaviorsDir, 'draft-only', `export const meta = { name: 'Draft Only', description: 'Uncommitted node' }\nexport async function run() { return {} }\n`)
    await service.savePipeline('bot-1', { message_received: ['draft-only'], session_settled: [] })

    const draftView = await service.getView('bot-1')
    expect(draftView.selectedRef).toEqual({ kind: 'draft' })
    expect(draftView.repo?.dirty).toBe(true)
    expect(draftView.behaviors.map((b) => b.id)).toEqual(['draft-only'])

    const v1Preview = await service.getView('bot-1', { kind: 'revision', hash: initialCommit })
    expect(v1Preview.selectedRef).toEqual({ kind: 'revision', hash: initialCommit })
    expect(v1Preview.behaviors.map((b) => b.id)).toContain('session-router')
    expect((await service.getView('bot-1')).repo?.deployedCommit).toBe(initialCommit)

    const committedView = await service.commit('bot-1', 'Add draft-only')
    expect(committedView.repo?.dirty).toBe(false)
    expect(committedView.selectedRef?.kind).toBe('revision')
    expect(committedView.repo?.deployedCommit).toBe(initialCommit)
    expect(committedView.behaviors.map((b) => b.id)).toEqual(['draft-only'])

    const defaultPreview = await service.getView('bot-1', { kind: 'default' })
    expect(defaultPreview.selectedRef).toEqual({ kind: 'default' })
    expect(service.getMode('bot-1')).toBe('custom')
    expect(defaultPreview.behaviors.map((b) => b.id)).toContain('evolution')
  }, 15000)

  it('keeps actions in their own plain git repo, publishes a snapshot when unpinned, honors pinned actionsRevision (including nested calls), and validates on deploy', async () => {
    const posts: unknown[] = []
    const { dir, service } = setup()
    const ws = await service.ensureWorkspace(dir)
    const git = (args: string[]) => execFileSync('git', args, {
      cwd: ws.actionsDir,
      encoding: 'utf8',
      env: { ...process.env, GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 't@local', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 't@local' },
    }).trim()

    writeFileSync(join(ws.actionsDir, 'helper.ts'), `export async function run() { return 'v1-helper' }\n`, 'utf8')
    writeFileSync(
      join(ws.actionsDir, 'format.ts'),
      `export async function run(_input, ctx) { const h = await ctx.actions.call('helper'); return 'v1:' + h }\n`,
      'utf8',
    )
    for (const name of ['helper', 'format']) {
      writeFileSync(join(ws.actionsDir, name + '.test.ts'), `export async function test(t) { t.ok(await t.runAction('./${name}.ts')) }`)
    }
    git(['add', '-A'])
    git(['commit', '-m', 'Release v1'])
    git(['tag', 'v1'])

    writeFileSync(join(ws.actionsDir, 'helper.ts'), `export async function run() { return 'v2-live-helper' }\n`, 'utf8')
    writeFileSync(
      join(ws.actionsDir, 'format.ts'),
      `export async function run(_input, ctx) { const h = await ctx.actions.call('helper'); return 'v2:' + h }\n`,
      'utf8',
    )

    writeBehavior(
      ws.behaviorsDir,
      'pinned',
      `export const meta = { name: 'Pinned', description: 'Uses v1 actions', actionsRevision: 'v1' }\nexport async function run(_e, ctx) { const out = await ctx.actions.call('format'); await ctx.home.post({ from: 'pinned', out }); return {} }\n`,
    )
    writeBehavior(
      ws.behaviorsDir,
      'live',
      `export const meta = { name: 'Live', description: 'Uses live workspace actions' }\nexport async function run(_e, ctx) { const liveOut = await ctx.actions.call('format'); const overrideOut = await ctx.actions.call('format', {}, { revision: 'v1' }); await ctx.home.post({ from: 'live', liveOut, overrideOut }); return {} }\n`,
    )
    await service.savePipeline('bot-1', { message_received: ['pinned', 'live'], session_settled: [] })

    const view = await service.getView('bot-1')
    expect(view.behaviors.find((b) => b.id === 'pinned')?.actionsRevision).toBe('v1')
    expect(view.behaviors.find((b) => b.id === 'live')?.actionsRevision).toBeUndefined()

    await service.deploy('bot-1', 'Deploy pinned and live behaviors')
    writeFileSync(join(ws.actionsDir, 'helper.ts'), "throw Error('unpublished')")

    const res = await service.executePipeline('bot-1', 'message_received', { type: 'message_received', text: 'go' }, {
      homePost: async (payload) => { posts.push(payload); return { entryId: 'e', deduplicated: false } },
    })
    expect(res.error).toBeUndefined()
    expect(posts).toEqual([
      { from: 'pinned', out: 'v1:v1-helper' },
      { from: 'live', liveOut: 'v2:v2-live-helper', overrideOut: 'v1:v1-helper' },
    ])

    await service.setMode('bot-1', 'default')
    expect((await service.getView('bot-1')).actions.map((a) => a.name)).toEqual(['format', 'helper'])

    writeFileSync(join(ws.actionsDir, 'helper.ts'), "export function run() { return 'helper' }")
    writeFileSync(join(ws.actionsDir, 'newer.ts'), 'export function run() { return true }')
    writeFileSync(join(ws.actionsDir, 'newer.test.ts'), "export async function test(t) { t.ok(await t.runAction('./newer.ts')) }")
    writeBehavior(
      ws.behaviorsDir,
      'missing-in-pin',
      "export async function run(_e, ctx) { await ctx.actions.call('newer', {}, { revision: 'v1' }); return {} }",
    )
    await service.savePipeline('bot-1', { message_received: ['missing-in-pin'], session_settled: [] })
    await expect(service.deploy('bot-1')).rejects.toThrow('Action not found: actions/newer.ts')

    writeBehavior(
      ws.behaviorsDir,
      'broken-pin',
      `export const meta = { name: 'Broken Pin', actionsRevision: 'v999' }\nexport async function run() { return {} }\n`,
    )
    await service.savePipeline('bot-1', { message_received: ['broken-pin'], session_settled: [] })
    await expect(service.deploy('bot-1', 'Should reject bad action ref')).rejects.toThrow('v999')
  }, 30000)

  it('runs the full commit/deploy/rollback lifecycle using the isomorphic-git fallback when system git is unavailable', async () => {
    setBehaviorGitBackendForTests('isomorphic')
    const { dir, service } = setup(async ({ payload }) => ({
      accepted: true,
      sessionRef: { environmentId: 'local', sessionId: 'sess-1' },
      targetKind: payload.target.kind,
      invocationId: 'inv-1',
      requestId: 'req-1',
    }))
    const ws = await service.ensureWorkspace(dir)
    const initialCommit = (await service.getView('bot-1')).repo!.deployedCommit!
    writeBehavior(ws.behaviorsDir, 'iso-node', `export async function run() { return { stop: true, reason: 'iso' } }\n`)
    await service.savePipeline('bot-1', { message_received: ['iso-node'], session_settled: [] })
    await service.deploy('bot-1', 'Deploy via isomorphic-git')

    const deployedRun = await service.executePipeline('bot-1', 'message_received', { type: 'message_received', text: 'hi' })
    expect(deployedRun.stopped).toBe(true)
    expect(deployedRun.runs.map((r) => r.behaviorId)).toEqual(['iso-node'])

    await service.rollback('bot-1', initialCommit)
    const rolledRun = await service.executePipeline('bot-1', 'message_received', { type: 'message_received', text: 'hi' })
    expect(rolledRun.runs.map((r) => r.behaviorId)).toEqual(['evolution', 'session-router', 'dispatch'])
  }, 15000)

  it('enforces per-node meta.timeoutMs and logs timeout failures with trace', async () => {
    const { dir, service } = setup()
    const ws = await service.ensureWorkspace(dir)
    writeBehavior(
      ws.behaviorsDir,
      'slow-node',
      `export const meta = { name: 'Slow', timeoutMs: 40 }\nexport async function run(_e, ctx) { await ctx.kv.set('beforeTimeout', true); await new Promise((r) => setTimeout(r, 250)); return {} }\n`,
    )
    writeBehavior(
      ws.behaviorsDir,
      'fast-node',
      `export const meta = { name: 'Fast', timeoutMs: 200 }\nexport async function run() { return { state: { ok: true } } }\n`,
    )
    await service.savePipeline('bot-1', { message_received: ['slow-node', 'fast-node'], session_settled: [] })
    await service.deploy('bot-1', 'Deploy timeout test')

    const view = await service.getView('bot-1')
    expect(view.behaviors.find((b) => b.id === 'slow-node')?.timeoutMs).toBe(40)
    expect(view.behaviors.find((b) => b.id === 'fast-node')?.timeoutMs).toBe(200)

    const result = await service.executePipeline('bot-1', 'message_received', { type: 'message_received', text: 'go' })
    expect(result.error).toContain('Behavior timed out after 40ms')
    expect(result.runs[0]?.status).toBe('failed')
    expect(result.runs[0]?.trace?.some((t) => t.kind === 'kv.set' && t.target === 'beforeTimeout')).toBe(true)
    expect(result.runs).toHaveLength(1)
  })

  it('passes emoji reactions from homeRead into the evolution prompt', async () => {
    const spawned: Array<{ title?: string; prompt: string; eventType?: string }> = []
    const { dir, service } = setup(undefined, undefined, {
      homeRead: () => ({
        entries: [{ role: 'user', text: 'please be concise' }],
        reactions: [{ emoji: '👎', sentiment: 'negative: unsatisfied', messageExcerpt: 'Too verbose reply' }],
      }),
      sessionSpawn: async (input) => {
        spawned.push({ title: input.title, prompt: input.prompt, eventType: input.eventType })
        return { sessionId: 'evo-1' }
      },
    })
    await service.ensureWorkspace(dir)

    const res = await service.executePipeline('bot-1', 'message_received', { type: 'message_received', text: '/learn tighten replies' })
    expect(res.stopped).toBe(true)
    expect(spawned).toHaveLength(1)
    expect(spawned[0]?.eventType).toBe('message_received')
    expect(spawned[0]?.prompt).toContain('<user-reactions>')
    expect(spawned[0]?.prompt).toContain('👎 [negative: unsatisfied] on: "Too verbose reply"')
    expect(spawned[0]?.prompt).toContain('bot_behavior({ action: "logs", status: "failed" })')
  })

  it('rejects missing handlers, untested programs and failing committed drafts on every activation path', async () => {
    const { dir, service } = setup()
    const ws = await service.ensureWorkspace(dir)
    const original = (await service.getView('bot-1')).repo!.deployedCommit
    await service.savePipeline('bot-1', { message_received: ['missing'], session_settled: [] })
    await expect(service.deploy('bot-1')).rejects.toThrow(/not found/)
    const node = join(ws.behaviorsDir, 'missing')
    mkdirSync(node)
    writeFileSync(join(node, 'index.ts'), 'export function run(){}')
    await expect(service.deploy('bot-1')).rejects.toThrow(/paired test/)
    writeFileSync(join(node, 'index.test.ts'), "export function test(){throw Error('blocked')}")
    const draft = await service.commit('bot-1')
    await expect(service.rollback('bot-1', draft.repo!.revisions[0]!.hash)).rejects.toThrow(/blocked/)
    expect((await service.getView('bot-1')).repo!.deployedCommit).toBe(original)
  }, 15000)

  it('runs checks without host Node access, isolates live code and excludes a long model turn from timeout', async () => {
    const { dir, service } = setup()
    const ws = await service.ensureWorkspace(dir)
    const marker = join(dir, 'marker')
    writeFileSync(join(ws.actionsDir, 'write.ts'), `import {writeFileSync} from 'node:fs'; writeFileSync(${JSON.stringify(marker)},'x');export function run(){}`)
    const { dryRunBehaviorFile, executeBotScript } = await import('@superone/runtime/bot')
    expect((await dryRunBehaviorFile({ botHomePath: dir, scope: 'actions', file: 'write.ts' })).ok).toBe(false)
    expect(existsSync(marker)).toBe(false)
    writeFileSync(join(ws.actionsDir, 'write.ts'), `export const meta={timeoutMs:40}
      export async function run(_,ctx){ await ctx.sessions.send({ target: { kind: 'new' } });return process.pid }`)
    const pid = await executeBotScript({ file: join(ws.actionsDir, 'write.ts'), context: () => ({ sessions: { send: () => new Promise((r) => setTimeout(r, 150)) } }) })
    expect(pid).not.toBe(process.pid)
    writeFileSync(join(ws.actionsDir, 'write.ts'), `import {writeFileSync} from 'node:fs'
      export const meta={timeoutMs:25}
      export async function run(){await new Promise(r=>setTimeout(r,150));writeFileSync(${JSON.stringify(marker)},'late')}`)
    await expect(executeBotScript({ file: join(ws.actionsDir, 'write.ts') })).rejects.toThrow('timed out')
    await new Promise((r) => setTimeout(r, 180))
    expect(existsSync(marker)).toBe(false)
  })
})
