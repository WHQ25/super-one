/** @vitest-environment jsdom */

import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { CursorAccountSettings } from './CursorAccountSettings'
import { cursor, resetSubscriptionCache } from '@/subscriptions/registry'

const getCursorAuthStatus = vi.fn()
const setCursorApiKey = vi.fn()
const cursorSdkLogin = vi.fn()
const cursorSdkLogout = vi.fn()
const probeHarness = vi.fn()

Object.defineProperty(window, 'app', {
  configurable: true,
  value: new Proxy(
    { getCursorAuthStatus, setCursorApiKey, cursorSdkLogin, cursorSdkLogout, probeHarness },
    {
      get(target, prop, receiver) {
        if (prop in target) return Reflect.get(target, prop, receiver)
        return () => Promise.resolve(undefined)
      },
    },
  ),
})

vi.mock('@/stores/chat', () => ({
  useActiveSession: (selector: (s: { _providerSessionId: string | null }) => unknown) =>
    selector({ _providerSessionId: null }),
  useChatStore: (selector: (s: { initializeHarness: () => Promise<void> }) => unknown) =>
    selector({ initializeHarness: vi.fn().mockResolvedValue(undefined) }),
}))

describe('CursorAccountSettings', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetSubscriptionCache()
    getCursorAuthStatus.mockResolvedValue({
      configured: false,
      apiKeyName: null,
      userEmail: null,
    })
    setCursorApiKey.mockResolvedValue({ ok: true })
    cursorSdkLogin.mockResolvedValue({ email: 'dev@example.com' })
    cursorSdkLogout.mockResolvedValue(undefined)
    probeHarness.mockResolvedValue(undefined)
  })

  it('shows API key and browser login controls and dispatches change event on save', async () => {
    const onChanged = vi.fn()
    window.addEventListener('cursor-accounts-changed', onChanged)

    render(<CursorAccountSettings />)
    expect(screen.getByText('Cursor User API Key')).toBeInTheDocument()
    expect(screen.getByText('Log in with browser')).toBeInTheDocument()

    const input = screen.getByPlaceholderText('cursor_…')
    fireEvent.change(input, { target: { value: 'cursor_secret_key' } })
    const save = screen.getByRole('button', { name: 'Save' })
    await waitFor(() => expect(save).toBeEnabled())
    fireEvent.click(save)

    await waitFor(() => {
      expect(setCursorApiKey).toHaveBeenCalledWith('cursor_secret_key')
      expect(onChanged).toHaveBeenCalled()
    })

    window.removeEventListener('cursor-accounts-changed', onChanged)
  })

  it('keeps cached accounts read-only until the host confirms them on retry', async () => {
    cursor.publish('local', { configured: true, apiKeyName: 'old-key', userEmail: null })
    resetSubscriptionCache(false)
    getCursorAuthStatus.mockRejectedValueOnce(new Error('offline'))
    render(<CursorAccountSettings />)
    expect(await screen.findByRole('alert')).toHaveTextContent('offline')
    expect(screen.getByText('old-key')).toBeInTheDocument()
    expect(screen.getByText('Log in with browser')).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: /retry/i }))
    await waitFor(() => expect(screen.getByText('Log in with browser')).toBeEnabled())
    expect(screen.queryByText('old-key')).not.toBeInTheDocument()
  })

  it('shows configured account name when authenticated', async () => {
    getCursorAuthStatus.mockResolvedValue({
      configured: true,
      apiKeyName: 'work-key',
      userEmail: null,
    })

    render(<CursorAccountSettings />)
    expect(await screen.findByText(/work-key/)).toBeInTheDocument()
  })
})
