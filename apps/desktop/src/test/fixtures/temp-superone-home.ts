import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, vi } from 'vitest'

/**
 * Point SUPERONE_HOME at a temp dir for one test file. Shared packages resolve
 * their state there (the Antigravity account store records sign-ins), and
 * vitest.setup clears the variable, so without this they write the real home.
 */
export function withTempSuperoneHome(): void {
  let home = ''
  beforeAll(() => {
    home = mkdtempSync(join(tmpdir(), 'superone-test-home-'))
    vi.stubEnv('SUPERONE_HOME', home)
  })
  afterAll(() => {
    vi.unstubAllEnvs()
    rmSync(home, { recursive: true, force: true })
  })
}
