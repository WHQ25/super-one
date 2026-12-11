import { describe, expect, it } from 'vitest'
import type { ChatMessage, MessageMetadata } from './agent-types'
import { deriveSessionUsage, localDay, mergeUsageRows } from './usage-stats'

const DAY1 = new Date(2026, 11, 1, 10).toISOString()
const DAY2 = new Date(2026, 11, 2, 10).toISOString()

const user = (createdAt: string): ChatMessage => ({ id: `u-${createdAt}`, role: 'user', status: 'complete', content: [], createdAt, providerId: 'claude' })
const assistant = (createdAt: string, metadata?: MessageMetadata, status: ChatMessage['status'] = 'complete'): ChatMessage => ({
  id: `a-${createdAt}-${Math.random()}`, role: 'assistant', status, content: [], createdAt, providerId: 'claude', metadata,
})
const modelUsage = (input: number, output: number, cacheRead = 0) => ({
  inputTokens: input, outputTokens: output, cacheReadInputTokens: cacheRead, cacheCreationInputTokens: 0, costUSD: 0,
})

describe('deriveSessionUsage', () => {
  it('adds the rise of cumulative Claude totals to the day each message was written', () => {
    const { usage, activity } = deriveSessionUsage([
      user(DAY1),
      assistant(DAY1, { modelUsage: { 'claude-opus[1m]': modelUsage(100, 10, 1000) } }),
      user(DAY2),
      assistant(DAY2, { modelUsage: { 'claude-opus[1m]': modelUsage(150, 30, 2500) } }),
    ], 'claude', DAY1)

    expect(usage).toEqual([
      { day: localDay(DAY1), harness: 'claude', model: 'claude-opus', input_tokens: 100, output_tokens: 10, cache_read_tokens: 1000, cache_creation_tokens: 0 },
      { day: localDay(DAY2), harness: 'claude', model: 'claude-opus', input_tokens: 50, output_tokens: 20, cache_read_tokens: 1500, cache_creation_tokens: 0 },
    ])
    expect(activity).toEqual([
      { day: localDay(DAY1), harness: 'claude', sessions_started: 1, user_messages: 1, assistant_messages: 1 },
      { day: localDay(DAY2), harness: 'claude', sessions_started: 0, user_messages: 1, assistant_messages: 1 },
    ])
  })

  it('prefers Codex turn usage and otherwise adds the rise of the thread totals', () => {
    const codexUsage = (total: [number, number, number], last: [number, number, number] = [0, 0, 0]) => ({
      totalInputTokens: total[0], totalCachedInputTokens: total[1], totalOutputTokens: total[2],
      lastInputTokens: last[0], lastCachedInputTokens: last[1], lastOutputTokens: last[2],
    })
    const codex = (usage: ReturnType<typeof codexUsage>, threadId = 't') =>
      assistant(DAY1, { codex: { threadId, items: [], model: 'gpt-5', usage } })
    const { usage } = deriveSessionUsage([
      assistant(DAY1, { codex: { threadId: 't', items: [], model: 'gpt-5', usage: null, turnUsage: { inputTokens: 40, outputTokens: 5, cacheReadInputTokens: 60, cacheCreationInputTokens: 0 } } }),
      // A new thread counts its whole total; the next turn only its rise.
      codex(codexUsage([100, 40, 10])),
      codex(codexUsage([250, 140, 30])),
      // The counter restarted (new app-server process): the turn is the new total.
      codex(codexUsage([50, 20, 5])),
      // No totals at all: the last step is all there is.
      codex(codexUsage([0, 0, 0], [30, 10, 2]), 'old'),
    ], 'codex', DAY1)
    expect(usage).toEqual([
      // Per message (input excludes cached): 40/5/60, 60/10/40, 50/20/100, 30/5/20, 20/2/10.
      { day: localDay(DAY1), harness: 'codex', model: 'gpt-5', input_tokens: 200, output_tokens: 42, cache_read_tokens: 230, cache_creation_tokens: 0 },
    ])
  })

  it('adds each message usage for other harnesses, including interrupted turns, but counts only complete replies', () => {
    const usageInfo = { inputTokens: 10, outputTokens: 4, cacheReadInputTokens: 2, cacheCreationInputTokens: 0 }
    const { usage, activity } = deriveSessionUsage([
      assistant(DAY1, { usage: usageInfo, model: 'grok-4' }),
      assistant(DAY1, { usage: usageInfo, model: 'grok-4' }, 'interrupted'),
    ], 'grok', DAY1)
    expect(usage).toEqual([
      { day: localDay(DAY1), harness: 'grok', model: 'grok-4', input_tokens: 20, output_tokens: 8, cache_read_tokens: 4, cache_creation_tokens: 0 },
    ])
    expect(activity[0]).toMatchObject({ sessions_started: 1, assistant_messages: 1 })
  })

  it('falls back to the footer tokens older node messages keep when they have no usage', () => {
    const { usage } = deriveSessionUsage([assistant(DAY1, { consumedTokens: { input: 12, output: 3 } })], 'opencode', DAY1)
    expect(usage).toEqual([
      { day: localDay(DAY1), harness: 'opencode', model: 'opencode', input_tokens: 12, output_tokens: 3, cache_read_tokens: 0, cache_creation_tokens: 0 },
    ])
  })
})

describe('mergeUsageRows', () => {
  it('sums rows that differ only by the Claude 1M alias', () => {
    const row = { day: '2026-12-01', harness: 'claude' as const, input_tokens: 1, output_tokens: 1, cache_read_tokens: 1, cache_creation_tokens: 1 }
    expect(mergeUsageRows([{ ...row, model: 'opus[1m]' }, { ...row, model: 'opus' }])).toEqual([
      { ...row, model: 'opus', input_tokens: 2, output_tokens: 2, cache_read_tokens: 2, cache_creation_tokens: 2 },
    ])
  })
})
