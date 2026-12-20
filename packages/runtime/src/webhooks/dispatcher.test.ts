import { describe, expect, it, vi } from 'vitest'
import type { Webhook } from '@superone/shared/agent-types'
import { WebhookDispatcher } from './dispatcher'
import type { WebhookSessionBindingInfo, WebhookSessionBindingStore } from './types'

function createMemoryBindingStore(activeIds: Set<string>): WebhookSessionBindingStore {
  const rows = new Map<string, WebhookSessionBindingInfo>()
  const k = (webhookId: string, key: string) => `${webhookId}\0${key}`
  return {
    get: (webhookId, key) => rows.get(k(webhookId, key)),
    list: (webhookId, prefix) => {
      const out: WebhookSessionBindingInfo[] = []
      for (const [id, value] of rows) {
        if (!id.startsWith(`${webhookId}\0`)) continue
        if (!prefix || value.key.startsWith(prefix)) out.push(value)
      }
      return out
    },
    bind: (webhookId, key, sessionId, environmentId) => {
      const existing = rows.get(k(webhookId, key))
      if (existing && (existing.sessionId !== sessionId || existing.environmentId !== environmentId) && activeIds.has(existing.sessionId)) {
        return { ok: false, reason: 'already_bound', existingSessionId: existing.sessionId }
      }
      const binding = {
        key,
        sessionId,
        ...(environmentId ? { environmentId } : {}),
        createdAt: '2026-12-20T00:00:00.000Z',
        updatedAt: '2026-12-20T00:00:00.000Z',
      }
      rows.set(k(webhookId, key), binding)
      return { ok: true, binding }
    },
    unbind: (webhookId, key) => rows.delete(k(webhookId, key)),
  }
}

function makeWebhook(script: string): Webhook {
  return {
    id: 'wh_1',
    hookId: 'hk_1',
    name: 'Issue Tracker',
    enabled: true,
    methods: ['POST'],
    script,
    secretNames: [],
    targets: [{ key: 'triage', automationId: 'auto_1' }],
    timeoutMs: 5000,
    cooldownSeconds: 0,
    createdAt: '',
    updatedAt: '',
  }
}

function makeRequest(deliveryId: string, body: unknown) {
  return {
    deliveryId,
    hookId: 'hk_1',
    method: 'POST',
    path: '/',
    query: {},
    headers: { 'content-type': 'application/json' },
    rawBody: JSON.stringify(body),
    receivedAt: '2026-12-20T02:00:00.000Z',
  }
}

