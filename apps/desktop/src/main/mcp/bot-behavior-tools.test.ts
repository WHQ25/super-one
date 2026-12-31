import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { removeBehaviorTreeForce } from '@superone/runtime/bot'
import { BotBehaviorsService } from '../bots/bot-behaviors-service'

const sessionBotMock = vi.fn()
const isEnabledMock = vi.fn(() => true)

vi.mock('../bots/bot-service', () => ({
  getBotService: () => ({
    isEnabled: () => isEnabledMock(),
    sessionBot: (sessionId: string) => sessionBotMock(sessionId),
  }),
}))

import { botBehaviorHandler, executeBotBehavior, setBotBehaviorToolRuntime } from './bot-behavior-tools'

describe('bot_behavior MCP tool', () => {
  const dirs: string[] = []
  const dbs: Database.Database[] = []

  afterEach(() => {
    setBotBehaviorToolRuntime(null)
    sessionBotMock.mockReset()
    isEnabledMock.mockReturnValue(true)
    for (const db of dbs.splice(0)) {
      try { db.close() } catch { continue }
    }
    for (const dir of dirs.splice(0)) removeBehaviorTreeForce(dir)
  })

  function setup() {
    const homePath = mkdtempSync(join(tmpdir(), 'superone-bot-behavior-tool-'))
    dirs.push(homePath)
    const db = new Database(join(homePath, 'bot.db'))
    dbs.push(db)
    const meta = {
      botId: 'bot-1',
      homePath,
      reviewEnabled: true,
      spec: {
        version: 1 as const,
        name: 'EvoBot',
        description: '',
        runtime: { harnessId: 'claude' as const },
        computer: { kind: 'host' as const },
      },
    }
    const behaviors = new BotBehaviorsService({
      db: () => db,
      resolveBot: (id) => (id === meta.botId ? meta : null),
    })
    const runtime = {
      behaviors,
      resolveBotForSession: (sessionId: string) =>
        sessionId === 'sess-home' || sessionId === 'sess-evo'
          ? { botId: meta.botId, homePath, role: sessionId === 'sess-evo' ? 'work' : 'home' }
          : null,
    }
    return { homePath, meta, behaviors, runtime }
  }

  it('supports the full evolution loop: status, edit, dry_run, test gate, commit, deploy, logs, rollback, and set_mode', async () => {
    const { homePath, behaviors, runtime } = setup()
    const ws = await behaviors.ensureWorkspace(homePath)

    const initialStatus = await executeBotBehavior({ action: 'status' }, 'sess-evo', runtime)
    expect(initialStatus.action).toBe('status')
    expect((initialStatus.repo as { mode: string; dirty: boolean }).mode).toBe('custom')
    expect((initialStatus.repo as { dirty: boolean }).dirty).toBe(false)

    const pingDir = join(ws.behaviorsDir, 'ping')
    mkdirSync(pingDir, { recursive: true })
    writeFileSync(
      join(pingDir, 'index.ts'),
      `export const meta = { name: 'Ping', description: 'Reply pong' }\nexport async function run(event, ctx) {\n  if (event?.text === 'ping') {\n    await ctx.home.post({ text: 'pong' })\n    return { stop: true, reason: 'ping' }\n  }\n  return { state: { pingChecked: true } }\n}\n`,
      'utf8',
    )
    writeFileSync(
      join(pingDir, 'index.test.ts'),
      `export async function test(t) {\n  const res = await t.runBehavior('./index.ts', { type: 'message_received', text: 'ping' })\n  t.equal(res?.stop, false)\n}\n`,
      'utf8',
    )
    await behaviors.savePipeline('bot-1', {
      message_received: ['ping', 'evolution', 'session-router', 'dispatch'],
      session_settled: ['evolution'],
    })

    const singleDry = await executeBotBehavior(
      { action: 'dry_run', target: 'ping', event: { type: 'message_received', text: 'ping' } },
      'sess-evo',
      runtime,
    )
    expect(singleDry.ok).toBe(true)
    expect(singleDry.decision).toEqual({ action: 'stop', reason: 'ping' })

    const pipelineDry = await executeBotBehavior(
      { action: 'dry_run', scope: 'pipeline', eventType: 'message_received', event: { text: 'hello' } },
      'sess-evo',
      runtime,
    )
    expect(pipelineDry.ok).toBe(true)
    expect((pipelineDry.steps as Array<{ behaviorId: string }>).map((s) => s.behaviorId)).toEqual([
      'ping',
      'evolution',
      'session-router',
      'dispatch',
    ])

    const failingTest = await executeBotBehavior({ action: 'test', scope: 'behaviors', target: 'ping' }, 'sess-evo', runtime)
    expect(failingTest.ok).toBe(false)
    await expect(executeBotBehavior({ action: 'deploy', message: 'Should fail' }, 'sess-evo', runtime)).rejects.toThrow('ping/index.test.ts')

    writeFileSync(
      join(pingDir, 'index.test.ts'),
      `export async function test(t) {\n  const res = await t.runBehavior('./index.ts', { type: 'message_received', text: 'ping' })\n  t.equal(res?.stop, true)\n}\n`,
      'utf8',
    )

    mkdirSync(ws.actionsDir, { recursive: true })
    writeFileSync(join(ws.actionsDir, 'double.ts'), `export async function run(input) { return { n: Number(input?.n ?? 0) * 2 } }\n`, 'utf8')
    writeFileSync(join(ws.actionsDir, 'double.test.ts'), `export async function test(t) { const r = await t.runAction('./double.ts', { n: 3 }); t.equal(r.n, 999) }\n`, 'utf8')
    await expect(executeBotBehavior({ action: 'deploy', message: 'Action test blocks deploy' }, 'sess-evo', runtime)).rejects.toThrow('actions/double.test.ts')

    writeFileSync(join(ws.actionsDir, 'double.test.ts'), `export async function test(t) { const r = await t.runAction('./double.ts', { n: 3 }); t.equal(r.n, 6) }\n`, 'utf8')

    const allTests = await executeBotBehavior({ action: 'test', scope: 'all' }, 'sess-evo', runtime)
    expect(allTests.ok).toBe(true)

    const committed = await executeBotBehavior({ action: 'commit', message: 'Add ping behavior' }, 'sess-evo', runtime)
    expect(committed.dirty).toBe(false)
    expect(committed.undeployedChanges).toBe(true)
    expect(committed.label).toBe('v2')

    const setDefault = await executeBotBehavior({ action: 'set_mode', mode: 'default' }, 'sess-evo', runtime)
    expect(setDefault.mode).toBe('default')

    const deployed = await executeBotBehavior({ action: 'deploy', message: 'Deploy ping' }, 'sess-evo', runtime)
    expect(deployed.ok).toBe(true)
    expect(deployed.mode).toBe('custom')
    expect(deployed.label).toBe('v2')

    await behaviors.executePipeline('bot-1', 'message_received', { type: 'message_received', text: 'ping' })
    const logs = await executeBotBehavior({ action: 'logs', target: 'ping', eventType: 'message_received', limit: 10 }, 'sess-evo', runtime)
    expect(logs.count).toBe(1)
    const firstLog = (logs.logs as Array<{ behaviorId: string; status: string; trace?: unknown[] }>)[0]!
    expect(firstLog.behaviorId).toBe('ping')
    expect(firstLog.status).toBe('stopped')
    expect(firstLog.trace?.length).toBeGreaterThan(0)

    const rolledBack = await executeBotBehavior({ action: 'rollback' }, 'sess-evo', runtime)
    expect(rolledBack.ok).toBe(true)
    expect(rolledBack.label).toBe('v1')

    const rolledForward = await executeBotBehavior({ action: 'rollback', revision: 'v2' }, 'sess-evo', runtime)
    expect(rolledForward.label).toBe('v2')
  }, 15_000)

  it('allows home sessions and BOT_HOME work sessions while refusing checkout work sessions and non-bot sessions', async () => {
    const { homePath, behaviors, runtime } = setup()
    await behaviors.ensureWorkspace(homePath)
    setBotBehaviorToolRuntime(runtime)

    sessionBotMock.mockImplementation((sessionId: string) => {
      if (sessionId === 'sess-home') return { bot: { id: 'bot-1', homePath }, role: 'home' }
      if (sessionId === 'sess-evo') return { bot: { id: 'bot-1', homePath }, role: 'work' }
      if (sessionId === 'sess-checkout') return { bot: { id: 'bot-1', homePath }, role: 'work' }
      return null
    })

    const makeDeps = (sessionId: string, projectPath: string) => ({
      sessionId,
      sessionHost: { getSession: () => ({ projectPath }) },
    }) as never

    const homeRes = await botBehaviorHandler({ action: 'status' }, makeDeps('sess-home', homePath))
    expect(homeRes.isError).toBeUndefined()

    const evoRes = await botBehaviorHandler({ action: 'status' }, makeDeps('sess-evo', homePath))
    expect(evoRes.isError).toBeUndefined()

    const checkoutRes = await botBehaviorHandler({ action: 'status' }, makeDeps('sess-checkout', join(homePath, 'projects', 'repo', 'wt')))
    expect(checkoutRes.isError).toBe(true)

    const nonBotRes = await botBehaviorHandler({ action: 'status' }, makeDeps('user-sess', '/tmp/user'))
    expect(nonBotRes.isError).toBe(true)
  })
})
