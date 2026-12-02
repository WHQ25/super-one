import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ userData: '' }))
// The zone's delivery record: a table that cannot be read protects every zone file (R5).
vi.mock('../db/database', async () => (await import('../../test/fixtures/delivery-db')).deliveryDatabase())
vi.mock('electron', () => ({ app: { getPath: () => state.userData } }))
vi.mock('../logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

import { materializeRemoteProjectFile, resetRemoteProjectFileCache, resolveSessionFile, type RemoteProjectFileSource, type RemoteProjectRead, type SessionFileResolverDeps } from './session-file-resolver'
import { nodeZonePath } from './sync-zone-paths'
import { localRepoTwins } from './local-repo-twins'
import { setActiveMeshDomain } from '../node-host/mesh-domain-ref'
import { WorkspaceFsService } from '@superone/runtime/workspace'
import { decodeRemoteMediaUrl, encodeRemoteMediaUrl } from '@/lib/remote-media-url'

let root: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'resolver-'))
  state.userData = root
})
afterEach(() => {
  setActiveMeshDomain(null)
  rmSync(root, { recursive: true, force: true })
})

const zone = { syncRoot: '/home/node/.superone/node/sync', os: 'linux' as const }

function deps(files: Record<string, Buffer>, hasZone = true): SessionFileResolverDeps {
  return {
    getSyncZone: () => (hasZone ? zone : null),
    artifactStat: async (_c, _s, rel) => {
      const f = files[rel]
      return f ? { exists: true, size: f.length, mtimeMs: 1_700_000_000_000 } : { exists: false, size: 0, mtimeMs: 0 }
    },
    artifactGet: async (_c, req) => {
      const f = files[req.relativePath]
      const slice = f.subarray(req.offset, req.offset + req.maxBytes)
      return { chunk: slice.toString('base64'), total: f.length, mtimeMs: 1_700_000_000_000, eof: req.offset + slice.length >= f.length }
    },
  }
}

