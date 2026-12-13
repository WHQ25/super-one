import { createHmac } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import type { Webhook } from '@superone/shared/agent-types'
import { WebhookDispatcher } from './dispatcher'
import { executeWebhookScriptDirect } from './script-eval'
import { WebhookScriptRunner } from './script-runner'
import type { WebhookIncomingRequest, WebhookResolvedTarget } from './types'

function makeRequest(overrides: Partial<WebhookIncomingRequest> = {}): WebhookIncomingRequest {
  return {
    deliveryId: 'dlv_1',
    hookId: 'whk_test123',
    method: 'POST',
    path: '/',
    query: {},
    headers: {},
    rawBody: '',
    receivedAt: '2026-12-13T00:00:00.000Z',
    ...overrides,
  }
}

function makeWebhook(overrides: Partial<Webhook> = {}): Webhook {
  return {
    id: 'wh_1',
    hookId: 'whk_test123',
    name: 'GitHub Router',
    enabled: true,
    methods: ['POST'],
    script: `export default async function handle(req, ctx) { return { status: 200, body: { ok: true } } }`,
    secretNames: ['GITHUB_SECRET'],
    targets: [
      { key: 'pr', automationId: 'auto-pr', concurrency: 'skip' },
      { key: 'issue', automationId: 'auto-issue', concurrency: 'queue-latest' },
    ],
    timeoutMs: 5000,
    cooldownSeconds: 0,
    createdAt: '2026-12-13T00:00:00.000Z',
    updatedAt: '2026-12-13T00:00:00.000Z',
    ...overrides,
  }
}

