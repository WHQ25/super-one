import { afterEach, describe, expect, it, vi } from 'vitest'
import type { NodeAgentSettings, OfferedCapability } from '@superone/shared/environment'
import { resetMeshOfferNoticesForTests, watchMeshOffers } from '@superone/runtime/mesh/grant-watch'
import { createPersonalMesh } from '@superone/runtime/mesh/store'
import { connectPhone, phoneDomain } from './phone-endpoint-test-fixtures'
import { getActiveMeshDomain } from './mesh-domain-ref'
import { desktopHostProbes, type DeviceRuntimeDetectors } from './desktop-host-probes'

vi.mock('../logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() } }))

/** Members reach `device` through `invocation.wake`, which a desktop serves with the mesh setting on. */
const meshOn = { agentSettings: () => ({ experimentalMeshEnabled: true }) as NodeAgentSettings }

function detectors(found: { xcode: boolean; adb: boolean }) {
  return {
    xcode: vi.fn(async () => found.xcode),
    adb: vi.fn(async () => found.adb),
  } satisfies DeviceRuntimeDetectors
}

describe('desktopHostProbes', () => {
  it('reads the device tooling once, off the caller, and tells when it finds some', async () => {
    const detect = detectors({ xcode: true, adb: false })
    const changed = vi.fn()
    const probes = desktopHostProbes({ changed, meshEnabled: () => true, detect })

    expect(probes()).toMatchObject({ xcode: false, adb: false })
    await vi.waitFor(() => expect(probes()).toMatchObject({ xcode: true, adb: false }))
    for (let i = 0; i < 5; i++) probes()

    expect(detect.xcode).toHaveBeenCalledTimes(1)
    expect(detect.adb).toHaveBeenCalledTimes(1)
    expect(changed).toHaveBeenCalledTimes(1)
  })

  it('looks for nothing while the mesh is off', async () => {
    let mesh = false
    const detect = detectors({ xcode: true, adb: true })
    const probes = desktopHostProbes({ changed: vi.fn(), meshEnabled: () => mesh, detect })
    probes()
    probes()
    expect(detect.xcode).not.toHaveBeenCalled()
    expect(detect.adb).not.toHaveBeenCalled()

    mesh = true
    probes()
    await vi.waitFor(() => expect(probes()).toMatchObject({ xcode: true, adb: true }))
  })

  it('says nothing when it finds none, and claims none when a detector fails', async () => {
    const changed = vi.fn()
    const probes = desktopHostProbes({
      changed,
      meshEnabled: () => true,
      detect: { xcode: vi.fn(async () => { throw new Error('xcrun missing') }), adb: vi.fn(async () => false) },
    })
    probes()
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(probes()).toMatchObject({ xcode: false, adb: false })
    expect(changed).not.toHaveBeenCalled()
  })

  it('looks for an Xcode installed later, at most once in a while', async () => {
    let now = 0
    const found = { xcode: false, adb: false }
    const detect = detectors(found)
    const changed = vi.fn()
    const probes = desktopHostProbes({ changed, meshEnabled: () => true, detect, now: () => now })
    probes()
    await vi.waitFor(() => expect(detect.xcode).toHaveBeenCalledTimes(1))

    found.xcode = true
    now += 1_000
    probes()
    expect(detect.xcode).toHaveBeenCalledTimes(1)

    now += 10 * 60_000
    probes()
    await vi.waitFor(() => expect(probes().xcode).toBe(true))
    expect(detect.xcode).toHaveBeenCalledTimes(2)
    // The Android manager reads its SDK once; the probe follows it.
    expect(detect.adb).toHaveBeenCalledTimes(1)
    expect(changed).toHaveBeenCalledTimes(1)
  })
})

describe('desktop domain offers', () => {
  const cleanup: Array<() => void> = []
  afterEach(() => {
    resetMeshOfferNoticesForTests()
    for (const step of cleanup.splice(0).reverse()) step()
  })

  it('offers device once the probe finds Xcode, and tells members', async () => {
    const { domain } = phoneDomain(cleanup, { ...meshOn, deviceRuntimes: detectors({ xcode: true, adb: false }) })
    const changed = vi.fn()
    cleanup.push(watchMeshOffers(domain.nodeHome, changed))
    const changedInPersonal = vi.fn()
    cleanup.push(watchMeshOffers(createPersonalMesh(domain.nodeHome, { meshName: 'Home' }).home, changedInPersonal))
    const offered = () => getActiveMeshDomain()!.offered!()

    expect(offered()).not.toContain('device')
    await vi.waitFor(() => expect(offered()).toContain('device'))
    expect(changed).toHaveBeenCalledTimes(1)
    expect(changedInPersonal).toHaveBeenCalledTimes(1)

    const phone = await connectPhone(domain)
    cleanup.push(() => phone.close())
    const descriptor = await phone.rpc<{ capabilities: { offered: OfferedCapability[] } }>('environment.descriptor')
    expect(descriptor.capabilities.offered.find((row) => row.id === 'device'))
      .toEqual({ id: 'device', state: 'available', attributes: { deviceKinds: ['ios-simulator'] } })
  })

  it('keeps device unavailable without simulator or Android tooling', async () => {
    const { domain } = phoneDomain(cleanup, { ...meshOn, deviceRuntimes: detectors({ xcode: false, adb: false }) })
    const phone = await connectPhone(domain)
    cleanup.push(() => phone.close())
    getActiveMeshDomain()!.offered!()
    await new Promise((resolve) => setTimeout(resolve, 0))

    const descriptor = await phone.rpc<{ capabilities: { offered: OfferedCapability[] } }>('environment.descriptor')
    expect(descriptor.capabilities.offered.find((row) => row.id === 'device'))
      .toEqual({ id: 'device', state: 'unavailable', reason: 'no device runtime' })
  })
})