describe('resolveSessionFile', () => {
  it('returns a local path as-is for a local root, joining relative paths against it', async () => {
    expect(await resolveSessionFile('/proj', 'src/a.ts')).toEqual({ kind: 'local', path: '/proj/src/a.ts' })
    expect(await resolveSessionFile('/proj', '/abs/b.png')).toEqual({ kind: 'local', path: '/abs/b.png' })
    expect(await resolveSessionFile(undefined, '/abs/b.png')).toEqual({ kind: 'local', path: '/abs/b.png' })
  })

  it('mirrors a node zone path to the desktop copy in a remote session', async () => {
    const d = deps({ 'agent/report.md': Buffer.from('# hi') })
    const out = await resolveSessionFile('remote:c1:/home/node/proj', '/home/node/.superone/node/sync/s1/agent/report.md', d)
    expect(out).toEqual({ kind: 'local', path: join(root, 'sync', 's1', 'agent', 'report.md') })
    expect(readFileSync(join(root, 'sync', 's1', 'agent', 'report.md'), 'utf8')).toBe('# hi')
  })

  it('resolves a Windows node screenshot that came back through a media URL', async () => {
    // The encoder folds `\\` to `/` before base64-ing the payload, so the
    // parser never saw the separator it demanded and every Windows-node
    // screenshot in chat markdown resolved to `missing`. Encoder, decoder and
    // resolver have to agree end to end, which no single unit test shows.
    const winZone = { syncRoot: 'C:\\Users\\node\\.superone\\node\\sync', os: 'windows' as const }
    const d = { ...deps({ 'browser/shot.png': Buffer.from('png') }), getSyncZone: () => winZone }
    const native = nodeZonePath(winZone, 's1', 'browser/shot.png')
    const decoded = decodeRemoteMediaUrl(encodeRemoteMediaUrl('remote:c1:C:\\Users\\node\\proj', native))!
    expect(await resolveSessionFile(decoded.projectPath, decoded.relativePath, d))
      .toEqual({ kind: 'local', path: join(root, 'sync', 's1', 'browser', 'shot.png') })
  })

  it('reports a node zone file that exists on neither side as missing', async () => {
    expect(await resolveSessionFile('remote:c1:/home/node/proj', '/home/node/.superone/node/sync/s1/agent/none.md', deps({})))
      .toEqual({ kind: 'missing' })
  })

  it('serves a desktop zone path referenced from a remote session locally', async () => {
    const local = join(root, 'sync', 's1', 'browser', 'shot.png')
    mkdirSync(join(root, 'sync', 's1', 'browser'), { recursive: true })
    writeFileSync(local, 'png')
    expect(await resolveSessionFile('remote:c1:/home/node/proj', local, deps({}))).toEqual({ kind: 'local', path: local })
  })

  it('treats a shared zone path as local only for the member that produced it', async () => {
    const local = join(root, 'sync', 's1', 'browser', 'shot.png')
    const producedBy = (sessionId: string) => (sessionId === 's1' ? 'member-a' : null)
    const base = deps({})
    expect(await resolveSessionFile('remote:c1:/home/node/proj', local, {
      ...base,
      memberFingerprint: 'member-b',
      producedBy,
    })).toEqual({ kind: 'missing' })
    expect(await resolveSessionFile('remote:c1:/home/node/proj', local, {
      ...base,
      memberFingerprint: 'member-a',
      producedBy,
    })).toEqual({ kind: 'local', path: local })
    expect(await resolveSessionFile('remote:c1:/home/node/proj', local, base)).toEqual({ kind: 'local', path: local })
  })

  it('treats a project path in a remote session as a node project file, relative to the project', async () => {
    const d = deps({})
    expect(await resolveSessionFile('remote:c1:/home/node/proj', '/home/node/proj/docs/a.md', d))
      .toEqual({ kind: 'remote-project', connectionId: 'c1', folderPath: 'remote:c1:/home/node/proj', relativePath: 'docs/a.md' })
    expect(await resolveSessionFile('remote:c1:/home/node/proj', 'docs/a.md', d))
      .toEqual({ kind: 'remote-project', connectionId: 'c1', folderPath: 'remote:c1:/home/node/proj', relativePath: 'docs/a.md' })
  })

  it('never splices an absolute node path outside the project into it', async () => {
    // `/etc/hosts` is not `<project>/etc/hosts`; showing that file would be a lie.
    expect(await resolveSessionFile('remote:c1:/home/node/proj', '/etc/hosts', deps({}))).toEqual({ kind: 'missing' })
    expect(await resolveSessionFile('remote:c1:/home/node/proj', '/home/node/proj-other/a.md', deps({}))).toEqual({ kind: 'missing' })
    // An older node has no zone: a zone-shaped path is just an absolute path outside the project.
    expect(await resolveSessionFile('remote:c1:/home/node/proj', '/home/node/.superone/node/sync/s1/agent/x.md', deps({ 'agent/x.md': Buffer.from('x') }, false)))
      .toEqual({ kind: 'missing' })
  })

  it('reports a provider-shaped file the node lacks as missing while this desktop is in no mesh', async () => {
    const path = '/home/node/.superone/node/sync/s1/browser/provider-p/shot.png'
    for (const [enabled, inMesh] of [[false, true], [true, false]] as const) {
      setActiveMeshDomain({ nodeHome: root, memberFingerprint: 'self', experimentalMeshEnabled: () => enabled, inMesh: () => inMesh })
      expect(await resolveSessionFile('remote:c1:/home/node/proj', path, deps({}))).toEqual({ kind: 'missing' })
    }
    setActiveMeshDomain(null)
    expect(await resolveSessionFile('remote:c1:/home/node/proj', path, deps({}))).toEqual({ kind: 'missing' })
  })

  it('holds a provider file on that provider until the host has it', async () => {
    setActiveMeshDomain({ nodeHome: root, memberFingerprint: 'self', experimentalMeshEnabled: () => true, inMesh: () => true })
    const path = '/home/node/.superone/node/sync/s1/browser/provider-p/shot.png'
    const before = await resolveSessionFile('remote:c1:/home/node/proj', path, deps({}))
    expect(before).toEqual({ kind: 'held', provider: 'provider-p' })
    const after = await resolveSessionFile('remote:c1:/home/node/proj', path, deps({ 'browser/provider-p/shot.png': Buffer.from('png') }))
    expect(after).toEqual({ kind: 'local', path: join(root, 'sync', 's1', 'browser', 'provider-p', 'shot.png') })
  })
})

