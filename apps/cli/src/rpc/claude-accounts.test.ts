import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { ClaudeAccount } from '@superone/shared/agent-types'

const listNodeClaudeAccounts = vi.hoisted(() => vi.fn(async () => [] as ClaudeAccount[]))
const setNodeDefaultClaudeAccount = vi.hoisted(() => vi.fn(async (_dir: string | null) => {}))

vi.mock('../session/claude-accounts', () => ({
  listNodeClaudeAccounts,
  setNodeDefaultClaudeAccount,
}))

import { dispatchRpc, type RpcContext } from './handlers'
import type { AuthenticatedClient } from '../auth/auth-service'

const dirs: string[] = []

afterEach(() => {
  listNodeClaudeAccounts.mockReset()
  setNodeDefaultClaudeAccount.mockClear()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const account = {
  credentialDir: '/node/a',
  loggedIn: true,
  isDefault: true,
  email: 'node@example.com',
  identityKey: 'node|org',
  orgId: 'org',
  orgName: 'Node',
  subscriptionType: 'max',
  projectsDirectory: null,
} as ClaudeAccount

function client(scopes: AuthenticatedClient['scopes']): AuthenticatedClient {
  return {
    clientSessionId: 'c1',
    deviceId: 'd1',
    scopes,
    pairedAt: Date.now(),
  } as unknown as AuthenticatedClient
}

function ctx(scopes: AuthenticatedClient['scopes']): RpcContext {
  const dir = mkdtempSync(join(tmpdir(), 'claude-accounts-'))
  dirs.push(dir)
  return {
    client: client(scopes),
    settingsConfigPath: join(dir, 'config.json'),
    idempotencyKey: 'test-account-default',
    idempotency: {
      payloadHash: () => 'test',
      runExclusive: async (_client: string, _method: string, _key: string, _hash: string, run: () => Promise<unknown>) => run(),
    },
  } as unknown as RpcContext
}

describe('claude.listAccounts', () => {
  it('returns the node accounts and refuses a client that cannot read the environment', async () => {
    listNodeClaudeAccounts.mockResolvedValue([account])

    const allowed = await dispatchRpc('claude.listAccounts', { force: true }, ctx(['environment:read']))
    expect(listNodeClaudeAccounts).toHaveBeenCalledWith(true)
    expect(allowed.result).toEqual([account])

    const denied = await dispatchRpc('claude.listAccounts', {}, ctx([]))
    expect(denied.error).toMatchObject({ code: 'forbidden' })
  })
})

describe('claude.setDefaultAccount', () => {
  it('requires node admin and accepts the node CLI account without a project', async () => {
    const denied = await dispatchRpc('claude.setDefaultAccount', { credentialDir: null }, ctx(['environment:read']))
    expect(denied.error?.code).toBe('forbidden')
    expect(setNodeDefaultClaudeAccount).not.toHaveBeenCalled()

    const invalid = await dispatchRpc('claude.setDefaultAccount', {}, ctx(['node:admin']))
    expect(invalid.error?.code).toBe('invalid_argument')
    const selected = await dispatchRpc('claude.setDefaultAccount', { credentialDir: null }, ctx(['node:admin']))
    expect(selected.result).toEqual({ ok: true })
    expect(setNodeDefaultClaudeAccount).toHaveBeenCalledWith(null)
  })
})
