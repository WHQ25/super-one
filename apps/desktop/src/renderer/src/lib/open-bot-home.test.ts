/** @vitest-environment jsdom */

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/stores/app'

const mocks = vi.hoisted(() => ({
  switchToProjectSession: vi.fn(async () => {}),
}))

vi.mock('@/stores/chat-store/helpers/switch-to-session', () => ({
  switchToProjectSession: mocks.switchToProjectSession,
}))

import { openBotInWorkspace } from './open-bot-home'

describe('openBotInWorkspace', () => {
  beforeEach(() => {
    mocks.switchToProjectSession.mockClear()
    useAppStore.setState({
      view: 'settings',
      openRoomId: 'room-1',
      sidebarTab: 'files',
      customSidebarTab: 'custom-1',
      sidebarWorkspace: 'sessions',
      lastBotTarget: null,
      viewingBotId: null,
      botHomeOnlyId: null,
      botHomeThreadErrors: {},
      viewingBotLanding: null,
    })
  })

  it('switches to bot mode, clears room and custom tab, sets lastBotTarget, and opens bot home thread', async () => {
    const openHome = vi.fn().mockResolvedValue({ projectPath: '/bots/ci', sessionId: 'home-1' })
    const previousBots = window.app.bots
    Object.assign(window.app, { bots: { ...previousBots, openHome } })
    try {
      await openBotInWorkspace('bot-ci')

      expect(openHome).toHaveBeenCalledWith('bot-ci')
      const state = useAppStore.getState()
      expect(state.openRoomId).toBeNull()
      expect(state.customSidebarTab).toBeNull()
      expect(state.sidebarTab).toBe('sessions')
      expect(state.sidebarWorkspace).toBe('bots')
      expect(state.lastBotTarget).toEqual({ kind: 'bot', botId: 'bot-ci' })
      expect(state.viewingBotId).toBe('bot-ci')
      expect(state.botHomeOnlyId).toBeNull()
      expect(state.viewingBotLanding).toEqual({ botId: 'bot-ci', projectPath: '/bots/ci', sessionId: 'home-1' })
      expect(state.view).toBe('main')
      expect(mocks.switchToProjectSession).toHaveBeenCalledWith(expect.any(Function), '/bots/ci', 'home-1')
    } finally {
      Object.assign(window.app, { bots: previousBots })
    }
  })

  it('opens the bot panel when the Home Thread cannot start', async () => {
    const openHome = vi.fn().mockRejectedValue(new Error('boom'))
    const previousBots = window.app.bots
    Object.assign(window.app, { bots: { ...previousBots, openHome, list: async () => [{ id: 'bot-ci', name: 'CI' }] } })
    try {
      await openBotInWorkspace('bot-ci')

      const state = useAppStore.getState()
      expect(state.botHomeThreadErrors['bot-ci']).toBe('boom')
      expect(state.view).toBe('main')
      expect(state.openRoomId).toBeNull()
      expect(state.customSidebarTab).toBeNull()
      expect(state.sidebarTab).toBe('sessions')
      expect(state.sidebarWorkspace).toBe('bots')
      expect(state.lastBotTarget).toEqual({ kind: 'bot', botId: 'bot-ci' })
      expect(state.viewingBotId).toBe('bot-ci')
      expect(state.botHomeOnlyId).toBe('bot-ci')
      expect(state.viewingBotLanding).toBeNull()
      expect(mocks.switchToProjectSession).not.toHaveBeenCalled()
    } finally {
      Object.assign(window.app, { bots: previousBots })
    }
  })
})
