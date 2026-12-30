import { createHash } from 'node:crypto'
import { open, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { deflateRaw, inflateRaw } from 'node:zlib'
import type Database from 'better-sqlite3'
import type { ReviewFileDiff, ReviewVersions } from '@superone/shared/review-types'
import { getDb } from '../db/database'
import type { GitRepoInfo } from './git-private-snapshot'
import { gitStream, gitOutput, privateEnv } from './review-git'
import { newSnapshotDirectory, removeSnapshotDirectory } from './snapshot-storage'

const compress = promisify(deflateRaw)
const decompress = promisify(inflateRaw)

export function ensureReviewVersions(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS review_chunks (
      hash TEXT PRIMARY KEY,
      data BLOB NOT NULL
    );
    CREATE TABLE IF NOT EXISTS review_versions (
      session_id TEXT NOT NULL,
      oid TEXT NOT NULL,
      ordinal INTEGER NOT NULL,
      hash TEXT NOT NULL REFERENCES review_chunks(hash),
      PRIMARY KEY (session_id, oid, ordinal)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS review_versions_oid ON review_versions(oid, ordinal);
    CREATE INDEX IF NOT EXISTS review_versions_chunk ON review_versions(hash);
    CREATE TRIGGER IF NOT EXISTS review_collect_chunk AFTER DELETE ON review_versions
    BEGIN
      DELETE FROM review_chunks WHERE hash = OLD.hash
        AND NOT EXISTS (SELECT 1 FROM review_versions WHERE hash = OLD.hash);
    END;
  `)
}

// Content-defined boundaries resynchronize after insertions. A file version
// references chunks directly, so restoring it never needs a chain of patches.
async function* chunks(input: AsyncIterable<Buffer>) {
  const block = Buffer.allocUnsafe(256 * 1024)
  let offset = 0
  let roll = 0
  for await (const data of input) {
    for (let i = 0; i < data.length; i++) {
      const byte = data[i]
      block[offset++] = byte
      roll = ((roll << 1) + Math.imul(byte ^ 0xa5, 0x9e3779b1)) >>> 0
      if (offset === block.length || (offset >= 16384 && (roll & 65535) === 0)) {
        yield block.subarray(0, offset)
        offset = 0
      }
    }
  }
  if (offset) yield block.subarray(0, offset)
}

// A single subprocess handles all changed blobs, including an initial import
// involving thousands of small files. Git frames each blob with its byte count.
async function* readBlobs(stream: AsyncGenerator<Buffer>, ids: string[]) {
  let buffer = Buffer.alloc(0) as Buffer
  async function fill() {
    const next = await stream.next()
    if (next.done) throw new Error('Incomplete review blob')
    buffer = buffer.length ? Buffer.concat([buffer, next.value]) : next.value
  }
  try {
    for (const id of ids) {
      while (!buffer.includes(10)) await fill()
      const end = buffer.indexOf(10)
      const [oid, type, count] = buffer.toString('ascii', 0, end).split(' ')
      let left = Number(count)
      if (oid !== id || type !== 'blob' || !Number.isSafeInteger(left)) throw new Error('Missing review version')
      buffer = buffer.subarray(end + 1)
      async function* content() {
        while (left > 0) {
          if (!buffer.length) await fill()
          const bytes = buffer.subarray(0, left)
          buffer = buffer.subarray(bytes.length)
          left -= bytes.length
          yield bytes
        }
      }
      yield { id, content: content() }
      if (!buffer.length) await fill()
      if (left || buffer[0] !== 10) throw new Error('Unexpected review blob boundary')
      buffer = buffer.subarray(1)
    }
    await stream.next()
  } finally {
    await stream.return(undefined)
  }
}

export async function storeVersions(
  sessionId: string, repo: GitRepoInfo, dir: string, files: ReviewFileDiff[], cancelled: () => boolean,
): Promise<void> {
  const db = getDb()
  const exists = db.prepare('SELECT 1 FROM review_versions WHERE session_id = ? AND oid = ? AND ordinal = 0')
  const shared = db.prepare('SELECT session_id FROM review_versions WHERE oid = ? AND ordinal = 0 LIMIT 1')
  const copy = db.prepare(
    'INSERT OR IGNORE INTO review_versions(session_id,oid,ordinal,hash) ' +
    'SELECT ?,oid,ordinal,hash FROM review_versions WHERE session_id = ? AND oid = ?',
  )
  const ids = new Set<string>()
  for (const { versions } of files) {
    for (const id of [versions?.before, versions?.after]) {
      if (!id || ids.has(id) || exists.get(sessionId, id)) continue
      const other = shared.get(id) as { session_id: string } | undefined
      if (other) copy.run(sessionId, other.session_id, id)
      else ids.add(id)
    }
  }
  if (!ids.size) return
  const has = db.prepare('SELECT 1 FROM review_chunks WHERE hash = ?')
  const save = db.prepare('INSERT OR IGNORE INTO review_chunks(hash,data) VALUES (?,?)')
  const clear = db.prepare('DELETE FROM review_versions WHERE session_id=? AND oid=?')
  const link = db.prepare('INSERT INTO review_versions(session_id,oid,ordinal,hash) VALUES (?,?,?,?)')
  const commit = db.transaction((id: string, ordinal: number, hash: string, packed?: Buffer) => {
    if (packed) save.run(hash, packed)
    link.run(sessionId, id, ordinal, hash)
  })
  const stream = gitStream(repo.repoRoot, ['cat-file', '--batch'], privateEnv(repo, dir), [...ids].join('\n') + '\n')
  for await (const { id, content } of readBlobs(stream, [...ids])) {
    if (cancelled()) return
    clear.run(sessionId, id) // discard a partial write left by an interrupted import
    let ordinal = 1
    let last = 'empty'
    for await (const block of chunks(content)) {
      if (cancelled()) return
      last = createHash('sha256').update(block).digest('hex')
      const packed = has.get(last) ? undefined : await compress(block)
      if (cancelled()) return
      commit(id, ordinal++, last, packed)
    }
    // Ordinal zero pins the final chunk a second time as a completion marker.
    // A partial version can never be restored as an apparently complete file.
    if (cancelled()) return
    commit(id, 0, last, ordinal === 1 ? Buffer.alloc(0) : undefined)
  }
}

export async function* readVersion(sessionId: string, oid: string): AsyncGenerator<Buffer> {
  const db = getDb()
  const refs = db.prepare('SELECT ordinal,hash FROM review_versions WHERE session_id=? AND oid=? ORDER BY ordinal')
    .all(sessionId, oid) as { ordinal: number; hash: string }[]
  if (refs[0]?.ordinal !== 0) throw new Error('Review version unavailable')
  const load = db.prepare('SELECT data FROM review_chunks WHERE hash=?')
  let decoder: TextDecoder | undefined
  for (const ref of refs.slice(1)) {
    const row = load.get(ref.hash) as { data: Uint8Array } | undefined
    if (!row) throw new Error('Review version incomplete')
    const data = await decompress(row.data)
    if (ref.ordinal === 1) {
      if (data[0] === 255 && data[1] === 254) decoder = new TextDecoder('utf-16le')
      if (data[0] === 254 && data[1] === 255) decoder = new TextDecoder('utf-16be')
    }
    yield decoder ? Buffer.from(decoder.decode(data, { stream: true })) : data
  }
  if (decoder) yield Buffer.from(decoder.decode())
}

async function restore(sessionId: string, oid: string | null, path: string) {
  const out = await open(path, 'wx', 0o600)
  try {
    if (oid) await out.writeFile(readVersion(sessionId, oid))
  } finally {
    await out.close()
  }
}

export async function withVersions<T>(sessionId: string, versions: ReviewVersions, work: (dir: string) => Promise<T>) {
  const dir = newSnapshotDirectory()
  await mkdir(dir, { mode: 0o700 })
  try {
    await restore(sessionId, versions.before, join(dir, 'before'))
    await restore(sessionId, versions.after, join(dir, 'after'))
    return await work(dir)
  } finally {
    await removeSnapshotDirectory(dir)
  }
}

export const versionDiff = ['diff', '--no-index', '--no-color', '--no-ext-diff', '--no-textconv', '--text']

export async function versionTotals(sessionId: string, versions: ReviewVersions) {
  const raw = await withVersions(sessionId, versions, dir =>
    gitOutput(dir, [...versionDiff, '--numstat', '--', 'before', 'after'], {}, undefined, true))
  const [plus, minus] = raw.split('\t')
  return { additions: Number(plus) || 0, deletions: Number(minus) || 0 }
}
