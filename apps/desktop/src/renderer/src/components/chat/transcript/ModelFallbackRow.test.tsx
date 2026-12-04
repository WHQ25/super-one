/** @vitest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react'
import type { ModelOption } from '@superone/shared/agent-types'
import { describe, expect, it } from 'vitest'
import { ModelFallbackRow, resolveModelDisplayName, shortModelName } from '@superone/chat-view/presenters/ModelFallbackRow'

const CATALOG = [
  { id: 'claude-opus-5', name: 'Opus 5', description: '' },
  { id: 'claude-fable-5', name: 'Fable 5', description: '' },
] as ModelOption[]

describe('model fallback row', () => {
  it('renders a single-line warning bar for session swaps with resolved model transition and reason pills', () => {
    const { container } = render(
      <ModelFallbackRow
        meta={{ trigger: 'overloaded', fromModel: 'claude-fable-5', toModel: 'claude-opus-5', scope: 'session' }}
        models={CATALOG}
      />,
    )

    const bar = container.querySelector('[data-model-fallback="overloaded"]')
    expect(bar).not.toBeNull()
    expect(bar).toHaveAttribute('role', 'note')
    expect(bar).toHaveAttribute('data-model-fallback-outcome', 'swapped')
    expect(bar).toHaveAttribute('data-model-fallback-scope', 'session')
    expect(bar?.className).toContain('bg-warning/10')
    expect(screen.getByText('Model Fallback')).toBeInTheDocument()
    expect(screen.getByText('Fable 5 → Opus 5')).toBeInTheDocument()
    expect(screen.getByText('primary model overloaded')).toBeInTheDocument()
  })

  it('includes the refusal category pill when provided on a session swap', () => {
    render(
      <ModelFallbackRow
        meta={{
          trigger: 'refusal',
          fromModel: 'claude-fable-5',
          toModel: 'claude-opus-5',
          scope: 'session',
          refusalCategory: 'cyber',
        }}
        models={CATALOG}
      />,
    )

    expect(screen.getByText('Fable 5 → Opus 5')).toBeInTheDocument()
    expect(screen.getByText('primary model declined')).toBeInTheDocument()
    expect(screen.getByText('cyber')).toBeInTheDocument()
  })

  it('renders local swaps as a compact orphan notice badge whose popover clarifies the session model is unchanged', () => {
    render(
      <ModelFallbackRow
        meta={{ trigger: 'refusal', fromModel: 'claude-fable-5', toModel: 'claude-opus-5', scope: 'local' }}
        models={CATALOG}
      />,
    )

    const trigger = screen.getByRole('button', { name: 'Fallback · Opus 5' })
    expect(trigger).toHaveAttribute('data-model-fallback', 'refusal')
    expect(trigger).toHaveAttribute('data-model-fallback-scope', 'local')
    expect(trigger).toHaveAttribute('data-model-fallback-outcome', 'swapped')

    fireEvent.click(trigger)
    const dialog = screen.getByRole('dialog')
    expect(dialog).toHaveTextContent('This response came from Opus 5')
    expect(dialog).toHaveTextContent('Only this response used a fallback model (primary model declined). Your session model is unchanged.')
  })

  it('renders a refusal with no fallback as a compact declined badge with expandable refusal details', () => {
    render(
      <ModelFallbackRow
        meta={{ trigger: 'refusal', fromModel: 'claude-fable-5', outcome: 'declined', refusalCategory: 'cyber' }}
        models={CATALOG}
      />,
    )

    const trigger = screen.getByRole('button', { name: 'Fable 5 declined' })
    expect(trigger).toHaveAttribute('data-model-fallback-outcome', 'declined')

    fireEvent.click(trigger)
    const dialog = screen.getByRole('dialog')
    expect(dialog).toHaveTextContent('No fallback model was available.')
    expect(screen.queryByText('cyber')).toBeNull()

    const detailsToggle = screen.getByRole('button', { name: 'Details' })
    fireEvent.click(detailsToggle)
    expect(dialog).toHaveTextContent('cyber')
    expect(dialog).toHaveTextContent('claude-fable-5')
  })

  it('falls back to a generic warning bar when the harness names no target or source model', () => {
    render(<ModelFallbackRow meta={{ trigger: 'last_resort' }} />)

    expect(screen.getByText('Model Fallback')).toBeInTheDocument()
    expect(screen.getByText('no preferred model available')).toBeInTheDocument()
  })

  it('shows an unknown trigger raw instead of a missing translation key', () => {
    render(<ModelFallbackRow meta={{ trigger: 'quota_exhausted', toModel: 'claude-opus-5' }} models={CATALOG} />)

    expect(screen.getByText('Opus 5')).toBeInTheDocument()
    expect(screen.getByText('quota_exhausted')).toBeInTheDocument()
    expect(screen.queryByText(/chat\.modelFallback/)).not.toBeInTheDocument()
  })
})

describe('resolveModelDisplayName', () => {
  it('prefers the catalog display name', () => {
    expect(resolveModelDisplayName('claude-opus-5', CATALOG)).toBe('Opus 5')
  })

  it('matches a [1m] id against its base catalog entry', () => {
    expect(resolveModelDisplayName('claude-opus-5[1m]', CATALOG)).toBe('Opus 5')
  })

  it('degrades to a shortened id when the catalog has no entry', () => {
    expect(resolveModelDisplayName('claude-haiku-9', CATALOG)).toBe('haiku-9')
  })
})

describe('shortModelName', () => {
  it('strips the vendor prefix and the 1M-context suffix', () => {
    expect(shortModelName('claude-opus-5')).toBe('opus-5')
    expect(shortModelName('claude-sonnet-5[1m]')).toBe('sonnet-5')
  })

  it('returns null for an absent model so callers can pick a generic label', () => {
    expect(shortModelName(undefined)).toBeNull()
  })
})
