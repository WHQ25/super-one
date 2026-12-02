import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, rmSync, writeFileSync, chmodSync } from 'node:fs'
import { tmpdir, homedir } from 'node:os'
import { join } from 'node:path'
import { NODE_HARNESS_IDS } from '@superone/shared/environment/harness-installation'

const harnessHome = { current: '' as string }
let testDb: Database.Database | null = null

vi.mock('../logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

vi.mock('../db/database', () => ({
  getDb: () => {
    if (!testDb) {
      testDb = new Database(':memory:')
      testDb.exec(`
        CREATE TABLE harness_installations (
          harness_id TEXT PRIMARY KEY NOT NULL,
          enabled INTEGER NOT NULL DEFAULT 0,
          state TEXT NOT NULL DEFAULT 'disabled',
          runtime_version TEXT,
          command TEXT,
          config_json TEXT,
          secret_ref TEXT,
          diagnostic_code TEXT,
          diagnostic_message TEXT,
          last_probed_at INTEGER,
          updated_at INTEGER NOT NULL
        );
      `)
    }
    return testDb
  },
}))

vi.mock('../providers/credential-store', () => ({
  getBinding: vi.fn(() => undefined),
  listCredentials: vi.fn(() => []),
  getCredentialDecrypted: vi.fn(() => undefined),
}))

vi.mock('./home', () => ({
  resolveHarnessHomeRoot: () => harnessHome.current,
}))

vi.mock('../claude/claude-binary', () => ({
  resolveSdkClaudeBinary: vi.fn(() => undefined),
}))

vi.mock('../codex/app-server-connection', () => ({
  findSystemCodexCli: vi.fn(() => null),
  resolveCodexNativeBinary: vi.fn(() => null),
  resolveCodexPlatformPackage: vi.fn(() => null),
  hasCodexPlatformPackage: vi.fn(() => false),
}))

vi.mock('electron', () => ({
  app: { getVersion: () => '0.52.0-test', getPath: () => tmpdir() },
}))

const {
  getHarnessManager,
  resetHarnessManagerForTests,
  enableDesktopHarness,
  disableDesktopHarness,
  listHarnessInstallations,
} = await import('./service')
const {
  resolveHarnessRuntime,
  tryResolveHarnessRuntime,
  assertExternalCliCompatible,
  assertExternalCliVersionCompatible,
  HarnessNotReadyError,
  isHarnessNotReadyError,
} = await import('./resolve-runtime')

function resetDb(): void {
  testDb?.close()
  testDb = null
  resetHarnessManagerForTests()
}

describe('resolveHarnessRuntime', () => {
  let home: string

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'so-rt-'))
    harnessHome.current = home
    resetDb()
    delete process.env.SUPERONE_CLAUDE_BINARY
  })

  afterEach(() => {
    rmSync(home, { recursive: true, force: true })
    resetDb()
  })

  it('throws HarnessNotReadyError when nothing is installed', () => {
    expect(() => resolveHarnessRuntime('claude')).toThrow(HarnessNotReadyError)
    try {
      resolveHarnessRuntime('claude')
    } catch (err) {
      expect(isHarnessNotReadyError(err)).toBe(true)
      if (err instanceof HarnessNotReadyError) {
        expect(err.harnessId).toBe('claude')
        expect(err.enabled).toBe(false)
      }
    }
  })

  it('resolves after enable pins an existing binary via env', async () => {
    const bin = join(home, 'fake-claude')
    writeFileSync(bin, '#!/bin/sh\n', { mode: 0o755 })
    process.env.SUPERONE_CLAUDE_BINARY = bin

    const status = await enableDesktopHarness({ harnessId: 'claude' })
    expect(status.enabled).toBe(true)
    expect(status.command).toBe(bin)

    const resolved = resolveHarnessRuntime('claude')
    expect(resolved).toBe(bin)
  })

  it('enables the in-process DeepSeek harness without mutating Grok', async () => {
    const status = await enableDesktopHarness({ harnessId: 'dsh' })

    expect(status).toMatchObject({
      id: 'dsh',
      enabled: true,
      state: 'needs_auth',
    })
    expect(getHarnessManager().get('acp-grok')).toMatchObject({
      enabled: false,
      state: 'disabled',
    })
  })

  // Disabling a harness keeps its binary on disk so re-enabling stays instant,
  // but it must stop resolving: sessions on a disabled harness are read-only,
  // and that has to hold for mobile / automation turns too — not just for the
  // desktop composer, which is only a UI guard.
  it('stops resolving once disabled, without deleting the binary', async () => {
    const bin = join(home, 'fake-claude')
    writeFileSync(bin, '#!/bin/sh\n', { mode: 0o755 })
    process.env.SUPERONE_CLAUDE_BINARY = bin

    await enableDesktopHarness({ harnessId: 'claude' })
    expect(resolveHarnessRuntime('claude')).toBe(bin)

    disableDesktopHarness('claude')

    expect(existsSync(bin)).toBe(true)
    expect(() => resolveHarnessRuntime('claude')).toThrow(HarnessNotReadyError)
    expect(tryResolveHarnessRuntime('claude')).toBeNull()
  })

  it('manager ensures harness_installations rows exist', () => {
    const m = getHarnessManager()
    const list = m.list()
    expect(list.map((h) => h.id).sort()).toEqual([...NODE_HARNESS_IDS].sort())
    expect(list.every((h) => h.enabled === false && h.state === 'disabled')).toBe(true)
  })
})


