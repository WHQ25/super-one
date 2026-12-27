import { expect, jest, test } from '@jest/globals'
import { act, fireEvent, waitFor } from '@testing-library/react-native'
import type { RelayClient } from '@superone/relay-client'
import { renderWithTheme } from '../test-render'
import { WorkspaceBots, openBotHome, type PhoneBotRow } from './workspace-bots'

const BOTS = [
  { id: 'ops', name: 'Ops', isMain: true, state: 'idle', unread: 0 },
  { id: 'qa', name: 'QA', isMain: false, state: 'idle', unread: 2 },
]

function fakeClient(openHome: (botId: string) => Promise<{ sessionId: string; projectPath: string }>): RelayClient {
  return {
    rpc: jest.fn(async (method: string, params: { botId?: string }) => (method === 'bots.list' ? { bots: BOTS } : openHome(params.botId!))),
  } as unknown as RelayClient
}

test('says why a bot could not be opened instead of doing nothing', async () => {
  const onOpen = jest.fn<(bot: PhoneBotRow, home: { sessionId: string; projectPath: string }) => void>()
  const client = fakeClient(async () => { throw new Error('Its sandbox cannot start') })
  const view = await renderWithTheme(<WorkspaceBots client={client} visible listRevision={0} activeSessionId={null} onOpen={onOpen} />)
  await waitFor(() => expect(view.getByText('QA')).toBeTruthy())
  await act(async () => { fireEvent.press(view.getByText('QA')) })
  await waitFor(() => expect(view.getByText('Its sandbox cannot start')).toBeTruthy())
  expect(onOpen).not.toHaveBeenCalled()
  expect(view.queryByTestId('workspace-bot-opening')).toBeNull()
})

test('shows a bot opening, and only the newest tap opens a thread', async () => {
  const pending = new Map<string, (home: { sessionId: string; projectPath: string }) => void>()
  const onOpen = jest.fn<(bot: PhoneBotRow, home: { sessionId: string; projectPath: string }) => void>()
  const client = fakeClient((botId) => new Promise((resolve) => pending.set(botId, resolve)))
  const view = await renderWithTheme(<WorkspaceBots client={client} visible listRevision={0} activeSessionId={null} onOpen={onOpen} />)
  await waitFor(() => expect(view.getByText('QA')).toBeTruthy())
  await act(async () => { fireEvent.press(view.getByText('Ops')) })
  expect(view.getByTestId('workspace-bot-opening')).toBeTruthy()
  await act(async () => { fireEvent.press(view.getByText('QA')) })
  await act(async () => { pending.get('qa')!({ sessionId: 'home-qa', projectPath: '/bots/qa' }) })
  await act(async () => { pending.get('ops')!({ sessionId: 'home-ops', projectPath: '/bots/ops' }) })
  expect(onOpen).toHaveBeenCalledTimes(1)
  expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: 'qa' }), { sessionId: 'home-qa', projectPath: '/bots/qa' })
  expect(view.queryByTestId('workspace-bot-opening')).toBeNull()
})

test('openBotHome prefers durable bot-home id even when legacySessionId exists, and falls back only when unsupported', async () => {
  const modernClient = {
    rpc: jest.fn(async (method: string) => {
      if (method === 'bot.home.open') {
        return {
          home: { kind: 'bot_home', botId: 'ops', homeId: 'bot-home:ops', environmentId: 'local', projectPath: '/bots/ops' },
          legacySessionId: 'legacy-ops-1',
        }
      }
      throw new Error(`unexpected ${method}`)
    }),
  } as unknown as RelayClient
  const opened = await openBotHome(modernClient, 'ops')
  expect(opened).toEqual({ sessionId: 'bot-home:ops', projectPath: '/bots/ops', homeId: 'bot-home:ops' })

  const legacyClient = {
    rpc: jest.fn(async (method: string) => {
      if (method === 'bot.home.open') {
        throw Object.assign(new Error('Method not found'), { code: 'method_not_found' })
      }
      if (method === 'bots.openHome') {
        return { sessionId: 'legacy-ops-1', projectPath: '/bots/ops' }
      }
      throw new Error(`unexpected ${method}`)
    }),
  } as unknown as RelayClient
  const fallback = await openBotHome(legacyClient, 'ops')
  expect(fallback).toEqual({ sessionId: 'legacy-ops-1', projectPath: '/bots/ops' })
})
