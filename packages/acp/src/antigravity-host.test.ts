import { afterEach, describe, expect, it, vi } from 'vitest'
import { antigravityHost, configureAntigravityHost } from './antigravity-host'

const defaults = { ...antigravityHost() }

afterEach(() => {
  configureAntigravityHost(defaults)
  vi.unstubAllEnvs()
})

describe('antigravity host ports', () => {
  it('never hands out another host\'s ciphertext as a key', () => {
    expect(antigravityHost().decryptSecret('enc:v1:AAAA')).toBe('')
    expect(antigravityHost().decryptSecret('plain-key')).toBe('plain-key')
    expect(antigravityHost().encryptSecret('plain-key')).toBe('plain-key')
  })

  it('resolves the SuperOne home by default and uses a bound one', () => {
    vi.stubEnv('SUPERONE_HOME', '/srv/superone')
    expect(antigravityHost().superoneHome()).toBe('/srv/superone')
    configureAntigravityHost({ superoneHome: () => '/bound' })
    expect(antigravityHost().superoneHome()).toBe('/bound')
  })
})
