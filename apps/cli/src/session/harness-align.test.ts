import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  OFFICIAL_CODEX_NPM_VERSION,
  alignManagedHarnesses,
  type HarnessKernelDeps,
} from '@superone/runtime/harness'
import { nodePaths } from '../config'
import { openNodeDatabase } from '../db/database'
import { startNodeRuntime, type NodeRuntime } from '../runtime'
import { HarnessManager } from './harness-manager'

const OLD = '0.1.0'
const PIN = OFFICIAL_CODEX_NPM_VERSION

let dir: string
let harnessHome: string
let runtime: NodeRuntime | null = null

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'halign-'))
  harnessHome = join(dir, 'harness')
  vi.stubEnv('SUPERONE_HARNESS_HOME', harnessHome)
  vi.stubEnv('CODEX_HOME', join(dir, 'codex-home'))
  vi.stubEnv('SUPERONE_CODEX_BINARY', '')
  vi.stubEnv('SUPERONE_CODEX_NPM_VERSION', '')
})

afterEach(async () => {
  await runtime?.stop()
  runtime = null
  vi.unstubAllEnvs()
  rmSync(dir, { recursive: true, force: true })
})

/** An installed managed Codex version, so aligning to it needs no download. */
function placeCodex(version: string): string {
  const root = join(harnessHome, 'codex', 'versions', version)
  const command = join(root, 'bin', 'codex')
  mkdirSync(join(root, 'bin'), { recursive: true })
  writeFileSync(command, '#!/bin/sh\nexit 0\n')
  chmodSync(command, 0o755)
  writeFileSync(join(root, 'install-meta.json'), JSON.stringify({ runtimeVersion: version }))
  return command
}

describe('node start', () => {
  it('moves an enabled Codex runtime to the version this CLI pins', async () => {
    const nodeHome = join(dir, 'node')
    mkdirSync(nodeHome)
    const db = openNodeDatabase(nodePaths(nodeHome).stateDb)
    new HarnessManager(db).update('codex', {
      enabled: true,
      state: 'ready',
      command: placeCodex(OLD),
      runtimeVersion: OLD,
    })
    db.close()
    const pinned = placeCodex(PIN)

    runtime = await startNodeRuntime({ nodeHome, bindHost: '127.0.0.1', bindPort: 0 })

    await vi.waitFor(() => {
      expect(runtime!.harnesses.get('codex')).toMatchObject({
        enabled: true,
        state: 'ready',
        command: pinned,
        runtimeVersion: PIN,
      })
    })
  })
})

describe('alignManagedHarnesses', () => {
  function boot(install: HarnessKernelDeps['installer']['install']) {
    const db = openNodeDatabase(join(dir, 'state.sqlite'))
    const manager = new HarnessManager(db)
    const deps = { home: { root: harnessHome }, installer: { install } } as HarnessKernelDeps
    return { db, manager, deps }
  }

  it('leaves disabled, pinned and user-provided runtimes alone', async () => {
    const install = vi.fn()
    const { db, manager, deps } = boot(install)
    for (const row of [
      { enabled: false, command: placeCodex(OLD) },
      { enabled: true, command: placeCodex(PIN) },
      { enabled: true, command: '/usr/local/bin/codex' },
    ]) {
      const before = manager.update('codex', { ...row, state: 'ready' })
      await alignManagedHarnesses(manager, deps)
      expect(manager.get('codex')).toEqual(before)
    }
    expect(install).not.toHaveBeenCalled()
    db.close()
  })

  it('keeps the installed runtime when the pin cannot be fetched', async () => {
    const warn = vi.fn()
    const { db, manager, deps } = boot(async () => {
      throw new Error('offline')
    })
    const before = manager.update('codex', {
      enabled: true,
      state: 'ready',
      command: placeCodex(OLD),
      runtimeVersion: OLD,
    })

    await alignManagedHarnesses(manager, deps, { warn })

    expect(manager.get('codex')).toEqual(before)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('offline'))
    db.close()
  })

  it('does not re-enable a harness disabled during the download', async () => {
    const { db, manager, deps } = boot(async () => {
      manager.disable('codex')
      return { command: placeCodex(PIN), runtimeVersion: PIN, source: 'npm-tarball' }
    })
    manager.update('codex', { enabled: true, state: 'ready', command: placeCodex(OLD) })

    await alignManagedHarnesses(manager, deps)

    expect(manager.get('codex')).toMatchObject({ enabled: false, state: 'disabled' })
    db.close()
  })
})
