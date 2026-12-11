import { describe, expect, it, vi } from 'vitest'
import type { AuthenticatedClient } from '../auth/auth-service'
import { CLI_EXTENSION_METHODS, dispatchRpc, type RpcContext } from './handlers'
import { dispatchUsageStatsRpc } from './usage-stats-handlers'

const client = (extra: Record<string, unknown> = {}) =>
  ({ clientSessionId: 'c1', deviceId: 'd1', scopes: ['session:read'], pairedAt: 0, ...extra }) as unknown as AuthenticatedClient

function dispatch(payload: unknown, c = client()) {
  const usageStats = vi.fn(() => ({ rows: [], counts: { sessions: 2, messages: 9 } }))
  return { result: dispatchUsageStatsRpc('environment.usageStats', payload, { client: c, sessions: { usageStats } }), usageStats }
}

describe('environment.usageStats', () => {
  it('passes the validated range to the node statistics', () => {
    const { result, usageStats } = dispatch({ from: '2026-12-01', to: '2026-12-11', harness: 'codex' })
    expect(result).toEqual({ result: { rows: [], counts: { sessions: 2, messages: 9 } } })
    expect(usageStats).toHaveBeenCalledWith({ from: '2026-12-01', to: '2026-12-11', harness: 'codex' })
  })

  it('rejects malformed days and unknown harnesses', () => {
    expect(dispatch({ from: '12/01/2026' }).result).toMatchObject({ error: { code: 'invalid_argument' } })
    expect(dispatch({ harness: 'acp' }).result).toMatchObject({ error: { code: 'invalid_argument' } })
  })

  it('refuses a mesh peer limited to some harnesses and a client without session read', () => {
    const mesh = dispatch({}, client({ mesh: true, meshHarnessAllow: ['claude'] }))
    expect(mesh.result).toMatchObject({ error: { code: 'forbidden' } })
    expect(mesh.usageStats).not.toHaveBeenCalled()
    expect(dispatch({}, client({ scopes: [] })).result).toMatchObject({ error: {} })
  })

  it('ignores other methods', () => {
    expect(dispatchUsageStatsRpc('environment.usage', {}, { client: client(), sessions: { usageStats: vi.fn() } })).toBeNull()
  })

  it('is served and advertised by the node dispatcher', async () => {
    const usageStats = vi.fn(() => ({ rows: [], counts: { sessions: 0, messages: 0 } }))
    const res = await dispatchRpc('environment.usageStats', { from: '2026-12-01' }, { client: client(), sessions: { usageStats }, settingsConfigPath: '/nonexistent/node/config.json' } as unknown as RpcContext)
    expect(res).toEqual({ result: { rows: [], counts: { sessions: 0, messages: 0 } } })
    expect(CLI_EXTENSION_METHODS.has('environment.usageStats')).toBe(true)
  })
})
