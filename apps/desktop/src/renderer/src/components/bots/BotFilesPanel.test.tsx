/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BotFilesPanel } from './BotFilesPanel'
import { botApiFixture } from './bot-api-fixture'
import { botFixture } from '../sidebar/bot-fixtures'

const { openFileTab } = vi.hoisted(() => ({ openFileTab: vi.fn() }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('@/lib/activity/activity-panel-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/activity/activity-panel-api')>()
  return { ...actual, openFileTab, openNewFileTab: openFileTab }
})

afterEach(() => {
  cleanup()
  openFileTab.mockClear()
})

describe('BotFilesPanel', () => {
  it('renders bot files as clickable FileChips that open in a tab', async () => {
    const api = botApiFixture([botFixture()], {
      soul: '# Soul\n',
      notes: { 'release.md': { text: 'Body.', view: { title: 'Release', description: 'Steps.', deprecated: false, parsed: true } } },
    })
    render(<BotFilesPanel botId="bot-ci" api={api} />)

    const soulChip = await screen.findByText('SOUL.md')
    fireEvent.click(soulChip)
    await waitFor(() => expect(openFileTab).toHaveBeenCalledWith(expect.stringContaining('SOUL.md')))

    const noteChip = await screen.findByText('release.md')
    fireEvent.click(noteChip)
    await waitFor(() => expect(openFileTab).toHaveBeenCalledWith(expect.stringContaining('release.md')))
  })
})
