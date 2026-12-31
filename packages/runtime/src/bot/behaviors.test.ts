import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  BOT_BEHAVIOR_EVENT_REGISTRY,
  BOT_PIPELINE_EVENT_TYPES,
} from '@superone/shared/bot-program'
import {
  DEFAULT_BEHAVIOR_TIMEOUT_MS,
  INITIAL_PIPELINE_MANIFEST,
  dryRunBehaviorFile,
  dryRunBehaviorPipeline,
  ensureBotBehaviorsWorkspace,
  resolveActionView,
  resolveBehaviorEventView,
  runBehaviorTestFiles,
  validatePipelineManifest,
  writePipelineManifest,
} from './behaviors'

describe('bot behaviors workspace, tests, and dry-run', () => {
  const dirs: string[] = []
  const temp = () => {
    const dir = mkdtempSync(join(tmpdir(), 'superone-behaviors-'))
    dirs.push(dir)
    return dir
  }

  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  it('seeds folder-based behaviors and passes starter behavior tests', async () => {
    const home = temp()
    ensureBotBehaviorsWorkspace(home)

    const result = await runBehaviorTestFiles({ botHomePath: home, scope: 'behaviors' })
    expect(result.ok).toBe(true)
    expect(result.files.map((item) => item.file)).toEqual([
      'dispatch/index.test.ts',
      'evolution/message_received.test.ts',
      'evolution/session_settled.test.ts',
      'session-router/index.test.ts',
    ])
  })

  it('runs action tests separately from behavior tests', async () => {
    const home = temp()
    const { actionsDir } = ensureBotBehaviorsWorkspace(home)
    writeFileSync(join(actionsDir, 'greet.ts'), `export async function run(input) { return { msg: 'hi ' + input.name } }\n`, 'utf8')
    writeFileSync(
      join(actionsDir, 'greet.test.ts'),
      `export async function test(t) { const res = await t.runAction('./greet.ts', { name: 'Ada' }); t.equal(res.msg, 'hi Ada') }\n`,
      'utf8',
    )

    const actions = await runBehaviorTestFiles({ botHomePath: home, scope: 'actions' })
    expect(actions.ok).toBe(true)
    expect(actions.files.map((item) => item.file)).toEqual(['greet.test.ts'])
  })

  it('dry-runs evolution and dispatch behaviors with mocked ctx', async () => {
    const home = temp()
    ensureBotBehaviorsWorkspace(home)

    const evolution = await dryRunBehaviorFile({
      botHomePath: home,
      scope: 'behaviors',
      file: 'evolution',
      event: { type: 'session_settled', role: 'work', sessionId: 's-1', status: 'completed' },
      initialKv: { 'evolution.pendingSessions': ['s-a', 's-b', 's-c', 's-d'] },
    })
    expect(evolution.ok).toBe(true)
    expect(evolution.trace.some((entry) => entry.kind === 'sessions.read')).toBe(true)
    expect(evolution.trace.some((entry) => entry.kind === 'sessions.spawn')).toBe(true)
    expect(evolution.trace.some((entry) => entry.kind === 'kv.set' && entry.target === 'evolution.pendingSessions')).toBe(true)

    const send = await dryRunBehaviorFile({
      botHomePath: home,
      scope: 'behaviors',
      file: 'dispatch',
      event: { type: 'message_received', text: 'hello' },
      state: { target: { kind: 'new' }, runtime: 'fast' },
    })
    expect(send.ok).toBe(true)
    expect(send.trace.some((entry) => entry.kind === 'sessions.send')).toBe(true)
  })

  it('defines all 16 behavior events in one registry, rejects legacy message key, and allows omitted/empty events', () => {
    expect(BOT_BEHAVIOR_EVENT_REGISTRY).toHaveLength(16)
    expect(BOT_PIPELINE_EVENT_TYPES).toEqual([
      'bot_created',
      'bot_updated',
      'bot_paused',
      'bot_resumed',
      'bot_archived',
      'bot_restored',
      'session_created',
      'session_resumed',
      'session_control_changed',
      'turn_started',
      'turn_finished',
      'session_settled',
      'message_received',
      'message_routed',
      'message_posted',
      'task_finished',
    ])
    expect(validatePipelineManifest(INITIAL_PIPELINE_MANIFEST).ok).toBe(true)
    expect(validatePipelineManifest({ message: ['dispatch'] })).toEqual({
      ok: false,
      error: 'pipeline.json uses unsupported legacy event key "message". Replace it with "message_received".',
    })
    expect(validatePipelineManifest({ unknown_event: [] })).toEqual({
      ok: false,
      error: 'pipeline.json contains unknown event key "unknown_event".',
    })
    expect(validatePipelineManifest({ message_received: [], turn_finished: [] })).toEqual({
      ok: true,
      value: { message_received: [], turn_finished: [] },
    })
  })

  it('validates serial array pipeline.json with parallel tail blocks (no fan-in)', () => {
    expect(validatePipelineManifest({
      message_received: [
        'session-router',
        'dispatch',
      ],
      session_settled: ['evolution'],
    }).ok).toBe(true)

    expect(validatePipelineManifest({
      message_received: [
        'auth',
        {
          parallel: [
            ['session-router', 'dispatch'],
            [{ id: 'audit-log', enabled: false }, 'trace-export'],
          ],
        },
      ],
    }).ok).toBe(true)

    expect(validatePipelineManifest({
      message_received: [
        { parallel: [['a'], ['b']] },
        'fan-in-rejected',
      ],
    }).ok).toBe(false)

    expect(validatePipelineManifest({
      message_received: ['dup', 'dup'],
    }).ok).toBe(false)

    expect(validatePipelineManifest({
      message_received: [{ id: 'a', enabled: 'no' }],
    }).ok).toBe(false)
  })

  it('passes frozen read-only ctx.state and returns merged state from dry-run', async () => {
    const home = temp()
    const { behaviorsDir } = ensureBotBehaviorsWorkspace(home)
    const dir = join(behaviorsDir, 'classify')
    const { mkdirSync } = await import('node:fs')
    mkdirSync(dir, { recursive: true })
    writeFileSync(
      join(dir, 'index.ts'),
      `export async function run(_event, ctx) { return { state: { intent: 'coding', frozen: Object.isFrozen(ctx.state), seen: ctx.state.source } } }\n`,
      'utf8',
    )

    const res = await dryRunBehaviorFile({
      botHomePath: home,
      scope: 'behaviors',
      file: 'classify',
      state: { source: 'root' },
    })
    expect(res.ok).toBe(true)
    expect(res.state).toEqual({ source: 'root', intent: 'coding', frozen: true, seen: 'root' })
  })

  it('dry-runs a full pipeline with serial state, bypass, stop, parallel copy-on-fork, and shared mock KV', async () => {
    const home = temp()
    const { behaviorsDir } = ensureBotBehaviorsWorkspace(home)
    const { mkdirSync } = await import('node:fs')
    const writeB = (id: string, code: string) => {
      mkdirSync(join(behaviorsDir, id), { recursive: true })
      writeFileSync(join(behaviorsDir, id, 'index.ts'), code, 'utf8')
    }
    writeB('step1', `export async function run(_e, ctx) { await ctx.kv.set('seen', true); return { state: { tag: 'root' } } }\n`)
    writeB('skip', `export async function run() { throw new Error('must not run') }\n`)
    writeB('left', `export async function run(_e, ctx) { return { stop: true, reason: ctx.state.tag } }\n`)
    writeB('never', `export async function run() { throw new Error('halted') }\n`)
    writeB('right', `export async function run(_e, ctx) { const seen = await ctx.kv.get('seen'); return { state: { seen, right: true } } }\n`)
    writePipelineManifest(behaviorsDir, {
      message_received: [
        'step1',
        { id: 'skip', enabled: false },
        { parallel: [['left', 'never'], ['right']] },
      ],
      session_settled: [],
    })

    const res = await dryRunBehaviorPipeline({
      botHomePath: home,
      eventType: 'message_received',
      event: { text: 'hello' },
    })
    expect(res.ok).toBe(true)
    expect(res.stopped).toBe(true)
    expect(res.finalKv).toEqual({ seen: true })
    expect(res.steps.map((s) => `${s.behaviorId}:${s.status}`)).toEqual([
      'step1:completed',
      'skip:skipped',
      'left:stopped',
      'right:completed',
    ])
    expect(res.steps.find((s) => s.behaviorId === 'right')?.state).toEqual({ tag: 'root', seen: true, right: true })
  })

  it('rejects path traversal in dry-run and test runner', async () => {
    const home = temp()
    ensureBotBehaviorsWorkspace(home)

    const dry = await dryRunBehaviorFile({ botHomePath: home, scope: 'behaviors', file: '../escape.ts' })
    expect(dry.ok).toBe(false)
    expect(dry.error).toContain('Invalid path')

    const tested = await runBehaviorTestFiles({ botHomePath: home, scope: 'actions', file: '../escape.test.ts' })
    expect(tested.ok).toBe(false)
    expect(tested.files[0]?.error).toContain('Invalid test file path')
  })

  it('parses meta.timeoutMs and seeds evolution guide with failure audit and reaction formatting', () => {
    expect(DEFAULT_BEHAVIOR_TIMEOUT_MS).toBe(30_000)
    const home = temp()
    const { behaviorsDir } = ensureBotBehaviorsWorkspace(home)
    writeFileSync(
      join(behaviorsDir, 'session-router', 'index.ts'),
      `export const meta = { name: 'Router', timeoutMs: 12000 }\nexport async function run() { return {} }\n`,
      'utf8',
    )
    const view = resolveBehaviorEventView(behaviorsDir, 'session-router', 'message_received')
    expect(view.timeoutMs).toBe(12000)

    const sharedSource = readFileSync(join(behaviorsDir, 'evolution', 'shared.ts'), 'utf8')
    expect(sharedSource).toContain('bot_behavior({ action: "logs", status: "failed" })')
    expect(sharedSource).toContain('message_received')
    expect(sharedSource).toContain('formatReactions')
  })

  it('extracts action meta and source files with resolveActionView', () => {
    const home = temp()
    const { actionsDir } = ensureBotBehaviorsWorkspace(home)
    const source = `export const meta = {\n  name: 'Build report',\n  description: 'Summarize CI metrics into markdown',\n}\n\nexport async function run(input) {\n  return { ok: true, input }\n}\n`
    const testSource = `export async function test(t) {\n  const res = await t.runAction('./build-report.ts', { count: 1 })\n  t.equal(res.ok, true)\n}\n`
    writeFileSync(join(actionsDir, 'build-report.ts'), source, 'utf8')
    writeFileSync(join(actionsDir, 'build-report.test.ts'), testSource, 'utf8')

    const view = resolveActionView(actionsDir, 'build-report.ts', 'build-report.test.ts')
    expect(view).toEqual({
      displayName: 'Build report',
      description: 'Summarize CI metrics into markdown',
      source,
      testSource,
    })

    writeFileSync(join(actionsDir, 'plain.ts'), `export async function run() { return 1 }\n`, 'utf8')
    expect(resolveActionView(actionsDir, 'plain.ts')).toEqual({
      source: `export async function run() { return 1 }\n`,
    })
  })

  it('isolates module evaluation and test assertions from the host',async()=>{
    const home=temp()
    const {actionsDir}=ensureBotBehaviorsWorkspace(home)
    const marker=join(home,'must-not-exist')
    writeFileSync(join(actionsDir,'check.test.ts'),`import {writeFileSync} from 'node:fs'
      writeFileSync(${JSON.stringify(marker)},'x')
      export function test(t) { t.ok(true) }`)
    const blocked=await runBehaviorTestFiles({botHomePath:home,scope:'actions'})
    expect(blocked.ok).toBe(false)
    expect(existsSync(marker)).toBe(false)
    writeFileSync(join(actionsDir,'check.test.ts'),`export function test(t) {
      t.equal(typeof process,'undefined')
      t.equal(typeof fetch,'undefined')
      t.equal(typeof require,'undefined')
    }`)
    expect((await runBehaviorTestFiles({botHomePath:home,scope:'actions'})).ok).toBe(true)
    expect(validatePipelineManifest({message_received:['../actions']})).toMatchObject({ok:false})
    expect(validatePipelineManifest({message_received:[{id:'../x'}]})).toMatchObject({ok:false})
  })

  it('terminates an unresponsive import during checks',async()=>{
    const home=temp()
    const {actionsDir}=ensureBotBehaviorsWorkspace(home)
    writeFileSync(join(actionsDir,'blocked.ts'),'await new Promise(()=>{}); export function run(){}')
    const result=await dryRunBehaviorFile({botHomePath:home,scope:'actions',file:'blocked.ts'})
    expect(result.error).toMatch(/timed out/)
  },10000)
})
