import { generateKeyPairSync } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SESSION_DURABLE_EVENT, type EnvironmentEventEnvelope } from '@superone/shared/environment'
import { NodeWebhookService } from './node-service'
import { WebhookSecretStore } from './secret-store'
import { createWebhookStore } from './store'
import type { WebhookSendToSessionInput, WebhookTriggerInput } from './types'

describe('NodeWebhookService', () => {
  let db: Database.Database
  let dir: string

  beforeEach(() => {
    db = new Database(':memory:')
    dir = mkdtempSync(join(tmpdir(), 'node-webhook-service-'))
  })

  afterEach(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })

  it('executes relay webhook frames standalone, binds sessions, routes replies, cleans up on settle/remove, and syncs relay routes', async () => {
    const active = new Set<string>()
    const secrets = new WebhookSecretStore(() => join(dir, 'secrets.json'), {
      isAvailable: () => true,
      encrypt: (v) => `enc:v1:${Buffer.from(v, 'utf8').toString('base64')}`,
      decrypt: (v) => Buffer.from(v.slice('enc:v1:'.length), 'base64').toString('utf8'),
    })
    const store = createWebhookStore(db, {
      resolveProjectPath: () => dir,
      webhooksDir: join(dir, 'webhooks'),
      isSessionActive: (id) => active.has(id),
      onDeleteSecret: (id, name) => secrets.delete(id, name),
      onDeleteAllSecrets: (id) => secrets.deleteAllForWebhook(id),
    })

    const sendToSession = vi.fn(async (input: WebhookSendToSessionInput) => ({
      status: 'started' as const,
      sessionId: input.sessionId,
    }))
    const triggerAutomation = vi.fn(async (input: WebhookTriggerInput) => {
      const sid = `s_${input.sessionKey}`
      active.add(sid)
      return { status: 'started' as const, sessionId: sid }
    })

    const syncedHookIds: string[][] = []
    const { publicKey, privateKey } = generateKeyPairSync('ed25519')
    const fetchFn = vi.fn(async () => new Response(JSON.stringify({ ok: true, tokens: {} }), { status: 200 })) as unknown as typeof fetch

    const service = new NodeWebhookService({
      store,
      secrets,
      automations: {
        get: (id) =>
          id === 'auto_1'
            ? {
                id: 'auto_1',
                projectId: 'p_1',
                projectPath: dir,
                name: 'Triage',
                prompt: 'Check issue',
                agentConfig: { type: 'claude' },
                schedule: { type: 'manual', summary: 'manual' },
                enabled: true,
                createdAt: '',
                updatedAt: '',
              }
            : undefined,
      },
      triggerAutomation,
      sessionSender: { send: sendToSession, dispose: () => {} },
      isSessionActive: (id) => active.has(id),
      fetchFn,
      log: { info: () => {}, warn: () => {} },
    })

    const script = `
      export default async function handle(req, ctx) {
        const b = req.json
        if (b.kind === 'open') return await ctx.trigger('triage', { sessionKey: b.key, payload: b })
        if (b.kind === 'reply') return await ctx.sendToSession(b.key, { prompt: 'Reply:', payload: b })
      }
    `
    const wh = store.scaffoldHostWebhook('Standalone GH', true, script)
    store.update(wh.id, { targets: [{ key: 'triage', automationId: 'auto_1' }] })

    const fetchWithToken = vi.fn(async () =>
      new Response(JSON.stringify({ ok: true, tokens: { [wh.hookId]: 'whk_tok_1' } }), { status: 200 }),
    ) as unknown as typeof fetch
    const syncService = new NodeWebhookService({
      store,
      secrets,
      automations: { get: () => undefined },
      triggerAutomation,
      sessionSender: { send: sendToSession, dispose: () => {} },
      isSessionActive: (id) => active.has(id),
      fetchFn: fetchWithToken,
      getRelayContext: () => ({
        relayUrl: 'wss://relay.example.com',
        connected: true,
        auth: {
          kind: 'meshIdentity',
          publicKeyPem: publicKey.export({ format: 'pem', type: 'spki' }).toString(),
          privateKeyPem: privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(),
        },
      }),
      sendWebhookSync: (ids) => {
        syncedHookIds.push([...ids])
        return true
      },
      log: { info: () => {}, warn: () => {} },
    })

    const syncRes = await syncService.syncRelayRoutes()
    expect(syncRes).toEqual({ ok: true, count: 1 })
    expect(syncedHookIds).toEqual([[wh.hookId]])
    expect(syncService.getWebhookUrl(wh.hookId)).toBe('https://relay.example.com/hooks/whk_tok_1')

    const openResp = await service.handleRelayWebhookFrame({
      type: 'webhook_request',
      deliveryId: 'd_open',
      hookId: wh.hookId,
      method: 'POST',
      rawBodyBase64: Buffer.from(JSON.stringify({ kind: 'open', key: 'org/repo#9' })).toString('base64'),
    })
    expect(openResp.status).toBe(202)
    expect(JSON.parse(openResp.body!)).toMatchObject({ status: 'started', sessionKey: 'org/repo#9', sessionId: 's_org/repo#9' })

    const replyResp = await service.handleRelayWebhookFrame({
      type: 'webhook_request',
      deliveryId: 'd_reply',
      hookId: wh.hookId,
      method: 'POST',
      rawBodyBase64: Buffer.from(JSON.stringify({ kind: 'reply', key: 'org/repo#9' })).toString('base64'),
    })
    expect(replyResp.status).toBe(202)
    expect(sendToSession).toHaveBeenCalledTimes(1)

    expect(store.listSessionBindings(wh.id)).toHaveLength(1)
    service.observeSessionEvent({
      aggregateType: 'session',
      aggregateId: 's_org/repo#9',
      eventType: SESSION_DURABLE_EVENT.uiFlags,
      payload: { isSettled: true },
    } as EnvironmentEventEnvelope)
    expect(store.listSessionBindings(wh.id)).toEqual([])

    active.add('s_rm')
    store.bindSession(wh.id, 'rm_key', 's_rm')
    service.observeSessionEvent({
      aggregateType: 'session',
      aggregateId: 's_rm',
      eventType: SESSION_DURABLE_EVENT.removed,
      payload: {},
    } as EnvironmentEventEnvelope)
    expect(store.listSessionBindings(wh.id)).toEqual([])

    const dryRun = await service.testWebhook({
      webhookId: wh.id,
      body: JSON.stringify({ kind: 'open', key: 'org/repo#10' }),
    })
    expect(dryRun.ok).toBe(true)
    expect(dryRun.triggeredTargets).toHaveLength(1)

    syncService.dispose()
    service.dispose()
  })
})