describe('Grok settings and launch resolution', () => {
  afterEach(() => { resetDb(); vi.unstubAllEnvs() })
  it('migrates a missing legacy version without losing custom arguments', () => {
    const dir = mkdtempSync(join(tmpdir(), 'grok-repair-'))
    try {
      const binary = join(dir, 'grok')
      writeFileSync(binary, '#!/bin/sh\nexit 0\n'); chmodSync(binary, 0o755)
      vi.stubEnv('PATH', dir); vi.stubEnv('SUPERONE_ACP_BINARY', '')
      const old = join(homedir(), '.grok', 'bin', 'grok-0.0.0-superone-missing-test')
      expect(existsSync(old)).toBe(false)
      const manager = getHarnessManager()
      manager.update('acp-grok', { enabled: true, state: 'ready', command: old, configJson: JSON.stringify({ command: old, args: ['agent', 'stdio', '--custom'], usesDefaultArgs: false }) })
      expect(listHarnessInstallations().find((row) => row.id === 'acp-grok')?.command).toBe(binary)
      expect(manager.getExternalLaunchConfig('acp-grok')).toEqual({ commandSource: 'path', command: binary, args: ['agent', 'stdio', '--custom'], usesDefaultArgs: false })
      manager.update('acp-grok', { command: join(dir, 'missing-custom'), configJson: '{}' })
      for (let i = 0; i < 2; i++) expect(listHarnessInstallations().find((row) => row.id === 'acp-grok')).toMatchObject({ state: 'missing', command: undefined })
      expect(manager.get('acp-grok').command).toBe(join(dir, 'missing-custom'))
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  it('refreshes the displayed command and shares it with login/chat launch', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'grok-catalog-'))
    try {
      const binary = join(dir, 'grok')
      writeFileSync(binary, '#!/bin/sh\nexit 0\n'); chmodSync(binary, 0o755)
      vi.stubEnv('PATH', dir); vi.stubEnv('SUPERONE_ACP_BINARY', '')
      const manager = getHarnessManager()
      manager.update('acp-grok', { enabled: true, state: 'ready', command: '/old/grok', runtimeVersion: '1.0.13', configJson: JSON.stringify({ commandSource: 'path', args: ['agent', 'stdio'] }) })
      const { resolveDesktopGrokLaunch } = await import('./grok-launch')
      expect(listHarnessInstallations().find((row) => row.id === 'acp-grok')).toMatchObject({ command: binary, state: 'ready' })
      expect(manager.get('acp-grok').runtimeVersion).toBeUndefined()
      expect(resolveDesktopGrokLaunch()).toMatchObject({ command: binary, args: ['agent', 'stdio'] })
      const override = join(dir, 'pinned')
      writeFileSync(override, '#!/bin/sh\nexit 0\n'); chmodSync(override, 0o755)
      vi.stubEnv('SUPERONE_ACP_BINARY', override)
      expect(listHarnessInstallations().find((row) => row.id === 'acp-grok')?.command).toBe(override)
      expect(resolveDesktopGrokLaunch()?.command).toBe(override)
      expect(manager.get('acp-grok').command).toBe(binary)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  it('throws HarnessNotReadyError when external CLI binary or reported version is below minimum', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ext-cli-compat-'))
    try {
      const oldAgy = join(dir, 'agy')
      writeFileSync(oldAgy, '#!/bin/sh\necho "agy 1.5.10"\n')
      chmodSync(oldAgy, 0o755)
      expect(() => assertExternalCliCompatible('acp-antigravity', oldAgy)).toThrow(HarnessNotReadyError)
      try {
        assertExternalCliCompatible('acp-antigravity', oldAgy)
      } catch (err) {
        expect(err).toBeInstanceOf(HarnessNotReadyError)
        if (err instanceof HarnessNotReadyError) {
          expect(err.harnessId).toBe('acp-antigravity')
          expect(err.state).toBe('incompatible')
          expect(err.message).toContain('1.5.16')
        }
      }

      expect(() => assertExternalCliVersionCompatible('acp-antigravity', '1.5.15')).toThrow(HarnessNotReadyError)
      expect(() => assertExternalCliVersionCompatible('acp-antigravity', '1.5.16')).not.toThrow()
      expect(() => assertExternalCliVersionCompatible('acp-grok', '1.0.91')).toThrow(HarnessNotReadyError)
      expect(() => assertExternalCliVersionCompatible('acp-grok', '1.0.92')).not.toThrow()
      expect(() => assertExternalCliVersionCompatible('opencode', '1.9.9')).toThrow(HarnessNotReadyError)
      expect(() => assertExternalCliVersionCompatible('opencode', '2.0.0')).not.toThrow()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
