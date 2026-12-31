import { beforeEach, expect, jest, test } from '@jest/globals'
import { act, renderHook, waitFor } from '@testing-library/react-native'
import type { RelayClient } from '@superone/relay-client'
import type { ChatMessage } from '@superone/shared/agent-types'
import { usePredecessorTranscript } from './use-predecessor-transcript'

const prevMessages: ChatMessage[] = [
  { id: 'u1', role: 'user', status: 'complete', providerId: 'claude', content: [{ type: 'text', text: 'hello' }], createdAt: '2026-12-23T00:00:00.000Z' },
]

let rpc: jest.Mock<(method: string, params: Record<string, unknown>, opts?: { environmentId?: string }) => Promise<unknown>>

beforeEach(() => {
  rpc = jest.fn(async (method) => {
    if (method === 'session.get') return { title: 'Prev title' }
    return { messages: prevMessages, state: {} }
  })
})

test('loads predecessor transcript and fetches title when session.load omits state', async () => {
  const clientRef = { current: { rpc } as unknown as Pick<RelayClient, 'rpc'> }
  const { result } = await renderHook(() => usePredecessorTranscript({
    clientRef,
    connected: true,
    environmentId: 'env-1',
    predecessorId: 'prev-1',
    title: null,
  }))

  await waitFor(() => expect(result.current.state?.loaded).toBe(true))
  expect(rpc).toHaveBeenCalledWith(
    'session.load',
    { sessionId: 'prev-1', includeState: false, full: true },
    { environmentId: 'env-1' },
  )
  expect(rpc).toHaveBeenCalledWith(
    'session.get',
    { sessionId: 'prev-1', includeTranscript: false },
    { environmentId: 'env-1' },
  )
  expect(result.current.state).toEqual({
    sessionId: 'prev-1',
    title: 'Prev title',
    messages: prevMessages,
    loading: false,
    error: null,
    loaded: true,
  })
})

test('falls back to loaded transcript when session.get fails', async () => {
  rpc.mockImplementation(async (method) => {
    if (method === 'session.get') throw new Error('unsupported')
    return { messages: prevMessages, state: {} }
  })
  const clientRef = { current: { rpc } as unknown as Pick<RelayClient, 'rpc'> }
  const { result } = await renderHook(() => usePredecessorTranscript({
    clientRef,
    connected: true,
    environmentId: 'env-1',
    predecessorId: 'prev-3',
    title: '   ',
  }))

  await waitFor(() => expect(result.current.state?.loaded).toBe(true))
  expect(result.current.state?.messages).toEqual(prevMessages)
  expect(result.current.state?.title).toBeNull()
})

test('surfaces error and reloads on retry', async () => {
  rpc.mockRejectedValueOnce(new Error('offline'))
  const clientRef = { current: { rpc } as unknown as Pick<RelayClient, 'rpc'> }
  const { result } = await renderHook(() => usePredecessorTranscript({
    clientRef,
    connected: true,
    environmentId: null,
    predecessorId: 'prev-2',
    title: 'Known title',
  }))

  await waitFor(() => expect(result.current.state?.error).toBe('offline'))
  expect(result.current.state?.messages).toEqual([])
  expect(result.current.state?.title).toBe('Known title')

  await act(async () => { await result.current.retry() })
  expect(result.current.state?.error).toBeNull()
  expect(result.current.state?.messages).toEqual(prevMessages)
})
