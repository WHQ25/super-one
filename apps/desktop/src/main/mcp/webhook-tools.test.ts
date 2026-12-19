import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PermissionRequest, Webhook } from '@superone/shared/agent-types'

const { store, secrets } = vi.hoisted(() => ({
  store: new Map<string, Webhook>(),
  secrets: new Map<string, Record<string, string>>(),
}))

vi.mock('../recent-folders', () => ({
  getProjectId: () => null,
}))

vi.mock('../db/db-webhooks', async () => {
  const { readWebhookDirectory } = await import('@superone/runtime/webhooks')
  return {
    listWebhooks: () => [...store.values()],
    getWebhook: (id: string) => store.get(id),
    createWebhook: (data: {
      directory?: string
      hookId?: string
      enabled?: boolean
      projectId?: string
      relativePath?: string
      name?: string
      description?: string
      methods?: Webhook['methods']
      verifier?: Webhook['verifier']
      secretNames?: string[]
      targets?: Webhook['targets']
      timeoutMs?: number
      cooldownSeconds?: number
    }) => {
      if (!data.directory) throw new Error('Webhook directory is required.')
      const read = readWebhookDirectory(data.directory)
      if (!read.ok) throw new Error(read.error)
      const id = `wh_${store.size + 1}`
      const folder = data.directory.split(/[\\/]/).filter(Boolean).pop() || 'webhook'
      const wh: Webhook = {
        id,
        hookId: data.hookId ?? `whk_test_${store.size + 1}`,
        name: data.name?.trim() || folder,
        ...(data.description?.trim() ? { description: data.description.trim() } : {}),
        enabled: data.enabled !== false,
        methods: data.methods ?? ['POST'],
        verifier: data.verifier ?? { preset: 'none' },
        script: read.script,
        secretNames: data.secretNames ?? [],
        targets: data.targets ?? [],
        timeoutMs: data.timeoutMs ?? 10000,
        cooldownSeconds: data.cooldownSeconds ?? 0,
        source: {
          ...(data.projectId ? { projectId: data.projectId } : {}),
          path: data.projectId && data.relativePath ? data.relativePath : data.directory,
          directory: data.directory,
          handlerFile: read.handlerFile,
          status: 'ok',
        },
        createdAt: '2026-12-13T00:00:00.000Z',
        updatedAt: '2026-12-13T00:00:00.000Z',
      }
      store.set(id, wh)
      return wh
    },
    updateWebhook: (id: string, data: {
      enabled?: boolean
      rotateHookId?: boolean
      name?: string
      description?: string
      methods?: Webhook['methods']
      verifier?: Webhook['verifier']
      secretNames?: string[]
      targets?: Webhook['targets']
      timeoutMs?: number
      cooldownSeconds?: number
    }) => {
      const prev = store.get(id)
      if (!prev) return undefined
      const next: Webhook = {
        ...prev,
        ...(data.enabled !== undefined ? { enabled: data.enabled } : {}),
        ...(data.rotateHookId ? { hookId: 'whk_rotated' } : {}),
        ...(data.name !== undefined ? { name: data.name } : {}),
        ...(data.description !== undefined ? { description: data.description || undefined } : {}),
        ...(data.methods ? { methods: data.methods } : {}),
        ...(data.verifier ? { verifier: data.verifier } : {}),
        ...(data.secretNames ? { secretNames: data.secretNames } : {}),
        ...(data.targets ? { targets: data.targets } : {}),
        ...(data.timeoutMs !== undefined ? { timeoutMs: data.timeoutMs } : {}),
        ...(data.cooldownSeconds !== undefined ? { cooldownSeconds: data.cooldownSeconds } : {}),
        updatedAt: '2026-12-13T00:01:00.000Z',
      }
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
    listWebhookDeliveries: () => [{
      deliveryId: 'delivery-1', httpStatus: 200, status: 'ok',
      request: { headers: { authorization: 'private' }, body: 'private' },
      response: { body: 'private' }, logs: ['private'],
    }],
  }
})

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
    resolveWebhookUrl: async (hookId: string) => ({
      webhookUrl: `https://relay.example.com/hooks/${hookId}`,
      webhookUrlStatus: 'ready',
    }),
    isRelayConnected: () => true,
  }),
  notifyWebhooksChanged: vi.fn(),
  syncWebhookRoutes: vi.fn(async () => {}),
}))

