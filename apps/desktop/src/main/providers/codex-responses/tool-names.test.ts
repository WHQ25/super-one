import { describe, expect, it } from 'vitest'
import { chatToolName, flattenNamespaceTools, responsesToolName } from './tool-names'

describe('chatToolName', () => {
  it('keeps default-namespace names bare', () => {
    expect(chatToolName(undefined, 'exec_command')).toBe('exec_command')
    expect(chatToolName('functions', 'exec_command')).toBe('exec_command')
  })

  it('joins namespace and name with a double underscore', () => {
    expect(chatToolName('mcp__obsidian_read', 'vault_list')).toBe('mcp__obsidian_read__vault_list')
    expect(chatToolName('mcp__srv__', '_tool')).toBe('mcp__srv__tool')
  })

  it('hashes names past the 64-character Chat limit deterministically', () => {
    const name = chatToolName('mcp__a_really_long_server_name_for_testing', 'and_an_equally_long_tool_name')
    expect(name).toHaveLength(64)
    expect(name).toBe(chatToolName('mcp__a_really_long_server_name_for_testing', 'and_an_equally_long_tool_name'))
    expect(name).not.toBe(chatToolName('mcp__a_really_long_server_name_for_testing', 'and_an_equally_long_tool_name2'))
  })
})

describe('flattenNamespaceTools', () => {
  it('flattens nested functions and maps them back', () => {
    const { flattened, names } = flattenNamespaceTools([
      { type: 'function', name: 'exec_command' },
      { type: 'namespace', name: 'multi_agent_v1', tools: [{ type: 'function', name: 'spawn_agent' }, { type: 'custom', name: 'freeform' }] },
      { type: 'web_search' },
    ])
    expect(flattened.map((t) => t.chatName)).toEqual(['multi_agent_v1__spawn_agent'])
    expect(responsesToolName('multi_agent_v1__spawn_agent', names)).toEqual({ name: 'spawn_agent', namespace: 'multi_agent_v1' })
    expect(responsesToolName('exec_command', names)).toEqual({ name: 'exec_command' })
  })

  it('never emits a name that duplicates an earlier tool', () => {
    const { flattened, names } = flattenNamespaceTools([
      { type: 'function', name: 'mcp__srv__tool' },
      { type: 'namespace', name: 'mcp__srv', tools: [{ type: 'function', name: 'tool' }] },
      { type: 'namespace', name: 'functions', tools: [{ type: 'function', name: 'exec_command' }, { type: 'function', name: 'exec_command' }] },
    ])
    expect(flattened.map((t) => t.chatName)).toEqual(['exec_command'])
    expect(responsesToolName('mcp__srv__tool', names)).toEqual({ name: 'mcp__srv__tool' })
  })
})
