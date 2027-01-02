import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ userData: '' }))
vi.mock('electron', () => ({ app: { getPath: () => state.userData } }))
vi.mock('../app-settings-service', () => ({ readAppSettings: () => ({ experimentalMeshEnabled: true }) }))
vi.mock('../i18n', () => ({ t: (key: string) => key }))
vi.mock('./desktop-roster-keystore', () => ({ installDesktopMeshHooks: () => {} }))
vi.mock('./node-host-controller', () => ({
  currentDesktopDomain: () => null,
  ensureNodeHost: async () => {},
  reconcileNodeHost: async () => {},
}))

import { createMesh, leavePersonalMesh, meshHomeById, meshStatus } from '@superone/runtime/mesh/store'
import {
  configureMeshLanBridge,
  createDesktopMesh,
  forgetDesktopMeshProfile,
  getDesktopMeshDevicesView,
  joinDesktopMesh,
  leaveDesktopMesh,
  selectDesktopMesh,
  setDesktopMeshWorker,
  switchDesktopMeshProfile,
} from './desktop-mesh-ipc'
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

describe('several meshes on the desktop', () => {
  it('creates personal meshes next to the one it is in, and shows the one picked', async () => {
    const nodeHome = desktopNodeHostPaths(state.userData).nodeHome
    createMesh(nodeHome, { name: 'desk', kind: 'desktop' })
    const managed = meshStatus(nodeHome).meshId!

    const home = await createDesktopMesh('Home')
    const studio = await createDesktopMesh('Studio')
    expect(home).toMatchObject({ inMesh: true, meshType: 'personal', meshName: 'Home', isAdmin: true })
    expect(studio.meshes?.map((mesh) => [mesh.type, mesh.left])).toEqual([['managed', false], ['personal', false], ['personal', false]])
    expect(getDesktopMeshDevicesView().meshName).toBe('Studio')
    expect(selectDesktopMesh(home.meshId!).meshName).toBe('Home')
    expect(selectDesktopMesh(managed)).toMatchObject({ meshId: managed, meshType: 'managed' })
    expect(meshStatus(nodeHome).inMesh).toBe(true)
  })

  it('changes no other mesh when the one shown is gone', async () => {
    const home = await createDesktopMesh('Home')
    const studio = await createDesktopMesh('Studio')
    const nodeHome = desktopNodeHostPaths(state.userData).nodeHome
    // Left behind the page's back, as another process does.
    leavePersonalMesh(meshHomeById(nodeHome, studio.meshId)!)
    expect(() => setDesktopMeshWorker(false)).toThrow('no longer in the mesh shown')
    expect(getDesktopMeshDevicesView()).toMatchObject({ meshId: home.meshId })
    expect(getDesktopMeshDevicesView().roster.find((device) => device.entry)?.worker).toBe(true)
    setDesktopMeshWorker(false)
    expect(getDesktopMeshDevicesView().roster.find((device) => device.entry)?.worker).toBe(false)
  })

  it('records the configured relay route when creating a personal mesh', async () => {
    configureMeshLanBridge({
      getLanEndpoints: () => [],
      getRelayUrl: () => 'https://relay.super-one.dev/',
      registerLanPair: () => () => {},
    })
    try {
      const nodeHome = desktopNodeHostPaths(state.userData).nodeHome
      const created = await createDesktopMesh('Home')
      const home = meshHomeById(nodeHome, created.meshId)!
      expect(meshStatus(home).members?.[0]?.routes).toEqual([{ url: 'wss://relay.super-one.dev' }])
    } finally {
      configureMeshLanBridge({
        getLanEndpoints: () => [],
        registerLanPair: () => () => {},
      })
    }
  })

  it('changes, leaves, returns to and forgets only the mesh shown', async () => {
    const home = await createDesktopMesh('Home')
    const studio = await createDesktopMesh('Studio')
    const worker = (meshId: string) => selectDesktopMesh(meshId).roster.find((device) => device.entry)?.worker
    selectDesktopMesh(studio.meshId!)
    setDesktopMeshWorker(false)
    expect([worker(home.meshId!), worker(studio.meshId!)]).toEqual([true, false])

    const left = await leaveDesktopMesh()
    expect(left.meshId).toBe(home.meshId)
    expect(left.meshes?.find((mesh) => mesh.meshId === studio.meshId)?.left).toBe(true)

    await switchDesktopMeshProfile(studio.meshId!)
    expect(getDesktopMeshDevicesView().meshId).toBe(studio.meshId)
    expect(worker(studio.meshId!)).toBe(false)

    await leaveDesktopMesh()
    const after = await forgetDesktopMeshProfile(studio.meshId!)
    expect(after.meshes?.map((mesh) => mesh.meshId)).toEqual([home.meshId])
  })
})
