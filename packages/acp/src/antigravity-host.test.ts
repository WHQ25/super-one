import { afterEach, describe, expect, it } from 'vitest'
import { antigravityHost, configureAntigravityHost } from './antigravity-host'

const defaults = { ...antigravityHost() }

afterEach(() => {
  configureAntigravityHost(defaults)
})

describe('antigravity host ports', () => {
  it('never hands out another host\'s ciphertext as a key', () => {
    expect(antigravityHost().decryptSecret('enc:v1:AAAA')).toBe('')
    expect(antigravityHost().decryptSecret('plain-key')).toBe('plain-key')
    expect(antigravityHost().encryptSecret('plain-key')).toBe('plain-key')
  })
})
