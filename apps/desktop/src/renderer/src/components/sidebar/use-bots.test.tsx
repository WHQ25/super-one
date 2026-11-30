/** @vitest-environment jsdom */
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BotSummary } from '@superone/shared/bot'
import { botApiFixture } from '../bots/bot-api-fixture'
import { botFixture } from './bot-fixtures'
import { useBots } from './use-bots'

afterEach(cleanup)

function Names({ api, enabled = true }: { api: ReturnType<typeof botApiFixture>; enabled?: boolean }) {
  return <p data-testid="names">{useBots(enabled, api).map((bot) => bot.name).join(',')}</p>
}

describe('useBots', () => {
  it('shares one list and one subscription between every reader, and stops when the last one leaves', async () => {
    const fixture = botApiFixture([botFixture({ id: 'a', name: 'Ops' })])
    let bots: BotSummary[] = [botFixture({ id: 'a', name: 'Ops' })]
    let changed: (() => void) | null = null
    const stop = vi.fn(() => { changed = null })
    const api = {
      ...fixture,
      list: vi.fn(async () => bots),
      onChanged: vi.fn((listener: () => void) => { changed = listener; return stop }),
    }
    const view = render(<><Names api={api} /><Names api={api} /><Names api={api} enabled={false} /></>)
    await waitFor(() => expect(screen.getAllByTestId('names').map((node) => node.textContent)).toEqual(['Ops', 'Ops', '']))
    expect(api.list).toHaveBeenCalledTimes(1)
    expect(api.onChanged).toHaveBeenCalledTimes(1)

    bots = [...bots, botFixture({ id: 'b', name: 'QA' })]
    act(() => changed?.())
    await waitFor(() => expect(screen.getAllByTestId('names')[1]!.textContent).toBe('Ops,QA'))
    expect(api.list).toHaveBeenCalledTimes(2)

    view.unmount()
    expect(stop).toHaveBeenCalledTimes(1)
    expect(changed).toBeNull()

    // A reader that comes later does not start from the list the last one left.
    bots = [botFixture({ id: 'c', name: 'Docs' })]
    render(<Names api={api} />)
    expect(screen.getByTestId('names').textContent).toBe('')
    await waitFor(() => expect(screen.getByTestId('names').textContent).toBe('Docs'))
  })

  it('keeps the newest list when an older request answers last', async () => {
    const answers: Array<(bots: BotSummary[]) => void> = []
    let changed: (() => void) | null = null
    const api = {
      ...botApiFixture([]),
      list: vi.fn(() => new Promise<BotSummary[]>((resolve) => answers.push(resolve))),
      onChanged: vi.fn((listener: () => void) => { changed = listener; return () => {} }),
    }
    render(<Names api={api} />)
    act(() => changed?.())
    await act(async () => answers[1]!([botFixture({ id: 'new', name: 'New' })]))
    await act(async () => answers[0]!([botFixture({ id: 'old', name: 'Old' })]))
    expect(screen.getByTestId('names').textContent).toBe('New')
  })
})
