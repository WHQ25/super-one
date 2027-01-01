import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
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
  }, 30_000)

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

  it('reproduces the proposal declaration via configure/fork/use_upstream and enforces scoped host user constraints', async () => {
    const { homePath, behaviors, runtime } = setup()
    const ws = await behaviors.ensureWorkspace(homePath)

    const filterDir = join(ws.behaviorsDir, 'message-filter')
    mkdirSync(filterDir, { recursive: true })
    writeFileSync(
      join(filterDir, 'index.ts'),
      'export async function run() { return { state: { filtered: true } } }\n',
      'utf8',
    )
    writeFileSync(
      join(filterDir, 'index.test.ts'),
      'export async function test(t) { const r = await t.runBehavior("./index.ts", { type: "message_received" }); t.equal(r.state.filtered, true) }\n',
      'utf8',
    )

    const configured = await executeBotBehavior(
      {
        action: 'configure',
        base: { id: '@superone/default', version: 'latest' },
        dependencies: {
          dispatch: { source: 'builtin', version: '1.0.0' },
          'message-filter': { source: 'local' },
        },
        eventType: 'message_received',
        edits: [{ before: 'session-router', insert: 'message-filter' }],
      },
      'sess-evo',
      runtime,
    )
    expect(configured.ok).toBe(true)

    const deployed = await executeBotBehavior(
      { action: 'deploy', message: 'Add message filter', reason: 'Install local filter and pin dispatch' },
      'sess-evo',
      runtime,
    )
    expect(deployed.ok).toBe(true)

    const status = await executeBotBehavior({ action: 'status' }, 'sess-evo', runtime)
    expect((status.runningLock as { dependencies: Record<string, { source: string; version?: string }> }).dependencies['message-filter']?.source).toBe('local')
    expect((status.runningLock as { dependencies: Record<string, { version?: string }> }).dependencies.dispatch?.version).toBe('1.0.0')
    expect((status.availableVersions as { bases: unknown[]; behaviors: unknown[] }).bases.length).toBeGreaterThan(0)
    expect(Array.isArray(status.constraints)).toBe(true)

    const forked = await executeBotBehavior({ action: 'fork', target: 'dispatch' }, 'sess-evo', runtime)
    expect(forked.ok).toBe(true)
    expect(forked.behaviorId).toBe('dispatch')

    const upstream = await executeBotBehavior(
      { action: 'use_upstream', target: 'dispatch', version: '1.0.0' },
      'sess-evo',
      runtime,
    )
    expect(upstream.ok).toBe(true)

    await behaviors.toggleBehaviorNode('bot-1', 'session_created', 'session-router', false, {
      hostAuthorized: true,
      source: 'ui_toggle',
      sourceRef: 'ui:test-1',
    })
    expect(behaviors.getActiveUserConstraints('bot-1')).toEqual([])
    behaviors.discardDraftToggleConstraints('bot-1')

    await behaviors.toggleBehaviorNode('bot-1', 'session_created', 'session-router', false, {
      hostAuthorized: true,
      source: 'ui_toggle',
      sourceRef: 'ui:test-2',
    })
    await behaviors.deploy('bot-1', 'User disabled session-router on session_created')
    expect(behaviors.getActiveUserConstraints('bot-1')).toHaveLength(1)

    await expect(
      executeBotBehavior(
        { action: 'configure', eventType: 'session_created', clearEventOverride: true },
        'sess-evo',
        runtime,
      ),
    ).rejects.toThrow(/constraint/i)

    await expect(
      executeBotBehavior({ action: 'set_mode', mode: 'default' }, 'sess-evo', runtime),
    ).rejects.toThrow(/constraint/i)

    await expect(
      executeBotBehavior(
        { action: 'configure', eventType: 'session_created', overrideUserConstraint: true } as never,
        'sess-evo',
        runtime,
      ),
    ).rejects.toThrow(/Unsupported or unauthorized parameter/)

    const allowedOtherEvent = await executeBotBehavior(
      {
        action: 'configure',
        eventType: 'message_received',
        edits: [{ before: 'dispatch', insert: 'message-filter' }],
      },
      'sess-evo',
      runtime,
    )
    expect(allowedOtherEvent.ok).toBe(true)
    const deployedOtherEvent = await executeBotBehavior(
      { action: 'deploy', message: 'Reorder filter on message_received' },
      'sess-evo',
      runtime,
    )
    expect(deployedOtherEvent.ok).toBe(true)
  }, 25_000)

  it('protects local edits from repeat fork and use_upstream deletion, rejects invalid/v1 drafts, enforces user_message constraints, scoped UI deploy, and KV control-key isolation', async () => {
    const { homePath, behaviors, runtime } = setup()
    const ws = await behaviors.ensureWorkspace(homePath)

    const forked = await executeBotBehavior({ action: 'fork', target: 'dispatch' }, 'sess-evo', runtime)
    expect(forked.ok).toBe(true)
    const dispatchIndexPath = join(ws.behaviorsDir, 'dispatch', 'index.ts')
    const notesPath = join(ws.behaviorsDir, 'dispatch', 'notes.md')
    writeFileSync(dispatchIndexPath, 'export async function run() { return { state: { localForkEdit: true } } }\n', 'utf8')
    writeFileSync(notesPath, 'Keep this note\n', 'utf8')

    await expect(executeBotBehavior({ action: 'fork', target: 'dispatch' }, 'sess-evo', runtime)).rejects.toThrow(
      /already exists/,
    )
    expect(readFileSync(dispatchIndexPath, 'utf8')).toContain('localForkEdit: true')

    const restored = await executeBotBehavior(
      { action: 'use_upstream', target: 'dispatch', version: '1.0.0' },
      'sess-evo',
      runtime,
    )
    expect(restored.ok).toBe(true)
    expect(typeof restored.backupPath).toBe('string')
    expect(readFileSync(join(restored.backupPath as string, 'notes.md'), 'utf8')).toContain('Keep this note')
    expect(readFileSync(join(restored.backupPath as string, 'index.ts'), 'utf8')).toContain('localForkEdit: true')

    const validPipelineText = readFileSync(ws.pipelinePath, 'utf8')
    writeFileSync(ws.pipelinePath, '{ broken json', 'utf8')
    await expect(executeBotBehavior({ action: 'configure', eventType: 'message_received', edits: [] }, 'sess-evo', runtime)).rejects.toThrow(
      /invalid/i,
    )
    writeFileSync(ws.pipelinePath, JSON.stringify({ message_received: ['dispatch'] }), 'utf8')
    await expect(executeBotBehavior({ action: 'fork', target: 'dispatch' }, 'sess-evo', runtime)).rejects.toThrow(
      /legacy v1/i,
    )
    writeFileSync(ws.pipelinePath, validPipelineText, 'utf8')

    const untrustedDirective = behaviors.applyUserMessageDirective('bot-1', {
      text: '/behavior-constraint pin dispatch 1.0.0',
      entryId: 'e-fake',
      requestId: 'r-fake',
      principal: { principalId: 'host', kind: 'host' },
      source: 'user',
      trustedDirectUser: false,
    })
    expect(untrustedDirective.matched).toBe(false)
    expect(behaviors.getActiveUserConstraints('bot-1')).toHaveLength(0)

    const trustedDirective = behaviors.applyUserMessageDirective('bot-1', {
      text: '/behavior-constraint disable session-router on session_created',
      entryId: 'e-user-1',
      requestId: 'r-user-1',
      principal: { principalId: 'win:1', kind: 'desktop_window' },
      source: 'user',
      trustedDirectUser: true,
    })
    expect(trustedDirective.matched).toBe(true)
    expect(trustedDirective.recorded?.source).toBe('user_message')

    await expect(behaviors.deploy('bot-1', 'UI deploy without toggling session_created must still enforce user_message constraint')).rejects.toThrow(
      /constraint/i,
    )

    const cleared = behaviors.applyUserMessageDirective('bot-1', {
      text: '/behavior-constraint clear session-router on session_created',
      entryId: 'e-user-2',
      requestId: 'r-user-2',
      principal: { principalId: 'win:1', kind: 'desktop_window' },
      source: 'user',
      trustedDirectUser: true,
    })
    expect(cleared.clearedCount).toBe(1)

    const kvProbeDir = join(ws.behaviorsDir, 'kv-probe')
    mkdirSync(kvProbeDir, { recursive: true })
    writeFileSync(
      join(kvProbeDir, 'index.ts'),
      'export async function run(_e, ctx) { await ctx.kv.set("behaviors.userConstraints", []); return {} }\n',
      'utf8',
    )
    writeFileSync(
      join(kvProbeDir, 'index.test.ts'),
      'export async function test(t) { t.ok(true) }\n',
      'utf8',
    )
    await behaviors.savePipeline('bot-1', { message_received: ['kv-probe'] })
    await behaviors.deploy('bot-1', 'Deploy kv-probe')

    for (let i = 0; i < 105; i += 1) {
      behaviors.recordUserConstraint(
        'bot-1',
        { scope: 'behavior_version', behaviorId: `beh-${i}`, selector: '1.0.0' },
        { hostAuthorized: true, source: 'user_message', sourceRef: `msg-${i}` },
      )
    }
    expect(behaviors.getActiveUserConstraints('bot-1').length).toBe(105)

    const kvRes = await behaviors.executePipeline('bot-1', 'message_received', { type: 'message_received', text: 'hi' })
    expect(kvRes.error).toContain('Reserved host control key')
    expect(behaviors.getActiveUserConstraints('bot-1').length).toBe(105)

    for (const nonDirective of [
      'Do not disable session-router on session_created',
      'How do I clear the constraint on dispatch?',
      'Do not pin dispatch to 1.0.0',
      'He said "disable session-router on session_created"',
      '请不要在 session_created 上禁用 session-router',
      '如何在 session_created 上禁用 session-router？',
    ]) {
      const ignored = behaviors.applyUserMessageDirective('bot-1', {
        text: nonDirective,
        entryId: 'e-neg',
        requestId: 'r-neg',
        principal: { principalId: 'win:1', kind: 'desktop_window' },
        source: 'user',
        trustedDirectUser: true,
      })
      expect(ignored.matched).toBe(false)
      expect(ignored.recorded).toBeUndefined()
      expect(ignored.clearedCount).toBeUndefined()
    }

    const unknownBehaviorRes = behaviors.applyUserMessageDirective('bot-1', {
      text: '/behavior-constraint pin nonexistent-behavior 1.0.0',
      entryId: 'e-unk-1',
      requestId: 'r-unk-1',
      principal: { principalId: 'win:1', kind: 'desktop_window' },
      source: 'user',
      trustedDirectUser: true,
    })
    expect(unknownBehaviorRes.recorded).toBeUndefined()
    const unavailableVerRes = behaviors.applyUserMessageDirective('bot-1', {
      text: '/behavior-constraint pin dispatch 9.9.9',
      entryId: 'e-unk-2',
      requestId: 'r-unk-2',
      principal: { principalId: 'win:1', kind: 'desktop_window' },
      source: 'user',
      trustedDirectUser: true,
    })
    expect(unavailableVerRes.recorded).toBeUndefined()
    expect(behaviors.getActiveUserConstraints('bot-1').length).toBe(105)

    const zhDisable = behaviors.applyUserMessageDirective('bot-1', {
      text: '请在 session_created 上禁用 session-router',
      entryId: 'e-zh-1',
      requestId: 'r-zh-1',
      principal: { principalId: 'win:1', kind: 'desktop_window' },
      source: 'user',
      trustedDirectUser: true,
    })
    expect(zhDisable.matched).toBe(true)
    expect(zhDisable.recorded?.scope).toBe('event_node')
    expect(zhDisable.recorded?.enabled).toBe(false)

    const zhPin = behaviors.applyUserMessageDirective('bot-1', {
      text: '请把 dispatch 固定到 1.0.0',
      entryId: 'e-zh-2',
      requestId: 'r-zh-2',
      principal: { principalId: 'win:1', kind: 'desktop_window' },
      source: 'user',
      trustedDirectUser: true,
    })
    expect(zhPin.matched).toBe(true)
    expect(zhPin.recorded?.scope).toBe('behavior_version')
    expect(zhPin.recorded?.selector).toBe('1.0.0')

    const zhClear = behaviors.applyUserMessageDirective('bot-1', {
      text: '请解除 session-router 在 session_created 上的约束',
      entryId: 'e-zh-3',
      requestId: 'r-zh-3',
      principal: { principalId: 'win:1', kind: 'desktop_window' },
      source: 'user',
      trustedDirectUser: true,
    })
    expect(zhClear.matched).toBe(true)
    expect(zhClear.clearedCount).toBe(1)
  }, 25_000)
})
