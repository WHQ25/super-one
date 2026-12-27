// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { botHomeIdFor } from '@superone/shared/bot-home'
import { useAppStore } from '@/stores/app'

const switchMock = vi.fn<(...args: unknown[]) => Promise<void>>(async () => undefined)
vi.mock('@/stores/chat-store/helpers/switch-to-session', () => ({
  switchToProjectSession: (...args: unknown[]) => switchMock(...args),
}))

import { openBotInWorkspace } from './open-bot-home'

describe('openBotInWorkspace (native Chat UI with durable bot-home session)', () => {
  const originalApp = (window as unknown as { app?: unknown }).app

  afterEach(() => {
    ;(window as unknown as { app?: unknown }).app = originalApp
    switchMock.mockClear()
    useAppStore.setState({ viewingBotId: null, botHomeOnlyId: null, viewingBotLanding: null })
  })

  it('opens a fresh bot Home in native Chat UI via homeOpen without calling openHome or falling back to botHomeOnly', async () => {
    const openHome = vi.fn()
    const homeOpen = vi.fn(async (botId: string) => ({
      home: { kind: 'bot_home' as const, botId, homeId: botHomeIdFor(botId), environmentId: 'local', projectPath: `/bots/${botId}` },
      activeRevision: 'rev-1',
      lastWorkingRevision: 'rev-1',
      latestChangeSeq: 0,
      unreadCount: 0,
      readPosition: 0,
      previewText: null,
      pendingInteractions: [],
      activeTasks: [],
      legacySessionId: null,
    }))
    ;(window as unknown as { app: { bots: { homeOpen: typeof homeOpen; openHome: typeof openHome } } }).app = {
      bots: { homeOpen, openHome },
    }

    await openBotInWorkspace('bot-fresh')
    expect(homeOpen).toHaveBeenCalledWith('bot-fresh')
    expect(openHome).not.toHaveBeenCalled()
    expect(switchMock).toHaveBeenCalledWith(expect.any(Function), '/bots/bot-fresh', 'bot-home:bot-fresh')
    expect(useAppStore.getState().viewingBotId).toBe('bot-fresh')
    expect(useAppStore.getState().botHomeOnlyId).toBeNull()
  })
})
