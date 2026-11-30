// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, waitFor } from '@testing-library/react'
import { BotForwardDialog, BotSelectionBar } from './BotForwardDialog'
import { botApiFixture } from './bot-api-fixture'
import { botFixture } from '@/components/sidebar/bot-fixtures'
import { useBotSelectionStore } from '@/components/chat/chat-content/bot-selection-store'

describe('BotSelectionBar & BotForwardDialog', () => {
  it('manages selection store state cleanly', () => {
    const store = useBotSelectionStore.getState()
    store.clearSelection()
    store.startSelection('s1', 'm1')
    expect(useBotSelectionStore.getState().activeScopeId).toBe('s1')
    expect(useBotSelectionStore.getState().selectedIds).toEqual(['m1'])
    store.toggleSelection('s1', 'm2')
    expect(useBotSelectionStore.getState().selectedIds).toEqual(['m1', 'm2'])
    store.toggleSelection('s1', 'm1')
    expect(useBotSelectionStore.getState().selectedIds).toEqual(['m2'])
    store.clearSelection()
    expect(useBotSelectionStore.getState().activeScopeId).toBeNull()
  })

  it('renders BotSelectionBar and triggers callbacks', () => {
    const onForward = vi.fn()
    const onCancel = vi.fn()
    const { getByRole, getByText } = render(
      <BotSelectionBar count={2} onForward={onForward} onCancel={onCancel} />,
    )
    expect(getByText('2 selected')).toBeTruthy()
    fireEvent.click(getByRole('button', { name: 'Forward' }))
    expect(onForward).toHaveBeenCalledTimes(1)
    fireEvent.click(getByRole('button', { name: 'Cancel' }))
    expect(onCancel).toHaveBeenCalledTimes(1)
  })

  it('filters targets and forwards messages to a bot or room', async () => {
    const bots = [
      botFixture({ id: 'b1', name: 'SuperBot', isMain: true }),
      botFixture({ id: 'b2', name: 'QA Bot' }),
    ]
    const rooms = [
      {
        id: 'r1',
        name: 'Release Room',
        members: [{ botId: 'b1', slug: 'superbot', name: 'SuperBot' }],
        unread: 0,
        waitingForUser: false,
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      },
    ]
    const api = botApiFixture(bots, { rooms })
    const forwardToBot = vi.fn(api.forwardToBot!)
    const postRoomMessage = vi.fn(api.postRoomMessage)
    const testApi = { ...api, forwardToBot, postRoomMessage }
    const onForwarded = vi.fn()
    const onOpenChange = vi.fn()

    const { getByPlaceholderText, getByRole, getByText } = render(
      <BotForwardDialog
        open
        messages={[{ id: 'm1', senderName: 'SuperBot', content: 'Deploy ready.' }]}
        api={testApi}
        bots={bots}
        rooms={rooms}
        onOpenChange={onOpenChange}
        onForwarded={onForwarded}
      />,
    )

    fireEvent.change(getByPlaceholderText('Search bots or Bot Groups…'), { target: { value: 'Release' } })
    fireEvent.click(getByText('Release Room'))
    fireEvent.change(getByPlaceholderText('Add an optional note…'), { target: { value: 'Please review' } })
    fireEvent.click(getByRole('button', { name: 'Send' }))

    await waitFor(() => {
      expect(postRoomMessage).toHaveBeenCalledWith(
        'r1',
        'Please review\n\n[Forwarded messages]\n\n**SuperBot**:\nDeploy ready.',
      )
    })
    expect(onForwarded).toHaveBeenCalledTimes(1)

    fireEvent.change(getByPlaceholderText('Search bots or Bot Groups…'), { target: { value: 'QA' } })
    fireEvent.click(getByText('QA Bot'))
    fireEvent.change(getByPlaceholderText('Add an optional note…'), { target: { value: '' } })
    fireEvent.click(getByRole('button', { name: 'Send' }))

    await waitFor(() => {
      expect(forwardToBot).toHaveBeenCalledWith(
        'b2',
        '[Forwarded messages]\n\n**SuperBot**:\nDeploy ready.',
      )
    })
  })

  it('excludes current bot or room from forward targets', () => {
    const bots = [
      botFixture({ id: 'b1', name: 'SuperBot', isMain: true }),
      botFixture({ id: 'b2', name: 'QA Bot' }),
    ]
    const rooms = [
      { id: 'r1', name: 'Release Room', members: [], unread: 0, waitingForUser: false },
      { id: 'r2', name: 'Design Room', members: [], unread: 0, waitingForUser: false },
    ]
    const api = botApiFixture(bots, { rooms })
    const { queryByText, getByText } = render(
      <BotForwardDialog
        open
        messages={[{ id: 'm1', senderName: 'SuperBot', content: 'Hi' }]}
        api={api}
        bots={bots}
        rooms={rooms}
        excludeBotId="b1"
        excludeRoomId="r1"
        onOpenChange={() => {}}
        onForwarded={() => {}}
      />,
    )

    expect(queryByText('SuperBot')).toBeNull()
    expect(queryByText('Release Room')).toBeNull()
    expect(getByText('QA Bot')).toBeTruthy()
    expect(getByText('Design Room')).toBeTruthy()
  })
})
