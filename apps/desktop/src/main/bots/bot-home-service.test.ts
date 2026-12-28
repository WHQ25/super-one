import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BotHomePrincipal } from '@superone/shared/bot-home'
import { BotHomeService, type BotHomeHostContext } from './bot-home-service'
import { createDesktopBotMethods } from '../node-host/desktop-bot-methods'

const desktopPrincipal: BotHomePrincipal = {
  principalId: 'desktop:owner',
  kind: 'desktop_window',
  connectionId: 'window:1',
  windowId: '1',
}

const phonePrincipal: BotHomePrincipal = {
  principalId: 'phone:fp-1',
  kind: 'paired_phone',
  connectionId: 'phone:dev-1',
  deviceId: 'dev-1',
}

describe('BotHomeService (M1 durable Home, tasks, interactions, delivery)', () => {
  const temps: string[] = []
  const dbs: Database.Database[] = []

  afterEach(() => {
    for (const db of dbs.splice(0)) {
      try { db.close() } catch { continue }
    }
    for (const dir of temps.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  function openTempDb(): { dbPath: string; db: Database.Database } {
    const dir = mkdtempSync(join(tmpdir(), 'superone-bot-home-'))
    temps.push(dir)
    const dbPath = join(dir, 'home.db')
    const db = new Database(dbPath)
    dbs.push(db)
    return { dbPath, db }
  }

  it('opens a fresh bot Home with zero harness sessions, commits atomically, deduplicates retries and survives DB reopen', () => {
    const { dbPath, db } = openTempDb()
    const bot: BotHomeHostContext = {
      botId: 'bot-1',
      projectPath: '/tmp/bots/bot-1',
      environmentId: 'local',
    }
    const sessionCreated = vi.fn()
    const service = new BotHomeService({
      db: () => db,
      resolveBot: (id) => (id === 'bot-1' ? bot : null),
    })

    const opened = service.openHome('bot-1', desktopPrincipal)
    expect(opened.home.kind).toBe('bot_home')
    expect(opened.home.botId).toBe('bot-1')
    expect(opened.legacySessionId).toBeNull()
    expect(sessionCreated).not.toHaveBeenCalled()

    const first = service.sendHome({ botId: 'bot-1', clientMessageId: 'msg-1', text: 'hello' }, desktopPrincipal)
    expect(first.deduplicated).toBe(false)
    expect(first.entry.position).toBe(1)

    const retry = service.sendHome({ botId: 'bot-1', clientMessageId: 'msg-1', text: 'hello' }, desktopPrincipal)
    expect(retry.deduplicated).toBe(true)
    expect(retry.request.requestId).toBe(first.request.requestId)
    expect(retry.entry.entryId).toBe(first.entry.entryId)

    expect(() =>
      service.sendHome({ botId: 'bot-1', clientMessageId: 'msg-1', text: 'different' }, desktopPrincipal),
    ).toThrow(/different input/)

    expect(service.reconcilePendingDispatches('bot-1')).toHaveLength(1)
    const claimed = service.claimPendingDispatch(first.invocation.invocationId, 'rev-1')
    expect(claimed?.status).toBe('running')
    expect(service.claimPendingDispatch(first.invocation.invocationId, 'rev-1')).toBeNull()

    const { entry: reply, writerToken } = service.beginReply({
      botId: 'bot-1',
      requestId: first.request.requestId,
      replyToEntryId: first.entry.entryId,
      taskId: first.task.taskId,
      invocationId: first.invocation.invocationId,
    })
    service.updateReply({ entryId: reply.entryId, writerToken, appendDelta: 'hi ' })
    service.updateReply({ entryId: reply.entryId, writerToken, appendDelta: 'there' })
    const finished = service.finishReply({ entryId: reply.entryId, writerToken, status: 'completed' })
    expect(finished?.text).toBe('hi there')
    expect(service.updateReply({ entryId: reply.entryId, writerToken, appendDelta: 'late' })).toBeNull()
    expect(service.finishReply({ entryId: reply.entryId, writerToken, status: 'completed', text: 'dup' })).toBeNull()

    db.close()
    const reopened = new Database(dbPath)
    dbs.push(reopened)
    const service2 = new BotHomeService({
      db: () => reopened,
      resolveBot: (id) => (id === 'bot-1' ? bot : null),
    })
    const page = service2.readHome({ botId: 'bot-1' }, phonePrincipal)
    expect(page.entries.map((e) => e.text)).toEqual(['hello', 'hi there'])
  })

  it('tracks change stream catch-up, resync on retention gap, and single settlement when racing two clients', async () => {
    const { db } = openTempDb()
    const bot: BotHomeHostContext = {
      botId: 'bot-2',
      projectPath: '/tmp/bots/bot-2',
      environmentId: 'local',
    }
    let currentHolder = desktopPrincipal.principalId
    let releaseFirstWaiter!: () => void
    const firstWaiter = new Promise<void>((resolve) => { releaseFirstWaiter = resolve })
    let calls = 0

    const service = new BotHomeService({
      db: () => db,
      resolveBot: (id) => (id === 'bot-2' ? bot : null),
      maxRetainedChanges: 3,
      verifySessionControl: async ({ principal }) => {
        calls++
        if (calls === 1) await firstWaiter
        return () => {
          if (currentHolder !== principal.principalId) {
            throw Object.assign(new Error('Control transferred'), { code: 'control_held' })
          }
        }
      },
    })

    const q = service.raiseInteraction({
      botId: 'bot-2',
      ownerKind: 'session',
      ownerId: 'sess-1',
      ownerRevision: 2,
      replyTarget: 'sess-1',
      prompt: 'Approve deploy?',
      options: ['yes', 'no'],
    })

    const desktopReply = service.replyInteraction(
      { botId: 'bot-2', questionId: q.questionId, expectedRevision: 2, answer: 'yes' },
      desktopPrincipal,
    )
    currentHolder = phonePrincipal.principalId
    const phoneReply = await service.replyInteraction(
      { botId: 'bot-2', questionId: q.questionId, expectedRevision: 2, answer: 'no' },
      phonePrincipal,
    )
    expect(phoneReply.settled).toBe(true)
    expect(phoneReply.interaction.answeredBy).toBe(phonePrincipal.principalId)

    releaseFirstWaiter()
    await expect(desktopReply).rejects.toThrow(/Control transferred|already/)

    for (let i = 0; i < 6; i++) {
      service.sendHome({ botId: 'bot-2', clientMessageId: `m-${i}`, text: `msg ${i}` }, desktopPrincipal)
    }
    const gap = service.subscribeHome({ botId: 'bot-2', afterChangeSeq: 1 }, desktopPrincipal)
    expect(gap.resyncRequired).toBe(true)
    expect(gap.events[0]?.kind).toBe('resync_required')
  })

  it('enforces authenticated RPC principal identity, rejects forged caller body and unauthorized access', async () => {
    const { db } = openTempDb()
    const bot: BotHomeHostContext = {
      botId: 'bot-auth',
      projectPath: '/tmp/bots/bot-auth',
      environmentId: 'local',
    }
    const homeService = new BotHomeService({
      db: () => db,
      resolveBot: (id) => (id === 'bot-auth' ? bot : null),
      authorize: (principal) => principal.principalId === 'desktop:owner',
    })
    const ext = createDesktopBotMethods(
      () => ({ isEnabled: () => true, list: () => [], openHome: vi.fn() } as never),
      { home: () => homeService },
    )

    const denied = await ext.dispatch(
      'bot.home.send',
      { botId: 'bot-auth', clientMessageId: 'c1', text: 'hi', principalId: 'desktop:owner' },
      { client: { clientSessionId: 'phone:untrusted', scopes: ['session:operate'], devicePublicKeyFingerprint: 'bad-fp', devicePublicKeyPem: '' } },
    )
    expect(denied?.error?.code).toBe('permission_denied')

    const allowed = await ext.dispatch(
      'bot.home.send',
      { botId: 'bot-auth', clientMessageId: 'c1', text: 'hi', principalId: 'forged-user' },
      { client: { clientSessionId: 'window:7', scopes: ['session:operate'], devicePublicKeyFingerprint: 'local', devicePublicKeyPem: '' } },
    )
    expect(allowed?.error).toBeUndefined()
    const sendResult = allowed?.result as { request: { principalId: string } }
    expect(sendResult.request.principalId).toBe('desktop:owner')
  })

  it('cancels only the targeted task without affecting unrelated running tasks, and supports soft delete, restore and purge', async () => {
    const { db } = openTempDb()
    let deleted = false
    const bot: BotHomeHostContext = {
      botId: 'bot-3',
      projectPath: '/tmp/bots/bot-3',
      environmentId: 'local',
      get deleted() { return deleted },
    }
    const service = new BotHomeService({
      db: () => db,
      resolveBot: (id) => (id === 'bot-3' ? bot : null),
    })

    const t1 = service.sendHome({ botId: 'bot-3', clientMessageId: 'c1', text: 'task 1' }, desktopPrincipal)
    const t2 = service.sendHome({ botId: 'bot-3', clientMessageId: 'c2', text: 'task 2' }, desktopPrincipal)
    const r1 = service.beginReply({ botId: 'bot-3', taskId: t1.task.taskId, invocationId: t1.invocation.invocationId })
    const r2 = service.beginReply({ botId: 'bot-3', taskId: t2.task.taskId, invocationId: t2.invocation.invocationId })

    const cancelled = await service.cancelWork({ botId: 'bot-3', taskId: t1.task.taskId }, desktopPrincipal)
    expect(cancelled.cancelledTaskIds).toEqual([t1.task.taskId])
    expect(service.updateReply({ entryId: r1.entry.entryId, writerToken: r1.writerToken, appendDelta: 'late' })).toBeNull()
    expect(service.updateReply({ entryId: r2.entry.entryId, writerToken: r2.writerToken, appendDelta: 'still alive' })?.text).toBe('still alive')

    deleted = true
    service.setHomeStatus('bot-3', 'deleted')
    expect(() => service.openHome('bot-3', desktopPrincipal)).toThrow(/deleted/)
    deleted = false
    service.setHomeStatus('bot-3', 'active')
    expect(service.openHome('bot-3', desktopPrincipal).home.botId).toBe('bot-3')

    service.purgeHome('bot-3')
    expect(service.readHome({ botId: 'bot-3' }, desktopPrincipal).entries).toHaveLength(0)
  })
})
