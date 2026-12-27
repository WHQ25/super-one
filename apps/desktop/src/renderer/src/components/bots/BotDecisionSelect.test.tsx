// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { BUILTIN_PLATFORMS, type Credential } from '@superone/shared/platform-registry'
import { BotDecisionSelect } from './BotDecisionSelect'

const platforms = BUILTIN_PLATFORMS.filter((p) => p.id === 'typesafe' || p.id === 'openai')

const credentials: Credential[] = [
  {
    id: 'ts-1',
    platformId: 'typesafe',
    planId: 'api',
    name: 'Jev Key',
    secret: '',
    notes: '',
    sortOrder: 0,
    overrides: {
      systemone: {
        models: [
          { id: 'jev-1.13.0', name: 'Jev 1.13', tasks: ['decision'] },
          { id: 'jev-1.14.0', name: 'Jev 1.14', tasks: ['decision'] },
        ],
      },
    },
  },
  {
    id: 'oa-1',
    platformId: 'openai',
    planId: 'api',
    name: 'Work OpenAI',
    secret: '',
    notes: '',
    sortOrder: 1,
    overrides: {
      decisions: {
        models: [{ id: 'gpt-6-luna', name: 'GPT-6 Luna (Decisions)', tasks: ['decision'] }],
      },
    },
  },
]

afterEach(() => cleanup())

describe('BotDecisionSelect', () => {
  it('lists enabled decision models grouped by provider and selects one', async () => {
    const user = userEvent.setup()
    const onSelect = vi.fn()
    render(<BotDecisionSelect providers={{ platforms, credentials }} onSelect={onSelect} />)

    const trigger = screen.getByRole('button', { name: 'System One Model' })
    expect(trigger.textContent).toContain('Off')

    await user.click(trigger)
    await user.click(await screen.findByText('Jev 1.14'))

    expect(onSelect).toHaveBeenCalledWith({ credentialId: 'ts-1', modelId: 'jev-1.14.0' })
  })

  it('clears selection when choosing Off', async () => {
    const user = userEvent.setup()
    const onSelect = vi.fn()
    render(
      <BotDecisionSelect
        value={{ credentialId: 'oa-1', modelId: 'gpt-6-luna' }}
        providers={{ platforms, credentials }}
        onSelect={onSelect}
      />,
    )

    const trigger = screen.getByRole('button', { name: 'System One Model' })
    expect(trigger.textContent).toContain('GPT-6 Luna (Decisions)')

    await user.click(trigger)
    await user.click(await screen.findByText('Off'))

    expect(onSelect).toHaveBeenCalledWith(undefined)
  })

  it('shows unavailable label when configured model is missing', () => {
    render(
      <BotDecisionSelect
        value={{ credentialId: 'deleted', modelId: 'jev-1.13.0' }}
        providers={{ platforms, credentials }}
        onSelect={vi.fn()}
      />,
    )

    expect(screen.getByRole('button', { name: 'System One Model' }).textContent).toContain('Unavailable (jev-1.13.0)')
  })

  it('shows empty hint when no decision models are enabled', async () => {
    const user = userEvent.setup()
    render(<BotDecisionSelect providers={{ platforms, credentials: [] }} onSelect={vi.fn()} />)

    await user.click(screen.getByRole('button', { name: 'System One Model' }))
    expect(await screen.findByText('No System One models enabled in Providers.')).toBeTruthy()
  })
})
