/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BotFilesPanel } from './BotFilesPanel'
import { botApiFixture } from './bot-api-fixture'
import { botFixture } from '../sidebar/bot-fixtures'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

afterEach(cleanup)

describe('BotFilesPanel', () => {
  it('never keeps one file\'s text in the editor of a file that failed to load', async () => {
    const fixture = botApiFixture([botFixture()], {
      soul: '# Soul\n',
      notes: { 'release.md': { text: 'Body.', view: { title: 'Release', description: 'Steps.', deprecated: false, parsed: true } } },
    })
    const writeFile = vi.fn(fixture.writeFile)
    const api = {
      ...fixture,
      writeFile,
      readFile: async (botId: string, file: Parameters<typeof fixture.readFile>[1]) => {
        if (file.kind === 'note') throw new Error('The note could not be read.')
        return fixture.readFile(botId, file)
      },
    }
    render(<BotFilesPanel botId="bot-ci" api={api} />)
    const editor = () => screen.getByRole('textbox') as HTMLTextAreaElement
    await waitFor(() => expect(editor().value).toBe('# Soul\n'))

    fireEvent.click(await screen.findByRole('button', { name: /release\.md/ }))
    await waitFor(() => expect(editor().getAttribute('aria-label')).toBe('release.md'))
    // Let the failed read settle.
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(editor().value).toBe('')
    expect(editor().disabled).toBe(true)
    expect((screen.getByRole('button', { name: /common\.save/ }) as HTMLButtonElement).disabled).toBe(true)
    expect(writeFile).not.toHaveBeenCalled()
  })
})
