import { describe, expect, it, vi } from 'vitest'
import { pushOpenOf, registerForPushes, type PushPermission, type PushPort } from './push-registration'

const TOKEN = 'ExponentPushToken[abcdefghijklmnop]'

function port(permission: PushPermission, afterRequest: PushPermission = permission, token: string | null = TOKEN): PushPort & { requestPermission: ReturnType<typeof vi.fn> } {
  return {
    permission: vi.fn(async () => permission),
    requestPermission: vi.fn(async () => afterRequest),
    token: vi.fn(async () => token),
  }
}

describe('registerForPushes', () => {
  it('asks once, then hands the token and route to the desktop', async () => {
    const rpc = vi.fn(async () => ({ registered: true }))
    const push = port('undetermined', 'granted')
    await expect(registerForPushes({ rpc }, push, 'pairing-1')).resolves.toBe('registered')
    expect(push.requestPermission).toHaveBeenCalledOnce()
    expect(rpc).toHaveBeenCalledWith('client.registerPush', { token: TOKEN, route: 'pairing-1' })
  })

  it('unregisters a phone whose user turned pushes off', async () => {
    const rpc = vi.fn(async () => ({ registered: true }))
    const push = port('denied')
    await expect(registerForPushes({ rpc }, push, 'pairing-1')).resolves.toBe('denied')
    expect(push.requestPermission).not.toHaveBeenCalled()
    expect(rpc).toHaveBeenCalledWith('client.registerPush', { token: null })
  })

  it('reports a platform with no token and a host that does not serve the method', async () => {
    await expect(registerForPushes({ rpc: vi.fn(async () => ({})) }, port('granted', 'granted', null), null)).resolves.toBe('unavailable')
    await expect(registerForPushes({ rpc: vi.fn(async () => { throw Object.assign(new Error('unknown method'), { code: 'not_found' }) }) }, port('granted'), null)).resolves.toBe('unserved')
  })
})

describe('pushOpenOf', () => {
  it('reads the session and route, and ignores a push without a session', () => {
    expect(pushOpenOf({ sessionId: 's1', route: 'pairing-1' })).toEqual({ sessionId: 's1', route: 'pairing-1' })
    expect(pushOpenOf({ sessionId: '' })).toBeNull()
    expect(pushOpenOf(null)).toBeNull()
  })
})
