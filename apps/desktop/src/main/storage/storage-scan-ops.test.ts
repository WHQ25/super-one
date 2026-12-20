import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { inspectSyncZoneDir, scanSyncZoneForStorage } from './storage-scan-ops'

let root = ''
afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true })
  root = ''
})

describe('storage-scan-ops', () => {
  it('collects only owned non-adhoc session directories and stats given-up files safely', () => {
    root = mkdtempSync(join(tmpdir(), 'superone-scan-ops-'))
    const syncRoot = join(root, 'sync')
    mkdirSync(join(syncRoot, 'adhoc'), { recursive: true })
    writeFileSync(join(syncRoot, 'adhoc', '.owner'), 'local')
    mkdirSync(join(syncRoot, 'unmarked'), { recursive: true })
    writeFileSync(join(syncRoot, 'unmarked', 'file.bin'), '1234')
    mkdirSync(join(syncRoot, 'owned-local', 'attachment'), { recursive: true })
    writeFileSync(join(syncRoot, 'owned-local', '.owner'), 'local')
    writeFileSync(join(syncRoot, 'owned-local', 'attachment', 'a.bin'), '12345')
    const external = join(root, 'external')
    mkdirSync(external, { recursive: true })
    symlinkSync(external, join(syncRoot, 'linked-session'))

    const givenUpFile = join(syncRoot, 'owned-local', 'attachment', 'a.bin')
    const missingFile = join(syncRoot, 'missing.bin')

    const result = scanSyncZoneForStorage(syncRoot, 'adhoc', '.owner', [givenUpFile, missingFile])
    expect(result.sessions.map((item) => ({ sessionId: item.sessionId, owner: item.owner }))).toEqual([
      { sessionId: 'owned-local', owner: 'local' },
    ])
    expect(result.sessions[0]?.newestMtimeMs).toBeGreaterThan(0)
    expect(result.givenUpStats[givenUpFile]).toEqual({ isFile: true, size: 5 })
    expect(result.givenUpStats[missingFile]).toEqual({ isFile: false, size: 0 })

    const inspected = inspectSyncZoneDir(join(syncRoot, 'owned-local'), '.owner')
    expect(inspected.owner).toBe('local')
    expect(inspected.newestMtimeMs).toBeGreaterThan(0)
  })

  it('throws when cancelled mid-scan', () => {
    root = mkdtempSync(join(tmpdir(), 'superone-scan-ops-'))
    expect(() => scanSyncZoneForStorage(root, 'adhoc', '.owner', [], () => true)).toThrow('Storage scan cancelled')
  })
})
