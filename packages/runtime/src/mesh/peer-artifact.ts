import { createHash } from 'node:crypto'
import { openNodeDatabase } from '../db/database'
import { resolveMeshDbPath } from './db-path'

const PLAIN_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

const VALID_ZONE_PRODUCERS = new Set([
  'browser', 'computer-use', 'ios-simulator', 'android', 'ios-mirror',
  'recording', 'media-gen', 'download', 'agent', 'attachment',
])

export type PeerArtifactOp = 'stat' | 'get' | 'list' | 'put' | 'delete' | 'notify'

export function normalizePeerRelativePath(raw: string): string {
  return raw.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
}

/** A provider's own directory under each producer of a session's zone: the start of its member key. */
export function meshProviderTag(memberKey: string): string {
  return memberKey.slice(0, 16)
}

/**
 * The path a provider gives a session host for a file it wrote at
 * `relativePath` of its own copy of the zone: `<producer>/<tag>/<name>`,
 * the only place the host takes a provider's file (`admitPeerArtifact`).
 * A plain file name is kept. A file in a directory of its own, or with a
 * name the host does not take, gets one made of its path, with a mark of
 * that path so two files do not get the same.
 */
export function providerArtifactPath(relativePath: string, tag: string): string {
  const [producer, ...rest] = normalizePeerRelativePath(relativePath).split('/')
  if (!producer || rest.length === 0) return relativePath
  if (rest.length === 1 && PLAIN_NAME.test(rest[0]!)) return `${producer}/${tag}/${rest[0]}`
  const flat = rest.join('_').replace(/[^A-Za-z0-9._-]/g, '_')
  const dot = flat.lastIndexOf('.')
  const extension = dot > 0 && flat.length - dot <= 16 ? flat.slice(dot) : ''
  const stem = flat.slice(0, flat.length - extension.length).replace(/^[^A-Za-z0-9]+/, '').slice(0, 80) || 'file'
  const mark = createHash('sha256').update(rest.join('/')).digest('hex').slice(0, 8)
  return `${producer}/${tag}/${stem}-${mark}${extension}`
}

export function isCreateOnlyConflict(err: unknown): boolean {
  const error = err as { code?: string; details?: { committed?: boolean } }
  return error?.code === 'conflict' && error.details?.committed === false
}

export function admitPeerArtifact(input: {
  op: PeerArtifactOp
  relativePath: string
  providerTag: string
  claimedPaths: readonly string[]
  handedPaths?: readonly string[]
  removed: boolean
  woken?: boolean
}): { ok: true } | { ok: false; reason: string } {
  if (input.removed) return { ok: false, reason: 'removed' }
  const path = input.relativePath.replace(/\\/g, '/')
  const segments = path.split('/')
  if (segments.some((part) => part === '' || part === '.' || part === '..' || part === '.owner' || part === '.parts')) {
    return { ok: false, reason: segments.some((part) => part === '.' || part === '..' || part === '.owner' || part === '.parts') ? 'reserved' : 'outside provider directory' }
  }
  if (input.op === 'delete') return { ok: false, reason: 'delete refused' }
  const producer = segments[0]
  if (!producer || !PLAIN_NAME.test(producer) || !VALID_ZONE_PRODUCERS.has(producer)) {
    return { ok: false, reason: 'outside provider directory' }
  }
  const ownDirectory = segments.length >= 2 && segments[1] === input.providerTag
  const committed = input.claimedPaths.includes(path)
  const handed = input.handedPaths?.includes(path) === true
  if (producer === 'attachment' && !committed && !handed) return { ok: false, reason: 'attachment original' }
  if (input.op === 'put') {
    const name = segments[2]
    if (segments.length !== 3 || producer === 'attachment' || !ownDirectory || !name || !PLAIN_NAME.test(name)) {
      return { ok: false, reason: 'outside provider directory' }
    }
    return { ok: true }
  }
  if (input.op === 'notify') {
    if (!committed) return { ok: false, reason: 'not committed' }
    if (input.woken) return { ok: false, reason: 'already woken' }
    return { ok: true }
  }
  if (ownDirectory || committed || handed) return { ok: true }
  return { ok: false, reason: 'outside provider directory' }
}

export interface PeerArtifactView {
  tag: string
  clientSessionId: string
  removed: boolean
  claimed: string[]
  handed: string[]
  woken: Record<string, boolean>
}

