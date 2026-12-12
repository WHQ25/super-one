import { vi } from 'vitest'
vi.mock('./split-text-blocks', () => ({
  splitTextIntoBlocks: vi.fn((text: string) => ({ segments: [{ type: 'text', text }], remainder: '' })),
}))

import { afterEach, describe, expect, it } from 'vitest'
import { configureRemoteContent, remoteContentPorts, stripMessagesForRemote } from './remote-content'
import { projectProgressiveMessage } from './projection'
import { projectWindowMessage } from './window-projection'
import type { AgentEvent, ChatMessage, CodexThreadItem, ContentBlock } from '@superone/shared/agent-types'
import { deliveryPolicy } from '../delivery-policy'
import { EventProfile } from './profile'
import { codexCommandPresentation } from '@superone/shared/codex-command-actions'
import { codexToolDetail, projectCodexTool, projectTool, taskFileChanges, toolDetail } from './progressive-tools'
import { compactToolHeader } from './tool-header'

function assistant(content: ChatMessage['content']): ChatMessage {
  return { id: 'm', role: 'assistant', status: 'complete', createdAt: '', providerId: 'claude', content }
}

const contentPorts = remoteContentPorts()
afterEach(() => configureRemoteContent(contentPorts))

describe('remote dedicated tool headers', () => {
  it('preserves the session.load Bash input and emits compact fields only for transcript windows', () => {
    const input = JSON.stringify({ command: 'ls -la', description: 'Inspect files', timeout: 5000 })
    const source = assistant([
      { type: 'tool_use', toolUseId: 'b', toolName: 'Bash', status: 'complete', input },
      { type: 'tool_result', toolUseId: 'b', summary: 'timed out', isError: true, exitCode: 124, isTimedOut: true },
    ])
    const [legacyTool, legacyResult] = stripMessagesForRemote([projectProgressiveMessage(source)])[0].content
    expect(legacyTool).toMatchObject({ input })
    expect(legacyResult).not.toHaveProperty('isTimedOut')
    expect(legacyResult).not.toHaveProperty('exitCode')
    const [windowTool, windowResult] = projectWindowMessage(source).content
    expect(windowTool).toMatchObject({ input: '{"timeout":5000}', toolSummary: 'Inspect files' })
    expect(windowResult).toMatchObject({ type: 'bash_result', isError: true, isTimedOut: true, exitCode: 124 })
  })
  it('keeps the background mark on a shell moved to the background after it started', () => {
    // task_started stamps runInBackground on the block; the agent never passed run_in_background.
    const source = assistant([
      { type: 'tool_use', toolUseId: 'b', toolName: 'Bash', status: 'complete', input: JSON.stringify({ command: 'sleep 900', timeout: 600000 }), runInBackground: true },
      { type: 'tool_result', toolUseId: 'b', summary: 'Command running in background with ID: x. Output is being written to: /tmp/x.output', outputPath: '/tmp/x.output' },
      { type: 'tool_use', toolUseId: 'w', toolName: 'Monitor', status: 'complete', input: JSON.stringify({ command: 'tail -f log' }), runInBackground: true },
    ])
    for (const projected of [projectProgressiveMessage(source), projectWindowMessage(source)]) {
      expect(projected.content.find(block => 'toolName' in block && block.toolUseId === 'b')).toMatchObject({ runInBackground: true })
      expect(projected.content.find(block => 'toolName' in block && block.toolUseId === 'w')).toMatchObject({ runInBackground: true })
    }
    expect(projectTool({ type: 'tool_use', toolUseId: 'f', toolName: 'Bash', status: 'complete', input: '{"command":"ls"}' }, 'ref')).not.toHaveProperty('runInBackground')
  })
  it('carries the visible row count and total from a TOON archive without any row body', () => {
    const result = 'count: 20\nsessions[1]{id,title}:\n  s,Private session'
    expect(JSON.parse(compactToolHeader('mcp__superone__session_list', result, '{}')!)).toEqual({ remoteRows: 1, count: 20 })
  })

  it('keeps the existing detail path for an error, unexpected archive, or third-party tool', () => {
    expect(compactToolHeader('mcp__superone__session_list', '{"status":"error","sessions":[]}', '{}')).toBeUndefined()
    expect(compactToolHeader('mcp__superone__session_search', '{"sessions":[]}', '{}')).toBeUndefined()
    expect(compactToolHeader('mcp__other__session_list', '{"sessions":[]}', '{}')).toBeUndefined()
    expect(compactToolHeader('mcp__superone__session_list', '{"sessions":[]}', 'x'.repeat(1025))).toBeUndefined()
    expect(compactToolHeader('mcp__superone__project_list', '{"projects":[]}', '{"query":"secret"}')).toBeUndefined()
    expect(compactToolHeader('mcp__superone__miniapp_dev_preview', '{"screenshot":{"path":"/preview.png"}}', '{}')).toBeUndefined()
  })
})

