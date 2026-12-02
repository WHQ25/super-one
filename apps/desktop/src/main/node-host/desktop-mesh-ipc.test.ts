import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ userData: '' }))
vi.mock('electron', () => ({ app: { getPath: () => state.userData } }))
vi.mock('../app-settings-service', () => ({ readAppSettings: () => ({ experimentalMeshEnabled: true }) }))
vi.mock('./desktop-roster-keystore', () => ({ installDesktopMeshHooks: () => {} }))
vi.mock('./node-host-controller', () => ({
  currentDesktopDomain: () => null,
  ensureNodeHost: async () => {},
  reconcileNodeHost: async () => {},
}))

import { createMesh, meshStatus } from '@superone/runtime/mesh/store'
import { joinDesktopMesh } from './desktop-mesh-ipc'
import { desktopNodeHostPaths } from './paths'

beforeEach(() => {
  state.userData = mkdtempSync(join(tmpdir(), 'desktop-mesh-ipc-'))
})
afterEach(() => rmSync(state.userData, { recursive: true, force: true }))

describe('joining another mesh from the desktop', () => {
  it('keeps the current mesh, its roster and its roster key when the join fails', async () => {
    const nodeHome = desktopNodeHostPaths(state.userData).nodeHome
    createMesh(nodeHome, { name: 'desk', kind: 'desktop' })
    const before = meshStatus(nodeHome)
    const rosterKey = join(nodeHome, 'secrets', 'roster.key')
    expect(existsSync(rosterKey)).toBe(true)

    await expect(joinDesktopMesh({ inviteUrl: 'superone://mesh?channel=room' })).rejects.toThrow()
    await expect(joinDesktopMesh({ relayUrl: 'ws://127.0.0.1:9', channelId: 'room', tempKeyHex: 'ab'.repeat(32), meshId: '11'.repeat(32), code: '12' }))
      .rejects.toThrow(/six digits/)

    expect(meshStatus(nodeHome)).toEqual(before)
    expect(existsSync(rosterKey)).toBe(true)
  })
})
