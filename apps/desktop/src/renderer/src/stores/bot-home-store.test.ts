// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { botHomeIdFor } from '@superone/shared/bot-home'
import { botFixture } from '@/components/sidebar/bot-fixtures'
import { patchSessionSettings } from '@/lib/session-client'
import {
  buildBotRuntimeFromSettingsPatch,
  updateBotRuntimeFromSettingsPatch,
  useBotHomeStore,
} from './bot-home-store'

describe('bot-home-store', () => {
  const originalApp = (window as unknown as { app?: unknown }).app
  const originalEnv = (window as unknown as { environment?: unknown }).environment

  afterEach(() => {
    useBotHomeStore.getState().clearBot('bot-grok')
    ;(window as unknown as { app?: unknown }).app = originalApp
    ;(window as unknown as { environment?: unknown }).environment = originalEnv
  })

  it('maps session settings patches onto BotRuntime and returns null when unchanged', () => {
    const base = { harnessId: 'acp-grok' as const, acpAgentId: 'grok-build', model: 'grok-3', effort: 'medium' }
    expect(buildBotRuntimeFromSettingsPatch(base, { model: 'grok-3' })).toBeNull()
    expect(buildBotRuntimeFromSettingsPatch(base, { model: 'grok-4', mode: 'high', permissionMode: 'auto' })).toEqual({
      harnessId: 'acp-grok',
      acpAgentId: 'grok-build',
      model: 'grok-4',
      effort: 'high',
      permissionMode: 'auto',
    })
    expect(buildBotRuntimeFromSettingsPatch(base, { model: null, effort: null })).toEqual({
      harnessId: 'acp-grok',
      acpAgentId: 'grok-build',
    })
  })

  it('intercepts patchSessionSettings for bot-home ids and persists via bots.update', async () => {
    const bot = botFixture({
      id: 'bot-grok',
      harnessId: 'acp-grok',
      acpAgentId: 'grok-build',
      spec: {
        ...botFixture().spec,
        runtime: { harnessId: 'acp-grok', acpAgentId: 'grok-build', model: 'grok-3' },
      },
    })
    const update = vi.fn(async ({ spec }) => ({ ...bot, spec }))
    const envPatch = vi.fn()
    ;(window as unknown as { app: unknown }).app = {
      bots: {
        list: vi.fn(async () => [bot]),
        update,
      },
    }
    ;(window as unknown as { environment: unknown }).environment = {
      patchSessionSettings: envPatch,
    }

    const res = await patchSessionSettings('/bots/bot-grok', botHomeIdFor('bot-grok'), { hostSessionOwned: true }, {
      model: 'grok-4',
      mode: 'high',
    })

    expect(envPatch).not.toHaveBeenCalled()
    expect(update).toHaveBeenCalledWith({
      id: 'bot-grok',
      spec: expect.objectContaining({
        runtime: expect.objectContaining({
          harnessId: 'acp-grok',
          model: 'grok-4',
          effort: 'high',
        }),
      }),
    })
    expect(res).toEqual({ sandboxMode: null })
  })

  it('updates runtime in store when updateBotRuntimeFromSettingsPatch succeeds', async () => {
    const botId = 'bot-grok'
    const homeId = botHomeIdFor(botId)
    const bot = botFixture({
      id: botId,
      harnessId: 'codex',
      spec: {
        ...botFixture().spec,
        runtime: { harnessId: 'codex', model: 'gpt-5' },
      },
    })
    useBotHomeStore.getState().upsertSnapshot(
      botId,
      {
        home: { kind: 'bot_home', botId, homeId, environmentId: 'local', projectPath: '/bots/bot-grok' },
        runtime: bot.spec.runtime,
        activeRevision: 'r1',
        lastWorkingRevision: 'r1',
        latestChangeSeq: 1,
        unreadCount: 0,
        readPosition: 0,
        previewText: null,
        pendingInteractions: [],
        activeTasks: [],
      },
      {
        home: { kind: 'bot_home', botId, homeId, environmentId: 'local', projectPath: '/bots/bot-grok' },
        runtime: bot.spec.runtime,
        entries: [],
        tasks: [],
        pendingInteractions: [],
        hasMore: false,
        nextBeforePosition: null,
        snapshotChangeSeq: 1,
      },
    )
    ;(window as unknown as { app: unknown }).app = {
      bots: {
        list: vi.fn(async () => [bot]),
        update: vi.fn(async ({ spec }) => ({ ...bot, spec })),
      },
    }

    await updateBotRuntimeFromSettingsPatch(botId, { model: 'gpt-5-codex', effort: 'high' })
    expect(useBotHomeStore.getState().byBotId[botId]?.runtime).toEqual({
      harnessId: 'codex',
      model: 'gpt-5-codex',
      effort: 'high',
    })
  })
})
