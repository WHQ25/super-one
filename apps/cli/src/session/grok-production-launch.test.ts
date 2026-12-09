import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HarnessCatalogReader } from '@superone/runtime/harness'
import { resolveProductionAcpLaunch } from './harness-runners'

const dirs: string[] = []

beforeEach(() => {
  vi.stubEnv('SUPERONE_ANTIGRAVITY_BINARY', undefined)
})

afterEach(() => {
  vi.unstubAllEnvs()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function executable(name = 'grok'): string {
  const dir = mkdtempSync(join(tmpdir(), 'grok-launch-'))
  dirs.push(dir)
  const command = join(dir, name)
  writeFileSync(command, '#!/bin/sh\nexit 0\n')
  chmodSync(command, 0o755)
  return command
}

function catalog(command: string | null, enabled = true, args = ['agent', 'stdio']): HarnessCatalogReader {
  return {
    get: (id) => ({
      id,
      runtimeSource: 'external',
      enabled,
      state: enabled ? 'ready' : 'disabled',
      command: command ?? undefined,
      requiresAuth: false,
    }),
    getExternalLaunchConfig: () => (command ? { command, args } : {}),
  }
}

describe('resolveProductionAcpLaunch', () => {
  it('uses the harness-stored grok binary and default args', () => {
    const command = executable()
    expect(resolveProductionAcpLaunch({ harnesses: catalog(command) })).toEqual({
      binaryPath: command,
      args: ['agent', 'stdio'],
      agentId: 'grok-build',
    })
  })

  it('falls back to the explicit path when the catalog has no grok', () => {
    expect(resolveProductionAcpLaunch({
      harnesses: catalog(null, false),
      acpBinaryPath: '/opt/override',
    })).toEqual({ binaryPath: '/opt/override' })
  })

  it('launches acp-antigravity sessions with the Antigravity CLI, not grok', () => {
    const command = executable('agy')
    expect(resolveProductionAcpLaunch({
      harnessId: 'acp-antigravity',
      harnesses: catalog(command, true, []),
      acpBinaryPath: '/opt/grok',
    })).toEqual({ binaryPath: command, args: ['acp'], agentId: 'antigravity' })
  })

  it('fails closed for acp-antigravity when Antigravity is not enabled', () => {
    expect(resolveProductionAcpLaunch({
      harnessId: 'acp-antigravity',
      harnesses: catalog(executable('agy'), false),
      acpBinaryPath: '/opt/grok',
    })).toEqual({ binaryPath: null })
  })
})
