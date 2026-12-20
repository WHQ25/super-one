import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { getDbMock } = vi.hoisted(() => ({ getDbMock: vi.fn() }))
vi.mock('./database', () => ({ getDb: getDbMock }))

import {
  bindWebhookSession,
  createWebhook,
  deleteWebhook,
  deleteWebhookSessionBindingsForSession,
  deleteWebhookSessionBindingsForSessions,
  getWebhook,
  getWebhookSessionBinding,
  isWebhookSessionActive,
  listWebhookSessionBindings,
  unbindWebhookSession,
  updateWebhook,
  listWebhooks,
  ensureWebhookStorageSchema,
  listWebhookDeliveries,
  listWebhookDeliveriesPage,
  recordWebhookDelivery,
} from './db-webhooks'

describe('db-webhooks delivery persistence', () => {
  let db: Database.Database

  beforeEach(() => {
    db = new Database(':memory:')
    getDbMock.mockReturnValue(db)
  })

  afterEach(() => db.close())

  it('creates the endpoint, delivery, and session binding tables and can initialize twice', () => {
    ensureWebhookStorageSchema(db)
    ensureWebhookStorageSchema(db)
    expect(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").pluck().all())
      .toEqual(['webhook_deliveries', 'webhook_session_bindings', 'webhooks'])
    expect(listWebhooks()).toEqual([])
  })

  describe('script deployment', () => {
    let directory: string
    beforeEach(() => {
      ensureWebhookStorageSchema(db)
      directory = mkdtempSync(join(tmpdir(), 'webhook-deploy-'))
      writeFileSync(join(directory, 'handler.mjs'), 'export default () => 1')
    })
    afterEach(() => rmSync(directory, { recursive: true, force: true }))

    it('deploys file edits only on explicit relink, preserving custom verification', () => {
      const { id } = createWebhook({ directory })
      const custom = 'export default () => false'
      writeFileSync(join(directory, 'verifier.mjs'), custom)
      writeFileSync(join(directory, 'handler.mjs'), 'export default () => 2')
      const changed = updateWebhook(id, { verifier: { preset: 'custom' } })
      expect(changed?.verifierScript).toBe(custom)
      expect(readFileSync(join(directory, 'verifier.mjs'), 'utf8')).toBe(custom)
      expect(changed?.script).toBe('export default () => 1')
      expect(changed?.draftScript).toBe('export default () => 2')
      updateWebhook(id, { directory })
      expect(getWebhook(id)?.script).toBe('export default () => 2')
    })

    it('regenerates preset code when a parameter changes and protects custom edits', () => {
      const verifier = { preset: 'header-token' as const, headerName: 'x-test', secretName: 'OLD' }
      const created = createWebhook({ directory, verifier })
      expect(created.verifierScript).toContain('x-test')
      const updated = updateWebhook(created.id, { verifier: { ...verifier, secretName: 'NEW' } })
      expect(updated?.verifierScript).toContain('NEW')
      expect(updated?.verifierScript).not.toContain('OLD')
      const file = join(directory, 'verifier.mjs')
      expect(readFileSync(file, 'utf8')).toBe(updated?.verifierScript)
      writeFileSync(file, 'export default () => false')
      expect(() => updateWebhook(created.id, { verifier })).toThrow(/custom/i)
      expect(readFileSync(file, 'utf8')).toBe('export default () => false')
    })

    it('rejects missing custom verifiers and empty handler saves', () => {
      expect(() => createWebhook({ directory, verifier: { preset: 'custom' } })).toThrow(/verifier/i)
      const { id } = createWebhook({ directory })
      expect(() => updateWebhook(id, { script: '' })).toThrow(/handler/i)
      expect(getWebhook(id)?.script).toBe('export default () => 1')
    })
  })

  it('persists and reads back full request input and handler output', () => {
    ensureWebhookStorageSchema(db)

    recordWebhookDelivery({
      deliveryId: 'dlv_full',
      webhookId: 'wh_1',
      hookId: 'hk_1',
      method: 'POST',
      status: 'triggered',
      httpStatus: 202,
      summary: 'PR #7 opened',
      request: {
        method: 'POST',
        path: '/hooks/github',
        query: { env: 'prod' },
        headers: { 'content-type': 'application/json', 'x-github-event': 'pull_request' },
        body: JSON.stringify({ action: 'opened', number: 7 }),
      },
      response: {
        status: 202,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ok: true, triggered: 1 }),
      },
      triggeredTargets: [{ automationId: 'auto_1', targetKey: 'pr', status: 'started' }],
      logs: ['verified hmac'],
      durationMs: 25,
      receivedAt: '2026-12-19T01:00:00.000Z',
    })

    const [row] = listWebhookDeliveries('wh_1', 10)
    expect(row).toEqual({
      deliveryId: 'dlv_full',
      webhookId: 'wh_1',
      hookId: 'hk_1',
      method: 'POST',
      status: 'triggered',
      httpStatus: 202,
      summary: 'PR #7 opened',
      request: {
        method: 'POST',
        path: '/hooks/github',
        query: { env: 'prod' },
        headers: { 'content-type': 'application/json', 'x-github-event': 'pull_request' },
        body: JSON.stringify({ action: 'opened', number: 7 }),
      },
      response: {
        status: 202,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ok: true, triggered: 1 }),
      },
      triggeredTargets: [{ automationId: 'auto_1', targetKey: 'pr', status: 'started' }],
      logs: ['verified hmac'],
      durationMs: 25,
      receivedAt: '2026-12-19T01:00:00.000Z',
    })
  })

  it('paginates deliveries cleanly with composite cursor tie-breaking', () => {
    ensureWebhookStorageSchema(db)
    const entries = [
      { id: 'd_1', at: '2026-12-19T01:00:01.000Z' },
      { id: 'd_2', at: '2026-12-19T01:00:02.000Z' },
      { id: 'd_3', at: '2026-12-19T01:00:02.000Z' },
      { id: 'd_4', at: '2026-12-19T01:00:03.000Z' },
    ]
    for (const entry of entries) {
      recordWebhookDelivery({
        deliveryId: entry.id,
        webhookId: 'wh_page',
        hookId: 'hk_1',
        method: 'POST',
        status: 'ok',
        httpStatus: 200,
        durationMs: 5,
        receivedAt: entry.at,
      })
    }

    const page1 = listWebhookDeliveriesPage('wh_page', { limit: 2 })
    expect(page1.items.map((item) => item.deliveryId)).toEqual(['d_4', 'd_3'])
    expect(page1.hasMore).toBe(true)
    expect(page1.nextCursor).toBe('2026-12-19T01:00:02.000Z|d_3')

    const page2 = listWebhookDeliveriesPage('wh_page', { limit: 2, cursor: page1.nextCursor ?? undefined })
    expect(page2.items.map((item) => item.deliveryId)).toEqual(['d_2', 'd_1'])
    expect(page2.hasMore).toBe(false)
    expect(page2.nextCursor).toBeNull()
  })

  describe('session bindings', () => {
    let directory: string

    beforeEach(() => {
      ensureWebhookStorageSchema(db)
      db.exec('CREATE TABLE sessions (id TEXT PRIMARY KEY NOT NULL, is_settled INTEGER NOT NULL DEFAULT 0)')
      directory = mkdtempSync(join(tmpdir(), 'webhook-bindings-'))
      writeFileSync(join(directory, 'handler.mjs'), 'export default () => 1')
    })

    afterEach(() => rmSync(directory, { recursive: true, force: true }))

    it('enforces unique active binding keys per webhook and replaces settled or deleted sessions', () => {
      db.prepare('INSERT INTO sessions (id, is_settled) VALUES (?, ?)').run('s_1', 0)
      db.prepare('INSERT INTO sessions (id, is_settled) VALUES (?, ?)').run('s_2', 0)

      expect(isWebhookSessionActive('s_1')).toBe(true)
      expect(bindWebhookSession('wh_1', 'org/repo#42', 's_1')).toMatchObject({ ok: true, binding: { key: 'org/repo#42', sessionId: 's_1' } })
      expect(bindWebhookSession('wh_1', 'org/repo#42', 's_1')).toMatchObject({ ok: true, binding: { key: 'org/repo#42', sessionId: 's_1' } })
      expect(bindWebhookSession('wh_1', 'org/repo#42', 's_2')).toEqual({ ok: false, reason: 'already_bound', existingSessionId: 's_1' })
      expect(bindWebhookSession('wh_2', 'org/repo#42', 's_2')).toMatchObject({ ok: true, binding: { key: 'org/repo#42', sessionId: 's_2' } })

      db.prepare('UPDATE sessions SET is_settled = 1 WHERE id = ?').run('s_1')
      expect(isWebhookSessionActive('s_1')).toBe(false)
      expect(bindWebhookSession('wh_1', 'org/repo#42', 's_2')).toMatchObject({ ok: true, binding: { key: 'org/repo#42', sessionId: 's_2' } })
      expect(getWebhookSessionBinding('wh_1', 'org/repo#42')?.sessionId).toBe('s_2')
    })

    it('matches binding prefixes literally without wildcard expansion', () => {
      db.prepare('INSERT INTO sessions (id, is_settled) VALUES (?, ?), (?, ?), (?, ?)').run('s_1', 0, 's_2', 0, 's_3', 0)
      bindWebhookSession('wh_1', 'org/repo#42:triage', 's_1')
      bindWebhookSession('wh_1', 'org/repo#42:security', 's_2')
      bindWebhookSession('wh_1', 'org/repo#420:triage', 's_3')
      bindWebhookSession('wh_1', '100%_literal:a', 's_1')
      bindWebhookSession('wh_1', '100X_literal:b', 's_2')

      expect(listWebhookSessionBindings('wh_1', 'org/repo#42:').map((b) => b.key).sort())
        .toEqual(['org/repo#42:security', 'org/repo#42:triage'])
      expect(listWebhookSessionBindings('wh_1', '100%_').map((b) => b.key))
        .toEqual(['100%_literal:a'])
    })

    it('cleans up bindings on unbind, session cleanup, and webhook deletion', () => {
      const wh = createWebhook({ name: 'Issue Hook', directory })
      db.prepare('INSERT INTO sessions (id, is_settled) VALUES (?, ?), (?, ?), (?, ?)').run('s_1', 0, 's_2', 0, 's_3', 0)
      bindWebhookSession(wh.id, 'k1', 's_1')
      bindWebhookSession(wh.id, 'k2', 's_2')
      bindWebhookSession(wh.id, 'k3', 's_3')

      expect(unbindWebhookSession(wh.id, 'k1')).toBe(true)
      expect(unbindWebhookSession(wh.id, 'k1')).toBe(false)
      expect(deleteWebhookSessionBindingsForSession('s_2')).toBe(1)
      expect(deleteWebhookSessionBindingsForSessions(['s_3'])).toBe(1)
      expect(listWebhookSessionBindings(wh.id)).toEqual([])

      bindWebhookSession(wh.id, 'k4', 's_1')
      expect(deleteWebhook(wh.id)).toBe(true)
      expect(listWebhookSessionBindings(wh.id)).toEqual([])
    })
  })
})
