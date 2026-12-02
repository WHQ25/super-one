/** @vitest-environment jsdom */
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BotToolBlockPresenter, isBotToolName } from '@superone/chat-view/presenters/BotToolBlock'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

afterEach(cleanup)

describe('BotToolBlockPresenter', () => {
  it('recognizes bot_tools_reload and bot_request_secret', () => {
    expect(isBotToolName('bot_tools_reload')).toBe(true)
    expect(isBotToolName('bot_request_secret')).toBe(true)
  })

  it('renders bot_tools_reload across reloaded, pending, and failed states', () => {
    const { rerender } = render(
      <BotToolBlockPresenter
        toolName="bot_tools_reload"
        params={{ scope: 'mcp' }}
        result={JSON.stringify({
          ok: true,
          status: 'reloaded',
          mode: 'live',
          added: ['server:github'],
          removed: [],
          servers: [{ name: 'github', status: 'connected' }],
        })}
      />,
    )
    expect(screen.getByText('chat.toolBlock.bot.toolsReloaded')).toBeTruthy()
    expect(screen.getByText('+github')).toBeTruthy()

    rerender(
      <BotToolBlockPresenter
        toolName="bot_tools_reload"
        params={{ scope: 'mcp' }}
        result={JSON.stringify({ ok: true, status: 'pending_reload', mode: 'rebuild', added: [], removed: [], servers: [] })}
      />,
    )
    expect(screen.getByText('chat.toolBlock.bot.toolsReloadPending')).toBeTruthy()

    rerender(
      <BotToolBlockPresenter
        toolName="bot_tools_reload"
        params={{ scope: 'mcp' }}
        result={JSON.stringify({ ok: false, status: 'error', message: 'spawn ENOENT' })}
        isError
      />,
    )
    expect(screen.getByText('chat.toolBlock.bot.reloadTools')).toBeTruthy()
    expect(screen.getByText('spawn ENOENT')).toBeTruthy()
  })

  it('renders bot_request_secret without exposing plaintext values', () => {
    const { rerender } = render(
      <BotToolBlockPresenter
        toolName="bot_request_secret"
        params={{ name: 'github_token', label: 'GitHub PAT' }}
        isStreaming
      />,
    )
    expect(screen.getByText('chat.toolBlock.bot.requestingSecret')).toBeTruthy()
    expect(screen.getByText('GitHub PAT')).toBeTruthy()

    rerender(
      <BotToolBlockPresenter
        toolName="bot_request_secret"
        params={{ name: 'github_token', label: 'GitHub PAT' }}
        result={JSON.stringify({ status: 'saved', name: 'github_token', ref: '${superone:secret:github_token}' })}
      />,
    )
    expect(screen.getByText('chat.toolBlock.bot.secretSaved')).toBeTruthy()
  })
})
