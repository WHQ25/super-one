import { describe, expect, it } from 'vitest'
import { formatClaudeModelId } from './claude-model-name'

describe('formatClaudeModelId', () => {
  it.each([
    ['claude-fable-5-2', 'Fable 5.2'],
    ['claude-opus-5-5', 'Opus 5.5'],
    ['claude-sonnet-4-5-20250929', 'Sonnet 4.5'],
    ['claude-opus-4-20250514', 'Opus 4'],
    ['claude-opus-5-5[1m]', 'Opus 5.5'],
    ['claude-3-5-haiku-20241022', 'Haiku 3.5'],
    ['qwen3.8-max', 'qwen3.8-max'],
    ['claude-opus-5-5-preview', 'claude-opus-5-5-preview'],
  ])('%s → %s', (id, name) => {
    expect(formatClaudeModelId(id)).toBe(name)
  })
})
