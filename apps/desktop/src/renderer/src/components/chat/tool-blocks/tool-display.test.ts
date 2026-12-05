import { describe, expect, it } from 'vitest'
import {
  coordinationToolBody,
  getToolDisplay,
  getToolLabel,
  getToolVerb,
  isAlwaysHiddenToolBlock,
  parseMcpToolName,
  parseToolInput,
  shortenPath,
} from '@superone/chat-view/presenters/tool-display'

describe('shortenPath', () => {
  it('shortens paths relative to cwd and homedir', () => {
    const cwd = '/Users/demo/workspace'
    const home = '/Users/demo'

    expect(shortenPath('/Users/demo/workspace/src/main.ts', cwd, home)).toBe('src/main.ts')
    expect(shortenPath('/Users/demo/workspace', cwd, home)).toBe('.')
    expect(shortenPath('/Users/demo/.claude/config.json', cwd, home)).toBe('~/.claude/config.json')
    expect(shortenPath('/Users/demo', cwd, home)).toBe('~')
  })

  it('keeps unknown paths unchanged', () => {
    expect(shortenPath('/opt/data/file.txt', '/Users/demo/workspace', '/Users/demo')).toBe('/opt/data/file.txt')
  })
})

describe('getToolDisplay: Artifact', () => {
  it('names a publish by title, else by its source file — the only locator a failed publish has', () => {
    expect(getToolDisplay('Artifact', { file_path: '/repo/report.html', title: 'Q3 Report' }, '/repo').summary).toBe('Q3 Report')
    expect(getToolDisplay('Artifact', { action: 'publish', file_path: '/repo/out/report.html' }, '/repo').summary).toBe('report.html')
    expect(getToolDisplay('Artifact', {}).summary).toBe('')
  })

  it('names every other action, including ones added after this table was written', () => {
    expect(getToolDisplay('Artifact', { action: 'upload_asset', url: 'https://x/y', file_path: '/repo/logo.png' }, '/repo').summary)
      .toBe('upload asset')
    expect(getToolDisplay('Artifact', { action: 'read', url: 'https://claude.ai/artifact/9aV' }).summary).toBe('read')
    expect(getToolDisplay('Artifact', { action: 'list_types' }).summary).toBe('list types')
    expect(getToolDisplay('Artifact', { action: 'list', limit: 5 }).summary).toBe('list')
    expect(getToolDisplay('Artifact', { action: 'list', scope: 'all' }).summary).toBe('list · all')
  })

  it('gives the companion tools the artifact glyph and an action summary instead of raw input', () => {
    const url = 'https://claude.ai/artifact/9aVirDdp2zQm7kXPpRjpfk'
    expect(getToolDisplay('ArtifactComments', { action: 'read', url })).toEqual({ icon: 'canvas', summary: 'read' })
    expect(getToolDisplay('ArtifactData', { action: 'list', url, collection: 'checks' })).toEqual({ icon: 'canvas', summary: 'list · checks' })
    expect(getToolDisplay('ArtifactData', { action: 'set', url, collection: 'checks', doc_id: 'probe-1', data: { ok: true } }).summary)
      .toBe('set · checks/probe-1')
    expect(getToolDisplay('ArtifactCheck', { action: 'verify', url })).toEqual({ icon: 'canvas', summary: 'verify' })
  })
})

describe('getToolVerb', () => {
  it('keeps a live Bash row on Running, matching the terminal presenter', () => {
    expect(getToolVerb('Bash')).toBe('Running')
  })
})

describe('parseMcpToolName', () => {
  it('parses valid MCP tool names', () => {
    expect(parseMcpToolName('mcp__filesystem__read_file')).toEqual({
      serverName: 'filesystem',
      mcpToolName: 'read_file',
    })
  })

  it('parses Grok qualified names without the mcp__ prefix', () => {
    expect(parseMcpToolName('GitHub__list_issues')).toEqual({
      serverName: 'GitHub',
      mcpToolName: 'list_issues',
    })
  })

  it('returns null for invalid MCP tool names', () => {
    expect(parseMcpToolName('Read')).toBeNull()
  })
})

