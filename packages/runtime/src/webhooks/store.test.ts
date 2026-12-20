import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WebhookSecretStore } from './secret-store'
import { createWebhookStore } from './store'

describe('createWebhookStore', () => {
  let db: Database.Database
  let dir: string
  let webhooksDir: string

  beforeEach(() => {
    db = new Database(':memory:')
    dir = mkdtempSync(join(tmpdir(), 'runtime-webhook-store-'))
    webhooksDir = join(dir, 'host-webhooks')
  })

  afterEach(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })

  it('supports CRUD, host scaffolding, rapid multi-secret removal, containment, and automation pruning', () => {
    const secrets = new WebhookSecretStore(() => join(dir, 'secrets.json'), {
      isAvailable: () => true,
      encrypt: (v) => `enc:v1:${Buffer.from(v, 'utf8').toString('base64')}`,
      decrypt: (v) => Buffer.from(v.slice('enc:v1:'.length), 'base64').toString('utf8'),
    })
    const onDeleteSecret = vi.fn((id: string, name: string) => {
      secrets.delete(id, name)
    })
    const onDeleteAllSecrets = vi.fn((id: string) => {
      secrets.deleteAllForWebhook(id)
    })
    const store = createWebhookStore(db, {
      resolveProjectPath: () => dir,
      webhooksDir,
      onDeleteSecret,
      onDeleteAllSecrets,
    })

    expect(() =>
      store.create({ directory: join(dir, 'outside'), script: 'export default () => 200' }),
    ).toThrow(/webhooksDir/)

    const created = store.scaffoldHostWebhook('GitHub Issues', true)
    expect(created.name).toBe('GitHub Issues')
    expect(created.enabled).toBe(true)
    expect(store.listEnabledHookIds()).toEqual([created.hookId])

    secrets.set(created.id, 'GITHUB_SECRET', 'a')
    secrets.set(created.id, 'EXTRA_SECRET', 'b')
    secrets.set(created.id, 'THIRD_SECRET', 'c')

    const updated = store.update(created.id, {
      secretNames: ['GITHUB_SECRET', 'EXTRA_SECRET', 'THIRD_SECRET'],
      targets: [
        { key: 'triage', automationId: 'auto_1', concurrency: 'skip' },
        { key: 'remote', automationId: 'auto_1', environmentId: 'env_gpu' },
      ],
    })
    expect(updated?.targets).toHaveLength(2)

    store.update(created.id, { secretNames: ['GITHUB_SECRET'] })
    expect(onDeleteSecret).toHaveBeenCalledWith(created.id, 'EXTRA_SECRET')
    expect(onDeleteSecret).toHaveBeenCalledWith(created.id, 'THIRD_SECRET')
    expect(secrets.listNames(created.id)).toEqual(['GITHUB_SECRET'])

    expect(store.pruneAutomationFromTargets('auto_1')).toBe(true)
    expect(store.get(created.id)?.targets).toEqual([{ key: 'remote', automationId: 'auto_1', environmentId: 'env_gpu' }])

    expect(store.delete(created.id)).toBe(true)
    expect(onDeleteAllSecrets).toHaveBeenCalledWith(created.id)
    expect(store.get(created.id)).toBeUndefined()
  })

  it('handles session bindings uniquely with literal prefix matching and cascade cleanup', () => {
    const active = new Set<string>(['s_1', 's_2'])
    const store = createWebhookStore(db, {
      resolveProjectPath: () => dir,
      webhooksDir,
      isSessionActive: (id) => active.has(id),
    })

    const wh = store.scaffoldHostWebhook('Issue Hook', true, 'export default () => ({ status: 200 })')
    expect(store.bindSession(wh.id, 'org/repo#1', 's_1')).toMatchObject({ ok: true })
    expect(store.bindSession(wh.id, 'org/repo#1', 's_2')).toEqual({
      ok: false,
      reason: 'already_bound',
      existingSessionId: 's_1',
    })

    active.delete('s_1')
    expect(store.bindSession(wh.id, 'org/repo#1', 's_2')).toMatchObject({ ok: true, binding: { sessionId: 's_2' } })
    expect(store.bindSession(wh.id, 'org/repo#1:sec', 's_2')).toMatchObject({ ok: true })
    expect(store.bindSession(wh.id, '100%_a', 's_2')).toMatchObject({ ok: true })

    expect(store.listSessionBindings(wh.id, 'org/repo#1:').map((b) => b.key)).toEqual(['org/repo#1:sec'])
    expect(store.listSessionBindings(wh.id, '100%_').map((b) => b.key)).toEqual(['100%_a'])

    expect(store.deleteSessionBindingsForSession('s_2')).toBe(3)
    expect(store.listSessionBindings(wh.id)).toEqual([])
  })

  it('records and paginates deliveries', () => {
    const store = createWebhookStore(db, { resolveProjectPath: () => dir, webhooksDir })
    const wh = store.scaffoldHostWebhook('Deliveries', true)

    for (const [id, at] of [
      ['d1', '2026-12-20T00:00:01.000Z'],
      ['d2', '2026-12-20T00:00:02.000Z'],
      ['d3', '2026-12-20T00:00:03.000Z'],
    ] as const) {
      store.recordDelivery({
        deliveryId: id,
        webhookId: wh.id,
        hookId: wh.hookId,
        method: 'POST',
        status: 'ok',
        httpStatus: 200,
        durationMs: 4,
        receivedAt: at,
      })
    }

    const p1 = store.listDeliveriesPage(wh.id, { limit: 2 })
    expect(p1.items.map((i) => i.deliveryId)).toEqual(['d3', 'd2'])
    expect(p1.hasMore).toBe(true)

    const p2 = store.listDeliveriesPage(wh.id, { limit: 2, cursor: p1.nextCursor ?? undefined })
    expect(p2.items.map((i) => i.deliveryId)).toEqual(['d1'])
    expect(p2.hasMore).toBe(false)
  })
})