describe('progressive file-edit projection', () => {
  it('keeps every read path before truncating a long shell command and returns one complete command detail', () => {
    const files = Array.from({ length: 12 }, (_, index) => `src/directory-with-long-name/file-${index}.ts`)
    const item: CodexThreadItem = { id: 'read', type: 'command_execution', cwd: '/repo', command: `cat ${files.join(' ')}`,
      commandActions: [{ type: 'unknown', command: `cat ${files.join(' ')}` }], aggregatedOutput: 'shared output', status: 'completed', exitCode: 0 }
    const shell = projectCodexTool(item, 'read-ref')
    expect(shell.type === 'command_execution' && shell.command.length).toBe(160)
    expect(shell.type === 'command_execution' && shell.commandActions?.map(action => action.path)).toEqual(files.map(file => `/repo/${file}`))
    expect(shell.type === 'command_execution' && codexCommandPresentation(shell).files).toEqual(files.map(file => `/repo/${file}`))
    expect(JSON.stringify(shell)).not.toContain('shared output')
    const detail = codexToolDetail(item, 'read-ref')
    expect(JSON.parse(detail)).toMatchObject({ item: { ...item, aggregatedOutput: '' }, result: 'shared output' })
    expect(detail.match(/shared output/g)).toHaveLength(1)
  })
  it('keeps multi-file patch paths/counts collapsed and fetches per-file diffs only on expansion', () => {
    const patchText = '*** Begin Patch\n*** Update File: /repo/a.ts\n@@\n-secret-old\n+secret-new\n*** Add File: /repo/b.ts\n+created\n*** End Patch'
    const block = { type: 'tool_use' as const, toolName: 'Patch', toolUseId: 'patch', input: JSON.stringify({ patchText }), status: 'complete' as const }
    const shell = projectTool(block, 'ref')
    expect(shell).toMatchObject({ toolLineDelta: { added: 2, removed: 1 } })
    expect(JSON.stringify(shell)).not.toMatch(/secret-old|secret-new|created|patchText/)
    const detail = JSON.parse(toolDetail(assistant([block]), 'patch'))
    expect(JSON.parse(detail.input).files).toMatchObject([
      { path: '/repo/a.ts', diff: '-secret-old\n+secret-new' },
      { path: '/repo/b.ts', diff: '+created' },
    ])
    const large = { ...block, input: JSON.stringify({ patchText: `*** Begin Patch\n${Array.from({ length: 40 }, (_, i) => `*** Update File: /repo/long-directory-name-${i}/file.ts\n@@\n-a\n+b\n`).join('')}*** End Patch` }) }
    const projected = projectTool(large, 'ref') as typeof block
    expect(JSON.parse(projected.input).files).toHaveLength(40)
  })

  it('puts Edit line counts on the collapsed shell without the replaced bodies', () => {
    const projected = projectTool({
      type: 'tool_use',
      toolName: 'Edit',
      toolUseId: 't',
      input: JSON.stringify({ file_path: '/proj/a.ts', old_string: 'const enabled = false', new_string: 'const enabled = true' }),
      status: 'complete',
    }, '["m","tool","t"]')
    const wire = JSON.stringify(projected)
    expect(projected).toMatchObject({
      toolName: 'Edit',
      toolLineDelta: { added: 1, removed: 1 },
      remoteDetail: '["m","tool","t"]',
    })
    expect(JSON.parse((projected as { input: string }).input)).toEqual({ file_path: '/proj/a.ts' })
    expect(wire).not.toContain('old_string')
    expect(wire).not.toContain('const enabled')
  })

  it('sends a Cursor host question (canonicalized to AskUserQuestion) to the phone in full, like Claude\'s', () => {
    // cursor-event-map presents `mcp__custom-user-tools__superone_ask_user_question`
    // as `AskUserQuestion`, so the phone gets the same decision prompt shape.
    const block = {
      type: 'tool_use' as const,
      toolName: 'AskUserQuestion',
      toolUseId: 'q1',
      input: JSON.stringify({
        questions: [{ question: 'Which database?', header: 'Database', multiSelect: false, options: [{ label: 'Postgres', description: '' }, { label: 'SQLite', description: '' }] }],
        answers: { 'Which database?': 'SQLite' },
        annotations: { 'Which database?': { notes: 'keep it embedded' } },
      }),
      status: 'complete' as const,
    }
    const projected = projectTool(block, '["m","tool","q1"]')
    expect(projected).toBe(block)
    expect(projected).not.toHaveProperty('remoteDetail')
    // The raw wire name would have been folded away as generic MCP detail.
    expect(projectTool({ ...block, toolName: 'mcp__custom-user-tools__superone_ask_user_question' }, 'ref')).toMatchObject({ remoteDetail: 'ref' })
  })

  it('keeps an answered question\'s input and result whole on both remote paths', () => {
    const question = 'Which migration path should the node take? '.repeat(4).trim()
    const input = JSON.stringify({ questions: [{ question, header: 'Path', multiSelect: false, options: [{ label: 'Staged' }] }], answers: { [question]: 'Staged' } })
    const answered = `Your questions have been answered: "${question}"="Staged". You can now continue with these answers in mind.`
    expect(answered.length).toBeGreaterThan(200)
    const call = { type: 'tool_use' as const, toolName: 'AskUserQuestion', toolUseId: 'q', input, status: 'complete' as const }
    const result = { type: 'tool_result' as const, toolUseId: 'q', summary: answered }
    const source: ChatMessage = { id: 'm', role: 'assistant', status: 'complete', createdAt: '', providerId: 'claude', content: [call, result] }
    expect(stripMessagesForRemote([projectProgressiveMessage(source)])[0].content).toMatchObject([{ input }, { summary: answered }])
    const live = new EventProfile(deliveryPolicy('relay', 'phone'))
    const apply = (delta: ContentBlock) => live.apply({ type: 'content_delta', sessionId: 's', messageId: 'm', delta } as AgentEvent)
    expect(apply(call)).toMatchObject([{ delta: { input } }])
    expect(apply(result)).toMatchObject([{ delta: { summary: answered } }])
  })

  it('puts Write line counts on the collapsed shell without the file contents', () => {
    const projected = projectTool({
      type: 'tool_use',
      toolName: 'Write',
      toolUseId: 't',
      input: JSON.stringify({ file_path: 'a.ts', content: 'line1\nline2\nline3' }),
      status: 'complete',
    }, '["m","tool","t"]')
    expect(projected).toMatchObject({ toolLineDelta: { added: 3, removed: 0 } })
    expect(JSON.stringify(projected)).not.toContain('line1')
  })

  it('counts a Grok write_file from contents onto the collapsed shell', () => {
    const projected = projectTool({
      type: 'tool_use',
      toolName: 'write_file',
      toolUseId: 't',
      input: JSON.stringify({ target_file: 'a.ts', contents: 'line1\nline2' }),
      status: 'complete',
    }, '["m","tool","t"]')
    expect(projected).toMatchObject({ toolLineDelta: { added: 2, removed: 0 } })
    expect(JSON.stringify(projected)).not.toContain('line1')
  })

  it('counts a Cursor Edit from the folded diff / reported totals', () => {
    const projected = projectTool({
      type: 'tool_use',
      toolName: 'Edit',
      toolUseId: 't',
      input: JSON.stringify({
        file_path: '/proj/a.ts',
        diff: '@@ -1,2 +1,3 @@\n line1\n-line2\n+line2b\n+line3',
        linesAdded: 2,
        linesRemoved: 1,
      }),
      status: 'complete',
    }, '["m","tool","t"]')
    expect(projected).toMatchObject({ toolLineDelta: { added: 2, removed: 1 } })
    expect(JSON.parse((projected as { input: string }).input)).toEqual({ file_path: '/proj/a.ts' })
  })

  it('fills a Grok subagent detail from its child transcript when the message has no child blocks', () => {
    configureRemoteContent({
      ...contentPorts,
      readAgentOutput: () => ({
        resultText: 'Found 3 gaps.',
        toolEntries: [
          { toolName: 'Grep', description: 'session in /proj' },
          { toolName: 'SearchTools', description: 'session' },
          { toolName: 'Read', description: 'a.ts' },
        ],
      }),
    })
    const message = assistant([{
      type: 'tool_use',
      toolName: 'Agent',
      toolUseId: 'spawn',
      input: JSON.stringify({ description: 'Review local changes', prompt: 'review' }),
      status: 'complete',
      taskOutputFile: '/home/u/.grok/sessions/%2Fproj/sa1/chat_history.jsonl',
      taskUsage: { totalTokens: 10, toolUses: 3, durationMs: 1000 },
    }])
    const detail = JSON.parse(toolDetail(message, 'spawn')) as { childBlocks: Array<Record<string, unknown>> }
    expect(detail.childBlocks).toEqual([
      { type: 'tool_use', toolName: 'Grep', toolUseId: 'spawn:transcript:0', input: '{}', status: 'complete', toolSummary: 'session in /proj', parentToolUseId: 'spawn' },
      { type: 'tool_use', toolName: 'Read', toolUseId: 'spawn:transcript:2', input: '{}', status: 'complete', toolSummary: 'a.ts', parentToolUseId: 'spawn' },
    ])
    expect(JSON.stringify(detail)).not.toContain('chat_history')
  })

  it('keeps inline subagent children and does not read a transcript over them', () => {
    const read = vi.fn(() => ({ toolEntries: [{ toolName: 'Grep', description: 'nope' }] }))
    configureRemoteContent({ ...contentPorts, readAgentOutput: read })
    const message = assistant([
      { type: 'tool_use', toolName: 'Task', toolUseId: 'task', input: '{}', status: 'complete', taskOutputFile: '/tmp/agent.jsonl' },
      { type: 'tool_use', toolName: 'Read', toolUseId: 'child', input: '{"file_path":"a.ts"}', status: 'complete', parentToolUseId: 'task' },
    ])
    const detail = JSON.parse(toolDetail(message, 'task')) as { childBlocks: Array<{ toolUseId: string }> }
    expect(detail.childBlocks.map(block => block.toolUseId)).toEqual(['child'])
    expect(read).not.toHaveBeenCalled()
  })

  it('expands an Edit onto a precomputed diff instead of the raw old/new strings', () => {
    const message = assistant([
      {
        type: 'tool_use',
        toolName: 'Edit',
        toolUseId: 't',
        input: JSON.stringify({ file_path: '/proj/a.ts', old_string: 'const enabled = false', new_string: 'const enabled = true' }),
        status: 'complete',
      },
      { type: 'tool_result', toolUseId: 't', summary: 'Applied 1 edit.' },
    ])
    const detail = JSON.parse(toolDetail(message, 't')) as {
      input: string
      toolDiff?: string
      toolLineDelta?: { added: number; removed: number }
    }
    expect(JSON.parse(detail.input)).toEqual({ file_path: '/proj/a.ts' })
    expect(detail.toolLineDelta).toEqual({ added: 1, removed: 1 })
    expect(detail.toolDiff).toContain('+const enabled = true')
    expect(detail.input).not.toContain('old_string')
  })

  it('keeps Codex file-change line counts after stripping the patch bodies', () => {
    const item: CodexThreadItem = {
      id: 'c',
      type: 'file_change',
      status: 'completed',
      changes: [{
        path: 'src/app.ts',
        kind: 'update',
        diff: '@@ -1,2 +1,2 @@\n export const n = 1\n-const enabled = false\n+const enabled = true',
      }],
    }
    const projected = projectCodexTool(item, '["m","item","c"]')
    expect(projected).toMatchObject({
      type: 'file_change',
      toolLineDelta: { added: 1, removed: 1 },
      changes: [{ path: 'src/app.ts', kind: 'update', toolLineDelta: { added: 1, removed: 1 } }],
    })
    expect(JSON.stringify(projected)).not.toContain('const enabled')
  })

  it('keeps child App branches live while deferring ordinary child detail', () => {
    const app = { appInstanceId: 'child-view', status: 'result' as const, binding: { node: 'local', session: 's', server: 'fixture', configGeneration: 0, configFingerprint: 'cfg' }, resourceUri: 'ui://fixture/view' }
    const call: CodexThreadItem = { id: 'call', type: 'mcp_tool_call', server: 'fixture', tool: 'next', status: 'completed', arguments: {}, app }
    const item: CodexThreadItem = { id: 'spawn', type: 'collab_tool_call', tool: 'spawnAgent', status: 'completed', receiverThreadIds: ['child'], agentsStates: {}, prompt: 'large private prompt', childItems: { child: [{ id: 'bash', type: 'command_execution', command: 'secret command', aggregatedOutput: 'huge output', status: 'completed' }, call] } }
    const projected = projectCodexTool(item, '["m","item","spawn"]')
    expect(projected).toMatchObject({ remoteDetail: '["m","item","spawn"]', childItems: { child: [call] } })
    expect(JSON.stringify(projected)).not.toMatch(/large private prompt|secret command|huge output/)
    expect(projectCodexTool({ ...item, childItems: { child: [item] } }, '["m","item","outer"]')).toMatchObject({ childItems: { child: [{ remoteDetail: '["m","nested-item","[\\"spawn\\",\\"child\\",\\"spawn\\"]"]', childItems: { child: [call] } }] } })
  })

  it('keeps browser screenshot args and the image path on a Codex MCP shell', () => {
    const item: CodexThreadItem = {
      id: 'b',
      type: 'mcp_tool_call',
      server: 'superone',
      tool: 'browser_snapshot',
      arguments: { include: ['screenshot'], description: 'Google home', selector: '#private' },
      result: {
        content: [{ type: 'text', text: JSON.stringify({ path: '/tmp/google.png', width: 960, height: 1636 }) }],
        structuredContent: null,
      },
      status: 'completed',
    }
    const projected = projectCodexTool(item, '["m","item","b"]')
    expect(projected).toMatchObject({
      type: 'mcp_tool_call',
      remoteDetail: '["m","item","b"]',
      arguments: { include: ['screenshot'], description: 'Google home' },
    })
    expect(JSON.stringify(projected)).not.toContain('#private')
    expect(JSON.stringify(projected)).toContain('/tmp/google.png')
  })

  it('keeps the card id on a Codex suggested-task shell and the brief behind its detail', () => {
    const result = { content: [{ type: 'text', text: '{"taskId":"0b9f3c1e-2a4d-4e5f-8a6b-7c8d9e0f1a2b","status":"pending"}' }], structuredContent: null }
    const item: CodexThreadItem = {
      id: 's', type: 'mcp_tool_call', server: 'superone', tool: 'session_suggest_task', status: 'completed',
      arguments: { title: 'Fix login', tldr: 'Clock leaks.', prompt: 'Restore the mock clock.' }, result,
    }
    const projected = projectCodexTool(item, '["m","item","s"]')
    expect(projected).toMatchObject({ remoteDetail: '["m","item","s"]', arguments: { title: 'Fix login', tldr: 'Clock leaks.' }, result })
    expect(JSON.stringify(projected)).not.toContain('Restore the mock clock')
  })

  it('puts a Grok Bash description on the collapsed summary, not the ACP title', () => {
    const projected = projectTool({
      type: 'tool_use',
      toolName: 'Bash',
      toolUseId: 't',
      input: JSON.stringify({ command: 'ls -la', description: 'List workspace files' }),
      status: 'complete',
      toolSummary: 'Run Command',
    }, '["m","tool","t"]')
    expect(projected).toMatchObject({
      toolName: 'Bash',
      toolSummary: 'List workspace files',
    })
    expect(JSON.parse((projected as { input: string }).input)).toEqual({ command: 'ls -la', description: 'List workspace files' })
  })

  it('puts a browser description on the collapsed summary', () => {
    const projected = projectTool({
      type: 'tool_use',
      toolName: 'mcp__superone__browser_snapshot',
      toolUseId: 't',
      input: JSON.stringify({ include: ['screenshot'], description: 'Google home', selector: '#private' }),
      status: 'complete',
    }, '["m","tool","t"]')
    expect(projected).toMatchObject({ toolSummary: 'Google home' })
    expect(JSON.parse((projected as { input: string }).input)).toEqual({
      include: ['screenshot'],
      description: 'Google home',
    })
  })
})

