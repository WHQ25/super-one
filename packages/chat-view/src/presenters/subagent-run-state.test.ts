import { describe, expect, it } from 'vitest'
import type { ContentBlock } from '@superone/shared/agent-types'
import { subagentRecordedSeconds, subagentRunState } from './subagent-run-state'

describe('subagentRunState', () => {
  it('keeps a tracked task running past its launch receipt and the end of the turn', () => {
    expect(subagentRunState({ tracked: true, finished: false, hasResult: true, isStreaming: false }))
      .toEqual({ isRunning: true, isComplete: false })
  })

  it('completes a tracked task only on its notification', () => {
    expect(subagentRunState({ tracked: true, finished: true, hasResult: true, isStreaming: true }))
      .toEqual({ isRunning: false, isComplete: true })
  })

  it('follows the tool call for an untracked card', () => {
    expect(subagentRunState({ tracked: false, finished: false, hasResult: false, isStreaming: true }))
      .toEqual({ isRunning: true, isComplete: false })
    expect(subagentRunState({ tracked: false, finished: false, hasResult: false, isStreaming: false }))
      .toEqual({ isRunning: false, isComplete: false })
    expect(subagentRunState({ tracked: false, finished: false, hasResult: true, isStreaming: true }))
      .toEqual({ isRunning: false, isComplete: true })
  })
})

describe('subagentRecordedSeconds', () => {
  const task = (extra: Record<string, unknown> = {}) =>
    ({ type: 'tool_use', toolName: 'Agent', toolUseId: 't', input: '{}', ...extra }) as ContentBlock & { type: 'tool_use' }
  const child = (elapsedSeconds: number) =>
    ({ type: 'tool_use', toolName: 'Bash', toolUseId: `c${elapsedSeconds}`, input: '{}', elapsedSeconds }) as ContentBlock

  it('prefers the task progress stamp, then its usage, then live progress', () => {
    expect(subagentRecordedSeconds(task({ elapsedSeconds: 42, taskUsage: { durationMs: 99_000 } }), [], { durationMs: 5000 })).toBe(42)
    expect(subagentRecordedSeconds(task({ taskUsage: { durationMs: 7139 } }), [], { durationMs: 5000 })).toBe(7)
    expect(subagentRecordedSeconds(task(), [], { durationMs: 8000 })).toBe(8)
  })

  it('falls back to the longest child call, and to 0 without any record', () => {
    expect(subagentRecordedSeconds(task(), [child(3), child(11)])).toBe(11)
    expect(subagentRecordedSeconds(task({ startedAt: 1 }), [])).toBe(0)
  })
})