export interface PeerArtifactPort {
  notePair(input: { sessionId: string; clientSessionId: string; fingerprint: string; tag: string; now?: number }): void
  lookup(sessionId: string, fingerprint: string): PeerArtifactView | null
  markRemoved(fingerprint: string): void
  handPaths?(sessionId: string, fingerprint: string, relativePaths: readonly string[]): void
  commit(sessionId: string, fingerprint: string, relativePath: string): void
  wake(sessionId: string, fingerprint: string, relativePath: string): { ok: true } | { ok: false; reason: string }
  deleteForSession?(sessionId: string): void
}

interface PeerRow {
  sessionId: string
  clientSessionId: string
  fingerprint: string
  tag: string
  removed: boolean
  claimed: Map<string, boolean>
  handed: Set<string>
}

export function createMemoryPeerArtifacts(): PeerArtifactPort {
  const rows: PeerRow[] = []
  const find = (sessionId: string, fingerprint: string) =>
    rows.find((row) => row.sessionId === sessionId && row.fingerprint === fingerprint) ?? null
  return {
    notePair(input) {
      const existing = find(input.sessionId, input.fingerprint)
      if (existing) return
      rows.push({
        sessionId: input.sessionId,
        clientSessionId: input.clientSessionId,
        fingerprint: input.fingerprint,
        tag: input.tag,
        removed: false,
        claimed: new Map(),
        handed: new Set(),
      })
    },
    lookup(sessionId, fingerprint) {
      const row = find(sessionId, fingerprint)
      if (!row) return null
      const woken: Record<string, boolean> = {}
      for (const [path, done] of row.claimed) woken[path] = done
      return {
        tag: row.tag,
        clientSessionId: row.clientSessionId,
        removed: row.removed,
        claimed: [...row.claimed.keys()],
        handed: [...row.handed],
        woken,
      }
    },
    markRemoved(fingerprint) {
      for (const row of rows) if (row.fingerprint === fingerprint) row.removed = true
    },
    handPaths(sessionId, fingerprint, relativePaths) {
      const row = find(sessionId, fingerprint)
      if (!row) return
      for (const path of relativePaths) {
        const normalized = normalizePeerRelativePath(path)
        if (normalized) row.handed.add(normalized)
      }
    },
    commit(sessionId, fingerprint, relativePath) {
      const row = find(sessionId, fingerprint)
      const normalized = normalizePeerRelativePath(relativePath)
      if (!row || !normalized || row.claimed.has(normalized)) return
      row.claimed.set(normalized, false)
    },
    wake(sessionId, fingerprint, relativePath) {
      const row = find(sessionId, fingerprint)
      const normalized = normalizePeerRelativePath(relativePath)
      if (!row) return { ok: false, reason: 'not committed' }
      if (!row.claimed.has(normalized)) return { ok: false, reason: 'not committed' }
      if (row.claimed.get(normalized)) return { ok: false, reason: 'already woken' }
      row.claimed.set(normalized, true)
      return { ok: true }
    },
    deleteForSession(sessionId) {
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        if (rows[i]!.sessionId === sessionId) rows.splice(i, 1)
      }
    },
  }
}

const PEER_SCHEMA = `
CREATE TABLE IF NOT EXISTS session_artifact_peers (
  session_id TEXT NOT NULL,
  client_session_id TEXT NOT NULL,
  producer_fingerprint TEXT NOT NULL,
  provider_tag TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  removed INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (session_id, producer_fingerprint)
);
CREATE TABLE IF NOT EXISTS peer_artifacts (
  session_id TEXT NOT NULL,
  producer_fingerprint TEXT NOT NULL,
  relative_path TEXT NOT NULL,
  woken INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (session_id, producer_fingerprint, relative_path)
);
CREATE TABLE IF NOT EXISTS peer_handed_paths (
  session_id TEXT NOT NULL,
  producer_fingerprint TEXT NOT NULL,
  relative_path TEXT NOT NULL,
  PRIMARY KEY (session_id, producer_fingerprint, relative_path)
);
`

