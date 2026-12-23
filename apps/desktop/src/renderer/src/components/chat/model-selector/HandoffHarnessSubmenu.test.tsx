/** @vitest-environment jsdom */

import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { SuggestionHarnessOption } from '@superone/shared/suggestion-harness-order'
import { en } from '@superone/shared/i18n/en'
import { GroupedModelEffortSelector } from './GroupedModelEffortSelector'
import { HandoffHarnessSubmenuView, ModelSelectorFooterContext } from './HandoffHarnessSubmenu'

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
