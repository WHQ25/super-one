// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { isBotDmSession } from '@/components/bots/use-active-bot'
import { botFixture } from '@/components/sidebar/bot-fixtures'

const mocks = vi.hoisted(() => ({
  closePanel: vi.fn(),
  openBotHomeTab: vi.fn(),
  openBotSessionTab: vi.fn(),
  setActivityPanelShown: vi.fn(),
  switchToProjectSession: vi.fn(async () => {}),
  switchProject: vi.fn(async () => {}),
}))

vi.mock('@/components/activity/activity-panel-api', () => ({
  botSessionPanelId: (sessionId: string) => `bot-session:${sessionId}`,
  getDockApi: () => ({
    panels: [{ id: 'bot-session:work-1', api: { close: mocks.closePanel } }],
  }),
  openBotHomeTab: mocks.openBotHomeTab,
  openBotSessionTab: mocks.openBotSessionTab,
}))

vi.mock('@/lib/layout-actions', () => ({
  setActivityPanelShown: mocks.setActivityPanelShown,
}))

vi.mock('./app', () => ({
  useAppStore: {
    getState: () => ({ setCurrentFolder: mocks.switchProject }),
  },
}))

vi.mock('./chat', () => ({
  useChatStore: {
    getState: () => ({ switchProject: mocks.switchProject }),
  },
}))

vi.mock('./chat-store/helpers/switch-to-session', () => ({
  switchToProjectSession: mocks.switchToProjectSession,
}))

import {
  maximizeBotWorkSession,
  restoreFromMaximizedBotSession,
  useBotSessionMaximizeStore,
} from './bot-session-maximize'

describe('isBotDmSession', () => {
  it('returns false for plainSession scopes and non-home work sessions', () => {
    const bot = botFixture({ homeSessionId: 'home-1' })
    expect(isBotDmSession(bot, 'home-1')).toBe(true)
    expect(isBotDmSession(bot, 'work-1')).toBe(false)
    expect(isBotDmSession(bot, 'home-1', { plainSession: true })).toBe(false)
    expect(isBotDmSession(botFixture({ homeSessionId: undefined }), 'work-1', { plainSession: true })).toBe(false)
  })
})

describe('bot-session-maximize', () => {
  it('maximizes a bot work session into the main view and restores back to the bot view', async () => {
    await maximizeBotWorkSession({
      botId: 'bot-ci',
      botName: 'CI Watcher',
      homePath: '/bots/ci',
      homeSessionId: 'home-1',
      workProjectPath: '/bots/ci',
      workSessionId: 'work-1',
      workTitle: 'Fix flaky CI',
    })

    expect(mocks.closePanel).toHaveBeenCalledTimes(1)
    expect(mocks.setActivityPanelShown).toHaveBeenCalledWith(false)
    expect(mocks.switchToProjectSession).toHaveBeenCalledWith(expect.any(Function), '/bots/ci', 'work-1')
    expect(useBotSessionMaximizeStore.getState().returnTarget?.workSessionId).toBe('work-1')

    await restoreFromMaximizedBotSession()

    expect(useBotSessionMaximizeStore.getState().returnTarget).toBeNull()
    expect(mocks.switchToProjectSession).toHaveBeenLastCalledWith(expect.any(Function), '/bots/ci', 'home-1')
    expect(mocks.openBotHomeTab).toHaveBeenCalledWith('bot-ci', 'CI Watcher', { reveal: true, activate: false })
    expect(mocks.openBotSessionTab).toHaveBeenCalledWith('/bots/ci', 'work-1', 'Fix flaky CI', { reveal: true, activate: true })
    expect(mocks.setActivityPanelShown).toHaveBeenLastCalledWith(true)
  })
})
