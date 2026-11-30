/** @vitest-environment jsdom */
import { act, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { useOpenBot } from './use-open-bot'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
const toastError = vi.hoisted(() => vi.fn())
vi.mock('sonner', () => ({ toast: { error: toastError } }))

interface Pending { resolve: (home: { sessionId: string; projectPath: string }) => void; reject: (err: Error) => void }

function setup() {
  const pending = new Map<string, Pending>()
  const openHome = vi.fn((botId: string) => new Promise<{ sessionId: string; projectPath: string }>((resolve, reject) => pending.set(botId, { resolve, reject })))
  const onSwitchSession = vi.fn()
  const onClearRoom = vi.fn()
  const hook = renderHook(({ location }: { location: string | null }) => useOpenBot({ openHome, onSwitchSession, onClearRoom, location }), { initialProps: { location: 'room:release' as string | null } })
  const settle = (botId: string) => act(async () => pending.get(botId)!.resolve({ sessionId: `home-${botId}`, projectPath: `/bots/${botId}` }))
  return { hook, pending, onSwitchSession, onClearRoom, settle }
}

describe('useOpenBot', () => {
  it('marks the row as opening and leaves the view alone until its thread shows', async () => {
    const { hook, onSwitchSession, onClearRoom, settle } = setup()
    act(() => void hook.result.current.open({ id: 'slow' }))
    expect(hook.result.current.openingId).toBe('slow')
    expect(onClearRoom).not.toHaveBeenCalled()
    await settle('slow')
    expect(onClearRoom).toHaveBeenCalledTimes(1)
    expect(onSwitchSession).toHaveBeenCalledWith('/bots/slow', 'home-slow')
    expect(hook.result.current.openingId).toBeNull()
  })

  it('lets only the newest request switch the view', async () => {
    const { hook, onSwitchSession, settle } = setup()
    act(() => void hook.result.current.open({ id: 'slow' }))
    act(() => void hook.result.current.open({ id: 'fast' }))
    await settle('fast')
    await settle('slow')
    expect(onSwitchSession).toHaveBeenCalledTimes(1)
    expect(onSwitchSession).toHaveBeenCalledWith('/bots/fast', 'home-fast')
    expect(hook.result.current.openingId).toBeNull()
  })

  it('drops a pending open once the user goes to another session or room', async () => {
    const { hook, onSwitchSession, onClearRoom, settle } = setup()
    act(() => void hook.result.current.open({ id: 'slow' }))
    hook.rerender({ location: 'session-elsewhere' })
    await settle('slow')
    expect(onSwitchSession).not.toHaveBeenCalled()
    expect(onClearRoom).not.toHaveBeenCalled()
    expect(hook.result.current.openingId).toBeNull()
  })

  it('reports a failed open and clears the row', async () => {
    const { hook, pending } = setup()
    act(() => void hook.result.current.open({ id: 'down' }))
    await act(async () => pending.get('down')!.reject(new Error('node offline')))
    expect(toastError).toHaveBeenCalledWith('bots.row.openFailed')
    expect(hook.result.current.openingId).toBeNull()
  })
})
