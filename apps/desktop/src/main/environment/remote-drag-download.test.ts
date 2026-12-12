import { createHash, randomBytes } from 'node:crypto'
import { get } from 'node:http'
import { unzipSync } from 'fflate'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkspaceEntry } from '@superone/shared/environment'

vi.mock('../db/database', async () => (await import('../../test/fixtures/delivery-db')).deliveryDatabase())
vi.mock('electron', () => ({ app: { getPath: () => '' } }))
const logger = vi.hoisted(() => ({ warn: vi.fn(), info: vi.fn(), debug: vi.fn(), error: vi.fn() }))
vi.mock('../logger', () => ({ default: logger }))
import type { EnvironmentHost } from './environment-host'
import { remoteDragDownloadBase } from './remote-drag-download'
import { resetRemoteProjectFileCache } from './session-file-resolver'

const files: Record<string, Buffer> = {
  'docs/a.md': Buffer.from('A'),
  'docs/sub/b.txt': Buffer.from('B'),
  // Incompressible and past the socket buffers, so a transfer is still running when the client leaves.
  'big/blob.bin': randomBytes(8 * 1024 * 1024),
}
const tree: Record<string, WorkspaceEntry[]> = {
  '.': [{ name: 'docs', path: 'docs', type: 'directory' }, { name: 'big', path: 'big', type: 'directory' }],
  docs: [
    { name: 'a.md', path: 'docs/a.md', type: 'file' },
    { name: 'sub', path: 'docs/sub', type: 'directory' },
    { name: '.git', path: 'docs/.git', type: 'directory' },
  ],
  'docs/sub': [{ name: 'b.txt', path: 'docs/sub/b.txt', type: 'file' }],
  big: [{ name: 'blob.bin', path: 'big/blob.bin', type: 'file' }],
}

/** A current node: conditional reads answered from `files`. */
const host = {
  connections: { listKnown: () => [{ connectionId: 'conn-1', environmentId: 'env-1' }] },
  listProjects: vi.fn(async () => [{ projectId: 'proj-1', path: '/work/app', name: 'app' }]),
  getGateway: () => null,
  workspace: () => ({
    listDir: async (input: { relativePath: string }) => tree[input.relativePath] ?? [],
    readFile: async (input: { relativePath: string; ifNoneMatch?: string[] }) => {
      const bytes = files[input.relativePath]
      if (!bytes) throw Object.assign(new Error('file not found'), { code: 'not_found' })
      const oid = createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex')
      const stamp = { size: bytes.length, mtimeMs: 1, oid }
      return input.ifNoneMatch?.includes(oid) ? { content: Buffer.alloc(0), ...stamp, notModified: true } : { content: bytes, ...stamp }
    },
  }),
} as unknown as EnvironmentHost

const key = (rel: string) => encodeURIComponent(`remote:conn-1:/work/app/${rel}`)

describe('remote drag download server', () => {
  beforeEach(() => resetRemoteProjectFileCache())

  it('serves a remote file once asked, behind the per-run secret', async () => {
    const base = await remoteDragDownloadBase(() => host)
    expect(base).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/[\w-]{43}$/)

    const res = await fetch(`${base}?key=${key('docs/a.md')}`)
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('A')

    const guessed = base.replace(/\/[\w-]+$/, '/guess')
    expect((await fetch(`${guessed}?key=${key('docs/a.md')}`)).status).toBe(404)
  })

  it('streams a remote folder as a zip under its own name, without .git', async () => {
    const base = await remoteDragDownloadBase(() => host)
    const res = await fetch(`${base}?key=${key('docs')}`)
    expect(res.headers.get('content-type')).toBe('application/zip')
    const entries = unzipSync(new Uint8Array(await res.arrayBuffer()))
    expect(Object.keys(entries).sort()).toEqual(['docs/a.md', 'docs/sub/', 'docs/sub/b.txt'])
    expect(Buffer.from(entries['docs/sub/b.txt']!).toString()).toBe('B')
  })

  it('answers 502 for a path outside every project', async () => {
    const base = await remoteDragDownloadBase(() => host)
    const res = await fetch(`${base}?key=${encodeURIComponent('remote:conn-1:/elsewhere/a.md')}`)
    expect(res.status).toBe(502)
  })

  // Read the first bytes, then walk away mid-transfer: the server must notice and
  // close its file instead of waiting forever on a stream nobody reads.
  it.each([['a file', 'big/blob.bin'], ['a zipped folder', 'big']])('gives up %s the client abandons', async (_label, rel) => {
    const base = await remoteDragDownloadBase(() => host)
    logger.warn.mockClear()
    await new Promise<void>((resolve) => {
      const req = get(`${base}?key=${key(rel)}`, (res) => res.once('data', () => { req.destroy(); resolve() }))
      req.on('error', () => {})
    })
    await vi.waitFor(() => expect(logger.warn).toHaveBeenCalledWith('[remote-drag-download] failed:', expect.any(String)))
  })
})
