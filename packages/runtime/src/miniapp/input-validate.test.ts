import { describe, expect, it } from 'vitest'
import { formatValidationIssues, validateToolInput } from './input-validate'

describe('validateToolInput', () => {
  const schema = {
    type: 'object',
    required: ['name', 'count'],
    properties: {
      name: { type: 'string' },
      count: { type: 'integer' },
      ratio: { type: 'number' },
      flag: { type: 'boolean' },
      mode: { type: 'string', enum: ['fast', 'safe'] },
      tags: { type: 'array', items: { type: 'string' } },
      meta: { type: 'object', properties: { note: { type: 'string' } } },
    },
  }

  it('accepts valid input and passes through undeclared fields', () => {
    const res = validateToolInput(schema, {
      name: 'demo',
      count: 3,
      ratio: 1.5,
      flag: true,
      mode: 'fast',
      tags: ['a', 'b'],
      meta: { note: 'ok' },
      extra: 'allowed',
    })
    expect(res).toEqual({ ok: true, issues: [] })
  })

  it('reports missing required fields and type/enum mismatches', () => {
    const res = validateToolInput(schema, {
      count: 1.5,
      mode: 'invalid',
      tags: ['ok', 42],
      meta: { note: 9 },
    })
    expect(res.ok).toBe(false)
    const formatted = formatValidationIssues(res.issues)
    expect(formatted).toContain('name: required field is missing')
    expect(formatted).toContain('count: expected integer')
    expect(formatted).toContain('mode: must be one of')
    expect(formatted).toContain('tags[1]: expected string')
    expect(formatted).toContain('meta.note: expected string')
  })
})
