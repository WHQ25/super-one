import { existsSync, mkdtempSync, rmSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { McpAppResourceStore } from '@superone/shared/mcp-app-resource'
import { createMcpAppResourceGc } from './resource-gc'
import { createMcpAppResourceStore } from './resource-store'

afterEach(() => vi.useRealTimers())

it('coalesces deletion sweeps, reads current references after grace, and cancels on disposal', () => {
  vi.useFakeTimers()
  const collect = vi.fn((_references: () => Iterable<string>, _graceMs?: number) => 0)
  const store = { collect } as unknown as McpAppResourceStore
  let references = ['shared', 'deleted']
  const gc = createMcpAppResourceGc(store, () => references, 100)
  gc.schedule(); gc.schedule()
  vi.advanceTimersByTime(0)
  expect(collect).toHaveBeenCalledOnce()
  expect(collect.mock.calls[0]![0]()).toEqual(['shared', 'deleted'])
  references = ['shared']
  vi.advanceTimersByTime(101)
  expect(collect.mock.calls[1]![0]()).toEqual(['shared'])
  expect(collect).toHaveBeenCalledTimes(2)
  gc.schedule(); gc.dispose()
  vi.runAllTimers()
  expect(collect).toHaveBeenCalledTimes(2)
})

it('never collects if the authoritative persisted reference scan fails', () => {
  vi.useFakeTimers()
  const dir = mkdtempSync(join(tmpdir(), 'mcp-gc-'))
  try {
    const store = createMcpAppResourceStore(dir)
    const { hash } = store.put({ html: 'saved', hash: 'x', meta: {} })
    const old = new Date(Date.now() - 600_000)
    utimesSync(join(dir, `${hash}.html`), old, old)
    const gc = createMcpAppResourceGc(store, () => { throw new Error('database unavailable') }, 100)
    gc.schedule(); vi.runAllTimers(); gc.dispose()
    expect(existsSync(join(dir, `${hash}.html`))).toBe(true)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
