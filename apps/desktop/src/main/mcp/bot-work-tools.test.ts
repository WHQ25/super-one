import { beforeEach, describe, expect, it, vi } from 'vitest'

const { owner, pending, answer } = vi.hoisted(() => ({ owner: { value: null as unknown }, pending: vi.fn(), answer: vi.fn() }))
vi.mock('../bots/bot-service', () => ({ BOTS_DISABLED_MESSAGE: 'off', getBotService: () => ({ isEnabled: () => true, sessionBot: () => owner.value }) }))
vi.mock('../bots/bot-work-requests', () => ({ getBotWorkRequests: () => ({ pending, answer }) }))

import { workSessionAnswerHandler } from './bot-work-tools'

const call = async (args: Parameters<typeof workSessionAnswerHandler>[0]) => {
  const result = await workSessionAnswerHandler(args, { sessionId: 'home' })
  return { ...JSON.parse(result.content[0]!.text) as Record<string, unknown>, isError: 'isError' in result }
}

beforeEach(() => {
  owner.value = { bot: { id: 'b1' }, role: 'home' }
  pending.mockReset().mockReturnValue([{ sessionId: 'w1', requestId: 'p1', kind: 'permission' }])
  answer.mockReset().mockReturnValue({ status: 'ok', outcome: 'allowed' })
})

describe('work_session_answer', () => {
  it('lists what the caller\'s work sessions wait for, and answers one request as the caller', async () => {
    expect(await call({})).toEqual({ status: 'ok', pending: [{ sessionId: 'w1', requestId: 'p1', kind: 'permission' }], isError: false })
    expect(pending).toHaveBeenCalledWith('home')
    expect(await call({ sessionId: ' w1 ', requestId: 'p1', decision: 'allow' })).toEqual({ status: 'ok', outcome: 'allowed', isError: false })
    expect(answer).toHaveBeenCalledWith('home', { sessionId: 'w1', requestId: 'p1', decision: 'allow' })
    answer.mockReturnValue({ status: 'error', message: 'This request needs the user; you cannot answer it.' })
    expect(await call({ sessionId: 'w1', requestId: 'h1', decision: 'allow' })).toMatchObject({ status: 'error', isError: true })
  })

  it('needs both ids, and is for a bot\'s own sessions', async () => {
    expect(await call({ sessionId: 'w1' })).toMatchObject({ status: 'error', isError: true })
    for (const value of [null, { bot: { id: 'b1' }, role: 'work' }, { bot: { id: 'b1' }, role: 'home', review: true }]) {
      owner.value = value
      expect(await call({ sessionId: 'w1', requestId: 'p1', decision: 'allow' })).toMatchObject({ status: 'error', isError: true })
    }
    expect(answer).not.toHaveBeenCalled()
  })
})
