import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PermissionRequest, Webhook } from '@superone/shared/agent-types'

const store = new Map<string, Webhook>()
const secrets = new Map<string, Record<string, string>>()

vi.mock('../db/db-webhooks', () => ({
  listWebhooks: () => [...store.values()],
  getWebhook: (id: string) => store.get(id),
  createWebhook: (data: Partial<Webhook> & { name: string; script: string }) => {
    const id = `wh_${store.size + 1}`
    const wh: Webhook = {
      id,
      hookId: data.hookId ?? `whk_test_${store.size + 1}`,
      name: data.name,
      ...(data.description ? { description: data.description } : {}),
      enabled: data.enabled !== false,
      methods: data.methods ?? ['POST'],
      script: data.script,
      secretNames: data.secretNames ?? [],
      targets: data.targets ?? [],
      timeoutMs: data.timeoutMs ?? 10000,
      cooldownSeconds: data.cooldownSeconds ?? 0,
      createdAt: '2026-12-13T00:00:00.000Z',
      updatedAt: '2026-12-13T00:00:00.000Z',
    }
    store.set(id, wh)
    return wh
  },
  updateWebhook: (id: string, patch: Partial<Webhook>) => {
    const prev = store.get(id)
    if (!prev) return undefined
    const next: Webhook = { ...prev, ...patch, updatedAt: '2026-12-13T00:01:00.000Z' }
    store.set(id, next)
    return next
  },
  deleteWebhook: (id: string) => {
    secrets.delete(id)
    return store.delete(id)
  },
  listWebhookSecretNames: (id: string) => Object.keys(secrets.get(id) ?? {}),
  setWebhookSecret: (id: string, name: string, value: string) => {
    const bucket = secrets.get(id) ?? {}
    bucket[name] = value
    secrets.set(id, bucket)
  },
  deleteWebhookSecret: (id: string, name: string) => {
    const bucket = secrets.get(id)
    if (!bucket || !(name in bucket)) return false
    delete bucket[name]
    return true
  },
  listWebhookDeliveries: () => [],
}))

vi.mock('../db/db-automations', () => ({
  getAutomation: (id: string) => (
    id === 'auto-1'
      ? { id: 'auto-1', name: 'PR Review', projectPath: '/tmp/repo', enabled: true }
      : undefined
  ),
}))

vi.mock('../webhooks/webhook-service', () => ({
  getWebhookService: () => ({
    getWebhookUrl: (hookId: string) => `https://relay.example.com/hooks/${hookId}`,
    ensureWebhookUrl: async (hookId: string) => `https://relay.example.com/hooks/${hookId}`,
    isRelayConnected: () => true,
    testWebhook: async () => ({
      ok: true,
      httpReply: { status: 200, body: '{"ok":true}' },
      triggeredTargets: [{ automationId: 'auto-1', targetKey: 'pr', summary: 'PR #1' }],
      logs: ['ok'],
      durationMs: 3,
    }),
  }),
  notifyWebhooksChanged: vi.fn(),
  syncWebhookRoutes: vi.fn(async () => {}),
}))

import { _resetWebhookConfirmsForTests, resolveWebhookConfirm } from './webhook-confirm'
import {
  webhookApplyHandler,
  webhookDeleteHandler,
  webhookListHandler,
  webhookTestHandler,
} from './webhook-tools'

function makeSessionDeps(autoAction: 'accept' | 'decline' = 'accept', confirmSecrets?: Record<string, string>) {
  const requests: PermissionRequest[] = []
  const session = {
    projectPath: '/tmp/repo',
    emitHostEvent: (event: { type: string; request?: PermissionRequest }) => {
      if (event.type === 'permission_request' && event.request) {
        requests.push(event.request)
        queueMicrotask(() => {
          resolveWebhookConfirm(
            event.request!.requestId,
            autoAction,
            confirmSecrets ? { webhookSecrets: confirmSecrets } : undefined,
          )
        })
      }
    },
  }
  return {
    requests,
    deps: {
      sessionId: 'sess-1',
      sessionHost: { getSession: () => session as never },
    },
  }
}

describe('webhook MCP tools', () => {
  beforeEach(() => {
    store.clear()
    secrets.clear()
    _resetWebhookConfirmsForTests()
  })

  it('creates a global webhook after user confirmation, stores secrets, lists detail, and deletes', async () => {
    const { requests, deps } = makeSessionDeps('accept', { GITHUB_SECRET: 'my-secret' })
    const createRes = await webhookApplyHandler(
      {
        action: 'create',
        name: 'GitHub Router',
        script: 'export default async function handle() { return { status: 200 } }',
        secretNames: ['GITHUB_SECRET'],
        targets: [{ key: 'pr', automationId: 'auto-1', concurrency: 'skip' }],
      },
      deps,
    )
    expect(createRes.isError).toBeUndefined()
    expect(requests).toHaveLength(1)
    expect(requests[0]?.requestKind).toBe('webhook_confirm')
    const created = JSON.parse(createRes.content[0]!.text) as { status: string; webhook: { id: string; secretStatus: Record<string, string> } }
    expect(created.status).toBe('ok')
    expect(created.webhook.secretStatus.GITHUB_SECRET).toBe('configured')

    const listRes = await webhookListHandler({ id: created.webhook.id })
    const detail = JSON.parse(listRes.content[0]!.text) as { webhook: { name: string; targets: Array<{ automationName?: string }> } }
    expect(detail.webhook.name).toBe('GitHub Router')
    expect(detail.webhook.targets[0]?.automationName).toBe('PR Review')

    const delRes = await webhookDeleteHandler({ ids: [created.webhook.id] }, deps)
    const deleted = JSON.parse(delRes.content[0]!.text) as { status: string; deleted: Array<{ id: string }> }
    expect(deleted.status).toBe('ok')
    expect(deleted.deleted).toHaveLength(1)
    expect(store.size).toBe(0)
  })

  it('refuses creation when the user declines the confirmation card', async () => {
    const { deps } = makeSessionDeps('decline')
    const res = await webhookApplyHandler(
      {
        action: 'create',
        name: 'Untrusted Hook',
        script: 'export default async function handle() { return { status: 200 } }',
      },
      deps,
    )
    expect(res.isError).toBe(true)
    expect(store.size).toBe(0)
  })

  it('runs webhook_test dry-run through the webhook service', async () => {
    const res = await webhookTestHandler({
      script: 'export default async function handle() { return { status: 200 } }',
    })
    expect(res.isError).toBeUndefined()
    const parsed = JSON.parse(res.content[0]!.text) as { ok: boolean; httpReply: { status: number }; triggeredTargets: unknown[] }
    expect(parsed.ok).toBe(true)
    expect(parsed.httpReply.status).toBe(200)
    expect(parsed.triggeredTargets).toHaveLength(1)
  })
})
