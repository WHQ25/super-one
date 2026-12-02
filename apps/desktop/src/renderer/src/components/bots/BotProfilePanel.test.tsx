// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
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
})
