import { describe, expect, it, vi } from 'vitest'
import { HOST_ACTION_BOT_DESCRIPTORS, HOST_ACTION_BOT_NOTIFY_DESCRIPTORS } from '@superone/shared/environment/host-action-bot-descriptors'

vi.mock('../bots/bot-service', () => ({
  getBotService: () => ({ isEnabled: () => true, sessionBot: () => ({ bot: { id: 'main', isMain: true }, role: 'home' }) }),
}))

import { registerBotSessionTools, registerBotTools } from './bot-tool-registration'

describe('bot tool registration', () => {
  it('registers every field its JSON schema describes, so no harness loses an argument', () => {
    const registered = new Map<string, string[]>()
    const server = { registerTool: (name: string, config: { inputSchema: Record<string, unknown> }) => registered.set(name, Object.keys(config.inputSchema).sort()) }
    registerBotTools(server as never, { sessionId: 's' } as never)
    registerBotSessionTools(server as never, { sessionId: 's' } as never)
    const described = [...HOST_ACTION_BOT_DESCRIPTORS, ...HOST_ACTION_BOT_NOTIFY_DESCRIPTORS]
    expect([...registered.keys()].sort()).toEqual(described.map((tool) => tool.name).sort())
    for (const tool of described) {
      const properties = (tool.inputSchema as { properties: Record<string, unknown> }).properties
      expect(registered.get(tool.name), tool.name).toEqual(Object.keys(properties).sort())
    }
  })
})
