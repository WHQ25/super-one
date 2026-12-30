import { describe, expect, it } from 'vitest'
import { sanitizeRemoteToolInput, shouldKeepRemoteToolInput } from './remote-tool-input'

describe('remote tool input exemptions', () => {
  it.each([
    '@native/action/add-to-gallery',
    '@native/ui/files-previewer',
    '@native/ui/media-gallery',
    '@native/ui/before-after',
    '@native/image-gallery',
    '@native/video-gallery',
    '@native/files-previewer',
  ])('keeps only the %s header because its result owns the native surface', (template) => {
    const input = JSON.stringify({ title: 'Files', template, data: { images: [{ base64: 'a'.repeat(56_604) }] } })
    expect(JSON.parse(sanitizeRemoteToolInput('mcp__superone__widget_show', input))).toEqual({ title: 'Files', template })
  })

  it('preserves code widgets, saved templates, unknown native templates and partial inputs', () => {
    for (const input of [
      JSON.stringify({ title: 'Chart', widget_code: '<svg />', data: { x: [1, 2] } }),
      JSON.stringify({ title: 'Chart', template: 'saved-chart', data: { x: [1, 2] } }),
      JSON.stringify({ template: '@native/future', data: { value: 'unknown' } }),
      '{"template":',
    ]) expect(sanitizeRemoteToolInput('mcp__superone__widget_show', input)).toBe(input)
  })

  it('keeps the subagent header flags a remote card draws from and drops the rest', () => {
    const input = JSON.stringify({
      subagent_type: 'image-generator', description: 'Icon', prompt: 'draw', isImageGenerator: true, cwd: '/repo',
    })
    expect(JSON.parse(sanitizeRemoteToolInput('Agent', input))).toEqual({
      subagent_type: 'image-generator', description: 'Icon', prompt: 'draw', isImageGenerator: true,
    })
  })

  it('projects patch file headers and code-mode identity without patch bodies or JavaScript source', () => {
    const patchText = '*** Begin Patch\n*** Update File: /repo/a.ts\n@@\n-secret-old\n+secret-new\n*** End Patch'
    for (const name of ['Patch', 'patch', 'apply_patch']) {
      expect(JSON.parse(sanitizeRemoteToolInput(name, JSON.stringify({ patchText })))).toEqual({ files: [{ path: '/repo/a.ts', kind: 'update', added: 1, removed: 1 }] })
    }
    expect(sanitizeRemoteToolInput('CodeExecution', '{"code":"private script"}')).toBe('{"language":"JavaScript"}')
    expect(sanitizeRemoteToolInput('execute', '{"code":"private script"}')).toBe('{"language":"JavaScript"}')
    expect(sanitizeRemoteToolInput('execute', '{"command":"private shell"}')).toBe('')
    expect(JSON.parse(sanitizeRemoteToolInput('Edit', JSON.stringify({ patchText })))).toEqual({ patch: true, files: [{ path: '/repo/a.ts', kind: 'update', added: 1, removed: 1 }] })
  })

  it('preserves OpenCode file chips and skill names from historical inputs while stripping bodies', () => {
    expect(JSON.parse(sanitizeRemoteToolInput('Read', '{"path":"/repo/a.ts","offset":5,"limit":10}')))
      .toEqual({ file_path: '/repo/a.ts', offset: 5, limit: 10 })
    expect(JSON.parse(sanitizeRemoteToolInput('skill', '{"id":"opencode","body":"private"}')))
      .toEqual({ skill: 'opencode' })
    expect(JSON.parse(sanitizeRemoteToolInput('Edit', '{"filePath":"/repo/a.ts","oldString":"private","newString":"secret"}')))
      .toEqual({ file_path: '/repo/a.ts' })
    expect(JSON.parse(sanitizeRemoteToolInput('superone_browser_snapshot', '{"description":"Inspect checkout","selector":"#private"}')))
      .toEqual({ description: 'Inspect checkout' })
  })

  it('keeps only inputs needed by native mobile actions', () => {
    expect(shouldKeepRemoteToolInput('mcp__superone__widget_show')).toBe(true)
    expect(shouldKeepRemoteToolInput('mcp__superone__media_generate_image')).toBe(true)
    expect(shouldKeepRemoteToolInput('mcp__superone__media_generate_video')).toBe(true)
    expect(shouldKeepRemoteToolInput('ReportFindings')).toBe(true)
    expect(shouldKeepRemoteToolInput('Read')).toBe(false)
    expect(shouldKeepRemoteToolInput('mcp__other__widget_showcase')).toBe(false)
  })

  it('keeps only presenter-routing metadata for Browser tools', () => {
    expect(JSON.parse(sanitizeRemoteToolInput(
      'mcp__superone__browser_act',
      JSON.stringify({
        description: 'Submit checkout',
        actions: [{ type: 'type', selector: '#password', text: 'secret-123' }, { type: 'click', selector: '#submit' }],
      }),
    ))).toEqual({
      description: 'Submit checkout',
      actions: [{ type: 'type' }, { type: 'click' }],
    })
    expect(JSON.parse(sanitizeRemoteToolInput(
      'mcp__superone__browser_snapshot',
      JSON.stringify({ include: ['screenshot'], selector: '#private' }),
    ))).toEqual({ include: ['screenshot'] })
    expect(JSON.parse(sanitizeRemoteToolInput(
      'mcp__superone__browser_tools_call',
      JSON.stringify({ name: 'add_to_cart', description: 'Add item', input: { card: '4111' } }),
    ))).toEqual({ description: 'Add item', name: 'add_to_cart' })
  })

  it('continues stripping tools no shared row reads', () => {
    expect(sanitizeRemoteToolInput('SlashCommand', '{"command":"/deploy prod"}')).toBe('')
    expect(sanitizeRemoteToolInput('mcp__other__do_thing', '{"secret":"x"}')).toBe('')
  })

  it('keeps the header fields the shared built-in tool rows read', () => {
    expect(JSON.parse(sanitizeRemoteToolInput(
      'Read',
      JSON.stringify({ file_path: '/repo/src/app.ts', offset: 10, limit: 40 }),
    ))).toEqual({ file_path: '/repo/src/app.ts', offset: 10, limit: 40 })
    expect(JSON.parse(sanitizeRemoteToolInput(
      'Bash',
      JSON.stringify({ command: 'bun test', description: 'Run tests', timeout: 5000 }),
    ))).toEqual({ command: 'bun test', description: 'Run tests', timeout: 5000 })
    expect(JSON.parse(sanitizeRemoteToolInput(
      'Grep',
      JSON.stringify({ pattern: 'TODO', path: '/repo/src', output_mode: 'content' }),
    ))).toEqual({ pattern: 'TODO', path: '/repo/src' })
  })

  it('keeps the Artifact family\'s action and target without database payloads or companion links', () => {
    expect(JSON.parse(sanitizeRemoteToolInput(
      'ArtifactData',
      JSON.stringify({ action: 'set', url: 'https://claude.ai/artifact/9aV', collection: 'checks', doc_id: 'probe-1', data: { note: 'private' } }),
    ))).toEqual({ action: 'set', collection: 'checks', doc_id: 'probe-1' })
    expect(JSON.parse(sanitizeRemoteToolInput(
      'Artifact',
      JSON.stringify({ action: 'publish', file_path: '/repo/a.html', description: 'Test page', capabilities: { db: {} } }),
    ))).toEqual({ action: 'publish', file_path: '/repo/a.html' })
  })

  it('drops edited file bodies — the row renders from the transmitted diff', () => {
    expect(JSON.parse(sanitizeRemoteToolInput(
      'Edit',
      JSON.stringify({ file_path: '/repo/a.ts', old_string: 'secret-old', new_string: 'secret-new' }),
    ))).toEqual({ file_path: '/repo/a.ts' })
    expect(JSON.parse(sanitizeRemoteToolInput(
      'Write',
      JSON.stringify({ file_path: '/repo/a.ts', content: 'whole file body' }),
    ))).toEqual({ file_path: '/repo/a.ts' })
    expect(JSON.parse(sanitizeRemoteToolInput(
      'Workflow',
      JSON.stringify({ name: 'review', script: 'export const meta = {}', validate_only: true }),
    ))).toEqual({ name: 'review', validate_only: true })
  })

  it('keeps the mini-app routing identity without the tool arguments', () => {
    expect(JSON.parse(sanitizeRemoteToolInput(
      'mcp__superone__miniapp_call',
      JSON.stringify({ appId: 'notes', tool: 'create_note', input: { body: 'private note' } }),
    ))).toEqual({ appId: 'notes', tool: 'create_note' })
  })

  it('keeps the whole AskUserQuestion input so an answered card can draw its questions', () => {
    const input = JSON.stringify({
      questions: [
        { question: 'Which database?', header: 'DB', options: [{ label: 'Postgres' }] },
        { question: 'Which region?', header: 'Region', options: [{ label: 'us-east' }] },
      ],
      answers: { 'Which database?': 'Postgres', 'Which region?': 'us-east' },
    })
    expect(shouldKeepRemoteToolInput('AskUserQuestion')).toBe(true)
    expect(sanitizeRemoteToolInput('AskUserQuestion', input)).toBe(input)
  })

  it('keeps only presenter-routing metadata for device and computer tools', () => {
    expect(JSON.parse(sanitizeRemoteToolInput(
      'mcp__superone__device_act',
      JSON.stringify({
        description: 'Fill the form',
        actions: [
          { type: 'type', text: 'secret', ref: 'password' },
          { type: 'keyboard', connected: false },
        ],
      }),
    ))).toEqual({
      description: 'Fill the form',
      actions: [{ type: 'type' }, { type: 'keyboard', connected: false }],
    })
    expect(JSON.parse(sanitizeRemoteToolInput(
      'mcp__superone__computer_query',
      JSON.stringify({ op: 'search', text: 'private customer', ref: 'row-4', stateId: 'state-1' }),
    ))).toEqual({ op: 'search' })
    expect(JSON.parse(sanitizeRemoteToolInput(
      'mcp__superone__computer_snapshot',
      JSON.stringify({ description: 'Inspect the window', mode: 'semantic', capture: 'screen', root: 'private-window' }),
    ))).toEqual({ description: 'Inspect the window', mode: 'semantic', capture: 'screen' })
  })

  it('keeps the command and key names for terminal tools but never typed text', () => {
    expect(JSON.parse(sanitizeRemoteToolInput(
      'mcp__superone__terminal_tabs',
      JSON.stringify({ action: 'run', command: 'bun run dev', cwd: '/Users/me/secret', size: { cols: 120, rows: 40 } }),
    ))).toEqual({ action: 'run', command: 'bun run dev' })
    expect(JSON.parse(sanitizeRemoteToolInput(
      'mcp__superone__terminal_act',
      JSON.stringify({
        tab: 't1',
        description: 'Answer the prompt',
        actions: [{ type: 'type', text: 'hunter2' }, { type: 'key', key: 'Ctrl+C', repeat: 2 }, { type: 'raw', bytes: '\x1b' }],
      }),
    ))).toEqual({
      description: 'Answer the prompt',
      tab: 't1',
      actions: [{ type: 'type' }, { type: 'key', key: 'Ctrl+C', repeat: 2 }, { type: 'raw' }],
    })
    expect(JSON.parse(sanitizeRemoteToolInput(
      'mcp__superone__terminal_wait_for',
      JSON.stringify({ tab: 't1', text: 'Local:', idleMs: 500, timeoutMs: 9000 }),
    ))).toEqual({ tab: 't1', text: 'Local:', idleMs: 500 })
  })

  it('keeps only visible collaboration content', () => {
    expect(JSON.parse(sanitizeRemoteToolInput(
      'mcp__superone__session_collab_send',
      JSON.stringify({ content: 'Review is complete.', to: 'peer-secret', token: 'secret' }),
    ))).toEqual({ content: 'Review is complete.' })
    expect(JSON.parse(sanitizeRemoteToolInput(
      'mcp__superone__session_collab_request',
      JSON.stringify({ launches: [{ name: 'Reviewer', role: 'review', prompt: 'private prompt' }] }),
    ))).toEqual({ launches: [{ name: 'Reviewer', role: 'review' }] })
    expect(JSON.parse(sanitizeRemoteToolInput(
      'mcp__superone__session_collab_start',
      JSON.stringify({ task: 'Review the diff', model: 'grok-4', token: 'secret' }),
    ))).toEqual({ task: 'Review the diff' })
    expect(sanitizeRemoteToolInput(
      'mcp__superone__session_start',
      JSON.stringify({ model: 'grok-4' }),
    )).toBe('')
  })

  it('keeps workflow labels without prompts or config values', () => {
    expect(JSON.parse(sanitizeRemoteToolInput(
      'mcp__superone__automation_apply',
      JSON.stringify({ action: 'update', name: 'Daily review', enabled: true, prompt: 'private' }),
    ))).toEqual({ action: 'update', name: 'Daily review', enabled: true })
    expect(JSON.parse(sanitizeRemoteToolInput(
      'mcp__superone__config_apply',
      JSON.stringify({ resource: { operation: 'update', recordId: 'secret' }, changes: [{ key: 'token', value: 'secret' }] }),
    ))).toEqual({ resource: { operation: 'update' } })
    expect(JSON.parse(sanitizeRemoteToolInput(
      'mcp__superone__session_cleanup',
      JSON.stringify({ action: 'delete', sessionIds: ['private-a', 'private-b'] }),
    ))).toEqual({ action: 'delete', sessionIds: ['', ''] })
    expect(sanitizeRemoteToolInput(
      'mcp__superone__session_search',
      JSON.stringify({ query: 'private search' }),
    )).toBe('')
  })
})