describe('isAlwaysHiddenToolBlock', () => {
  it('hides harness tool-search aliases', () => {
    for (const name of ['ToolSearch', 'SearchTools', 'SearchTool', 'tool_search', 'search_tool']) {
      expect(isAlwaysHiddenToolBlock(name)).toBe(true)
    }
  })

  it('hides Grok wire names and the use_tool envelope before they refine', () => {
    expect(isAlwaysHiddenToolBlock('todo_write')).toBe(true)
    expect(isAlwaysHiddenToolBlock('use_tool')).toBe(true)
    expect(isAlwaysHiddenToolBlock('UseTool')).toBe(true)
  })

  it('hides miniapp_list (agent discovery, not human-facing)', () => {
    expect(isAlwaysHiddenToolBlock('mcp__superone__miniapp_list')).toBe(true)
  })

  it('does not hide miniapp_call (actual app tool surface)', () => {
    expect(isAlwaysHiddenToolBlock('mcp__superone__miniapp_call')).toBe(false)
  })

  it('does not hide session archive tools (SessionArchiveToolBlock owns the rows)', () => {
    for (const name of [
      'mcp__superone__project_list',
      'mcp__superone__session_list',
      'mcp__superone__session_search',
      'mcp__superone__session_read',
      'mcp__superone__session_cleanup',
    ]) {
      expect(isAlwaysHiddenToolBlock(name)).toBe(false)
    }
  })

  it('still hides session rename, tag-list, and agent-list meta tools', () => {
    expect(isAlwaysHiddenToolBlock('mcp__superone__session_rename')).toBe(true)
    expect(isAlwaysHiddenToolBlock('mcp__superone__session_tag_list')).toBe(true)
    expect(isAlwaysHiddenToolBlock('mcp__superone__session_list_agents')).toBe(true)
    expect(isAlwaysHiddenToolBlock('mcp__superone__session_collab_list_agents')).toBe(true)
  })
})

