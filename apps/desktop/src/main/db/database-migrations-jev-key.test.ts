import { describe, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import { JEV_KEY_MOVED_META_KEY, moveJevApiKeyToProvidersOnce, runDatabaseMigrations } from './database-migrations'
import { encryptSecret } from '../crypto/secret-store'
import { resolveDecisionProvider } from '../decision/provider'

const live = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('./database', () => ({ getDb: () => live.db, maskApiKey: (key: string) => (key ? `***${key.slice(-6)}` : '') }))

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp', getVersion: () => '0.0.0-test', isReady: () => true, quit: vi.fn() },
  dialog: { showErrorBox: vi.fn(), showMessageBoxSync: vi.fn(() => 1) },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => Buffer.from(value),
    decryptString: (value: Buffer) => value.toString(),
  },
}))
vi.mock('../logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('@electron-toolkit/utils', () => ({ is: { dev: false } }))

function openFixture(jevKey?: string): Database.Database {
  const db = new Database(':memory:')
  db.exec(`
    CREATE TABLE app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE credentials (
      id TEXT PRIMARY KEY, platform_id TEXT NOT NULL, plan_id TEXT NOT NULL, name TEXT NOT NULL,
      secret TEXT NOT NULL DEFAULT '', secret_env TEXT NOT NULL DEFAULT '', overrides_json TEXT NOT NULL DEFAULT '{}',
      notes TEXT NOT NULL DEFAULT '', sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE consumer_bindings (
      consumer TEXT PRIMARY KEY, credential_id TEXT NOT NULL, endpoint_id TEXT, config_json TEXT NOT NULL DEFAULT '{}'
    );
  `)
  if (jevKey) db.prepare("INSERT INTO app_meta (key, value) VALUES ('jev.apiKey', ?)").run(jevKey)
  return db
}

const credentials = (db: Database.Database) => db.prepare('SELECT * FROM credentials').all() as Array<Record<string, unknown>>
const binding = (db: Database.Database) => db.prepare("SELECT * FROM consumer_bindings WHERE consumer = 'decision'").get() as Record<string, unknown> | undefined

describe('moveJevApiKeyToProvidersOnce', () => {
  it('turns the stored key into a TypeSafe key bound to the model the loop was pinned to', () => {
    const db = openFixture('enc:v1:ciphertext')
    moveJevApiKeyToProvidersOnce(db)

    const [credential] = credentials(db)
    expect(credential).toMatchObject({ platform_id: 'typesafe', plan_id: 'api', name: 'Jev', secret: 'enc:v1:ciphertext' })
    expect(JSON.parse(credential.overrides_json as string)).toEqual({
      systemone: { models: [{ id: 'jev-1.13.0', name: 'Jev 1.13', tasks: ['decision'] }] },
    })
    expect(binding(db)).toMatchObject({ credential_id: credential.id, endpoint_id: 'systemone' })
    expect(JSON.parse(binding(db)!.config_json as string)).toEqual({ modelId: 'jev-1.13.0' })
    // An older build reinstalled over this database still finds its key.
    expect(db.prepare("SELECT value FROM app_meta WHERE key = 'jev.apiKey'").get()).toEqual({ value: 'enc:v1:ciphertext' })
  })

  it('runs once: a key the user deletes from Providers does not come back', () => {
    const db = openFixture('enc:v1:ciphertext')
    moveJevApiKeyToProvidersOnce(db)
    db.exec('DELETE FROM credentials; DELETE FROM consumer_bindings')
    moveJevApiKeyToProvidersOnce(db)

    expect(credentials(db)).toEqual([])
    expect(binding(db)).toBeUndefined()
  })

  it('keeps an existing decision binding and sorts the new key last', () => {
    const db = openFixture('enc:v1:ciphertext')
    db.exec(`
      INSERT INTO credentials (id, platform_id, plan_id, name, sort_order) VALUES ('other', 'openai', 'api', 'Work', 4);
      INSERT INTO consumer_bindings (consumer, credential_id, endpoint_id) VALUES ('decision', 'other', 'decisions');
    `)
    moveJevApiKeyToProvidersOnce(db)

    expect(binding(db)).toMatchObject({ credential_id: 'other' })
    expect(credentials(db).find((c) => c.platform_id === 'typesafe')).toMatchObject({ sort_order: 5 })
  })

  it('records the marker and adds nothing when no key was stored', () => {
    const db = openFixture()
    moveJevApiKeyToProvidersOnce(db)

    expect(credentials(db)).toEqual([])
    expect(db.prepare('SELECT value FROM app_meta WHERE key = ?').get(JEV_KEY_MOVED_META_KEY)).toEqual({ value: 'none' })
  })

  it('carries a key the previous build stored through the real schema to the loop', () => {
    const db = new Database(':memory:')
    live.db = db
    // The database as the previous build left it: migrated, with a Jev key and no marker.
    runDatabaseMigrations(db)
    db.prepare('DELETE FROM app_meta WHERE key = ?').run(JEV_KEY_MOVED_META_KEY)
    db.prepare("INSERT INTO app_meta (key, value) VALUES ('jev.apiKey', ?)").run(encryptSecret('ts-live-key'))

    runDatabaseMigrations(db)

    expect(resolveDecisionProvider()).toMatchObject({
      protocol: 'typesafe-systemone',
      apiKey: 'ts-live-key',
      baseURL: 'https://api.typesafe.ai/v1',
      modelId: 'jev-1.13.0',
    })
  })
})
