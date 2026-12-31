import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  resolveBotHomeHostCapabilities,
  type BotHomePrincipal,
} from '@superone/shared/bot-home'
import { BOT_BEHAVIOR_EVENT_BY_TYPE } from '@superone/shared/bot-program'
import { runDatabaseMigrations } from '../db/database-migrations'
import { saveBotSessionRole, markBotSessionRoleSettled } from '../db/db-bot-home'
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

  function openTempDb(): { dir: string; dbPath: string; db: Database.Database } {
    const dir = mkdtempSync(join(tmpdir(), 'superone-bot-home-'))
    temps.push(dir)
    const dbPath = join(dir, 'home.db')
    const db = new Database(dbPath)
    dbs.push(db)
    return { dir, dbPath, db }
  }

  it('opens a fresh bot Home with zero harness sessions, commits atomically, deduplicates retries and survives DB reopen', () => {
    const { dir, dbPath, db } = openTempDb()
    const bot: BotHomeHostContext = {
      botId: 'bot-1',
      projectPath: join(dir, 'bot-1'),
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
    const { dir, db } = openTempDb()
    const bot: BotHomeHostContext = {
      botId: 'bot-2',
      projectPath: join(dir, 'bot-2'),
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
    const { dir, db } = openTempDb()
    const bot: BotHomeHostContext = {
      botId: 'bot-auth',
      projectPath: join(dir, 'bot-auth'),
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
    const { dir, db } = openTempDb()
    let deleted = false
    const bot: BotHomeHostContext = {
      botId: 'bot-3',
      projectPath: join(dir, 'bot-3'),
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

  it('round-trips staged attachments, single-rich-item posts, postKey conflicts, and rejects foreign references', () => {
    const { dir, dbPath, db } = openTempDb()
    const botA: BotHomeHostContext = { botId: 'bot-a', projectPath: join(dir, 'bot-a'), environmentId: 'local' }
    const botB: BotHomeHostContext = { botId: 'bot-b', projectPath: join(dir, 'bot-b'), environmentId: 'local' }
    const service = new BotHomeService({
      db: () => db,
      resolveBot: (id) => (id === 'bot-a' ? botA : id === 'bot-b' ? botB : null),
    })

    const msgB = service.sendHome({ botId: 'bot-b', clientMessageId: 'b-1', text: 'secret in B' }, desktopPrincipal)
    const attB = service.stageAttachment({
      botId: 'bot-b',
      name: 'stolen.png',
      mimeType: 'image/png',
      base64: Buffer.from('b-bytes').toString('base64'),
    }, desktopPrincipal)

    const att1 = service.stageAttachment({
      botId: 'bot-a',
      id: 'att-1',
      name: 'first.png',
      mimeType: 'image/png',
      base64: Buffer.from('png-1').toString('base64'),
    }, desktopPrincipal)
    const att2 = service.stageAttachment({
      botId: 'bot-a',
      id: 'att-2',
      name: 'spec.pdf',
      mimeType: 'application/pdf',
      base64: Buffer.from('%PDF-1.7').toString('base64'),
    }, desktopPrincipal)
    expect(att1.path).toBeUndefined()
    expect(att2.path).toBeUndefined()

    const msgA = service.sendHome({
      botId: 'bot-a',
      clientMessageId: 'a-1',
      text: '',
      attachments: [att1, att2],
    }, desktopPrincipal)

    expect(msgA.entry.attachments?.map((a) => a.name)).toEqual(['first.png', 'spec.pdf'])
    expect(msgA.request.attachments?.map((a) => a.refId)).toEqual([att1.refId, att2.refId])

    expect(() =>
      service.sendHome({ botId: 'bot-a', clientMessageId: 'a-foreign-reply', text: 'hi', replyToEntryId: msgB.entry.entryId }, desktopPrincipal),
    ).toThrow(/does not belong to this Home/)

    expect(() =>
      service.sendHome({
        botId: 'bot-a',
        clientMessageId: 'a-foreign-att',
        text: 'hi',
        attachments: [attB],
      }, desktopPrincipal),
    ).toThrow(/does not belong to Bot/)

    expect(() =>
      service.commitPost({ botId: 'bot-a', text: 'bad', replyToEntryId: msgB.entry.entryId }),
    ).toThrow(/does not belong to this Home/)

    expect(() =>
      service.commitPost({ botId: 'bot-a', text: 'bad', requestId: msgB.request.requestId }),
    ).toThrow(/does not belong to this Home/)

    expect(() =>
      service.commitPost({
        botId: 'bot-a',
        text: 'too many widgets',
        widgets: [
          { id: 'w1', template: '@native/ui/media-gallery', data: { items: [] } },
          { id: 'w2', template: '@native/ui/files-previewer', data: { files: [] } },
        ],
      }),
    ).toThrow(/at most one rich widget/)

    expect(() =>
      service.commitPost({
        botId: 'bot-a',
        text: 'widget plus appView',
        widget: { template: '@native/ui/media-gallery', data: { items: [] } },
        appView: { viewId: 'v1', appId: 'app-1', resourceUri: 'ui://app-1/view', environmentId: 'local' },
      }),
    ).toThrow(/either a widget or an appView/)

    service.assignRequestSession(msgA.request.requestId, { environmentId: 'local', sessionId: 'sess-a1' })

    const post1 = service.commitPost({
      botId: 'bot-a',
      requestId: msgA.request.requestId,
      replyToEntryId: msgA.entry.entryId,
      postKey: 'progress-1',
      text: 'Checking build...',
      sourceRef: { environmentId: 'local', sessionId: 'sess-a1', messageId: 'm1', role: 'home' },
    })
    const post1Dup = service.commitPost({
      botId: 'bot-a',
      requestId: msgA.request.requestId,
      replyToEntryId: msgA.entry.entryId,
      postKey: 'progress-1',
      text: 'Checking build...',
      sourceRef: { environmentId: 'local', sessionId: 'sess-a1', messageId: 'm1', role: 'home' },
    })
    expect(post1Dup.deduplicated).toBe(true)
    expect(post1Dup.entry.entryId).toBe(post1.entry.entryId)

    expect(() =>
      service.commitPost({
        botId: 'bot-a',
        requestId: msgA.request.requestId,
        replyToEntryId: msgA.entry.entryId,
        postKey: 'progress-1',
        text: 'DIFFERENT TEXT SAME KEY',
        sourceRef: { environmentId: 'local', sessionId: 'sess-a1', messageId: 'm1b', role: 'home' },
      }),
    ).toThrow(/different request or payload/)

    const msgA2 = service.sendHome({ botId: 'bot-a', clientMessageId: 'a-2', text: 'second' }, desktopPrincipal)
    expect(() =>
      service.commitPost({
        botId: 'bot-a',
        requestId: msgA2.request.requestId,
        postKey: 'progress-1',
        text: 'Checking build...',
      }),
    ).toThrow(/different request or payload/)

    const post2 = service.commitPost({
      botId: 'bot-a',
      requestId: msgA.request.requestId,
      postKey: 'final-widget',
      text: '',
      widget: { template: '@native/ui/media-gallery', data: { items: [{ path: '/a.png' }] } },
      sourceRef: { environmentId: 'local', sessionId: 'sess-a1', messageId: 'm2', role: 'home' },
    })
    const post3 = service.commitPost({
      botId: 'bot-a',
      requestId: msgA.request.requestId,
      postKey: 'final-app',
      text: 'Open app view',
      appView: { viewId: 'v1', appId: 'app-1', resourceUri: 'ui://app-1/view', environmentId: 'local' },
      sourceRef: { environmentId: 'local', sessionId: 'sess-a1', messageId: 'm3', role: 'home' },
    })
    expect(post2.entry.widgets?.[0]?.template).toBe('@native/ui/media-gallery')
    expect(post3.entry.appView?.viewId).toBe('v1')

    saveBotSessionRole(db, { sessionId: 'sess-a1', botId: 'bot-a', role: 'home', createdAt: new Date().toISOString() })
    expect(service.resolveQuote('bot-a', post1.entry.entryId, 'Checking')).toMatchObject({
      replyToEntryId: post1.entry.entryId,
      sessionId: 'sess-a1',
      sessionEligibility: 'eligible',
      quoteText: 'Checking',
    })
    markBotSessionRoleSettled(db, 'sess-a1', { reason: 'replaced' })
    expect(service.resolveQuote('bot-a', post1.entry.entryId)?.sessionEligibility).toBe('settled')
    expect(service.resolveQuote('bot-a', msgB.entry.entryId)).toBeNull()

    db.close()
    const reopened = new Database(dbPath)
    dbs.push(reopened)
    const reloaded = new BotHomeService({ db: () => reopened, resolveBot: (id) => (id === 'bot-a' ? botA : null) })
    const page = reloaded.readHome({ botId: 'bot-a' }, desktopPrincipal)
    expect(page.entries.map((e) => e.entryId)).toContain(post2.entry.entryId)
    expect(page.entries.find((e) => e.entryId === post2.entry.entryId)?.widgets?.[0]?.template).toBe('@native/ui/media-gallery')
    expect(page.entries.find((e) => e.entryId === post3.entry.entryId)?.appView?.appId).toBe('app-1')
  })

  it('resolves quotes against production sessions schema (is_settled, bot_id, bot_role) without bot_session_roles rows', () => {
    const { dir, db } = openTempDb()
    runDatabaseMigrations(db)
    const bot: BotHomeHostContext = { botId: 'bot-real', projectPath: join(dir, 'bot-real'), environmentId: 'local' }
    const service = new BotHomeService({ db: () => db, resolveBot: (id) => (id === 'bot-real' ? bot : null) })

    db.prepare("INSERT INTO projects (id, path, name, added_at) VALUES ('p1', ?, 'BotReal', '2026-01-01')").run(bot.projectPath)
    db.prepare("INSERT INTO sessions (id, project_id, title, bot_id, bot_role, is_settled, created_at) VALUES ('s-eligible', 'p1', 'Home A', 'bot-real', 'home', 0, '2026-01-01')").run()
    db.prepare("INSERT INTO sessions (id, project_id, title, bot_id, bot_role, is_settled, created_at) VALUES ('s-settled', 'p1', 'Home Old', 'bot-real', 'home', 1, '2026-01-01')").run()
    db.prepare("INSERT INTO sessions (id, project_id, title, bot_id, bot_role, is_settled, created_at) VALUES ('s-work', 'p1', 'Worker 1', 'bot-real', 'work', 0, '2026-01-01')").run()
    db.prepare("INSERT INTO sessions (id, project_id, title, bot_id, bot_role, is_settled, created_at) VALUES ('s-foreign', 'p1', 'Other Home', 'bot-other', 'home', 0, '2026-01-01')").run()

    const eEligible = service.commitPost({ botId: 'bot-real', text: 'from active home', sourceRef: { environmentId: 'local', sessionId: 's-eligible', messageId: 'm1' } })
    const eSettled = service.commitPost({ botId: 'bot-real', text: 'from settled home', sourceRef: { environmentId: 'local', sessionId: 's-settled', messageId: 'm2' } })
    const eWork = service.commitPost({ botId: 'bot-real', text: 'from work', sourceRef: { environmentId: 'local', sessionId: 's-work', messageId: 'm3' } })
    const eForeign = service.commitPost({ botId: 'bot-real', text: 'from foreign', sourceRef: { environmentId: 'local', sessionId: 's-foreign', messageId: 'm4' } })
    const eMissing = service.commitPost({ botId: 'bot-real', text: 'from missing', sourceRef: { environmentId: 'local', sessionId: 's-gone', messageId: 'm5' } })

    expect(service.resolveQuote('bot-real', eEligible.entry.entryId)?.sessionEligibility).toBe('eligible')
    expect(service.resolveQuote('bot-real', eSettled.entry.entryId)?.sessionEligibility).toBe('settled')
    expect(service.resolveQuote('bot-real', eWork.entry.entryId)?.sessionEligibility).toBe('unavailable')
    expect(service.resolveQuote('bot-real', eForeign.entry.entryId)?.sessionEligibility).toBe('unavailable')
    expect(service.resolveQuote('bot-real', eMissing.entry.entryId)?.sessionEligibility).toBe('unavailable')
  })

  it('enforces conditional assignment, single atomic transfer, full environment ownership, cancellation fencing, and atomic suggestion launch', async () => {
    const { dir, dbPath, db } = openTempDb()
    const bot: BotHomeHostContext = { botId: 'bot-h', projectPath: join(dir, 'bot-h'), environmentId: 'local' }
    const emitted: Array<{ kind: string }> = []
    const service = new BotHomeService({
      db: () => db,
      resolveBot: (id) => (id === 'bot-h' ? bot : null),
      onChange: (ev) => emitted.push({ kind: ev.kind }),
    })

    const sent = service.sendHome({ botId: 'bot-h', clientMessageId: 'h-1', text: 'check refactor' }, desktopPrincipal)
    const assignedA = service.assignRequestSession(sent.request.requestId, { environmentId: 'local', sessionId: 'sess-a' })
    expect(assignedA?.assignedSessionRef).toEqual({ environmentId: 'local', sessionId: 'sess-a' })
    expect(service.assignRequestSession(sent.request.requestId, { environmentId: 'local', sessionId: 'sess-a' })?.assignedSessionRef?.sessionId).toBe('sess-a')

    expect(() =>
      service.commitPost({ botId: 'bot-h', requestId: sent.request.requestId, text: 'direct behavior post after assignment' }),
    ).toThrow(/Direct Behavior post cannot write/)

    const transferred = service.transferRequestOwnership({
      botId: 'bot-h',
      requestId: sent.request.requestId,
      fromSessionId: 'sess-a',
      fromEnvironmentId: 'local',
      toSessionRef: { environmentId: 'local', sessionId: 'sess-b' },
      reason: 'B owns the refactor plan',
    })
    expect(transferred.request.assignedSessionRef?.sessionId).toBe('sess-b')
    expect(transferred.request.ownerGeneration).toBe(2)

    expect(() =>
      service.assignRequestSession(sent.request.requestId, { environmentId: 'local', sessionId: 'sess-a' }),
    ).toThrow(/already assigned/)

    expect(() =>
      service.commitPost({
        botId: 'bot-h',
        requestId: sent.request.requestId,
        expectedSessionId: 'sess-a',
        expectedEnvironmentId: 'local',
        text: 'late post from A',
      }),
    ).toThrow(/no longer owns request/)

    expect(() =>
      service.commitPost({
        botId: 'bot-h',
        requestId: sent.request.requestId,
        expectedSessionId: 'sess-b',
        expectedEnvironmentId: 'node-wrong',
        text: 'wrong env post',
      }),
    ).toThrow(/does not own request/)

    expect(() =>
      service.transferRequestOwnership({
        botId: 'bot-h',
        requestId: sent.request.requestId,
        fromSessionId: 'sess-b',
        toSessionRef: { environmentId: 'local', sessionId: 'sess-c' },
        reason: 'second bounce',
      }),
    ).toThrow(/already been transferred/)

    const sentCancelled = service.sendHome({ botId: 'bot-h', clientMessageId: 'h-cancel', text: 'cancel me' }, desktopPrincipal)
    service.assignRequestSession(sentCancelled.request.requestId, { environmentId: 'local', sessionId: 'sess-a' })
    await service.cancelWork({ botId: 'bot-h', taskId: sentCancelled.task.taskId }, desktopPrincipal)
    expect(() =>
      service.commitPost({
        botId: 'bot-h',
        requestId: sentCancelled.request.requestId,
        expectedSessionId: 'sess-a',
        text: 'post after cancel',
      }),
    ).toThrow(/cancelled/)
    expect(() =>
      service.transferRequestOwnership({
        botId: 'bot-h',
        requestId: sentCancelled.request.requestId,
        fromSessionId: 'sess-a',
        toSessionRef: { environmentId: 'local', sessionId: 'sess-b' },
        reason: 'transfer after cancel',
      }),
    ).toThrow(/cancelled/)

    expect(() =>
      service.sendHome({ botId: 'bot-h', clientMessageId: 'spoof-sug', text: 'hi', source: 'task_suggestion' }, desktopPrincipal),
    ).toThrow(/launchSuggestion/)

    const cardPost = service.commitPost({
      botId: 'bot-h',
      text: 'Suggested follow-up',
      sourceRef: { environmentId: 'local', sessionId: 'sess-a', messageId: 'suggestion' },
      widget: {
        template: '@native/ui/task-suggestion',
        data: { title: 'Clean up flaky test', tldr: 'Remove timer race', prompt: 'Fix the timer race in foo.test.ts' },
      },
    })
    const suggestion = service.getSuggestion('bot-h', cardPost.entry.widgets![0]!.suggestionId!)!

    emitted.length = 0
    const origPrepare = db.prepare.bind(db)
    let failInsertOnce = true
    const spy = vi.spyOn(db, 'prepare').mockImplementation((sql: string) => {
      if (failInsertOnce && sql.includes('INSERT INTO bot_home_entries')) {
        failInsertOnce = false
        throw new Error('simulated crash mid-transaction')
      }
      return origPrepare(sql)
    })
    expect(() =>
      service.claimSuggestionLaunch({ botId: 'bot-h', suggestionId: suggestion.suggestionId }, desktopPrincipal),
    ).toThrow(/simulated crash mid-transaction/)
    spy.mockRestore()
    expect(emitted).toHaveLength(0)
    expect(service.getSuggestion('bot-h', suggestion.suggestionId)?.state).toBe('pending')

    db.close()
    const reopened = new Database(dbPath)
    dbs.push(reopened)
    const service2 = new BotHomeService({ db: () => reopened, resolveBot: (id) => (id === 'bot-h' ? bot : null) })
    const firstClick = service2.claimSuggestionLaunch({ botId: 'bot-h', suggestionId: suggestion.suggestionId }, desktopPrincipal)
    const secondClick = service2.claimSuggestionLaunch({ botId: 'bot-h', suggestionId: suggestion.suggestionId }, phonePrincipal)
    expect(firstClick.deduplicated).toBe(false)
    expect(secondClick.deduplicated).toBe(true)
    const page = { botId: 'bot-h', limit: 1 }
    expect(service2.readHome(page, desktopPrincipal).suggestions).toBeUndefined()
    expect(service2.readHome({ ...page, beforePosition: cardPost.entry.position + 1 }, phonePrincipal).suggestions)
      .toMatchObject([{ suggestionId: suggestion.suggestionId, state: 'launched' }])
    expect(secondClick.suggestion.launchedRequestId).toBe(firstClick.suggestion.launchedRequestId)
    expect(secondClick.sendResult?.request.requestId).toBe(firstClick.sendResult?.request.requestId)
  })

  it('enforces pause policy with trusted direct user origin, blocks spoofed origins, and buffers/flushes lifecycle events', () => {
    const { dir, db } = openTempDb()
    let paused = true
    let harnessDisabled = false
    const bot: BotHomeHostContext = {
      botId: 'bot-p',
      projectPath: join(dir, 'bot-p'),
      environmentId: 'local',
      get paused() { return paused },
      get harnessDisabled() { return harnessDisabled },
    }
    const service = new BotHomeService({ db: () => db, resolveBot: (id) => (id === 'bot-p' ? bot : null) })

    const direct = service.sendHome({ botId: 'bot-p', clientMessageId: 'p-1', text: 'direct user msg' }, desktopPrincipal)
    expect(direct.request.trustedDirectUser).toBe(true)

    const phoneDirect = service.sendHome({ botId: 'bot-p', clientMessageId: 'p-2', text: 'phone direct msg' }, phonePrincipal)
    expect(phoneDirect.request.trustedDirectUser).toBe(true)

    const hostPrincipal: BotHomePrincipal = { principalId: 'host:scheduler', kind: 'host' }
    expect(() =>
      service.sendHome({ botId: 'bot-p', clientMessageId: 'p-spoof', text: 'spoofed', source: 'user' }, hostPrincipal),
    ).toThrow(/paused/)

    expect(() =>
      service.sendHome({ botId: 'bot-p', clientMessageId: 'p-routine', text: 'spoofed', source: 'routine' }, desktopPrincipal),
    ).toThrow(/autonomous source/)

    harnessDisabled = true
    expect(() =>
      service.sendHome({ botId: 'bot-p', clientMessageId: 'p-disabled', text: 'hello' }, desktopPrincipal),
    ).toThrow(/harness is disabled/)
    harnessDisabled = false

    const pausedEvent = { ...BOT_BEHAVIOR_EVENT_BY_TYPE.bot_paused.examplePayload, botId: 'bot-p', homeId: direct.entry.homeId }
    const resumedEvent = { ...BOT_BEHAVIOR_EVENT_BY_TYPE.bot_resumed.examplePayload, botId: 'bot-p', homeId: direct.entry.homeId }
    service.enqueueBehaviorEvent(pausedEvent, 'buffered_paused')
    expect(service.listPendingBehaviorEvents('bot-p', ['pending'])).toHaveLength(0)

    paused = false
    expect(service.releaseBufferedBehaviorEvents('bot-p', 'buffered_paused')).toBe(1)
    service.enqueueBehaviorEvent(resumedEvent, 'pending')
    const ordered = service.listPendingBehaviorEvents('bot-p', ['pending'])
    expect(ordered.map((e) => e.eventType)).toEqual(['bot_paused', 'bot_resumed'])

    expect(service.discardBehaviorEvents('bot-p')).toBe(2)
    expect(service.listPendingBehaviorEvents('bot-p', ['pending'])).toHaveLength(0)

    expect(resolveBotHomeHostCapabilities({ environmentKind: 'local' }).explicitPost).toBe(true)
    expect(resolveBotHomeHostCapabilities({ environmentKind: 'remote', remoteSupportsExplicitHome: false }).explicitPost).toBe(false)
    expect(resolveBotHomeHostCapabilities({ environmentKind: 'sandbox', remoteSupportsExplicitHome: true })).toMatchObject({ explicitPost: true, behaviorPipeline: false, sessionFork: false })
  })

  it('fences terminal failed rows against late assignment, side-effect recording, handoff, and new posts while preserving idempotent postKey retry and pre-dispatch posts', () => {
    const { dir, db } = openTempDb()
    const bot: BotHomeHostContext = { botId: 'bot-term', projectPath: join(dir, 'bot-term'), environmentId: 'local' }
    const service = new BotHomeService({
      db: () => db,
      resolveBot: (id) => (id === 'bot-term' ? bot : null),
    })

    const preDispatch = service.sendHome({ botId: 'bot-term', clientMessageId: 'pre-1', text: 'ping' }, desktopPrincipal)
    const directPost = service.commitPost({
      botId: 'bot-term',
      requestId: preDispatch.request.requestId,
      postKey: 'direct-pong',
      text: 'pong',
    })
    expect(directPost.deduplicated).toBe(false)
    expect(directPost.entry.text).toBe('pong')

    const sent = service.sendHome({ botId: 'bot-term', clientMessageId: 'fail-1', text: 'run task' }, desktopPrincipal)
    service.claimPendingDispatch(sent.invocation.invocationId, 'rev-1')
    service.assignRequestSession(sent.request.requestId, { environmentId: 'local', sessionId: 'sess-fail-a' })
    const earlyPost = service.commitPost({
      botId: 'bot-term',
      requestId: sent.request.requestId,
      expectedSessionId: 'sess-fail-a',
      expectedEnvironmentId: 'local',
      postKey: 'early-post-1',
      text: 'started work',
      sourceRef: { environmentId: 'local', sessionId: 'sess-fail-a', role: 'home' },
    })
    expect(earlyPost.deduplicated).toBe(false)

    service.completeInvocation(sent.invocation.invocationId, 'failed', { error: 'boom' })
    expect(service.getRequest(sent.request.requestId)?.state).toBe('failed')
    expect(service.getInvocationStatus(sent.invocation.invocationId)).toBe('failed')

    expect(() =>
      service.assignRequestSession(sent.request.requestId, { environmentId: 'local', sessionId: 'sess-fail-b' }),
    ).toThrow(/failed|already/)

    const sentNoEffect = service.sendHome({ botId: 'bot-term', clientMessageId: 'fail-no-effect', text: 'fail before effect' }, desktopPrincipal)
    service.claimPendingDispatch(sentNoEffect.invocation.invocationId, 'rev-1')
    service.assignRequestSession(sentNoEffect.request.requestId, { environmentId: 'local', sessionId: 'sess-fail-a' })
    service.completeInvocation(sentNoEffect.invocation.invocationId, 'failed', { error: 'boom-early' })

    expect(() =>
      service.recordRequestSideEffect(sentNoEffect.request.requestId, {
        environmentId: 'local',
        sessionId: 'sess-fail-a',
        expectedGeneration: 1,
      }),
    ).toThrow(/no longer active \(failed\)/)
    expect(service.getRequest(sentNoEffect.request.requestId)?.sideEffectRecorded).not.toBe(true)

    expect(() =>
      service.transferRequestOwnership({
        botId: 'bot-term',
        requestId: sent.request.requestId,
        fromSessionId: 'sess-fail-a',
        fromEnvironmentId: 'local',
        toSessionRef: { environmentId: 'local', sessionId: 'sess-fail-b' },
        reason: 'late transfer after failure',
      }),
    ).toThrow(/failed/)
    expect(service.getInvocationStatus(sent.invocation.invocationId)).toBe('failed')
    expect(service.getRequest(sent.request.requestId)?.assignedSessionRef?.sessionId).toBe('sess-fail-a')

    expect(() =>
      service.commitPost({
        botId: 'bot-term',
        requestId: sent.request.requestId,
        expectedSessionId: 'sess-fail-a',
        expectedEnvironmentId: 'local',
        postKey: 'late-post-after-fail',
        text: 'should fail',
        sourceRef: { environmentId: 'local', sessionId: 'sess-fail-a', role: 'home' },
      }),
    ).toThrow(/failed/)

    const retryEarly = service.commitPost({
      botId: 'bot-term',
      requestId: sent.request.requestId,
      expectedSessionId: 'sess-fail-a',
      expectedEnvironmentId: 'local',
      postKey: 'early-post-1',
      text: 'started work',
      sourceRef: { environmentId: 'local', sessionId: 'sess-fail-a', role: 'home' },
    })
    expect(retryEarly.deduplicated).toBe(true)
    expect(retryEarly.entry.entryId).toBe(earlyPost.entry.entryId)
  })
})
