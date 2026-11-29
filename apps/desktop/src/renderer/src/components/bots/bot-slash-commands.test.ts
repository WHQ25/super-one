import { describe, expect, it, vi } from 'vitest'
import type { TFunction } from 'i18next'
import { botApiFixture } from './bot-api-fixture'
import { botFixture } from '@/components/sidebar/bot-fixtures'
import { buildBotSlashCommands, executeBotSlashCommand, isLocalBotSlashCommand } from './bot-slash-commands'

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}))

const t = ((key: string) => key) as unknown as TFunction

describe('bot-slash-commands', () => {
  it('builds bot-exclusive commands with pause for active bots and deduped skills', () => {
    const commands = buildBotSlashCommands(t, { state: 'idle' }, ['deploy', 'new', '  ', 'triage', 'deploy'])
    expect(commands.map((c) => c.name)).toEqual(['new', 'home', 'settings', 'pause', 'compact', 'deploy', 'triage'])
    expect(commands.find((c) => c.name === 'deploy')?.isSkill).toBe(true)
    expect(commands.find((c) => c.name === 'compact')?.isSkill).toBe(false)
  })

  it('swaps pause for resume when the bot is paused', () => {
    const commands = buildBotSlashCommands(t, { state: 'paused' }, [])
    expect(commands.map((c) => c.name)).toEqual(['new', 'home', 'settings', 'resume', 'compact'])
  })

  it('executes local bot slash commands and leaves harness commands unhandled', async () => {
    const bot = botFixture({ id: 'bot-ci', name: 'CI Watcher' })
    const api = botApiFixture([bot])
    const rotateSpy = vi.spyOn(api, 'rotateHome')
    const pauseSpy = vi.spyOn(api, 'setPaused')
    const openHomeTab = vi.fn()
    const openSettingsTab = vi.fn()
    const switchSession = vi.fn(async () => {})
    const deps = { api, openHomeTab, openSettingsTab, switchSession }

    expect(isLocalBotSlashCommand('compact')).toBe(false)
    expect(await executeBotSlashCommand('compact', bot, t, deps)).toBe(false)

    expect(await executeBotSlashCommand('home', bot, t, deps)).toBe(true)
    expect(openHomeTab).toHaveBeenCalledWith('bot-ci', 'CI Watcher')

    expect(await executeBotSlashCommand('settings', bot, t, deps)).toBe(true)
    expect(openSettingsTab).toHaveBeenCalledWith('bot-ci', 'CI Watcher')

    expect(await executeBotSlashCommand('new', bot, t, deps)).toBe(true)
    expect(rotateSpy).toHaveBeenCalledWith('bot-ci')
    expect(switchSession).toHaveBeenCalledWith('/bots/bot-ci', 'home-bot-ci-2')

    expect(await executeBotSlashCommand('pause', bot, t, deps)).toBe(true)
    expect(pauseSpy).toHaveBeenCalledWith('bot-ci', true)

    expect(await executeBotSlashCommand('resume', bot, t, deps)).toBe(true)
    expect(pauseSpy).toHaveBeenCalledWith('bot-ci', false)
  })
})