describe('progressive subagent projection', () => {
  const agentInput = (prompt: string) => JSON.stringify({
    description: 'Review the doc', name: 'fable-doc-review', subagent_type: 'general-purpose', model: 'fable', prompt,
  })

  it('keeps the subagent header on the collapsed shell when only the prompt breaks the cap', () => {
    const projected = projectTool({ type: 'tool_use', toolName: 'Agent', toolUseId: 'a', input: agentInput('x'.repeat(3000)), status: 'complete' }, '["m","tool","a"]')
    expect(projected).toMatchObject({ toolSummary: 'Review the doc', remoteDetail: '["m","tool","a"]' })
    expect(JSON.parse((projected as { input: string }).input)).toEqual({
      description: 'Review the doc', name: 'fable-doc-review', subagent_type: 'general-purpose', model: 'fable',
    })
    // Under the cap the whole input (prompt included) still travels as before.
    expect(JSON.parse((projectTool({ type: 'tool_use', toolName: 'Agent', toolUseId: 'a', input: agentInput('short'), status: 'complete' }, 'r') as { input: string }).input)).toMatchObject({ prompt: 'short', name: 'fable-doc-review' })
    // Other oversized tools still blank out.
    expect((projectTool({ type: 'tool_use', toolName: 'Bash', toolUseId: 'b', input: JSON.stringify({ command: 'x'.repeat(3000) }), status: 'complete' }, 'r') as { input: string }).input).toBe('{}')
  })

  it('folds successful child edits at any depth into taskFileChanges, skipping failed and denied ones', () => {
    const message = assistant([
      { type: 'tool_use', toolName: 'Agent', toolUseId: 'a', input: '{}', status: 'complete' },
      { type: 'tool_use', toolName: 'Read', toolUseId: 'r', input: '{"file_path":"a.ts"}', status: 'complete', parentToolUseId: 'a' },
      { type: 'tool_use', toolName: 'Edit', toolUseId: 'e', input: JSON.stringify({ file_path: '/p/a.ts', old_string: 'a', new_string: 'b\nc' }), status: 'complete', parentToolUseId: 'a' },
      { type: 'tool_result', toolUseId: 'e', summary: 'ok', parentToolUseId: 'a' },
      { type: 'tool_use', toolName: 'Write', toolUseId: 'denied', input: JSON.stringify({ file_path: '/p/b.ts', content: 'x' }), status: 'complete', parentToolUseId: 'a' },
      { type: 'tool_result', toolUseId: 'denied', summary: '[denied] no', parentToolUseId: 'a' },
      { type: 'tool_use', toolName: 'Write', toolUseId: 'errored', input: JSON.stringify({ file_path: '/p/c.ts', content: 'x' }), status: 'complete', parentToolUseId: 'a' },
      { type: 'tool_result', toolUseId: 'errored', summary: 'EACCES', isError: true, parentToolUseId: 'a' },
      // A nested subagent's edit belongs to the top-level card too.
      { type: 'tool_use', toolName: 'Agent', toolUseId: 'nested', input: '{}', status: 'complete', parentToolUseId: 'a' },
      { type: 'tool_use', toolName: 'write_file', toolUseId: 'g', input: JSON.stringify({ target_file: 'src/d.ts', contents: 'l1\nl2' }), status: 'complete', parentToolUseId: 'nested' },
      // A sibling card's edit is not this card's.
      { type: 'tool_use', toolName: 'Agent', toolUseId: 'other', input: '{}', status: 'complete' },
      { type: 'tool_use', toolName: 'Write', toolUseId: 'o', input: JSON.stringify({ file_path: '/p/o.ts', content: 'x' }), status: 'complete', parentToolUseId: 'other' },
    ])
    expect(taskFileChanges(message, 'a')).toEqual([
      { path: '/p/a.ts', added: 2, removed: 1 },
      { path: 'src/d.ts', added: 2, removed: 0 },
    ])
    expect(taskFileChanges(message, 'other')).toEqual([{ path: '/p/o.ts', added: 1, removed: 0 }])
  })
})
