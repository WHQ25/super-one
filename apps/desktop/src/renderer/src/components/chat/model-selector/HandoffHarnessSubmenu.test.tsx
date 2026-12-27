/** @vitest-environment jsdom */

import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import type { SuggestionHarnessOption } from '@superone/shared/suggestion-harness-order'
import type { BotSummary } from '@superone/shared/bot'
import { en } from '@superone/shared/i18n/en'
import { botFixture } from '@/components/sidebar/bot-fixtures'
import { useAppStore } from '@/stores/app'
import { createDefaultPerSessionState, createDefaultProjectState, SessionScopeProvider, useChatStore } from '@/stores/chat'
import { GroupedModelEffortSelector } from './GroupedModelEffortSelector'
import { HandoffHarnessSubmenu, HandoffHarnessSubmenuView, ModelSelectorFooterContext } from './HandoffHarnessSubmenu'

const botsMock = vi.hoisted(() => ({ list: [] as BotSummary[] }))

vi.mock('@/components/sidebar/use-bots', () => ({
  useBots: (enabled: boolean) => (enabled ? botsMock.list : []),
}))

vi.mock('@/hooks/use-project-harness-catalog', () => ({
  useProjectHarnessCatalog: () => [
    { id: 'claude', enabled: true, state: 'ready' },
    { id: 'codex', enabled: true, state: 'ready' },
  ],
}))

vi.mock('@/components/chat/chat-suggestions/use-bootstrap-harnesses', () => ({
  useBootstrapHarnesses: () => null,
}))

const OPTIONS: SuggestionHarnessOption[] = [
  { key: 'claude', provider: 'claude', acpAgentId: null, label: 'Claude Code', sessionCount: 0 },
  { key: 'codex', provider: 'codex', acpAgentId: null, label: 'Codex', sessionCount: 0 },
  { key: 'acp-antigravity', provider: 'acp-antigravity', acpAgentId: 'antigravity', label: 'Antigravity', sessionCount: 0 },
]

function renderWithFooter(
  footer: React.ReactNode,
  overrides: Partial<React.ComponentProps<typeof GroupedModelEffortSelector>> = {},
) {
  render(
    <ModelSelectorFooterContext.Provider value={footer}>
      <GroupedModelEffortSelector
        models={[{ id: 'gemini-helium', name: 'Gemini Helium' }]}
        selectedModelId="gemini-helium"
        onSelectModel={vi.fn()}
        effortOptions={[
          { value: 'low', label: 'Low' },
          { value: 'high', label: 'High' },
        ]}
        selectedEffort="high"
        onSelectEffort={vi.fn()}
        providers={[
          { id: 'antigravity-account:1', brand: 'antigravity', name: 'user@example.com' },
          { id: 'superapi', brand: 'superapi', name: 'SuperAPI' },
        ]}
        selectedProviderId="antigravity-account:1"
        onSelectProvider={vi.fn()}
        onManageProviders={vi.fn()}
        {...overrides}
      />
    </ModelSelectorFooterContext.Provider>,
  )
}

describe('HandoffHarnessSubmenu with inline Provider', () => {
  it('shows inline provider expansion and Hand Off to submenu in the model list view', async () => {
    const user = userEvent.setup()
    const onSelect = vi.fn()
    const onSelectProvider = vi.fn()
    renderWithFooter(
      <HandoffHarnessSubmenuView options={OPTIONS} activeKey="acp-antigravity" onSelect={onSelect} />,
      { onSelectProvider },
    )

    const copy = en.chatModelSelector
    await user.click(screen.getByRole('button', { name: /Gemini Helium/ }))
    expect(screen.queryByRole('menuitem', { name: new RegExp(copy.handOffTo) })).not.toBeInTheDocument()

    await user.click(within(screen.getByRole('menu')).getByRole('button', { name: 'Gemini Helium' }))
    expect(screen.queryByText('Provider settings')).not.toBeInTheDocument()
    const trigger = screen.getByRole('menuitem', { name: new RegExp(copy.handOffTo) })
    expect(trigger).toHaveTextContent(copy.handOffToDescription)

    await user.hover(trigger)
    const codexItem = await screen.findByRole('menuitem', { name: 'Codex' })
    expect(screen.getByRole('menuitem', { name: /Antigravity/ })).toHaveTextContent(copy.handOffToCurrent)
    codexItem.focus()
    await user.keyboard('{Enter}')
    expect(onSelect).toHaveBeenCalledWith(OPTIONS[1])
  })

  it('expands providers inline without Provider settings', async () => {
    const user = userEvent.setup()
    const onSelectProvider = vi.fn()
    renderWithFooter(
      <HandoffHarnessSubmenuView options={OPTIONS} activeKey="acp-antigravity" onSelect={vi.fn()} />,
      { effortOptions: [], onSelectProvider },
    )

    await user.click(screen.getByRole('button', { name: /Gemini Helium/ }))
    await user.click(screen.getByText('user@example.com'))
    const superApiItem = await screen.findByRole('menuitem', { name: /SuperAPI/ })
    expect(screen.queryByText('Provider settings')).not.toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: new RegExp(en.chatModelSelector.handOffTo) })).toBeInTheDocument()
    superApiItem.focus()
    await user.keyboard('{Enter}')
    expect(onSelectProvider).toHaveBeenCalledWith('superapi')
  })

  it('disables Hand Off to when a disabledReason is provided', async () => {
    const user = userEvent.setup()
    renderWithFooter(
      <HandoffHarnessSubmenuView
        options={OPTIONS}
        activeKey="claude"
        disabledReason="Wait until this session is idle to hand off"
        onSelect={vi.fn()}
      />,
      { effortOptions: [] },
    )

    await user.click(screen.getByRole('button', { name: /Gemini Helium/ }))
    expect(screen.getByRole('menuitem', { name: new RegExp(en.chatModelSelector.handOffTo) })).toHaveAttribute('aria-disabled', 'true')
  })
})

