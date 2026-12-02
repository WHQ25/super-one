import { describe, expect, it } from 'vitest'
import { HOST_ACTION_BROWSER_DESCRIPTORS } from '@superone/shared/environment/host-action-browser-descriptors'
import { HOST_ACTION_COMPUTER_DESCRIPTORS } from '@superone/shared/environment/host-action-computer-descriptors'
import { HOST_ACTION_DEVICE_DESCRIPTORS } from '@superone/shared/environment/host-action-device-descriptors'
import { HOST_ACTION_TERMINAL_DESCRIPTORS } from '@superone/shared/environment/host-action-terminal-descriptors'
import { HOST_ACTION_SUPERONE_TOOL_DESCRIPTORS } from '@superone/shared/environment/host-action-superone-descriptors'
import { MESH_ENVIRONMENT_ID_SCHEMA } from '@superone/shared/environment/mesh-tool-schema'
import { advertisedHostTools } from './target'

function schemaOf(descriptors: readonly { name: string; inputSchema: Record<string, unknown> }[], name: string) {
  const tool = descriptors.find((descriptor) => descriptor.name === name)
  if (!tool) throw new Error(`missing ${name}`)
  return tool
}

describe('mesh tool advertisements', () => {
  it('adds environmentId to targeted tools only with a mesh and lists a tool the host lacks only when a member grants it', () => {
    const browser = schemaOf(HOST_ACTION_BROWSER_DESCRIPTORS, 'browser_snapshot')
    const computer = schemaOf(HOST_ACTION_COMPUTER_DESCRIPTORS, 'computer_act')
    const terminal = schemaOf(HOST_ACTION_TERMINAL_DESCRIPTORS, 'terminal_tabs')
    const release = schemaOf(HOST_ACTION_DEVICE_DESCRIPTORS, 'device_release')
    const manual = schemaOf(HOST_ACTION_SUPERONE_TOOL_DESCRIPTORS, 'read_manual')
    for (const tool of [browser, computer, terminal, release, manual]) {
      expect(tool.inputSchema.properties as Record<string, unknown>, tool.name).not.toHaveProperty('environmentId')
    }
    expect(release.inputSchema.required).toEqual(['description'])

    const unchanged = advertisedHostTools([browser, computer, release, manual])
    expect(unchanged).toEqual([browser, computer, release, manual])

    const meshed = advertisedHostTools([browser, computer, release, manual], { hostOffers: ['browser', 'computer', 'device', 'agent'], members: [] })
    for (const tool of meshed.slice(0, 3)) {
      expect((tool.inputSchema.properties as Record<string, unknown>).environmentId, tool.name).toEqual(MESH_ENVIRONMENT_ID_SCHEMA)
    }
    expect(meshed[2]?.inputSchema.required).toEqual(['description'])
    expect(meshed[3]).toBe(manual)

    const listed = advertisedHostTools([browser, computer, terminal], {
      hostOffers: ['agent'],
      members: [{ id: 'phone', offers: ['browser'], grantsHost: true }],
    })
    expect(listed.map((tool) => tool.name)).toEqual(['browser_snapshot', 'terminal_tabs'])
    expect(listed[0]?.description).toContain('environmentId is required')
    expect(listed[1]?.description).not.toContain('environmentId is required')
    expect(advertisedHostTools([browser, computer]).map((tool) => tool.name)).toEqual(['browser_snapshot', 'computer_act'])
  })
})
