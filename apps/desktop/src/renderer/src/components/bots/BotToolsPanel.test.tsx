/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BotToolsPanel } from './BotToolsPanel'
import { botApiFixture } from './bot-api-fixture'
import { botFixture } from '../sidebar/bot-fixtures'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, opts?: Record<string, unknown>) => opts?.name ? `${key}:${opts.name}` : opts?.names ? `${key}:${opts.names}` : key }) }))

afterEach(cleanup)

describe('BotToolsPanel', () => {
  it('renders live statuses, reloads, toggles MCP servers, uninstalls tools, and removes secrets', async () => {
    const api = botApiFixture([botFixture()], {
      tools: {
        support: 'any-cwd',
        servers: [
          { name: 'github', type: 'stdio', disabled: false, status: 'failed', error: 'missing token' },
        ],
        skills: ['triage'],
        apps: ['dash'],
        cliTools: ['gh-helper'],
        secrets: [{ name: 'github_token', label: 'GitHub PAT', updatedAt: 1 }],
      },
    })
    const reloadSpy = vi.spyOn(api, 'reloadTools')

    render(<BotToolsPanel botId="bot-ci" api={api} />)
    expect(await screen.findByText('github')).toBeTruthy()
    expect(screen.getByText('missing token')).toBeTruthy()
    expect(screen.getByText('GitHub PAT')).toBeTruthy()
    expect(screen.getByText('gh-helper')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'settings.bots.tools.reload' }))
    await waitFor(() => expect(reloadSpy).toHaveBeenCalledWith('bot-ci'))

    fireEvent.click(screen.getByRole('switch', { name: 'settings.bots.tools.disable:github' }))
    await waitFor(() => expect(screen.getByText('settings.bots.tools.status.disabled')).toBeTruthy())

    fireEvent.click(screen.getByRole('button', { name: 'settings.bots.tools.remove:triage' }))
    fireEvent.click(screen.getByRole('button', { name: 'settings.bots.tools.confirmAction:triage' }))
    await waitFor(() => expect(screen.queryByText('triage')).toBeNull())

    fireEvent.click(screen.getByRole('button', { name: 'settings.bots.tools.deleteSecret:github_token' }))
    fireEvent.click(screen.getByRole('button', { name: 'settings.bots.tools.confirmAction:github_token' }))
    await waitFor(() => expect(screen.queryByText('GitHub PAT')).toBeNull())
  })
})
