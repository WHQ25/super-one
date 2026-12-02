import { afterEach, describe, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import { runDatabaseMigrations, SAVED_AGENT_PROFILES_REMOVED_META_KEY } from './database-migrations'

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp', getVersion: () => '0.0.0-test', isReady: () => true, quit: vi.fn() },
  dialog: { showErrorBox: vi.fn(), showMessageBoxSync: vi.fn(() => 1) },
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: (value: string) => Buffer.from(value),
    decryptString: (value: Buffer) => value.toString(),
  },
}))
vi.mock('../logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('@electron-toolkit/utils', () => ({ is: { dev: false } }))

const profile = (name: string) => ({ version: 1, identity: { name, description: 'Reviews diffs.' }, instructions: 'Never edit files.' })

/** A migrated database as a build that still had saved Agent Profiles left it. */
function openWithProfiles(): Database.Database {
  const db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  runDatabaseMigrations(db)
  db.prepare('DELETE FROM app_meta WHERE key = ?').run(SAVED_AGENT_PROFILES_REMOVED_META_KEY)
  const row = db.prepare(`
    INSERT INTO session_providers (id, harness_id, name, is_base, config_json, created_at, updated_at)
    VALUES (?, ?, ?, 0, ?, '2026-01-01', '2026-01-01')
  `)
  row.run('claude-reviewer', 'claude', 'Reviewer', JSON.stringify({ profile: profile('Reviewer') }))
  row.run('acp-grok-worker', 'acp-grok', 'Worker', JSON.stringify({ agentId: 'grok-build', profile: profile('Worker') }))
  row.run('codex-team', 'codex', 'Team', JSON.stringify({ model: 'gpt-5.6' }))
  db.prepare("INSERT INTO projects (id, path, name, added_at) VALUES ('p', '/p', 'p', '2026-01-01')").run()
  const session = db.prepare(`
    INSERT INTO sessions (id, project_id, title, created_at, provider_id)
    VALUES (?, 'p', ?, '2026-01-01', ?)
  `)
  session.run('s-reviewer', 'Review', 'claude-reviewer')
  session.run('s-worker', 'Work', 'acp-grok-worker')
  session.run('s-team', 'Team', 'codex-team')
  session.run('s-base', 'Base', 'claude-base')
  db.prepare("INSERT INTO agent_profile_approvals (profile_id, fingerprint, approved_at) VALUES ('claude-reviewer', 'f', 1)").run()
  return db
}

const providerIds = (db: Database.Database) =>
  (db.prepare('SELECT id FROM session_providers WHERE is_base = 0 ORDER BY id').all() as Array<{ id: string }>).map((row) => row.id)
const sessionProviders = (db: Database.Database) =>
  Object.fromEntries((db.prepare('SELECT id, provider_id FROM sessions ORDER BY id').all() as Array<{ id: string; provider_id: string }>)
    .map((row) => [row.id, row.provider_id]))

describe('removeSavedAgentProfilesOnce', () => {
  const open: Database.Database[] = []
  afterEach(() => {
    for (const db of open) db.close()
    open.length = 0
  })

  it('deletes saved profile rows and moves their sessions to the harness base row, keeping other custom rows', () => {
    const db = openWithProfiles()
    open.push(db)
    runDatabaseMigrations(db)
    expect(providerIds(db)).toEqual(['codex-team'])
    expect(sessionProviders(db)).toEqual({
      's-base': 'claude-base',
      's-reviewer': 'claude-base',
      's-team': 'codex-team',
      's-worker': 'acp-grok',
    })
    expect(db.prepare('SELECT COUNT(*) AS count FROM agent_profile_approvals').get()).toEqual({ count: 0 })
    expect(db.prepare('SELECT value FROM app_meta WHERE key = ?').get(SAVED_AGENT_PROFILES_REMOVED_META_KEY)).toEqual({ value: '2' })
  })

  it('runs once: a profile row written after the marker is left alone', () => {
    const db = openWithProfiles()
    open.push(db)
    runDatabaseMigrations(db)
    db.prepare(`
      INSERT INTO session_providers (id, harness_id, name, is_base, config_json, created_at, updated_at)
      VALUES ('claude-later', 'claude', 'Later', 0, ?, '2026-01-02', '2026-01-02')
    `).run(JSON.stringify({ profile: profile('Later') }))
    runDatabaseMigrations(db)
    expect(providerIds(db)).toEqual(['claude-later', 'codex-team'])
  })
})