describe('HandoffHarnessSubmenu visibility in bot DM sessions', () => {
  const bot = botFixture({ id: 'bot-1', homePath: '/bots/helper', homeSessionId: 'bot-dm-1' })

  function seedSession(projectPath: string, sessionId: string) {
    const base = createDefaultProjectState()
    const perSession = createDefaultPerSessionState()
    useChatStore.setState({
      activeProject: projectPath,
      projectSessions: {
        [projectPath]: {
          ...base,
          _activeSessionId: sessionId,
          _sessions: {
            [sessionId]: {
              ...perSession,
              hostSessionOwned: true,
              status: 'idle',
              preferredProvider: 'claude',
              sessionProvider: 'claude',
            },
          },
        },
      },
    })
  }

  beforeEach(() => {
    botsMock.list = [bot]
    useAppStore.setState({ experimentalBotsEnabled: true })
  })

  it('hides Hand Off to New Session inside a local bot DM session', async () => {
    seedSession('/bots/helper', 'bot-dm-1')
    const user = userEvent.setup()
    renderWithFooter(
      <SessionScopeProvider value={{ projectPath: '/bots/helper', sessionId: 'bot-dm-1' }}>
        <HandoffHarnessSubmenu />
      </SessionScopeProvider>,
      { effortOptions: [] },
    )

    await user.click(screen.getByRole('button', { name: /Gemini Helium/ }))
    expect(screen.queryByRole('menuitem', { name: new RegExp(en.chatModelSelector.handOffTo) })).not.toBeInTheDocument()
  })

  it('hides Hand Off to New Session inside a remote bot DM session matched by homeSessionId', async () => {
    seedSession('remote:node-1:/bots/helper', 'bot-dm-1')
    const user = userEvent.setup()
    renderWithFooter(
      <SessionScopeProvider value={{ projectPath: 'remote:node-1:/bots/helper', sessionId: 'bot-dm-1' }}>
        <HandoffHarnessSubmenu />
      </SessionScopeProvider>,
      { effortOptions: [] },
    )

    await user.click(screen.getByRole('button', { name: /Gemini Helium/ }))
    expect(screen.queryByRole('menuitem', { name: new RegExp(en.chatModelSelector.handOffTo) })).not.toBeInTheDocument()
  })

  it('keeps Hand Off to New Session visible in a regular session', async () => {
    seedSession('/projects/app', 'session-1')
    const user = userEvent.setup()
    renderWithFooter(
      <SessionScopeProvider value={{ projectPath: '/projects/app', sessionId: 'session-1' }}>
        <HandoffHarnessSubmenu />
      </SessionScopeProvider>,
      { effortOptions: [] },
    )

    await user.click(screen.getByRole('button', { name: /Gemini Helium/ }))
    expect(screen.getByRole('menuitem', { name: new RegExp(en.chatModelSelector.handOffTo) })).toBeInTheDocument()
  })

  it('keeps Hand Off to New Session visible in a plainSession scope on a bot home path', async () => {
    seedSession('/bots/helper', 'bot-dm-1')
    const user = userEvent.setup()
    renderWithFooter(
      <SessionScopeProvider value={{ projectPath: '/bots/helper', sessionId: 'bot-dm-1', plainSession: true }}>
        <HandoffHarnessSubmenu />
      </SessionScopeProvider>,
      { effortOptions: [] },
    )

    await user.click(screen.getByRole('button', { name: /Gemini Helium/ }))
    expect(screen.getByRole('menuitem', { name: new RegExp(en.chatModelSelector.handOffTo) })).toBeInTheDocument()
  })
})
