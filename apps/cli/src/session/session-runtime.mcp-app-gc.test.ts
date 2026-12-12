import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { openNodeDatabase } from '../db/database'
import { ControlLeaseService } from './control-lease'
import { EventLog } from './event-log'
import { SessionRuntime } from './session-runtime'

const dirs: string[] = []
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })

function expiredBlob(dir: string, char: string): string {
  const file = join(dir, 'mcp-app-resources', `${char.repeat(64)}.html`)
  mkdirSync(join(dir, 'mcp-app-resources'), { recursive: true })
  writeFileSync(file, '<html></html>')
  const old = new Date(Date.now() - 10 * 60_000)
  utimesSync(file, old, old)
  return file
}

const sweep = () => new Promise((resolve) => setTimeout(resolve, 0))

it('reads transcripts for resource GC only when a blob could go, and only for sessions that changed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'srgc-'))
  dirs.push(dir)
  const db = openNodeDatabase(join(dir, 'state.sqlite'))
  const events = new EventLog(db, 'env-test')
  const runtime = new SessionRuntime(db, events, new ControlLeaseService(db), 'env-test', async () => ({ finalText: '' }))
  const [a, b] = [runtime.create({ projectId: 'p', harnessId: 'claude' }), runtime.create({ projectId: 'p', harnessId: 'claude' })]
  const reads = vi.spyOn(runtime, 'messages')
  const removeFresh = async () => { runtime.remove(runtime.create({ projectId: 'p', harnessId: 'claude' }).sessionId); await sweep() }

  // No blob on disk: deleting a session reads no transcript.
  await removeFresh()
  expect(reads).not.toHaveBeenCalled()

  const first = expiredBlob(dir, 'a')
  await removeFresh()
  expect(existsSync(first)).toBe(false)
  expect(reads.mock.calls.map(([id]) => id).sort()).toEqual([a.sessionId, b.sessionId].sort())

  reads.mockClear()
  runtime.rename(a.sessionId, 'changed')
  const second = expiredBlob(dir, 'b')
  await removeFresh()
  expect(existsSync(second)).toBe(false)
  expect(reads.mock.calls.map(([id]) => id)).toEqual([a.sessionId])
  await runtime.dispose()
  db.close()
})
