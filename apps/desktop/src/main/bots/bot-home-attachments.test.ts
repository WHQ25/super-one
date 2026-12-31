import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BotHomePrincipal } from '@superone/shared/bot-home'
import { saveBotSessionRole } from '../db/db-bot-home'
import {
  prepareBotHomeAttachmentsForTurn,
  resolveBotHomeAttachment,
  sanitizeAttachmentMetadataForDecision,
} from './bot-home-attachments'
import { BotHomeService, type BotHomeHostContext } from './bot-home-service'
import { createDesktopBotMethods } from '../node-host/desktop-bot-methods'

const desktopPrincipal: BotHomePrincipal = {
  principalId: 'desktop:owner',
  kind: 'desktop_window',
  connectionId: 'window:1',
  windowId: '1',
}

describe('Bot Home input fidelity (M2 opaque refs, idempotent retry, quotes, non-image docs)', () => {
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

  function makeTempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), 'superone-bot-m2-'))
    temps.push(dir)
    return dir
  }

  it('enforces opaque server-owned attachment refs through RPC, rejects raw paths/forged/revoked/wrong-env refs, and delivers exact bytes across restart and handoff', async () => {
    const dir = makeTempDir()
    const botHome = join(dir, 'bot-1')
    const botHome2 = join(dir, 'bot-2')
    const srcDoc = join(dir, 'notes.txt')
    writeFileSync(srcDoc, 'OAuth PKCE trade-off notes', 'utf8')
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4])

    const dbPath = join(dir, 'home.db')
    const db = new Database(dbPath)
    dbs.push(db)
    const bot1: BotHomeHostContext = { botId: 'bot-1', projectPath: botHome, environmentId: 'local' }
    const bot2: BotHomeHostContext = { botId: 'bot-2', projectPath: botHome2, environmentId: 'local' }
    const dispatched = vi.fn()
    const service = new BotHomeService({
      db: () => db,
      resolveBot: (id) => (id === 'bot-1' ? bot1 : id === 'bot-2' ? bot2 : null),
    })
    const rpc = createDesktopBotMethods(
      () => ({ isEnabled: () => true, list: () => [], openHome: vi.fn() } as never),
      {
        home: () => service,
        onHomeSendDispatched: dispatched,
      },
    )
    const phoneCtx = {
      client: {
        clientSessionId: 'phone:dev-1',
        scopes: ['session:operate' as const],
        devicePublicKeyFingerprint: 'fp-1',
        devicePublicKeyPem: '',
      },
    }

    const remoteSourcePathDenied = await rpc.dispatch(
      'bot.home.stageAttachment',
      { botId: 'bot-1', name: 'notes.txt', sourcePath: srcDoc },
      phoneCtx,
    )
    expect(remoteSourcePathDenied?.error?.code).toBe('permission_denied')

    const rawPathSendDenied = await rpc.dispatch(
      'bot.home.send',
      { botId: 'bot-1', clientMessageId: 'raw-1', text: 'look', attachments: [{ path: srcDoc, name: 'notes.txt' }] },
      phoneCtx,
    )
    expect(rawPathSendDenied?.error?.code).toBe('permission_denied')

    const forgedRefDenied = await rpc.dispatch(
      'bot.home.send',
      { botId: 'bot-1', clientMessageId: 'forged-1', text: 'look', attachments: [{ refId: 'attref_fake' }] },
      phoneCtx,
    )
    expect(forgedRefDenied?.error?.code).toBe('foreign_reference')

    const stageRes = await rpc.dispatch(
      'bot.home.stageAttachment',
      {
        botId: 'bot-1',
        stagingKey: 'msg-retry-1:att:0',
        name: 'clipboard.png',
        mimeType: 'image/png',
        base64: pngBytes.toString('base64'),
      },
      phoneCtx,
    )
    expect(stageRes?.error).toBeUndefined()
    const stagedImage = stageRes?.result as { refId: string; path?: string; size: number }
    expect(stagedImage.refId).toBeTruthy()
    expect(stagedImage.path).toBeUndefined()

    const restagedImage = await rpc.dispatch(
      'bot.home.stageAttachment',
      {
        botId: 'bot-1',
        stagingKey: 'msg-retry-1:att:0',
        name: 'clipboard.png',
        mimeType: 'image/png',
        base64: pngBytes.toString('base64'),
      },
      phoneCtx,
    )
    expect((restagedImage?.result as { refId: string }).refId).toBe(stagedImage.refId)

    const stagedDoc = service.stageAttachment({
      botId: 'bot-1',
      stagingKey: 'msg-retry-1:att:1',
      name: 'notes.txt',
      mimeType: 'text/plain',
      sourcePath: srcDoc,
    }, desktopPrincipal)
    expect(stagedDoc.path).toBeUndefined()

    const firstSend = await rpc.dispatch(
      'bot.home.send',
      {
        botId: 'bot-1',
        clientMessageId: 'msg-retry-1',
        text: '',
        attachments: [{ refId: stagedImage.refId }, { refId: stagedDoc.refId }],
      },
      phoneCtx,
    )
    expect(firstSend?.error).toBeUndefined()
    expect(dispatched).toHaveBeenCalledTimes(1)

    const droppedAckRetry = await rpc.dispatch(
      'bot.home.send',
      {
        botId: 'bot-1',
        clientMessageId: 'msg-retry-1',
        text: '',
        attachments: [{ refId: stagedImage.refId }, { refId: stagedDoc.refId }],
      },
      phoneCtx,
    )
    expect(droppedAckRetry?.error).toBeUndefined()
    expect((droppedAckRetry?.result as { deduplicated: boolean }).deduplicated).toBe(true)
    expect(dispatched).toHaveBeenCalledTimes(1)

    const changedPayloadRetry = await rpc.dispatch(
      'bot.home.send',
      {
        botId: 'bot-1',
        clientMessageId: 'msg-retry-1',
        text: 'changed text',
        attachments: [{ refId: stagedImage.refId }],
      },
      phoneCtx,
    )
    expect(changedPayloadRetry?.error?.code).toBe('conflict')

    const crossBotSend = await rpc.dispatch(
      'bot.home.send',
      { botId: 'bot-2', clientMessageId: 'steal-1', text: 'steal', attachments: [{ refId: stagedImage.refId }] },
      phoneCtx,
    )
    expect(crossBotSend?.error?.code).toBe('foreign_reference')

    const sentPayload = firstSend?.result as { request: { requestId: string; attachments?: Array<Record<string, unknown>> } }
    const userEntry = service.getUserEntryForRequest(sentPayload.request.requestId)!
    const read = { botId: 'bot-1', messageId: userEntry.entryId, attachmentId: userEntry.attachments![0]!.id! }
    expect((await rpc.dispatch('bot.home.attachment', read, phoneCtx))?.error?.code).toBe('forbidden')
    const reader = { client: { ...phoneCtx.client, scopes: ['session:read' as const] } }
    const original = await rpc.dispatch('bot.home.attachment', read, reader)
    expect(original?.result).toMatchObject({ attachment: { base64: pngBytes.toString('base64') } })
    expect((await rpc.dispatch('bot.home.attachment', { ...read, botId: 'bot-2' }, reader))?.error?.code).toBe('not_found')
    expect((await rpc.dispatch('bot.home.attachment', { ...read, attachmentId: 'other' }, reader))?.error?.code).toBe('not_found')
    const decisionMeta = sanitizeAttachmentMetadataForDecision(sentPayload.request.attachments as never)
    expect(decisionMeta).toHaveLength(2)
    expect(JSON.stringify(decisionMeta)).not.toContain(botHome)
    expect(JSON.stringify(decisionMeta)).not.toContain(pngBytes.toString('base64'))

    service.assignRequestSession(sentPayload.request.requestId, { environmentId: 'local', sessionId: 'sess-b' })
    service.transferRequestOwnership({
      botId: 'bot-1',
      requestId: sentPayload.request.requestId,
      fromSessionId: 'sess-b',
      toSessionRef: { environmentId: 'local', sessionId: 'sess-a' },
      reason: 'A owns OAuth thread',
    })

    db.close()
    const reopened = new Database(dbPath)
    dbs.push(reopened)
    const service2 = new BotHomeService({ db: () => reopened, resolveBot: (id) => (id === 'bot-1' ? bot1 : null) })
    const reloadedReq = service2.getRequest(sentPayload.request.requestId)!
    expect(reloadedReq.assignedSessionRef?.sessionId).toBe('sess-a')

    const prepared = prepareBotHomeAttachmentsForTurn({
      db: reopened,
      botId: 'bot-1',
      botHomePath: botHome,
      targetEnvironmentId: 'local',
      text: reloadedReq.text,
      attachments: reloadedReq.attachments,
    })
    expect(prepared.unavailableAttachments).toHaveLength(0)
    expect(prepared.images).toHaveLength(1)
    expect(Buffer.from(prepared.images![0]!.base64, 'base64').equals(pngBytes)).toBe(true)
    expect(prepared.content).toContain('OAuth PKCE trade-off notes')

    const wrongEnv = resolveBotHomeAttachment({
      db: reopened,
      botId: 'bot-1',
      botHomePath: botHome,
      targetEnvironmentId: 'node-remote-1',
      attachment: reloadedReq.attachments![0]!,
    })
    expect(wrongEnv.ok).toBe(false)

    expect(service2.readAttachment(read, desktopPrincipal).base64).toBe(pngBytes.toString('base64'))
    // A same-size substitution must fail even if the entry and grant still match.
    const imagePath = prepared.deliveredAttachments.find((item) => item.kind === 'image')!.path
    writeFileSync(imagePath, Buffer.alloc(pngBytes.length))
    expect(() => service2.readAttachment(read, desktopPrincipal)).toThrow(/unavailable/)
    writeFileSync(imagePath, pngBytes)
    expect(service2.revokeAttachment('bot-1', stagedImage.refId)).toBe(true)
    expect(() => service2.readAttachment(read, desktopPrincipal)).toThrow(/revoked/)
    expect(service2.readHome({ botId: 'bot-1' }, desktopPrincipal, true).entries[0]?.attachments?.[0]?.status).toBe('unavailable')
    const afterRevoke = prepareBotHomeAttachmentsForTurn({
      db: reopened,
      botId: 'bot-1',
      botHomePath: botHome,
      targetEnvironmentId: 'local',
      text: 'check',
      attachments: [reloadedReq.attachments![0]!],
    })
    expect(afterRevoke.unavailableAttachments).toHaveLength(1)
    expect(afterRevoke.images).toBeUndefined()
  })

  it('disambiguates identical quote text from two sessions and resolves quotes outside the recent window', () => {
    const dir = makeTempDir()
    const db = new Database(join(dir, 'quote.db'))
    dbs.push(db)
    const bot: BotHomeHostContext = { botId: 'bot-q', projectPath: join(dir, 'bot-q'), environmentId: 'local' }
    const service = new BotHomeService({ db: () => db, resolveBot: (id) => (id === 'bot-q' ? bot : null) })

    saveBotSessionRole(db, { sessionId: 'sess-a', botId: 'bot-q', role: 'home', createdAt: new Date().toISOString() })
    saveBotSessionRole(db, { sessionId: 'sess-b', botId: 'bot-q', role: 'home', createdAt: new Date().toISOString() })

    const postA = service.commitPost({
      botId: 'bot-q',
      text: 'Option 1: Keep cookies\nOption 2: Switch to tokens',
      sourceRef: { environmentId: 'local', sessionId: 'sess-a', messageId: 'ma1', role: 'home' },
    })
    const postB = service.commitPost({
      botId: 'bot-q',
      text: 'Option 1: Keep cookies\nOption 2: Switch to tokens',
      sourceRef: { environmentId: 'local', sessionId: 'sess-b', messageId: 'mb1', role: 'home' },
    })

    for (let i = 0; i < 60; i++) {
      service.commitPost({ botId: 'bot-q', text: `filler message ${i}` })
    }

    const qA = service.resolveQuote('bot-q', postA.entry.entryId, 'Option 2: Switch to tokens')
    const qB = service.resolveQuote('bot-q', postB.entry.entryId, 'Option 2: Switch to tokens')
    expect(qA?.sessionId).toBe('sess-a')
    expect(qB?.sessionId).toBe('sess-b')
    expect(qA?.replyToEntryId).toBe(postA.entry.entryId)
    expect(qB?.replyToEntryId).toBe(postB.entry.entryId)
  })
})
