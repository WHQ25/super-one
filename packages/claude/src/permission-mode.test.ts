import { describe, expect, it } from 'vitest'
import { settledClaudePermissionMode } from './permission-mode'

describe('settledClaudePermissionMode', () => {
  it('keeps the host name when the CLI confirms or names no mode', () => {
    expect(settledClaudePermissionMode('agent', 'default', { mode: 'default' })).toBe('agent')
    expect(settledClaudePermissionMode('agent', 'default', undefined)).toBe('agent')
    expect(settledClaudePermissionMode('plan', 'plan', {} as never)).toBe('plan')
  })

  it('takes the mode the CLI settled on', () => {
    expect(settledClaudePermissionMode('auto', 'auto', { mode: 'default' })).toBe('default')
  })
})
