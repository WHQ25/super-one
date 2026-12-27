/** @vitest-environment jsdom */
import { renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { TFunction } from 'i18next'
import { botHomeIdFor } from '@superone/shared/bot-home'
import { botApiFixture } from './bot-api-fixture'
import { botFixture } from '@/components/sidebar/bot-fixtures'
import { botPauseMessage } from './bot-pause'
import { buildBotSlashCommands, executeBotSlashCommand, isLocalBotSlashCommand, parseLocalBotSlashCommand, useBotSlashCommands } from './bot-slash-commands'

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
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

    const homeSwitchSession = vi.fn(async () => {})
    const homeApi = { ...api, homeOpen: vi.fn() }
    expect(await executeBotSlashCommand('new', bot, t, { ...deps, api: homeApi, switchSession: homeSwitchSession })).toBe(true)
    expect(homeSwitchSession).toHaveBeenCalledWith('/bots/bot-ci', botHomeIdFor('bot-ci'))

    expect(await executeBotSlashCommand('pause', bot, t, deps)).toBe(true)
    expect(pauseSpy).toHaveBeenCalledWith('bot-ci', true)

    expect(await executeBotSlashCommand('resume', bot, t, deps)).toBe(true)
    expect(pauseSpy).toHaveBeenCalledWith('bot-ci', false)

    expect(parseLocalBotSlashCommand('/learn')).toBeNull()
    expect(parseLocalBotSlashCommand('/learn reply pong to ping')).toBeNull()
    expect(isLocalBotSlashCommand('learn')).toBe(false)
  })

  it('says how many running work sessions a pause stopped', async () => {
    const { toast } = await import('sonner')
    const bot = botFixture({ id: 'bot-ci', name: 'CI Watcher' })
    const deps = { api: botApiFixture([bot], { stoppedOnPause: 2 }), openHomeTab: vi.fn(), openSettingsTab: vi.fn(), switchSession: vi.fn(async () => {}) }
    const say = ((key: string, options?: { count?: number }) => (options?.count ? `${key}:${options.count}` : key)) as unknown as TFunction
    await executeBotSlashCommand('pause', bot, say, deps)
    expect(toast.success).toHaveBeenLastCalledWith('bots.slash.pausedStopped:2')
    await executeBotSlashCommand('resume', bot, say, deps)
    expect(toast.success).toHaveBeenLastCalledWith('bots.slash.resumed')
    expect(botPauseMessage(say, 'CI Watcher', true, { stoppedWorkSessions: 0 })).toBe('bots.slash.paused')
  })

  it('settles without a bot even when the api changes identity every render', () => {
    const tools = vi.fn()
    const base = botApiFixture([])
    let api = { ...base, tools }
    let renders = 0
    const { result } = renderHook(() => {
      renders += 1
      // Fresh identity per render, capped so a regression fails instead of hanging the worker.
      if (renders < 50) api = { ...base, tools }
      return useBotSlashCommands(null, api)
    })
    expect(result.current).toEqual([])
    expect(tools).not.toHaveBeenCalled()
    expect(renders).toBeLessThan(5)
  })
})
