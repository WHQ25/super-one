/** @vitest-environment jsdom */
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BotHarnessSelect } from './BotHarnessSelect'

describe('BotHarnessSelect', () => {
  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  it('queries environment listItems instead of local listHarnesses for remote bots', async () => {
    const listHarnesses = vi.fn().mockResolvedValue([{ id: 'claude', enabled: true, state: 'ready' }])
    const listItems = vi.fn().mockResolvedValue([
      {
        connectionId: 'c1',
        environmentId: 'env-1',
        label: 'Build Node',
        kind: 'remote',
        state: 'connected',
        capabilities: { harnessIds: ['codex'] },
        endpointProfiles: [],
      },
    ])
    window.app = { listHarnesses } as never
    window.environment = { listItems } as never

    render(
      <BotHarnessSelect
        harnessId="codex"
        computer={{ kind: 'remote', environmentId: 'env-1' }}
        onSelect={vi.fn()}
      />,
    )

    await waitFor(() => expect(listItems).toHaveBeenCalled())
    expect(listHarnesses).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Codex' })).toBeTruthy()
  })

  it('queries local listHarnesses for host bots', async () => {
    const listHarnesses = vi.fn().mockResolvedValue([{ id: 'claude', enabled: true, state: 'ready' }])
    const listItems = vi.fn().mockResolvedValue([])
    window.app = { listHarnesses } as never
    window.environment = { listItems } as never

    render(
      <BotHarnessSelect
        harnessId="claude"
        computer={{ kind: 'host' }}
        onSelect={vi.fn()}
      />,
    )

    await waitFor(() => expect(listHarnesses).toHaveBeenCalled())
    expect(listItems).not.toHaveBeenCalled()
  })
})
