import { hostTest, desktopPrincipal, initBotRuntimeHost } from './bot-runtime-host.test-fixtures'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { describe, expect, it, vi } from 'vitest'
import { runDatabaseMigrations } from '../db/database-migrations'
import type { AgentEvent } from '@superone/shared/agent-types'
import { toggleBotMessageReaction } from '../db/db-bot-reactions'
import { getBotKv } from '../db/db-bot-home'
import type { BotRow } from '../db/db-bots'
import type { SessionManager } from '../session/types'
import type { BotService } from './bot-service'

describe('Bot learning and release recovery', () => {
  function learningFixture() {
    const dir = mkdtempSync(join(tmpdir(), 'bot-learning-'))
    hostTest.temps.push(dir)
    const homePath = join(dir, 'home')
    mkdirSync(homePath)
    const botId = 'learning-bot'
    hostTest.db = new Database(join(dir, 'host.db'))
    runDatabaseMigrations(hostTest.db)
    hostTest.db
      .prepare(
        "INSERT INTO bots(id,slug,name,spec_json,created_at,updated_at) VALUES(?,'audit','audit','{}','2026','2026')",
      )
      .run(botId)
    const row = (hostTest.row = {
      id: botId,
      homePath,
      reviewEnabled: true,
      pausedAt: null,
      spec: { version: 1, name: 'Demo', description: '', runtime: { harnessId: 'claude' }, computer: { kind: 'host' } },
    } as BotRow)
    const prompts: string[] = []
    const sends: string[] = []
    const interrupted = vi.fn(async () => true)
    const control = {
      onCreate: () => {},
      review: async (_id: string) => {},
      unreadable: new Set<string>(),
    }
    const live = (id: string) => ({
      id,
      projectPath: homePath,
      interrupt: interrupted,
      snapshot: { messages: [{ id: 'm', role: 'user', content: 'content for ' + id }] },
      send: async ({ content }: { content: string }) => {
        sends.push(content)
      },
    })
    const bots = {
      isEnabled: () => true,
      get: () => ({ id: botId, homeSessionId: 'h' }),
      superoneHome: () => dir,
      ensureHomeThread: () => ({ sessionId: 'h', projectPath: homePath }),
      createBotSession: () => {
        control.onCreate()
        return 'review-' + prompts.length
      },
      sessionBot: (id: string) => (control.unreadable.has(id) ? null : { bot: row, role: id === 'h' ? 'home' : 'work' }),
    } as unknown as BotService
    const listeners = new Set<Parameters<SessionManager['onAny']>[0]>()
    const emit = (id: string, event: AgentEvent) => {
      for (const fn of [...listeners]) fn(id, event, false)
    }
    const sessions = {
      getSession: live,
      onAny: (fn: Parameters<SessionManager['onAny']>[0]) => {
        listeners.add(fn)
        return () => listeners.delete(fn)
      },
      createSession: ({ id }: { id: string }) => ({
        id,
        projectPath: homePath,
        isStreaming: () => false,
        interrupt: interrupted,
        send: async ({ content }: { content: string }) => {
          prompts.push(content)
          await control.review(id)
        },
      }),
    } as unknown as SessionManager
    const start = () => {
      const host = initBotRuntimeHost({ bots, sessions, sendIpc: () => {} })
      hostTest.disposers.push(() => host.dispose())
      return host
    }
    const host = start()
    const pending = () => getBotKv(hostTest.db, botId, 'evolution.pendingSessions')
    const settle = (n: number) =>
      host.notifySessionSettled({ botId, sessionId: 's' + n, role: 'work', status: 'completed' })
    const batch = (size = 5) => Promise.all(Array.from({ length: size }, (_, i) => settle(i + 1)))
    let counter = 0
    const send = async (text: string) => {
      const msg = host.home.sendHome({ botId, text, clientMessageId: 'client-' + ++counter }, desktopPrincipal)
      return host.router.dispatchHomeSend({
        botId,
        requestId: msg.request.requestId,
        invocationId: msg.invocation.invocationId,
        principal: desktopPrincipal,
      })
    }
    const page = () => host.home.readHome({ botId, limit: 100 }, desktopPrincipal).entries.map((e) => e.text)
    return {
      emit,
      row,
      host,
      botId,
      homePath,
      prompts,
      sends,
      interrupted,
      control,
      pending,
      settle,
      batch,
      send,
      page,
      start,
    }
  }

  it('drains concurrent and duplicate settlements, consuming current feedback once per ID', async () => {
    const { botId, prompts, pending, batch, settle } = learningFixture()
    const react = (messageId: string, emoji: string) =>
      toggleBotMessageReaction({ botId, sessionId: 'bot-home:' + botId, messageId, emoji })
    react('e1', '👎')
    react('e2', '👍')
    react('e2', '👍')
    await Promise.all([batch(10), settle(1), settle(10)])
    expect(prompts).toHaveLength(2)
    expect(prompts.join('').match(/👎/g)).toHaveLength(1)
    expect(prompts.join('')).not.toContain('👍')
    expect(prompts[0]).toContain('content for s5')
    expect(prompts[1]).toContain('content for s10')
    expect(pending()).toEqual([])
  }, 15000)

  it('retains a failed review batch and retries after a restart', async () => {
    const { prompts, pending, batch, control, host, start } = learningFixture()
    control.review = async () => {
      throw Error('temporary provider failure')
    }
    await batch()
    expect(pending()).toEqual(['s1', 's2', 's3', 's4', 's5'])
    host.dispose()
    control.review = async () => {}
    start()
    await vi.waitFor(() => expect(pending()).toEqual([]), { timeout: 5000 })
    expect(prompts).toHaveLength(2)
    expect(prompts[0]).toBe(prompts[1])
  })

  it('retains unavailable transcripts and excludes all review sessions including manual reviews', async () => {
    const { control, prompts, batch, settle, pending, host, botId, send } = learningFixture()
    control.unreadable.add('s2')
    await batch()
    expect(prompts).toHaveLength(0)
    control.unreadable.clear()
    await settle(5)
    await send('/learn test')
    await host.notifySessionSettled({ botId, sessionId: 'review-1', role: 'work', status: 'completed' })
    expect(prompts).toHaveLength(2)
    expect(pending()).toEqual([])
  })

  it('pauses automatic reviews, applies call limits and allows manual learning with automatic learning off', async () => {
    const { row, send, batch, prompts, settle, sends } = learningFixture()
    row.pausedAt = new Date().toISOString()
    await batch()
    expect(prompts).toHaveLength(0)
    row.pausedAt = null
    row.spec!.budget = { maxCalls: 0 }
    await settle(5)
    expect((await send('/learn budget'))?.status).toBe('failed')
    expect(prompts).toHaveLength(0)
    row.reviewEnabled = false
    row.spec!.budget = { maxCalls: 1 }
    expect((await send('/learn manual'))?.status).toBe('completed')
    expect(prompts).toHaveLength(1)
    expect(sends).toEqual([])
  })

  it('records manual acceptance before the model turn, cancels the review and revokes publication', async () => {
    const { control, prompts, host, botId, send, sends, interrupted, page } = learningFixture()
    let release!: () => void
    control.review = () =>
      new Promise<void>((resolve) => {
        release = resolve
      })
    const result = send('/learn stop')
    await vi.waitFor(() => expect(prompts).toHaveLength(1), { timeout: 5000 })
    expect(hostTest.db.prepare('SELECT dispatch_phase,session_id FROM bot_home_invocations').get()).toEqual({
      dispatch_phase: 'handoff_accepted',
      session_id: 'review-0',
    })
    await host.home.cancelWork({ botId }, desktopPrincipal)
    release()
    await result
    expect(interrupted).toHaveBeenCalled()
    await expect(host.behaviors.deploy(botId, 'too late', 'review-0')).rejects.toThrow()
    expect(page().join('')).not.toMatch(/Learned|completed without changes/)
    expect(sends).toEqual([])
  })

  it('keeps remote learning off this desktop and gives the user a visible error', async () => {
    const { row, prompts, send } = learningFixture()
    row.spec!.computer = { kind: 'remote', environmentId: 'remote-1' }
    const res = await send('/learn remote')
    expect(res?.status).toBe('failed')
    expect(res?.error).toMatch(/Learning is unavailable/)
    expect(prompts).toEqual([])
  })

  it('distinguishes draft edits from deployments and redacts the persistent trace', async () => {
    const { control, homePath, host, botId, send, sends, page } = learningFixture()
    control.review = async () => {
      writeFileSync(join(homePath, 'behaviors/session-router/index.ts'), 'export function run(){}')
    }
    const run = await send('/learn sk-fakeprivatevalue123456789')
    expect(page().join('')).toMatch(/Draft changed/)
    expect(page().join('')).not.toMatch(/Learned|Deployed/)
    const logs = host.behaviors.getLogs(botId)
    expect(JSON.stringify(logs)).not.toContain('fakeprivate')
    expect(run?.codeRevision).toMatch(/^[a-f0-9]{40}$/)
    expect(logs[0]?.revisionId).toBe(run?.codeRevision)
    expect(sends).toEqual([])
  })

  it('publishes the checked version, answers directly, and refreshes the next model context', async () => {
    const { botId, homePath, host, send, control, page, sends } = learningFixture()
    control.review = async (id) => {
      const dir = join(homePath, 'behaviors/answer')
      mkdirSync(dir)
      writeFileSync(
        join(dir, 'index.ts'),
        "export async function run(event,ctx){if(event.text==='ping'){await ctx.home.post({text:'pong'});return {stop:true}}}",
      )
      writeFileSync(
        join(dir, 'index.test.ts'),
        "export async function test(t){t.equal((await t.runBehavior('./index.ts',{type:'message_received',text:'ping'})).stop,true)}",
      )
      mkdirSync(join(homePath, 'memory'), { recursive: true })
      writeFileSync(join(homePath, 'memory/prefs.md'), 'Prefer compact answers')
      await host.behaviors.savePipeline(botId, {
        message_received: ['evolution', 'answer', 'session-router', 'dispatch'],
        session_settled: ['evolution'],
      })
      await host.behaviors.deploy(botId, 'publish answer', id)
    }
    await send('/learn respond with pong')
    expect(page().join('')).toContain('Deployed:')
    const result = await send('ping')
    expect(page()).toContain('pong')
    expect(sends).toEqual([])
    expect(result?.codeRevision).toBe((await host.behaviors.getView(botId)).repo?.deployedCommit)
    expect(host.behaviors.getLogs(botId, { behavior: 'answer' })[0]?.revisionId).toBe(result?.codeRevision)
    await send('next')
    expect(sends[0]).toContain('Prefer compact answers')
    expect(hostTest.db.prepare("SELECT COUNT(*) AS n FROM bot_learning_records WHERE kind='task'").get()).toEqual({
      n: 2,
    })
  }, 15000)

  it('redacts secrets in persisted behavior failure logs and allows manual recovery while paused', async () => {
    const { botId, homePath, host, row } = learningFixture()
    const initial = (await host.behaviors.getView(botId)).repo!.deployedCommit!
    const dir = join(homePath, 'behaviors/leaky')
    mkdirSync(dir)
    writeFileSync(
      join(dir, 'index.ts'),
      "export async function run(event) { if (event.fail) throw new Error('leaked sk-secretvalue9876543210'); return {} }",
    )
    writeFileSync(
      join(dir, 'index.test.ts'),
      "export async function test(t) { t.ok(await t.runBehavior('./index.ts', { type: 'message_received' })) }",
    )
    await host.behaviors.savePipeline(botId, {
      message_received: ['leaky', 'dispatch'],
      session_settled: ['evolution'],
    })
    await host.behaviors.deploy(botId, 'deploy leaky')

    const failed = await host.behaviors.executePipeline(botId, 'message_received', { type: 'message_received', text: 'boom', fail: true })
    expect(failed.error).not.toContain('secretvalue9876543210')
    expect(failed.error).toContain('[REDACTED]')
    const persisted = host.behaviors.getLogs(botId, { behavior: 'leaky', status: 'failed' })
    expect(persisted[0]?.error).toBe('Bot script failed')
    expect(JSON.stringify(persisted)).not.toContain('secretvalue9876543210')

    row.pausedAt = new Date().toISOString()
    await expect(host.behaviors.deploy(botId, 'blocked while paused', 'work-session-1')).rejects.toThrow(/paused/)
    const recovered = await host.behaviors.rollback(botId, initial)
    expect(recovered.repo?.deployedCommit).toBe(initial)
    const defaultMode = await host.behaviors.setMode(botId, 'default')
    expect(defaultMode.repo?.mode).toBe('default')
  }, 15000)
  async function installHandler(f: ReturnType<typeof learningFixture>, code: string) {
    const { host, botId, homePath } = f
    await host.behaviors.ensureWorkspace(homePath)
    const dir = join(homePath, 'behaviors', 'probe')
    mkdirSync(dir)
    writeFileSync(join(dir, 'index.ts'), code)
    writeFileSync(
      join(dir, 'index.test.ts'),
      "export async function test(t){t.ok(await t.runBehavior('./index.ts',{type:'message_received',text:'ping'}))}",
    )
    await host.behaviors.savePipeline(botId, {
      message_received: ['probe', 'dispatch'],
      session_settled: ['evolution'],
    })
    return host.behaviors.deploy(botId, 'publish handler')
  }

  it('rejects a missing Action on deploy and rollback', async () => {
    const f = learningFixture()
    const old = (await f.host.behaviors.getView(f.botId)).repo!.deployedCommit
    await expect(
      installHandler(f, "export async function run(e,ctx){await ctx.actions.call('missing',{});return {}}"),
    ).rejects.toThrow(/missing/)
    const draft = await f.host.behaviors.commit(f.botId)
    await expect(f.host.behaviors.rollback(f.botId, draft.repo!.revisions[0]!.hash)).rejects.toThrow(/missing/)
    expect((await f.host.behaviors.getView(f.botId)).repo!.deployedCommit).toBe(old)
  }, 15000)

  it('falls back for a dynamic missing Action before any effect', async () => {
    const f = learningFixture()
    f.row.reviewEnabled = false
    await installHandler(
      f,
      "export async function run(e,ctx){if(e.text==='dynamic') await ctx.actions.call(e.text);return {}}",
    )
    expect((await f.send('dynamic'))?.status).toBe('completed')
    expect(f.sends).toHaveLength(1)
  }, 15000)

  it('does not replay local effects after a crash between a KV update and a reply', async () => {
    const f = learningFixture()
    f.row.reviewEnabled = false
    await installHandler(
      f,
      "export async function run(e,ctx){await ctx.kv.set('count',(await ctx.kv.get('count')||0)+1);await new Promise(r=>setTimeout(r,350));await ctx.home.post('ok');return {stop:true}}",
    )
    const done = f.send('hello')
    const count = () => getBotKv(hostTest.db, f.botId, 'count')
    await vi.waitFor(() => expect(count()).toBe(1), { timeout: 5000, interval: 15 })
    const copy = hostTest.db.serialize()
    await done
    f.host.dispose()
    hostTest.db.close()
    hostTest.db = new Database(copy)
    f.start()
    await vi.waitFor(
      () => expect(hostTest.db.prepare('SELECT status FROM bot_home_invocations').get()).toEqual({ status: 'failed' }),
      { timeout: 2000 },
    )
    expect(count()).toBe(1)
    const invPayload = hostTest.db.prepare('SELECT payload_json FROM bot_home_invocations').get() as { payload_json?: string }
    expect(invPayload.payload_json ?? '').toMatch(/interrupted/i)
  }, 15000)

  it.each(['timeout', 'abort'])(
    'cancels a nested MCP Action on parent %s',
    async (mode) => {
      const f = learningFixture()
      const { executeBotAction } = await import('../mcp/bot-action-tools')
      await f.host.behaviors.ensureWorkspace(f.homePath)
      for (const [name, code] of Object.entries({
        outer: `export const meta={timeoutMs:${mode === 'timeout' ? 150 : 5000}}; export async function run(event,ctx){return ctx.actions.call('inner',event)}`,
        inner:
          "export async function run(event,ctx){if(event?.live){await ctx.kv.set('started', true);await new Promise(r=>setTimeout(r,350));await ctx.kv.set('late',true)} return true}",
      })) {
        writeFileSync(join(f.homePath, 'actions', name + '.ts'), code)
        writeFileSync(
          join(f.homePath, 'actions', name + '.test.ts'),
          "export async function test(t){t.ok(await t.runAction('./" + name + ".ts',{}))}",
        )
      }
      await f.host.behaviors.deploy(f.botId)
      const controller = new AbortController()
      const result = executeBotAction(
        { action: 'call', name: 'outer', input: { live: true } },
        'work',
        undefined,
        controller.signal,
      )
      if (mode === 'abort') {
        await vi.waitFor(() => expect(getBotKv(hostTest.db, f.botId, 'started')).toBe(true), {
          timeout: 3000,
          interval: 15,
        })
        controller.abort()
      }
      await expect(result).rejects.toThrow(mode === 'timeout' ? /timed out/ : /cancelled/)
      await new Promise((r) => setTimeout(r, 600))
      expect(getBotKv(hostTest.db, f.botId, 'late')).toBeUndefined()
    },
    15000,
  )

  it('retains a batch when candidate creation fails and the model handles the tool error', async () => {
    const { control, host, botId, homePath, batch, pending, page } = learningFixture()
    let rejected = ''
    control.review = async (id) => {
      writeFileSync(join(homePath, 'behaviors', 'pipeline.json'), '{')
      await host.behaviors.deploy(botId, 'bad', id).catch((e) => {
        rejected = String(e)
      })
    }
    await batch()
    expect(rejected).toContain('pipeline.json')
    expect(pending()).toHaveLength(5)
    expect(page().join('')).not.toContain('Draft changed')
    expect(page().join('')).toContain('Validation failed')
  })

  it.each([true, false])(
    'acknowledges a disconnected publication and its feedback once (rollback=%s)',
    async (rollback) => {
      const { control, host, botId, homePath, batch, settle, prompts } = learningFixture()
      const old = (await host.behaviors.getView(botId)).repo!.deployedCommit!
      toggleBotMessageReaction({ botId, sessionId: 'bot-home:' + botId, messageId: 'e1', emoji: '👎' })
      let published: string | undefined
      control.review = async (id) => {
        writeFileSync(join(homePath, 'behaviors', 'extra.md'), 'published')
        published = (await host.behaviors.deploy(botId, 'publish', id)).repo!.deployedCommit!
        throw Error('provider disconnected')
      }
      await batch()
      expect(published).toBeTruthy()
      expect(published).not.toBe(old)
      if (rollback) await host.behaviors.rollback(botId, old)
      control.review = async () => {}
      await settle(6)
      expect(prompts).toHaveLength(1)
      expect((await host.behaviors.getView(botId)).repo!.deployedCommit).toBe(rollback ? old : published)
      await batch(10)
      expect(prompts).toHaveLength(2)
      expect(prompts.filter((p) => p.includes('👎'))).toHaveLength(1)
    },
    20000,
  )

  it.each([true, false])(
    'recovers the Git to SQLite publication gap without another review (rollback=%s)',
    async (rollback) => {
      const f = learningFixture()
      const old = (await f.host.behaviors.getView(f.botId)).repo!.deployedCommit!
      toggleBotMessageReaction({ botId: f.botId, sessionId: 'bot-home:' + f.botId, messageId: 'e1', emoji: '👎' })
      // Leave the durable state that a crash after update-ref and before the SQL commit would leave.
      hostTest.db.exec(`CREATE TRIGGER interrupt_publication BEFORE INSERT ON bot_learning_records
      WHEN NEW.kind='deployed' BEGIN SELECT RAISE(ABORT,'commit interrupted'); END`)
      f.control.review = async (id) => {
        writeFileSync(join(f.homePath, 'behaviors', 'extra.md'), 'changed')
        await f.host.behaviors.deploy(f.botId, 'publish', id)
      }
      await f.batch()
      const published = (await f.host.behaviors.getView(f.botId)).repo!.deployedCommit!
      expect(published).not.toBe(old)
      expect(f.pending()).toHaveLength(5)
      const count = (kind: string) =>
        hostTest.db.prepare('SELECT count(*) FROM bot_learning_records WHERE kind=?').pluck().get(kind)
      expect(count('publishing')).toBe(1)
      hostTest.db.exec('DROP TRIGGER interrupt_publication')
      if (rollback) await f.host.behaviors.rollback(f.botId, old)
      f.host.dispose()
      const next = f.start()
      await vi.waitFor(() => expect(f.pending()).toEqual([]), { timeout: 5000 })
      expect(f.prompts).toHaveLength(1)
      expect((await next.behaviors.getView(f.botId)).repo!.deployedCommit).toBe(rollback ? old : published)
      expect(count('publishing')).toBe(0)
      if (rollback) {
        expect(count('unconfirmed')).toBe(1)
        expect(f.page().join('')).toContain('publication interrupted')
      } else {
        expect(count('feedback')).toBe(1)
        expect(count('deployed')).toBe(1)
        expect(count('reviewed')).toBe(2)
      }
    },
    20000,
  )

  it('keeps unread changes from consecutive reviews up to the next Home turn', async () => {
    const { control, homePath, sends, send } = learningFixture()
    await send('first')
    control.review = async (id) => {
      mkdirSync(join(homePath, 'memory'), { recursive: true })
      writeFileSync(
        join(homePath, 'memory', id + '.md'),
        id === 'review-0' ? 'Prefer concise answers' : 'Use JS examples',
      )
    }
    await send('/learn first')
    await send('/learn second')
    await send('next')
    expect(sends.at(-1)).toContain('Prefer concise answers')
    expect(sends.at(-1)).toContain('Use JS examples')
    await send('once more')
    expect(sends.at(-1)).not.toContain('<updated-bot-memory>')
  }, 15000)

  it('stops a pure Behavior at the task deadline before it can write or reply', async () => {
    const f = learningFixture()
    f.row.reviewEnabled = false
    await installHandler(
      f,
      "export async function run(e,ctx){await new Promise(r=>setTimeout(r,1100));await ctx.kv.set('expired',true);await ctx.home.post('late');return {stop:true}}",
    )
    f.row.spec!.budget = { maxDurationMs: 350 }
    const res = await f.send('go')
    expect(getBotKv(hostTest.db, f.botId, 'expired')).toBeUndefined()
    expect(res?.status).toBe('failed')
    expect(f.page()).not.toContain('late')
  }, 15000)

  it('rechecks a tightened call budget before review publication', async () => {
    const { row, send, host, botId, control, homePath } = learningFixture()
    const old = (await host.behaviors.getView(botId)).repo!.deployedCommit
    control.review = async (id) => {
      row.spec!.budget = { maxCalls: 0 }
      writeFileSync(join(homePath, 'behaviors', 'extra.md'), 'candidate')
      await host.behaviors.deploy(botId, 'publish', id)
    }
    expect((await send('/learn'))?.status).toBe('failed')
    expect((await host.behaviors.getView(botId)).repo!.deployedCommit).toBe(old)
  }, 15000)

  it('cancels cleanly when the deadline expires during session creation', async () => {
    const f = learningFixture()
    f.control.onCreate = () => {
      f.row.spec!.budget = { maxDurationMs: 0 }
    }
    expect((await f.send('/learn'))?.status).toBe('failed')
    expect(f.prompts).toHaveLength(0)
    expect(f.interrupted).toHaveBeenCalledOnce()
  })

  it('uses reported usage before allowing a review to publish', async () => {
    const f = learningFixture()
    const old = (await f.host.behaviors.getView(f.botId)).repo!.deployedCommit
    f.row.spec!.budget = { maxTokens: 20000 }
    let rejection = ''
    f.control.review = async (id) => {
      f.emit(id, { type: 'message_usage', messageId: 'reply', inputTokens: 18000, outputTokens: 2100 })
      writeFileSync(join(f.homePath, 'behaviors', 'extra.md'), 'candidate')
      await f.host.behaviors.deploy(f.botId, 'publish', id).catch((error) => {
        rejection = String(error)
      })
    }
    expect((await f.send('/learn'))?.status).toBe('failed')
    expect(rejection).toMatch(/token limit/i)
    expect((await f.host.behaviors.getView(f.botId)).repo!.deployedCommit).toBe(old)
  }, 15000)

  it('does not acknowledge an interrupted review even when send resolves normally', async () => {
    const f = learningFixture()
    f.control.review = async (id) => {
      f.emit(id, { type: 'status_change', status: 'streaming' })
      f.emit(id, { type: 'message_interrupted', messageId: 'interrupted' })
      f.emit(id, { type: 'status_change', status: 'idle' })
    }
    await f.batch()
    expect(f.pending()).toHaveLength(5)
    expect(f.page().join('')).not.toMatch(/completed without changes/)
    f.host.dispose()
    const next = f.start()
    await next.notifySessionSettled({ botId: f.botId, sessionId: 's5', role: 'work', status: 'completed' })
    expect(f.prompts).toHaveLength(1)
    expect(f.pending()).toHaveLength(5)
  })

  it.each([0, 1])('blocks manual and automatic learning with insufficient token budget (%i)', async (maxTokens) => {
    const { row, send, prompts, batch } = learningFixture()
    row.spec!.budget = { maxTokens }
    const res = await send('/learn review')
    await batch()
    expect(prompts).toHaveLength(0)
    expect(res?.status).toBe('failed')
  })
})