describe('WebhookDispatcher session bindings', () => {
  it('auto-binds sessionKey on trigger, routes comments back, supports prefix fan-out and unbind', async () => {
    const activeIds = new Set<string>()
    const store = createMemoryBindingStore(activeIds)
    const triggerAutomation = vi.fn(async (input) => {
      const sessionId = `s_${input.sessionKey}`
      activeIds.add(sessionId)
      return { status: 'started' as const, sessionId }
    })
    const sendToSession = vi.fn(async (input) => ({
      status: 'started' as const,
      sessionId: input.sessionId,
    }))
    const script = `
      export default async function handle(req, ctx) {
        const body = req.json
        if (body.kind === 'open') {
          return await ctx.trigger('triage', { sessionKey: body.key, summary: 'opened', payload: body })
        }
        if (body.kind === 'comment') {
          return await ctx.sendToSession(body.key, { prompt: 'Reply:', payload: body, dedupKey: body.dedupKey })
        }
        if (body.kind === 'fanout') {
          const bindings = await ctx.findBindings(body.prefix)
          const results = []
          for (const b of bindings) {
            results.push(await ctx.sendToSession(b.key, { prompt: 'Fanout:', payload: body }))
          }
          return results
        }
        if (body.kind === 'bind') {
          return await ctx.bindSession(body.key, body.sessionId)
        }
        if (body.kind === 'unbind') {
          return await ctx.unbindSession(body.key)
        }
      }
    `
    const dispatcher = new WebhookDispatcher({
      findByHookId: () => ({
        webhook: makeWebhook(script),
        targets: [{ key: 'triage', automationId: 'auto_1', enabled: true }],
      }),
      resolveSecrets: () => ({}),
      triggerAutomation,
      sendToSession,
      sessionBindings: store,
      isSessionActive: (id) => activeIds.has(id),
    })

    const opened = await dispatcher.handleIncoming(makeRequest('d1', { kind: 'open', key: 'org/repo#42' }))
    expect(JSON.parse(opened.reply.body!)).toMatchObject({ status: 'started', sessionKey: 'org/repo#42', sessionId: 's_org/repo#42' })

    const dupOpen = await dispatcher.handleIncoming(makeRequest('d2', { kind: 'open', key: 'org/repo#42' }))
    expect(JSON.parse(dupOpen.reply.body!)).toMatchObject({ status: 'skipped', reason: 'session_already_bound', sessionId: 's_org/repo#42' })
    expect(triggerAutomation).toHaveBeenCalledTimes(1)

    const comment = await dispatcher.handleIncoming(makeRequest('d3', { kind: 'comment', key: 'org/repo#42', dedupKey: 'c1' }))
    expect(JSON.parse(comment.reply.body!)).toMatchObject({ kind: 'session', status: 'started', sessionKey: 'org/repo#42', sessionId: 's_org/repo#42' })
    expect(sendToSession).toHaveBeenCalledTimes(1)

    const dupComment = await dispatcher.handleIncoming(makeRequest('d4', { kind: 'comment', key: 'org/repo#42', dedupKey: 'c1' }))
    expect(JSON.parse(dupComment.reply.body!)).toMatchObject({ status: 'skipped', reason: 'duplicate_delivery' })
    expect(sendToSession).toHaveBeenCalledTimes(1)

    activeIds.add('s_sec')
    await dispatcher.handleIncoming(makeRequest('d5', { kind: 'bind', key: 'org/repo#42:sec', sessionId: 's_sec' }))
    await dispatcher.handleIncoming(makeRequest('d6', { kind: 'bind', key: 'org/repo#42:fix', sessionId: 's_org/repo#42' }))
    const fanout = await dispatcher.handleIncoming(makeRequest('d7', { kind: 'fanout', prefix: 'org/repo#42:' }))
    expect(JSON.parse(fanout.reply.body!)).toHaveLength(2)

    const unbind = await dispatcher.handleIncoming(makeRequest('d8', { kind: 'unbind', key: 'org/repo#42' }))
    expect(JSON.parse(unbind.reply.body!)).toEqual({ ok: true, removed: true })

    const reopened = await dispatcher.handleIncoming(makeRequest('d9', { kind: 'open', key: 'org/repo#42' }))
    expect(JSON.parse(reopened.reply.body!)).toMatchObject({ status: 'started', sessionKey: 'org/repo#42' })
    expect(triggerAutomation).toHaveBeenCalledTimes(2)
  })

  it('clears stale binding automatically when the bound session is no longer active', async () => {
    const activeIds = new Set<string>(['s_old'])
    const store = createMemoryBindingStore(activeIds)
    store.bind('wh_1', 'org/repo#7', 's_old')
    activeIds.delete('s_old')

    const sendToSession = vi.fn(async () => ({ status: 'started' as const }))
    const dispatcher = new WebhookDispatcher({
      findByHookId: () => ({
        webhook: makeWebhook(`export default async (req, ctx) => await ctx.sendToSession('org/repo#7', { prompt: 'hi' })`),
        targets: [],
      }),
      resolveSecrets: () => ({}),
      triggerAutomation: vi.fn(async () => ({ status: 'started' as const })),
      sendToSession,
      sessionBindings: store,
      isSessionActive: (id) => activeIds.has(id),
    })

    const res = await dispatcher.handleIncoming(makeRequest('d1', {}))
    expect(JSON.parse(res.reply.body!)).toMatchObject({ status: 'error', reason: 'not_found', sessionKey: 'org/repo#7' })
    expect(sendToSession).not.toHaveBeenCalled()
    expect(store.get('wh_1', 'org/repo#7')).toBeUndefined()
  })

  it('routes remote targets and auto-bound session replies across mesh devices and cleans up settled remote bindings', async () => {
    const activeIds = new Set<string>()
    const store = createMemoryBindingStore(activeIds)
    const remoteTrigger = vi.fn(async (envId, input) => {
      const sid = `s_${envId}_${input.sessionKey}`
      activeIds.add(sid)
      return { status: 'started' as const, sessionId: sid }
    })
    const remoteSend = vi.fn(async (_envId, input) => ({
      status: 'started' as const,
      sessionId: input.sessionId,
    }))
    const remoteActive = vi.fn(async (_envId, sid) => activeIds.has(sid))
    const script = `
      export default async function handle(req, ctx) {
        const b = req.json
        if (b.kind === 'open') return await ctx.trigger('gpu-triage', { sessionKey: b.key, payload: b })
        if (b.kind === 'reply') return await ctx.sendToSession(b.key, { prompt: 'Reply:', payload: b })
      }
    `
    const dispatcher = new WebhookDispatcher({
      findByHookId: () => ({
        webhook: {
          ...makeWebhook(script),
          targets: [{ key: 'gpu-triage', automationId: 'auto_gpu', environmentId: 'env_gpu' }],
        },
        targets: [{ key: 'gpu-triage', automationId: 'auto_gpu', environmentId: 'env_gpu', enabled: true }],
      }),
      resolveSecrets: () => ({}),
      triggerAutomation: vi.fn(async () => ({ status: 'error' as const, reason: 'should_not_run_local' })),
      sendToSession: vi.fn(async () => ({ status: 'error' as const, reason: 'should_not_run_local' })),
      sessionBindings: store,
      selfEnvironmentId: () => 'env_hub',
      remoteDispatch: {
        triggerAutomation: remoteTrigger,
        sendToSession: remoteSend,
        isSessionActive: remoteActive,
      },
    })

    const opened = await dispatcher.handleIncoming(makeRequest('r1', { kind: 'open', key: 'org/repo#99' }))
    expect(JSON.parse(opened.reply.body!)).toMatchObject({
      status: 'started',
      environmentId: 'env_gpu',
      sessionKey: 'org/repo#99',
      sessionId: 's_env_gpu_org/repo#99',
    })
    expect(store.get('wh_1', 'org/repo#99')).toMatchObject({
      sessionId: 's_env_gpu_org/repo#99',
      environmentId: 'env_gpu',
    })

    const replied = await dispatcher.handleIncoming(makeRequest('r2', { kind: 'reply', key: 'org/repo#99' }))
    expect(JSON.parse(replied.reply.body!)).toMatchObject({
      kind: 'session',
      status: 'started',
      environmentId: 'env_gpu',
      sessionKey: 'org/repo#99',
    })
    expect(remoteSend).toHaveBeenCalledTimes(1)

    activeIds.delete('s_env_gpu_org/repo#99')
    const gone = await dispatcher.handleIncoming(makeRequest('r3', { kind: 'reply', key: 'org/repo#99' }))
    expect(JSON.parse(gone.reply.body!)).toMatchObject({
      status: 'error',
      reason: 'not_found',
      environmentId: 'env_gpu',
      sessionKey: 'org/repo#99',
    })
    expect(store.get('wh_1', 'org/repo#99')).toBeUndefined()
  })
})
