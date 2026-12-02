/** @vitest-environment jsdom */

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useActivityPanelStore } from '@/stores/activity-panel'
import { useAppStore } from '@/stores/app'
import { _resetLastTouchedPane, createDefaultProjectState, lastTouchedPane, useChatStore, useSessionScope } from '@/stores/chat'
import type { RoomSummary } from '@superone/shared/bot-rooms'
import { ChatPanel } from './ChatPanel'

const hoisted = vi.hoisted(() => ({
  rooms: [] as RoomSummary[],
}))

vi.mock('./transcript/ChatContent', () => ({
  ChatContent: () => {
    const scope = useSessionScope()
    return (
      <div
        data-testid="chat-content"
        data-scope={scope ? `${scope.projectPath}:${scope.sessionId}` : 'none'}
      />
    )
  },
}))

vi.mock('@/components/rooms/RoomPane', () => ({
  RoomPane: ({ roomId, markRead }: { roomId: string; markRead?: boolean }) => (
    <div data-testid="room-pane" data-room-id={roomId} data-mark-read={String(Boolean(markRead))} />
  ),
}))

vi.mock('@/components/rooms/use-rooms', () => ({
  useRooms: (enabled: boolean) => (enabled ? hoisted.rooms : []),
}))

vi.mock('./HeaderSessionMenu', () => ({
  HeaderSessionMenu: () => <div data-testid="header-session-menu" />,
}))

vi.mock('@/hooks/useChatScroll', () => ({
  useChatScroll: () => ({
    showScrollButton: false,
    scrollToBottom: vi.fn(),
    stopAutoScroll: vi.fn(),
  }),
}))

vi.mock('@/hooks/useChatKeyboardShortcuts', () => ({
  useChatKeyboardShortcuts: vi.fn(),
}))

function createBoundaryRef() {
  const el = document.createElement('div')
  document.body.appendChild(el)
  return { current: el }
}

beforeEach(() => {
  vi.useFakeTimers()
  _resetLastTouchedPane()
  hoisted.rooms = []
  useActivityPanelStore.setState({ showPanel: true, chatFloating: true, maximized: false })
  useAppStore.setState({ experimentalBotsEnabled: false, openRoomId: null })
  useChatStore.setState({ isOpen: false, activeProject: null, projectSessions: {} })
})

afterEach(() => {
  _resetLastTouchedPane()
  hoisted.rooms = []
  useAppStore.setState({ experimentalBotsEnabled: false, openRoomId: null })
  vi.useRealTimers()
  cleanup()
  document.body.replaceChildren()
})

describe('ChatPanel dock interactions', () => {
  it('docks chat on double-clicking the collapsed icon while single-click expands it', () => {
    const ref = createBoundaryRef()
    const { container } = render(<ChatPanel anchorBoundaryRef={ref} />)
    const botIcon = container.querySelector('.lucide-bot')!.parentElement!

    fireEvent.click(botIcon)
    expect(useChatStore.getState().isOpen).toBe(false)
    act(() => {
      vi.advanceTimersByTime(220)
    })
    expect(useChatStore.getState().isOpen).toBe(true)
    expect(useActivityPanelStore.getState().chatFloating).toBe(true)

    act(() => {
      useChatStore.setState({ isOpen: false })
    })
    const collapsed = container.querySelector('.lucide-bot')!.parentElement!
    fireEvent.click(collapsed)
    fireEvent.click(collapsed)
    fireEvent.doubleClick(collapsed)
    act(() => {
      vi.advanceTimersByTime(300)
    })

    expect(useActivityPanelStore.getState().chatFloating).toBe(false)
    expect(useChatStore.getState().isOpen).toBe(false)
  })

  it('replaces the new-session button with a side-aware dock button in the expanded header', () => {
    useActivityPanelStore.setState({ showPanel: true, chatFloating: true, maximized: false, side: 'left' })
    useChatStore.setState({ isOpen: true })
    const ref = createBoundaryRef()
    const { container } = render(<ChatPanel anchorBoundaryRef={ref} />)

    expect(container.querySelector('.lucide-plus')).toBeNull()
    const dockButton = screen.getByRole('button', { name: 'Dock Chat' })
    expect(dockButton.querySelector('.lucide-panel-right')).not.toBeNull()

    act(() => {
      useActivityPanelStore.setState({ side: 'right' })
    })
    expect(dockButton.querySelector('.lucide-panel-left')).not.toBeNull()

    fireEvent.click(dockButton)
    expect(useActivityPanelStore.getState().chatFloating).toBe(false)
  })

  it('publishes active SessionScope and pane touch state to floating ChatContent', () => {
    const project = createDefaultProjectState()
    project._activeSessionId = 'bot-home-1'
    useActivityPanelStore.setState({ showPanel: true, chatFloating: true, maximized: false })
    useChatStore.setState({
      isOpen: true,
      activeProject: '/bots/superbot',
      projectSessions: { '/bots/superbot': project },
    })
    const ref = createBoundaryRef()
    const { container } = render(<ChatPanel anchorBoundaryRef={ref} />)

    const content = screen.getByTestId('chat-content')
    expect(content).toHaveAttribute('data-scope', '/bots/superbot:bot-home-1')

    const scopeEl = container.querySelector('[data-scope-session="bot-home-1"]') as HTMLElement
    expect(scopeEl).not.toBeNull()
    expect(scopeEl).toHaveAttribute('data-scope-project', '/bots/superbot')

    fireEvent.pointerDown(content)
    expect(lastTouchedPane()).toEqual({ projectPath: '/bots/superbot', sessionId: 'bot-home-1' })
  })

  it('renders the active bot group room instead of the underlying bot session in float mode', () => {
    const project = createDefaultProjectState()
    project._activeSessionId = 'bot-home-1'
    hoisted.rooms = [{
      id: 'room-release',
      name: 'Release Squad',
      members: [
        { botId: 'bot-1', name: 'SuperBot', slug: 'superbot' },
        { botId: 'bot-2', name: 'QA', slug: 'qa' },
      ],
      unread: 2,
      replyingBotIds: ['bot-2'],
      waitingForUser: false,
    }]
    useActivityPanelStore.setState({ showPanel: true, chatFloating: true, maximized: false })
    useAppStore.setState({ experimentalBotsEnabled: true, openRoomId: 'room-release' })
    useChatStore.setState({
      isOpen: false,
      activeProject: '/bots/superbot',
      projectSessions: { '/bots/superbot': project },
    })
    const ref = createBoundaryRef()
    const { container } = render(<ChatPanel anchorBoundaryRef={ref} />)

    expect(screen.queryByTestId('chat-content')).toBeNull()
    expect(screen.getByTestId('room-pane')).toHaveAttribute('data-room-id', 'room-release')
    expect(screen.getByTestId('room-pane')).toHaveAttribute('data-mark-read', 'false')
    expect(container.querySelector('.lucide-check')).not.toBeNull()

    act(() => {
      useChatStore.setState({ isOpen: true })
    })

    expect(screen.getByText('Release Squad')).toBeTruthy()
    expect(screen.queryByTestId('header-session-menu')).toBeNull()
    expect(container.querySelector('[data-scope-session]')).toBeNull()
    expect(screen.getByTestId('room-pane')).toHaveAttribute('data-mark-read', 'true')
  })
})
