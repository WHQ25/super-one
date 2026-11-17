import { describe, expect, it } from 'vitest'
import { HOST_ACTION_BROWSER_DESCRIPTORS } from '@superone/shared/environment/host-action-browser-descriptors'
import { HOST_ACTION_COMPUTER_DESCRIPTORS } from '@superone/shared/environment/host-action-computer-descriptors'
import { HOST_ACTION_DEVICE_DESCRIPTORS } from '@superone/shared/environment/host-action-device-descriptors'
import { HOST_ACTION_TERMINAL_DESCRIPTORS } from '@superone/shared/environment/host-action-terminal-descriptors'
import { MESH_ENVIRONMENT_ID_SCHEMA } from '@superone/shared/environment/mesh-tool-schema'
import { advertisedHostTools } from './target'

function schemaOf(descriptors: readonly { name: string; inputSchema: Record<string, unknown> }[], name: string) {
  const tool = descriptors.find((descriptor) => descriptor.name === name)
  if (!tool) throw new Error(`missing ${name}`)
  return tool
}

describe('mesh tool advertisements', () => {
  it('keeps environmentId on capability tools and lists a tool the host lacks only when a member grants it', () => {
    const browser = schemaOf(HOST_ACTION_BROWSER_DESCRIPTORS, 'browser_snapshot')
    const computer = schemaOf(HOST_ACTION_COMPUTER_DESCRIPTORS, 'computer_act')
    const terminal = schemaOf(HOST_ACTION_TERMINAL_DESCRIPTORS, 'terminal_tabs')
    const release = schemaOf(HOST_ACTION_DEVICE_DESCRIPTORS, 'device_release')
    expect((browser.inputSchema.properties as Record<string, unknown>).environmentId).toEqual(MESH_ENVIRONMENT_ID_SCHEMA)
    expect((computer.inputSchema.properties as Record<string, unknown>).environmentId).toEqual(MESH_ENVIRONMENT_ID_SCHEMA)
    expect((terminal.inputSchema.properties as Record<string, unknown>).environmentId).toEqual(MESH_ENVIRONMENT_ID_SCHEMA)
    expect(release.inputSchema.required).toEqual(['description'])
    expect((release.inputSchema.properties as Record<string, unknown>).environmentId).toEqual(MESH_ENVIRONMENT_ID_SCHEMA)

    const listed = advertisedHostTools([browser, computer, terminal], {
      hostOffers: ['terminal'],
      members: [{ id: 'phone', offers: ['browser'], grantsHost: true }],
    })
    expect(listed.map((tool) => tool.name)).toEqual(['browser_snapshot', 'terminal_tabs'])
    expect(listed[0]?.description).toContain('environmentId is required')
    expect(listed[1]?.description).not.toContain('environmentId is required')
    expect(advertisedHostTools([browser, computer]).map((tool) => tool.name)).toEqual(['browser_snapshot', 'computer_act'])
  })
})
