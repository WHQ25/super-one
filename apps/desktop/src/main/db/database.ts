import { app, dialog, type App } from 'electron'
import { join } from 'path'
import Database from 'better-sqlite3'
import type { HarnessId, HarnessResourcesMap } from '@superone/shared/agent-types'
import log from '../logger'
import { runDatabaseMigrations } from './database-migrations'
import { scheduleSearchIndexBackfill } from './db-search-index'
import { openAndPrepareDatabase, type DowngradeChoice } from './db-open'

export { runDatabaseMigrations }

let db: Database.Database | null = null

export function getDb(): Database.Database {
  if (db) return db

  db = openAndPrepareDatabase<Database.Database>(
    {
      dbPath: join(app.getPath('userData'), 'superone.db'),
      appVersion: app.getVersion(),
    },
    {
      openDatabase: openSqlite,
      migrate: (handle, appVersion) => runDatabaseMigrations(handle, { appVersion }),
      onIncompatibleDowngrade: askAboutDowngrade,
      onFatal: reportFatalDatabaseError,
      now: () => new Date(),
    },
  )

  scheduleSearchIndexBackfill(db)
  return db
}

export function getDbPath(): string {
  return join(app.getPath('userData'), 'superone.db')
}

function openSqlite(dbPath: string): Database.Database {
  const handle = new Database(dbPath)
  // Performance pragmas
  handle.pragma('journal_mode = WAL')
  handle.pragma('foreign_keys = ON')
  return handle
}

function askAboutDowngrade(context: {
  dbVersion: number
  requiredVersion: number
  backupPath: string | null
}): DowngradeChoice {
  if (!context.backupPath) return 'quit'
  if (!app.isReady()) {
    // No window system yet to host a modal. Restoring is the recoverable
    // choice: the newer database is moved aside, not deleted, so nothing is
    // lost that a later reinstall of the newer build cannot pick back up.
    log.warn('[db] forward-incompatible database found before app ready; restoring the newest snapshot')
    return 'restore'
  }

  const choice = dialog.showMessageBoxSync({
    type: 'warning',
    buttons: ['Restore last backup', 'Quit'],
    defaultId: 0,
    cancelId: 1,
    title: 'Database from a newer version',
    message: 'This database was written by a newer version of SuperOne.',
    detail:
      `It needs schema ${context.requiredVersion} or later, but this version supports ${context.dbVersion > 0 ? 'an older one' : 'none'}.\n\n` +
      `Restoring puts back:\n${context.backupPath}\n\n` +
      'The newer database is kept alongside it, so you can return to the newer version at any time.',
  })
  return choice === 0 ? 'restore' : 'quit'
}

function reportFatalDatabaseError(summary: string, detail: string): void {
  // showErrorBox is the one dialog that works before `app.isReady()`.
  dialog.showErrorBox(summary, detail)
  app.quit()
}


export function getCachedHarnessResources<H extends HarnessId>(
  harnessId: H,
): HarnessResourcesMap[H] | null {
  const row = getDb()
    .prepare('SELECT resources_json FROM harness_resource_cache WHERE harness_id = ?')
    .get(harnessId) as { resources_json: string } | undefined
  if (!row) return null
  try {
    return JSON.parse(row.resources_json) as HarnessResourcesMap[H]
  } catch {
    return null
  }
}

export interface HarnessResourceCacheMeta {
  ageMs: number
  /** Runtime identity the row was probed against; null for unkeyed writes. */
  cacheKey: string | null
}

export function getHarnessResourceCacheMeta(harnessId: HarnessId): HarnessResourceCacheMeta | null {
  const row = getDb()
    .prepare('SELECT updated_at, cache_key FROM harness_resource_cache WHERE harness_id = ?')
    .get(harnessId) as { updated_at: string; cache_key: string | null } | undefined
  if (!row) return null
  return { ageMs: Date.now() - new Date(row.updated_at).getTime(), cacheKey: row.cache_key }
}

/** Store a fresh probe result: restarts the TTL and records the runtime it came from. */
export function setCachedHarnessResources<H extends HarnessId>(
  harnessId: H,
  resources: HarnessResourcesMap[H],
  cacheKey: string | null = null,
): void {
  getDb().prepare(`
    INSERT INTO harness_resource_cache (harness_id, resources_json, updated_at, cache_key)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(harness_id) DO UPDATE SET
      resources_json = excluded.resources_json,
      updated_at = excluded.updated_at,
      cache_key = excluded.cache_key
  `).run(harnessId, JSON.stringify(resources), new Date().toISOString(), cacheKey)
}

/**
 * Rewrite the payload of an existing row without touching its age or key —
 * for merging locally discovered resources into a cached probe result.
 */
