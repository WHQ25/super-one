import { describe, expect, it } from 'vitest'
import {
  grantCoversCall,
  grantLimits,
  intersectScopes,
  scopeCoversCall,
  scopeDimensions,
  scopeEnforceable,
  scopeNarrows,
  unionScopes,
} from './capability-scope'

describe('capability scope', () => {
  it('reads dimensions from the registry, with `*` taking those of everything it covers', () => {
    expect(scopeDimensions('agent')).toEqual(['harness'])
    expect(scopeDimensions('browser')).toEqual([])
    expect(scopeDimensions('*')).toEqual(['harness', 'deviceKind'])
    expect(scopeDimensions('unknown')).toEqual([])
  })

  it('fails closed on a key the capability does not register or a value it cannot read', () => {
    expect(scopeEnforceable('agent', null)).toBe(true)
    expect(scopeEnforceable('agent', { harness: ['codex'] })).toBe(true)
    expect(scopeEnforceable('agent', { harness: '*' })).toBe(true)
    expect(scopeEnforceable('agent', { project: 'a' })).toBe(false)
    expect(scopeEnforceable('agent', { harness: 'codex', project: 'a' })).toBe(false)
    expect(scopeEnforceable('browser', { harness: 'codex' })).toBe(false)
    expect(scopeEnforceable('agent', { harness: { not: 'a list' } })).toBe(false)
    expect(scopeEnforceable('agent', { harness: [1] })).toBe(false)
    expect(grantLimits({ capability: 'agent', scope: { project: 'a' } }, 'agent')).toBeNull()
    expect(grantCoversCall({ capability: 'agent', scope: { project: 'a' } }, 'agent', null)).toBe(false)
    expect(scopeCoversCall('agent', { project: 'a' }, { harness: 'codex' })).toBe(false)
  })

  it('narrows each capability of a `*` grant along that capability\'s own dimensions', () => {
    const everything = { capability: '*', scope: { harness: 'codex' } }
    expect(grantLimits(everything, 'agent')?.get('harness')).toEqual(new Set(['codex']))
    expect(grantLimits(everything, 'browser')?.size).toBe(0)
    expect(grantLimits({ capability: '*', scope: { project: 'a' } }, 'browser')).toBeNull()
  })

  it('compares, intersects and unites scopes of one capability', () => {
    expect(scopeNarrows('agent', { harness: ['codex', 'claude'] }, { harness: 'codex' })).toBe(true)
    expect(scopeNarrows('agent', { harness: 'codex' }, null)).toBe(false)
    expect(scopeNarrows('agent', null, { harness: 'codex' })).toBe(true)
    expect(scopeNarrows('agent', null, { project: 'a' })).toBe(false)
    expect(intersectScopes('agent', { harness: ['codex', 'claude'] }, { harness: ['codex', 'gemini'] })).toEqual({ harness: 'codex' })
    expect(intersectScopes('agent', null, null)).toBeNull()
    expect(intersectScopes('agent', { harness: 'codex' }, { harness: 'claude' })).toBeUndefined()
    expect(intersectScopes('agent', { harness: 'codex' }, { project: 'a' })).toBeUndefined()
    expect(unionScopes('agent', [{ harness: 'codex' }, { harness: 'claude' }])).toEqual({ harness: ['claude', 'codex'] })
    expect(unionScopes('agent', [{ harness: 'codex' }, null])).toBeNull()
    expect(unionScopes('agent', [{ project: 'a' }])).toBeUndefined()
  })

  it('admits a call only inside every narrowed dimension', () => {
    expect(scopeCoversCall('agent', { harness: 'codex' }, { harness: 'codex' })).toBe(true)
    expect(scopeCoversCall('agent', { harness: 'codex' }, { harness: 'claude' })).toBe(false)
    expect(scopeCoversCall('agent', { harness: 'codex' }, {})).toBe(false)
    expect(scopeCoversCall('agent', { harness: 'codex' }, null)).toBe(true)
    expect(scopeCoversCall('agent', null, { harness: 'claude' })).toBe(true)
  })
})
