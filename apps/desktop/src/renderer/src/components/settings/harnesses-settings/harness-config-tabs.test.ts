import { describe, expect, it } from 'vitest'
import { configTabsFor } from './harness-config-tabs'

describe('configTabsFor', () => {
  it('keeps every section for this machine', () => {
    expect(configTabsFor('claude')).toEqual(['preferences', 'agents', 'skills', 'mcp', 'hooks', 'plugins'])
    expect(configTabsFor('cursor', false)).toEqual(['account', 'preferences', 'models', 'cloud'])
  })

  it('limits a remote target to what the node serves', () => {
    expect(configTabsFor('claude', true)).toEqual(['preferences', 'agents', 'skills', 'mcp', 'hooks', 'plugins'])
    // Codex hooks have no node route.
    expect(configTabsFor('codex', true)).toEqual(['preferences', 'skills', 'mcp', 'plugins'])
    expect(configTabsFor('cursor', true)).toBeNull()
    expect(configTabsFor('dsh', true)).toBeNull()
  })
})
