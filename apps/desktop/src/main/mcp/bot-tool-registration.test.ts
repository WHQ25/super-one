import { describe, expect, it, vi } from 'vitest'
import { HOST_ACTION_BOT_DESCRIPTORS, HOST_ACTION_BOT_HOME_DESCRIPTORS, HOST_ACTION_BOT_NOTIFY_DESCRIPTORS } from '@superone/shared/environment/host-action-bot-descriptors'

const sessionBotMock = vi.fn((sessionId: string) => {
  if (sessionId === 'work-home') return { bot: { id: 'main', isMain: true, homePath: '/bots/main' }, role: 'work' }
  if (sessionId === 'work-checkout') return { bot: { id: 'main', isMain: true, homePath: '/bots/main' }, role: 'work' }
  return { bot: { id: 'main', isMain: true, homePath: '/bots/main' }, role: 'home' }
})

vi.mock('../bots/bot-service', () => ({
  getBotService: () => ({ isEnabled: () => true, sessionBot: (sessionId: string) => sessionBotMock(sessionId) }),
}))

import { registerBotSessionTools, registerBotTools } from './bot-tool-registration'

describe('bot tool registration', () => {
  it('registers every field its JSON schema describes, so no harness loses an argument', () => {
    const registered = new Map<string, string[]>()
    const server = { registerTool: (name: string, config: { inputSchema: Record<string, unknown> }) => registered.set(name, Object.keys(config.inputSchema).sort()) }
    registerBotTools(server as never, { sessionId: 's' } as never)
    registerBotSessionTools(server as never, { sessionId: 's' } as never)
    const described = [...HOST_ACTION_BOT_DESCRIPTORS, ...HOST_ACTION_BOT_HOME_DESCRIPTORS, ...HOST_ACTION_BOT_NOTIFY_DESCRIPTORS]
    expect([...registered.keys()].sort()).toEqual(described.map((tool) => tool.name).sort())
    for (const tool of described) {
      const properties = (tool.inputSchema as { properties: Record<string, unknown> }).properties
      expect(registered.get(tool.name), tool.name).toEqual(Object.keys(properties).sort())
    }
  })

  it('registers only bot_action and bot_behavior for BOT_HOME work sessions and none for checkout work sessions', () => {
    const homeWorkRegistered: string[] = []
    const homeWorkServer = { registerTool: (name: string) => homeWorkRegistered.push(name) }
    registerBotSessionTools(homeWorkServer as never, {
      sessionId: 'work-home',
      sessionHost: { getSession: () => ({ projectPath: '/bots/main' }) },
    } as never)
    expect(homeWorkRegistered.sort()).toEqual(['bot_action', 'bot_behavior'])

    const checkoutRegistered: string[] = []
    const checkoutServer = { registerTool: (name: string) => checkoutRegistered.push(name) }
    registerBotSessionTools(checkoutServer as never, {
      sessionId: 'work-checkout',
      sessionHost: { getSession: () => ({ projectPath: '/bots/main/projects/repo/wt' }) },
    } as never)
    expect(checkoutRegistered).toEqual([])
  })
})
