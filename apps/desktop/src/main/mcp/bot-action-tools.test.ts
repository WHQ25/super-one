import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, describe, expect, it } from 'vitest'
import { removeBehaviorTreeForce } from '@superone/runtime/bot'
import { BotBehaviorsService } from '../bots/bot-behaviors-service'
import { executeBotAction } from './bot-action-tools'

describe('bot_action MCP tool', () => {
  const dirs: string[] = []
  const dbs: Database.Database[] = []

  afterEach(() => {
    for (const db of dbs.splice(0)) {
      if (db.open) db.close()
    }
    for (const dir of dirs.splice(0)) removeBehaviorTreeForce(dir)
  })

  it('lists and executes actions under BOT_HOME/actions with bot KV and nested calls', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'superone-bot-action-'))
    dirs.push(dir)
    const actionsDir = join(dir, 'actions')
    mkdirSync(actionsDir, { recursive: true })
    writeFileSync(
      join(actionsDir, 'double.ts'),
      `export async function run(input) { return { value: Number(input?.n ?? 0) * 2 } }\n`,
      'utf8',
    )
    writeFileSync(
      join(actionsDir, 'counter.ts'),
      `export async function run(input, ctx) {
        const prev = Number((await ctx.kv.get('count')) ?? 0)
        const next = prev + Number(input?.step ?? 1)
        await ctx.kv.set('count', next)
        const doubled = await ctx.actions.call('double', { n: next })
        return { count: next, doubled: doubled?.value }
      }\n`,
      'utf8',
    )
    const db = new Database(join(dir, 'action.db'))
    dbs.push(db)
    const runtime = {
      db: () => db,
      resolveBotForSession: (sessionId: string) =>
        sessionId === 's-1' ? { botId: 'bot-1', homePath: dir, role: 'home' } : null,
    }

    const service = new BotBehaviorsService({
      db: () => db,
      resolveBot: botId => ({botId, homePath:dir, reviewEnabled:true, spec:{} as never}),
    })
    await service.ensureWorkspace(dir)
    expect((await executeBotAction({action:'list'}, 's-1', runtime)).actions).toEqual([])
    for (const name of ['counter','double']) {
      writeFileSync(join(actionsDir, name + '.test.ts'), `export async function test(t) { t.ok(await t.runAction('./${name}.ts', {})) }`)
    }
    await service.deploy('bot-1')
    writeFileSync(join(actionsDir,'double.ts'), "throw Error('unpublished draft')")
    const listed = await executeBotAction({ action: 'list' }, 's-1', runtime)
    expect(listed).toEqual({ action: 'list', actions: ['counter', 'double'] })

    const first = await executeBotAction({ action: 'call', name: 'counter', input: { step: 2 } }, 's-1', runtime)
    expect(first).toEqual({ action: 'call', name: 'counter', result: { count: 2, doubled: 4 } })

    const second = await executeBotAction({ action: 'call', name: 'counter.ts', input: { step: 3 } }, 's-1', runtime)
    expect(second).toEqual({ action: 'call', name: 'counter', result: { count: 5, doubled: 10 } })

    await expect(executeBotAction({ action: 'call', name: '../escape' }, 's-1', runtime)).rejects.toThrow('Invalid action name')
    await expect(executeBotAction({ action: 'list' }, 'other', runtime)).rejects.toThrow('only available to a bot session')
  })
})
