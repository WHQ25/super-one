import { describe, expect, it } from 'vitest'
import { mapPermissionDecision, mapPermissionRequest } from './permission-map'
import type { RequestPermissionRequest } from '@agentclientprotocol/sdk'

describe('mapPermissionRequest', () => {
  it('maps tool call to PermissionRequest', () => {
    const params = {
      options: [
        { optionId: 'allow', kind: 'allow_once' },
        { optionId: 'deny', kind: 'reject_once' },
      ],
      toolCall: {
        toolCallId: 't1',
        title: 'Write',
        rawInput: { path: 'a.ts' },
        locations: [{ path: '/tmp/a.ts' }],
      },
    } as unknown as RequestPermissionRequest
    const { request, options } = mapPermissionRequest(params)
    expect(request.requestId).toBe('t1')
    expect(request.toolName).toBe('Write')
    // Normalized like the transcript tool block: the location wins as file_path.
    expect(request.input).toEqual({ file_path: '/tmp/a.ts' })
    expect(request.blockedPath).toBe('/tmp/a.ts')
    expect(options).toHaveLength(2)
  })

  it('maps tool call + options into PermissionRequest with Claude-shaped names', () => {
    const params: RequestPermissionRequest = {
      sessionId: 's1',
      toolCall: {
        toolCallId: 'tc1',
        title: 'Edit file',
        kind: 'edit',
        rawInput: { path: '/a.ts', oldText: 'x', newText: 'y' },
        locations: [{ path: '/a.ts' }],
      },
      options: [
        { optionId: 'a1', name: 'Allow', kind: 'allow_once' },
        { optionId: 'a2', name: 'Always', kind: 'allow_always' },
        { optionId: 'r1', name: 'Deny', kind: 'reject_once' },
      ],
    }
    const { request, options } = mapPermissionRequest(params)
    expect(request.requestId).toBe('tc1')
    expect(request.toolName).toBe('Edit')
    expect(request.allowAlwaysAllow).toBe(true)
    expect(request.blockedPath).toBe('/a.ts')
    expect(request.decisionReason).toBe('Edit file')
    expect(request.input).toEqual({
      file_path: '/a.ts',
      old_string: 'x',
      new_string: 'y',
    })
    expect(options).toHaveLength(3)
  })

  it('maps execute permission to Bash with command', () => {
    const params: RequestPermissionRequest = {
      sessionId: 's1',
      toolCall: {
        toolCallId: 'tc2',
        kind: 'execute',
        title: 'Run tests',
        rawInput: { command: 'bun test' },
      },
      options: [
        { optionId: 'a1', name: 'Allow', kind: 'allow_once' },
        { optionId: 'r1', name: 'Deny', kind: 'reject_once' },
      ],
    }
    const { request } = mapPermissionRequest(params)
    expect(request.toolName).toBe('Bash')
    expect(request.input).toEqual({ command: 'bun test' })
  })

  it('applies host hooks before normalization and appends the warning', () => {
    const params = {
      sessionId: 's1',
      toolCall: { toolCallId: 'tc3', title: 'Run command?', rawInput: { CommandLine: 'ls' } },
      options: [{ optionId: 'a1', name: 'Allow', kind: 'allow_once' }],
    } as unknown as RequestPermissionRequest
    const { request } = mapPermissionRequest(params, {
      prepareToolCall: (toolCall) => ({ ...toolCall, kind: 'execute', title: 'List files', rawInput: { command: 'ls' } }),
      securityWarning: () => 'Reads outside the workspace',
    })
    expect(request.toolName).toBe('Bash')
    expect(request.input).toEqual({ command: 'ls' })
    expect(request.decisionReason).toBe('List files — Reads outside the workspace')
  })
})

describe('mapPermissionDecision', () => {
  const decisionOptions = [
    { optionId: 'a1', kind: 'allow_once' as const },
    { optionId: 'a2', kind: 'allow_always' as const },
    { optionId: 'r1', kind: 'reject_once' as const },
  ]

  it('selects allow_once', () => {
    const res = mapPermissionDecision(
      [
        { optionId: 'a', kind: 'allow_once' },
        { optionId: 'r', kind: 'reject_once' },
      ],
      true,
    )
    expect(res).toEqual({ outcome: { outcome: 'selected', optionId: 'a' } })
  })

  it('cancels', () => {
    expect(mapPermissionDecision([], false, false, 'cancel')).toEqual({
      outcome: { outcome: 'cancelled' },
    })
  })

  it('prefers allow-always-mcp over a generic allow_always option', () => {
    const mcpOptions = [
      { optionId: 'allow-always-mcp', kind: 'allow_always' as const },
      { optionId: 'allow-always-command', kind: 'allow_always' as const },
      { optionId: 'allow-once', kind: 'allow_once' as const },
      { optionId: 'reject-once', kind: 'reject_once' as const },
    ]
    expect(mapPermissionDecision(mcpOptions, true, true)).toEqual({
      outcome: { outcome: 'selected', optionId: 'allow-always-mcp' },
    })
    expect(mapPermissionDecision(mcpOptions, true, false)).toEqual({
      outcome: { outcome: 'selected', optionId: 'allow-once' },
    })
  })

  it('falls back to allow_always kind when no MCP option id is present', () => {
    expect(mapPermissionDecision(
      [
        { optionId: 'allow-once', kind: 'allow_once' },
        { optionId: 'allow-always-command', kind: 'allow_always' },
        { optionId: 'reject-once', kind: 'reject_once' },
      ],
      true,
      true,
    )).toEqual({
      outcome: { outcome: 'selected', optionId: 'allow-always-command' },
    })
  })

  it('selects allow_always when requested', () => {
    expect(mapPermissionDecision(decisionOptions, true, true)).toEqual({
      outcome: { outcome: 'selected', optionId: 'a2' },
    })
  })

  it('selects reject_once on deny', () => {
    expect(mapPermissionDecision(decisionOptions, false)).toEqual({
      outcome: { outcome: 'selected', optionId: 'r1' },
    })
  })

  it('selects allow_once among allow_once, allow_always and reject_once', () => {
    expect(mapPermissionDecision(decisionOptions, true)).toEqual({
      outcome: { outcome: 'selected', optionId: 'a1' },
    })
  })

  it('prefers allow-always-mcp option id for MCP session grants', () => {
    const mcpOptions = [
      { optionId: 'allow-always-mcp', kind: 'allow_always' as const },
      { optionId: 'allow-once', kind: 'allow_once' as const },
      { optionId: 'reject-once', kind: 'reject_once' as const },
    ]
    expect(mapPermissionDecision(mcpOptions, true, true)).toEqual({
      outcome: { outcome: 'selected', optionId: 'allow-always-mcp' },
    })
    // One-shot path still picks allow_once
    expect(mapPermissionDecision(mcpOptions, true, false)).toEqual({
      outcome: { outcome: 'selected', optionId: 'allow-once' },
    })
  })

  it('cancels when decision is cancel', () => {
    expect(mapPermissionDecision(decisionOptions, true, false, 'cancel')).toEqual({
      outcome: { outcome: 'cancelled' },
    })
  })
})
