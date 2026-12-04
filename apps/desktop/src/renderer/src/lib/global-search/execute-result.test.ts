/** @vitest-environment jsdom */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/stores/app'
import { useChatStore } from '@/stores/chat'
import { useMessageJumpStore } from '@/stores/message-jump'
import { executeGlobalSearchResult } from './execute-result'

describe('executeGlobalSearchResult', () => {
  const switchToSession = vi.fn().mockResolvedValue(undefined)
  const setOpenRoomId = vi.fn()
  const setSidebarWorkspace = vi.fn()
  const navigateTo = vi.fn()

  beforeEach(() => {
    vi.clearAllMocks()
    useMessageJumpStore.getState().clearJump()
    vi.spyOn(useAppStore, 'getState').mockReturnValue({
      ...useAppStore.getState(),
      setOpenRoomId,
      setSidebarWorkspace,
      navigateTo,
    })
    vi.spyOn(useChatStore, 'getState').mockReturnValue({
      ...useChatStore.getState(),
      switchToSession,
    })
  })

  it('queues a session message jump for session-content results', async () => {
    await executeGlobalSearchResult({
      kind: 'session-content',
      key: 'sc-1',
      sessionId: 'sess-42',
      title: 'Deploy notes',
      folderPath: '/work/repo',
      folderName: 'repo',
      connectionId: 'local',
      environmentLabel: 'This Mac',
      provider: 'claude',
      messageId: 'msg-99',
      role: 'assistant',
      snippet: 'ready to ship',
      createdAt: '2026-12-04T00:00:00.000Z',
    })

    expect(useMessageJumpStore.getState().pending).toMatchObject({
      kind: 'session',
      sessionId: 'sess-42',
      messageId: 'msg-99',
    })
    expect(setOpenRoomId).toHaveBeenCalledWith(null)
    expect(setSidebarWorkspace).toHaveBeenCalledWith('sessions')
    expect(navigateTo).toHaveBeenCalledWith('main')
    expect(switchToSession).toHaveBeenCalledWith('/work/repo', 'sess-42')
  })

  it('clears pending jumps for session-title results', async () => {
    useMessageJumpStore.getState().requestSessionMessageJump('sess-1', 'msg-1')

    await executeGlobalSearchResult({
      kind: 'session-title',
      key: 'st-1',
      sessionId: 'sess-2',
      title: 'Title hit',
      folderPath: '/work/repo',
      folderName: 'repo',
      connectionId: 'local',
      environmentLabel: 'This Mac',
      provider: 'claude',
      lastActiveAt: '2026-12-04T00:00:00.000Z',
    })

    expect(useMessageJumpStore.getState().pending).toBeNull()
    expect(switchToSession).toHaveBeenCalledWith('/work/repo', 'sess-2')
  })

  it('queues a session message jump for bot DM message hits', async () => {
    await executeGlobalSearchResult({
      kind: 'bot-message',
      key: 'bm-1',
      targetKind: 'bot',
      messageId: 'bot-msg-7',
      botId: 'bot-1',
      sessionId: 'bot-sess-1',
      projectPath: '/bots/helper',
      snippet: 'nightly passed',
      createdAt: '2026-12-04T00:00:00.000Z',
    })

    expect(useMessageJumpStore.getState().pending).toMatchObject({
      kind: 'session',
      sessionId: 'bot-sess-1',
      messageId: 'bot-msg-7',
    })
    expect(setOpenRoomId).toHaveBeenCalledWith(null)
    expect(switchToSession).toHaveBeenCalledWith('/bots/helper', 'bot-sess-1')
  })

  it('queues a room message jump for bot room message hits', async () => {
    await executeGlobalSearchResult({
      kind: 'bot-message',
      key: 'bm-2',
      targetKind: 'room',
      messageId: 'room-msg-3',
      roomId: 'room-release',
      roomName: 'Release Room',
      snippet: 'approved',
      createdAt: '2026-12-04T00:00:00.000Z',
    })

    expect(useMessageJumpStore.getState().pending).toMatchObject({
      kind: 'room',
      roomId: 'room-release',
      messageId: 'room-msg-3',
    })
    expect(setOpenRoomId).toHaveBeenCalledWith('room-release')
    expect(navigateTo).toHaveBeenCalledWith('main')
    expect(switchToSession).not.toHaveBeenCalled()
  })
})
