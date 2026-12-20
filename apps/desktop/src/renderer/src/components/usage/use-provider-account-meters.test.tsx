/** @vitest-environment jsdom */
import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { USAGE_POLL_MS } from '@superone/shared/subscription-usage'
import { createReadings } from '@/subscriptions/readings'
import { codex, resetSubscriptionCache } from '@/subscriptions/registry'
import { useProviderAccountMeters } from './use-provider-account-meters'

const sample = (usedPercent: number) => ({ usedPercent, fetchedAt: Date.now() })
const read = vi.fn<() => Promise<ReturnType<typeof sample> | null>>()
const resource = createReadings(read)
const ids = ['cli']
function open(scope = 'local') {
  return renderHook(() => useProviderAccountMeters(resource, scope, '/project', ids))
}
beforeEach(() => {
  vi.restoreAllMocks()
  resetSubscriptionCache()
  resource.clear()
  read.mockReset().mockImplementation(async () => sample(20))
})

describe('subscription readings', () => {
  it('retains readings across mounts, honors expiry and bypasses fresh data on force', async () => {
    const first = open()
    await act(async () => first.result.current.load('cli'))
    first.unmount()
    const second = open()
    expect(second.result.current.meters.cli.limits?.usedPercent).toBe(20)
    await act(async () => second.result.current.load('cli'))
    expect(read).toHaveBeenCalledTimes(1)
    await act(async () => second.result.current.load('cli', true))
    const now = Date.now()
    vi.spyOn(Date, 'now').mockReturnValue(now + USAGE_POLL_MS)
    await act(async () => second.result.current.load('cli'))
    expect(read).toHaveBeenCalledTimes(3)
  })

  it('shares a running refresh and prevents an older page overwriting it', async () => {
    let finish!: (value: ReturnType<typeof sample>) => void
    read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve })).mockResolvedValue(sample(80))
    const first = open()
    let late!: Promise<void>
    act(() => { late = first.result.current.load('cli') })
    first.unmount()
    const second = open()
    await act(async () => { await Promise.all([second.result.current.load('cli', true), second.result.current.load('cli')]) })
    await act(async () => { finish(sample(10)); await late })
    expect(read).toHaveBeenCalledTimes(2)
    expect(open().result.current.meters.cli.limits?.usedPercent).toBe(80)
  })

  it('isolates hosts, retries errors and drops obsolete credentials', async () => {
    read.mockResolvedValueOnce(null)
    await resource.load('local', 'cli', '')
    await resource.load('local', 'cli', '')
    expect(read).toHaveBeenCalledTimes(2)
    expect(resource.get('other').cli).toBeUndefined()
    resource.invalidate('local', 'cli')
    expect(resource.get('local').cli).toBeUndefined()
  })

  it('finishes a forced refresh while another account is added', async () => {
    const hook = renderHook((keys: string[]) => useProviderAccountMeters(resource, 'local', '', keys, { automatic: true }), { initialProps: ids })
    await act(async () => {})
    let finish!: (value: ReturnType<typeof sample>) => void
    read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    let run!: Promise<void>
    act(() => { run = hook.result.current.load('cli', true) })
    await act(async () => { hook.rerender(['cli', 'b']) })
    await act(async () => { finish(sample(80)); await run })
    expect(hook.result.current.meters.cli).toMatchObject({ loading: false, limits: { usedPercent: 80 } })
  })

  it('does not restore a removed account when a pre-logout list finishes', async () => {
    let finish!: (value: Awaited<ReturnType<typeof window.app.codexListAccounts>>) => void
    window.app.codexListAccounts = vi.fn().mockImplementationOnce(() => new Promise(resolve => { finish = resolve })).mockResolvedValue([])
    const late = codex.load('local', '/project')
    await codex.load('local', '/project', 'force')
    finish([{ id: 'cli', signedIn: true, isDefault: true, authMode: null, requiresOpenaiAuth: true, email: null, planType: null }])
    await late
    expect(codex.current('local').data).toEqual([])
  })
})
