import { beforeEach, describe, expect, it, vi } from 'vitest'

const dbRows = vi.hoisted(() => ({
  rows: [] as Array<Record<string, unknown>>,
}))

const secretMocks = vi.hoisted(() => ({
  decryptSecret: vi.fn((s: string) => s.replace(/^enc:v1:/, '')),
  decryptSecretAsync: vi.fn(async (s: string) => s.replace(/^enc:v1:/, '')),
  encryptSecret: vi.fn((s: string) => (s ? `enc:v1:${s}` : '')),
  isEncryptedSecret: vi.fn((s: string) => s.startsWith('enc:v1:')),
}))

vi.mock('../crypto/secret-store', () => secretMocks)

vi.mock('../db/database', () => ({
  maskApiKey: (secret: string) => (secret ? `***${secret.slice(-6)}` : ''),
  getDb: () => ({
    prepare: (sql: string) => ({
      all: () => dbRows.rows,
      get: (id?: string) => dbRows.rows.find((row) => row.id === id),
      run: (...args: unknown[]) => {
        if (sql.startsWith('UPDATE credentials')) {
          const id = args[args.length - 1]
          const row = dbRows.rows.find((item) => item.id === id)
          if (row) row.secret = args[1]
          return { changes: row ? 1 : 0 }
        }
        if (sql.startsWith('DELETE FROM credentials')) {
          const before = dbRows.rows.length
          dbRows.rows = dbRows.rows.filter((item) => item.id !== args[0])
          return { changes: before - dbRows.rows.length }
        }
        return { changes: 0 }
      },
    }),
  }),
}))

import {
  clearMaskedSecretCacheForTests,
  deleteCredential,
  listCredentials,
  listCredentialsAsync,
  updateCredential,
} from './credential-store'

function makeRow(id: string, secret: string) {
  return {
    id,
    platform_id: 'openai',
    plan_id: 'api',
    name: `Key ${id}`,
    secret,
    secret_env: '',
    base_url: '',
    overrides_json: '{}',
    endpoints_json: null,
    notes: '',
    sort_order: 0,
  }
}

describe('credential-store masked secret cache', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    clearMaskedSecretCacheForTests()
    dbRows.rows = [makeRow('c1', 'enc:v1:sk-alpha-123456')]
    secretMocks.decryptSecret.mockImplementation((s: string) => s.replace(/^enc:v1:/, ''))
    secretMocks.decryptSecretAsync.mockImplementation(async (s: string) => s.replace(/^enc:v1:/, ''))
  })

  it('decrypts each encrypted credential once asynchronously and serves subsequent reads from cache', async () => {
    const first = await listCredentialsAsync()
    const second = await listCredentialsAsync()
    const third = listCredentials()

    expect(first[0]?.secret).toBe('***123456')
    expect(second[0]?.secret).toBe('***123456')
    expect(third[0]?.secret).toBe('***123456')
    expect(secretMocks.decryptSecretAsync).toHaveBeenCalledTimes(1)
    expect(secretMocks.decryptSecret).not.toHaveBeenCalled()
  })

  it('does not cache empty masks when decryption returns empty', async () => {
    secretMocks.decryptSecretAsync.mockResolvedValueOnce('')

    const locked = await listCredentialsAsync()
    const unlocked = await listCredentialsAsync()

    expect(locked[0]?.secret).toBe('')
    expect(unlocked[0]?.secret).toBe('***123456')
    expect(secretMocks.decryptSecretAsync).toHaveBeenCalledTimes(2)
  })

  it('invalidates cached mask when a credential is updated or deleted', async () => {
    await listCredentialsAsync()
    expect(secretMocks.decryptSecretAsync).toHaveBeenCalledTimes(1)

    updateCredential('c1', { secret: 'sk-beta-999999' })
    const afterUpdate = await listCredentialsAsync()
    expect(afterUpdate[0]?.secret).toBe('***999999')

    deleteCredential('c1')
    expect(await listCredentialsAsync()).toEqual([])
  })
})
