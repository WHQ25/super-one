import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'

describe('WebView preload shared bridge', () => {
  const guestApiSrc = readFileSync(join(__dirname, '../../../../../packages/shared/src/miniapp-bridge/guest-api.ts'), 'utf-8')
  const preloadSrc = readFileSync(join(__dirname, '../../preload/miniapp-preload.ts'), 'utf-8')

  it('shared guest bridge exports createSuperoneApi', () => {
    expect(guestApiSrc).toContain('export function createSuperoneApi(')
  })

  it('preload imports @superone/shared/miniapp-bridge', () => {
    expect(preloadSrc).toContain("from '@superone/shared/miniapp-bridge'")
    expect(preloadSrc).toContain('createSuperoneApi(transport,')
    expect(preloadSrc).toContain('startSuperoneResize(transport)')
    expect(preloadSrc).toContain('startSuperoneReady(transport)')
    expect(preloadSrc).toContain('installSuperoneMediaProbe(transport)')
  })

  it('keeps node/fs/git APIs out of the preload', () => {
    expect(preloadSrc).not.toContain('readFile')
    expect(preloadSrc).not.toContain('bridgeFsCall')
    expect(preloadSrc).not.toContain('bridgeGitCall')
    expect(preloadSrc).not.toContain('miniapp-node-post-message')
  })
})
