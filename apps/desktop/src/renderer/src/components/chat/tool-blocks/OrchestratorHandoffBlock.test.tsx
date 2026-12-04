/** @vitest-environment jsdom */

import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { OrchestratorHandoffBlockPresenter } from '@superone/chat-view/presenters/OrchestratorHandoffBlock'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}))

describe('OrchestratorHandoffBlockPresenter', () => {
  it('renders dispatch handoff collapsed by default and expands full plan on click', () => {
    render(
      <OrchestratorHandoffBlockPresenter
        direction="to-executor"
        params={{ plan: '## Step 1: Fix waitForIdle\nReplace turnEnded with waitForIdle.' }}
        isStreaming={false}
      />,
    )

    const root = screen.getByTestId('orchestrator-handoff')
    expect(root.getAttribute('data-direction')).toBe('to-executor')
    expect(screen.getByText('chat.orchestrator.handoffToExecutor')).toBeInTheDocument()
    expect(screen.getByText('Step 1: Fix waitForIdle')).toBeInTheDocument()
    expect(screen.queryByText('chat.orchestrator.planLabel')).not.toBeInTheDocument()

    const toggle = screen.getByRole('button')
    expect(toggle.getAttribute('aria-expanded')).toBe('false')

    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByText('chat.orchestrator.planLabel')).toBeInTheDocument()
    expect(screen.getByText(/Replace turnEnded with waitForIdle\./)).toBeInTheDocument()
  })

  it('renders report handoff back to planner and expands status report on click', () => {
    render(
      <OrchestratorHandoffBlockPresenter
        direction="to-planner"
        params={{ reason: 'Status report:\n- Step 1: Done.\n- Step 2: Verified.' }}
        isStreaming={false}
      />,
    )

    const root = screen.getByTestId('orchestrator-handoff')
    expect(root.getAttribute('data-direction')).toBe('to-planner')
    expect(screen.getByText('chat.orchestrator.handoffToPlanner')).toBeInTheDocument()
    expect(screen.getByText('Step 1: Done.')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button'))
    expect(screen.getByText('chat.orchestrator.reportLabel')).toBeInTheDocument()
    expect(screen.getByText(/Step 2: Verified\./)).toBeInTheDocument()
  })

  it('shows streaming label and disables expansion while streaming', () => {
    render(
      <OrchestratorHandoffBlockPresenter
        direction="to-executor"
        params={{ plan: '## Step 1\nDrafting plan' }}
        isStreaming
      />,
    )

    expect(screen.getByText('chat.orchestrator.handingOffToExecutor…')).toBeInTheDocument()
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })

  it('falls back to description summary when full body is omitted in shell mode', () => {
    render(
      <OrchestratorHandoffBlockPresenter
        direction="to-executor"
        params={{ description: 'Update bot-voice.ts' }}
        isStreaming={false}
      />,
    )

    expect(screen.getByText('Update bot-voice.ts')).toBeInTheDocument()
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })

  it('renders error and denied details when expanded', () => {
    render(
      <OrchestratorHandoffBlockPresenter
        direction="to-planner"
        params={{ reason: 'Partial progress' }}
        result="Handoff failed due to timeout"
        isStreaming={false}
        isError
      />,
    )

    expect(screen.getByText('chat.toolBlock.error')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button'))
    expect(screen.getByText('Handoff failed due to timeout')).toBeInTheDocument()
  })

  it('renders compact header-only row when allowExpand is false', () => {
    render(
      <OrchestratorHandoffBlockPresenter
        direction="to-executor"
        params={{ plan: 'Step 1: Run tests' }}
        isStreaming={false}
        allowExpand={false}
      />,
    )

    expect(screen.getByText('chat.orchestrator.handoffToExecutor')).toBeInTheDocument()
    expect(screen.getByText('Step 1: Run tests')).toBeInTheDocument()
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })
})