export function updateCachedHarnessResources<H extends HarnessId>(
  harnessId: H,
  resources: HarnessResourcesMap[H],
): void {
  getDb()
    .prepare('UPDATE harness_resource_cache SET resources_json = ? WHERE harness_id = ?')
    .run(JSON.stringify(resources), harnessId)
}

export { maskSecret as maskApiKey } from '@superone/shared/secret-mask'

export function closeDb(): void {
  if (db) {
    db.close()
    db = null
  }
}

export interface PairedDeviceRow {
  id: string
  name: string
  paired_at: string
  last_seen_at: string | null
  /** Channel key id issued at pairing; null for pairings that must be redone. */
  channel_key_id: string | null
  /** 1 while this desktop keeps the phone out without unpairing it. */
  disabled: number
  /** Expo push token the phone registered; removing the device drops it. */
  push_token?: string | null
  push_route?: string | null
}

/** Record a pairing. A new key id replaces the old one, which stops resolving. */
export function upsertPairedDevice(id: string, name: string, channelKeyId?: string): void {
  const now = new Date().toISOString()
  getDb().prepare(`
    INSERT INTO paired_devices (id, name, paired_at, last_seen_at, channel_key_id)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      last_seen_at = excluded.last_seen_at,
      paired_at = CASE WHEN excluded.channel_key_id IS NULL THEN paired_at ELSE excluded.paired_at END,
      channel_key_id = COALESCE(excluded.channel_key_id, channel_key_id)
  `).run(id, name, now, now, channelKeyId ?? null)
}

/**
 * Refresh last_seen on reconnect. Keep the stored name so a desktop pairing
 * override is not replaced by whatever the phone reports next. Only pairing
 * creates a row; a connection never brings back a removed device.
 * Returns the name the UI should show.
 */
export function recordPairedDeviceSeen(id: string, incomingName: string): string {
  const now = new Date().toISOString()
  const existing = getDb().prepare('UPDATE paired_devices SET last_seen_at = ? WHERE id = ? RETURNING name').get(now, id) as
    | { name: string }
    | undefined
  return existing?.name ?? incomingName
}

export function listPairedDevices(): PairedDeviceRow[] {
  return getDb().prepare('SELECT * FROM paired_devices ORDER BY paired_at DESC').all() as PairedDeviceRow[]
}

export function setPairedDeviceEnabled(id: string, enabled: boolean): void {
  getDb().prepare('UPDATE paired_devices SET disabled = ? WHERE id = ?').run(enabled ? 0 : 1, id)
}

export function deletePairedDevice(id: string): void {
  getDb().prepare('DELETE FROM paired_devices WHERE id = ?').run(id)
}

/** The phone's push registration; a null token stops pushes to it. */
export function setPairedDevicePushToken(id: string, token: string | null, route: string | null): boolean {
  return getDb().prepare('UPDATE paired_devices SET push_token = ?, push_route = ? WHERE id = ?').run(token, token ? route : null, id).changes > 0
}

/** Expo no longer knows this token (the app was removed or its permission revoked). */
export function forgetPushToken(token: string): void {
  getDb().prepare('UPDATE paired_devices SET push_token = NULL, push_route = NULL WHERE push_token = ?').run(token)
}

/** Phones that registered for pushes and that this desktop has not shut out. */
export function listPushTargets(): Array<{ deviceId: string; deviceName: string; token: string; route: string | null }> {
  const rows = getDb().prepare(`
    SELECT id, name, push_token, push_route FROM paired_devices
    WHERE push_token IS NOT NULL AND channel_key_id IS NOT NULL AND disabled = 0
    ORDER BY paired_at DESC
  `).all() as Array<{ id: string; name: string; push_token: string; push_route: string | null }>
  return rows.map((row) => ({ deviceId: row.id, deviceName: row.name, token: row.push_token, route: row.push_route }))
}

/** A phone paired with a channel key, looked up by that key or by its device id. */
export function findPairedPhone(by: { keyId: string } | { id: string }): { deviceId: string; deviceName: string; keyId: string; enabled: boolean } | null {
  const row = ('keyId' in by
    ? getDb().prepare('SELECT id, name, channel_key_id, disabled FROM paired_devices WHERE channel_key_id = ?').get(by.keyId)
    : getDb().prepare('SELECT id, name, channel_key_id, disabled FROM paired_devices WHERE id = ? AND channel_key_id IS NOT NULL').get(by.id)
  ) as { id: string; name: string; channel_key_id: string; disabled: number } | undefined
  return row ? { deviceId: row.id, deviceName: row.name, keyId: row.channel_key_id, enabled: row.disabled === 0 } : null
}

