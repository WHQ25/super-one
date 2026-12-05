import { describe, expect, it } from 'vitest'
import { normalizeAcpTool } from './tool-normalization'

describe('normalizeAcpTool background bash', () => {
  it('treats block_until_ms 0 and is_background as background, and a positive wait as foreground', () => {
    expect(normalizeAcpTool({
      toolCallId: 'c1',
      kind: 'execute',
      rawInput: { command: 'bun install', block_until_ms: 0 },
    })?.input).toMatchObject({ command: 'bun install', run_in_background: true })
    expect(normalizeAcpTool({
      toolCallId: 'c2',
      kind: 'execute',
      rawInput: { command: 'sleep 2', block_until_ms: 2000 },
    })?.input).toEqual({ command: 'sleep 2' })
    expect(normalizeAcpTool({
      toolCallId: 'c3',
      kind: 'execute',
      rawInput: { command: 'tail -f log', is_background: true },
    })?.input).toMatchObject({ run_in_background: true })
  })
})

describe('normalizeAcpTool update_steps', () => {
  it('normalizes update_steps to TodoWrite with todos', () => {
    expect(normalizeAcpTool({
      toolCallId: 's1',
      title: 'update steps',
      rawInput: {
        steps: [
          { title: 'Inspect code', status: 'done' },
          { title: 'Skip optional', status: 'skipped' },
          { title: 'Failed step', status: 'failed' },
          { title: 'Update mapping', status: 'in_progress' },
          { title: 'Verify tests', status: 'pending' },
        ],
      },
    })).toEqual({
      toolName: 'TodoWrite',
      input: {
        todos: [
          { content: 'Inspect code', status: 'completed' },
          { content: 'Skip optional', status: 'skipped' },
          { content: 'Failed step', status: 'failed' },
          { content: 'Update mapping', status: 'in_progress', activeForm: 'Update mapping' },
          { content: 'Verify tests', status: 'pending' },
        ],
      },
      toolFilePath: undefined,
      toolSummary: 'update steps',
      terminalId: undefined,
    })
  })
})

describe('normalizeAcpTool', () => {
  it('maps read kind to Read with file_path', () => {
    expect(normalizeAcpTool({
      toolCallId: 'c1',
      title: 'Reading configuration file',
      kind: 'read',
      rawInput: { path: '/tmp/a.ts' },
      locations: [{ path: '/tmp/a.ts' }],
    })).toEqual({
      toolName: 'Read',
      input: { file_path: '/tmp/a.ts' },
      toolFilePath: '/tmp/a.ts',
      toolSummary: 'Reading configuration file',
    })
  })

  it('maps edit kind + diff content to Edit old/new strings', () => {
    expect(normalizeAcpTool({
      toolCallId: 'c2',
      title: 'Updating config',
      kind: 'edit',
      content: [{
        type: 'diff',
        path: '/home/user/project/src/config.json',
        oldText: '{\n  "debug": false\n}',
        newText: '{\n  "debug": true\n}',
      }],
    })).toEqual({
      toolName: 'Edit',
      input: {
        file_path: '/home/user/project/src/config.json',
        old_string: '{\n  "debug": false\n}',
        new_string: '{\n  "debug": true\n}',
      },
      toolFilePath: '/home/user/project/src/config.json',
      toolSummary: 'Updating config',
    })
  })

  it('maps edit with only newText to Write', () => {
    expect(normalizeAcpTool({
      toolCallId: 'c3',
      kind: 'edit',
      rawInput: { path: '/tmp/new.ts' },
      content: [{
        type: 'diff',
        path: '/tmp/new.ts',
        oldText: null,
        newText: 'export const x = 1\n',
      }],
    })).toMatchObject({
      toolName: 'Write',
      input: {
        file_path: '/tmp/new.ts',
        content: 'export const x = 1\n',
      },
    })
  })

  it('maps delete kind to Edit with empty new_string', () => {
    expect(normalizeAcpTool({
      toolCallId: 'c4',
      kind: 'delete',
      rawInput: { path: '/tmp/gone.ts', oldText: 'bye' },
    })).toMatchObject({
      toolName: 'Edit',
      input: {
        file_path: '/tmp/gone.ts',
        old_string: 'bye',
        new_string: '',
      },
    })
  })

  it('maps execute kind to Bash command', () => {
    expect(normalizeAcpTool({
      toolCallId: 'c5',
      kind: 'execute',
      title: 'List files',
      rawInput: { command: 'ls -la' },
    })).toEqual({
      toolName: 'Bash',
      input: { command: 'ls -la' },
      toolFilePath: undefined,
      toolSummary: 'List files',
    })
  })

  it('treats block_until_ms 0 and is_background as a background bash', () => {
    expect(normalizeAcpTool({
      toolCallId: 'c5b',
      kind: 'execute',
      rawInput: { command: 'bun install', block_until_ms: 0 },
    })?.input).toMatchObject({ command: 'bun install', run_in_background: true })
    expect(normalizeAcpTool({
      toolCallId: 'c5c',
      kind: 'execute',
      rawInput: { command: 'sleep 2', block_until_ms: 2000 },
    })?.input).toEqual({ command: 'sleep 2' })
    expect(normalizeAcpTool({
      toolCallId: 'c5d',
      kind: 'execute',
      rawInput: { command: 'tail -f log', is_background: true },
    })?.input).toMatchObject({ run_in_background: true })
  })

  it('maps search kind to Grep or Glob', () => {
    expect(normalizeAcpTool({
      toolCallId: 'c6',
      kind: 'search',
      rawInput: { pattern: 'TODO', path: 'src' },
    })).toMatchObject({
      toolName: 'Grep',
      input: { pattern: 'TODO', path: 'src' },
    })

    expect(normalizeAcpTool({
      toolCallId: 'c7',
      kind: 'search',
      rawInput: { glob: '**/*.ts' },
    })).toMatchObject({
      toolName: 'Glob',
      input: { pattern: '**/*.ts' },
    })
  })

  it('maps fetch kind to WebFetch or WebSearch', () => {
    expect(normalizeAcpTool({
      toolCallId: 'c8',
      kind: 'fetch',
      rawInput: { url: 'https://example.com' },
    })).toMatchObject({
      toolName: 'WebFetch',
      input: { url: 'https://example.com' },
    })

    expect(normalizeAcpTool({
      toolCallId: 'c9',
      kind: 'fetch',
      rawInput: { query: 'agent client protocol' },
    })).toMatchObject({
      toolName: 'WebSearch',
      input: { query: 'agent client protocol' },
    })
  })

  it('falls back to title when kind is other', () => {
    expect(normalizeAcpTool({
      toolCallId: 'c10',
      kind: 'other',
      title: 'Custom action',
      rawInput: { foo: 1 },
    })).toMatchObject({
      toolName: 'Custom action',
      input: { foo: 1 },
    })
  })
})
