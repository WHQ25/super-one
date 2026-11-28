import { afterEach, describe, expect, it, vi } from 'vitest'
import { HostConfirmRegistry, setHostConfirmWaitsForever } from './host-confirm-registry'

afterEach(() => {
  setHostConfirmWaitsForever(() => false)
  vi.useRealTimers()
})

describe('host confirms in a bot session', () => {
  it('time out for other sessions and never for a bot\'s', async () => {
    vi.useFakeTimers()
    setHostConfirmWaitsForever((emitter) => (emitter as { id?: string }).id === 'bot')
    const registry = new HostConfirmRegistry<boolean>({ idPrefix: 'test', timeoutMs: 1_000 })
    const request = (id: string) => registry.open({ id, emitHostEvent: vi.fn() } as never, (requestId) => ({ requestId, toolName: 't', input: {}, allowAlwaysAllow: false }))
    const plain = request('plain')
    const bot = request('bot')
    const plainResult = plain.catch((err: Error) => err.message)
    let botSettled = false
    void bot.then(() => { botSettled = true }, () => { botSettled = true })
    await vi.advanceTimersByTimeAsync(60 * 60_000)
    expect(await plainResult).toBe('Request timed out')
    expect(botSettled).toBe(false)
  })
})
