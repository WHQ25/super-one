import { describe, expect, it } from 'vitest'
import { createDesktopBotMethods } from './desktop-bot-methods'
import type { BotService } from '../bots/bot-service'

const client = (scopes: string[]) => ({ client: { clientSessionId: 'phone:1', scopes } }) as never

describe('bots over node RPC', () => {
  const service = {
    isEnabled: () => true,
    list: () => [{ id: 'b1', name: 'CI', avatar: { emoji: '🛠️' }, isMain: false, state: 'idle', unread: 2 }],
    openHome: async (botId: string) => ({ botId, sessionId: 'home-1', projectPath: '/bots/b1' }),
  } as unknown as BotService

  it('lists bots and opens a Home Thread for a phone with the right scopes', async () => {
    const methods = createDesktopBotMethods(() => service)
    expect([...methods.methods].sort()).toEqual([
      'bot.home.attachment',
      'bot.home.cancel',
      'bot.home.launchSuggestion',
      'bot.home.markRead',
      'bot.home.open',
      'bot.home.read',
      'bot.home.reply',
      'bot.home.send',
      'bot.home.stageAttachment',
      'bot.home.subscribe',
      'bots.list',
      'bots.openHome',
    ])
    expect(await methods.dispatch('bots.list', {}, client(['session:read']))).toEqual({ result: { bots: [{ id: 'b1', name: 'CI', emoji: '🛠️', isMain: false, state: 'idle', unread: 2 }] } })
    expect(await methods.dispatch('bots.openHome', { botId: 'b1' }, client(['session:operate']))).toEqual({ result: { botId: 'b1', sessionId: 'home-1', projectPath: '/bots/b1' } })
    expect((await methods.dispatch('bots.openHome', { botId: 'b1' }, client(['session:read'])))).toHaveProperty('error')
  })

  it('shows no bots while the feature is off', async () => {
    const methods = createDesktopBotMethods(() => ({ isEnabled: () => false }) as unknown as BotService)
    expect(await methods.dispatch('bots.list', {}, client(['session:read']))).toEqual({ result: { bots: [] } })
  })
})