describe('getToolDisplay', () => {
  it('maps builtin tools to icon and summary', () => {
    expect(getToolDisplay('Bash', { command: 'ls -la' })).toEqual({
      icon: 'terminal',
      summary: 'ls -la',
    })

    expect(getToolDisplay('PowerShell', { command: 'Get-ChildItem' })).toEqual({
      icon: 'square-terminal',
      summary: 'Get-ChildItem',
    })

    expect(getToolDisplay('Read', { file_path: '/Users/demo/workspace/README.md' }, '/Users/demo/workspace', '/Users/demo')).toEqual({
      icon: 'file-text',
      summary: 'README.md',
    })

    expect(getToolDisplay('Delete', { file_path: '/Users/demo/workspace/gone.ts' }, '/Users/demo/workspace', '/Users/demo')).toEqual({
      icon: 'file-edit',
      summary: 'gone.ts',
    })

    expect(getToolDisplay('SemanticSearch', { query: 'auth flow' })).toEqual({
      icon: 'search',
      summary: 'auth flow',
    })

    expect(getToolDisplay('AskUserQuestion', { questions: [{ id: 'q1' }, { id: 'q2' }] })).toEqual({
      icon: 'message-circle',
      summary: '2 questions',
    })
  })

  it('maps MCP tools to plug icon', () => {
    expect(getToolDisplay('mcp__filesystem__read_file', {})).toEqual({
      icon: 'mcp',
      summary: '',
    })
    expect(getToolDisplay('GitHub__list_issues', {})).toEqual({
      icon: 'mcp',
      summary: '',
    })
  })

  it('maps Task tools (TodoWrite successors) to clipboard icon', () => {
    expect(getToolDisplay('TaskCreate', { subject: 'Write tests' })).toEqual({
      icon: 'clipboard-list',
      summary: 'Write tests',
    })
    expect(getToolDisplay('TaskUpdate', { taskId: '3', status: 'completed' })).toEqual({
      icon: 'clipboard-list',
      summary: 'completed: 3',
    })
    expect(getToolDisplay('TaskGet', { taskId: '5' })).toEqual({
      icon: 'clipboard-list',
      summary: '5',
    })
    expect(getToolDisplay('TaskList', {})).toEqual({
      icon: 'clipboard-list',
      summary: '',
    })
  })


  it('maps Grok-facing tools to icons and summaries', () => {
    expect(getToolDisplay('LS', { path: '/Users/demo/workspace/src' }, '/Users/demo/workspace', '/Users/demo')).toEqual({
      icon: 'folder-search',
      summary: 'src',
    })
    expect(getToolDisplay('ToolSearch', { query: 'github pr' })).toEqual({
      icon: 'toolbox',
      summary: 'github pr',
    })
    expect(getToolDisplay('SearchTools', { query: 'github pr' })).toEqual({
      icon: 'toolbox',
      summary: 'github pr',
    })
    expect(getToolDisplay('UseTool', { tool_name: 'GitHub__list_issues', server: 'GitHub' })).toEqual({
      icon: 'mcp',
      summary: 'GitHub · GitHub__list_issues',
    })
    expect(getToolDisplay('MemorySearch', { query: 'auth decision' })).toEqual({
      icon: 'book-open',
      summary: 'auth decision',
    })
  })

  it('maps Workflow smoke-check to wrench + smoke-check summary', () => {
    expect(getToolDisplay('Workflow', { validate_only: true, name: 'mobile-adapt' })).toEqual({
      icon: 'wrench',
      summary: 'smoke-check · mobile-adapt',
    })
    expect(getToolDisplay('Workflow', {
      validate_only: true,
      script_path: '/Users/x/.grok/workflows/review-changes.rhai',
    })).toEqual({
      icon: 'wrench',
      summary: 'smoke-check · review-changes',
    })
    expect(getToolDisplay('Workflow', { validate_only: true })).toEqual({
      icon: 'wrench',
      summary: 'smoke-check',
    })
  })

  it('omits trailing colon when TaskUpdate has only status', () => {
    expect(getToolDisplay('TaskUpdate', { status: 'completed' })).toEqual({
      icon: 'clipboard-list',
      summary: 'completed',
    })
    expect(getToolDisplay('TaskUpdate', {})).toEqual({
      icon: 'clipboard-list',
      summary: 'update',
    })
  })
})

describe('parseToolInput', () => {
  it('parses valid json and falls back to empty object for invalid json', () => {
    expect(parseToolInput('{"a":1}')).toEqual({ a: 1 })
    expect(parseToolInput('{invalid')).toEqual({})
  })

  it('treats raw bash input as a command', () => {
    expect(parseToolInput('ls -la', 'Bash')).toEqual({ command: 'ls -la' })
  })

  it('extracts partial Edit fields from incomplete streaming JSON', () => {
    const partial = '{"file_path":"/tmp/a.ts","old_string":"foo","new_string":"bar'
    expect(parseToolInput(partial, 'Edit')).toEqual({
      file_path: '/tmp/a.ts',
      old_string: 'foo',
      new_string: 'bar',
    })
  })

  it('extracts partial Write content from incomplete streaming JSON', () => {
    const partial = '{"file_path":"/tmp/a.ts","content":"line1\\nline2'
    expect(parseToolInput(partial, 'Write')).toEqual({
      file_path: '/tmp/a.ts',
      content: 'line1\nline2',
    })
  })

  it('extracts partial FileChange fields from incomplete streaming JSON', () => {
    const partial = '{"file_path":"/tmp/a.ts","kind":"edit","diff":"@@ -1 +1 @@\\n-old'
    expect(parseToolInput(partial, 'FileChange')).toEqual({
      file_path: '/tmp/a.ts',
      kind: 'edit',
      diff: '@@ -1 +1 @@\n-old',
    })
  })

  it('returns complete params once streaming JSON finalizes', () => {
    const complete = '{"file_path":"/tmp/a.ts","old_string":"foo","new_string":"bar"}'
    expect(parseToolInput(complete, 'Edit')).toEqual({
      file_path: '/tmp/a.ts',
      old_string: 'foo',
      new_string: 'bar',
    })
  })
})

