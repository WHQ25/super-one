import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { WorkspaceFsService } from './fs-service'
import type { WorkspaceProjects } from './workspace-projects'

describe('WorkspaceFsService.readFile', () => {
  let dir: string
  let fs: WorkspaceFsService
  const blobOid = (name: string) => execFileSync('git', ['hash-object', join(dir, name)], { encoding: 'utf8' }).trim()

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 's1-read-'))
    const projects: WorkspaceProjects = { get: (id) => (id === 'p' ? { projectId: 'p', path: dir, name: 'p' } : null), touch: () => {} }
    fs = new WorkspaceFsService(projects)
    writeFileSync(join(dir, 'a.txt'), 'hello\n')
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('reports the size and mtime of the file with every read', () => {
    const read = fs.readFile('p', 'a.txt')
    expect(Buffer.from(read.content, 'base64').toString()).toBe('hello\n')
    expect(read).toMatchObject({ size: 6, encoding: 'base64' })
    expect(read.mtimeMs).toBeGreaterThan(0)
    expect(read.oid).toBeUndefined()
    expect(fs.readFile('p', 'a.txt', { offset: 1, limit: 2 })).toMatchObject({ size: 6, content: Buffer.from('el').toString('base64') })
  })

  it('answers a conditional read with the git blob id, and with no content once that id is listed', () => {
    const oid = blobOid('a.txt')
    const miss = fs.readFile('p', 'a.txt', { ifNoneMatch: [] })
    expect(miss).toMatchObject({ oid, size: 6 })
    expect(miss.notModified).toBeUndefined()
    expect(Buffer.from(miss.content, 'base64').toString()).toBe('hello\n')

    expect(fs.readFile('p', 'a.txt', { ifNoneMatch: ['0'.repeat(40), oid] })).toMatchObject({ notModified: true, oid, content: '', size: 6 })

    writeFileSync(join(dir, 'a.txt'), 'changed\n')
    const changed = fs.readFile('p', 'a.txt', { ifNoneMatch: [oid] })
    expect(changed.notModified).toBeUndefined()
    expect(changed.oid).toBe(blobOid('a.txt'))
  })

  it('reports a file past the read cap to a conditional read instead of throwing, and serves it in windows', () => {
    const big = Buffer.alloc(10 * 1024 * 1024 + 1, 5)
    writeFileSync(join(dir, 'big.bin'), big)
    expect(() => fs.readFile('p', 'big.bin')).toThrow(/file too large/)

    const oid = blobOid('big.bin')
    expect(fs.readFile('p', 'big.bin', { ifNoneMatch: [] })).toMatchObject({ tooLarge: true, oid, content: '', size: big.length })
    expect(fs.readFile('p', 'big.bin', { ifNoneMatch: [oid] })).toMatchObject({ notModified: true, oid })

    const tail = fs.readFile('p', 'big.bin', { offset: big.length - 3, limit: 1024 })
    expect(tail).toMatchObject({ size: big.length })
    expect(Buffer.from(tail.content, 'base64')).toEqual(big.subarray(big.length - 3))
  })
})
