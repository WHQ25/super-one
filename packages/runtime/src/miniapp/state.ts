import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import Database from 'better-sqlite3'
import type { Database as DatabaseType } from 'better-sqlite3'
import { gitRun, resolveMainWorktreeDir, worktreeGit } from '../git/index'

export type MiniAppStateScope = 'workspace' | 'global'
export type MiniAppStateOp = 'get' | 'update' | 'keys'

export interface MiniAppStoragePaths {
  workspaceStoragePath: string
  globalStoragePath: string
}

export class MiniAppStateStore {
  private readonly superoneHome: string
  private readonly connections = new Map<string, { appId: string; db: DatabaseType }>()
  private readonly projectRootCache = new Map<string, string>()

  constructor(superoneHome: string) {
    this.superoneHome = superoneHome
  }

  private userAppDir(appId: string): string {
    return join(this.superoneHome, 'apps', appId)
  }

  private projectAppsDir(projectRoot: string): string {
    return join(projectRoot, '.superone', 'apps')
  }

  async resolveProjectRoot(projectDir: string): Promise<string> {
    const cached = this.projectRootCache.get(projectDir)
    if (cached) return cached
    let root = projectDir
    try {
      const git = worktreeGit((cwd, args, opts) => gitRun(cwd, args, opts))
      root = await resolveMainWorktreeDir(git, projectDir)
    } catch {
      root = projectDir
    }
    this.projectRootCache.set(projectDir, root)
    return root
  }

  private storagePathsForRoot(projectRoot: string, appId: string): MiniAppStoragePaths {
    return {
      workspaceStoragePath: join(this.projectAppsDir(projectRoot), appId, 'data'),
      globalStoragePath: join(this.userAppDir(appId), 'data'),
    }
  }

  async resolveStoragePaths(projectDir: string | null, appId: string): Promise<MiniAppStoragePaths> {
    if (!projectDir) {
      return {
        workspaceStoragePath: join(this.userAppDir(appId), 'data'),
        globalStoragePath: join(this.userAppDir(appId), 'data'),
      }
    }
    const root = await this.resolveProjectRoot(projectDir)
    return this.storagePathsForRoot(root, appId)
  }

  peekStoragePaths(projectDir: string | null, appId: string): MiniAppStoragePaths | null {
    if (!projectDir) {
      return {
        workspaceStoragePath: join(this.userAppDir(appId), 'data'),
        globalStoragePath: join(this.userAppDir(appId), 'data'),
      }
    }
    const root = this.projectRootCache.get(projectDir)
    return root ? this.storagePathsForRoot(root, appId) : null
  }

  private dbPathFor(paths: MiniAppStoragePaths, scope: MiniAppStateScope): string {
    const dir = scope === 'workspace' ? paths.workspaceStoragePath : paths.globalStoragePath
    return join(dir, '.state.db')
  }

  private getDb(appId: string, paths: MiniAppStoragePaths, scope: MiniAppStateScope): DatabaseType {
    const dbPath = this.dbPathFor(paths, scope)
    const cached = this.connections.get(dbPath)
    if (cached?.db.open) return cached.db
    mkdirSync(dirname(dbPath), { recursive: true })
    const db = new Database(dbPath)
    db.pragma('journal_mode = WAL')
    db.pragma('synchronous = NORMAL')
    db.exec(
      'CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)',
    )
    this.connections.set(dbPath, { appId, db })
    return db
  }

  handleRequest(
    appId: string,
    paths: MiniAppStoragePaths,
    scope: MiniAppStateScope,
    op: MiniAppStateOp,
    key?: string,
    value?: unknown,
  ): unknown {
    if (scope !== 'workspace' && scope !== 'global') {
      throw new Error(`Unknown state scope: ${String(scope)}`)
    }
    const db = this.getDb(appId, paths, scope)
    if (op === 'keys') {
      const rows = db.prepare('SELECT key FROM state ORDER BY key').all() as Array<{ key: string }>
      return rows.map((row) => row.key)
    }
    if (typeof key !== 'string' || key.length === 0) {
      throw new Error(`state.${op}: key required`)
    }
    if (op === 'get') {
      const row = db.prepare('SELECT value FROM state WHERE key = ?').get(key) as { value: string } | undefined
      return row ? JSON.parse(row.value) : undefined
    }
    if (op === 'update') {
      if (value === undefined) {
        db.prepare('DELETE FROM state WHERE key = ?').run(key)
        return undefined
      }
      const serialized = JSON.stringify(value)
      if (serialized === undefined) {
        throw new Error('state.update: value must be JSON-serializable')
      }
      db.prepare(
        'INSERT INTO state (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at',
      ).run(key, serialized, Date.now())
      return undefined
    }
    throw new Error(`Unknown state operation: ${String(op)}`)
  }

  closeApp(appId: string): void {
    for (const [path, conn] of this.connections) {
      if (conn.appId !== appId) continue
      try { conn.db.close() } catch { /* database already closed */ }
      this.connections.delete(path)
    }
  }

  closePaths(paths: MiniAppStoragePaths): void {
    for (const scope of ['workspace', 'global'] as const) {
      const dir = scope === 'workspace' ? paths.workspaceStoragePath : paths.globalStoragePath
      if (!dir) continue
      const path = this.dbPathFor(paths, scope)
      const conn = this.connections.get(path)
      if (!conn) continue
      try { conn.db.close() } catch { /* database already closed */ }
      this.connections.delete(path)
    }
  }

  closeAll(): void {
    for (const conn of this.connections.values()) {
      try { conn.db.close() } catch { /* database already closed */ }
    }
    this.connections.clear()
    this.projectRootCache.clear()
  }
}