/** One node project file, served by `workspace.readFile` as a current node does or as one that predates conditional reads. */
function nodeFile(initial: Buffer, node: { conditional?: boolean; readCap?: number } = {}) {
  let bytes = initial
  let mtimeMs = 1_600_000_000_000
  const conditional = node.conditional ?? true
  const readCap = node.readCap ?? Number.MAX_SAFE_INTEGER
  const reads: Array<{ ifNoneMatch?: string[]; offset?: number; limit?: number; sent: number }> = []
  const oid = () => createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex')
  const stat = vi.fn(async () => ({ size: bytes.length, mtimeMs }))
  const source: RemoteProjectFileSource = {
    stat,
    read: async (_relativePath, opts) => {
      const stamp = conditional ? { size: bytes.length, mtimeMs } : {}
      const answer = (read: RemoteProjectRead) => { reads.push({ ...opts, sent: read.content.length }); return read }
      if (opts.limit !== undefined) return answer({ content: bytes.subarray(opts.offset ?? 0, (opts.offset ?? 0) + opts.limit), ...stamp })
      if (conditional && opts.ifNoneMatch) {
        if (opts.ifNoneMatch.includes(oid())) return answer({ content: Buffer.alloc(0), ...stamp, oid: oid(), notModified: true })
        if (bytes.length > readCap) return answer({ content: Buffer.alloc(0), ...stamp, oid: oid(), tooLarge: true })
        return answer({ content: bytes, ...stamp, oid: oid() })
      }
      if (bytes.length > readCap) throw Object.assign(new Error(`file too large (${bytes.length} bytes)`), { code: 'invalid_argument' })
      return answer({ content: bytes })
    },
  }
  return {
    source,
    reads,
    stat,
    oid,
    sent: () => reads.reduce((total, read) => total + read.sent, 0),
    write: (next: Buffer) => { bytes = next; mtimeMs += 1000 },
  }
}

