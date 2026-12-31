/** @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BotsPage } from './BotsPage'
import * as activityPanelApi from '@/lib/activity/activity-panel-api'
import { BotEmptyState } from '../../bots/BotEmptyState'
import { BotHomePanel } from '../../bots/BotHomePanel'
import { BotProfilePanel } from '../../bots/BotProfilePanel'
import { botApiFixture } from '../../bots/bot-api-fixture'
import type { RoomMember, RoomSummary } from '@superone/shared/bot-rooms'
import { BotRow } from '../../sidebar/BotRow'
import { RoomRow } from '../../sidebar/BotsSection'
import { botFixture, MAIN_BOT_FIXTURE } from '../../sidebar/bot-fixtures'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}))

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}))

afterEach(() => {
  cleanup()
})

describe('BotsPage', () => {
  it('shows only shared settings and saves USER.md and MACHINE.md', async () => {
    const api = botApiFixture([MAIN_BOT_FIXTURE, botFixture()], { user: 'Initial profile', machine: 'Initial machine' })
    const onOpenNotifications = vi.fn()
    const { container } = render(<BotsPage api={api} onOpenNotifications={onOpenNotifications} />)

    await waitFor(() => {
      expect(container.querySelector('[data-bot-shared-user]')).toBeTruthy()
      expect(container.querySelector('[data-bot-shared-machine]')).toBeTruthy()
    })
    const userSection = container.querySelector('[data-bot-shared-user]') as HTMLElement
    const machineSection = container.querySelector('[data-bot-shared-machine]') as HTMLElement

    const userEditor = within(userSection).getByRole('textbox') as HTMLTextAreaElement
    const machineEditor = within(machineSection).getByRole('textbox') as HTMLTextAreaElement
    expect(userEditor.value).toBe('Initial profile')
    expect(machineEditor.value).toBe('Initial machine')
    expect(screen.queryByText('settings.bots.askMain')).toBeNull()
    expect(screen.queryByText('settings.bots.openHome')).toBeNull()
    expect(screen.queryByText('settings.bots.rooms.create')).toBeNull()
    expect(screen.queryByText('CI Watcher')).toBeNull()

    fireEvent.change(userEditor, { target: { value: 'Updated profile' } })
    fireEvent.click(within(userSection).getByRole('button', { name: 'common.save' }))

    await waitFor(async () => {
      expect(await api.readFile(MAIN_BOT_FIXTURE.id, { kind: 'user' })).toBe('Updated profile')
    })

    fireEvent.change(machineEditor, { target: { value: 'Updated machine' } })
    fireEvent.click(within(machineSection).getByRole('button', { name: 'common.save' }))

    await waitFor(async () => {
      expect(await api.readFile(MAIN_BOT_FIXTURE.id, { kind: 'machine' })).toBe('Updated machine')
    })

    fireEvent.click(screen.getByRole('button', { name: 'settings.bots.notificationsAction' }))
    expect(onOpenNotifications).toHaveBeenCalledOnce()
  })
})

describe('BotProfilePanel', () => {
  it('manages one bot settings without routines or shared USER.md', async () => {
    const api = botApiFixture([MAIN_BOT_FIXTURE, botFixture()], { soul: '# Soul' })
    const onClose = vi.fn()
    render(<BotProfilePanel botId="bot-ci" api={api} onClose={onClose} />)

    await screen.findByText('CI Watcher')
    expect(screen.queryByText('settings.bots.routines.title')).toBeNull()

    const reviewSwitch = screen.getByRole('switch', { name: 'settings.bots.reviewLabel' })
    expect(reviewSwitch.getAttribute('aria-checked')).toBe('true')
    fireEvent.click(reviewSwitch)
    await waitFor(() => {
      expect(screen.getByRole('switch', { name: 'settings.bots.reviewLabel' }).getAttribute('aria-checked')).toBe('false')
    })

    expect(screen.queryByRole('button', { name: /settings\.bots\.filesTitle/ })).toBeNull()
    expect(screen.queryByText('settings.bots.files.user')).toBeNull()
  })
})

describe('BotHomePanel', () => {
  it('renders header with settings, home sessions and their workers, and routines', async () => {
    const bot = botFixture({
      homeSessionId: 'home-bot-ci',
      homeSessions: [
        { sessionId: 'home-bot-ci', title: 'Main Home' },
        { sessionId: 'home-bot-ci-2', title: 'Release Home' },
      ],
      workSessions: [{ sessionId: 'work-1', title: 'Fix flaky CI', parentSessionId: 'home-bot-ci' }],
    })
    const api = botApiFixture([MAIN_BOT_FIXTURE, bot], {
      routines: [
        { id: 'r1', name: 'Daily Check', scheduleSummary: '09:00', runTarget: 'isolated', enabled: true },
      ],
    })
    const onOpenSettings = vi.fn()
    const onOpenSession = vi.fn()

    render(
      <BotHomePanel
        botId="bot-ci"
        api={api}
        onOpenSettings={onOpenSettings}
        onOpenSession={onOpenSession}
      />,
    )

    await screen.findByText('CI Watcher')
    expect(screen.queryByText('settings.bots.mainBadge')).toBeNull()
    expect(screen.getByText('bots.home.intro')).toBeTruthy()
    const introButton = screen.getByRole('button', { name: bot.description })
    expect(introButton.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(introButton)
    expect(introButton.getAttribute('aria-expanded')).toBe('true')
    expect(screen.queryByText('bots.home.tasksTitle')).toBeNull()
    expect(screen.queryByText('bots.home.homeSessionsGroup')).toBeNull()
    expect(screen.queryByText('bots.home.workSessionsGroup')).toBeNull()
    expect(screen.getByText('bots.home.sessionsTitle')).toBeTruthy()
    expect(screen.getByText('Main Home')).toBeTruthy()
    expect(screen.getByText('Release Home')).toBeTruthy()
    const worker = screen.getByText('Fix flaky CI')
    expect(worker.closest('[data-child-session-list]')).not.toBeNull()
    expect(screen.getByText('Main Home').closest('[data-child-session-list]')).toBeNull()
    expect(await screen.findByText('Daily Check')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'bots.panel.settings' }))
    expect(onOpenSettings).toHaveBeenCalledWith(expect.objectContaining({ id: 'bot-ci' }))

    fireEvent.click(screen.getByText('Release Home'))
    expect(onOpenSession).toHaveBeenCalledWith(bot.homePath, 'home-bot-ci-2')

    fireEvent.click(worker)
    expect(onOpenSession).toHaveBeenCalledWith(bot.homePath, 'work-1')

    fireEvent.click(screen.getByRole('button', { name: 'sidebar.contextMenu.collapseChildren' }))
    expect(screen.queryByText('Fix flaky CI')).toBeNull()
  })

  it('keeps a Home Thread failure on the page', async () => {
    const bot = botFixture({ homeSessionId: null })
    const api = botApiFixture([MAIN_BOT_FIXTURE, bot])
    const failure = 'harness not ready: acp-grok'

    render(<BotHomePanel botId="bot-ci" api={api} threadStartError={failure} />)

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('bots.home.threadStartFailed')
    expect(alert).toHaveTextContent(failure)
    expect(screen.getByText('CI Watcher')).toBeTruthy()
  })

  it('opens home sessions in an activity tab when dock is ready without replacing main chat', async () => {
    const bot = botFixture({
      homeSessionId: 'home-bot-ci',
      homeSessions: [{ sessionId: 'home-bot-ci-2', title: 'Release Home' }],
      workSessions: [{ sessionId: 'work-1', title: 'Fix flaky CI' }],
    })
    const api = botApiFixture([MAIN_BOT_FIXTURE, bot])
    const onOpenSession = vi.fn()
    const readySpy = vi.spyOn(activityPanelApi, 'isDockReady').mockReturnValue(true)
    const openTabSpy = vi.spyOn(activityPanelApi, 'openBotSessionTab').mockImplementation(() => {})

    try {
      render(
        <BotHomePanel
          botId="bot-ci"
          api={api}
          onOpenSession={onOpenSession}
        />,
      )

      await screen.findByText('Release Home')
      fireEvent.click(screen.getByText('Release Home'))
      expect(openTabSpy).toHaveBeenCalledWith(bot.homePath, 'home-bot-ci-2', 'Release Home')
      expect(onOpenSession).not.toHaveBeenCalled()

      fireEvent.click(screen.getByText('Fix flaky CI'))
      expect(onOpenSession).toHaveBeenCalledWith(bot.homePath, 'work-1')
    } finally {
      readySpy.mockRestore()
      openTabSpy.mockRestore()
    }
  })

  it('settles a work session from the bot home list', async () => {
    const bot = botFixture({
      homeSessionId: 'home-bot-ci',
      workSessions: [{ sessionId: 'work-1', title: 'Fix flaky CI' }],
    })
    const api = botApiFixture([MAIN_BOT_FIXTURE, bot])
    const setSessionUiFlags = vi.fn().mockResolvedValue(undefined)
    const setSessionRead = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(window, 'environment', {
      configurable: true,
      value: {
        ...(window.environment ?? {}),
        setSessionUiFlags,
        setSessionRead,
      },
    })

    render(<BotHomePanel botId="bot-ci" api={api} />)

    await screen.findByText('Fix flaky CI')
    const settleBtn = screen.getByRole('button', { name: 'sidebar.contextMenu.settle' })
    fireEvent.click(settleBtn)

    await waitFor(() => {
      expect(setSessionUiFlags).toHaveBeenCalledWith('local', 'work-1', { isSettled: true })
    })
  })
})

describe('BotEmptyState and BotRow', () => {
  it('renders BotEmptyState with bot details', () => {
    render(<BotEmptyState bot={botFixture({ state: 'working' })} />)
    expect(screen.getByText('CI Watcher')).toBeTruthy()
    expect(screen.getByText('bots.empty.greeting')).toBeTruthy()
  })

  it('places unread and working badges on the avatar corners and dims preview text', () => {
    const onOpen = vi.fn()
    const { container } = render(
      <BotRow
        bot={botFixture({ state: 'working', unread: 3, lastReplyPreview: 'Hello, I am ready to watch CI.' })}
        isActive
        onOpen={onOpen}
      />,
    )
    const avatarSlot = container.querySelector('[data-bot-avatar-slot]')!
    expect(avatarSlot).not.toBeNull()
    expect(avatarSlot.className).toContain('flex')
    expect(avatarSlot.className).toContain('size-8')
    expect(avatarSlot.className).toContain('items-center')
    expect(avatarSlot.className).toContain('justify-center')
    const unread = screen.getByLabelText('bots.row.unread')
    const working = screen.getByLabelText('bots.state.working')
    expect(avatarSlot.contains(unread)).toBe(true)
    expect(avatarSlot.contains(working)).toBe(true)
    expect(unread.className).toContain('-top-1')
    expect(unread.className).toContain('-right-1')
    expect(unread.className).toContain('bg-red-500')
    expect(unread.className).toContain('text-white')
    expect(working.className).toContain('-bottom-0.5')
    expect(working.className).toContain('-right-0.5')

    const preview = container.querySelector('[data-bot-preview]')!
    expect(preview.textContent).toBe('Hello, I am ready to watch CI.')
    expect(preview.className).not.toContain('text-sidebar-foreground')
    expect(preview.parentElement?.className).toContain('flex-col')
    expect(preview.parentElement?.className).toContain('justify-center')
  })

  it('keeps BotMascotAvatar and badges stable while opening and aligns waiting badge', () => {
    const onOpen = vi.fn()
    const { container } = render(
      <BotRow
        bot={botFixture({ state: 'waiting', unread: 2 })}
        isActive={false}
        opening
        onOpen={onOpen}
      />,
    )
    const avatarSlot = container.querySelector('[data-bot-avatar-slot]')!
    expect(avatarSlot.querySelector('[data-bot-avatar]')).not.toBeNull()
    expect(screen.queryByLabelText('common.loading')).toBeNull()
    expect(screen.getByLabelText('bots.row.unread')).toBeTruthy()
    const waitingBadge = screen.getByText('bots.state.waiting')
    expect(waitingBadge.className).toContain('leading-none')
  })
})

function roomMembers(count: number): RoomMember[] {
  return Array.from({ length: count }, (_, idx) => ({
    botId: `bot-${idx + 1}`,
    name: `Bot ${idx + 1}`,
    slug: `bot-${idx + 1}`,
  }))
}

function roomFixture(overrides: Partial<RoomSummary> = {}): RoomSummary {
  return {
    id: 'room-1',
    name: 'Release Room',
    members: roomMembers(3),
    unread: 0,
    waitingForUser: false,
    ...overrides,
  }
}

describe('RoomRow', () => {
  it('renders 2x2 grid for 2-4 members, corner badges, and two-line preview', () => {
    const onOpen = vi.fn()
    const { container } = render(
      <RoomRow
        room={roomFixture({
          members: roomMembers(3),
          unread: 4,
          replyingBotIds: ['bot-1'],
          lastMessagePreview: 'Bot 1: All checks passed.',
        })}
        isActive
        onOpen={onOpen}
      />,
    )

    const avatarSlot = container.querySelector('[data-room-avatar-slot]')!
    expect(avatarSlot).not.toBeNull()
    const grid = avatarSlot.querySelector('[data-room-group-avatar="2x2"]')!
    expect(grid).not.toBeNull()
    expect(grid.className).toContain('grid-cols-2')
    expect(grid.className).toContain('content-center')
    expect(grid.className).not.toContain('grid-rows-2')
    expect(grid.className).toContain('bg-sidebar-accent-foreground/[0.12]')
    expect(grid.className).not.toContain('bg-sidebar-accent/50')
    const tiles = grid.querySelectorAll('[data-bot-avatar]')
    expect(tiles).toHaveLength(3)
    for (const tile of tiles) {
      expect(tile.className).toContain('aspect-square')
    }

    const unread = screen.getByLabelText('bots.row.unread')
    const working = screen.getByLabelText('rooms.active')
    expect(avatarSlot.contains(unread)).toBe(true)
    expect(avatarSlot.contains(working)).toBe(true)
    expect(unread.className).toContain('-top-1')
    expect(unread.className).toContain('-right-1')
    expect(unread.className).toContain('bg-red-500')
    expect(unread.className).toContain('text-white')
    expect(working.className).toContain('-bottom-0.5')
    expect(working.className).toContain('-right-0.5')

    const preview = container.querySelector('[data-room-preview]')!
    expect(preview.textContent).toBe('Bot 1: All checks passed.')
    expect(preview.parentElement?.className).toContain('flex-col')
    expect(preview.parentElement?.className).toContain('justify-center')
  })

  it('renders 3x3 grid capped at 9 members and falls back to member names when no preview', () => {
    const { container } = render(
      <RoomRow
        room={roomFixture({ members: roomMembers(10) })}
        isActive={false}
        onOpen={vi.fn()}
      />,
    )

    const grid = container.querySelector('[data-room-group-avatar="3x3"]')!
    expect(grid).not.toBeNull()
    expect(grid.className).toContain('grid-cols-3')
    expect(grid.className).toContain('content-center')
    expect(grid.className).not.toContain('grid-rows-3')
    expect(grid.className).toContain('bg-sidebar-foreground/[0.08]')
    expect(grid.className).not.toContain('bg-sidebar-accent/50')
    const tiles = grid.querySelectorAll('[data-bot-avatar]')
    expect(tiles).toHaveLength(9)
    for (const tile of tiles) {
      expect(tile.className).toContain('aspect-square')
    }

    const preview = container.querySelector('[data-room-preview]')!
    expect(preview.textContent).toContain('Bot 1, Bot 2')
  })
})