import { _resetWebhookConfirmsForTests, resolveWebhookConfirm } from './webhook-confirm'
import {
  webhookApplyHandler,
  webhookDeleteHandler,
  webhookListHandler,
} from './webhook-tools'

let projectDir = ''

function writeHandler(relativePath: string, handler = 'export default async function handle() { return { status: 200 } }\n') {
  const directory = join(projectDir, relativePath)
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, 'handler.mjs'), handler)
  return directory
}

function makeSessionDeps(autoAction: 'accept' | 'decline' = 'accept', confirmSecrets?: Record<string, string>) {
  const requests: PermissionRequest[] = []
  const session = {
    projectPath: projectDir,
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
    projectDir = mkdtempSync(join(tmpdir(), 'webhook-tools-'))
    _resetWebhookConfirmsForTests()
  })

  afterEach(() => {
    rmSync(projectDir, { recursive: true, force: true })
  })

  it('links a project directory after confirmation, stores secrets, lists the files, and unlinks', async () => {
    writeHandler('webhooks/github')
    const { requests, deps } = makeSessionDeps('accept', { GITHUB_SECRET: 'my-secret' })
    const createRes = await webhookApplyHandler({
      action: 'create',
      path: 'webhooks/github',
      name: 'GitHub Router',
      description: 'Routes events',
      methods: ['POST'],
      secretNames: ['GITHUB_SECRET'],
      targets: [{ key: 'pr', automationId: 'auto-1', concurrency: 'skip' }],
    }, deps)
    expect(createRes.isError).toBeUndefined()
    expect(requests).toHaveLength(1)
    expect(requests[0]?.requestKind).toBe('webhook_confirm')
    expect(requests[0]?.riskLevel).toBe('high')
    expect(requests[0]?.webhookConfirm?.items[0]?.sourcePath).toBe('webhooks/github')
    expect(requests[0]?.webhookConfirm?.items[0]?.script).toBeUndefined()
    const created = JSON.parse(createRes.content[0]!.text) as {
      status: string
      webhook: { id: string; secretStatus: Record<string, string>; source?: { status: string; directory: string }; script?: string }
    }
    expect(created.status).toBe('ok')
    expect(created.webhook.secretStatus.GITHUB_SECRET).toBe('configured')
    expect(created.webhook.source?.status).toBe('ok')
    expect(created.webhook.source?.directory.endsWith('/webhooks/github') || created.webhook.source?.directory.endsWith('\\webhooks\\github')).toBe(true)
    expect(created.webhook.script).toBeUndefined()

    const listRes = await webhookListHandler({ id: created.webhook.id })
    const detail = JSON.parse(listRes.content[0]!.text) as {
      webhook: { name: string; script?: string; targets: Array<{ automationName?: string }>; source?: { path: string } }
    }
    expect(detail.webhook.name).toBe('GitHub Router')
    expect(detail.webhook.targets[0]?.automationName).toBe('PR Review')
    expect(detail.webhook.script).toBeUndefined()
    expect(listRes.content[0]!.text).toContain('delivery-1')
    expect(listRes.content[0]!.text).not.toContain('private')

    const delRes = await webhookDeleteHandler({ ids: [created.webhook.id] }, deps)
    const deleted = JSON.parse(delRes.content[0]!.text) as { status: string; deleted: Array<{ id: string }> }
    expect(deleted.status).toBe('ok')
    expect(deleted.deleted).toHaveLength(1)
    expect(store.size).toBe(0)
  })

  it('requires a confirmation channel before linking a webhook', async () => {
    writeHandler('webhooks/github')
    const { deps } = makeSessionDeps()
    deps.sessionHost.getSession = () => ({ projectPath: projectDir }) as never
    const res = await webhookApplyHandler({ action: 'create', path: 'webhooks/github' }, deps)
    expect(res.isError).toBe(true)
    expect(res.content[0]!.text).toContain('confirmation is unavailable')
    expect(store.size).toBe(0)
  })

  it('refuses creation when the user declines the confirmation card', async () => {
    writeHandler('webhooks/github')
    const { deps } = makeSessionDeps('decline')
    const res = await webhookApplyHandler({ action: 'create', path: 'webhooks/github' }, deps)
    expect(res.isError).toBe(true)
    expect(store.size).toBe(0)
  })

  it('returns the existing id when the directory is already linked', async () => {
    writeHandler('webhooks/github')
    const { deps } = makeSessionDeps()
    const first = await webhookApplyHandler({ action: 'create', path: 'webhooks/github' }, deps)
    const created = JSON.parse(first.content[0]!.text) as { webhook: { id: string } }
    const second = await webhookApplyHandler({ action: 'create', path: 'webhooks/github' }, deps)
    expect(second.isError).toBe(true)
    const body = JSON.parse(second.content[0]!.text) as { id?: string; message: string }
    expect(body.id).toBe(created.webhook.id)
    expect(body.message).toContain(created.webhook.id)
    expect(store.size).toBe(1)
  })

  it('rejects a path that escapes the project and a directory without source files', async () => {
    const { deps } = makeSessionDeps()
    const escaped = await webhookApplyHandler({ action: 'create', path: '../outside' }, deps)
    expect(escaped.isError).toBe(true)
    expect(store.size).toBe(0)

    const missing = await webhookApplyHandler({ action: 'create', path: 'webhooks/empty' }, deps)
    expect(missing.isError).toBe(true)
    expect(JSON.parse(missing.content[0]!.text).message).toMatch(/handler/i)
  })

  it('stores host config on update and keeps that confirmation at medium risk', async () => {
    writeHandler('webhooks/github')
    const { requests, deps } = makeSessionDeps()
    const created = JSON.parse((await webhookApplyHandler({
      action: 'create',
      path: 'webhooks/github',
      name: 'GitHub Router',
      secretNames: ['GITHUB_SECRET'],
    }, deps)).content[0]!.text) as { webhook: { id: string } }
    requests.length = 0
    const updated = await webhookApplyHandler({
      action: 'update',
      id: created.webhook.id,
      methods: ['POST', 'GET'],
      timeoutMs: 5000,
    }, deps)
    expect(updated.isError).toBeUndefined()
    expect(requests[0]?.riskLevel).toBe('medium')
    expect(store.get(created.webhook.id)?.methods).toEqual(['POST', 'GET'])
    expect(store.get(created.webhook.id)?.timeoutMs).toBe(5000)
    expect(store.get(created.webhook.id)?.secretNames).toEqual(['GITHUB_SECRET'])
  })

  it('pauses an existing webhook with an update confirmation', async () => {
    writeHandler('webhooks/github')
    const { deps } = makeSessionDeps()
    const created = JSON.parse((await webhookApplyHandler({ action: 'create', path: 'webhooks/github' }, deps)).content[0]!.text) as { webhook: { id: string } }
    const updated = await webhookApplyHandler({ action: 'update', id: created.webhook.id, enabled: false }, deps)
    expect(updated.isError).toBeUndefined()
    expect(store.get(created.webhook.id)?.enabled).toBe(false)
  })

  it('configures verifier preset on create and update and returns it from webhook_list', async () => {
    writeHandler('webhooks/github')
    const { requests, deps } = makeSessionDeps()
    const createRes = JSON.parse((await webhookApplyHandler({
      action: 'create',
      path: 'webhooks/github',
      verifier: { preset: 'github', secretName: 'GITHUB_SECRET' },
      secretNames: ['GITHUB_SECRET'],
    }, deps)).content[0]!.text) as { webhook: { id: string; verifier: { preset: string; secretName?: string } } }

    expect(createRes.webhook.verifier).toEqual({ preset: 'github', secretName: 'GITHUB_SECRET' })
    const listed = JSON.parse((await webhookListHandler({})).content[0]!.text) as { webhooks: Array<{ verifier: { preset: string } }> }
    expect(listed.webhooks[0]?.verifier).toEqual({ preset: 'github', secretName: 'GITHUB_SECRET' })

    requests.length = 0
    const updated = JSON.parse((await webhookApplyHandler({
      action: 'update',
      id: createRes.webhook.id,
      verifier: { preset: 'stripe', secretName: 'STRIPE_WEBHOOK_SECRET' },
    }, deps)).content[0]!.text) as { webhook: { verifier: { preset: string; secretName?: string } } }
    expect(updated.webhook.verifier).toEqual({ preset: 'stripe', secretName: 'STRIPE_WEBHOOK_SECRET' })
    expect(requests[0]?.webhookConfirm?.changes).toContainEqual({ field: 'verifier', from: 'github', to: 'stripe' })
  })
})
