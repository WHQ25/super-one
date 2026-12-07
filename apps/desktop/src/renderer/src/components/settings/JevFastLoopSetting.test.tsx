/** @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { BUILTIN_PLATFORMS, type ConsumerBinding, type Credential } from '@superone/shared/platform-registry'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useSettingsStore } from '@/stores/settings'

// Radix Switch drives pointer capture, which jsdom does not implement.
Object.defineProperties(HTMLElement.prototype, {
  hasPointerCapture: { configurable: true, value: () => false },
  setPointerCapture: { configurable: true, value: () => {} },
  releasePointerCapture: { configurable: true, value: () => {} },
})

const getAppSettings = vi.fn()
const saveAppSettings = vi.fn()
const setBinding = vi.fn()
let credentials: Credential[] = []
let bindings: ConsumerBinding[] = []

Object.defineProperty(window, 'app', {
  configurable: true,
  value: {
    getAppSettings, saveAppSettings, setBinding,
    listPlatforms: async () => platforms,
    listCredentials: async () => credentials,
    listBindings: async () => bindings,
  },
})

const { JevFastLoopSetting } = await import('./JevFastLoopSetting')

const platforms = BUILTIN_PLATFORMS.filter((platform) => platform.id === 'typesafe' || platform.id === 'openai')

function credential(partial: Pick<Credential, 'id' | 'platformId' | 'name' | 'overrides'>): Credential {
  return { planId: 'api', secret: '', notes: '', sortOrder: 0, ...partial }
}

const JEV = credential({
  id: 'jev', platformId: 'typesafe', name: 'Jev',
  overrides: { systemone: { models: [{ id: 'jev-1.13.0', name: 'Jev 1.13', tasks: ['decision'] }] } },
})
const OPENAI = credential({
  id: 'oa', platformId: 'openai', name: 'Work',
  overrides: { decisions: { models: [{ id: 'gpt-6-luna', name: 'GPT-6 Luna (Decisions)', tasks: ['decision'] }] } },
})
const CHAT_ONLY = credential({ id: 'chat', platformId: 'openai', name: 'Chat only', overrides: {} })

/** What the settings store holds while the focused chat runs on another machine. */
const REMOTE = credential({
  id: 'remote', platformId: 'typesafe', name: 'Remote node key',
  overrides: { systemone: { models: [{ id: 'jev-1.13.0', name: 'Jev 1.13', tasks: ['decision'] }] } },
})
const storeSetBinding = vi.fn()

async function renderSetting(enabled: boolean, local: Credential[] = []) {
  getAppSettings.mockResolvedValue({ jevFastLoopEnabled: enabled })
  credentials = local
  bindings = []
  useSettingsStore.setState({ platforms, credentials: [REMOTE], bindings: [], fetchProviderData: async () => {}, setBinding: storeSetBinding })
  const view = render(<JevFastLoopSetting />)
  await waitFor(() => expect(loopSwitch().getAttribute('data-disabled')).toBeNull())
  return view
}

function loopSwitch(): HTMLElement {
  const row = screen.getByText('Fast Inner Loop').closest('.flex')
  return row!.querySelector('[role="switch"]') as HTMLElement
}

beforeEach(() => {
  getAppSettings.mockReset()
  saveAppSettings.mockReset()
  storeSetBinding.mockReset()
  setBinding.mockReset().mockImplementation(async (binding: ConsumerBinding) => { bindings = [binding] })
})

afterEach(() => {
  cleanup()
  useSettingsStore.setState({ platforms: [], credentials: [], bindings: [] })
})

describe('JevFastLoopSetting', () => {
  it('shows the provider row only while the loop is on', async () => {
    await renderSetting(false, [JEV])
    expect(screen.queryByText('Decision Model Provider')).toBeNull()

    saveAppSettings.mockResolvedValue({ jevFastLoopEnabled: true })
    fireEvent.click(loopSwitch())

    await waitFor(() => expect(saveAppSettings).toHaveBeenCalledWith({ jevFastLoopEnabled: true }))
    expect(await screen.findByText('Decision Model Provider')).toBeInTheDocument()
    expect(loopSwitch().getAttribute('data-state')).toBe('checked')
  })

  it('says so when no key has a decision model enabled', async () => {
    await renderSetting(true, [CHAT_ONLY])
    expect(await screen.findByText('No Decision Model Enabled')).toBeInTheDocument()
  })

  it('offers only this machine\'s keys with a decision model and binds the chosen one here', async () => {
    await renderSetting(true, [JEV, OPENAI, CHAT_ONLY])
    // Unbound: the first usable key is the one in use.
    const trigger = await screen.findByRole('button', { name: /TypeSafe/ })

    await userEvent.click(trigger)
    const items = await screen.findAllByRole('menuitem')
    // Neither the chat-only key nor the other machine's key is offered.
    expect(items).toHaveLength(2)
    await userEvent.click(items[1])

    expect(setBinding).toHaveBeenCalledWith({ consumer: 'decision', credentialId: 'oa' })
    expect(storeSetBinding).not.toHaveBeenCalled()
  })
})
