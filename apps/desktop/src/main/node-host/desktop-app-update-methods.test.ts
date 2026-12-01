import { describe, expect, it, vi } from 'vitest'
import type { AuthenticatedClient } from '@superone/runtime/server'
import { DESKTOP_APP_UPDATE_METHOD } from '@superone/shared/environment'
import { createDesktopAppUpdateMethods } from './desktop-app-update-methods'

function ctx(scopes: string[]) {
  return { client: { scopes } as AuthenticatedClient } as never
}

describe('app.update', () => {
  it('starts the update for a node admin when this desktop allows it', async () => {
    const start = vi.fn(async () => {})
    const api = createDesktopAppUpdateMethods({ allowed: async () => true, start })
    expect(api.methods.has(DESKTOP_APP_UPDATE_METHOD)).toBe(true)
    expect(await api.dispatch(DESKTOP_APP_UPDATE_METHOD, { targetVersion: ' 1.5.0 ' }, ctx(['node:admin']))).toEqual({ result: { started: true } })
    expect(start).toHaveBeenCalledWith('1.5.0')
  })

  it('refuses without the admin scope, without a version, or when switched off here', async () => {
    const start = vi.fn(async () => {})
    let allowed = true
    const api = createDesktopAppUpdateMethods({ allowed: async () => allowed, start })
    expect(await api.dispatch(DESKTOP_APP_UPDATE_METHOD, { targetVersion: '1.5.0' }, ctx(['environment:read'])))
      .toMatchObject({ error: { code: 'forbidden' } })
    expect(await api.dispatch(DESKTOP_APP_UPDATE_METHOD, {}, ctx(['node:admin'])))
      .toMatchObject({ error: { code: 'invalid_argument' } })
    allowed = false
    expect(await api.dispatch(DESKTOP_APP_UPDATE_METHOD, { targetVersion: '1.5.0' }, ctx(['node:admin'])))
      .toMatchObject({ error: { code: 'failed_precondition', details: { reason: 'app_update_disabled' } } })
    expect(start).not.toHaveBeenCalled()
  })

  it('reports a feed that cannot reach the version', async () => {
    const api = createDesktopAppUpdateMethods({
      allowed: async () => true,
      start: async () => { throw Object.assign(new Error('feed offers 2.0.0'), { code: 'failed_precondition' }) },
    })
    expect(await api.dispatch(DESKTOP_APP_UPDATE_METHOD, { targetVersion: '1.5.0' }, ctx(['node:admin'])))
      .toMatchObject({ error: { code: 'failed_precondition', message: 'feed offers 2.0.0' } })
  })
})