describe('getToolLabel', () => {
  it('uses descriptive labels for known tools', () => {
    expect(getToolLabel('LS')).toBe('List Dir')
    expect(getToolLabel('WebSearch')).toBe('Web Search')
    expect(getToolLabel('WebFetch')).toBe('Web Fetch')
    expect(getToolLabel('ToolSearch')).toBe('ToolSearch')
    expect(getToolLabel('SearchTools')).toBe('Search Tools')
    expect(getToolLabel('UseTool')).toBe('Use Tool')
    expect(getToolLabel('MemorySearch')).toBe('Memory Search')
    expect(getToolLabel('FileChange')).toBe('File Change')
  })

  it('splits unknown PascalCase names', () => {
    expect(getToolLabel('SomeCustomTool')).toBe('Some Custom Tool')
  })
})

describe('getToolDisplay for device tools', () => {
  it('summarises a control request with the device and the agent\'s reason', () => {
    // device_request_control has no bespoke prompt component — this summary is the
    // only thing telling the user which device they are about to hand over.
    expect(getToolDisplay('mcp__superone__device_request_control', {
      device: 'iPhone 17 Pro Max',
      platform: 'iOS 26.4',
      description: 'Drive the dev build',
    })).toEqual({
      icon: 'smartphone',
      // The runtime is not decoration: this machine has the same model on five of
      // them, so the name alone asks the user to approve blind.
      summary: 'iPhone 17 Pro Max · iOS 26.4 · Drive the dev build',
    })
  })

  it('stays quiet while the input is still streaming in', () => {
    expect(getToolDisplay('mcp__superone__device_snapshot', {}))
      .toEqual({ icon: 'smartphone', summary: '' })
  })

  it('leaves a third-party device_* tool on the generic MCP row', () => {
    expect(getToolDisplay('mcp__other__device_request_control', { device: 'x' }))
      .toEqual({ icon: 'mcp', summary: '' })
  })
})

describe('Finish subagent tool display', () => {
  it('maps Finish and finish to check-circle icon and concise summary from result', () => {
    expect(getToolDisplay('Finish', { result: '#FF7700' })).toEqual({
      icon: 'check-circle',
      summary: '#FF7700',
    })
    expect(getToolDisplay('finish', { Result: 'Line 1\n  Line 2' })).toEqual({
      icon: 'check-circle',
      summary: 'Line 1 Line 2',
    })
    expect(getToolDisplay('Finish', { result: { color: '#FF7700' } })).toEqual({
      icon: 'check-circle',
      summary: '{"color":"#FF7700"}',
    })
    expect(getToolLabel('Finish')).toBe('Finish')
    expect(getToolLabel('finish')).toBe('Finish')
    expect(getToolVerb('Finish')).toBe('Finishing')
    expect(getToolVerb('finish')).toBe('Finishing')
  })

  it('extracts clean expanded body from Finish params instead of generic ack', () => {
    expect(coordinationToolBody('Finish', { result: 'Final answer\nLine 2' }, 'Finished.')).toBe('Final answer\nLine 2')
    expect(coordinationToolBody('finish', { result: { ok: true } }, 'Finished.')).toBe('{\n  "ok": true\n}')
    expect(coordinationToolBody('Finish', {}, 'Finished.')).toBe('Finished.')
  })

  it('normalizes PascalCase Result when parsing Finish tool input', () => {
    expect(parseToolInput(JSON.stringify({ Result: 'HELLO' }), 'finish')).toMatchObject({
      result: 'HELLO',
    })
  })
})