describe('materializeRemoteProjectFile', () => {
  let connection = 0
  let connectionId: string
  beforeEach(() => {
    resetRemoteProjectFileCache()
    connectionId = `conn-${++connection}`
  })
  const materialize = (source: RemoteProjectFileSource, relativePath = 'docs/a.md', maxBytes?: number) =>
    materializeRemoteProjectFile(connectionId, `remote:${connectionId}:/proj`, relativePath, source, maxBytes)

  it('sends a file once, then nothing while the node confirms the cached copy', async () => {
    const file = nodeFile(Buffer.from('hello'))
    const first = await materialize(file.source)
    expect(first).toMatchObject({ origin: 'node', size: 5 })
    expect(readFileSync(first!.path, 'utf8')).toBe('hello')

    const again = await materialize(file.source)
    expect(again).toMatchObject({ origin: 'cache', path: first!.path })
    expect(file.reads[1]).toMatchObject({ ifNoneMatch: [file.oid()], sent: 0 })
    expect(file.sent()).toBe(5)

    file.write(Buffer.from('changed'))
    const changed = await materialize(file.source)
    expect(changed).toMatchObject({ origin: 'node', path: first!.path })
    expect(readFileSync(first!.path, 'utf8')).toBe('changed')
    expect(file.stat).not.toHaveBeenCalled()
  })

  it('fetches again when the cached copy was edited in place', async () => {
    const file = nodeFile(Buffer.from('hello'))
    const first = await materialize(file.source)
    // Same size, so only the mtime tells: an image editor saving over the copy it was handed.
    writeFileSync(first!.path, 'HELLO')
    utimesSync(first!.path, new Date(), new Date())
    expect(await materialize(file.source)).toMatchObject({ origin: 'node' })
    expect(readFileSync(first!.path, 'utf8')).toBe('hello')
  })

  it('takes the bytes from a local clone when the node confirms a blob it tracks', async () => {
    const file = nodeFile(Buffer.from('tracked content'))
    const write = vi.fn(async (_oid: string, dest: string) => { writeFileSync(dest, 'tracked content'); return true })
    const local = await materialize({ ...file.source, twins: { candidates: async () => [file.oid()], write } })
    expect(local).toMatchObject({ origin: 'twin', size: 15 })
    expect(readFileSync(local!.path, 'utf8')).toBe('tracked content')
    expect(write).toHaveBeenCalledWith(file.oid(), expect.any(String))
    expect(file.sent()).toBe(0)
  })

  it('reads from the node when the local clone cannot hand over the confirmed blob', async () => {
    const file = nodeFile(Buffer.from('tracked content'))
    const local = await materialize({ ...file.source, twins: { candidates: async () => [file.oid()], write: async () => false } })
    expect(local).toMatchObject({ origin: 'node' })
    expect(readFileSync(local!.path, 'utf8')).toBe('tracked content')
    expect(file.reads.map((read) => read.ifNoneMatch)).toEqual([[file.oid()], []])
  })

  it('fetches a file past the node read cap in windows, and reuses it afterwards', async () => {
    const bytes = Buffer.alloc(9 * 1024 * 1024, 7)
    const file = nodeFile(bytes, { readCap: 1024 })
    const local = await materialize(file.source, 'media/clip.mp4')
    expect(local).toMatchObject({ origin: 'node', size: bytes.length })
    expect(readFileSync(local!.path).equals(bytes)).toBe(true)
    expect(file.reads.filter((read) => read.limit !== undefined)).toHaveLength(3)

    expect(await materialize(file.source, 'media/clip.mp4')).toMatchObject({ origin: 'cache' })
    expect(file.sent()).toBe(bytes.length)
  })

  it('takes a file past the node read cap from a local clone that holds its blob', async () => {
    const bytes = Buffer.alloc(2048, 3)
    const file = nodeFile(bytes, { readCap: 1024 })
    const local = await materialize({
      ...file.source,
      // Not what the clone's index holds for this path, but an object it has.
      twins: { candidates: async () => [], write: async (_oid, dest) => { writeFileSync(dest, bytes); return true } },
    })
    expect(local).toMatchObject({ origin: 'twin' })
    expect(file.sent()).toBe(0)
  })

  it('refuses a file past the caller budget without fetching it', async () => {
    const file = nodeFile(Buffer.alloc(4096), { readCap: 1024 })
    await expect(materialize(file.source, 'big.txt', 1024)).rejects.toMatchObject({ code: 'too_large' })
    expect(file.sent()).toBe(0)
  })

  it('returns null for a file the node does not have', async () => {
    const missing = Object.assign(new Error('file not found'), { code: 'not_found' })
    expect(await materialize({ stat: async () => null, read: async () => { throw missing } })).toBeNull()
  })

  it('shares concurrent reads of the same file', async () => {
    const file = nodeFile(Buffer.from('image'))
    const results = await Promise.all(Array.from({ length: 3 }, () => materialize(file.source, 'shot.png')))
    expect(new Set(results.map((result) => result?.path)).size).toBe(1)
    expect(file.reads).toHaveLength(1)
  })

  it('rejects a truncated answer instead of committing a partial cache file', async () => {
    const source: RemoteProjectFileSource = {
      stat: async () => ({ size: 100, mtimeMs: 1_700_000_000_000 }),
      read: async () => ({ content: Buffer.from('short'), size: 100, mtimeMs: 1_700_000_000_000 }),
    }
    await expect(materialize(source, 'shot.png')).rejects.toThrow(/changed|truncated/)
  })

  it('serves a file from a local clone of the same repository when a real node holds the same content', async () => {
    const clone = join(root, 'clone')
    const git = (...args: string[]) => execFileSync('git', ['-C', clone, ...args], { stdio: 'ignore' })
    execFileSync('git', ['init', '-q', clone])
    git('remote', 'add', 'origin', 'git@github.com:owner/repo.git')
    writeFileSync(join(clone, 'same.txt'), 'identical on both machines\n')
    writeFileSync(join(clone, 'differs.txt'), 'local version\n')
    git('add', '.')

    const nodeDir = join(root, 'node')
    mkdirSync(nodeDir)
    writeFileSync(join(nodeDir, 'same.txt'), 'identical on both machines\n')
    writeFileSync(join(nodeDir, 'differs.txt'), 'node version\n')
    const node = new WorkspaceFsService({ get: () => ({ projectId: 'p', path: nodeDir, name: 'node' }), touch: () => {} })
    let sent = 0
    const source: RemoteProjectFileSource = {
      stat: async () => null,
      read: async (relativePath, opts) => {
        const read = node.readFile('p', relativePath, opts)
        const content = Buffer.from(read.content, 'base64')
        sent += content.length
        return { ...read, content }
      },
      twins: await localRepoTwins('git:https://github.com/owner/repo', [clone]),
    }

    const same = await materialize(source, 'same.txt')
    expect(same).toMatchObject({ origin: 'twin' })
    expect(readFileSync(same!.path, 'utf8')).toBe('identical on both machines\n')
    expect(sent).toBe(0)

    const differs = await materialize(source, 'differs.txt')
    expect(differs).toMatchObject({ origin: 'node' })
    expect(readFileSync(differs!.path, 'utf8')).toBe('node version\n')
  })

  describe('on a node without conditional reads', () => {
    it('validates the cached copy by size and mtime instead', async () => {
      const file = nodeFile(Buffer.from('hello'), { conditional: false })
      const first = await materialize(file.source)
      expect(first).toMatchObject({ origin: 'node' })
      expect(readFileSync(first!.path, 'utf8')).toBe('hello')
      const reads = file.reads.length

      expect(await materialize(file.source)).toMatchObject({ origin: 'cache' })
      expect(file.reads).toHaveLength(reads)

      file.write(Buffer.from('changed'))
      expect(await materialize(file.source)).toMatchObject({ origin: 'node' })
      expect(readFileSync(first!.path, 'utf8')).toBe('changed')
    })

    it('fetches a file past the read cap in windows', async () => {
      const bytes = Buffer.alloc(5 * 1024 * 1024, 9)
      const file = nodeFile(bytes, { conditional: false, readCap: 1024 })
      const local = await materialize(file.source, 'media/clip.mp4')
      expect(readFileSync(local!.path).equals(bytes)).toBe(true)
    })

    it('rejects a file changed during transfer even when its size stays the same', async () => {
      const file = nodeFile(Buffer.from('image'), { conditional: false })
      file.stat.mockResolvedValueOnce({ size: 5, mtimeMs: 1_700_000_000_000 }).mockResolvedValue({ size: 5, mtimeMs: 1_700_000_000_001 })
      await expect(materialize(file.source, 'shot.png')).rejects.toThrow(/changed/)
    })

    it('asks conditionally again once the node answers with a stamp', async () => {
      const old = nodeFile(Buffer.from('hello'), { conditional: false })
      await materialize(old.source)
      // Same connection, upgraded node: the windowed read now carries a stamp.
      const upgraded = nodeFile(Buffer.from('fresh'))
      await materialize(upgraded.source, 'docs/b.md')
      // The copy made through windows has no blob id yet; the next read learns it.
      await materialize(upgraded.source, 'docs/b.md')
      await materialize(upgraded.source, 'docs/b.md')
      expect(upgraded.reads.at(-1)).toMatchObject({ ifNoneMatch: [upgraded.oid()], sent: 0 })
    })
  })
})
