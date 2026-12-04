import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const safeStorage = vi.hoisted(() => ({
  isEncryptionAvailable: vi.fn(() => true),
  isAsyncEncryptionAvailable: vi.fn(async () => true),
  encryptString: vi.fn((s: string) => Buffer.from(`enc(${s})`)),
  decryptString: vi.fn((b: Buffer) => b.toString().replace(/^enc\((.*)\)$/, '$1')),
  decryptStringAsync: vi.fn(async (b: Buffer) => ({
    result: b.toString().replace(/^enc\((.*)\)$/, '$1'),
    shouldReEncrypt: false,
  })),
}))
vi.mock('electron', () => ({ safeStorage }))

import { decryptSecret, decryptSecretAsync, encryptSecret, encryptSecretIfAvailable, SecureStorageUnavailableError } from './secret-store'

const platform = process.platform
const setPlatform = (value: string) => Object.defineProperty(process, 'platform', { value })

describe('secret-store', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    safeStorage.isEncryptionAvailable.mockReturnValue(true)
    safeStorage.isAsyncEncryptionAvailable.mockResolvedValue(true)
  })
  afterEach(() => setPlatform(platform))

  it('round-trips through the OS key store', () => {
    const stored = encryptSecret('sk-live')
    expect(stored.startsWith('enc:v1:')).toBe(true)
    expect(decryptSecret(stored)).toBe('sk-live')
  })

  it('refuses to downgrade to plaintext on macOS when the keychain is denied', () => {
    // After the bundle-id migration the first launch may hit a denied keychain
    // prompt. Falling back to plaintext there would re-save every key the
    // user re-enters unprotected, forever — so the write fails loudly instead.
    setPlatform('darwin')
    safeStorage.isEncryptionAvailable.mockReturnValue(false)
    expect(() => encryptSecret('sk-live')).toThrow(SecureStorageUnavailableError)
    // Reads degrade to "empty", never to garbage.
    expect(decryptSecret('enc:v1:AAAA')).toBe('')
  })

  it('still falls back to plaintext where no key store exists at all', () => {
    setPlatform('linux')
    safeStorage.isEncryptionAvailable.mockReturnValue(false)
    expect(encryptSecret('sk-live')).toBe('sk-live')
  })

  it('keeps legacy plaintext as-is when it cannot be upgraded', () => {
    setPlatform('darwin')
    safeStorage.isEncryptionAvailable.mockReturnValue(false)
    expect(encryptSecretIfAvailable('legacy-plain')).toBe('legacy-plain')
    safeStorage.isEncryptionAvailable.mockReturnValue(true)
    expect(encryptSecretIfAvailable('legacy-plain').startsWith('enc:v1:')).toBe(true)
  })

  it('decrypts asynchronously via safeStorage.decryptStringAsync when available', async () => {
    const stored = encryptSecret('sk-async-live')
    await expect(decryptSecretAsync(stored)).resolves.toBe('sk-async-live')
    expect(safeStorage.isAsyncEncryptionAvailable).toHaveBeenCalledTimes(1)
    expect(safeStorage.decryptStringAsync).toHaveBeenCalledTimes(1)
    expect(safeStorage.decryptString).not.toHaveBeenCalled()
  })

  it('returns empty string from decryptSecretAsync when async encryption is unavailable', async () => {
    safeStorage.isAsyncEncryptionAvailable.mockResolvedValueOnce(false)
    await expect(decryptSecretAsync('enc:v1:AAAA')).resolves.toBe('')
    expect(safeStorage.decryptStringAsync).not.toHaveBeenCalled()
  })

  it('passes through empty and plaintext values in decryptSecretAsync without touching safeStorage', async () => {
    await expect(decryptSecretAsync('')).resolves.toBe('')
    await expect(decryptSecretAsync('plain-key')).resolves.toBe('plain-key')
    expect(safeStorage.isAsyncEncryptionAvailable).not.toHaveBeenCalled()
    expect(safeStorage.decryptStringAsync).not.toHaveBeenCalled()
  })
})
