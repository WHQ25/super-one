// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { botHomeIdFor } from '@superone/shared/bot-home'
import { botApiFixture } from './bot-api-fixture'
import { MAIN_BOT_FIXTURE, botFixture } from '../sidebar/bot-fixtures'
import { BotProfilePanel } from './BotProfilePanel'

afterEach(() => {
  cleanup()
})

describe('BotProfilePanel', () => {
  it('shows Projects terminology and always shows all projects for the main bot', async () => {
    const pollutedMain = {
      ...MAIN_BOT_FIXTURE,
      spec: {
        ...MAIN_BOT_FIXTURE.spec,
        projects: [{ remote: 'https://github.com/WHQ25/super-one.git', path: '/Users/me/super-one' }],
      },
    }
    const api = botApiFixture([pollutedMain, botFixture()])
    render(<BotProfilePanel botId={MAIN_BOT_FIXTURE.id} api={api} />)

    expect(await screen.findByText('Projects')).toBeTruthy()
    expect(screen.getByText('All projects on this machine')).toBeTruthy()
    expect(screen.queryByText('/Users/me/super-one')).toBeNull()
  })

  it('opens the durable bot-home id instead of the rotated raw session when switching harness', async () => {
    const user = userEvent.setup()
    const prevApp = (window as unknown as { app?: unknown }).app
    ;(window as unknown as { app?: unknown }).app = {
      listHarnesses: vi.fn(async () => [
        { id: 'claude', enabled: true, state: 'ready' },
        { id: 'codex', enabled: true, state: 'ready' },
      ]),
    }
    try {
      const bot = botFixture({ id: 'bot-grok', homePath: '/bots/bot-grok', homeSessionId: 'home-old' })
      const api = {
        ...botApiFixture([bot]),
        homeOpen: vi.fn(),
        update: vi.fn(async ({ spec }) => ({
          ...bot,
          spec,
          harnessId: spec.runtime.harnessId,
          homeSessionId: 'home-rotated',
        })),
      }
      const onOpenSession = vi.fn(async () => {})
      render(<BotProfilePanel botId={bot.id} api={api} onOpenSession={onOpenSession} />)

      await user.click(await screen.findByRole('button', { name: 'Claude' }))
      await user.click(await screen.findByRole('menuitem', { name: /Codex/i }))

      expect(api.update).toHaveBeenCalledTimes(1)
      expect(onOpenSession).toHaveBeenCalledWith('/bots/bot-grok', botHomeIdFor('bot-grok'))
    } finally {
      ;(window as unknown as { app?: unknown }).app = prevApp
    }
  })

  it('puts add actions in section headers, removes System Two outer border, and shows drag handles when multiple rows exist', async () => {
    const bot = botFixture({
      id: 'bot-multi',
      harnessId: 'acp-grok',
      spec: {
        ...botFixture().spec,
        runtime: { harnessId: 'acp-grok', model: 'grok-4.7', effort: 'high' },
        runtimes: [
          { id: 'rt-codex', label: 'Codex', harnessId: 'codex', model: 'gpt-6.3-astra', effort: 'high', options: { fastMode: true } },
        ],
        decisionModel: { credentialId: 'ts-1', modelId: 'jev-1.14.0' },
        decisionModels: [{ credentialId: 'ts-1', modelId: 'jev-1.15.0' }],
      },
    })
    const { container } = render(<BotProfilePanel botId={bot.id} api={botApiFixture([bot])} />)

    expect(await screen.findByRole('button', { name: 'Add runtime' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Add decision model' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Set as default' })).toBeNull()
    expect(screen.getAllByRole('button', { name: 'Drag to reorder' })).toHaveLength(4)

    const bar = container.querySelector('[data-runtime-default] .\\@container\\/launch')
    expect(bar?.className).toContain('border-0')
    expect(bar?.className).toContain('bg-transparent')
  })
})
