import Database from 'better-sqlite3'
import { afterEach, describe, expect, it } from 'vitest'
import {
  createSessionProviderStore,
  settingsFromSessionProviderConfig,
} from './session-provider-store'

const dbs: Database.Database[] = []

afterEach(() => {
  while (dbs.length) {
    try {
      dbs.pop()?.close()
    } catch {
      /* ignore */
    }
  }
})

function openStore() {
  const db = new Database(':memory:')
  dbs.push(db)
  return createSessionProviderStore(db)
}

describe('session-provider-store', () => {
  it('seeds base providers on ensure', () => {
    const store = openStore()
    const ids = store.list().map((p) => p.id).sort()
    expect(ids).toEqual(['acp-antigravity', 'acp-grok', 'claude-base', 'codex-base', 'cursor-base', 'dsh-base', 'opencode-base'])
    expect(store.getBase('claude').isBase).toBe(true)
    expect(store.getBase('dsh').isBase).toBe(true)
    expect(store.get('claude-base')?.name).toContain('Claude')
  })

  it('migrates legacy acp-base row to acp-grok on ensure', () => {
    const db = new Database(':memory:')
    dbs.push(db)
    db.exec(`
      CREATE TABLE session_providers (
        id TEXT PRIMARY KEY,
        harness_id TEXT NOT NULL,
        name TEXT NOT NULL,
        is_base INTEGER NOT NULL DEFAULT 0,
        config_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )
    `)
    db.prepare(
      `INSERT INTO session_providers (id, harness_id, name, is_base, config_json, created_at, updated_at) VALUES (?, ?, ?, 1, ?, '1', '1')`,
    ).run('acp-base', 'acp', 'Others (ACP)', JSON.stringify({ agentId: 'grok-build', model: 'grok-4' }))
    const store = createSessionProviderStore(db)
    expect(store.list().map((p) => p.id)).not.toContain('acp-base')
    expect(store.get('acp-grok')?.config).toEqual({ agentId: 'grok-build', model: 'grok-4' })
    expect(store.get('acp-antigravity')?.config).toEqual({ agentId: 'antigravity' })
  })

  it('creates, updates, and deletes custom profiles', () => {
    const store = openStore()
    const created = store.create({
      harnessId: 'claude',
      name: 'Work',
      config: { model: 'claude-sonnet-4-5' },
    })
    expect(created.isBase).toBe(false)
    expect(created.harnessId).toBe('claude')
    expect(store.get(created.id)?.config).toEqual({ model: 'claude-sonnet-4-5' })

    const updated = store.update(created.id, { name: 'Work Renamed' })
    expect(updated.name).toBe('Work Renamed')

    expect(store.delete(created.id)).toBe(true)
    expect(store.get(created.id)).toBeNull()
  })

  it('rejects base update/delete and unknown harness', () => {
    const store = openStore()
    expect(() => store.update('claude-base', { name: 'x' })).toThrow(/base/)
    expect(() => store.delete('claude-base')).toThrow(/base/)
    expect(() => store.create({ harnessId: 'nope', name: 'x' })).toThrow(/Unknown harness/)
  })

  it("reports the host validator's rejection as invalid_argument", () => {
    const db = new Database(':memory:')
    dbs.push(db)
    const store = createSessionProviderStore(db, {
      validateConfig: () => {
        throw new TypeError('initializeTimeoutMs must be positive')
      },
    })
    expect(() => store.create({ harnessId: 'claude', name: 'x', config: {} })).toThrow(
      expect.objectContaining({ code: 'invalid_argument', message: 'initializeTimeoutMs must be positive' }),
    )
  })

  it('listByHarness filters', () => {
    const store = openStore()
    store.create({ harnessId: 'codex', name: 'extra' })
    const codex = store.listByHarness('codex')
    expect(codex.every((p) => p.harnessId === 'codex')).toBe(true)
    expect(codex.some((p) => p.id === 'codex-base')).toBe(true)
    expect(codex.some((p) => p.name === 'extra')).toBe(true)
  })
})

describe('settingsFromSessionProviderConfig', () => {
  it('maps model/effort/permissionMode/sandboxMode', () => {
    expect(
      settingsFromSessionProviderConfig({
        model: 'claude-sonnet-4-5',
        effort: 'high',
        permissionMode: 'plan',
        sandboxMode: 'auto',
      }),
    ).toEqual({
      model: 'claude-sonnet-4-5',
      effort: 'high',
      permissionMode: 'plan',
      sandboxMode: 'auto',
    })
  })

  it('maps codex reasoningEffort → effort', () => {
    expect(settingsFromSessionProviderConfig({ reasoningEffort: 'xhigh', model: 'gpt-5.2' })).toEqual(
      {
        model: 'gpt-5.2',
        effort: 'xhigh',
      },
    )
  })

  it('returns empty for non-objects', () => {
    expect(settingsFromSessionProviderConfig(null)).toEqual({})
    expect(settingsFromSessionProviderConfig('x')).toEqual({})
    expect(settingsFromSessionProviderConfig([])).toEqual({})
  })
})
