import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentEvent } from '@superone/shared/agent-types'
import type { DeviceDescriptor } from '@superone/shared/device'
import type { DevicePlatformPort, DeviceReleaseOutcome } from '../device/platform-port'

vi.mock('../mcp/layout-control-tools', () => ({ openedTabNoteFor: async () => ({}) }))

import { clearDeviceControlConfirmsForTests, resolveDeviceControlConfirm } from './control-confirm'
import { DEVICE_GRANTS, type DeviceGrantsPort, type DeviceGrantSubject } from './device-grants'
import { NO_DEVICE_RECENTS } from './device-recents'
import {
  disposeDeviceAgentSession,
  executeDeviceAgentTool,
  listGrantableDevices,
  releaseDeviceFromOwner,
  setDeviceAgentGrants,
  setDeviceAgentGrantsResolver,
  setDeviceAgentHostEventResolver,
  setDeviceAgentPlatformPortsFactory,
  setDeviceAgentRecentsFactory,
} from './index'

function descriptor(id: string, name: string, overrides: Partial<DeviceDescriptor> = {}): DeviceDescriptor {
  return {
    id, name, provider: 'ios-sim', platform: 'ios', kind: 'iphone', kindName: 'iPhone', kindRank: 0, model: name,
    platformVersion: 'iOS 26.4', versionRank: 26_04, running: false, available: true, ...overrides,
  }
}

/** A platform whose devices can be started, bound to a session and given back, with each recorded. */
class Port implements DevicePlatformPort {
  readonly platform = 'ios' as const
  readonly provider = 'ios-sim' as const
  readonly powered: string[] = []
  readonly released: string[] = []

  constructor(private catalog: DeviceDescriptor[]) {}

  private set(deviceId: string, change: Partial<DeviceDescriptor>): DeviceDescriptor | null {
    this.catalog = this.catalog.map((entry) => entry.id === deviceId ? { ...entry, ...change } : entry)
    return this.catalog.find((entry) => entry.id === deviceId) ?? null
  }

  holder(deviceId: string): string | undefined { return this.catalog.find((entry) => entry.id === deviceId)?.boundSessionId }
  async listDevices(): Promise<DeviceDescriptor[]> { return this.catalog }
  async boot(sessionId: string, deviceId: string): Promise<DeviceDescriptor | null> { return this.set(deviceId, { running: true, boundSessionId: sessionId }) }
  async power(deviceId: string): Promise<DeviceDescriptor | null> { this.powered.push(deviceId); return this.set(deviceId, { running: true }) }
  async waitForPreview(): Promise<void> {}
  async release(deviceId: string): Promise<DeviceReleaseOutcome> { this.released.push(deviceId); this.set(deviceId, { boundSessionId: undefined }); return 'detached' }
  controlNote(): string { return 'note' }
  emptyNote(): string { return 'nothing here' }
}

/** One owner's grants, kept in memory. `asks: false` is an owner with no chat on this machine to ask in. */
function ownerGrants(id: string, asks: boolean, granted: string[] = []): DeviceGrantsPort & { written: DeviceGrantSubject[] } {
  const written: DeviceGrantSubject[] = []
  return {
    written,
    isGranted: (deviceId) => granted.includes(deviceId),
    grant: (device) => { written.push(device); granted.push(device.id) },
    owner: { id, name: id, ...(asks ? {} : { ungranted: (device: DeviceGrantSubject) => `${id} was not given ${device.name}; the user adds it in Bot Info.` }) },
  }
}

function text(reply: { content: Array<{ type: string; text?: string }> }): string {
  return reply.content.map((item) => item.text ?? '').join('\n')
}

