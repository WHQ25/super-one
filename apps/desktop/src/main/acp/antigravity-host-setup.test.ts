import { describe, expect, it } from 'vitest'
import { antigravityHost } from '@superone/acp/antigravity-host'
import { resolveAntigravityRoot } from '@superone/acp/antigravity-account-paths'
import { join } from 'node:path'
import { decryptSecret } from '../crypto/secret-store'
import { superoneHome } from '../superone-home'
import './antigravity-host-setup'

describe('antigravity host setup', () => {
  it('binds the shared modules to this app\'s variant home and cipher', () => {
    expect(antigravityHost().superoneHome()).toBe(superoneHome())
    expect(resolveAntigravityRoot()).toBe(join(superoneHome(), 'antigravity'))
    expect(antigravityHost().decryptSecret).toBe(decryptSecret)
  })
})