describe('webhook script execution and routing', () => {
  it('supports programmatic-only async responses without triggering any automation', async () => {
    const script = `
      export default async function handle(req, ctx) {
        console.log('received', req.method, req.json?.event)
        await Promise.resolve()
        return {
          status: 200,
          headers: { 'x-handled-by': 'superone' },
          body: { echoed: req.json?.event, hasSecret: ctx.hasSecret('API_KEY') },
        }
      }
    `
    const result = await executeWebhookScriptDirect(
      script,
      makeRequest({ rawBody: JSON.stringify({ event: 'ping' }) }),
      { API_KEY: 'secret-123' },
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.status).toBe('ok')
    expect(result.reply.status).toBe(200)
    expect(result.reply.headers?.['x-handled-by']).toBe('superone')
    expect(JSON.parse(result.reply.body ?? '{}')).toEqual({ echoed: 'ping', hasSecret: true })
    expect(result.triggeredTargets).toEqual([])
    expect(result.logs).toEqual(['received POST ping'])
  })

  it('supports Node built-in modules and ctx.crypto verification', async () => {
    const secret = 'topsecret'
    const rawBody = JSON.stringify({ action: 'opened', number: 42 })
    const sig = `sha256=${createHmac('sha256', secret).update(rawBody).digest('hex')}`
    const script = `
      import crypto from 'node:crypto'
      export default async function handle(req, ctx) {
        const verified = ctx.crypto.verifyHmac({
          secret: 'GITHUB_SECRET',
          signature: req.headers['x-hub-signature-256'],
          prefix: 'sha256=',
        })
        if (!verified) return { action: 'reject', status: 401, reason: 'bad_sig' }
        const digest = crypto.createHash('sha256').update(req.rawBody).digest('hex').slice(0, 8)
        await ctx.trigger('pr', { summary: 'PR #' + req.json.number, payload: { digest } })
        return { status: 202, body: { ok: true, digest } }
      }
    `
    const targets: WebhookResolvedTarget[] = [
      { key: 'pr', automationId: 'auto-pr', name: 'PR Review', enabled: true },
    ]
    const triggerSpy = vi.fn(async () => ({ automationId: 'auto-pr', targetKey: 'pr', status: 'started' as const }))
    const result = await executeWebhookScriptDirect(
      script,
      makeRequest({ rawBody, headers: { 'x-hub-signature-256': sig } }),
      { GITHUB_SECRET: secret },
      { targets },
      triggerSpy,
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.status).toBe('triggered')
    expect(result.reply.status).toBe(202)
    expect(triggerSpy).toHaveBeenCalledTimes(1)
    expect(triggerSpy).toHaveBeenCalledWith(expect.objectContaining({ target: 'pr', summary: 'PR #42' }))
  })

  it('fans out to multiple automations via ctx.trigger and declarative action=trigger', async () => {
    const triggerAutomation = vi.fn(async () => ({ status: 'started' as const }))
    const recordDelivery = vi.fn()
    const webhook = makeWebhook({
      script: `
        async function handle(req, ctx) {
          if (req.json?.fanout) {
            return { action: 'trigger', summary: 'Broadcast', payload: req.json }
          }
          await ctx.trigger('pr', { summary: 'Direct PR' })
          await ctx.trigger('auto-issue', { summary: 'Direct Issue' })
          return { status: 202, body: { routed: 2 } }
        }
      `,
    })
    const targets: WebhookResolvedTarget[] = [
      { key: 'pr', automationId: 'auto-pr', enabled: true, concurrency: 'skip' },
      { key: 'issue', automationId: 'auto-issue', enabled: true, concurrency: 'queue-latest' },
    ]
    const dispatcher = new WebhookDispatcher({
      findByHookId: () => ({ webhook, targets }),
      resolveSecrets: () => ({}),
      triggerAutomation,
      recordDelivery,
      runner: new WebhookScriptRunner(),
    })

    const res1 = await dispatcher.handleIncoming(makeRequest({ deliveryId: 'd1', rawBody: JSON.stringify({ fanout: true }) }))
    expect(res1.status).toBe('triggered')
    expect(res1.reply.status).toBe(202)
    expect(triggerAutomation).toHaveBeenCalledTimes(2)
    expect(triggerAutomation).toHaveBeenNthCalledWith(1, expect.objectContaining({
      automationId: 'auto-pr',
      webhookId: 'wh_1',
      webhookName: 'GitHub Router',
      targetKey: 'pr',
      concurrency: 'skip',
    }))
    expect(triggerAutomation).toHaveBeenNthCalledWith(2, expect.objectContaining({
      automationId: 'auto-issue',
      targetKey: 'issue',
      concurrency: 'queue-latest',
    }))

    const res2 = await dispatcher.handleIncoming(makeRequest({ deliveryId: 'd2', rawBody: JSON.stringify({ fanout: false }) }))
    expect(res2.status).toBe('triggered')
    expect(triggerAutomation).toHaveBeenCalledTimes(4)
    expect(recordDelivery).toHaveBeenCalledTimes(2)
  })

  it('records simulated triggers in dry-run mode without invoking host triggers', async () => {
    const result = await executeWebhookScriptDirect(
      `export default async function(req, ctx) {
        await ctx.trigger('pr', { summary: 'Dry run PR', payload: { ok: 1 } })
        return { status: 202, body: { dry: true } }
      }`,
      makeRequest(),
      {},
      { dryRun: true, targets: [{ key: 'pr', automationId: 'auto-pr', enabled: true }] },
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.simulatedTriggers).toEqual([
      { automationId: 'auto-pr', targetKey: 'pr', summary: 'Dry run PR', payload: { ok: 1 } },
    ])
  })

  it('enforces method restrictions, deduplication, and cooldown', async () => {
    let clock = 1_000_000
    const triggerAutomation = vi.fn(async () => ({ status: 'started' as const }))
    const webhook = makeWebhook({
      methods: ['POST'],
      cooldownSeconds: 30,
      script: `export default async function(req, ctx) {
        await ctx.trigger('pr', { summary: 'Triggered' })
        return { status: 202, body: { ok: true } }
      }`,
    })
    const dispatcher = new WebhookDispatcher({
      findByHookId: () => ({
        webhook,
        targets: [{ key: 'pr', automationId: 'auto-pr', enabled: true }],
      }),
      resolveSecrets: () => ({}),
      triggerAutomation,
      now: () => clock,
    })

    const badMethod = await dispatcher.handleIncoming(makeRequest({ method: 'GET' }))
    expect(badMethod.reply.status).toBe(405)
    expect(badMethod.status).toBe('rejected')

    const first = await dispatcher.handleIncoming(makeRequest({ deliveryId: 'd1', headers: { 'webhook-id': 'msg-1' } }))
    expect(first.status).toBe('triggered')

    const dup = await dispatcher.handleIncoming(makeRequest({ deliveryId: 'd2', headers: { 'webhook-id': 'msg-1' } }))
    expect(dup.status).toBe('deduplicated')

    const cooled = await dispatcher.handleIncoming(makeRequest({ deliveryId: 'd3', headers: { 'webhook-id': 'msg-2' } }))
    expect(cooled.status).toBe('throttled')
    expect(cooled.reply.status).toBe(429)

    clock += 31_000
    const afterCooldown = await dispatcher.handleIncoming(makeRequest({ deliveryId: 'd4', headers: { 'webhook-id': 'msg-3' } }))
    expect(afterCooldown.status).toBe('triggered')
    expect(triggerAutomation).toHaveBeenCalledTimes(2)
  })
})
