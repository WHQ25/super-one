import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createMeshChannelAccept } from './channel-accept'
import { createMesh } from './store'

const homes: string[] = []
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true })
})

describe('createMeshChannelAccept admits', () => {
  it('admits a roster member only while the acceptor is on and the member is not held', () => {
    const home = mkdtempSync(join(tmpdir(), 'mesh-admits-'))
    homes.push(home)
    const status = createMesh(home, { name: 'lab' })
    const self = status.members?.[0]
    expect(self?.key).toBeTruthy()
    let enabled = true
    let hold: { suspended: boolean; paused: boolean } | null = null
    const accept = createMeshChannelAccept({
      nodeHome: home,
      privateKeyPem: 'unused',
      enabled: () => enabled,
      hold: () => hold,
    })

    expect(accept.admits(self!.key)).toBe(true)
    expect(accept.admits('missing-member')).toBe(false)
    enabled = false
    expect(accept.admits(self!.key)).toBe(false)
    enabled = true
    hold = { suspended: true, paused: false }
    expect(accept.admits(self!.key)).toBe(false)
    hold = { suspended: false, paused: true }
    expect(accept.admits(self!.key)).toBe(false)
    hold = { suspended: false, paused: false }
    expect(accept.admits(self!.key)).toBe(true)
  })
})
