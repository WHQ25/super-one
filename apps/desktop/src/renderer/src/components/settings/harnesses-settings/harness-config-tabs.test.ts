import { describe, expect, it } from 'vitest'
import { configTabsFor } from './harness-config-tabs'

describe('configTabsFor', () => {
  it('keeps every section for this machine without account tabs', () => {
    expect(configTabsFor('claude')).toEqual(['preferences', 'agents', 'skills', 'mcp', 'hooks', 'plugins'])
    expect(configTabsFor('cursor', false)).toEqual(['preferences', 'models', 'cloud'])
    expect(configTabsFor('acp-grok', false)).toEqual(['preferences'])
    expect(configTabsFor('acp-antigravity', false)).toEqual(['preferences'])
  })

  it('limits a remote target to what the node serves', () => {
    expect(configTabsFor('claude', true)).toEqual(['preferences', 'agents', 'skills', 'mcp', 'hooks', 'plugins'])
    expect(configTabsFor('codex', true)).toEqual(['preferences', 'skills', 'mcp', 'plugins'])
    expect(configTabsFor('cursor', true)).toBeNull()
    expect(configTabsFor('dsh', true)).toBeNull()
  })
})
