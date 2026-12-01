/** @vitest-environment jsdom */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import type { CollaborationMailboxMessage } from '@superone/shared/collaboration-mailbox'
import { StatusBarMailbox } from './StatusBarMailbox'

const serves = vi.hoisted(() => ({ value: true }))
vi.mock('@/hooks/use-environment-serves', () => ({ useEnvironmentServes: () => serves.value }))

const list = vi.fn()
const callSession = vi.fn()
let changed: (sessionId: string | null) => void
const unsubscribe = vi.fn()
const mail: CollaborationMailboxMessage = {
  id: 'mail-1', fromSessionId: 'sender', fromTitle: 'Reviewer',
  content: 'Please check the result', createdAt: '2026-09-08T12:00:00Z',
}

beforeEach(() => {
  serves.value = true
  list.mockReset().mockResolvedValue([])
  callSession.mockReset().mockResolvedValue([])
  unsubscribe.mockReset()
  Object.assign(window, { environment: { ...window.environment, callSession } })
  Object.assign(window.app, {
    collaborationMailbox: {
      list,
      onChanged: (callback: typeof changed) => { changed = callback; return unsubscribe },
    },
  })
})

it('opens unread messages and removes the indicator when the agent retrieves them', async () => {
  const view = render(<StatusBarMailbox sessionId="recipient" />)
  await waitFor(() => expect(list).toHaveBeenCalledWith('recipient'))
  expect(screen.queryByRole('button')).not.toBeInTheDocument()
  list.mockResolvedValue([mail])
  await act(async () => changed('recipient'))
  fireEvent.click(await screen.findByRole('button'))
  expect(await screen.findByText(mail.content)).toBeInTheDocument()
  expect(screen.getByText('Reviewer')).toBeInTheDocument()
  expect(list).toHaveBeenCalledTimes(2)
  list.mockResolvedValue([])
  await act(async () => changed('recipient'))
  await waitFor(() => expect(screen.queryByRole('button')).not.toBeInTheDocument())
  expect(screen.queryByText(mail.content)).not.toBeInTheDocument()
  view.unmount()
  expect(unsubscribe).toHaveBeenCalledOnce()
})

it('ignores stale fetches and notifications from another session', async () => {
  let resolveOld!: (messages: CollaborationMailboxMessage[]) => void
  list.mockImplementationOnce(() => new Promise((resolve) => { resolveOld = resolve }))
  const view = render(<StatusBarMailbox sessionId="old" />)
  view.rerender(<StatusBarMailbox sessionId="new" />)
  await act(async () => resolveOld([mail]))
  expect(screen.queryByRole('button')).not.toBeInTheDocument()
  await act(async () => changed('old'))
  expect(list).toHaveBeenCalledTimes(2)
  view.unmount()
})

it('shows a remote session\'s mail held on its node beside any held here, and follows the node\'s changes', async () => {
  const nodeMail = { ...mail, id: 'node-1', content: 'From the node', createdAt: '2026-09-08T11:00:00Z' }
  list.mockResolvedValue([mail])
  callSession.mockResolvedValue([nodeMail])
  render(<StatusBarMailbox sessionId="remote-session" projectPath="remote:conn-b:/work/app" />)
  await waitFor(() => expect(callSession).toHaveBeenCalledWith('conn-b', 'remote-session', 'session.collaborationMailbox.list', {}))
  fireEvent.click(await screen.findByRole('button', { name: /\(2\)/ }))
  const contents = await screen.findAllByText(/From the node|Please check the result/)
  expect(contents.map(node => node.textContent)).toEqual(['From the node', 'Please check the result'])

  callSession.mockResolvedValue([])
  list.mockResolvedValue([])
  await act(async () => changed(null))
  await waitFor(() => expect(screen.queryByRole('button')).not.toBeInTheDocument())
})

it('keeps local mail when the node cannot answer, and does not ask a node that lacks the read', async () => {
  list.mockResolvedValue([mail])
  callSession.mockRejectedValue(new Error('offline'))
  const view = render(<StatusBarMailbox sessionId="remote-session" projectPath="remote:conn-b:/work/app" />)
  expect(await screen.findByRole('button', { name: /\(1\)/ })).toBeInTheDocument()
  view.unmount()
  callSession.mockClear()
  serves.value = false
  render(<StatusBarMailbox sessionId="remote-session" projectPath="remote:conn-b:/work/app" />)
  expect(await screen.findByRole('button', { name: /\(1\)/ })).toBeInTheDocument()
  expect(callSession).not.toHaveBeenCalled()
})
