import { describe, expect, it } from 'vitest'
import { antigravityHost } from '@superone/acp/antigravity-host'
import { unwatchBashOutput } from '../bash-output-watcher'
import { decryptSecret, encryptSecretIfAvailable } from '../crypto/secret-store'
import './antigravity-host-setup'

describe('antigravity host setup', () => {
  it('binds the shared account store to the safeStorage cipher', () => {
    expect(antigravityHost().decryptSecret).toBe(decryptSecret)
    expect(antigravityHost().encryptSecret).toBe(encryptSecretIfAvailable)
  })

  it('stops the desktop log tail when a background Bash task finishes', () => {
    expect(antigravityHost().stopBashOutputWatch).toBe(unwatchBashOutput)
  })
})
