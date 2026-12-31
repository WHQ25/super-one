/** @vitest-environment jsdom */
import { cleanup, act, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BotActiveSessionActivity } from '@superone/shared/bot-home'
import { BotWorkingStatusLine } from '@superone/chat-view/presenters/BotWorkingStatusLine'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, string | number>) => {
      if (key === 'bots.chat.activity.parallelSummary') return `正在同步推进 ${params?.count} 件事`
      if (key === 'bots.chat.activity.singleSummary') return '正在推进 1 件事'
      if (key === 'bots.chat.activity.browsingSite') return `正在查看 ${params?.site}`
      if (key === 'bots.chat.activity.runningTests') return '正在运行单元测试'
      return key
    },
    i18n: { resolvedLanguage: 'zh', language: 'zh' },
  }),
}))

const BOT = { name: 'SuperBot', isMain: true }

const ACTIVITIES: BotActiveSessionActivity[] = [
  {
    sessionId: 's1',
    environmentId: 'local',
    harnessId: 'claude',
    title: '修复登录超时',
    startedAt: new Date(Date.now() - 80_000).toISOString(),
    updatedAt: new Date().toISOString(),
    signal: {
      source: 'todo',
      kind: 'custom',
      text: '正在修改重试逻辑',
      todoStep: { current: 2, total: 5 },
    },
  },
  {
    sessionId: 's2',
    environmentId: 'local',
    harnessId: 'codex',
    title: '调研竞品定价',
    startedAt: new Date(Date.now() - 35_000).toISOString(),
    updatedAt: new Date().toISOString(),
    signal: {
      source: 'tool',
      kind: 'browse_web',
      target: 'linear.app',
    },
  },
]

afterEach(() => {
  cleanup()
})

describe('BotWorkingStatusLine', () => {
  it('hides todo step count and duration when collapsed, and shows them when expanded even for a single session', () => {
    const onOpenSession = vi.fn()
    const { container } = render(
      <BotWorkingStatusLine
        bot={BOT}
        activities={[ACTIVITIES[0]!]}
        onOpenSession={onOpenSession}
      />,
    )

    const toggle = container.querySelector('[data-bot-working-toggle]') as HTMLButtonElement
    expect(toggle.textContent).toContain('正在修改重试逻辑')
    expect(toggle.textContent).not.toContain('(2/5)')
    expect(container.querySelector('[data-bot-activity-duration]')).toBeNull()
    expect(onOpenSession).not.toHaveBeenCalled()

    fireEvent.click(toggle)
    expect(onOpenSession).not.toHaveBeenCalled()
    expect(container.querySelector('[data-bot-activity-text]')?.textContent).toBe('正在修改重试逻辑 (2/5)')
    expect(container.querySelector('[data-bot-activity-duration]')).not.toBeNull()

    const chip = container.querySelector('[data-bot-activity-chip]') as HTMLButtonElement
    fireEvent.click(chip)
    expect(onOpenSession).toHaveBeenCalledWith(ACTIVITIES[0])
  })

  it('rotates across multiple sessions while collapsed and pauses on hover', () => {
    vi.useFakeTimers()
    try {
      const { container } = render(
        <BotWorkingStatusLine
          bot={BOT}
          activities={ACTIVITIES}
          rotateIntervalMs={1000}
        />,
      )

      const count = () => container.querySelector('[data-bot-working-count]')?.textContent
      expect(count()).toBe('1/2')

      act(() => { vi.advanceTimersByTime(1000) })
      expect(count()).toBe('2/2')

      const toggle = container.querySelector('[data-bot-working-toggle]') as HTMLButtonElement
      fireEvent.mouseEnter(toggle)
      act(() => { vi.advanceTimersByTime(2000) })
      expect(count()).toBe('2/2')

      fireEvent.mouseLeave(toggle)
      act(() => { vi.advanceTimersByTime(1000) })
      expect(count()).toBe('1/2')
    } finally {
      vi.useRealTimers()
    }
  })

  it('renders transparent session chip without stop button', () => {
    const onOpenSession = vi.fn()
    const { container } = render(
      <BotWorkingStatusLine
        bot={BOT}
        activities={ACTIVITIES}
        defaultExpanded
        onOpenSession={onOpenSession}
      />,
    )

    const chip = container.querySelector('[data-bot-activity-chip]') as HTMLButtonElement
    expect(chip.className).not.toContain('bg-muted')
    expect(container.querySelector('[data-bot-activity-stop]')).toBeNull()
  })
})
