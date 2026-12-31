// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { BotTaskSuggestionToolBlock } from './BotTaskSuggestionToolBlock'
import type { TaskSuggestionSpec } from '@superone/shared/generative-ui/native-widgets'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => {
      const map: Record<string, string> = {
        'chat.toolBlock.suggestedTask.suggestedTask': 'Suggested Task',
        'chat.toolBlock.suggestedTask.launch': 'Launch',
        'chat.toolBlock.suggestedTask.launched': 'Launched',
        'chat.toolBlock.suggestedTask.dismissed': 'Dismissed',
        'chat.toolBlock.suggestedTask.unavailable': 'Unavailable',
        'chat.toolBlock.suggestedTask.showPrompt': 'Show Prompt',
        'chat.toolBlock.suggestedTask.hidePrompt': 'Hide Prompt',
      }
      return map[key] ?? key
    },
  }),
}))

const baseSpec: TaskSuggestionSpec = {
  suggestionId: 'sug-1',
  botId: 'bot-1',
  homeBound: true,
  title: 'Fix flaky auth test',
  tldr: 'Restore real timers in afterEach',
  prompt: 'Update `auth.spec.ts` to call `vi.useRealTimers()`.',
  state: 'pending',
}

describe('BotTaskSuggestionToolBlock', () => {
  const originalApp = (window as unknown as { app?: unknown }).app

  afterEach(() => {
    cleanup()
    ;(window as unknown as { app?: unknown }).app = originalApp
  })

  it('never launches on render or remount and launches only on explicit click', async () => {
    const homeLaunchSuggestion = vi.fn(async () => ({ launched: true, deduplicated: false, requestId: 'req-1' }))
    ;(window as unknown as { app: { bots: { homeLaunchSuggestion: typeof homeLaunchSuggestion } } }).app = {
      bots: { homeLaunchSuggestion },
    }

    const first = render(<BotTaskSuggestionToolBlock spec={baseSpec} />)
    expect(homeLaunchSuggestion).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Launch' })).toBeTruthy()

    first.unmount()
    render(<BotTaskSuggestionToolBlock spec={baseSpec} />)
    expect(homeLaunchSuggestion).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Launch' }))
    await waitFor(() => {
      expect(homeLaunchSuggestion).toHaveBeenCalledTimes(1)
      expect(homeLaunchSuggestion).toHaveBeenCalledWith({ botId: 'bot-1', suggestionId: 'sug-1' })
    })
    await waitFor(() => {
      expect(screen.getByText('Launched')).toBeTruthy()
      expect(screen.queryByRole('button', { name: 'Launch' })).toBeNull()
    })
  })

  it('renders cross-device launched state without Launch button and handles unavailable host API', () => {
    const homeLaunchSuggestion = vi.fn()
    ;(window as unknown as { app: { bots: { homeLaunchSuggestion: typeof homeLaunchSuggestion } } }).app = {
      bots: { homeLaunchSuggestion },
    }

    render(<BotTaskSuggestionToolBlock spec={{ ...baseSpec, state: 'launched', launchedRequestId: 'req-9' }} />)
    expect(screen.getByText('Launched')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Launch' })).toBeNull()
    expect(homeLaunchSuggestion).not.toHaveBeenCalled()

    cleanup()
    ;(window as unknown as { app?: unknown }).app = undefined
    render(<BotTaskSuggestionToolBlock spec={baseSpec} />)
    expect(screen.getByText('Unavailable')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Launch' })).toBeNull()

    cleanup()
    const launchSpy = vi.fn()
    ;(window as unknown as { app: { bots: { homeLaunchSuggestion: typeof launchSpy } } }).app = {
      bots: { homeLaunchSuggestion: launchSpy },
    }
    render(<BotTaskSuggestionToolBlock spec={{ ...baseSpec, homeBound: false }} />)
    expect(screen.queryByRole('button', { name: 'Launch' })).toBeNull()
    expect(launchSpy).not.toHaveBeenCalled()
  })
})