describe('device grants that are an owner\'s, not the user\'s', () => {
  let port: Port
  let prompts: Array<{ message: string; note?: unknown }>
  let answer: 'once' | 'always' | 'decline'
  let owners: Map<string, DeviceGrantsPort>
  /** The user's own standing grants: `ios:mine` is one the user always allows for their chats. */
  const users: DeviceGrantsPort & { written: DeviceGrantSubject[] } = { written: [], isGranted: (deviceId) => deviceId === 'ios:mine', grant: (device) => { users.written.push(device) } }

  beforeEach(() => {
    port = new Port([descriptor('ios:mine', 'iPhone 16'), descriptor('ios:other', 'iPad Pro')])
    prompts = []
    answer = 'once'
    owners = new Map()
    users.written.length = 0
    setDeviceAgentPlatformPortsFactory(() => [port])
    setDeviceAgentRecentsFactory(() => NO_DEVICE_RECENTS)
    setDeviceAgentGrants(users)
    setDeviceAgentGrantsResolver(async (sessionId) => {
      if (sessionId === 'unknown') throw new Error('Could not ask the node whose session this is.')
      return owners.get(sessionId) ?? null
    })
    setDeviceAgentHostEventResolver(() => (event: AgentEvent) => {
      if (event.type !== 'permission_request') return
      prompts.push({ message: event.request.message ?? '', note: (event.request.input as Record<string, unknown>).note })
      queueMicrotask(() => resolveDeviceControlConfirm(event.request.requestId, answer === 'decline' ? 'decline' : 'accept', answer === 'always'))
    })
  })

  afterEach(() => {
    clearDeviceControlConfirmsForTests()
    for (const sessionId of ['user', 'bot', 'bot-2', 'away']) disposeDeviceAgentSession(sessionId)
    setDeviceAgentGrantsResolver(async () => null)
    setDeviceAgentGrants(DEVICE_GRANTS)
  })

  it('does not let the user\'s standing grant answer for an owner: the owner is asked, by name', async () => {
    // The user's own chat takes the device they always allow without a prompt.
    expect(text(await executeDeviceAgentTool('user', 'device_request_control', { device: 'ios:mine' }))).toContain('"controlled":true')
    expect(prompts).toEqual([])
    await port.release('ios:mine')

    owners.set('bot', ownerGrants('Scout', true))
    expect(text(await executeDeviceAgentTool('bot', 'device_request_control', { device: 'ios:mine' }))).toContain('"controlled":true')
    expect(prompts).toHaveLength(1)
    // The message is what the prompt shows: it names who asks and whose "always" this is.
    expect(prompts[0]!.message).toBe('Let Scout control iPhone 16 (iOS 26.4)? Always allowing covers Scout only.')
    expect(prompts[0]!.note).toBe('Always allowing covers Scout only.')
    expect(port.holder('ios:mine')).toBe('bot')
  })

  it('writes an owner\'s "always" to the owner, where neither the user nor another owner finds it', async () => {
    const scout = ownerGrants('Scout', true)
    owners.set('bot', scout)
    owners.set('bot-2', ownerGrants('Other', true))
    answer = 'always'
    await executeDeviceAgentTool('bot', 'device_request_control', { device: 'ios:other' })
    expect(scout.written.map((device) => device.id)).toEqual(['ios:other'])
    expect(users.written).toEqual([])

    // The user's own chat and another owner are still asked for it.
    answer = 'once'
    await executeDeviceAgentTool('user', 'device_request_control', { device: 'ios:other' })
    await executeDeviceAgentTool('bot-2', 'device_request_control', { device: 'ios:other' })
    expect(prompts).toHaveLength(3)
    // And the owner it was written for is not asked again.
    await executeDeviceAgentTool('bot', 'device_request_control', { device: 'ios:other' })
    expect(prompts).toHaveLength(3)
    expect(port.holder('ios:other')).toBe('bot')
  })

  it('refuses an owner that cannot ask a device it was not given, and hands over one it was, without a prompt', async () => {
    owners.set('away', ownerGrants('Boxed', false, ['ios:other']))
    const refused = await executeDeviceAgentTool('away', 'device_request_control', { device: 'ios:mine' })
    expect(refused.isError).toBe(true)
    expect(text(refused)).toContain('Boxed was not given iPhone 16; the user adds it in Bot Info.')
    expect(port.holder('ios:mine')).toBeUndefined()

    expect(text(await executeDeviceAgentTool('away', 'device_request_control', { device: 'ios:other' }))).toContain('"controlled":true')
    expect(prompts).toEqual([])
    expect(port.holder('ios:other')).toBe('away')
  })

  it('starts a device only for an owner that was given it', async () => {
    owners.set('away', ownerGrants('Boxed', false, ['ios:other']))
    owners.set('bot', ownerGrants('Scout', true))
    const away = await executeDeviceAgentTool('away', 'device_boot', { device: 'ios:mine' })
    expect(away.isError).toBe(true)
    expect(text(away)).toContain('Boxed was not given iPhone 16')
    // An owner that can ask is pointed at the request, which starts the device once the user agrees.
    const here = await executeDeviceAgentTool('bot', 'device_boot', { device: 'ios:mine' })
    expect(here.isError).toBe(true)
    expect(text(here)).toContain('Call device_request_control for it')
    expect(port.powered).toEqual([])

    expect((await executeDeviceAgentTool('away', 'device_boot', { device: 'ios:other' })).isError).toBeFalsy()
    // The user's own chat starts any device, as before.
    expect((await executeDeviceAgentTool('user', 'device_boot', { device: 'ios:mine' })).isError).toBeFalsy()
    expect(port.powered).toEqual(['ios:other', 'ios:mine'])
  })

  it('refuses the call when whose session it is cannot be told', async () => {
    const reply = await executeDeviceAgentTool('unknown', 'device_request_control', { device: 'ios:mine' })
    expect(reply.isError).toBe(true)
    expect(text(reply)).toContain('Could not ask the node whose session this is.')
    expect((await executeDeviceAgentTool('unknown', 'device_boot', { device: 'ios:mine' })).isError).toBe(true)
    expect(prompts).toEqual([])
    expect(port.holder('ios:mine')).toBeUndefined()
    expect(port.powered).toEqual([])
  })

  it('takes a device back from the owner\'s session that holds it, and from no one else\'s', async () => {
    owners.set('away', ownerGrants('Boxed', false, ['ios:other']))
    await executeDeviceAgentTool('away', 'device_request_control', { device: 'ios:other' })
    await executeDeviceAgentTool('user', 'device_request_control', { device: 'ios:mine' })

    // Another owner's take-back, and one for a device the user's chat holds, change nothing.
    await releaseDeviceFromOwner('Scout', 'ios:other')
    await releaseDeviceFromOwner('Boxed', 'ios:mine')
    expect(port.released).toEqual([])

    await releaseDeviceFromOwner('Boxed', 'ios:other')
    expect(port.released).toEqual(['ios:other'])
    expect(port.holder('ios:other')).toBeUndefined()
    expect(port.holder('ios:mine')).toBe('user')
  })

  it('lists the devices that can be handed to someone', async () => {
    port = new Port([descriptor('ios:mine', 'iPhone 16'), descriptor('ios:gone', 'iPhone 12', { available: false })])
    expect((await listGrantableDevices()).map((device) => device.id)).toEqual(['ios:mine'])
  })
})