export function openPeerArtifacts(nodeHome: string): PeerArtifactPort {
  const run = <T>(fn: (db: ReturnType<typeof openNodeDatabase>) => T): T => {
    const db = openNodeDatabase(resolveMeshDbPath(nodeHome))
    try {
      ensurePeerTables(db)
      return fn(db)
    } finally {
      db.close()
    }
  }
  return {
    notePair(input) {
      run((db) => {
        db.prepare(
          `INSERT OR IGNORE INTO session_artifact_peers
           (session_id, client_session_id, producer_fingerprint, provider_tag, created_at, removed)
           VALUES (?, ?, ?, ?, ?, 0)`,
        ).run(input.sessionId, input.clientSessionId, input.fingerprint, input.tag, input.now ?? Date.now())
      })
    },
    lookup(sessionId, fingerprint) {
      return run((db) => {
        const row = db.prepare(
          `SELECT client_session_id, provider_tag, removed FROM session_artifact_peers
           WHERE session_id = ? AND producer_fingerprint = ?`,
        ).get(sessionId, fingerprint) as { client_session_id: string; provider_tag: string; removed: number } | undefined
        if (!row) return null
        const claimed = db.prepare(
          `SELECT relative_path, woken FROM peer_artifacts WHERE session_id = ? AND producer_fingerprint = ?`,
        ).all(sessionId, fingerprint) as Array<{ relative_path: string; woken: number }>
        const handed = db.prepare(
          `SELECT relative_path FROM peer_handed_paths WHERE session_id = ? AND producer_fingerprint = ?`,
        ).all(sessionId, fingerprint) as Array<{ relative_path: string }>
        const woken: Record<string, boolean> = {}
        for (const entry of claimed) woken[entry.relative_path] = entry.woken === 1
        return {
          tag: row.provider_tag,
          clientSessionId: row.client_session_id,
          removed: row.removed === 1,
          claimed: claimed.map((entry) => entry.relative_path),
          handed: handed.map((entry) => entry.relative_path),
          woken,
        }
      })
    },
    markRemoved(fingerprint) {
      run((db) => {
        db.prepare(`UPDATE session_artifact_peers SET removed = 1 WHERE producer_fingerprint = ?`).run(fingerprint)
      })
    },
    handPaths(sessionId, fingerprint, relativePaths) {
      if (relativePaths.length === 0) return
      run((db) => {
        const insert = db.prepare(
          `INSERT OR IGNORE INTO peer_handed_paths (session_id, producer_fingerprint, relative_path) VALUES (?, ?, ?)`,
        )
        for (const path of relativePaths) {
          const normalized = normalizePeerRelativePath(path)
          if (normalized) insert.run(sessionId, fingerprint, normalized)
        }
      })
    },
    commit(sessionId, fingerprint, relativePath) {
      const normalized = normalizePeerRelativePath(relativePath)
      if (!normalized) return
      run((db) => {
        db.prepare(
          `INSERT OR IGNORE INTO peer_artifacts (session_id, producer_fingerprint, relative_path, woken) VALUES (?, ?, ?, 0)`,
        ).run(sessionId, fingerprint, normalized)
      })
    },
    wake(sessionId, fingerprint, relativePath) {
      const normalized = normalizePeerRelativePath(relativePath)
      return run((db) => {
        db.exec('BEGIN IMMEDIATE')
        try {
          const row = db.prepare(
            `SELECT woken FROM peer_artifacts WHERE session_id = ? AND producer_fingerprint = ? AND relative_path = ?`,
          ).get(sessionId, fingerprint, normalized) as { woken: number } | undefined
          if (!row) {
            db.exec('COMMIT')
            return { ok: false as const, reason: 'not committed' }
          }
          const updated = db.prepare(
            `UPDATE peer_artifacts SET woken = 1 WHERE session_id = ? AND producer_fingerprint = ? AND relative_path = ? AND woken = 0`,
          ).run(sessionId, fingerprint, normalized)
          db.exec('COMMIT')
          if (updated.changes !== 1) return { ok: false as const, reason: 'already woken' }
          return { ok: true as const }
        } catch (err) {
          try { db.exec('ROLLBACK') } catch { /* best effort: rethrow the original error below */ }
          throw err
        }
      })
    },
    deleteForSession(sessionId) {
      run((db) => {
        db.prepare(`DELETE FROM peer_handed_paths WHERE session_id = ?`).run(sessionId)
        db.prepare(`DELETE FROM peer_artifacts WHERE session_id = ?`).run(sessionId)
        db.prepare(`DELETE FROM session_artifact_peers WHERE session_id = ?`).run(sessionId)
      })
    },
  }
}

function ensurePeerTables(db: ReturnType<typeof openNodeDatabase>): void {
  const info = db.prepare(`PRAGMA table_info(session_artifact_peers)`).all() as Array<{ name: string }>
  if (info.length > 0 && !info.some((column) => column.name === 'client_session_id')) {
    const count = db.prepare(`SELECT COUNT(*) AS n FROM session_artifact_peers`).get() as { n: number }
    if (count.n === 0) {
      db.exec(`DROP TABLE session_artifact_peers`)
      const peers = db.prepare(`PRAGMA table_info(peer_artifacts)`).all() as Array<{ name: string }>
      if (peers.length > 0) db.exec(`DROP TABLE peer_artifacts`)
    }
  }
  db.exec(PEER_SCHEMA)
}
